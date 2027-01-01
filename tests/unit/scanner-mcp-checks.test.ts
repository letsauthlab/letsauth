import { describe, expect, it } from "vitest";
import { getDataset } from "@/lib/data";
import type { Answer, Era } from "@/scanner/mcp-channel";
import { judge, PROBED_FEATURES } from "@/scanner/mcp-checks";
import type { Conversation, ListRead } from "@/scanner/mcp-conversation";
import { hasValidHeaders, hasValidSchema, orderOf, usableNames } from "@/scanner/mcp-tools";

const ENDPOINT = "https://mcp.example.com/mcp";
type Json = Record<string, unknown>;

const answer = (value: Json): Answer => ({
  kind: "result",
  words: "HTTP 200",
  status: 200,
  result: value,
  bytes: 9,
});
const refused: Answer = { kind: "error", words: "HTTP 400", status: 400 };
const signIn: Answer = { kind: "sign-in", words: "HTTP 401", status: 401 };
const failed: Answer = { kind: "failed", words: "timeout", status: null, transient: true };
const hints = { ttlMs: 0, cacheScope: "private" };
const tool = (name: string, more: Json = {}) => ({
  name,
  inputSchema: { type: "object" },
  ...more,
});
const list = (...pages: Json[]): ListRead => ({
  answer: answer(pages[0] as Json),
  pages: pages.map((p) => ({ items: p.tools as unknown[], result: p, bytes: 9 })),
  more: false,
  cut: false,
});

/** A conversation with an open server of the current revision, with something changed. */
function talk(more: Partial<Conversation> & { tools?: ListRead; capabilities?: Json } = {}) {
  const { tools = list({ ...hints, tools: [tool("a"), tool("b")] }), capabilities, ...rest } = more;
  const introduced = {
    ...hints,
    supportedVersions: ["2026-07-28"],
    capabilities: capabilities ?? { tools: { listChanged: true } },
  };
  const c: Conversation = {
    era: "current" as Era,
    discover: answer(introduced),
    introduction: { from: "server/discover", result: introduced },
    lists: { tools },
    again: tools.pages[0] && answer(tools.pages[0].result),
    notices: {
      kind: "notice",
      words: "HTTP 200",
      status: 200,
      notice: {
        method: "notifications/subscriptions/acknowledged",
        params: { notifications: { toolsListChanged: true } },
      },
    },
    said: new Map(),
    ...rest,
  };
  c.said.set("server/discover", c.discover).set("tools/list", tools.answer);
  return c;
}
/** The same with an earlier server. */
const earlier = (more: Parameters<typeof talk>[0] = {}) => {
  const result = { protocolVersion: "2025-11-25", capabilities: { tools: { listChanged: true } } };
  return talk({
    era: "earlier",
    discover: refused,
    introduction: { from: "initialize", result },
    again: undefined,
    ...more,
  });
};
const says = (feature: string, c: Conversation) => {
  const { status, evidence, unreached } = judge(`mcp.${feature}`, c, ENDPOINT);
  expect(evidence.startsWith(`${ENDPOINT} — `)).toBe(true);
  expect(evidence.length).toBeLessThanOrEqual(300);
  return unreached ? `${status}, unreached` : status;
};
const tools = (...items: unknown[]) => list({ ...hints, tools: items });

