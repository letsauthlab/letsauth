import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { currentRevision } from "@/lib/atlas";
import { type Dataset, getDataset } from "@/lib/data";
import { type Fetcher, type Fixture, recordingFetcher } from "@/scanner/fetch";
import { heldCells, toAppend, unreachedNote } from "@/scanner/observations";
import { type Report, scan } from "@/scanner/report";
import { cutShort, scanTargets, unreachedHosts } from "@/scanner/run";
import type { Observation } from "@/schema";

const base = getDataset();
const revision = currentRevision(base).id;
const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../fixtures/scanner/complete.json"), "utf8"),
) as Fixture;
const server = base.servers.find((s) => !s.withdrawn && s.transport !== "stdio-only");
if (!server) throw new Error("no server");

const only = (observations: Observation[]): Dataset => ({
  ...base,
  observations,
  locations: undefined,
});

/** The recorded server, with every host in `down` unreachable. */
const partly =
  (down: (url: string) => boolean): Fetcher =>
  async (url, mode) =>
    down(url)
      ? { url, kind: "error", status: null, error: "connection", detail: "ECONNRESET" }
      : recordingFetcher(fixture)(url, mode);
const report = (down: (url: string) => boolean = () => false, now = "2026-12-30T02:23:00Z") =>
  scan({ url: fixture.target, serverId: server.id }, base, { fetcher: partly(down), now });

const all = () => true;
const asOnly = (url: string) => /oauth-authorization-server|openid-configuration/.test(url);

describe("a server that cannot be reached (spec 027)", () => {
  it("never replaces what the scanner saw: the BigQuery nights of 2026-12-28 to 30", async () => {
    const seen = only((await report()).observations);
    for (const down of [asOnly, all, asOnly]) {
      const r = await report(down);
      expect(cutShort(r)).toBe(true);
      expect(toAppend(r, seen)).toEqual([]);
      expect(heldCells(r, seen)).toEqual([]);
    }
    expect(toAppend(await report(), seen)).toEqual([]);
  });

  it("marks only the cells that rest on the failed request", async () => {
    const r = await report(asOnly);
    const unreached = r.checks.filter((c) => c.unreached).map((c) => c.feature);
    expect(unreached.length).toBeGreaterThan(0);
    expect(unreached.every((f) => f.startsWith("mcp.as."))).toBe(true);
    for (const c of r.checks) if (c.unreached) expect(c.status).toBe("unknown");
  });

  it("does not reword an unknown because the authorization server is down", async () => {
    const silent = structuredClone(fixture);
    const doc = Object.entries(silent.responses);
    for (const [url, r] of doc) {
      const body = r.body as Record<string, unknown> | undefined;
      if (url.includes("oauth-protected-resource")) delete body?.scopes_supported;
      if (url.includes("oauth-authorization-server") && body)
        body.scopes_supported = ["offline_access"];
      if (r.headers?.["www-authenticate"]) r.headers["www-authenticate"] = "Bearer";
    }
    const look = (down: boolean) =>
      scan({ url: silent.target, serverId: server.id }, base, {
        fetcher: async (url, mode) =>
          down && asOnly(url)
            ? { url, kind: "error", status: null, error: "timeout", detail: "timed out" }
            : recordingFetcher(silent)(url, mode),
      });
    const seen = await look(false);
    const cell = seen.checks.find((c) => c.feature === "mcp.prm.no-offline-access");
    expect(cell?.evidence).toContain("the authorization server offers offline_access");
    expect(toAppend(await look(true), only(seen.observations))).toEqual([]);
  });

  it("still records unknown for a cell it never observed", async () => {
    const r = await report(all);
    const out = toAppend(r, only([]));
    expect(out).toHaveLength(r.checks.length);
    expect(out.every((o) => o.status === "unknown")).toBe(true);
  });

  it("still records a definite answer that takes a status away", async () => {
    const seen = only((await report()).observations);
    const gone = recordingFetcher({ target: fixture.target, responses: {} });
    const r = await scan({ url: fixture.target, serverId: server.id }, base, {
      fetcher: async (url, mode) => ({
        ...(await gone(url, mode)),
        kind: "absent",
        status: 404,
        error: undefined,
      }),
    });
    expect(cutShort(r)).toBe(false);
    expect(toAppend(r, seen).length).toBeGreaterThan(0);
  });

  it("names the host, the error and how many cells stay", async () => {
    const r = await report(asOnly);
    const hosts = unreachedHosts(r);
    for (const host of hosts) expect(host).toMatch(/ \(ECONNRESET\)$/);
    const n = r.checks.filter((c) => c.unreached).length;
    expect(unreachedNote(r, [])).toBe(
      `could not reach ${hosts.join(", ")}; ${n} cells left as last observed`,
    );
    expect(unreachedNote(await report(), [])).toBeUndefined();
    expect(r.revision.revision).toBe(revision);
  });
});

