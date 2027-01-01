import { CATEGORY_ORDER, currentRevision, featureInRevision, getSpec } from "../lib/atlas";
import { isNoOAuth } from "../lib/classes";
import type { Dataset } from "../lib/data";
import type {
  AuthClass,
  Feature,
  FeatureLevel,
  FeatureParty,
  Observation,
  ObservationStatus,
} from "../schema";
import type { AnonymousScan } from "./anonymous";
import { runChecks } from "./checks";
import {
  type PrmLocation,
  type Probe,
  type ProbeOptions,
  probe,
  type RequestRecord,
} from "./probe";
import { noOAuth, type Summary, summarize } from "./summary";
import { authSeen, type SurfaceScan, surfaceOf } from "./surface";
import { OBSERVER, SCANNER_ID } from "./version";

/** Bumps on a breaking change of the report shape (contracts/report.md). */
export const REPORT_VERSION = 2;

export interface CheckResult {
  feature: string;
  name: string;
  party: FeatureParty;
  level: FeatureLevel;
  levelNote?: string;
  section: string;
  citation: string;
  status: ObservationStatus;
  evidence: string;
  /** When the status was observed; absent on a recorded report for a cell never scanned. */
  observedAt?: string;
  /** The strategy that decided (`checks.ts`); absent on a recorded report. */
  via?: string;
  /** `unknown` because a request failed on the way (spec 027); absent on a recorded report. */
  unreached?: true;
}

export interface Discovered {
  protectedResource: {
    url: string;
    location: PrmLocation;
    resource?: string;
    authorizationServers: string[];
    scopesSupported?: string[];
  } | null;
  /** The endpoint's answer to the unauthenticated ladder; null when it gave no answer. */
  challenge: {
    url: string;
    status: number;
    /** The request that got the answer, and the ladder step (010). */
    method: "GET" | "POST";
    step: string;
    header: string | null;
    resourceMetadata: string | null;
    scope: string[] | null;
  } | null;
  /** A note for the maintainer when the listed URL looks stale (010); never an observation. */
  endpointNote: string | null;
  /**
   * What the endpoint's answer suggests about the server's auth class (009): `oauth` when a 401
   * challenge or a protected resource metadata document was found, `none` when a step of the
   * ladder was answered like a client without credentials, null when the answer settles nothing.
   * Compared with the server file in the run summary; the surface record keeps it (022).
   */
  authSuggestion: AuthSuggestion | null;
  authorizationServer: {
    issuer: string;
    url: string;
    endpoints: Record<string, string>;
    codeChallengeMethodsSupported?: string[];
    clientIdMetadataDocumentSupported?: unknown;
    registrationEndpoint: string | null;
    authorizationResponseIssParameterSupported?: unknown;
  } | null;
  othersNotChecked: string[];
}

export interface Report {
  version: number;
  scanner: string;
  generatedAt: string;
  /** True when built from the repository's observations; false for a live scan. */
  recorded: boolean;
  target: { url: string; server: string | null };
  revision: { spec: string; revision: string };
  method: "passive-scan";
  requests: RequestRecord[];
  discovered: Discovered | null;
  checks: CheckResult[];
  summary: Summary;
  /** The checks as data-model observations; empty when the target is not a listed server. */
  observations: Observation[];
  /** What the server declared (022): the scan's record, or the newest one on a recorded report. */
  surface: SurfaceScan | null;
  /**
   * What the anonymous probe saw (024); absent when it was not asked for, null when the endpoint
   * could not be reached and nothing more was sent.
   */
  anonymous?: AnonymousScan | null;
}

const PARTY_ORDER: FeatureParty[] = ["mcp-server", "authorization-server"];

export type AuthSuggestion = "oauth" | "none";

/** The auth class the probe's answers point at (009), when they point at one (`authSeen`). */
export function suggestAuth(p: Probe): AuthSuggestion | undefined {
  const seen = authSeen(p).class;
  return seen === "oauth" || seen === "none" ? seen : undefined;
}

/** The features the scanner judges in a revision: passive, server party, defined in it; report order. */
export function passiveFeatures(data: Dataset, revisionId: string): Feature[] {
  return data.features
    .filter(
      (f) => f.observable === "passive" && f.party !== "client" && featureInRevision(f, revisionId),
    )
    .sort(
      (a, b) =>
        PARTY_ORDER.indexOf(a.party) - PARTY_ORDER.indexOf(b.party) ||
        CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) ||
        a.id.localeCompare(b.id),
    );
}

