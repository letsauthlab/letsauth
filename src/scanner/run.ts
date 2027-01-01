import { isTransient } from "./fetch";
import type { ProbeOptions } from "./probe";
import type { Report } from "./report";

/**
 * The order of a run (spec 027): every target once, then one second look, after a pause, at the
 * targets where a request failed on the way (no connection, a timeout, 429 or 5xx) and left a
 * cell undecided. One more look is the whole retry: a server is asked at most twice a run.
 */

/** The documents a server may do without: a failure there is not worth a second look (022). */
const OPTIONAL = ["server-card", "ai-catalog"];

/**
 * A scan that could not judge a cell, read a metadata document or, in the anonymous probe (024), learn
 * who may read the tools, because a request failed on the way.
 */
export const cutShort = (report: Report): boolean =>
  report.checks.some((c) => c.unreached) ||
  Boolean(report.anonymous?.cutShort) ||
  Boolean(report.surface?.unreached.some((part) => !OPTIONAL.includes(part)));

/** The hosts that could not be reached, with the reason: `accounts.example.com (ECONNRESET)`. */
export function unreachedHosts(report: Report): string[] {
  const out = new Map<string, string>();
  for (const r of report.requests) {
    if (isTransient(r)) out.set(new URL(r.url).host, r.detail ?? r.error ?? "failed");
  }
  return [...out].map(([host, why]) => `${host} (${why})`);
}

/** What the servers of one round share. A new round starts empty, so a failure is not reused. */
export type RoundCaches = Required<Pick<ProbeOptions, "asCache" | "robotsCache">>;

export interface RunOptions<T> {
  /** One scan; throws when the target is refused. */
  scan: (target: T, caches: RoundCaches) => Promise<Report>;
  /** Called once per target with its final report, or with the error that ended it. */
  done: (target: T, result: Report | Error) => void;
  /** The pause before the second look. */
  pauseMs: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function scanTargets<T>(targets: readonly T[], options: RunOptions<T>): Promise<void> {
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const round = async (list: readonly T[], last: boolean): Promise<T[]> => {
    const caches: RoundCaches = { asCache: new Map(), robotsCache: new Map() };
    const again: T[] = [];
    for (const target of list) {
      let result: Report | Error;
      try {
        result = await options.scan(target, caches);
      } catch (error) {
        result = error instanceof Error ? error : new Error(String(error));
      }
      if (!last && !(result instanceof Error) && cutShort(result)) again.push(target);
      else options.done(target, result);
    }
    return again;
  };
  const again = await round(targets, false);
  if (again.length === 0) return;
  await sleep(options.pauseMs);
  await round(again, true);
}
