import { createHash } from "node:crypto";
import type { Dataset } from "../lib/data";
import { newestProtocolSurface } from "../lib/surfaces";
import {
  type McpList,
  type McpTool,
  mcpDeclared,
  mcpTool,
  type ProtocolSurface,
  surfaceSchema,
} from "../schema";
import { isObject } from "./fetch";
import { type Conversation, capabilitiesOf, type ListRead, unreachedIn } from "./mcp-conversation";
import type { McpMethod } from "./mcp-steps";
import { OBSERVER } from "./version";

/**
 * The surface record of one anonymous probe (specs 023, 024): what the server answered, copied
 * field by field in a narrow form. Of a text only its length, its presence or a digest is kept. Judges
 * nothing.
 */

export interface ProtocolScan {
  record: ProtocolSurface;
  /** The methods whose answer a failure on the way kept from us. */
  unreached: McpMethod[];
  /** Why the record cannot be written: a value the schema refuses. */
  problem?: string;
}

const KNOWN = mcpDeclared.shape.capabilities.unwrap().shape;
type Capability = keyof typeof KNOWN;
/** The flags that are kept; every other capability says all it has to by being there. */
const FLAGS: Partial<Record<Capability, readonly string[]>> = {
  tools: ["listChanged"],
  resources: ["listChanged", "subscribe"],
  prompts: ["listChanged"],
};

/** The capabilities the record has room for; `ok` is false when one is in another form. */
function capabilities(raw: Record<string, unknown>): {
  kept: Record<string, unknown>;
  ok: boolean;
} {
  const kept: Record<string, unknown> = {};
  let ok = true;
  for (const name of Object.keys(KNOWN) as Capability[]) {
    const value = raw[name];
    if (value === undefined || value === null) continue;
    let copy: unknown = value;
    if (isObject(value))
      copy =
        name === "extensions"
          ? Object.keys(value).sort()
          : Object.fromEntries(
              (FLAGS[name] ?? [])
                .filter((flag) => value[flag] !== undefined)
                .map((flag) => [flag, value[flag]]),
            );
    const parsed = KNOWN[name].safeParse(copy);
    if (parsed.success) kept[name] = parsed.data;
    else ok = false;
  }
  return { kept, ok };
}

/** What the server says about itself. A value in another form is named, never copied. */
function declaredIn(c: Conversation): Pick<ProtocolSurface, "declares" | "malformed"> {
  if (!c.introduction) return {};
  const { result } = c.introduction;
  // a server that answers discover, but speaks an earlier revision, named its revisions there
  const versions = c.discover.result?.supportedVersions;
  const { shape } = mcpDeclared;
  const declares: Record<string, unknown> = {};
  const malformed: string[] = [];
  const take = (field: keyof typeof shape, value: unknown) => {
    if (value === undefined || value === null) return;
    const parsed = shape[field].safeParse(value);
    if (parsed.success) declares[field] = parsed.data;
    else malformed.push(field);
  };
  take("supportedVersions", Array.isArray(versions) ? [...new Set(versions)].sort() : versions);
  if (c.introduction.from === "initialize") take("protocolVersion", result.protocolVersion);
  const raw = capabilitiesOf(result);
  if (raw) {
    const { kept, ok } = capabilities(raw);
    declares.capabilities = kept;
    if (!ok) malformed.push("capabilities");
  } else if (result.capabilities !== undefined && result.capabilities !== null)
    malformed.push("capabilities");
  const { instructions } = result;
  if (instructions !== "")
    take(
      "instructionsLength",
      typeof instructions === "string" ? instructions.length : instructions,
    );
  return { declares, ...(malformed.length > 0 && { malformed: malformed.sort() }) };
}