/** ISO 8601 UTC to the second, as the data files carry it. */
export function stamp(date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export interface ScanTarget {
  url: string;
  /** Set when the target is a listed server: observations are then produced. */
  serverId?: string;
  /**
   * The auth class the server file states (009). Without OAuth there is nothing to judge: no check
   * is run and no observation produced, only the surface record (022). Where the file states none,
   * what the scan saw decides, so an open server is not judged for the OAuth it does not use.
   */
  auth?: AuthClass;
}

export interface ScanOptions extends ProbeOptions {
  /** The run's timestamp; one per run so every observation of a run shares it. */
  now?: string;
  /** Defaults to the current revision of the MCP Authorization spec. */
  revisionId?: string;
}

function discoveredOf(p: Probe): Discovered {
  return {
    protectedResource: p.prm
      ? {
          url: p.prm.url,
          location: p.prm.location,
          resource: p.prm.resource,
          authorizationServers: p.prm.authorizationServers,
          scopesSupported: p.prm.scopesSupported,
        }
      : null,
    challenge: p.challenge
      ? {
          url: p.challenge.url,
          status: p.challenge.status,
          method: p.challenge.method,
          step: p.challenge.step,
          header: p.challenge.header ?? null,
          resourceMetadata: p.challenge.resourceMetadata ?? null,
          scope: p.challenge.scope ?? null,
        }
      : null,
    endpointNote: p.endpointNote ?? null,
    authSuggestion: suggestAuth(p) ?? null,
    authorizationServer: p.as
      ? {
          issuer: p.as.issuer,
          url: p.as.url,
          endpoints: p.as.endpoints,
          codeChallengeMethodsSupported: p.as.codeChallengeMethodsSupported,
          clientIdMetadataDocumentSupported: p.as.clientIdMetadataDocumentSupported,
          registrationEndpoint: p.as.registrationEndpoint ?? null,
          authorizationResponseIssParameterSupported:
            p.as.authorizationResponseIssParameterSupported,
        }
      : null,
    othersNotChecked: p.othersNotChecked,
  };
}

/** Probes the target, runs every passive check, summarizes, and shapes the report. */
export async function scan(
  target: ScanTarget,
  data: Dataset,
  options: ScanOptions,
): Promise<Report> {
  return reportOf(await probe(target.url, options), target, data, options);
}

/** The report of a finished probe. */
export function reportOf(
  p: Probe,
  target: ScanTarget,
  data: Dataset,
  options: Pick<ScanOptions, "now" | "revisionId">,
): Report {
  const spec = getSpec(data);
  const revisionId = options.revisionId ?? currentRevision(data).id;
  const revision = spec.revisions.find((r) => r.id === revisionId);
  if (!revision) throw new Error(`revision "${revisionId}" of "${spec.id}" not found`);
  const now = options.now ?? stamp();
  const surface = surfaceOf(p, { server: target.serverId, now });
  const seen = surface.unreached.includes("auth") ? "unknown" : surface.record.auth.class;
  const auth = target.auth === undefined || target.auth === "unknown" ? seen : target.auth;
  const without = target.serverId && isNoOAuth(auth) ? auth : undefined;
  const features = without ? [] : passiveFeatures(data, revisionId);
  const runs = runChecks(p, features);
  const checks: CheckResult[] = runs.map(({ feature, outcome }) => {
    const entry = featureInRevision(feature, revisionId);
    if (!entry)
      throw new Error(`feature "${feature.id}" is not defined in revision "${revisionId}"`);
    return {
      feature: feature.id,
      name: feature.name,
      party: feature.party,
      level: entry.level,
      levelNote: entry.levelNote,
      section: entry.section,
      citation: revision.url,
      status: outcome.status,
      evidence: outcome.evidence,
      observedAt: now,
      via: outcome.via,
      ...(outcome.unreached ? { unreached: true as const } : {}),
    };
  });
  const observations: Observation[] = target.serverId
    ? checks.map((c) => ({
        server: target.serverId as string,
        feature: c.feature,
        revision: { spec: spec.id, revision: revisionId },
        status: c.status,
        method: "passive-scan",
        observedAt: now,
        observedBy: OBSERVER,
        evidence: c.evidence,
      }))
    : [];
  return {
    version: REPORT_VERSION,
    scanner: SCANNER_ID,
    generatedAt: now,
    recorded: false,
    target: { url: target.url, server: target.serverId ?? null },
    revision: { spec: spec.id, revision: revisionId },
    method: "passive-scan",
    requests: [...p.requests, ...p.factRequests],
    discovered: discoveredOf(p),
    checks,
    summary: without ? noOAuth(without) : summarize(checks),
    observations,
    surface,
  };
}
