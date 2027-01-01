import { Duplex } from "node:stream";
import {
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createZstdDecompress,
} from "node:zlib";
import type { Guard, Resolver } from "./guard";
import { pinnedRequest } from "./transport";
import { USER_AGENT } from "./version";

/**
 * The one way the scanner talks to the network (004 research R2): GET, HTTPS, a timeout, a body
 * cap, redirects followed only to the same host over HTTPS. `Fetcher` is injected so the whole
 * pipeline runs over recorded responses in tests, which must not touch the network.
 *
 * "json" (the default) reads a metadata document; "server-card" and "ai-catalog" (022) do the same
 * and ask for the media type those documents have. "challenge" (008) is a request to
 * the MCP endpoint itself: the same GET with the Accept header a client sends, no credentials,
 * no body; only the status and the WWW-Authenticate header are read, and the response body is
 * cancelled before a byte of it is consumed. "challenge-post" (010) is the same request as a
 * POST with an empty body and the JSON content type: it carries no JSON-RPC message, so the
 * server has nothing to act on, but a streamable HTTP server that answers GET with 405 (as the
 * transport allows) authenticates it like a client's first call.
 *
 * "robots" (028) reads a host's robots.txt as text: cut at 512 KiB, and with up to five
 * redirects that may leave the host, as RFC 9309 asks. The transport checks the address of each.
 */

export type FetchError =
  | "timeout"
  | "connection"
  | "tls"
  | "redirect"
  | "not-json"
  | "too-large"
  | "refused"
  | "server-error"
  | "rate-limit"
  /** Not requested: a rule in the host's robots.txt that names the scanner disallows it (028). */
  | "robots";

/**
 * Failures of the way to the server, not answers from it: the next request may well succeed. A
 * cell that rests on one is `unreached`, which the append rule never lets replace what the
 * scanner has already seen (spec 027).
 */
const TRANSIENT: ReadonlySet<FetchError> = new Set([
  "timeout",
  "connection",
  "rate-limit",
  "server-error",
]);

export const isTransient = (r: { error?: FetchError } | undefined): boolean =>
  r?.error !== undefined && TRANSIENT.has(r.error);

/**
 * json mode, server-card and ai-catalog — found: 2xx and a JSON object. absent: a definite answer without one (4xx, or 2xx
 * that is not JSON). error: no answer to judge by.
 * challenge mode — found: a 401 (a challenge to read, header present or not). absent: any other
 * definite status. error: no answer to judge by.
 * robots mode — found: 2xx. absent: a definite answer without a file. error: no answer to go by.
 */
export type FetchKind = "found" | "absent" | "error";

export type FetchMode =
  | "json"
  | "server-card"
  | "ai-catalog"
  | "challenge"
  | "challenge-post"
  | "robots";

export type FetchMethod = "GET" | "POST";

/** The HTTP method a mode sends. */
export function methodOf(mode: FetchMode): FetchMethod {
  return mode === "challenge-post" ? "POST" : "GET";
}

/** What an MCP client sends on its first request; both transports accept it. */
export const CHALLENGE_ACCEPT = "application/json, text/event-stream";

const ACCEPT: Record<FetchMode, string> = {
  json: "application/json",
  "server-card": "application/mcp-server-card+json, application/json;q=0.9",
  "ai-catalog": "application/ai-catalog+json, application/json;q=0.9",
  challenge: CHALLENGE_ACCEPT,
  "challenge-post": CHALLENGE_ACCEPT,
  // a server that is strict about Accept must not turn its rules into a 406
  robots: "text/plain, */*;q=0.5",
};

/** RFC 9309 §§2.3.1.2, 2.5: redirects to follow, and at least 500 KiB to parse. */
const ROBOTS_REDIRECTS = 5;
const ROBOTS_BYTES = 512 * 1024;