/** One spelling for a JSON value, whatever order its keys came in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );
}

const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;

/** The tools by name; `left` counts those that cannot be told apart, or named, by their name. */
function toolsIn(list: ListRead): { tools: McpTool[]; left: number } {
  const tools = new Map<string, McpTool>();
  let left = 0;
  for (const raw of list.pages.flatMap((p) => p.items)) {
    const tool = isObject(raw) ? raw : {};
    const { _meta, ...definition } = tool;
    const hints = isObject(tool.annotations) ? tool.annotations : {};
    const known = HINTS.filter((h) => typeof hints[h] === "boolean");
    const entry = mcpTool.safeParse({
      name: tool.name,
      digest: createHash("sha256").update(canonical(definition)).digest("hex").slice(0, 16),
      ...((typeof tool.title === "string" || typeof hints.title === "string") && { title: true }),
      ...(Array.isArray(tool.icons) && tool.icons.length > 0 && { icons: true }),
      ...(isObject(tool.outputSchema) && { outputSchema: true }),
      ...(known.length > 0 && { annotations: Object.fromEntries(known.map((h) => [h, hints[h]])) }),
    });
    if (!entry.success || tools.has(entry.data.name)) left += 1;
    else tools.set(entry.data.name, entry.data);
  }
  return { tools: [...tools.values()].sort((a, b) => (a.name < b.name ? -1 : 1)), left };
}

/**
 * Who may read a list. "sign-in" is said only when no way in is left open: the server was spoken to
 * and asked for one at the list, or it was asked in every way a client has, asked for one at least
 * once, and answered the others with an error.
 */
export function accessOf(c: Conversation, list: ListRead): McpList["access"] {
  const { answer, pages, more } = list;
  if (pages.some((p) => p.items.length > 0)) return "open";
  if (pages.length > 0) return more ? "unknown" : "empty";
  if (c.era) return answer.kind === "sign-in" ? "sign-in" : "unknown";
  const ways = [c.discover, answer, c.initialize];
  const all = ways.every((w) => w?.kind === "sign-in" || w?.kind === "error");
  return all && ways.some((w) => w?.kind === "sign-in") ? "sign-in" : "unknown";
}

function listOf(c: Conversation, list: ListRead): McpList {
  const access = accessOf(c, list);
  if (access !== "open") return { access };
  return {
    access,
    count: list.pages.reduce((n, p) => n + p.items.length, 0),
    pages: list.pages.length,
    bytes: list.pages.reduce((n, p) => n + p.bytes, 0),
    ...(list.more && { more: true as const }),
  };
}

/** The record of a conversation; `server` is the listed server, or a placeholder that is never written. */
export function protocolSurfaceOf(
  c: Conversation,
  { server, endpoint, now }: { server: string | undefined; endpoint: string; now: string },
): ProtocolScan {
  const requests = [...c.said].map(([method, { words }]) => ({ method, answer: words }));
  const lists: NonNullable<ProtocolSurface["lists"]> = {};
  for (const name of ["tools", "resources", "prompts"] as const) {
    const list = c.lists[name];
    if (list) lists[name] = listOf(c, list);
  }
  // nothing was sent, so why nobody knows who may read the tools is the rule in robots.txt
  if (c.discover.kind === "withheld") {
    requests.push({ method: "tools/list", answer: c.discover.words });
    lists.tools = { access: "unknown" };
  }
  const open = c.lists.tools && lists.tools?.access === "open" ? toolsIn(c.lists.tools) : undefined;
  const record = {
    server: server ?? "unlisted",
    view: "anonymous",
    endpoint,
    method: "active-scan",
    observedAt: now,
    observedBy: OBSERVER,
    requests: requests.map((r) => ({ ...r, answer: r.answer.slice(0, 300) })),
    ...declaredIn(c),
    ...(Object.keys(lists).length > 0 && { lists }),
    ...(open && { tools: open.tools }),
    ...(open && open.left > 0 && { toolsLeftOut: open.left }),
  } as ProtocolSurface;
  const unreached = unreachedIn(c);
  const parsed = surfaceSchema.safeParse(record);
  if (parsed.success) return { record, unreached };
  const issue = parsed.error.issues[0];
  return { record, unreached, problem: `${issue?.path.join(".")}: ${issue?.message}` };
}

