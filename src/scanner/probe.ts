import { type Challenge, parseChallenge } from "./challenge";
import { ENDPOINT_LADDER, endpointNote, MAX_ISSUERS } from "./discovery";
import {
  type FetchError,
  type Fetcher,
  type FetchMethod,
  type FetchMode,
  type FetchResult,
  isTransient,
  methodOf,
} from "./fetch";
import type { Guard } from "./guard";
import { type Robots, readRobots } from "./robots";
import { aiCatalogUrl, serverCardUrl, wellKnownAsUrls, wellKnownPrmUrls } from "./urls";

/**
 * Reads the public metadata of one MCP server: the protected resource metadata at its two
 * well-known locations; the challenge the endpoint returns to an unauthenticated request (008),
 * asked in the ladder `discovery.ts` declares (010); when no well-known document exists, the
 * document the challenge points at; then the first authorization server's metadata at its three
 * locations. The checks judge those. Then, for the facts alone (022), the metadata of further
 * authorization servers, the Server Card and the catalogue. Records every request, judges nothing.
 *
 * Every request goes through `ask`, which reads the host's robots.txt first and sends nothing the
 * file disallows (028).
 */

export interface RequestRecord {
  url: string;
  /** Absent means GET. */
  method?: FetchMethod;
  status: number | null;
  /** True when a document was fetched: a JSON object, or a robots.txt. */
  ok: boolean;
  contentType?: string;
  error?: FetchError;
  detail?: string;
  /** True when robots.txt kept back this URL, or the target of its redirect (028). */
  withheld?: true;
}

export type Outcome = "found" | "absent" | "error";

export type PrmLocation = "path-aware" | "root" | "challenge";

export interface PrmInfo {
  url: string;
  location: PrmLocation;
  doc: Record<string, unknown>;
  resource?: string;
  authorizationServers: string[];
  scopesSupported?: string[];
}

export interface AsInfo {
  issuer: string;
  url: string;
  doc: Record<string, unknown>;
  /** Every `*_endpoint` and `jwks_uri` value that is a string, by field name. */
  endpoints: Record<string, string>;
  codeChallengeMethodsSupported?: string[];
  clientIdMetadataDocumentSupported?: unknown;
  registrationEndpoint?: string;
  authorizationResponseIssParameterSupported?: unknown;
  /** RFC 8414 `scopes_supported`, when the field is an array of strings. */
  scopesSupported?: string[];
}

/** The endpoint's answer to the decisive unauthenticated request (008, 010). */
export interface ChallengeInfo extends Challenge {
  url: string;
  status: number;
  /** The request that got this answer. */
  method: FetchMethod;
  /** The ladder step (`discovery.ts`) that got it. */
  step: string;
  /** The WWW-Authenticate header as received; absent when the server sent none. */
  header?: string;
}

/** A document the facts are read from: the request that decided, and the document when it is one. */
export interface DocumentRead {
  last: RequestRecord;
  doc?: Record<string, unknown>;
}

export interface Probe {
  target: string;
  requests: RequestRecord[];
  /**
   * The requests whose answers only the facts use (022). They are kept apart so that no check can
   * take one for its own: the catalogue is often on the host the checks look at.
   */
  factRequests: RequestRecord[];
  /** The PRM judged: the well-known document when found, else the one the challenge points at. */
  prm?: PrmInfo;
  /** Rejected metadata retained as evidence, never used to discover an issuer. */
  prmInvalid?: RequestRecord;
  /** Whether any PRM was found, by either route. */
  prmOutcome: Outcome;
  /** The last request made for the PRM, by either route: the decisive one when absent or in error. */
  prmLast?: RequestRecord;
  /** The well-known locations alone. */
  wellKnownOutcome: Outcome;
  wellKnownLast?: RequestRecord;
  /** found: the endpoint answered 401. absent: any other definite status. error: no answer. */
  challengeOutcome: Outcome;
  /** The decisive request of the ladder: the 401, or the last step tried. */
  challengeLast?: RequestRecord;
  /** Every request of the endpoint ladder, in order. */
  endpointRequests: RequestRecord[];
  challenge?: ChallengeInfo;
  /** A note for the maintainer when the listed URL itself looks stale; never an observation. */
  endpointNote?: string;
  /** The fetch of the challenge's `resource_metadata` pointer, when one was followed. */
  pointerOutcome?: Outcome;
  pointerLast?: RequestRecord;
  /** The issuer judged, when the PRM named one. */
  issuer?: string;
  as?: AsInfo;
  asOutcome: Outcome | "no-issuer";
  asLast?: RequestRecord;
  /** Every authorization server read, in the order the PRM names them; the first is the judged one. */
  issuers: (AsCacheEntry & { issuer: string })[];
  /** Issuers the PRM named beyond `MAX_ISSUERS`; not read. */
  othersNotChecked: string[];
  /** Absent when it was not looked for: an SSE server, or an endpoint that could not be reached. */
  serverCard?: DocumentRead;
  aiCatalog?: DocumentRead;
}

