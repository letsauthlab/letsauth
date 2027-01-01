import { type CheckResult, passiveFeatures, REPORT_VERSION, type Report } from "../scanner/report";
import { NOT_SCANNED, noOAuth, type Summary, summarize } from "../scanner/summary";
import { wellKnownPrmUrls } from "../scanner/urls";
import { SCANNER_ID } from "../scanner/version";
import type { Feature, FeatureRevision, MetadataSurface, Observation, Server } from "../schema";
import {
  CATEGORY_ORDER,
  currentRevision,
  featureInRevision,
  getSpec,
  observationsFor,
} from "./atlas";
import { authOf, isNoOAuth } from "./classes";
import type { Dataset } from "./data";
import { newestSurface } from "./surfaces";

/**
 * The scanner as a view on the model, for the pages: the report for a server is the set of its
 * newest scanner observations per passive feature under the current revision, summarized at render
 * time. Nothing here contacts a server; the modules imported from `src/scanner/` are pure.
 */

export interface PassiveCheck {
  feature: Feature;
  entry: FeatureRevision;
}

/** The features the scanner judges, in report order (server party first, then category, then id). */
export function passiveChecks(
  data: Dataset,
  revisionId = currentRevision(data).id,
): PassiveCheck[] {
  return passiveFeatures(data, revisionId).map((feature) => {
    const entry = featureInRevision(feature, revisionId);
    if (!entry)
      throw new Error(`feature "${feature.id}" is not defined in revision "${revisionId}"`);
    return { feature, entry };
  });
}

export interface ScanView {
  server: Server;
  revisionId: string;
  checks: CheckResult[];
  /** The newest date across the scanner's observations and its surface record; undefined when never scanned. */
  scannedAt?: string;
  scanned: boolean;
  summary: Summary;
  /** What the server declared at the newest scan that saw something new (022). */
  surface?: MetadataSurface;
}

/** True for an observation the scanner wrote (any version). */
export const isScannerObservation = (o: Observation) =>
  o.method === "passive-scan" && o.observedBy.startsWith("scanner@");
const isScanner = isScannerObservation;

/** The newest scanner observation for a cell, ignoring manual and documentation entries. */
export function newestScannerObservation(
  data: Dataset,
  serverId: string,
  featureId: string,
  revisionId: string,
): Observation | undefined {
  return observationsFor(data, serverId, featureId, revisionId).find(isScanner);
}

export function latestScan(
  data: Dataset,
  server: Server,
  revisionId = currentRevision(data).id,
): ScanView {
  const spec = getSpec(data);
  const revision = spec.revisions.find((r) => r.id === revisionId);
  if (!revision) throw new Error(`revision "${revisionId}" not found`);
  let scannedAt: string | undefined;
  const checks: CheckResult[] = passiveChecks(data, revisionId).map(({ feature, entry }) => {
    const obs = newestScannerObservation(data, server.id, feature.id, revisionId);
    if (obs && (!scannedAt || Date.parse(obs.observedAt) > Date.parse(scannedAt)))
      scannedAt = obs.observedAt;
    return {
      feature: feature.id,
      name: feature.name,
      party: feature.party,
      level: entry.level,
      levelNote: entry.levelNote,
      section: entry.section,
      citation: revision.url,
      status: obs?.status ?? "unknown",
      evidence: obs?.evidence ?? "",
      observedAt: obs?.observedAt,
    };
  });
  // a server without OAuth has a surface record and no observation of the scanner (022)
  const observed = scannedAt !== undefined;
  const surface = newestSurface(data, server.id);
  if (surface && (!scannedAt || Date.parse(surface.observedAt) > Date.parse(scannedAt)))
    scannedAt = surface.observedAt;
  const auth = authOf(server, surface).value;
  return {
    server,
    revisionId,
    surface,
    checks,
    scannedAt,
    scanned: scannedAt !== undefined,
    summary: isNoOAuth(auth) ? noOAuth(auth) : observed ? summarize(checks) : NOT_SCANNED,
  };
}

/** Every listed server with its view, by name. Never ordered by the scan (017 FR-004). */
export function scannerIndex(data: Dataset, revisionId = currentRevision(data).id): ScanView[] {
  return data.servers
    .filter((s) => !s.withdrawn)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((server) => latestScan(data, server, revisionId));
}

/** Counts for the index head. */
export function scannerFacts(views: ScanView[]) {
  const scanned = views.filter((v) => v.scanned);
  const newest = scanned
    .map((v) => v.scannedAt ?? "")
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .at(-1);
  return { servers: views.length, scanned: scanned.length, newest };
}

/** The recorded report (contracts/report.md) for a listed server. */
export function reportFromView(view: ScanView, generatedAt = new Date().toISOString()): Report {
  return {
    version: REPORT_VERSION,
    scanner: SCANNER_ID,
    generatedAt,
    recorded: true,
    target: { url: view.server.url, server: view.server.id },
    revision: { spec: "mcp-authorization", revision: view.revisionId },
    method: "passive-scan",
    requests: [],
    discovered: null,
    checks: view.checks,
    summary: view.summary,
    observations: [],
    surface: view.surface ? { record: view.surface, unreached: [] } : null,
  };
}