/** What a record says, without when it was seen and without the size of the lists. */
function content(s: ProtocolSurface): string {
  const lists = Object.fromEntries(
    Object.entries(s.lists ?? {}).map(([name, list]) => [name, { ...list, bytes: undefined }]),
  );
  const requests = [...s.requests].sort((a, b) => (a.method < b.method ? -1 : 1));
  return canonical([s.endpoint, requests, s.declares, s.malformed, lists, s.tools, s.toolsLeftOut]);
}

export interface ProtocolDecision {
  append?: ProtocolSurface;
  /** Why a record that differs is not written. */
  held?: string;
}

/**
 * The append rule for these records (spec 024): the first one is written, then one that says
 * something new. What a failure on the way kept from us counts as before; when it was known before and
 * the record would lose it, nothing is written (spec 027).
 */
export function decideProtocol(
  scan: ProtocolScan,
  data: Pick<Dataset, "surfaces">,
): ProtocolDecision {
  const { record: now, unreached, problem } = scan;
  if (problem) return { held: `not a valid record (${problem})` };
  const last = newestProtocolSurface(data, now.server);
  if (!last) return { append: now };
  const requests = new Map(now.requests.map((r) => [r.method, r.answer]));
  const lists = { ...now.lists };
  for (const method of unreached) {
    const before = last.requests.find((r) => r.method === method)?.answer;
    if (before === undefined) continue;
    const answered = before === "HTTP 200";
    if (answered && (method === "server/discover" || method === "initialize"))
      return { held: `${method} could not be reached` };
    if (method === "tools/list") {
      const known = last.lists?.tools?.access ?? "unknown";
      if (known !== "unknown") return { held: "the tool list could not be read" };
      // a part of the list is more than was known before
      if (now.lists?.tools?.access === "open") continue;
    }
    requests.set(method, before);
    if (method === "prompts/list" || method === "resources/list" || method === "tools/list") {
      const name = method.slice(0, -"/list".length) as "prompts" | "resources" | "tools";
      if (last.lists?.[name]) lists[name] = last.lists[name];
    }
  }
  const merged: ProtocolSurface = {
    ...now,
    requests: [...requests].map(([method, answer]) => ({ method, answer })),
    ...(Object.keys(lists).length > 0 && { lists }),
  };
  return content(merged) === content(last) ? {} : { append: merged };
}

/** What is new in a record, in words for the run summary. Names no tool. */
export function protocolChanges(last: ProtocolSurface | undefined, now: ProtocolSurface): string {
  const access = (s: ProtocolSurface) => s.lists?.tools?.access ?? "not asked for";
  if (!last) return `first record of its answers, tool list ${access(now)}`;
  const out: string[] = [];
  if (last.endpoint !== now.endpoint) out.push("address");
  if (access(last) !== access(now)) out.push(`tool list ${access(last)} to ${access(now)}`);
  for (const field of Object.keys(mcpDeclared.shape) as (keyof typeof mcpDeclared.shape)[])
    if (canonical(last.declares?.[field] ?? null) !== canonical(now.declares?.[field] ?? null))
      out.push(field);
  const digests = (s: ProtocolSurface) => new Map(s.tools?.map((t) => [t.name, t.digest]));
  const [before, after] = [digests(last), digests(now)];
  const added = [...after.keys()].filter((name) => !before.has(name)).length;
  const removed = [...before.keys()].filter((name) => !after.has(name)).length;
  const changed = [...after].filter(([n, d]) => before.has(n) && before.get(n) !== d).length;
  const tools = [
    [added, "added"],
    [removed, "removed"],
    [changed, "changed"],
  ].flatMap(([n, word]) => (n ? [`${n} ${word}`] : []));
  if (tools.length > 0) out.push(`tools: ${tools.join(", ")}`);
  return out.length > 0 ? out.join(", ") : "answers only";
}