describe("the decision table of spec 024", () => {
  it("judges the eight requirements of the core protocol, and no other", () => {
    const core = getDataset().features.filter((f) => f.revisions.some((r) => r.spec === "mcp"));
    expect([...PROBED_FEATURES].sort()).toEqual(core.map((f) => f.id).sort());
  });

  const discovered = (result: Json) => talk({ discover: answer(result) });
  it.each([
    ["a result with both", talk(), "supported"],
    ["no capabilities", discovered({ supportedVersions: ["2026-07-28"] }), "partial"],
    ["no revisions", discovered({ capabilities: {} }), "partial"],
    ["neither", discovered({}), "unsupported"],
    ["an error, others answered", earlier(), "unsupported"],
    ["a sign-in", earlier({ discover: signIn }), "unknown"],
    ["a bare 403", earlier({ discover: { ...refused, kind: "forbidden" } }), "unknown"],
    ["a failure", earlier({ discover: failed }), "unknown, unreached"],
    [
      "an error, nothing else answered",
      talk({
        era: undefined,
        introduction: undefined,
        discover: refused,
        tools: { ...list({ tools: [] }), pages: [] },
      }),
      "unknown",
    ],
  ])("server/discover: %s", (_, c, status) => {
    expect(says("server.discover", c)).toBe(status);
  });

  it.each([
    ["on every result", talk(), "supported"],
    ["not on the list", talk({ tools: list({ tools: [tool("a")] }) }), "partial"],
    ["one of the two", talk({ tools: list({ tools: [], ttlMs: 5 }) }), "partial"],
    ["a wrong form", talk({ tools: list({ ttlMs: -1, cacheScope: "all", tools: [] }) }), "partial"],
    [
      "on none",
      talk({ discover: answer({ capabilities: {} }), tools: list({ tools: [] }) }),
      "unsupported",
    ],
    ["an earlier revision", earlier(), "not-applicable"],
  ])("cache hints: %s", (_, c, status) => {
    expect(says("lists.cache-hints", c)).toBe(status);
  });

  const pages = (...scopes: (string | undefined)[]) =>
    talk({
      tools: list(...scopes.map((cacheScope, i) => ({ cacheScope, tools: [tool(`t${i}`)] }))),
    });
  it.each([
    ["one page", talk(), "not-applicable"],
    ["the same", pages("public", "public"), "supported"],
    ["different ones", pages("public", "private"), "unsupported"],
    ["missing on some", pages("public", undefined), "unsupported"],
    ["missing on all", pages(undefined, undefined), "unknown"],
    [
      "a second page that failed",
      talk({ tools: { ...list({ ...hints, tools: [tool("a")] }), more: true, cut: true } }),
      "unknown, unreached",
    ],
    ["an earlier revision", earlier(), "not-applicable"],
  ])("cache scope: %s", (_, c, status) => {
    expect(says("lists.cache-scope", c)).toBe(status);
  });

  const notice = (notices: Partial<Answer>) =>
    ({ kind: "notice", words: "HTTP 200", status: 200, ...notices }) as Answer;
  it.each([
    ["confirmed", talk(), "supported"],
    ["not declared", talk({ capabilities: { tools: {} } }), "not-applicable"],
    ["no tools", talk({ capabilities: {} }), "not-applicable"],
    [
      "left out of the confirmation",
      talk({
        notices: notice({
          notice: {
            method: "notifications/subscriptions/acknowledged",
            params: { notifications: {} },
          },
        }),
      }),
      "partial",
    ],
    ["refused", talk({ notices: refused }), "partial"],
    ["silence", talk({ notices: notice({ kind: "silent" }) }), "partial"],
    ["a sign-in", talk({ notices: signIn }), "unknown"],
    ["a failure", talk({ notices: failed }), "unknown, unreached"],
    [
      "an earlier server without a stream",
      earlier({ notices: { ...refused, status: 405 } }),
      "partial",
    ],
    ["an earlier server with one", earlier({ notices: notice({ kind: "stream" }) }), "unknown"],
    ["capabilities unknown", talk({ introduction: undefined, discover: signIn }), "unknown"],
  ])("list-changed notices: %s", (_, c, status) => {
    expect(says("tools.list-changed", c)).toBe(status);
  });

  const [a, b, c] = ["a", "b", "c"].map((n) => tool(n));
  it.each([
    ["the same", talk(), "supported"],
    ["the other way round", talk({ again: answer({ tools: [b, a] }) }), "unsupported"],
    ["another tool", talk({ again: answer({ tools: [a, c] }) }), "unknown"],
    ["one tool", talk({ tools: tools(a) }), "not-applicable"],
    ["no second reading", talk({ again: failed }), "unknown, unreached"],
    ["an earlier revision", earlier(), "not-applicable"],
  ])("stable order: %s", (_, conversation, status) => {
    expect(says("tools.stable-order", conversation)).toBe(status);
  });

  const broken = { inputSchema: null };
  const header = (type: string) => ({
    inputSchema: { type: "object", properties: { r: { type, "x-mcp-header": "Region" } } },
  });
  const dialect = { inputSchema: { type: "object", $schema: "https://example.com/mine" } };
  it.each([
    ["tools.names", [tool("a"), tool("b")], "supported"],
    ["tools.names", [tool("a"), tool("two words")], "partial"],
    ["tools.names", [tool("a"), tool("a")], "unsupported"],
    ["tools.names", [], "not-applicable"],
    ["tools.input-schema", [tool("a")], "supported"],
    ["tools.input-schema", [tool("a"), tool("b", broken)], "partial"],
    ["tools.input-schema", [tool("a", broken)], "unsupported"],
    ["tools.input-schema", [tool("a"), tool("b", dialect)], "unknown"],
    ["tools.input-schema", [tool("b", dialect)], "unknown"],
    ["tools.input-schema", [], "not-applicable"],
    ["tools.header-params", [tool("a")], "not-applicable"],
    ["tools.header-params", [tool("a"), tool("b", header("string"))], "supported"],
    ["tools.header-params", [tool("a", header("string")), tool("b", header("number"))], "partial"],
    ["tools.header-params", [tool("b", header("number"))], "unsupported"],
  ])("%s of %j: %s", (feature, items, status) => {
    expect(says(feature, talk({ tools: tools(...items) }))).toBe(status);
  });

  it("says nothing about tools it did not see, and asks nothing of a list without any", () => {
    const needList = PROBED_FEATURES.filter((f) =>
      /cache-scope|stable|names|schema|header/.test(f),
    );
    expect(needList).toHaveLength(5);
    const closed = { ...list({ tools: [] }), answer: signIn, pages: [] };
    for (const feature of needList.map((f) => f.replace(/^mcp\./, ""))) {
      expect(says(feature, talk({ tools: tools() }))).toBe("not-applicable");
      expect(says(feature, talk({ tools: closed }))).toBe("unknown");
      expect(says(feature, earlier({ tools: closed }))).toBe("unknown");
    }
    const silent = { era: undefined, introduction: undefined, discover: refused, tools: closed };
    expect(says("lists.cache-hints", talk(silent))).toBe("unknown");
  });

  it("names a number only where the tools differ, so a longer list is no news", () => {
    const evidence = (n: number, extra: unknown[] = []) =>
      judge(
        "mcp.tools.names",
        talk({ tools: tools(...Array.from({ length: n }, (_, i) => tool(`t${i}`)), ...extra) }),
        ENDPOINT,
      ).evidence;
    expect(evidence(3)).toBe(evidence(30));
    expect(evidence(3, [tool("x y")])).toContain(
      "a name in another form, or used twice: 1 of 4 tools",
    );
  });
});

