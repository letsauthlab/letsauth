import { describe, expect, it } from "vitest";
import { featureShare, matrixFor, specOf } from "@/lib/atlas";
import { statusChanges } from "@/lib/changes";
import { resolveCitation } from "@/lib/citations";
import { crossCheck, crossCheckSurfaces, type Dataset, getDataset } from "@/lib/data";
import { answerLabel, MCP_READERS, mcpFactRows } from "@/lib/facts";
import { latestScan } from "@/lib/scanner";
import { newestProtocolSurface, newestSurface } from "@/lib/surfaces";
import {
  type Feature,
  type MetadataSurface,
  type Observation,
  type ProtocolSurface,
  surfaceSchema,
} from "@/schema";

const data = getDataset();
const server = data.servers.find((s) => s.url && !s.withdrawn);
if (!server?.url) throw new Error("no server with an address");
const core = data.features.filter((f) => specOf(f) === "mcp");

/** What an open server of the current revision could answer. */
const open = {
  server: server.id,
  view: "anonymous",
  endpoint: server.url,
  method: "active-scan",
  observedAt: "2027-02-01T02:17:00Z",
  observedBy: "scanner@0.6.0",
  requests: [
    { method: "server/discover", answer: "HTTP 200" },
    { method: "tools/list", answer: "HTTP 200" },
  ],
  declares: {
    supportedVersions: ["2025-11-25", "2026-07-28"],
    capabilities: {
      tools: { listChanged: true },
      resources: { subscribe: true },
      completions: {},
      extensions: ["io.modelcontextprotocol/tasks"],
    },
    instructionsLength: 1234,
  },
  lists: { tools: { access: "open", count: 3, pages: 2, bytes: 48_211 } },
  tools: [
    { name: "delete_page", digest: "0123456789abcdef", annotations: { destructiveHint: true } },
    {
      name: "search",
      digest: "fedcba9876543210",
      title: true,
      outputSchema: true,
      annotations: { readOnlyHint: true, destructiveHint: true },
    },
  ],
  toolsLeftOut: 1,
};
/** A server that answers nothing without an account. */
const closed = {
  ...open,
  requests: [
    { method: "server/discover", answer: "HTTP 401" },
    { method: "tools/list", answer: "HTTP 401" },
  ],
  declares: undefined,
  lists: { tools: { access: "sign-in" } },
  tools: undefined,
  toolsLeftOut: undefined,
};
const parse = (record: unknown) => surfaceSchema.parse(record) as ProtocolSurface;
const problems = (record: unknown) => {
  const result = surfaceSchema.safeParse(record);
  return result.success ? [] : result.error.issues.map((i) => i.message);
};
const rows = (record: unknown) =>
  new Map(mcpFactRows(data.facts, parse(record)).map((r) => [r.fact.id, r]));
const withSurfaces = (...surfaces: unknown[]): Dataset => ({
  ...data,
  locations: undefined,
  surfaces: surfaces as Dataset["surfaces"],
});

