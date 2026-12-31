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
    const [host] = unreachedHosts(r);
    expect(host).toMatch(/ \(ECONNRESET\)$/);
    const n = r.checks.filter((c) => c.unreached).length;
    expect(unreachedNote(r, [])).toBe(`could not reach ${host}; ${n} cells left as last observed`);
    expect(unreachedNote(await report(), [])).toBeUndefined();
    expect(r.revision.revision).toBe(revision);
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
