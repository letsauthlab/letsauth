import type { Dataset } from "../lib/data";
import { newestSurface } from "../lib/surfaces";
import {
  type AuthClass,
  type DocumentKind,
  declaredFields,
  type MetadataSurface,
  type SurfaceDocument,
  surfaceSchema,
} from "../schema";
import { endpointTried, evidence, httpWord, recordOf, wellKnownRequests } from "./checks";
import { isTransient } from "./fetch";
import type { Probe, RequestRecord } from "./probe";
import { OBSERVER } from "./version";

/**
 * The surface record of one scan (022): what the server declared, copied field by field from a
 * closed list, and how it signs clients in as far as the scan can tell. Judges nothing; the
 * answers are worked out by `src/lib/facts.ts` when the site is built.
 */

export interface SurfaceScan {
  record: MetadataSurface;
  /** The documents (`documentKey`), or `auth`, that rest on a request that failed on the way. */
  unreached: string[];
  /** Why the record cannot be written: a value the schema refuses. */
  problem?: string;
}

/** Names a document within a record: its kind, and the issuer where there can be several. */
export const documentKey = (d: Pick<SurfaceDocument, "kind"> & { issuer?: string }): string =>
  d.issuer === undefined ? d.kind : `${d.kind} ${d.issuer}`;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const objects = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter(isObject) : [];

/** The fields of a Server Card that say how to connect, gathered over its addresses. */
function cardFields(card: Record<string, unknown>): Record<string, unknown> {
  const remotes = objects(card.remotes);
  const gathered = {
    remotes: remotes.map((r) => r.url),
    supportedProtocolVersions: remotes.flatMap((r) => r.supportedProtocolVersions ?? []),
    extensions: remotes.flatMap((r) =>
      isObject(r.extensionsInfo) ? Object.keys(r.extensionsInfo) : [],
    ),
  };
  return {
    name: card.name,
    ...Object.fromEntries(Object.entries(gathered).filter(([, list]) => list.length > 0)),
  };
}

const catalogFields = (catalog: Record<string, unknown>): Record<string, unknown> => ({
  specVersion: catalog.specVersion,
  serverCards: objects(catalog.entries).filter((e) => e.type === "application/mcp-server-card+json")
    .length,
});

/**
 * The recorded fields of a document. A set is sorted, because its order means nothing and may
 * change with every answer; the order of `authorization_servers` is the server's own. A value of
 * another form is named, never copied.
 */
export function declared(
  kind: DocumentKind,
  doc: Record<string, unknown>,
): { declares: Record<string, unknown>; malformed?: string[] } {
  const declares: Record<string, unknown> = {};
  const malformed: string[] = [];
  for (const [field, schema] of Object.entries(declaredFields[kind].shape)) {
    let value = doc[field];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && field !== "authorization_servers")
      value = [...new Set(value)].sort();
    const parsed = schema.safeParse(value);
    if (parsed.success) declares[field] = parsed.data;
    else malformed.push(field);
  }
  return malformed.length > 0 ? { declares, malformed: malformed.sort() } : { declares };
}

/** The answer to a request, without the query of a redirect, which can be new on every request. */
function answerOf(rec: RequestRecord | undefined): string {
  const word = httpWord(rec);
  if (rec?.error === "redirect") return word.replace(/\?[^\s)]*/g, "").slice(0, 300);
  // found, but not the document it should be: the reason, without the page it came with
  return (!rec?.error && !rec?.ok && rec?.detail ? `${word}, ${rec.detail}` : word).slice(0, 300);
}

/**
 * How the server signs clients in (009, 022). `none` needs an answer only an open endpoint gives:
 * an event stream, or JSON for the POST. A web page at the same address says nothing. A bare 401
 * may guard an API key as well as an OAuth token.
 */
export function authSeen(p: Probe): { class: AuthClass; evidence: string } {
  if (p.prm)
    return {
      class: "oauth",
      evidence: evidence(p.prm.url, recordOf(p, p.prm.url), "protected resource metadata found"),
    };
  const last = p.challengeLast;
  const url = last?.url ?? p.target;
  if (p.challenge?.resourceMetadata)
    return {
      class: "oauth",
      evidence: evidence(
        url,
        last,
        `WWW-Authenticate resource_metadata: ${p.challenge.resourceMetadata}`,
      ),
    };
  if (p.challengeOutcome === "found")
    return {
      class: "unknown",
      evidence: evidence(url, last, "asks for credentials, not saying whether OAuth or an API key"),
    };
  const open = p.endpointRequests.find(
    (r) =>
      r.status === 200 &&
      (r.contentType === "text/event-stream" ||
        (r.method === "POST" && r.contentType === "application/json")),
  );
  if (open)
    return {
      class: "none",
      evidence: evidence(url, open, `answered without credentials (${endpointTried(p)})`),
    };
  return {
    class: "unknown",
    evidence: evidence(url, last, `no sign-in asked for, none ruled out (${endpointTried(p)})`),
  };
}

type Loose = {
  kind: DocumentKind;
  issuer?: string;
  url: string;
  answer: string;
  declares?: Record<string, unknown>;
  malformed?: string[];
};