/**
 * The transport asks for plain text, but a store that keeps its files compressed sends them so
 * anyway, and compressed rules would read as no rules at all. Names that are no compression, such
 * as `utf-8` or `aws-chunked`, are common mistakes and change nothing.
 */
const DECODERS: Record<string, () => Duplex> = {
  gzip: createGunzip,
  "x-gzip": createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
  zstd: createZstdDecompress,
};

export function decoded(res: Response): Response {
  let body = res.body;
  const encodings = (res.headers.get("content-encoding") ?? "").toLowerCase().split(",");
  for (const name of encodings.reverse()) {
    const decoder = DECODERS[name.trim()];
    if (decoder && body) body = body.pipeThrough(Duplex.toWeb(decoder()) as TransformStream);
  }
  return new Response(body);
}

/** A redirect target for the evidence, without a query that may be new on every request. */
const quoteTarget = (url: URL) => `${url.origin}${url.pathname}`;

export interface FetchResult {
  url: string;
  /** Absent means GET. */
  method?: FetchMethod;
  kind: FetchKind;
  /** HTTP status, or null when no response arrived. */
  status: number | null;
  contentType?: string;
  /** The parsed JSON object when `kind` is "found" in json mode. */
  json?: Record<string, unknown>;
  /** The file when `kind` is "found" in robots mode. */
  text?: string;
  /**
   * True when the host's robots.txt kept back this URL, or the target of its redirect; `detail`
   * says which rule (028). Nothing found elsewhere may be judged in its place.
   */
  withheld?: true;
  /** The WWW-Authenticate header as received, in challenge mode, when the server sent one. */
  wwwAuthenticate?: string;
  error?: FetchError;
  /** One line a reader can act on: the redirect target, the exception name, the byte count. */
  detail?: string;
}

/** Asked before a redirect on the same host is followed: the reason not to, or undefined (028). */
export type RedirectRule = (url: string) => string | undefined;

export type Fetcher = (
  url: string,
  mode?: FetchMode,
  redirectRule?: RedirectRule,
) => Promise<FetchResult>;

export interface NodeFetcherOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Re-run on every redirect target; the initial URL is guarded by the caller. */
  guard?: Guard;
  /** DNS answers are validated and pinned to the actual TLS connection. */
  resolve?: Resolver;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Classifies a thrown fetch error by its cause, without depending on undici's types. */
export function classify(err: unknown): { error: FetchError; detail: string } {
  const e = err as {
    name?: string;
    code?: string;
    cause?: { code?: string; message?: string };
    message?: string;
    /** Node's AggregateError when every address of a host failed. */
    errors?: { code?: string; address?: string }[];
  };
  if (e?.name === "TimeoutError" || e?.name === "AbortError")
    return { error: "timeout", detail: "timed out" };
  const code = e?.cause?.code ?? e?.code ?? "";
  if (e?.errors?.length) {
    const tried = e.errors.map((x) => [x.code, x.address].filter(Boolean).join(" "));
    return { error: "connection", detail: `${tried.length} addresses: ${tried.join(", ")}` };
  }
  if (code === "UNRESOLVED") return { error: "connection", detail: e.message ?? code };
  if (code === "REFUSED") return { error: "refused", detail: e.message ?? "refused" };
  if (/CERT|TLS|SSL|EPROTO|UNABLE_TO_VERIFY|DEPTH_ZERO|SELF_SIGNED|HOSTNAME_MISMATCH/i.test(code)) {
    return { error: "tls", detail: code };
  }
  return { error: "connection", detail: code || e?.cause?.message || e?.message || "failed" };
}

/**
 * The body as text; undefined when it is over the limit. With `cut`, the complete lines within the
 * limit instead: half a line of robots.txt could disallow more than the whole one.
 */
export async function readCapped(
  res: Response,
  maxBytes: number,
  cut = false,
): Promise<string | undefined> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let over = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      if (!cut) return undefined;
      chunks.push(value.subarray(0, value.byteLength - (size - maxBytes)));
      over = true;
      break;
    }
    chunks.push(value);
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks));
  return over ? text.slice(0, Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1) : text;
}