/** One authorization server's metadata is fetched once per run even when many servers share it. */
export interface AsCacheEntry {
  requests: RequestRecord[];
  as?: AsInfo;
  outcome: Outcome;
  last?: RequestRecord;
}

export interface ProbeOptions {
  fetcher: Fetcher;
  /** Runs on the issuer and on the challenge's pointer before they are fetched; the target is guarded by the caller. */
  guard?: Guard;
  asCache?: Map<string, AsCacheEntry>;
  /** The robots.txt of each host, by origin: read once per round however many servers share it. */
  robotsCache?: Map<string, Robots>;
  /** False for an SSE server: the Server Card's address is defined for streamable HTTP only. */
  serverCard?: boolean;
}

/** One probe's way to the network. */
interface Session extends ProbeOptions {
  robotsCache: Map<string, Robots>;
  /** The origins whose robots.txt this probe has put on record. */
  recorded: Set<string>;
}

function toRecord(r: FetchResult): RequestRecord {
  const rec: RequestRecord = {
    url: r.url,
    status: r.status,
    ok: r.kind === "found" && (r.json !== undefined || r.text !== undefined),
  };
  if (r.method && r.method !== "GET") rec.method = r.method;
  if (r.contentType) rec.contentType = r.contentType;
  if (r.error) rec.error = r.error;
  if (r.detail) rec.detail = r.detail;
  if (r.withheld) rec.withheld = true;
  return rec;
}

/**
 * The only way a probe requests anything (028): the host's robots.txt first, then the URL, if the
 * file allows it. Both go on record; a URL that was not requested is recorded with the reason.
 */
async function ask(
  url: string,
  mode: FetchMode,
  session: Session,
  requests: RequestRecord[],
): Promise<{ result: FetchResult; rec: RequestRecord }> {
  const { origin } = new URL(url);
  let robots = session.robotsCache.get(origin);
  if (!robots) {
    robots = await readRobots(origin, session.fetcher);
    session.robotsCache.set(origin, robots);
  }
  if (!session.recorded.has(origin)) {
    session.recorded.add(origin);
    requests.push(toRecord(robots.answer));
  }
  const { refuse } = robots;
  const refusal = refuse(url);
  let result: FetchResult;
  if (refusal) {
    result = { url, kind: "error", status: null, ...refusal, withheld: true };
    if (methodOf(mode) === "POST") result.method = "POST";
  } else result = await session.fetcher(url, mode, (next) => refuse(next)?.detail);
  const rec = toRecord(result);
  requests.push(rec);
  return { result, rec };
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((v) => typeof v === "string") ? (value as string[]) : undefined;
}

/**
 * Tries locations in order; stops at the first JSON object. It also stops at a location that
 * robots.txt keeps it from reading: the next one is only second choice, and what it says or lacks
 * would be judged as if the first had nothing (028).
 */
async function fetchFirst(
  urls: string[],
  session: Session,
  requests: RequestRecord[],
  validate?: (doc: Record<string, unknown>, url: string) => string | undefined,
): Promise<{
  outcome: Outcome;
  result?: FetchResult;
  last?: RequestRecord;
  invalid?: RequestRecord;
}> {
  let invalid: RequestRecord | undefined;
  let sawError = false;
  let last: RequestRecord | undefined;
  for (const url of urls) {
    const { result, rec } = await ask(url, "json", session, requests);
    last = rec;
    if (result.kind === "found") {
      const issue = result.json && validate?.(result.json, url);
      if (!issue) return { outcome: "found", result, last, invalid };
      last.ok = false;
      last.detail = issue;
      invalid ??= last;
    }
    if (result.kind === "error") sawError = true;
    if (result.withheld) break;
  }
  return { outcome: sawError ? "error" : "absent", last, invalid };
}

export function endpointsOf(doc: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(doc)) {
    if ((key.endsWith("_endpoint") || key === "jwks_uri") && typeof value === "string")
      out[key] = value;
  }
  return out;
}

