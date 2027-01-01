import { isObject } from "./fetch";
import { type Answer, type Channel, type Era, HANDSHAKE } from "./mcp-channel";
import { CURRENT_REVISION, MAX_PAGES, MCP_METHODS, type McpMethod } from "./mcp-steps";

/**
 * The anonymous probe's side of a conversation (spec 024): the order MCP gives a client that speaks
 * the current and the earlier revisions (Versioning › Backward Compatibility), and nothing after
 * the lists. It judges nothing. What it returns holds the server's own texts, so it stays in memory;
 * `mcp-record.ts` and `mcp-checks.ts` take from it what may be kept.
 */

export type ListName = "tools" | "prompts" | "resources";

export interface Page {
  items: unknown[];
  result: Record<string, unknown>;
  bytes: number;
}

export interface ListRead {
  /** The answer to the first page, which says who may read the list. */
  answer: Answer;
  /** The pages read; none when the list could not be read. */
  pages: Page[];
  /** The list goes on after them. */
  more: boolean;
  /** A later page failed on the way, so the list is only read in part. */
  cut: boolean;
}

export interface Conversation {
  /** The revisions the server was spoken to in; undefined when neither got an answer. */
  era?: Era;
  discover: Answer;
  initialize?: Answer;
  /** The result in which the server said who it is. */
  introduction?: { from: "server/discover" | "initialize"; result: Record<string, unknown> };
  lists: Partial<Record<ListName, ListRead>>;
  /** The first page of the tool list, read again. */
  again?: Answer;
  /** The answer to the request for notices of a changed tool list. */
  notices?: Answer;
  /** Each method and the answer that decided, in the order they were first sent. */
  said: Map<McpMethod, Answer>;
  /** Why the probe stopped before its end: a 429, robots.txt, or a second failure on the way. */
  stopped?: "limit" | "robots" | "failures";
}