/** The record of a probe; `server` is the listed server, or a placeholder that is never written. */
export function surfaceOf(
  p: Probe,
  { server, now }: { server: string | undefined; now: string },
): SurfaceScan {
  const documents: Loose[] = [];
  const unreached: string[] = [];
  const add = (doc: Loose, failed: boolean) => {
    documents.push(doc);
    if (failed) unreached.push(documentKey(doc));
  };

  const well = wellKnownRequests(p);
  // what was refused for its content says more than the last place that had nothing
  const missed =
    (p.prmInvalid?.withheld ? undefined : p.prmInvalid) ?? p.pointerLast ?? p.wellKnownLast;
  const prmFailed =
    well.some(isTransient) ||
    (!p.prm && (isTransient(p.pointerLast) || p.endpointRequests.some(isTransient)));
  const prm: Loose = {
    kind: "protected-resource",
    url: p.prm?.url ?? missed?.url ?? p.target,
    answer: answerOf(p.prm ? recordOf(p, p.prm.url) : missed),
    ...(p.prm ? declared("protected-resource", p.prm.doc) : {}),
  };
  add(prm, prmFailed);

  const named = (prm.declares?.authorization_servers ?? []) as string[];
  for (const read of p.issuers) {
    if (!named.includes(read.issuer)) continue; // the whole list is malformed
    const rec = read.as ? read.requests.find((r) => r.url === read.as?.url) : read.last;
    add(
      {
        kind: "authorization-server",
        issuer: read.issuer,
        url: read.as?.url ?? rec?.url ?? read.issuer,
        answer: answerOf(rec),
        ...(read.as ? declared("authorization-server", read.as.doc) : {}),
      },
      read.requests.some((r) => !r.url.endsWith("/robots.txt") && isTransient(r)),
    );
  }
  for (const [kind, read, fields] of [
    ["server-card", p.serverCard, cardFields],
    ["ai-catalog", p.aiCatalog, catalogFields],
  ] as const) {
    if (!read) continue;
    add(
      {
        kind,
        url: read.last.url,
        answer: answerOf(read.last),
        ...(read.doc ? declared(kind, fields(read.doc)) : {}),
      },
      isTransient(read.last),
    );
  }
  if (!p.prm && (prmFailed || p.endpointRequests.some(isTransient))) unreached.push("auth");

  const record = {
    server: server ?? "unlisted",
    view: "anonymous",
    endpoint: p.target,
    method: "passive-scan",
    observedAt: now,
    observedBy: OBSERVER,
    auth: authSeen(p),
    documents,
  } as MetadataSurface;
  const parsed = surfaceSchema.safeParse(record);
  if (parsed.success) return { record, unreached };
  const issue = parsed.error.issues[0];
  return { record, unreached, problem: `${issue?.path.join(".")}: ${issue?.message}` };
}

/** What a record says, without when and by whom it was seen. */
const content = (s: Pick<MetadataSurface, "endpoint" | "auth" | "documents">): string =>
  JSON.stringify([s.endpoint, s.auth, s.documents], (_, value: unknown) =>
    isObject(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );

export interface SurfaceDecision {
  append?: MetadataSurface;
  /** Why a record that differs is not written. */
  held?: string;
}

/**
 * The append rule for records: the first one is written, then one that says something new compared
 * with the scanner's last. A failure on the way is never new (spec 027): a part that could not be
 * reached counts as before, and when it was known before, nothing is written, so it is not lost.
 */
export function decideSurface(scan: SurfaceScan, data: Pick<Dataset, "surfaces">): SurfaceDecision {
  const { record: now, unreached, problem } = scan;
  if (problem) return { held: `not a valid record (${problem})` };
  const last = newestSurface(data, now.server);
  if (!last) return { append: now };
  const documents: SurfaceDocument[] = [];
  for (const doc of now.documents) {
    const key = documentKey(doc);
    const before = last.documents.find((d) => documentKey(d) === key);
    // read from the very place as last time: the failure was at a place that never had it
    const same = doc.declares && before?.declares && doc.url === before.url;
    if (!unreached.includes(key) || same) documents.push(doc);
    else if (before?.declares) return { held: `${key} could not be reached` };
    else documents.push(before ?? doc);
  }
  let { auth } = now;
  if (unreached.includes("auth")) {
    if (last.auth.class !== "unknown" && last.auth.class !== auth.class)
      return { held: "the sign-in could not be read" };
    auth = last.auth;
  }
  return content({ ...now, auth, documents }) === content(last) ? {} : { append: now };
}

/** What is new in a record, in words for the run summary. */
export function surfaceChanges(last: MetadataSurface | undefined, now: MetadataSurface): string {
  if (!last) return "first record";
  const out: string[] = [];
  if (last.endpoint !== now.endpoint) out.push("address");
  if (last.auth.class !== now.auth.class)
    out.push(`sign-in ${last.auth.class} to ${now.auth.class}`);
  const keys = new Set([...last.documents, ...now.documents].map(documentKey));
  for (const key of keys) {
    const a = last.documents.find((d) => documentKey(d) === key);
    const b = now.documents.find((d) => documentKey(d) === key);
    if (!a?.declares !== !b?.declares) out.push(`${key} ${b?.declares ? "found" : "gone"}`);
    const [x, y] = [a?.declares ?? {}, b?.declares ?? {}] as Record<string, unknown>[];
    if (!a?.declares || !b?.declares) continue;
    for (const field of Object.keys(declaredFields[b.kind].shape))
      if (JSON.stringify(x?.[field]) !== JSON.stringify(y?.[field])) out.push(field);
  }
  return out.length > 0 ? out.join(", ") : "answers only";
}