describe("a tool definition", () => {
  const schema = (inputSchema: unknown) => hasValidSchema({ name: "a", inputSchema });
  it("needs a schema that is valid in the dialect it names", () => {
    const draft7 = "http://json-schema.org/draft-07/schema#";
    for (const good of [
      { type: "object" },
      { type: "object", additionalProperties: false },
      { type: "object", properties: { a: { type: ["string", "null"], minLength: 1 } } },
      { $schema: draft7, type: "object", properties: { a: { items: [{ type: "string" }] } } },
      { $schema: "http://json-schema.org/draft-06/schema#", type: "object" },
      { $schema: "https://json-schema.org/draft/2019-09/schema", type: "object" },
      // never fetched, and not judged
      { type: "object", properties: { a: { $ref: "https://example.com/other.json" } } },
    ])
      expect(schema(good), JSON.stringify(good)).toBe("yes");
    for (const bad of [
      undefined,
      null,
      true,
      {},
      { type: "string" },
      { type: "object", properties: { a: { type: "text" } } },
      { type: "object", required: "a" },
      // a list of item schemas is draft 7, not 2020-12
      { type: "object", properties: { a: { items: [{ type: "string" }] } } },
      { $schema: 7, type: "object" },
    ])
      expect(schema(bad), JSON.stringify(bad)).toBe("no");
    expect(schema({ type: "object", $schema: "http://json-schema.org/draft-04/schema#" })).toBe(
      "other",
    );
    expect(schema({ type: "object", $schema: "constructor" })).toBe("other");
  });

  const headers = (properties: unknown, more = {}) =>
    hasValidHeaders({ inputSchema: { type: "object", properties, ...more } });
  const region = { type: "string", "x-mcp-header": "Region" };
  it("may repeat a parameter in a header only as the specification allows", () => {
    expect(headers({ a: region })).toBe("yes");
    expect(headers({ a: { type: "object", properties: { b: region } } })).toBe("yes");
    for (const bad of [
      { a: { ...region, "x-mcp-header": "" } },
      { a: { ...region, "x-mcp-header": "Two words" } },
      { a: { ...region, "x-mcp-header": "A\r\nB" } },
      { a: { ...region, "x-mcp-header": 7 } },
      { a: { ...region, type: "number" } },
      { a: { ...region, type: undefined } },
      { a: region, b: { ...region, "x-mcp-header": "REGION" } },
      { a: { type: "array", items: region } },
      { a: { anyOf: [region] } },
      { a: { type: "array", items: { type: "object", properties: { b: region } } } },
    ])
      expect(headers(bad), JSON.stringify(bad)).toBe("no");
    expect(headers({}, { $defs: { a: region } })).toBe("no");
    expect(headers({}, { "x-mcp-header": "Region" })).toBe("no");
  });

  it("does not use the header where only a parameter or a value has that name", () => {
    expect(headers({ "x-mcp-header": { type: "string" } })).toBe("other");
    expect(headers({ a: { type: "object", default: { "x-mcp-header": "" } } })).toBe("other");
    expect(hasValidHeaders(null)).toBe("other");
  });

  it("is told apart by its name", () => {
    expect(usableNames([tool("a.b-C_1"), tool("ä"), tool("x".repeat(129)), {}, null])).toEqual([
      "yes",
      "no",
      "no",
      "no",
      "no",
    ]);
    expect(orderOf([tool("a"), {}], [tool("a"), {}])).toBe("same");
  });
});
