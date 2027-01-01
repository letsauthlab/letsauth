import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { currentRevision } from "@/lib/atlas";
import { type Dataset, getDataset } from "@/lib/data";
import { latestScan, requestLadder } from "@/lib/scanner";
import {
  type Fetcher,
  type Fixture,
  type FixtureResponse,
  recordingFetcher,
} from "@/scanner/fetch";
import { guardUrl, MAX_URL } from "@/scanner/guard";
import { toAppend, unreachedNote } from "@/scanner/observations";
import { type Report, scan } from "@/scanner/report";
import { disallowedBy, parseRobots } from "@/scanner/robots";
import { cutShort, scanTargets } from "@/scanner/run";
import { SCANNER_NAME, USER_AGENT } from "@/scanner/version";
import type { Observation } from "@/schema";

/** Whether `agent` may request `path` under `text`. */
const may = (text: string, path: string, agent = "ExampleBot") =>
  disallowedBy(parseRobots(text, agent), `https://www.example.com${path}`) === undefined;

const lines = (...all: string[]) => all.join("\n");

describe("the scanner's product token (RFC 9309 §2.2.1)", () => {
  it("holds only letters, hyphens and underscores and is part of the User-Agent header", () => {
    expect(SCANNER_NAME).toMatch(/^[A-Za-z_-]+$/);
    expect(USER_AGENT).toContain(SCANNER_NAME);
  });
});

describe("which group applies (RFC 9309 §2.2.1)", () => {
  it("merges every group that names the token, whatever its case", () => {
    const text = lines(
      "user-agent: ExampleBot",
      "disallow: /foo",
      "disallow: /bar",
      "",
      "User-Agent: examplebot",
      "Disallow: /baz",
    );
    for (const path of ["/foo", "/bar", "/baz"]) expect(may(text, path), path).toBe(false);
    expect(may(text, "/qux")).toBe(true);
  });

  it("leaves out the group for *, which names nobody (spec 028)", () => {
    const text = lines("user-agent: *", "disallow: /", "", "user-agent: BazBot", "disallow: /baz");
    expect(may(text, "/foo")).toBe(true);
    expect(may(text, "/foo", "BazBot")).toBe(true);
    expect(may(text, "/baz", "BazBot")).toBe(false);
    // a group for everyone that also names the token is meant for it
    for (const both of [
      ["User-agent: *", "User-agent: ExampleBot"],
      ["User-agent: ExampleBot", "User-agent: *"],
    ])
      expect(may(lines(...both, "Disallow: /"), "/mcp")).toBe(false);
  });

  it("lets a group without rules allow everything", () => {
    const text = lines("User-agent: OtherBot", "Disallow: /", "User-agent: ExampleBot");
    expect(may(text, "/mcp")).toBe(true);
    expect(may(text, "/mcp", "OtherBot")).toBe(false);
  });

  it("applies no rule without a matching group, and ignores rules outside a group", () => {
    expect(may("", "/mcp")).toBe(true);
    expect(may("Disallow: /", "/mcp")).toBe(true);
    expect(may(lines("User-agent: BazBot", "Disallow: /"), "/mcp")).toBe(true);
  });

  it("does not take a longer or shorter name for the token", () => {
    expect(may(lines("User-agent: ExampleBot-News", "Disallow: /"), "/mcp")).toBe(true);
    expect(may(lines("User-agent: Example", "Disallow: /"), "/mcp")).toBe(true);
    // a version after the token is a common mistake; the name still says who is meant
    expect(may(lines("User-agent: ExampleBot/1.0", "Disallow: /"), "/mcp")).toBe(false);
  });

  it("is not split by records of other kinds (§2.2.4)", () => {
    const text = lines(
      "User-agent: ExampleBot",
      "Crawl-delay: 5",
      "Sitemap: https://www.example.com/sitemap.xml",
      "User-agent: BazBot",
      "Disallow: /a",
      "Sitemap: https://www.example.com/sitemap2.xml",
      "Disallow: /b",
    );
    for (const agent of ["ExampleBot", "BazBot"])
      for (const path of ["/a", "/b"]) expect(may(text, path, agent), agent + path).toBe(false);
  });
});

