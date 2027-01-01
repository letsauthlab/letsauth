import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { stringify } from "yaml";
import { currentCell } from "../lib/atlas";
import { AUTH_LABEL, authOf } from "../lib/classes";
import type { Dataset } from "../lib/data";
import { isScannerObservation, newestScannerObservation } from "../lib/scanner";
import type {
  MetadataSurface,
  Observation,
  ObservationMethod,
  ObservationStatus,
  Server,
  Surface,
} from "../schema";
import type { Report } from "./report";
import { unreachedHosts } from "./run";
import { surfaceChanges } from "./surface";
import { checkedBefore, OBSERVER } from "./version";

/**
 * The append rule (data-model.md): the scanner compares with its own last observation of the
 * cell, never with a person's. It appends when it has none, when its last one came from a version
 * with older checks (`CHECKS_SINCE`), or when status or evidence differ from what it sees now. A newer
 * manual or vendor-claim observation therefore stands until the scanner sees something new; when
 * such an observation disagrees with the scan, the cell is reported as held (`heldCells`).
 * A cell that rests on a request that failed on the way (`unreached`, spec 027) shows no change
 * of the server: it is written only when the scanner has no observation of it yet, or when it was
 * judged from the very document the last one was.
 * Nothing is ever edited or removed; the file is only ever extended at its end.
 */

/** Both were judged from one document: evidence starts with the URL that decided the status. */
function sameDocument(before: Observation, now: Observation): boolean {
  const source = (o: Observation) => o.evidence.split(" — ")[0];
  return now.status !== "unknown" && source(before) === source(now);
}

/** The observations of a report that the append rule says to write. */
export function toAppend(report: Report, data: Dataset): Observation[] {
  const serverId = report.target.server;
  if (!serverId) return [];
  if (!data.servers.some((s) => s.id === serverId)) {
    throw new Error(`server "${serverId}" not found`);
  }
  const unreached = new Set(report.checks.filter((c) => c.unreached).map((c) => c.feature));
  const out: Observation[] = [];
  for (const obs of report.observations) {
    if (!data.features.some((f) => f.id === obs.feature)) {
      throw new Error(`feature "${obs.feature}" not found`);
    }
    const mine = newestScannerObservation(data, serverId, obs.feature, obs.revision.revision);
    if (mine && unreached.has(obs.feature) && !sameDocument(mine, obs)) continue;
    if (
      !mine ||
      checkedBefore(mine.observedBy) ||
      mine.status !== obs.status ||
      mine.evidence !== obs.evidence
    ) {
      out.push(obs);
    }
  }
  return out;
}

/** A cell whose current observation is a person's and disagrees with what the scan sees. */
export interface HeldCell {
  feature: string;
  /** The status that stands in the atlas. */
  status: ObservationStatus;
  method: ObservationMethod;
  observedBy: string;
  /** What the scanner saw and did not write. */
  scanStatus: ObservationStatus;
}

/** The cells a run leaves to a newer human observation that disagrees with the scan. */
export function heldCells(report: Report, data: Dataset): HeldCell[] {
  const serverId = report.target.server;
  if (!serverId) return [];
  const server = data.servers.find((s) => s.id === serverId);
  if (!server) throw new Error(`server "${serverId}" not found`);
  const settled = new Set(toAppend(report, data).map((o) => o.feature));
  for (const c of report.checks) if (c.unreached) settled.add(c.feature);
  const out: HeldCell[] = [];
  for (const obs of report.observations) {
    if (settled.has(obs.feature)) continue;
    const feature = data.features.find((f) => f.id === obs.feature);
    if (!feature) throw new Error(`feature "${obs.feature}" not found`);
    const current = currentCell(
      data,
      server,
      feature,
      obs.revision.revision,
      obs.revision.spec,
    ).observation;
    if (current && !isScannerObservation(current) && current.status !== obs.status) {
      out.push({
        feature: obs.feature,
        status: current.status,
        method: current.method,
        observedBy: current.observedBy,
        scanStatus: obs.status,
      });
    }
  }
  return out;
}

/** One line for the maintainer when a scan could not reach a host, even at the second look. */
export function unreachedNote(
  report: Report,
  appended: readonly Observation[],
): string | undefined {
  const written = new Set(appended.map((o) => o.feature));
  const cells = report.checks.filter((c) => c.unreached);
  if (cells.length === 0) return undefined;
  const kept = cells.filter((c) => !written.has(c.feature)).length;
  return `could not reach ${unreachedHosts(report).join(", ")}; ${plural(kept, "cell")} left as last observed`;
}

