import type { ObservationStatus } from "../schema";
import { cap } from "./checks";
import { isObject } from "./fetch";
import type { Answer } from "./mcp-channel";
import { type Conversation, capabilitiesOf, unreachedIn } from "./mcp-conversation";
import { accessOf } from "./mcp-record";
import { type Holds, hasValidHeaders, hasValidSchema, orderOf, usableNames } from "./mcp-tools";

/**
 * One check per requirement of the core protocol that an anonymous probe can judge: the table in
 * specs/024-anonymous-probe/plan.md, as code. Pure functions of the conversation. The evidence is the
 * address, the method, the answer and what was seen, in fixed words: it quotes nothing the
 * server wrote, and it names a number only where tools differ, so that the same answers always give
 * the same text.
 */

export interface ProbeOutcome {
  status: ObservationStatus;
  evidence: string;
  /** `unknown` because a request failed on the way (spec 027). */
  unreached?: true;
}

type Verdict = [status: ObservationStatus, source: string, note: string];

function discover(c: Conversation): Verdict {
  const { discover: answer } = c;
  const source = `server/discover: ${answer.words}`;
  if (answer.result) {
    const { supportedVersions: versions } = answer.result;
    const revisions = Array.isArray(versions) && versions.some((v) => typeof v === "string");
    const capabilities = capabilitiesOf(answer.result) !== undefined;
    if (revisions && capabilities)
      return ["supported", source, "names its revisions and capabilities"];
    if (revisions) return ["partial", source, "names its revisions, but no capabilities"];
    if (capabilities) return ["partial", source, "names its capabilities, but no revisions"];
    return ["unsupported", source, "names neither revisions nor capabilities"];
  }
  if (answer.kind === "sign-in") return ["unknown", source, "asks for a sign-in"];
  const other = c.introduction
    ? "initialize"
    : c.lists.tools?.pages.length
      ? "tools/list"
      : undefined;
  if (answer.kind === "error" && other)
    return ["unsupported", source, `answers ${other} without an account, but not this`];
  return ["unknown", source, "nothing to judge"];
}

/** Every complete list and the answer to server/discover, with the method each came from. */
function hintedResults(c: Conversation): [method: string, result: Record<string, unknown>][] {
  const out: [string, Record<string, unknown>][] = [];
  if (c.discover.result) out.push(["server/discover", c.discover.result]);
  for (const name of ["tools", "prompts", "resources"] as const)
    for (const page of c.lists[name]?.pages ?? []) out.push([`${name}/list`, page.result]);
  return out;
}
const validTtl = (r: Record<string, unknown>) => Number.isInteger(r.ttlMs) && Number(r.ttlMs) >= 0;
const validScope = (r: Record<string, unknown>) =>
  r.cacheScope === "public" || r.cacheScope === "private";

function cacheHints(c: Conversation): Verdict {
  const results = hintedResults(c);
  const methods = [...new Set(results.map(([method]) => method))];
  const source = `${methods.join(", ")}: HTTP 200`;
  const full = results.filter(([, r]) => validTtl(r) && validScope(r));
  if (full.length === results.length)
    return ["supported", source, "every answer has ttlMs and cacheScope"];
  if (!results.some(([, r]) => validTtl(r) || validScope(r)))
    return ["unsupported", source, "no answer has ttlMs or cacheScope"];
  const lacking = methods.filter((m) =>
    results.some(([method, r]) => method === m && !(validTtl(r) && validScope(r))),
  );
  return ["partial", source, `ttlMs or cacheScope is missing in ${lacking.join(", ")}`];
}