/** One JSON document at a URL; everything else answers 404, except `down`, which cannot be reached. */
const site =
  (docs: Record<string, Record<string, unknown>>, down: string[], challenge?: string): Fetcher =>
  async (url, mode) => {
    if (down.includes(url)) return { url, kind: "error", status: 503, error: "server-error" };
    if (docs[url]) return { url, kind: "found", status: 200, json: docs[url] };
    if (challenge && mode !== undefined && mode !== "json")
      return { url, kind: "found", status: 401, wwwAuthenticate: challenge };
    return { url, kind: "absent", status: 404 };
  };

describe("a failure that leads to another document (spec 027)", () => {
  const url = "https://mcp.example.com/mcp";
  const as = "https://as.example.com";
  const wellKnown = "https://mcp.example.com/.well-known/oauth-protected-resource";
  const first = `${as}/.well-known/oauth-authorization-server`;
  const second = `${as}/.well-known/openid-configuration`;
  const metadata = {
    issuer: as,
    authorization_endpoint: `${as}/authorize`,
    registration_endpoint: `${as}/register`,
    client_id_metadata_document_supported: true,
    code_challenge_methods_supported: ["S256"],
  };
  const look = (fetcher: Fetcher) =>
    scan({ url, serverId: server.id }, base, { fetcher, now: "2026-12-30T02:23:00Z" });

  it("keeps the metadata only the endpoint points at when the endpoint fails", async () => {
    // the root document names another resource, so only the challenge leads to a valid one
    const docs = {
      [wellKnown]: { resource: "https://other.example.com" },
      "https://mcp.example.com/prm": { resource: url, authorization_servers: [as] },
      [first]: metadata,
    };
    const challenge = 'Bearer resource_metadata="https://mcp.example.com/prm", scope="read"';
    const good = await look(site(docs, [], challenge));
    const status = (r: Report, f: string) => r.checks.find((c) => c.feature === f)?.status;
    expect(status(good, "mcp.prm")).toBe("supported");
    expect(status(good, "mcp.as.cimd")).toBe("supported");
    const bad = await look(site(docs, [url], challenge));
    expect(status(bad, "mcp.prm")).toBe("unknown");
    expect(cutShort(bad)).toBe(true);
    expect(toAppend(bad, only(good.observations))).toEqual([]);
  });

  it("does not judge a cell anew from a second-choice document", async () => {
    const docs = {
      [`${wellKnown}/mcp`]: { resource: url, authorization_servers: [as] },
      [first]: metadata,
      [second]: { issuer: as, authorization_endpoint: `${as}/authorize` },
    };
    const good = await look(site(docs, [], "Bearer"));
    const bad = await look(site(docs, [first], "Bearer"));
    expect(cutShort(bad)).toBe(true);
    expect(toAppend(bad, only(good.observations))).toEqual([]);
    // the second choice is all there ever was: a change in it is a finding
    const { [first]: _, ...later } = docs;
    const usual = await look(site({ ...later, [second]: metadata }, [first], "Bearer"));
    expect(toAppend(bad, only(usual.observations)).map((o) => o.feature)).toContain("mcp.as.cimd");
  });
});

describe("scanTargets: one second look", () => {
  it("asks a cut-short target once more after the pause, with a fresh issuer cache", async () => {
    const order: string[] = [];
    const caches = new Set<unknown>();
    const done: [string, boolean][] = [];
    await scanTargets(["steady", "flaky", "down", "refused"], {
      pauseMs: 60_000,
      sleep: async (ms) => {
        order.push(`sleep ${ms}`);
      },
      scan: async (target, cache) => {
        const second = order.includes("sleep 60000");
        order.push(target);
        caches.add(cache);
        if (target === "refused") throw new Error("refused: not public");
        return report(target === "down" || (target === "flaky" && !second) ? all : undefined);
      },
      done: (target, r) => done.push([target, r instanceof Error || cutShort(r as Report)]),
    });
    expect(order).toEqual(["steady", "flaky", "down", "refused", "sleep 60000", "flaky", "down"]);
    expect(done).toEqual([
      ["steady", false],
      ["refused", true],
      ["flaky", false],
      ["down", true],
    ]);
    expect(caches.size).toBe(2);
  });

  it("does not pause when every server answered", async () => {
    let paused = false;
    await scanTargets(["a"], {
      pauseMs: 1,
      sleep: async () => {
        paused = true;
      },
      scan: () => report(),
      done: () => {},
    });
    expect(paused).toBe(false);
  });
});
