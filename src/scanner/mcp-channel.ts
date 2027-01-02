import { httpWord } from "./checks";
import { classify, decoded, type FetchError, isObject, isTransient, readCapped } from "./fetch";
import {
  CURRENT_REVISION,
  EARLIER_REVISION,
  MAX_ANSWER_BYTES,
  MAX_ANSWER_MS,
  MAX_MESSAGES,
  MCP_METHODS,
  type McpMethod,
} from "./mcp-steps";
import type { Refusal } from "./robots";
import { pinnedRequest, type RequestOptions } from "./transport";
import { SCANNER_NAME, SCANNER_PAGE, SCANNER_VERSION, USER_AGENT } from "./version";

/**
 * The one way the scanner sends an MCP message (spec 024): to one endpoint, without credentials,
 * only methods of the closed list, and no more than `MAX_MESSAGES` requests. An answer is JSON or an
 * event stream, read up to a size and for a time. What it says is untrusted: `words`, the only part
 * that is ever written or printed, holds a status, an error name or an error code, never a text
 * the server chose.
 */

export interface Answer {
  /**
   * result: what was asked for. accepted: a notification was taken. notice: a subscription's first
   * message. stream: an event stream was opened. silent: a subscription said nothing in time.
   * sign-in: a 401, or a 403 that names a scheme. error: a definite refusal for another reason.
   * forbidden: a bare 403, often a filter against bots. failed: no answer to judge by. withheld:
   * not sent, robots.txt disallows it. unreadable: an answer that is not one over MCP.
   */
  kind:
    | "result"
    | "accepted"
    | "notice"
    | "stream"
    | "silent"
    | "sign-in"
    | "error"
    | "forbidden"
    | "failed"
    | "withheld"
    | "unreadable";
  /** The answer as a record words it: `HTTP 200`, `HTTP 404, JSON-RPC error -32601`, `timeout`. */
  words: string;
  status: number | null;
  result?: Record<string, unknown>;
  /** Of the answer as JSON. */
  bytes?: number;
  /** The subscription's first message, for `notice`. */
  notice?: Record<string, unknown>;
  /** A failure on the way, which says nothing about the server (spec 027). */
  transient?: true;
  /** HTTP 429: nothing more is sent to this server. */
  limit?: true;
}

export type Era = "current" | "earlier";

export interface ChannelOptions {
  /** Why robots.txt forbids an address, or undefined. Asked before every request. */
  refuse?: (url: string) => Refusal | undefined;
  timeoutMs?: number;
  /** Injected in tests, which must not touch the network. */
  request?: (url: string, options: RequestOptions) => Promise<Response>;
}

export interface Sent {
  /** The HTTP method, and the MCP method of a message. */
  verb: "POST" | "GET" | "DELETE";
  method?: McpMethod;
  words: string;
}

export interface Channel {
  send(method: McpMethod, params?: Record<string, unknown>, era?: Era): Promise<Answer>;
  /** Asks an earlier server for the stream on which it would send its notices. */
  listen(): Promise<Answer>;
  /** Ends the session an earlier server opened; nothing is sent when it opened none. */
  close(): Promise<void>;
  /** Every request, in order. */
  sent: Sent[];
}

const ACCEPT = "application/json, text/event-stream";
/** An error body is read for its code alone. */
const ERROR_BYTES = 64 * 1024;
/** No real schema nests this deep; what does could exhaust the stack of whatever reads it. */
const MAX_DEPTH = 200;

/** Who is asking, in the words of MCP: the name and version the `User-Agent` has, and the page. */
const CLIENT = { name: SCANNER_NAME, version: SCANNER_VERSION, websiteUrl: SCANNER_PAGE };

const KNOWN: ReadonlySet<string> = new Set(MCP_METHODS);

function tooDeep(value: unknown): boolean {
  let level: unknown[] = [value];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > MAX_DEPTH) return true;
    level = level.flatMap((v) => (v && typeof v === "object" ? Object.values(v) : []));
  }
  return false;
}

class TooLarge extends Error {}