function cacheScope(c: Conversation): Verdict {
  const source = "tools/list: HTTP 200";
  const pages = c.lists.tools?.pages ?? [];
  const list = c.lists.tools;
  if (pages.length < 2)
    return list?.more
      ? ["unknown", source, "the second page could not be read"]
      : ["not-applicable", source, "the tool list has one page"];
  const scopes = pages.map(({ result }) => (validScope(result) ? result.cacheScope : undefined));
  if (scopes.every((s) => s === undefined)) return ["unknown", source, "no page has a cacheScope"];
  if (scopes.includes(undefined))
    return ["unsupported", source, "some pages have a cacheScope and others have none"];
  return new Set(scopes).size === 1
    ? ["supported", source, "every page has the same cacheScope"]
    : ["unsupported", source, "the pages have different cacheScopes"];
}

function listChanged(c: Conversation): Verdict {
  const { introduction, notices } = c;
  const capabilities = capabilitiesOf(introduction?.result);
  if (!introduction || !capabilities)
    return ["unknown", `server/discover: ${c.discover.words}`, "its capabilities are not known"];
  const from = `${introduction.from}: HTTP 200`;
  const { tools } = capabilities;
  if (!isObject(tools) || tools.listChanged !== true)
    return ["not-applicable", from, "does not declare listChanged for its tools"];
  const said = "declares listChanged for its tools";
  if (!notices) return ["unknown", from, `${said}; not asked for the notices`];
  const source = `${c.era === "current" ? "subscriptions/listen" : "GET"}: ${notices.words}`;
  if (c.era === "earlier") {
    if (notices.status === 405) return ["partial", source, `${said}, but has no stream for them`];
    return ["unknown", source, `${said}; whether the notices arrive was not seen`];
  }
  const confirmed = (answer: Answer): boolean => {
    const { method, params } = answer.notice ?? {};
    const agreed = isObject(params) ? params.notifications : undefined;
    return (
      method === "notifications/subscriptions/acknowledged" &&
      isObject(agreed) &&
      agreed.toolsListChanged === true
    );
  };
  if (confirmed(notices))
    return ["supported", source, `${said} and confirmed the subscription; no change was seen`];
  if (["notice", "silent", "error", "result"].includes(notices.kind))
    return ["partial", source, `${said}, but did not confirm the subscription`];
  return ["unknown", source, `${said}; the subscription could not be tried`];
}

function stableOrder(c: Conversation): Verdict {
  const source = "tools/list: HTTP 200";
  const list = c.lists.tools;
  const first = list?.pages[0]?.items ?? [];
  const total = list?.pages.reduce((n, p) => n + p.items.length, 0) ?? 0;
  if (total < 2 && !list?.more)
    return ["not-applicable", source, "the list has fewer than two tools"];
  const second = c.again?.result?.tools;
  if (!Array.isArray(second))
    return ["unknown", c.again ? `tools/list: ${c.again.words}` : source, "not read a second time"];
  switch (orderOf(first, second)) {
    case "same":
      return ["supported", source, "two readings gave the same tools in the same order"];
    case "moved":
      return ["unsupported", source, "two readings gave the same tools in a different order"];
    case "changed":
      return ["unknown", source, "the tools changed between two readings"];
  }
}

interface EachWords {
  good: string;
  bad: string;
  /** What is wrong with some, before ": 3 of 12 tools". */
  some: string;
  /** When no tool can be judged. */
  none: [ObservationStatus, string];
  /** What keeps a tool from being judged, where that leaves the whole open. */
  undecided?: string;
}

/** For a requirement on each tool: all, some or none of those it applies to. */
function eachTool(c: Conversation, all: readonly Holds[], words: EachWords): Verdict {
  const source = "tools/list: HTTP 200";
  const read = c.lists.tools?.more ? " on the pages read" : "";
  const share = (n: number, of: number) => `: ${n} of ${of} tools${read}`;
  const judged = all.filter((h) => h !== "other");
  const good = judged.filter((h) => h === "yes").length;
  const open = all.length - judged.length;
  if (judged.length === 0) return [words.none[0], source, `${words.none[1]}${read}`];
  if (good === 0) return ["unsupported", source, `${words.bad}${read}`];
  if (good < judged.length)
    return ["partial", source, words.some + share(judged.length - good, judged.length)];
  if (open > 0 && words.undecided)
    return ["unknown", source, words.undecided + share(open, all.length)];
  return ["supported", source, `${words.good}${read}`];
}