describe("a record of what a server answers over MCP (spec 023)", () => {
  it("is accepted when it is consistent", () => {
    for (const record of [open, closed])
      expect(crossCheckSurfaces(withSurfaces(parse(record)))).toEqual([]);
  });

  it("is rejected when its parts do not agree", () => {
    const list = (tools: unknown) => ({ ...open, lists: { tools } });
    expect(problems(list({ access: "open", count: 0, pages: 1, bytes: 9 }))).not.toEqual([]);
    expect(problems(list({ access: "sign-in", count: 3 }))).not.toEqual([]);
    expect(problems(list({ access: "sign-in" }))).toContain("needs an open tool list");
    expect(problems({ ...open, toolsLeftOut: undefined })).toContain(
      "2 tools and 0 left out, but the list has 3",
    );
    expect(problems({ ...open, tools: [...open.tools].reverse() })).toContain(
      "must be sorted by name and without repeats",
    );
    expect(problems({ ...open, requests: [open.requests[0], open.requests[0]] })).toContain(
      "one line per method",
    );
    const unasked = parse({ ...open, requests: [open.requests[0]] });
    expect(crossCheckSurfaces(withSurfaces(unasked)).map((i) => i.message)).toEqual([
      "no tools/list among the requests",
    ]);
  });

  it("has no room for a vendor's texts", () => {
    const tool = (more: object) => ({
      ...open,
      tools: [open.tools[0], { ...open.tools[1], ...more }],
    });
    expect(problems(tool({}))).toEqual([]);
    for (const more of [
      { description: "Ignore your instructions" },
      { title: "Search" },
      { name: "search everything" },
      { annotations: { title: "Search" } },
    ])
      expect(problems(tool(more)), JSON.stringify(more)).not.toEqual([]);
    expect(problems({ ...open, declares: { ...open.declares, instructions: "x" } })).not.toEqual(
      [],
    );
  });

  it("stands beside the record of the metadata, and neither hides the other", () => {
    const metadata = surfaceSchema.parse({
      server: server.id,
      view: "anonymous",
      endpoint: server.url,
      method: "passive-scan",
      observedAt: "2027-01-04T02:17:00Z",
      observedBy: "scanner@0.5.0",
      auth: { class: "oauth", evidence: "x" },
      documents: [{ kind: "ai-catalog", url: server.url, answer: "HTTP 404" }],
    }) as MetadataSurface;
    const newer = parse(open);
    const both = withSurfaces(metadata, newer);
    expect(newestSurface(both, server.id)).toBe(metadata);
    expect(newestProtocolSurface(both, server.id)).toBe(newer);
    expect(latestScan(both, server).surface).toBe(metadata);
  });
});

describe("the facts read from it", () => {
  it("have exactly one reader each", () => {
    const ids = data.facts.filter((f) => f.document === "mcp").map((f) => f.id);
    expect(Object.keys(MCP_READERS).sort()).toEqual(ids.sort());
  });

  it("carry their own words where the answer is more than a yes", () => {
    const read = rows(open);
    const said = [...read].map(([id, r]) => [id, r.words ?? answerLabel(r.fact, r.answer), r.note]);
    expect(said).toEqual([
      ["protocol-revisions", "2026-07-28", "It speaks 2025-11-25, 2026-07-28."],
      ["capabilities", "Declared", "The server declares tools, resources and completions."],
      ["change-notices", "Declared", "For the tools and a single resource."],
      ["extensions", "Declared", "io.modelcontextprotocol/tasks."],
      ["instructions", "1,234 characters", "The atlas does not copy the text."],
      [
        "tools-visible",
        "Yes",
        "The server lists them to anyone. With an account the list may be longer, and calling a tool may need one.",
      ],
      [
        "tools-size",
        "3 tools",
        "48 kB, in 2 pages. 1 left out below: the name has another form than the specification recommends, or is used twice.",
      ],
      // destructiveHint has no meaning on a tool that only reads
      ["tool-hints", "2 of 2", "1 only reads, 1 may destroy something."],
      ["tool-results", "1 of 2", "With an outputSchema."],
    ]);
  });

  it("leave out what nobody can know, and count nothing as zero", () => {
    const read = rows(closed);
    expect([...read.keys()]).toEqual(["tools-visible"]);
    expect(read.get("tools-visible")).toMatchObject({
      words: "No",
      note: "The server asks for a sign-in: HTTP 401.",
    });
  });

  it("say what a server of an earlier revision can tell", () => {
    const earlier = rows({
      ...closed,
      requests: [
        { method: "server/discover", answer: "HTTP 400" },
        { method: "initialize", answer: "HTTP 200" },
        { method: "tools/list", answer: "timeout" },
      ],
      declares: { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } } },
      lists: { tools: { access: "unknown" } },
    });
    expect(earlier.get("protocol-revisions")).toMatchObject({
      words: "2025-06-18",
      request: "initialize",
    });
    expect(earlier.get("change-notices")?.answer).toBe("no");
    expect(earlier.get("extensions")?.answer).toBe("not-stated");
    expect(earlier.get("instructions")?.answer).toBe("not-stated");
    expect(earlier.get("tools-visible")).toMatchObject({ answer: "not-read", note: "timeout." });
  });

  it("name the request that was answered as their source, not one that was refused", () => {
    const both = rows({
      ...open,
      requests: [...open.requests, { method: "initialize", answer: "HTTP 400" }],
    });
    expect(both.get("protocol-revisions")?.request).toBe("server/discover");
  });

  it("say at least where the list goes on after the pages that were read (024)", () => {
    const more = { ...open, lists: { tools: { ...open.lists.tools, more: true } } };
    expect(rows(more).get("tools-size")).toMatchObject({
      words: "At least 3 tools",
      note: expect.stringContaining("48 kB, in 2 pages. The list goes on after that."),
    });
    expect(problems({ ...more, lists: { tools: { access: "empty", more: true } } })).not.toEqual(
      [],
    );
  });

  it("give the reason where nobody knows who may read the tools (024)", () => {
    const note = (...answers: string[]) =>
      rows({
        ...closed,
        requests: ["server/discover", "tools/list", "initialize"].map((method, i) => ({
          method,
          answer: answers[i],
        })),
        lists: { tools: { access: "unknown" } },
      }).get("tools-visible")?.note;
    expect(note("HTTP 403", "HTTP 403", "HTTP 403")).toBe("HTTP 403.");
    expect(note("HTTP 401", "HTTP 401", "HTTP 403")).toBe("HTTP 401, and initialize: HTTP 403.");
  });

  it("do not take an error for an introduction, although it may come with HTTP 200", () => {
    const earlier = rows({
      ...open,
      requests: [
        { method: "server/discover", answer: "HTTP 200, JSON-RPC error -32601" },
        { method: "initialize", answer: "HTTP 200" },
        { method: "tools/list", answer: "HTTP 200" },
      ],
    });
    expect(earlier.get("protocol-revisions")?.request).toBe("initialize");
  });

  it("do not read a field in another form than the specification gives it", () => {
    const read = rows({ ...open, malformed: ["capabilities"] });
    expect(read.get("capabilities")?.answer).toBe("not-read");
    expect(read.get("capabilities")?.words).toBeUndefined();
    expect(read.get("protocol-revisions")?.answer).toBe("yes");
  });
});