/** One request of the ladder as the report's evidence records it (M12). */
export interface LadderLine {
  method: "GET" | "POST";
  url: string;
  /**
   * The answer as the evidence words it: `HTTP 200`, `HTTP 302, redirect`, `timeout`, or
   * `not requested, robots.txt` for a request the host's rules kept back (028).
   */
  answer: string;
  /**
   * What the checks read from the answer: the endpoint's status and challenge header, a
   * document's fields by name, `status` when nothing more was read, or `nothing` when the
   * request was not sent.
   */
  read: string[];
}

const EVIDENCE = /^(https:\/\/\S+) — ([^;]+?)(?:; (.*))?$/s;
/** A field a check names first in its note: `issuer: …`, `scopes_supported without …`. */
const FIELD = /^(WWW-Authenticate|issuer|resource|[a-z]+(?:_[a-z]+)+)(?=[: ])/;
/** The endpoint ladder in words, as checks.ts writes it: `GET HTTP 405, POST HTTP 400`. */
const LADDER_STEP = /\b(GET|POST) (HTTP \d{3}|not requested|[a-z-]+)/g;
const NOT_REQUESTED = "not requested";

const sameUrl = (a: string, b: string) => {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return a === b;
  }
};

/** The answer without the detail in brackets: `HTTP 302, redirect (not followed to …)`. */
const shortAnswer = (answer: string) => answer.replace(/\s*\(.*\)$/s, "").trim();

/**
 * The requests behind a report, in the order the scanner makes them: protected resource
 * metadata (path-aware, then root), the endpoint (GET, then POST), any other document (the
 * challenge's pointer), then the authorization server, then what only the facts use (022). Read
 * from the evidence of the newest scanner observation of each check and from the newest surface
 * record; one line per method and address, the newest answer wins.
 * A recorded report keeps no request log of its own (`requests` is empty), so the evidence is
 * what it records.
 */
export function requestLadder(view: ScanView): LadderLine[] {
  const target = view.server.url;
  const prm = wellKnownPrmUrls(target);
  const lines = new Map<string, LadderLine & { at: number; order: number }>();
  let order = 0;
  const add = (method: "GET" | "POST", url: string, answer: string, at: number, field?: string) => {
    const key = `${method} ${url}`;
    const line = lines.get(key);
    if (!line || at > line.at) {
      lines.set(key, { method, url, answer, read: [], at, order: line?.order ?? order++ });
    }
    const current = lines.get(key);
    if (current && field && current.answer === answer && !current.read.includes(field)) {
      current.read.push(field);
    }
  };
  const fromEvidence = (evidence: string, observedAt: string) => {
    const m = evidence.match(EVIDENCE);
    if (!m?.[1] || !m[2]) return;
    const [, url, answer, note = ""] = m;
    const at = Date.parse(observedAt);
    if (sameUrl(url, target)) {
      const steps = [...note.matchAll(LADDER_STEP)];
      if (steps.length > 0) {
        for (const [, method, word] of steps) add(method as "GET" | "POST", url, word ?? "", at);
        return;
      }
      add("GET", url, shortAnswer(answer), at);
      return;
    }
    add("GET", url, shortAnswer(answer), at, note.match(FIELD)?.[1]);
  };
  for (const check of view.checks)
    if (check.observedAt) fromEvidence(check.evidence, check.observedAt);
  // the surface record (022) adds the documents no check reads, and the fields of those they do
  const facts = new Map<string, number>();
  if (view.surface) {
    const { auth, documents, observedAt } = view.surface;
    if (![...lines.values()].some((l) => sameUrl(l.url, target)))
      fromEvidence(auth.evidence, observedAt);
    documents.forEach((doc, i) => {
      const known = lines.get(`GET ${doc.url}`);
      const answer = shortAnswer(doc.answer);
      if (!known) {
        add("GET", doc.url, answer, Date.parse(observedAt));
        facts.set(doc.url, i);
      }
      const line = known ?? lines.get(`GET ${doc.url}`);
      for (const field of Object.keys(doc.declares ?? {}))
        if (line?.answer === answer && !line.read.includes(field)) line.read.push(field);
    });
  }
  const stage = (url: string) => {
    const i = prm.findIndex((p) => sameUrl(p, url));
    if (i >= 0) return i;
    if (sameUrl(url, target)) return 10;
    if (facts.has(url)) return 40 + (facts.get(url) ?? 0);
    if (/\/\.well-known\/(oauth-authorization-server|openid-configuration)/.test(url)) return 30;
    return 20;
  };
  return [...lines.values()]
    .sort(
      (a, b) =>
        stage(a.url) - stage(b.url) ||
        (a.method === b.method ? 0 : a.method === "GET" ? -1 : 1) ||
        a.order - b.order,
    )
    .map(({ method, url, answer, read }) => {
      if (answer === NOT_REQUESTED)
        return { method, url, answer: `${NOT_REQUESTED}, robots.txt`, read: ["nothing"] };
      const fields = sameUrl(url, target) ? ["status", "WWW-Authenticate"] : ["status"];
      return { method, url, answer, read: read.length > 0 ? read : fields };
    });
}

/** The requirements the scanner does not judge (active or manual), for the report page's note. */
export function unscannedFeatures(data: Dataset, revisionId = currentRevision(data).id): Feature[] {
  return data.features
    .filter(
      (f) => f.party !== "client" && f.observable !== "passive" && featureInRevision(f, revisionId),
    )
    .sort(
      (a, b) =>
        CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) ||
        a.id.localeCompare(b.id),
    );
}