describe("which rule decides (RFC 9309 §2.2.2)", () => {
  it("takes the longest match, whatever the order (§5.2)", () => {
    const text = lines(
      "User-Agent: foobot",
      "Allow: /example/page/",
      "Disallow: /example/page/disallowed.gif",
    );
    expect(may(text, "/example/page/disallowed.gif", "foobot")).toBe(false);
    expect(may(text, "/example/page/", "foobot")).toBe(true);
  });

  it("prefers Allow when both are equally long", () => {
    for (const rules of [
      ["Allow: /mcp", "Disallow: /mcp"],
      ["Disallow: /mcp", "Allow: /mcp"],
    ])
      expect(may(lines("User-agent: ExampleBot", ...rules), "/mcp")).toBe(true);
  });

  it("matches from the start of the path, case-sensitively, and includes the query", () => {
    const text = lines("User-agent: ExampleBot", "Disallow: /mcp?full");
    expect(may(text, "/mcp?full=1")).toBe(false);
    expect(may(text, "/mcp")).toBe(true);
    expect(may(text, "/MCP?full=1")).toBe(true);
    expect(may(text, "/v1/mcp?full=1")).toBe(true);
  });

  it("takes an empty Disallow for no rule and always allows /robots.txt", () => {
    expect(may(lines("User-agent: ExampleBot", "Disallow:"), "/mcp")).toBe(true);
    expect(may(lines("User-agent: ExampleBot", "Disallow: /"), "/robots.txt")).toBe(true);
  });

  it.each([
    ["/foo/bar?baz=quz", "/foo/bar?baz=quz"],
    ["/foo/bar/ツ", "/foo/bar/%E3%83%84"],
    ["/foo/bar/%E3%83%84", "/foo/bar/ツ"],
    ["/foo/bar/%e3%83%84", "/foo/bar/%E3%83%84"],
    ["/foo/bar/%62%61%7A", "/foo/bar/baz"],
    ["/foo/bar/baz", "/foo/bar/%62%61%7A"],
  ])("compares one spelling of a path: %s and %s (figure 4)", (pattern, path) => {
    expect(may(lines("User-agent: ExampleBot", `Disallow: ${pattern}`), path)).toBe(false);
  });
});