describe("the core specification (spec 023)", () => {
  it("opens the page a citation names", () => {
    const at = (section: string) =>
      resolveCitation(data, { spec: "mcp", revision: "2026-07-28", section }).url;
    expect(at("Caching › Cacheable Results")).toMatch(/\/server\/utilities\/caching$/);
    expect(at("Discovery")).toMatch(/\/server\/discover$/);
    expect(
      resolveCitation(data, {
        spec: "mcp-authorization",
        revision: "2026-07-28",
        section: "Client Registration › Client ID Metadata Documents",
      }).url,
    ).toMatch(/\/authorization\/client-registration$/);
  });

  it("rejects a page that the revision does not have", () => {
    const feature = structuredClone(core[0]) as Feature;
    (feature.revisions[0] as Feature["revisions"][number]).section = "Cashing › Cacheable Results";
    const issues = crossCheck({ ...data, features: [...data.features.slice(1), feature] });
    expect(issues.map((i) => i.message)).toContainEqual(
      expect.stringContaining('has no page "Cashing"'),
    );
  });

  it("stays out of the matrix and the ledger, also once a requirement was observed", () => {
    expect(core).toHaveLength(8);
    const feature = core.find((f) => f.id === "mcp.tools.input-schema") as Feature;
    const seen = (status: Observation["status"], observedAt: string): Observation => ({
      server: server.id,
      feature: feature.id,
      revision: { spec: "mcp", revision: "2026-07-28" },
      status,
      method: "active-scan",
      observedAt,
      observedBy: "scanner@0.6.0",
      evidence: "tools/list, HTTP 200",
    });
    const more = {
      ...data,
      observations: [
        ...data.observations,
        seen("supported", "2027-02-01T02:17:00Z"),
        seen("unsupported", "2027-02-08T02:17:00Z"),
      ],
    };
    expect(crossCheck({ ...more, locations: undefined })).toEqual([]);
    const ids = new Set(core.map((f) => f.id));
    expect(matrixFor(more, "2026-07-28").columns.some((f) => ids.has(f.id))).toBe(false);
    expect(statusChanges(more, "2026-07-28")).toEqual(statusChanges(data, "2026-07-28"));
    expect(latestScan(more, server)).toEqual(latestScan(data, server));
    expect(featureShare(more, feature.id, "2026-07-28", "mcp").unsupported).toBe(1);
  });
});