export const capabilitiesOf = (
  result: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined =>
  isObject(result?.capabilities) ? result.capabilities : undefined;

/** Whether the server says that it has such a list; true when it does not say what it has. */
function offers(result: Record<string, unknown>, name: ListName): boolean {
  const capabilities = capabilitiesOf(result);
  return capabilities === undefined || isObject(capabilities[name]);
}

/** An answer to `server/discover` from a server that speaks the current revision. */
function speaksCurrent(answer: Answer): boolean {
  const versions = answer.result?.supportedVersions;
  if (Array.isArray(versions)) return versions.includes(CURRENT_REVISION);
  return capabilitiesOf(answer.result) !== undefined;
}

export async function converse(channel: Channel): Promise<Conversation> {
  const said: Conversation["said"] = new Map();
  let stopped: Conversation["stopped"];
  let failures = 0;

  /** Sends unless the probe is over; after a 429, a rule or a second failure it is. */
  const ask = async (send: () => Promise<Answer>): Promise<Answer | undefined> => {
    if (stopped) return undefined;
    const answer = await send();
    if (answer.limit) stopped = "limit";
    else if (answer.kind === "withheld") stopped = "robots";
    else if (answer.transient && ++failures >= 2) stopped = "failures";
    return answer;
  };
  const say = async (method: McpMethod, params?: Record<string, unknown>, era?: Era) => {
    const answer = await ask(() => channel.send(method, params, era));
    if (answer) said.set(method, answer);
    return answer;
  };

  const readList = async (
    name: ListName,
    era: Era,
    maxPages = 1,
  ): Promise<ListRead | undefined> => {
    const method = `${name}/list` as const;
    let answer = await ask(() => channel.send(method, {}, era));
    if (!answer) return undefined;
    const pages: Page[] = [];
    let more = false;
    let cut = false;
    for (let page: Answer | undefined = answer; ; ) {
      const { result, bytes = 0 } = page;
      const items = result?.[name];
      if (!result || !Array.isArray(items)) {
        cut = pages.length > 0 && page.transient === true;
        if (result && pages.length === 0)
          answer = { ...answer, kind: "unreadable", words: `${answer.words}, without ${name}` };
        break;
      }
      pages.push({ items, result, bytes });
      const { nextCursor: cursor } = result;
      more = typeof cursor === "string";
      if (!more || pages.length >= maxPages) break;
      const next = await ask(() => channel.send(method, { cursor }, era));
      if (!next) break;
      page = next;
    }
    said.set(method, answer);
    return { answer, pages, more, cut };
  };

  const out: Conversation = {
    discover: (await say("server/discover")) as Answer,
    lists: {},
    said,
  };
  const { discover } = out;
  let tools: ListRead | undefined;

  if (discover.result && speaksCurrent(discover)) {
    out.era = "current";
    out.introduction = { from: "server/discover", result: discover.result };
    if (offers(discover.result, "tools")) tools = await readList("tools", "current", MAX_PAGES);
  } else {
    // a server may leave its tool list open and protect everything else
    const signIn = discover.kind === "sign-in";
    if (signIn) tools = await readList("tools", "current", MAX_PAGES);
    if (tools?.pages.length) out.era = "current";
    else {
      out.initialize = await say("initialize", HANDSHAKE, "earlier");
      const result = out.initialize?.result;
      if (result) {
        out.era = "earlier";
        out.introduction = { from: "initialize", result };
        // it speaks the earlier form, so how it answered the list in the current one decides nothing
        said.delete("tools/list");
        await say("notifications/initialized", {}, "earlier");
        tools = offers(result, "tools") ? await readList("tools", "earlier", MAX_PAGES) : undefined;
      } else if (!signIn) {
        // a server of the current revision that does not know server/discover, although it must
        tools = await readList("tools", "current", MAX_PAGES);
        if (tools?.pages.length) out.era = "current";
      }
      if (!out.introduction && discover.result)
        out.introduction = { from: "server/discover", result: discover.result };
    }
  }
  if (tools) out.lists.tools = tools;

  const { era, introduction } = out;
  // an earlier revision does not ask for a stable order, so nothing would be read from it
  if (era === "current" && (tools?.pages[0]?.items.length ?? 0) >= 2)
    out.again = await ask(() => channel.send("tools/list", {}, era));
  if (era && introduction && capabilitiesOf(introduction.result)) {
    for (const name of ["prompts", "resources"] as const) {
      if (!offers(introduction.result, name)) continue;
      const read = await readList(name, era);
      if (read) out.lists[name] = read;
    }
    const declared = capabilitiesOf(introduction.result)?.tools;
    if (isObject(declared) && declared.listChanged === true)
      out.notices =
        era === "current"
          ? await say("subscriptions/listen", { notifications: { toolsListChanged: true } })
          : await ask(() => channel.listen());
  }
  if (stopped) out.stopped = stopped;
  // a server that asked for fewer requests gets none for the tidying up either
  if (stopped !== "limit") await channel.close();
  return out;
}

/** The methods whose answer a failure on the way kept from us: they say nothing new (spec 027). */
export function unreachedIn(c: Conversation): McpMethod[] {
  const out = MCP_METHODS.filter((m) => c.said.get(m)?.transient);
  if (c.lists.tools?.cut && !out.includes("tools/list")) out.push("tools/list");
  if (c.stopped === "limit" || c.stopped === "failures")
    for (const m of MCP_METHODS) if (!c.said.has(m)) out.push(m);
  return out;
}

/**
 * Whether it is worth asking once more at the end of the run: nobody learned who may read the tools.
 * Never after a 429, which asks for fewer requests and not for the same ones a minute later.
 */
export function cutOff(c: Conversation): boolean {
  if (c.stopped === "limit") return false;
  if (c.stopped === "failures") return true;
  const { tools } = c.lists;
  return tools
    ? tools.answer.transient === true || tools.cut
    : !c.introduction && !!c.discover.transient;
}
