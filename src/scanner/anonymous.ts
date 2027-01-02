import { currentRevision, featureInRevision } from "../lib/atlas";
import type { Dataset } from "../lib/data";
import type { Observation } from "../schema";
import { type ChannelOptions, openChannel } from "./mcp-channel";
import { judge, PROBED_FEATURES } from "./mcp-checks";
import { converse, cutOff } from "./mcp-conversation";
import { type ProtocolScan, protocolSurfaceOf } from "./mcp-record";
import { type Probe, probe } from "./probe";
import {
  type CheckResult,
  type Report,
  reportOf,
  type ScanOptions,
  type ScanTarget,
} from "./report";
import type { Robots } from "./robots";
import { OBSERVER } from "./version";

/**
 * The anonymous probe (spec 024): the passive scan, then a conversation over MCP as a client without
 * an account has it, up to the point where a sign-in begins. Only `pnpm scan … --level anonymous`
 * starts it. The site never imports this module.
 */

/** What the probe adds to a report. Like the rest of it, this holds no text of the server. */
export interface AnonymousScan {
  /** Every request in order: `POST tools/list`, `HTTP 200`. Empty when nothing was sent. */
  requests: { request: string; answer: string }[];
  /** Against the current revision of the core specification. */
  revision: { spec: string; revision: string };
  checks: CheckResult[];
  observations: Observation[];
  surface: ProtocolScan;
  /** Cut off by a failure on the way, so worth a second look at the end of the run (027). */
  cutShort: boolean;
}

const CORE_SPEC = "mcp";

/** The endpoint gave no answer a moment ago, or asked for fewer requests. */
const silent = (p: Probe): boolean =>
  p.endpointRequests.some((r) => r.error === "rate-limit") ||
  p.endpointRequests.every((r) => r.status === null && !r.withheld);

/** Speaks to one server over MCP and reports what it answered. */
export async function askOverMcp(
  target: ScanTarget,
  data: Dataset,
  { now, ...channelOptions }: ChannelOptions & { now: string },
): Promise<AnonymousScan> {
  const channel = openChannel(target.url, channelOptions);
  const conversation = await converse(channel);
  const revision = currentRevision(data, CORE_SPEC);
  const checks: CheckResult[] = [];
  for (const id of PROBED_FEATURES) {
    const feature = data.features.find((f) => f.id === id);
    const entry = feature && featureInRevision(feature, revision.id, CORE_SPEC);
    if (!feature || !entry)
      throw new Error(`"${id}" is not defined in ${CORE_SPEC} ${revision.id}`);
    checks.push({
      feature: id,
      name: feature.name,
      party: feature.party,
      level: entry.level,
      levelNote: entry.levelNote,
      section: entry.section,
      citation: revision.url,
      observedAt: now,
      ...judge(id, conversation, target.url),
    });
  }
  const { serverId } = target;
  const cites = { spec: CORE_SPEC, revision: revision.id };
  return {
    requests: channel.sent.map(({ verb, method, words }) => ({
      request: method ? `${verb} ${method}` : verb,
      answer: words,
    })),
    revision: cites,
    checks,
    observations: serverId
      ? checks.map((c) => ({
          server: serverId,
          feature: c.feature,
          revision: cites,
          status: c.status,
          method: "active-scan",
          observedAt: now,
          observedBy: OBSERVER,
          evidence: c.evidence,
        }))
      : [],
    surface: protocolSurfaceOf(conversation, { server: serverId, endpoint: target.url, now }),
    cutShort: cutOff(conversation),
  };
}

export interface AnonymousOptions extends ScanOptions {
  timeoutMs?: number;
  /** Injected in tests, which must not touch the network. */
  request?: ChannelOptions["request"];
}

/** The passive scan and, where that could reach the endpoint, the probe. */
export async function scanAnonymously(
  target: ScanTarget,
  data: Dataset,
  options: AnonymousOptions,
): Promise<Report> {
  const robotsCache = options.robotsCache ?? new Map<string, Robots>();
  const passive = await probe(target.url, { ...options, robotsCache });
  const report = reportOf(passive, target, data, options);
  if (silent(passive)) return { ...report, anonymous: null };
  const robots = robotsCache.get(new URL(target.url).origin);
  // the passive scan reads the file before anything else, so this is a mistake and not an absent file
  if (!robots) throw new Error("the robots.txt of the host was not read");
  const anonymous = await askOverMcp(target, data, {
    now: report.generatedAt,
    refuse: robots.refuse,
    timeoutMs: options.timeoutMs,
    request: options.request,
  });
  return { ...report, anonymous };
}

/** The probe for the terminal: its requests, its checks and its record. */
export function inWords({ requests, revision, checks, surface }: AnonymousScan): string[] {
  const { declares, lists = {}, tools = [], toolsLeftOut, malformed } = surface.record;
  const out = [`over MCP, without an account, against ${revision.spec} ${revision.revision}`];
  for (const { request, answer } of requests) out.push(`  ${request}: ${answer}`);
  if (requests.length === 0) out.push(`  ${surface.record.requests[0]?.answer}`);
  out.push("");
  for (const c of checks)
    out.push(
      `${c.status.padEnd(14)} ${c.level.padEnd(6)} ${c.feature}`,
      `               ${c.evidence}`,
    );
  out.push("", `answers:     ${declares ? JSON.stringify(declares) : "it did not say who it is"}`);
  if (malformed) out.push(`  not in the specification's form: ${malformed.join(", ")}`);
  for (const [name, list] of Object.entries(lists)) out.push(`  ${name}: ${JSON.stringify(list)}`);
  if (tools.length > 0) out.push(`  ${tools.map((t) => t.name).join(", ")}`);
  if (toolsLeftOut) out.push(`  and ${toolsLeftOut} without a usable name`);
  return out;
}
