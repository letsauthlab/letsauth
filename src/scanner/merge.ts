/**
 * Merging the scanner's own pull requests (spec 027). A pull request merges when it is what the
 * scanner opened (its own author, only additions to the files a scan writes), CI passed and a review
 * approved exactly the commit that is merged: constitution IV, "reviewed pull requests with
 * passing CI". On a public repository anyone can submit an approving review, so only the review
 * workflow's and a maintainer's approval count. Any other answer leaves it open with a reason:
 *
 *   wait   CI or the agentic review still runs; ask again
 *   held   someone or the review objected, or it is not only the scanner's work: never merged and
 *          never carried into another pull request; a person decides
 *   stuck  nothing speaks against the observations, but it cannot merge (a conflict, red CI, no
 *          approval because the review did not run); the next run carries them on
 *
 * Reading workflow runs needs no permission on a public repository; merging needs the App's
 * existing *Contents: write*.
 */

import { describeError, expectOk, type FetchLike, headers, type PendingPull } from "./nightly";
import { SCAN_FOLDERS } from "./pending";

export const CI_WORKFLOW = ".github/workflows/ci.yml";
export const REVIEW_WORKFLOW = ".github/workflows/scanner-review.lock.yml";
/** Who the agentic review submits as: the `GITHUB_TOKEN` of a workflow in this repository. */
const REVIEWER = "github-actions[bot]";
const MAINTAINERS = ["OWNER", "MEMBER", "COLLABORATOR"];
const SCAN_FILE = new RegExp(`^(${SCAN_FOLDERS.join("|")})/[a-z0-9-]+\\.yaml$`);
/** GitHub lists at most 3000 files of a pull request, 100 to a page. */
const MAX_FILE_PAGES = 30;

export interface GitHub {
  /** `owner/name` */
  repo: string;
  token: string;
  fetch?: FetchLike;
  apiBase?: string;
  /** Injected in tests; the pause before asking GitHub again. */
  sleep?: (ms: number) => Promise<void>;
}

export interface Verdict {
  state: "merge" | "wait" | "held" | "stuck";
  reason: string;
  /** The head commit the verdict is about; the merge names it, so a later push is not merged. */
  sha: string;
  /** GitHub says the branch conflicts with the base. */
  conflict: boolean;
  /** No CI run exists for the head commit. */
  noCi?: true;
}

interface PullJson {
  state: string;
  draft: boolean;
  mergeable: boolean | null;
  changed_files: number;
  user: { login: string } | null;
  head: { sha: string; ref: string };
}
interface FileJson {
  filename: string;
  status: string;
  deletions: number;
}
interface ReviewJson {
  user: { login: string } | null;
  state: string;
  commit_id: string | null;
  author_association: string;
}
interface RunJson {
  id: number;
  path: string;
  event: string;
  head_branch: string | null;
  head_repository: { full_name: string } | null;
  status: string;
  conclusion: string | null;
}

const api = (gh: GitHub) =>
  `${(gh.apiBase ?? "https://api.github.com").replace(/\/+$/, "")}/repos/${gh.repo}`;