async function probeAs(issuer: string, options: Session): Promise<AsCacheEntry> {
  const cached = options.asCache?.get(issuer);
  if (cached) return cached;
  const requests: RequestRecord[] = [];
  let entry: AsCacheEntry;
  if (options.guard) {
    const g = await options.guard(issuer);
    if (!g.ok) {
      const last: RequestRecord = {
        url: issuer,
        status: null,
        ok: false,
        error: g.unresolved ? "connection" : "refused",
        detail: g.reason,
      };
      requests.push(last);
      entry = { requests, outcome: "error", last };
      options.asCache?.set(issuer, entry);
      return entry;
    }
  }
  let urls: string[];
  try {
    urls = wellKnownAsUrls(issuer);
  } catch {
    const last: RequestRecord = {
      url: issuer,
      status: null,
      ok: false,
      error: "refused",
      detail: "issuer is not a valid URL",
    };
    requests.push(last);
    entry = { requests, outcome: "error", last };
    options.asCache?.set(issuer, entry);
    return entry;
  }
  const { outcome, result, last } = await fetchFirst(urls, options, requests);
  if (outcome === "found" && result?.json) {
    const doc = result.json;
    const as: AsInfo = {
      issuer,
      url: result.url,
      doc,
      endpoints: endpointsOf(doc),
      codeChallengeMethodsSupported: stringList(doc.code_challenge_methods_supported),
      clientIdMetadataDocumentSupported: doc.client_id_metadata_document_supported,
      registrationEndpoint:
        typeof doc.registration_endpoint === "string" ? doc.registration_endpoint : undefined,
      authorizationResponseIssParameterSupported:
        doc.authorization_response_iss_parameter_supported,
      scopesSupported: stringList(doc.scopes_supported),
    };
    entry = { requests, as, outcome, last };
  } else {
    entry = { requests, outcome, last };
  }
  options.asCache?.set(issuer, entry);
  return entry;
}

function refusedRecord(url: string, refusal: { reason: string; unresolved?: true }): RequestRecord {
  return {
    url,
    status: null,
    ok: false,
    error: refusal.unresolved ? "connection" : "refused",
    detail: refusal.reason,
  };
}

function prmInfoOf(result: FetchResult, location: PrmLocation): PrmInfo | undefined {
  if (!result.json) return undefined;
  const doc = result.json;
  return {
    url: result.url,
    location,
    doc,
    resource: typeof doc.resource === "string" ? doc.resource : undefined,
    authorizationServers: stringList(doc.authorization_servers) ?? [],
    scopesSupported: stringList(doc.scopes_supported),
  };
}

/** RFC 9728 §§2, 3.3: required HTTPS identifier, exactly bound to the discovery route. */
export function validateResource(
  doc: Record<string, unknown>,
  expected: string,
): string | undefined {
  if (typeof doc.resource !== "string") return "resource: missing or not a string";
  try {
    const resource = new URL(doc.resource);
    if (resource.protocol !== "https:" || resource.hash || resource.username || resource.password)
      return "resource: must be an HTTPS identifier without credentials or a fragment";
  } catch {
    return "resource: not a valid URL";
  }
  return doc.resource === expected
    ? undefined
    : `resource: ${doc.resource}; expected exactly ${expected}`;
}

/** SEP-2127: a card has a reverse-DNS name and a version. A catch-all page that is JSON has neither. */
const notACard = (doc: Record<string, unknown>): string | undefined =>
  typeof doc.name === "string" &&
  /^[\w.-]+\/[\w.-]+$/.test(doc.name) &&
  typeof doc.version === "string"
    ? undefined
    : "not a Server Card: name or version missing";

const notACatalog = (doc: Record<string, unknown>): string | undefined =>
  typeof doc.specVersion === "string" && Array.isArray(doc.entries)
    ? undefined
    : "not an AI catalogue: specVersion or entries missing";

/** One optional document at one address (022). */
async function readDocument(
  url: string,
  mode: "server-card" | "ai-catalog",
  session: Session,
  requests: RequestRecord[],
  validate: (doc: Record<string, unknown>) => string | undefined,
): Promise<DocumentRead> {
  const { result, rec: last } = await ask(url, mode, session, requests);
  if (!result.json) return { last };
  const issue = validate(result.json);
  if (!issue) return { last, doc: result.json };
  last.ok = false;
  last.detail = issue;
  return { last };
}