/** Appends entries to a server's list (`data/observations/`, `data/surfaces/`), creating the file. */
export function appendEntries(filePath: string, entries: readonly (Observation | Surface)[]): void {
  if (entries.length === 0) return;
  const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
  const text = stringify(entries, { lineWidth: 0 });
  const prefix = existing === "" || existing.endsWith("\n") ? existing : `${existing}\n`;
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${prefix}${text}`);
}

/**
 * One line for the maintainer when what the endpoint answered contradicts the class the server file
 * states (009). Never an observation; the class is corrected in the server file, by pull request.
 * Where the file states none, or `unknown`, the site shows what the scan saw, so there is nothing
 * to correct (022).
 */
export function authNote(report: Report, server: Server): string | undefined {
  const suggestion = report.discovered?.authSuggestion;
  const stated = authOf(server).value;
  if (!suggestion || stated === "unknown" || stated === suggestion) return undefined;
  return `auth class ${AUTH_LABEL[stated].toLowerCase()} (${server.auth?.method}); the endpoint's answer suggests ${AUTH_LABEL[suggestion].toLowerCase()}`;
}

export interface RunResult {
  server: { id: string; name: string; url: string };
  report?: Report;
  appended: Observation[];
  /** The surface record written, and the one it follows (022). */
  surface?: { now: MetadataSurface; last?: MetadataSurface };
  /** Why a surface record was not written although it was not as before. */
  surfaceHeld?: string;
  /** Cells left to a newer human observation that disagrees with the scan. */
  held?: HeldCell[];
  /** The endpoint's answer against the server's auth class (009), when they disagree. */
  authNote?: string;
  /** Set when the scan threw or was refused; the server is reported, not skipped silently. */
  error?: string;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** The pull request description for one run. */
export function summarise(results: RunResult[], startedAt: string, revisionId: string): string {
  const appended = results.reduce((n, r) => n + r.appended.length, 0);
  const records = results.filter((r) => r.surface).length;
  const lines: string[] = [];
  lines.push(
    `Passive scan of ${plural(results.length, "listed server")} against MCP Authorization ${revisionId}, started ${startedAt}.`,
  );
  lines.push("");
  lines.push(
    `${plural(appended, "observation")} and ${plural(records, "surface record")} appended by \`${OBSERVER}\`. Only public metadata was read, and nothing that a \`robots.txt\` rule naming the scanner disallows: the well-known documents, the Server Card and the AI catalogue on the server's own host, and the challenge the endpoint returns to an unauthenticated request without a JSON-RPC message (a GET, then an empty POST when the GET was routed elsewhere; status and headers only, no body read); every evidence field starts with the URL that decided the status. Cells that could not be judged are recorded as \`unknown\`, never as \`unsupported\`. A server that could not be reached was tried once more at the end of the run; its cells stay as last observed, and Notes names the host and the error. A note names a listed URL that looks stale, or an endpoint whose answer does not sit with the server's stated auth class; fix the server file, not the observations. A cell whose newest observation is a person's and disagrees with the scan is left as it is and named under Notes: the scanner writes again only when what it sees changes.`,
  );
  lines.push("");
  lines.push(
    "A surface record holds what the server declares about itself, for facts that have no right answer: it is not a judgement. Record names what is new in it. A server that needs no sign-in, or an API key, gets a record and no observations.",
  );
  lines.push("");
  lines.push("| Server | Scan summary | Appended | Could not judge | Record | Notes |");
  lines.push("|---|---|---|---|---|---|");
  for (const r of results) {
    const unknown = r.report ? r.report.checks.filter((c) => c.status === "unknown").length : 0;
    const summaryText = r.report ? r.report.summary.label : "–";
    const changed = r.appended.map((o) => `\`${o.feature}\` ${o.status}`).join(", ");
    const notes: string[] = [];
    if (r.error) notes.push(`error: ${r.error}`);
    else if (r.report?.discovered?.endpointNote) notes.push(r.report.discovered.endpointNote);
    const unreached = r.report && unreachedNote(r.report, r.appended);
    if (unreached) notes.push(unreached);
    if (r.surfaceHeld) notes.push(`surface record not renewed: ${r.surfaceHeld}`);
    const issuers = r.report?.discovered?.protectedResource?.authorizationServers?.length ?? 0;
    if (issuers > 1) notes.push(`names ${issuers} authorization servers; the first is judged`);
    if (r.authNote) notes.push(r.authNote);
    for (const h of r.held ?? []) {
      notes.push(
        `held by hand: \`${h.feature}\` ${h.status} (${h.method}, ${h.observedBy}) over scan ${h.scanStatus}`,
      );
    }
    const note = notes.join("; ");
    const record = r.surface ? surfaceChanges(r.surface.last, r.surface.now) : "";
    lines.push(
      `| ${r.server.name} (\`${r.server.id}\`) | ${summaryText} | ${r.appended.length}${changed ? `: ${changed}` : ""} | ${unknown} | ${record} | ${note} |`,
    );
  }
  lines.push("");
  lines.push("Review: open each evidence URL; see `docs/scanner.md` for what each status means.");
  return `${lines.join("\n")}\n`;
}