async function get<T>(gh: GitHub, path: string, what: string): Promise<T> {
  const response = await (gh.fetch ?? fetch)(`${api(gh)}${path}`, { headers: headers(gh.token) });
  return (await expectOk(response, what)) as T;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The pull request, once GitHub has worked out whether it conflicts (`mergeable` is null until). */
async function readPull(gh: GitHub, number: number): Promise<PullJson> {
  const read = () => get<PullJson>(gh, `/pulls/${number}`, "reading the pull request");
  let pull = await read();
  for (let again = 0; again < 4 && pull.state === "open" && pull.mergeable === null; again++) {
    await (gh.sleep ?? pause)(3_000);
    pull = await read();
  }
  return pull;
}

/** Whether the pull request can merge now, and why not. `author` is the scanner's own login. */
export async function verdict(gh: GitHub, number: number, author: string): Promise<Verdict> {
  const pull = await readPull(gh, number);
  const sha = pull.head.sha;
  const conflict = pull.mergeable === false;
  const say = (state: Verdict["state"], reason: string): Verdict => ({
    state,
    reason,
    sha,
    conflict,
  });

  if (pull.state !== "open") return say("held", "it is no longer open");
  if (pull.draft) return say("held", "it is a draft");
  if (pull.user?.login !== author)
    return say("held", `it was opened by ${pull.user?.login ?? "nobody"}, not by ${author}`);

  // one page is not enough: a run can add a file for each server in two folders
  const files: FileJson[] = [];
  const pages = Math.min(Math.ceil(pull.changed_files / 100), MAX_FILE_PAGES);
  for (let page = 1; page <= pages; page++)
    files.push(
      ...(await get<FileJson[]>(
        gh,
        `/pulls/${number}/files?per_page=100&page=${page}`,
        "listing files",
      )),
    );
  const foreign = files.find(
    (f) =>
      !SCAN_FILE.test(f.filename) || f.deletions > 0 || !["added", "modified"].includes(f.status),
  );
  if (foreign) return say("held", `it does more than append scan results (${foreign.filename})`);
  if (files.length !== pull.changed_files) return say("held", "its files could not all be checked");
  if (files.length === 0) return say("held", "it changes nothing");

  // the latest review of each reviewer counts; a dismissed one no longer does. Anyone's objection
  // stops the merge, but only a trusted approval allows it
  const reviews = await get<ReviewJson[]>(
    gh,
    `/pulls/${number}/reviews?per_page=100`,
    "listing reviews",
  );
  if (reviews.length === 100) return say("held", "it has too many reviews to check");
  const latest = new Map(reviews.map((r) => [r.user?.login ?? "", r]));
  const standing = [...latest].filter(([, r]) => r.state !== "DISMISSED");
  const objection = standing.find(([, r]) => r.state !== "APPROVED");
  if (objection) return say("held", `${objection[0]} reviewed it without approving`);

  const { workflow_runs: runs } = await get<{ workflow_runs: RunJson[] }>(
    gh,
    `/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`,
    "listing workflow runs",
  );
  // a pull request from a fork can have the same head commit; its runs say nothing about this one
  const own = runs.filter(
    (r) => r.head_repository?.full_name === gh.repo && r.head_branch === pull.head.ref,
  );
  const newest = (path: string) =>
    own.filter((r) => r.path === path).sort((a, b) => b.id - a.id)[0];
  const ci = newest(CI_WORKFLOW);
  const review = newest(REVIEW_WORKFLOW);
  if (conflict) return say("stuck", "it conflicts with the base branch");
  if (!ci) return { ...say("wait", "CI has not started"), noCi: true };
  if (ci.status !== "completed") return say("wait", "CI has not finished");
  if (ci.conclusion !== "success") return say("stuck", `CI ended with ${ci.conclusion}`);
  const trusted = ([login, r]: [string, ReviewJson]) =>
    login === REVIEWER || MAINTAINERS.includes(r.author_association);
  if (!standing.some((s) => trusted(s) && s[1].commit_id === sha)) {
    return review && review.status !== "completed"
      ? say("wait", "the review has not finished")
      : say(
          "stuck",
          `no review approved it (the agentic review: ${review?.conclusion ?? "no run"})`,
        );
  }
  return say("merge", "CI passed and the review approved it");
}

/** Squash-merges exactly `sha`. False, with GitHub's words, when it refuses. */
export async function merge(
  gh: GitHub,
  number: number,
  sha: string,
): Promise<{ merged: boolean; message: string }> {
  const response = await (gh.fetch ?? fetch)(`${api(gh)}/pulls/${number}/merge`, {
    method: "PUT",
    headers: headers(gh.token),
    body: JSON.stringify({ sha, merge_method: "squash" }),
  });
  const body = (await response.json().catch(() => ({}))) as { message?: string };
  return { merged: response.ok, message: body.message ?? `HTTP ${response.status}` };
}

/** Closes a pull request whose observations another one carries. */
export async function closePull(gh: GitHub, number: number): Promise<void> {
  const response = await (gh.fetch ?? fetch)(`${api(gh)}/pulls/${number}`, {
    method: "PATCH",
    headers: headers(gh.token),
    body: JSON.stringify({ state: "closed" }),
  });
  await expectOk(response, `closing #${number}`);
}

export interface Settled {
  merged: PendingPull[];
  /** Left for a person: compared with, never carried. */
  held: PendingPull[];
  /** Their observations go into the next pull request. */
  stuck: PendingPull[];
  /** At least one of the stuck ones conflicts with the base, so it cannot merge as it is. */
  conflict: boolean;
}

/**
 * Before a scan: merges every pending pull request that is ready, oldest first, and sorts the
 * rest. One whose checks still run, or that GitHub gives no answer for, counts as held: the next
 * run asks again.
 */
export async function settle(
  gh: GitHub,
  pending: readonly PendingPull[],
  author: string,
  log: (line: string) => void = console.log,
): Promise<Settled> {
  const out: Settled = { merged: [], held: [], stuck: [], conflict: false };
  const one = async (pull: PendingPull): Promise<void> => {
    const v = await verdict(gh, pull.number, author);
    if (v.state === "merge") {
      const result = await merge(gh, pull.number, v.sha);
      log(`#${pull.number}: ${result.merged ? "merged" : `not merged: ${result.message}`}`);
      if (result.merged) out.merged.push(pull);
      else {
        // ready but refused: after another merge a moment ago it may conflict; ask GitHub again
        const conflict = (await verdict(gh, pull.number, author)).conflict;
        out.conflict ||= conflict;
        (conflict ? out.stuck : out.held).push(pull);
      }
      return;
    }
    log(`#${pull.number}: left open: ${v.reason}`);
    // a pull request from an earlier run whose CI never started will not start on its own
    if (v.state === "stuck" || v.noCi) {
      out.stuck.push(pull);
      out.conflict ||= v.conflict;
    } else out.held.push(pull);
  };
  for (const pull of pending) {
    await one(pull).catch((error) => {
      log(`#${pull.number}: left open: ${describeError(error)}`);
      out.held.push(pull);
    });
  }
  return out;
}

/**
 * After a run opened its pull request: asks until CI and the review are done, then merges.
 * Returns whether it merged. Whatever is not ready by the deadline waits for the next run.
 */
export async function mergeWhenReady(
  gh: GitHub,
  number: number,
  author: string,
  options: {
    deadline: number;
    pollMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    log?: (line: string) => void;
  },
): Promise<boolean> {
  const now = options.now ?? Date.now;
  const log = options.log ?? console.log;
  const pollMs = options.pollMs ?? 30_000;
  const sleep = options.sleep ?? pause;
  for (;;) {
    const v = await verdict(gh, number, author);
    if (v.state === "merge") {
      const result = await merge(gh, number, v.sha);
      log(`#${number}: ${result.merged ? "merged" : `not merged: ${result.message}`}`);
      return result.merged;
    }
    // GitHub needs a moment to list a new pull request's runs, and `wait` covers that too
    if (v.state !== "wait" || now() + pollMs > options.deadline) {
      log(`#${number}: left open: ${v.reason}`);
      return false;
    }
    await sleep(pollMs);
  }
}
