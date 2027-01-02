/**
 * The scanner's one command (spec FR-012).
 *
 *   pnpm scan <url>                       report for any MCP server URL, nothing written
 *   pnpm scan <server-id>                 report for a listed server
 *   pnpm scan --all                       every listed server with an HTTP transport
 *   --level anonymous                     then also ask the server over MCP, as a client without an
 *                                         account does, up to where a sign-in begins (024); not yet
 *                                         with --all
 *   --write                               append what the scheduled run would: observations, and a
 *                                         surface record (022) when something in it is new
 *   --summary <file>                      write the run summary (Markdown) to a file
 *   --json                                print the report(s) as JSON instead of text
 *   --timeout <ms>                        per-request timeout (default 10000)
 *   --second-look <ms>                    pause before a server that could not be reached is
 *                                         tried once more (default 60000 with --all, else 5000)
 *
 * Exit 0 on success, 1 when a URL is refused or a scan throws.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { currentRevision } from "../src/lib/atlas";
import { DATA_ROOT, type Dataset, getDataset } from "../src/lib/data";
import { newestProtocolSurface, newestSurface } from "../src/lib/surfaces";
import { inWords, scanAnonymously } from "../src/scanner/anonymous";
import { nodeFetcher } from "../src/scanner/fetch";
import { guardUrl } from "../src/scanner/guard";
import { decideProtocol, protocolChanges } from "../src/scanner/mcp-record";
import {
  appendEntries,
  authNote,
  heldCells,
  type RunResult,
  summarise,
  toAppend,
  unreachedNote,
} from "../src/scanner/observations";
import { type Report, scan, stamp } from "../src/scanner/report";
import { scanTargets } from "../src/scanner/run";
import { decideSurface, documentKey, surfaceChanges } from "../src/scanner/surface";
import { SCANNER_ID } from "../src/scanner/version";
import type { Server } from "../src/schema";

interface Args {
  targets: string[];
  all: boolean;
  anonymous: boolean;
  write: boolean;
  json: boolean;
  summary?: string;
  timeoutMs: number;
  secondLookMs?: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    targets: [],
    all: false,
    anonymous: false,
    write: false,
    json: false,
    timeoutMs: 10_000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i] as string;
    if (a === "--all") args.all = true;
    else if (a === "--level") {
      const level = argv[++i];
      if (level !== "passive" && level !== "anonymous")
        throw new Error("--level is passive (the default) or anonymous");
      args.anonymous = level === "anonymous";
    } else if (a === "--write") args.write = true;
    else if (a === "--json") args.json = true;
    else if (a === "--summary") args.summary = argv[++i];
    else if (a === "--timeout") args.timeoutMs = Number(argv[++i]);
    else if (a === "--second-look") args.secondLookMs = Number(argv[++i]);
    else if (a.startsWith("--")) throw new Error(`unknown flag ${a}`);
    else args.targets.push(a);
  }
  if (!args.all && args.targets.length === 0) {
    throw new Error(
      "usage: pnpm scan <url> | <server-id> | --all [--level anonymous] [--write] [--summary <file>] [--json]",
    );
  }
  if (args.all && args.anonymous)
    throw new Error(
      "--level anonymous needs the servers by name until the weekly job runs it (024)",
    );
  return args;
}

const STATUS_WORD: Record<string, string> = {
  supported: "supported  ",
  partial: "partial    ",
  unsupported: "unsupported",
  unknown: "unknown    ",
  "not-applicable": "n/a        ",
};

function printReport(report: Report): void {
  const out: string[] = [];
  out.push(
    `${report.scanner} · ${report.target.url}${report.target.server ? ` (${report.target.server})` : ""}`,
  );
  out.push(`against ${report.revision.spec} ${report.revision.revision} · ${report.generatedAt}`);
  out.push(`summary: ${report.summary.label}`);
  for (const c of report.summary.open) out.push(`  ${c.level} ${c.status}: ${c.name}`);
  for (const n of report.summary.notes) out.push(`  ${n}`);
  out.push("");
  for (const c of report.checks) {
    out.push(`${STATUS_WORD[c.status] ?? c.status}  ${c.level.padEnd(6)} ${c.feature}`);
    out.push(`             ${c.evidence}`);
  }
  if (report.surface) {
    const { auth, documents } = report.surface.record;
    if (report.checks.length > 0) out.push("");
    out.push(`declares:    sign-in ${auth.class} (${auth.evidence})`);
    for (const d of documents) {
      out.push(`  ${documentKey(d as Parameters<typeof documentKey>[0])}: ${d.answer} at ${d.url}`);
      for (const [field, value] of Object.entries(d.declares ?? {}))
        out.push(`    ${field}: ${Array.isArray(value) ? value.join(", ") : value}`);
      if (d.malformed) out.push(`    not in the standard's form: ${d.malformed.join(", ")}`);
    }
  }
  out.push("");
  out.push("requests:");
  for (const r of report.requests) {
    out.push(
      `  ${r.status ?? "–"} ${r.url}${r.error ? ` (${r.error}${r.detail ? `: ${r.detail}` : ""})` : ""}`,
    );
  }
  if (report.anonymous) out.push("", ...inWords(report.anonymous));
  else if (report.anonymous === null)
    out.push("", "not asked over MCP: the endpoint could not be reached");
  console.log(out.join("\n"));
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const data: Dataset = getDataset();
  const revision = currentRevision(data);
  const now = stamp();
  const fetcher = nodeFetcher({ timeoutMs: args.timeoutMs, guard: guardUrl });

  const targets: { id?: string; name: string; url: string; server?: Server }[] = [];
  if (args.all) {
    for (const s of data.servers) {
      if (s.withdrawn || s.transport === "stdio-only") continue;
      targets.push({ id: s.id, name: s.name, url: s.url, server: s });
    }
  }
  for (const t of args.targets) {
    const server = data.servers.find((s) => s.id === t);
    if (server) targets.push({ id: server.id, name: server.name, url: server.url, server });
    else targets.push({ name: t, url: t });
  }

  const results: RunResult[] = [];
  const reports: Report[] = [];
  let failed = false;
  const finish = (target: (typeof targets)[number], report: Report | Error): void => {
    const result: RunResult = {
      server: { id: target.id ?? "", name: target.name, url: target.url },
      appended: [],
    };
    results.push(result);
    if (report instanceof Error) {
      result.error = report.message;
      failed = true;
      if (!args.json) console.error(`${target.url}: ${result.error}`);
      return;
    }
    result.report = report;
    reports.push(report);
    if (target.server) result.authNote = authNote(report, target.server);
    if (target.id) {
      result.appended = toAppend(report, data);
      result.held = heldCells(report, data);
      if (report.surface) {
        const { append, held } = decideSurface(report.surface, data);
        if (append) result.surface = { now: append, last: newestSurface(data, target.id) };
        if (held) result.surfaceHeld = held;
      }
      if (report.anonymous) {
        const { append, held } = decideProtocol(report.anonymous.surface, data);
        if (append) result.protocol = { now: append, last: newestProtocolSurface(data, target.id) };
        if (held) result.protocolHeld = held;
      }
      if (args.write) {
        appendEntries(join(DATA_ROOT, "observations", `${target.id}.yaml`), result.appended);
        appendEntries(
          join(DATA_ROOT, "surfaces", `${target.id}.yaml`),
          [result.surface?.now, result.protocol?.now].filter((r) => r !== undefined),
        );
      }
    }
    if (args.json) return;
    printReport(report);
    if (target.id) {
      console.log(
        `${args.write ? "appended" : "would append"} ${result.appended.length} observation(s) to data/observations/${target.id}.yaml`,
      );
      if (result.surface)
        console.log(
          `${args.write ? "appended" : "would append"} a surface record to data/surfaces/${target.id}.yaml: ${surfaceChanges(result.surface.last, result.surface.now)}`,
        );
      if (result.surfaceHeld) console.log(`surface record not renewed: ${result.surfaceHeld}`);
      if (result.protocol)
        console.log(
          `${args.write ? "appended" : "would append"} a record of its answers to data/surfaces/${target.id}.yaml: ${protocolChanges(result.protocol.last, result.protocol.now)}`,
        );
      if (result.protocolHeld)
        console.log(`record of its answers not renewed: ${result.protocolHeld}`);
      const unreached = unreachedNote(report, result.appended);
      if (unreached) console.log(unreached);
      if (result.authNote) console.log(result.authNote);
      for (const h of result.held ?? []) {
        console.log(
          `held by hand: ${h.feature} stays ${h.status} (${h.method}, ${h.observedBy}); the scan saw ${h.scanStatus}`,
        );
      }
    }
    console.log("");
  };

  await scanTargets(targets, {
    scan: async (target, caches) => {
      const guarded = await guardUrl(target.url);
      if (!guarded.ok) throw new Error(`refused: ${guarded.reason}`);
      const auth = target.server?.auth?.class;
      const run = args.anonymous ? scanAnonymously : scan;
      return run({ url: guarded.url, serverId: target.id, auth }, data, {
        timeoutMs: args.timeoutMs,
        fetcher,
        guard: guardUrl,
        now,
        // the address is defined for streamable HTTP; an address given by hand is taken for that
        serverCard: target.server?.transport !== "sse",
        ...caches,
      });
    },
    done: finish,
    pauseMs: args.secondLookMs ?? (args.all ? 60_000 : 5_000),
  });

  // the second looks finish last; the summary lists the servers in the atlas's order
  const order = new Map(targets.map((t, i) => [t.url, i]));
  results.sort((a, b) => (order.get(a.server.url) ?? 0) - (order.get(b.server.url) ?? 0));

  if (args.json) console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
  const summary = summarise(
    results.filter((r) => r.server.id),
    now,
    revision.id,
  );
  if (args.summary) {
    writeFileSync(args.summary, summary);
    if (!args.json) console.log(`summary written to ${args.summary}`);
  }
  const appended = results.reduce((n, r) => n + r.appended.length, 0);
  const records = results.reduce((n, r) => n + Number(!!r.surface) + Number(!!r.protocol), 0);
  if (!args.json)
    console.log(
      `${SCANNER_ID}: ${results.length} target(s), ${appended} observation(s) and ${records} surface record(s) ${args.write ? "appended" : "to append"}`,
    );
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error((err as Error).message);
    process.exit(1);
  },
);