export async function probe(target: string, options: ProbeOptions): Promise<Probe> {
  const requests: RequestRecord[] = [];
  const session: Session = {
    ...options,
    robotsCache: options.robotsCache ?? new Map(),
    recorded: new Set(),
  };
  const out: Probe = {
    target,
    requests,
    factRequests: [],
    prmOutcome: "absent",
    wellKnownOutcome: "absent",
    challengeOutcome: "absent",
    endpointRequests: [],
    asOutcome: "no-issuer",
    issuers: [],
    othersNotChecked: [],
  };

  // 1. the well-known locations
  const prmUrls = wellKnownPrmUrls(target);
  const endpoint = new URL(target);
  endpoint.search = "";
  endpoint.hash = "";
  const wellKnown = await fetchFirst(prmUrls, session, requests, (doc, url) =>
    validateResource(
      doc,
      prmUrls.length === 2 && url === prmUrls[0] ? endpoint.href : endpoint.origin,
    ),
  );
  out.prmInvalid = wellKnown.invalid;
  out.wellKnownOutcome = wellKnown.outcome;
  out.wellKnownLast = wellKnown.last;
  out.prmOutcome = wellKnown.outcome;
  out.prmLast = wellKnown.last;
  if (wellKnown.outcome === "found" && wellKnown.result) {
    const location =
      wellKnown.result.url === prmUrls[0] && prmUrls.length === 2 ? "path-aware" : "root";
    out.prm = prmInfoOf(wellKnown.result, location);
  }

  // 2. the endpoint: the unauthenticated ladder, headers only (008 FR-001, 010)
  const answers: FetchResult[] = [];
  for (const step of ENDPOINT_LADDER) {
    if (!step.when(answers)) continue;
    const { result: answer, rec } = await ask(target, step.mode, session, requests);
    answers.push(answer);
    out.endpointRequests.push(rec);
    out.challengeOutcome = answer.kind;
    out.challengeLast = rec;
    if (answer.status !== null && answer.kind !== "error") {
      const parsed = parseChallenge(answer.wwwAuthenticate);
      out.challenge = {
        url: answer.url,
        status: answer.status,
        method: answer.method ?? "GET",
        step: step.id,
        ...parsed,
      };
      if (answer.wwwAuthenticate) out.challenge.header = answer.wwwAuthenticate;
    }
    if (answer.kind === "found") break;
  }
  const note = endpointNote(answers);
  if (note) out.endpointNote = note;

  // 3. the pointer, only when the well-known locations gave nothing (008 FR-003)
  const pointer = out.challenge?.resourceMetadata;
  if (!out.prm && pointer) {
    let allowed = true;
    if (options.guard) {
      const g = await options.guard(pointer);
      if (!g.ok) {
        allowed = false;
        const last = refusedRecord(pointer, g);
        requests.push(last);
        out.pointerOutcome = "error";
        out.pointerLast = last;
      }
    }
    if (allowed) {
      const { result, rec: last } = await ask(pointer, "json", session, requests);
      out.pointerOutcome = result.kind;
      out.pointerLast = last;
      if (result.kind === "found" && result.json) {
        const issue = validateResource(result.json, out.challenge?.url ?? target);
        if (issue) {
          last.ok = false;
          last.detail = issue;
          out.prmInvalid = last;
          out.pointerOutcome = "absent";
        } else out.prm = prmInfoOf(result, "challenge");
      }
    }
    if (out.prm) {
      out.prmOutcome = "found";
    } else if (out.pointerOutcome === "error" || out.wellKnownOutcome === "error") {
      out.prmOutcome = "error";
    }
    out.prmLast = out.wellKnownLast?.withheld ? out.wellKnownLast : out.pointerLast;
  } else if (
    !out.prm &&
    (out.challengeLast?.withheld
      ? !out.wellKnownLast?.withheld
      : out.prmOutcome === "absent" && isTransient(out.challengeLast))
  ) {
    // the endpoint could not say where its metadata is, so nothing shows that there is none
    out.prmOutcome = "error";
    out.prmLast = out.challengeLast;
  }

  // 4. the first authorization server the PRM names
  const [first, ...others] = new Set(out.prm?.authorizationServers ?? []);
  if (first) {
    out.issuer = first;
    const entry = await probeAs(first, session);
    requests.push(...entry.requests);
    out.issuers.push({ issuer: first, ...entry });
    out.asOutcome = entry.outcome;
    out.asLast = entry.last;
    if (entry.as) out.as = entry.as;
  }

  // 5. for the facts alone (022): the other authorization servers, the Server Card, the catalogue
  const { factRequests } = out;
  for (const issuer of others.slice(0, MAX_ISSUERS - 1)) {
    const entry = await probeAs(issuer, session);
    factRequests.push(...entry.requests);
    out.issuers.push({ issuer, ...entry });
  }
  out.othersNotChecked = others.slice(MAX_ISSUERS - 1);
  // an endpoint that did not answer a moment ago is not asked for two documents more
  if (!isTransient(out.challengeLast)) {
    if (options.serverCard !== false)
      out.serverCard = await readDocument(
        serverCardUrl(target),
        "server-card",
        session,
        factRequests,
        notACard,
      );
    out.aiCatalog = await readDocument(
      aiCatalogUrl(target),
      "ai-catalog",
      session,
      factRequests,
      notACatalog,
    );
  }
  return out;
}