describe("special characters (RFC 9309 §2.2.3)", () => {
  it.each([
    ["/this/path/exactly$", "/this/path/exactly", false],
    ["/this/path/exactly$", "/this/path/exactly/not", true],
    ["/this/*/exactly", "/this/a/b/exactly", false],
    ["/this/*/exactly", "/this/exactly", true],
    ["*.gif$", "/a/b.gif", false],
    ["*.gif$", "/a/b.gif?x", true],
    ["/a*b*c$", "/abcbc", false],
    ["/a*b*c$", "/abcb", true],
    ["/ab*b$", "/ab", true],
    ["/*", "/mcp", false],
    ["/path/file-with-a-%2A.html", "/path/file-with-a-*.html", false],
    ["/path/file-with-a-%2A.html", "/path/file-with-a-b.html", true],
    ["/path/foo-%24", "/path/foo-$", false],
    ["/a$b", "/a$b", false],
  ])("%s against %s", (pattern, path, allowed) => {
    expect(may(lines("User-agent: ExampleBot", `Disallow: ${pattern}`), path)).toBe(allowed);
  });

  it("drops comments", () => {
    const text = lines(
      "# all",
      "User-agent: ExampleBot # you",
      "Disallow: /mcp # not here",
      "#x: y",
    );
    expect(may(text, "/mcp")).toBe(false);
    expect(may(text, "/other")).toBe(true);
  });

  it("stays fast on 512 KiB of hostile rules and the longest URL the scanner opens", async () => {
    const long = `https://www.example.com/${"a".repeat(100_000)}`;
    expect(await guardUrl(long, async () => ["93.184.216.34"])).toMatchObject({ ok: false });
    const rule = parseRobots(
      lines("User-agent: ExampleBot", ...Array(40_000).fill("Disallow:*ab")),
      "ExampleBot",
    );
    expect(rule).toHaveLength(40_000);
    const start = performance.now();
    expect(disallowedBy(rule, long.slice(0, MAX_URL))).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("stays fast on a hostile pattern", () => {
    const text = lines(
      "User-agent: ExampleBot",
      ...Array(200).fill(`Disallow: /${"*a".repeat(2_000)}b`),
    );
    const start = performance.now();
    expect(may(text, `/${"a".repeat(4_000)}`)).toBe(true);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe("the RFC's simple example (§5.1)", () => {
  const text = lines(
    "            User-Agent: anybot", // `*` in the RFC
    "            Disallow: *.gif$",
    "            Disallow: /example/",
    "            Allow: /publications/",
    "",
    "            User-Agent: foobot",
    "            Disallow:/",
    "            Allow:/example/page.html",
    "            Allow:/example/allowed.gif",
    "",
    "            User-Agent: barbot",
    "            User-Agent: bazbot",
    "            Disallow: /example/page.html",
    "",
    "            User-Agent: quxbot",
    "",
  );
  it.each([
    ["anybot", "/publications/x", true],
    ["anybot", "/example/x", false],
    ["anybot", "/x.gif", false],
    ["foobot", "/example/page.html", true],
    ["foobot", "/example/allowed.gif", true],
    ["foobot", "/publications/x", false],
    ["barbot", "/example/page.html", false],
    ["bazbot", "/example/page.html", false],
    ["bazbot", "/example/x", true],
    ["quxbot", "/example/page.html", true],
  ])("%s on %s", (agent, path, allowed) => {
    expect(may(text, path, agent)).toBe(allowed);
  });

  it("reads the same with any line ending and a byte order mark", () => {
    for (const eol of ["\r\n", "\r"]) {
      const other = `\uFEFF${text.replaceAll("\n", eol)}`;
      expect(may(other, "/example/x", "anybot")).toBe(false);
      expect(may(other, "/example/page.html", "foobot")).toBe(true);
    }
  });

  it("finds no rule in a web page answered in its place", () => {
    expect(may("<!doctype html>\n<title>Sign in: Example</title><p>User-agent</p>", "/mcp")).toBe(
      true,
    );
  });
});

const base = getDataset();
const revision = currentRevision(base).id;
const listed = base.servers.find((s) => !s.withdrawn && s.transport !== "stdio-only");
if (!listed) throw new Error("no server");

const HOST = "https://mcp.example.com";
const AUTH = "https://auth.example.com";
const TARGET = `${HOST}/mcp`;
const PRM = `${HOST}/.well-known/oauth-protected-resource`;
const POINTER = `${HOST}/oauth/prm.json`;

const load = (name: string) =>
  JSON.parse(
    readFileSync(resolve(__dirname, `../fixtures/scanner/${name}.json`), "utf8"),
  ) as Fixture;

const rules = (...all: string[]): FixtureResponse => ({
  body: lines(`User-agent: ${SCANNER_NAME}`, ...all),
});

/** One scan of a recorded server, with the given `robots.txt` answers by origin. */
async function scanned(
  name: string,
  robots: Record<string, FixtureResponse>,
  now = "2026-12-31T02:17:00Z",
) {
  const f = load(name);
  for (const [origin, r] of Object.entries(robots)) f.responses[`${origin}/robots.txt`] = r;
  const fetcher = recordingFetcher(f);
  const report = await scan({ url: f.target, serverId: listed?.id }, base, { fetcher, now });
  const cells = Object.fromEntries(report.checks.map((c) => [c.feature, c]));
  const asked = fetcher.requests.filter((u) => !u.endsWith("/robots.txt"));
  return { report, cells, asked, requests: fetcher.requests };
}
const cell = (r: { cells: Record<string, Report["checks"][number]> }, id: string) => {
  const c = r.cells[id];
  if (!c) throw new Error(`no cell ${id}`);
  return c;
};
const only = (observations: Observation[]): Dataset => ({
  ...base,
  observations,
  locations: undefined,
});

describe("a scan follows robots.txt (spec 028)", () => {
  it("scans as before when only a rule for everyone disallows it", async () => {
    const all: FixtureResponse = { body: "User-agent: *\nDisallow: /" };
    const plain = await scanned("complete", {});
    const r = await scanned("complete", { [HOST]: all, [AUTH]: all });
    expect(r.asked).toEqual(plain.asked);
    expect(r.report.checks).toEqual(plain.report.checks);
  });

  it("changes nothing for a server that allows it", async () => {
    const plain = await scanned("complete", {});
    const allowed = await scanned("complete", {
      [HOST]: rules("Disallow: /admin", "Allow: /mcp"),
      [AUTH]: rules("Disallow:"),
    });
    const said = (r: typeof plain) => r.report.checks.map((c) => [c.feature, c.status, c.evidence]);
    expect(said(allowed)).toEqual(said(plain));
    expect(toAppend(allowed.report, only(plain.report.observations))).toEqual([]);
  });

  it("does not ask a disallowed endpoint; what the metadata says is still judged", async () => {
    const before = await scanned("complete", {});
    const r = await scanned(
      "complete",
      { [HOST]: rules("Disallow: /mcp") },
      "2027-01-01T02:17:00Z",
    );
    expect(r.asked.some((u) => u.endsWith(TARGET))).toBe(false);
    for (const id of ["mcp.prm.www-authenticate", "mcp.rs.scope-challenge"]) {
      expect(cell(r, id)).toMatchObject({
        status: "unknown",
        evidence: `${TARGET} — not requested (robots.txt: "Disallow: /mcp" for letsauth-scanner); the challenge was not read, nothing to judge`,
      });
      expect(cell(r, id).unreached).toBeUndefined();
    }
    // nothing else moved, and the two cells replace what stood there, once
    const changed = toAppend(r.report, only(before.report.observations));
    expect(changed.map((o) => o.feature).sort()).toEqual([
      "mcp.prm.www-authenticate",
      "mcp.rs.scope-challenge",
    ]);
    const now = [...before.report.observations, ...changed];
    expect(toAppend(r.report, only(now))).toEqual([]);
  });

  it("follows the group that names it, whatever the one for * says", async () => {
    const own = (...all: string[]): FixtureResponse => ({
      body: lines("User-agent: *", "Disallow: /", `User-agent: ${SCANNER_NAME}`, ...all),
    });
    expect((await scanned("complete", { [HOST]: own("Allow: /") })).asked).toContain(TARGET);
    const closed = await scanned("complete", { [HOST]: own("Disallow: /mcp") });
    expect(cell(closed, "mcp.rs.scope-challenge").evidence).toContain(`for ${SCANNER_NAME})`);
  });

  it("asks nothing but robots.txt when a host disallows everything, and calls nothing unsupported", async () => {
    const r = await scanned("complete", { [HOST]: rules("Disallow: /") });
    expect(r.requests).toEqual([`${HOST}/robots.txt`]);
    expect(cutShort(r.report)).toBe(false);
    for (const c of r.report.checks) {
      expect(c.status, c.feature).toBe("unknown");
      expect(c.evidence, c.feature).toContain("not requested (robots.txt: ");
      expect(c.evidence.length, c.feature).toBeLessThanOrEqual(300);
    }
  });

  it("does not go on to the root location when the first one is disallowed", async () => {
    const r = await scanned("root-prm", { [HOST]: rules("Disallow: /.well-known/*/mcp") });
    expect(r.asked).not.toContain(PRM);
    for (const id of ["mcp.prm", "mcp.prm.well-known"])
      expect(cell(r, id).status, id).toBe("unknown");
  });

  it("still follows the challenge when the well-known locations are disallowed", async () => {
    const r = await scanned("challenge-pointer", { [HOST]: rules("Disallow: /.well-known/") });
    // the Server Card's address is not under /.well-known/, the catalogue's is (022)
    expect(r.asked).toEqual([
      TARGET,
      POINTER,
      `${AUTH}/.well-known/oauth-authorization-server`,
      `${TARGET}/server-card`,
    ]);
    expect(cell(r, "mcp.prm").status).toBe("supported");
    expect(cell(r, "mcp.prm.well-known").status).toBe("unknown");
  });

  it("does not call metadata missing when the endpoint that could point at it was not asked", async () => {
    for (const name of ["no-prm", "challenge-pointer"]) {
      const r = await scanned(name, { [HOST]: rules("Disallow: /mcp") });
      expect(cell(r, "mcp.prm").status, name).toBe("unknown");
      expect(cell(r, "mcp.prm").evidence, name).toContain("not requested");
    }
  });

  it("does not fetch a disallowed pointer or authorization server", async () => {
    const pointer = await scanned("challenge-pointer", { [HOST]: rules("Disallow: /oauth/") });
    expect(pointer.asked).not.toContain(POINTER);
    expect(cell(pointer, "mcp.prm").status).toBe("unknown");

    const auth = await scanned("complete", { [AUTH]: rules("Disallow: /.well-known/") });
    expect(auth.asked.some((u) => u.startsWith(AUTH))).toBe(false);
    for (const [id, c] of Object.entries(auth.cells)) {
      if (id.startsWith("mcp.as.")) expect(c.status, id).toBe("unknown");
      else expect(c.status, id).toBe("supported");
    }
  });

  it("says when scopes might be in a challenge it may not read", async () => {
    const r = await scanned("challenge-scope-offline", { [HOST]: rules("Disallow: /mcp") });
    expect(cell(r, "mcp.prm.no-offline-access")).toMatchObject({ status: "unknown" });
    expect(cell(r, "mcp.prm.no-offline-access").evidence).toContain("not requested");
  });

  it("shortens a long pattern in the evidence", async () => {
    const r = await scanned("complete", { [HOST]: rules(`Disallow: /mcp${"*".repeat(200)}`) });
    expect(cell(r, "mcp.rs.scope-challenge").evidence).toContain(
      `"Disallow: /mcp${"*".repeat(55)}…" for letsauth-scanner); the challenge was not read`,
    );
  });
});

/** Answers a fixture through the real fetcher's redirect rule, which recorded responses do not have. */
function following(f: Fixture): Fetcher {
  const recorded = recordingFetcher(f);
  return async (url, mode, rule) => {
    const to = f.responses[url]?.headers?.location;
    const next = to && new URL(to, url).href;
    if (!next) return recorded(url, mode, rule);
    const kept = rule?.(next);
    if (!kept) return recorded(next, mode, rule);
    const detail = `not followed to ${next}: ${kept}`;
    return { url, kind: "error", status: 302, error: "redirect", detail, withheld: true };
  };
}

describe("nothing is judged from second best when robots.txt kept the best back (spec 028)", () => {
  const cells = async (f: Fixture) => {
    const report = await scan({ url: f.target }, base, { fetcher: following(f) });
    return { report, cells: Object.fromEntries(report.checks.map((c) => [c.feature, c])) };
  };
  const AS_RFC = `${AUTH}/.well-known/oauth-authorization-server`;
  const AS_OIDC = `${AUTH}/.well-known/openid-configuration`;

  it("stops at a location that redirects to a disallowed path", async () => {
    const f = load("complete");
    f.responses[`${AUTH}/api/metadata`] = f.responses[AS_RFC] as FixtureResponse;
    f.responses[AS_RFC] = { status: 302, headers: { location: "/api/metadata" } };
    f.responses[AS_OIDC] = { body: { issuer: AUTH } };
    expect(cell(await cells(f), "mcp.as.pkce-s256").status).toBe("supported");
    f.responses[`${AUTH}/robots.txt`] = rules("Disallow: /api/");
    const r = await cells(f);
    for (const [id, c] of Object.entries(r.cells)) {
      if (!id.startsWith("mcp.as.")) continue;
      expect(c.status, id).toBe("unknown");
      expect(c.evidence, id).toContain('robots.txt: "Disallow: /api/" for letsauth-scanner');
    }
  });

  it("does not call the metadata missing when the endpoint redirects to a disallowed path", async () => {
    const f = load("challenge-pointer");
    f.responses[`${TARGET}/`] = f.responses[TARGET] as FixtureResponse;
    f.responses[TARGET] = { status: 308, headers: { location: "/mcp/" } };
    f.responses[`POST ${TARGET}`] = { status: 405 };
    f.responses[PRM] = { body: { resource: "https://other.example" } };
    f.responses[`${HOST}/robots.txt`] = rules("Disallow: /mcp/");
    const r = await cells(f);
    expect(r.report.requests.some((q) => q.method === "POST")).toBe(false);
    for (const id of ["mcp.prm", "mcp.prm.www-authenticate", "mcp.rs.scope-challenge"]) {
      expect(cell(r, id).status, id).toBe("unknown");
      expect(cell(r, id).evidence, id).toContain(
        'robots.txt: "Disallow: /mcp/" for letsauth-scanner',
      );
    }
  });

  it("does not judge scopes from the challenge when the metadata that names them was not read", async () => {
    for (const [listed, challenged] of [
      ["read offline_access", "read"],
      ["read", "read offline_access"],
    ] as const) {
      const f = load("complete");
      f.responses[`${PRM}/mcp`] = {
        body: { resource: TARGET, scopes_supported: listed.split(" ") },
      };
      f.responses[TARGET] = {
        status: 401,
        headers: { "www-authenticate": `Bearer scope="${challenged}"` },
      };
      f.responses[`${HOST}/robots.txt`] = rules("Disallow: /", "Allow: /mcp");
      const c = cell(await cells(f), "mcp.prm.no-offline-access");
      expect(c.status).toBe("unknown");
      expect(c.evidence).toContain(
        'not requested (robots.txt: "Disallow: /" for letsauth-scanner)',
      );
    }
  });

  it("names the rule when a document for another resource is all it could read", async () => {
    const f = load("no-prm");
    f.responses[PRM] = { body: { resource: "https://other.example" } };
    expect(cell(await cells(f), "mcp.prm").status).toBe("unsupported");
    f.responses[`${HOST}/robots.txt`] = rules("Disallow: /mcp");
    const c = cell(await cells(f), "mcp.prm");
    expect(c.status).toBe("unknown");
    expect(c.evidence).toContain(
      'not requested (robots.txt: "Disallow: /mcp" for letsauth-scanner)',
    );
  });

  it("names the rule also when a metadata request failed for another reason", async () => {
    const f = load("no-prm");
    f.responses[`${PRM}/mcp`] = { body: { resource: "https://other.example" } };
    f.responses[PRM] = { error: "tls" };
    f.responses[`${HOST}/robots.txt`] = rules("Disallow: /mcp");
    for (const id of ["mcp.prm", "mcp.prm.no-offline-access"])
      expect(cell(await cells(f), id).evidence, id).toMatch(
        /^https:\/\/mcp\.example\.com\/mcp — not requested \(robots\.txt: "Disallow: \/mcp" for letsauth-scanner\)/,
      );
  });

  it("names the rule, not the pointer, when only the well-known locations were kept back", async () => {
    const f = load("challenge-pointer");
    f.responses[POINTER] = { status: 404 };
    f.responses[`${HOST}/robots.txt`] = rules("Disallow: /.well-known/");
    expect(cell(await cells(f), "mcp.prm").evidence).toContain(
      `${PRM}/mcp — not requested (robots.txt: "Disallow: /.well-known/" for letsauth-scanner)`,
    );
  });
});

describe("a robots.txt that cannot be read (spec 028)", () => {
  it.each([
    [{ status: 503 }, "robots.txt: HTTP 503"],
    [{ status: 429 }, "robots.txt: HTTP 429"],
    [{ error: "timeout" }, "robots.txt: timed out"],
    [{ error: "connection" }, "robots.txt: ECONNREFUSED"],
  ] as [FixtureResponse, string][])(
    "%j: nothing is requested, known cells stay, the summary names the host",
    async (answer, why) => {
      const seen = only((await scanned("complete", {})).report.observations);
      const r = await scanned("complete", { [HOST]: answer });
      expect(r.requests).toEqual([`${HOST}/robots.txt`]);
      expect(cutShort(r.report)).toBe(true);
      expect(toAppend(r.report, seen)).toEqual([]);
      expect(unreachedNote(r.report, [])).toContain(`mcp.example.com (${why})`);
      for (const c of r.report.checks) expect(c.evidence).toContain(`not requested (${why})`);
    },
  );

  it.each([
    { error: "tls" },
    { status: 302, headers: { location: "http://x.example/" } },
  ] as FixtureResponse[])("%j names nobody: the scan goes on as before", async (answer) => {
    const plain = await scanned("complete", {});
    const r = await scanned("complete", { [HOST]: answer, [AUTH]: answer });
    expect(r.asked).toEqual(plain.asked);
    expect(cutShort(r.report)).toBe(false);
    expect(r.report.checks).toEqual(plain.report.checks);
  });

  it("scans as before when there is no file", async () => {
    for (const status of [401, 403, 404]) {
      const r = await scanned("complete", { [HOST]: { status }, [AUTH]: { status } });
      expect(cell(r, "mcp.as.metadata").status).toBe("supported");
    }
  });
});

describe("one run over several servers (spec 028)", () => {
  it("reads a shared host's robots.txt once per round, and again at the second look", async () => {
    const f = load("complete");
    let down = true;
    const recorded = recordingFetcher(f);
    const asked: string[] = [];
    const fetcher: Fetcher = async (url, mode, rule) => {
      asked.push(url);
      if (url === `${AUTH}/robots.txt` && down)
        return { url, kind: "error", status: 503, error: "server-error", detail: "HTTP 503" };
      return recorded(url, mode, rule);
    };
    const done: Report[] = [];
    await scanTargets(["first", "second"], {
      scan: (_, caches) => scan({ url: f.target }, base, { fetcher, ...caches }),
      done: (_, result) => {
        if (!(result instanceof Error)) done.push(result);
      },
      pauseMs: 0,
      sleep: async () => {
        expect(asked.filter((u) => u === `${AUTH}/robots.txt`)).toHaveLength(1);
        expect(asked.filter((u) => u === `${HOST}/robots.txt`)).toHaveLength(1);
        down = false;
      },
    });
    expect(asked.filter((u) => u === `${AUTH}/robots.txt`)).toHaveLength(2);
    expect(done).toHaveLength(2);
    for (const report of done)
      expect(report.checks.find((c) => c.feature === "mcp.as.metadata")?.status).toBe("supported");
  });
});

describe("the server page's request list (spec 028)", () => {
  it("shows what was not requested as such", async () => {
    const r = await scanned("complete", { [HOST]: rules("Disallow: /mcp") });
    const server = { ...listed, url: TARGET };
    const ladder = requestLadder(latestScan(only(r.report.observations), server, revision));
    expect(ladder.find((l) => l.url === TARGET)).toEqual({
      method: "GET",
      url: TARGET,
      answer: "not requested, robots.txt",
      read: ["nothing"],
    });
    expect(ladder[0]).toMatchObject({ answer: "HTTP 200" });

    // the endpoint named inside another cell's evidence reads the same way
    const none = await scanned("no-prm", { [HOST]: rules("Disallow: /mcp") });
    const line = requestLadder(latestScan(only(none.report.observations), server, revision));
    expect(line.filter((l) => l.url === TARGET)).toHaveLength(1);
    expect(line.find((l) => l.url === TARGET)?.answer).toBe("not requested, robots.txt");
  });
});