const toolsOf = (c: Conversation) => c.lists.tools?.pages.flatMap((p) => p.items) ?? [];

/** What has to be known before a check can say anything: an open list, or any answer at all. */
interface Check {
  needs: "nothing" | "an answer" | "an open list";
  /** The requirement is new in the current revision. */
  current?: true;
  run: (c: Conversation) => Verdict;
}

const CHECKS: Record<string, Check> = {
  "mcp.server.discover": { needs: "nothing", run: discover },
  "mcp.lists.cache-hints": { needs: "an answer", current: true, run: cacheHints },
  "mcp.lists.cache-scope": { needs: "an open list", current: true, run: cacheScope },
  "mcp.tools.list-changed": { needs: "nothing", run: listChanged },
  "mcp.tools.stable-order": { needs: "an open list", current: true, run: stableOrder },
  "mcp.tools.names": {
    needs: "an open list",
    run: (c) =>
      eachTool(c, usableNames(toolsOf(c)), {
        good: "every name has the recommended form and is used once",
        bad: "no name has the recommended form and is used once",
        some: "a name in another form, or used twice",
        none: ["not-applicable", "the list has no tools"],
      }),
  },
  "mcp.tools.input-schema": {
    needs: "an open list",
    run: (c) =>
      eachTool(c, toolsOf(c).map(hasValidSchema), {
        good: "every tool has a valid input schema",
        bad: "no tool has a valid input schema",
        some: "no valid input schema",
        none: ["unknown", "the schemas name a dialect the scanner does not know"],
        undecided: "a schema dialect the scanner does not know",
      }),
  },
  "mcp.tools.header-params": {
    needs: "an open list",
    current: true,
    run: (c) =>
      eachTool(c, toolsOf(c).map(hasValidHeaders), {
        good: "every tool that uses x-mcp-header keeps its rules",
        bad: "no tool that uses x-mcp-header keeps its rules",
        some: "x-mcp-header against its rules",
        none: ["not-applicable", "no tool uses x-mcp-header"],
      }),
  },
};

/** The requirements the probe judges. */
export const PROBED_FEATURES = Object.keys(CHECKS);

function verdictOf(c: Conversation, check: Check): Verdict {
  const { tools } = c.lists;
  const access = tools && accessOf(c, tools);
  if (check.needs === "an open list") {
    if (access === "empty")
      return ["not-applicable", "tools/list: HTTP 200", "the list has no tools"];
    if (!tools || access !== "open") {
      const source = tools
        ? `tools/list: ${tools.answer.words}`
        : `server/discover: ${c.discover.words}`;
      return ["unknown", source, "the tool list could not be read"];
    }
  }
  if (check.current && c.era === "earlier")
    return [
      "not-applicable",
      "initialize: HTTP 200",
      "the server answers in an earlier revision, which does not ask for it",
    ];
  if (check.needs === "an answer" && !c.era)
    return ["unknown", `server/discover: ${c.discover.words}`, "no answer to read it from"];
  return check.run(c);
}

/** Judges one requirement from a conversation with `endpoint`. */
export function judge(feature: string, c: Conversation, endpoint: string): ProbeOutcome {
  const check = CHECKS[feature];
  if (!check) throw new Error(`no check of the anonymous probe for "${feature}"`);
  const [status, source, note] = verdictOf(c, check);
  const out: ProbeOutcome = { status, evidence: cap(`${endpoint} — ${source}; ${note}`) };
  // one failure is enough: what it would have said could be what this check looks for
  const failed = c.again?.transient || c.notices?.transient || unreachedIn(c).length > 0;
  if (status === "unknown" && failed) out.unreached = true;
  return out;
}