/** A guarded, DNS-pinned HTTPS transport with bounded response reads. */
export function nodeFetcher(options: NodeFetcherOptions = {}): Fetcher {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxBytes = options.maxBytes ?? 1_048_576;
  return async (start, mode = "json", redirectRule) => {
    const robots = mode === "robots";
    const maxRedirects = robots ? ROBOTS_REDIRECTS : (options.maxRedirects ?? 3);
    let url = start;
    const method = methodOf(mode);
    const tag = (r: FetchResult): FetchResult => (method === "POST" ? { ...r, method } : r);
    const headers: Record<string, string> = {
      Accept: ACCEPT[mode],
      "User-Agent": USER_AGENT,
    };
    // an empty body with the JSON content type: not a JSON-RPC message, nothing to act on
    if (method === "POST") {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = "0";
    }
    for (let hop = 0; ; hop += 1) {
      let res: Response;
      try {
        res = await pinnedRequest(
          url,
          {
            method,
            headers,
            signal: AbortSignal.timeout(timeoutMs),
          },
          options.resolve,
        );
      } catch (err) {
        return tag({ url, kind: "error", status: null, ...classify(err) });
      }
      const status = res.status;
      const contentType = res.headers.get("content-type")?.split(";")[0]?.trim() || undefined;
      if (status >= 300 && status < 400) {
        const location = res.headers.get("location");
        await res.body?.cancel().catch(() => {});
        // RFC 9309 §2.3.1.2: a chain too long to follow, or one that leads nowhere, is no file
        if (robots && (hop >= maxRedirects || !location || !URL.canParse(location, url)))
          return { url, kind: "absent", status };
        if (!location)
          return tag({
            url,
            kind: "error",
            status,
            error: "redirect",
            detail: "no Location header",
          });
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          return tag({
            url,
            kind: "error",
            status,
            error: "redirect",
            detail: `bad Location "${location}"`,
          });
        }
        const from = new URL(url);
        const leaves = !robots && next.host !== from.host;
        if (next.protocol !== "https:" || leaves || hop >= maxRedirects) {
          return tag({
            url,
            kind: "error",
            status,
            error: "redirect",
            detail: `not followed to ${robots ? quoteTarget(next) : next.href}`,
          });
        }
        // in robots mode the transport's own check decides, which tells a failed lookup from a rule
        if (options.guard && !robots) {
          const g = await options.guard(next.href);
          if (!g.ok)
            return tag({
              url,
              kind: "error",
              status,
              error: "redirect",
              detail: `not followed to ${next.href}: ${g.reason}`,
            });
        }
        const ruled = redirectRule?.(next.href);
        if (ruled)
          return tag({
            url,
            kind: "error",
            status,
            error: "redirect",
            detail: `not followed to ${quoteTarget(next)}: ${ruled}`,
            withheld: true,
          });
        url = next.href;
        continue;
      }
      if (status === 429 || status >= 500) {
        await res.body?.cancel().catch(() => {});
        return tag({
          url,
          kind: "error",
          status,
          contentType,
          error: status === 429 ? "rate-limit" : "server-error",
          detail: `HTTP ${status}`,
        });
      }
      if (mode === "challenge" || mode === "challenge-post") {
        // the endpoint itself: headers only, the body is never read (008 FR-001)
        await res.body?.cancel().catch(() => {});
        return tag(challengeResult(url, status, contentType, res.headers.get("www-authenticate")));
      }
      if (status < 200 || status >= 300) {
        await res.body?.cancel().catch(() => {});
        return { url, kind: "absent", status, contentType };
      }
      let text: string | undefined;
      try {
        text = robots
          ? await readCapped(decoded(res), ROBOTS_BYTES, true)
          : await readCapped(res, maxBytes);
      } catch (err) {
        return { url, kind: "error", status, contentType, ...classify(err) };
      }
      if (text === undefined)
        return {
          url,
          kind: "error",
          status,
          contentType,
          error: "too-large",
          detail: `body over ${maxBytes} bytes`,
        };
      if (robots) return { url, kind: "found", status, contentType, text };
      try {
        const json: unknown = JSON.parse(text);
        if (!isObject(json))
          return {
            url,
            kind: "absent",
            status,
            contentType,
            error: "not-json",
            detail: "JSON but not an object",
          };
        return { url, kind: "found", status, contentType, json };
      } catch {
        return {
          url,
          kind: "absent",
          status,
          contentType,
          error: "not-json",
          detail: `${contentType ?? "unknown content type"}, not JSON`,
        };
      }
    }
  };
}