/** The `data` of each event of a stream, as it arrives (WHATWG HTML §9.2.6). */
async function* eventsOf(res: Response, maxBytes: number): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let rest = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return; // an event without the blank line after it is not one
      size += value.byteLength;
      if (size > maxBytes) throw new TooLarge();
      rest += decoder.decode(value, { stream: true });
      // a CR at the end may be the first half of a CRLF
      const lines = rest.split(/\r\n|\n|\r(?!$)/);
      rest = lines.pop() ?? "";
      for (const line of lines) {
        if (line === "") {
          const event = data.join("\n");
          data = [];
          if (event !== "") yield event;
        } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The messages in one JSON text. Revision 2025-03-26 allowed several in an array. */
const messagesOf = (text: string): Record<string, unknown>[] => {
  const value = parsed(text);
  return (Array.isArray(value) ? value : [value]).filter(isObject);
};

const errorCode = (message: Record<string, unknown> | undefined): number | undefined => {
  const code = isObject(message?.error) ? message.error.code : undefined;
  return Number.isSafeInteger(code) ? (code as number) : undefined;
};

/** The answer a failure leaves: what went wrong, in the scanner's own words. */
function failure(error: FetchError, status: number | null, detail?: string): Answer {
  const words =
    status === null
      ? httpWord({ url: "", status, ok: false, error, detail })
      : `HTTP ${status}${error === "rate-limit" ? "" : `, ${error}`}`;
  const out: Answer = { kind: "failed", words, status };
  if (isTransient({ error })) out.transient = true;
  if (error === "rate-limit") out.limit = true;
  return out;
}

export function openChannel(endpoint: string, options: ChannelOptions = {}): Channel {
  const request = options.request ?? pinnedRequest;
  const timeoutMs = Math.min(options.timeoutMs ?? MAX_ANSWER_MS, MAX_ANSWER_MS);
  const sent: Sent[] = [];
  let url = endpoint;
  let moved = false;
  let lastId = 0;
  /** What an earlier server handed out in its handshake. */
  let session: string | undefined;
  let chosen = EARLIER_REVISION;

  /** The answer in a body that came with a 2xx. */
  async function read(res: Response, id: number, method: McpMethod): Promise<Answer> {
    const { status } = res;
    const fine = `HTTP ${status}`;
    const unreadable = (why: string): Answer => ({
      kind: "unreadable",
      words: `${fine}, ${why}`,
      status,
    });
    const answerIn = (text: string): Answer | undefined => {
      for (const message of messagesOf(text)) {
        if (method === "subscriptions/listen" && typeof message.method === "string")
          return { kind: "notice", words: fine, status, notice: message };
        if (String(message.id) !== String(id) && !(message.error && message.id == null)) continue;
        if (tooDeep(message)) return unreadable("nested too deep");
        const code = errorCode(message);
        if (message.error)
          return {
            kind: "error",
            words: `${fine}, JSON-RPC error${code === undefined ? "" : ` ${code}`}`,
            status,
          };
        if (!isObject(message.result)) continue;
        const { resultType } = message.result;
        if (resultType !== undefined && resultType !== "complete")
          return unreadable("not a complete result");
        const bytes = Buffer.byteLength(text);
        return { kind: "result", words: fine, status, result: message.result, bytes };
      }
      return undefined;
    };
    try {
      if (/^text\/event-stream\b/i.test(res.headers.get("content-type") ?? "")) {
        for await (const event of eventsOf(decoded(res), MAX_ANSWER_BYTES)) {
          const answer = answerIn(event);
          if (answer) return answer;
        }
        return unreadable("stream ended without an answer");
      }
      const text = await readCapped(decoded(res), MAX_ANSWER_BYTES);
      if (text === undefined) throw new TooLarge();
      return answerIn(text) ?? unreadable("not an MCP answer");
    } catch (error) {
      if (error instanceof TooLarge) return unreadable("too-large");
      const why = classify(error).error;
      if (method === "subscriptions/listen" && why === "timeout")
        return { kind: "silent", words: `${fine}, no message in time`, status };
      return failure(why, status);
    }
  }

  /** Where a 307 or 308 on the same host leads: the one redirect that keeps the message. */
  function target(res: Response): string | undefined {
    const location = res.headers.get("location");
    if (moved || (res.status !== 307 && res.status !== 308) || !location) return undefined;
    if (!URL.canParse(location, url)) return undefined;
    const next = new URL(location, url);
    return next.protocol === "https:" && next.host === new URL(url).host ? next.href : undefined;
  }

  async function exchange(
    verb: Sent["verb"],
    headers: Record<string, string>,
    message?: { id?: number; method: McpMethod; body: string },
  ): Promise<Answer> {
    const log = (answer: Answer): Answer => {
      sent.push({ verb, ...(message && { method: message.method }), words: answer.words });
      return answer;
    };
    const all: Record<string, string> = { Accept: ACCEPT, "User-Agent": USER_AGENT, ...headers };
    if (message) {
      all["Content-Type"] = "application/json";
      all["Content-Length"] = String(Buffer.byteLength(message.body));
    }
    for (;;) {
      const refusal = options.refuse?.(url);
      // nothing went out, so it is not among the requests
      if (refusal)
        return { kind: "withheld", words: `not requested (${refusal.detail})`, status: null };
      if (sent.length >= MAX_MESSAGES) throw new Error(`more than ${MAX_MESSAGES} requests`);
      let res: Response;
      try {
        res = await request(url, {
          method: verb,
          headers: all,
          signal: AbortSignal.timeout(timeoutMs),
          ...(message && { body: message.body }),
        });
      } catch (error) {
        const { error: why, detail } = classify(error);
        return log(failure(why, null, detail));
      }
      const { status } = res;
      const drop = () => res.body?.cancel().catch(() => {});
      if (message?.method === "initialize") {
        const id = res.headers.get("mcp-session-id");
        // the header may hold visible ASCII only; anything else is not sent back
        if (id && /^[\x21-\x7e]{1,4096}$/.test(id)) session = id;
      }
      if (status >= 300 && status < 400) {
        await drop();
        const next = target(res);
        const location = res.headers.get("location") ?? "";
        const to = URL.canParse(location, url) ? ` to ${new URL(location, url).host}` : "";
        const words = `HTTP ${status}, redirect`;
        if (!next)
          return log({ kind: "unreadable", words: `${words} (not followed${to})`, status });
        log({ kind: "unreadable", words, status });
        // later messages go straight to where this one was sent on to
        url = next;
        moved = true;
        continue;
      }
      if (status === 401 || (status === 403 && res.headers.has("www-authenticate"))) {
        await drop();
        return log({ kind: "sign-in", words: `HTTP ${status}`, status });
      }
      if (status === 403) {
        await drop();
        return log({ kind: "forbidden", words: "HTTP 403", status });
      }
      if (status === 429 || status >= 500) {
        await drop();
        return log(failure(status === 429 ? "rate-limit" : "server-error", status));
      }
      if (status >= 400) {
        const text = await readCapped(decoded(res), ERROR_BYTES).catch(() => undefined);
        const code = errorCode(text === undefined ? undefined : messagesOf(text)[0]);
        const words = `HTTP ${status}${code === undefined ? "" : `, JSON-RPC error ${code}`}`;
        return log({ kind: "error", words, status });
      }
      if (message?.id !== undefined) return log(await read(res, message.id, message.method));
      const stream = /^text\/event-stream\b/i.test(res.headers.get("content-type") ?? "");
      await drop();
      return log({ kind: stream ? "stream" : "accepted", words: `HTTP ${status}`, status });
    }
  }

  const sessionHeaders = (): Record<string, string> => ({
    "MCP-Protocol-Version": chosen,
    ...(session !== undefined && { "MCP-Session-Id": session }),
  });

  return {
    sent,
    async send(method, params = {}, era = "current") {
      if (!KNOWN.has(method)) throw new Error(`the scanner does not send "${method}"`);
      const notification = method.startsWith("notifications/");
      const id = notification ? undefined : ++lastId;
      const meta = {
        "io.modelcontextprotocol/protocolVersion": CURRENT_REVISION,
        "io.modelcontextprotocol/clientInfo": CLIENT,
        "io.modelcontextprotocol/clientCapabilities": {},
      };
      const body = JSON.stringify({
        jsonrpc: "2.0",
        ...(id !== undefined && { id }),
        method,
        ...(era === "current"
          ? { params: { ...params, _meta: meta } }
          : Object.keys(params).length > 0 && { params }),
      });
      const headers =
        era === "current"
          ? { "MCP-Protocol-Version": CURRENT_REVISION, "Mcp-Method": method }
          : method === "initialize"
            ? {}
            : sessionHeaders();
      const answer = await exchange("POST", headers, { id, method, body });
      if (method === "initialize" && typeof answer.result?.protocolVersion === "string") {
        const { protocolVersion } = answer.result;
        if (/^\d{4}-\d{2}-\d{2}$/.test(protocolVersion)) chosen = protocolVersion;
      }
      return answer;
    },
    listen: () => exchange("GET", { ...sessionHeaders(), Accept: "text/event-stream" }),
    async close() {
      if (session === undefined) return;
      await exchange("DELETE", sessionHeaders());
      session = undefined;
    },
  };
}

/** The parameters of the handshake with an earlier server. */
export const HANDSHAKE = {
  protocolVersion: EARLIER_REVISION,
  capabilities: {},
  clientInfo: CLIENT,
};