/** The result of the endpoint request from its status and challenge header. */
function challengeResult(
  url: string,
  status: number,
  contentType: string | undefined,
  header: string | null | undefined,
): FetchResult {
  const out: FetchResult = { url, kind: status === 401 ? "found" : "absent", status };
  if (contentType) out.contentType = contentType;
  if (header) out.wwwAuthenticate = header;
  return out;
}

/** A recorded response for tests and the quickstart fixture server. */
export interface FixtureResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  error?: "timeout" | "connection" | "tls";
}

export interface Fixture {
  /** The MCP server URL the fixture describes. */
  target: string;
  /**
   * URL → response. A URL not listed answers 404. A POST to the endpoint reads the entry keyed
   * `POST <url>` when there is one, else the URL's own entry.
   */
  responses: Record<string, FixtureResponse>;
}

export interface RecordingFetcher extends Fetcher {
  /** Every URL asked, in order. */
  requests: string[];
}

/** Answers from a fixture and records every URL asked; never touches the network. */
export function recordingFetcher(fixture: Fixture): RecordingFetcher {
  const requests: string[] = [];
  const fetcher = (async (url: string, mode: FetchMode = "json"): Promise<FetchResult> => {
    const method = methodOf(mode);
    requests.push(method === "POST" ? `POST ${url}` : url);
    const tag = (r: FetchResult): FetchResult => (method === "POST" ? { ...r, method } : r);
    const r =
      (method === "POST" ? fixture.responses[`POST ${url}`] : undefined) ?? fixture.responses[url];
    if (!r) return tag({ url, kind: "absent", status: 404 });
    if (r.error) {
      const detail =
        r.error === "timeout"
          ? "timed out"
          : r.error === "tls"
            ? "CERT_HAS_EXPIRED"
            : "ECONNREFUSED";
      return tag({ url, kind: "error", status: null, error: r.error, detail });
    }
    const status = r.status ?? 200;
    const contentType = r.headers?.["content-type"]?.split(";")[0]?.trim();
    if (status >= 300 && status < 400) {
      return tag({
        url,
        kind: "error",
        status,
        error: "redirect",
        detail: `not followed to ${r.headers?.location ?? "?"}`,
      });
    }
    if (status === 429 || status >= 500)
      return tag({
        url,
        kind: "error",
        status,
        contentType,
        error: status === 429 ? "rate-limit" : "server-error",
        detail: `HTTP ${status}`,
      });
    if (mode === "challenge" || mode === "challenge-post")
      return tag(challengeResult(url, status, contentType, r.headers?.["www-authenticate"]));
    if (status < 200 || status >= 300) return { url, kind: "absent", status, contentType };
    if (mode === "robots")
      return { url, kind: "found", status, contentType, text: String(r.body ?? "") };
    const body = typeof r.body === "string" ? safeParse(r.body) : r.body;
    if (!isObject(body))
      return {
        url,
        kind: "absent",
        status,
        contentType,
        error: "not-json",
        detail: `${contentType ?? "unknown content type"}, not JSON`,
      };
    return { url, kind: "found", status, contentType, json: body };
  }) as RecordingFetcher;
  fetcher.requests = requests;
  return fetcher;
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
