import { describe, expect, it } from "vitest";
import {
  CI_WORKFLOW,
  closePull,
  type GitHub,
  mergeWhenReady,
  REVIEW_WORKFLOW,
  settle,
  verdict,
} from "@/scanner/merge";

const BOT = "letsauth-scanner[bot]";
const file = { filename: "data/observations/box.yaml", status: "modified", deletions: 0 };
const approval = {
  user: { login: "github-actions[bot]" },
  state: "APPROVED",
  commit_id: "abc",
  author_association: "CONTRIBUTOR",
};
const run = (path: string, conclusion: string | null = "success", id = 1) => ({
  id,
  path,
  event: "pull_request",
  head_branch: "scanner/1",
  head_repository: { full_name: "o/r" },
  status: conclusion ? "completed" : "in_progress",
  conclusion,
});

interface Fake {
  pull?: Record<string, unknown>;
  files?: unknown[];
  reviews?: unknown[];
  runs?: unknown[];
  /** What GitHub answers for `mergeable`, one per request. */
  computed?: (boolean | null)[];
  /** GitHub's answer to the merge. */
  refuse?: { status: number; message: string };
}

/** A pull request that is ready, except for what `fake` says. */
function github(fakes: Record<number, Fake>) {
  const calls: string[] = [];
  const bodies: unknown[] = [];
  const gh: GitHub = {
    repo: "o/r",
    token: "t",
    sleep: async () => {},
    fetch: async (url, init) => {
      const path = url.replace("https://api.github.com/repos/o/r", "");
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        calls.push(`${method} ${path}`);
        bodies.push(JSON.parse(String(init?.body)));
      }
      const number = Number(
        path.match(/^\/pulls\/(\d+)/)?.[1] ?? path.match(/head_sha=\D*(\d+)/)?.[1],
      );
      const f = fakes[number] ?? {};
      if (path.endsWith("/merge")) {
        return f.refuse
          ? Response.json({ message: f.refuse.message }, { status: f.refuse.status })
          : Response.json({ merged: true, message: "Pull Request successfully merged" });
      }
      if (path.includes("/files")) {
        const page = Number(new URL(url).searchParams.get("page") ?? 1);
        return Response.json((f.files ?? [file]).slice((page - 1) * 100, page * 100));
      }
      if (path.includes("/reviews"))
        return Response.json(f.reviews ?? [{ ...approval, commit_id: `sha${number}` }]);
      if (path.startsWith("/actions/runs"))
        return Response.json({ workflow_runs: f.runs ?? [run(CI_WORKFLOW), run(REVIEW_WORKFLOW)] });
      const mergeable = f.computed ? (f.computed.shift() ?? null) : true;
      return Response.json({
        state: "open",
        draft: false,
        mergeable,
        changed_files: (f.files ?? [file]).length,
        user: { login: BOT },
        head: { sha: `sha${number}`, ref: "scanner/1" },
        ...f.pull,
      });
    },
  };
  return { gh, calls, bodies };
}
const judge = (fake: Fake) => verdict(github({ 1: fake }).gh, 1, BOT);
const pull = (number: number) => ({ number, head: `scanner/${number}`, url: "" });
const quiet = () => {};

describe("when a scanner pull request merges (spec 027)", () => {
  it("merges with green CI and an approval of the head commit", async () => {
    expect(await judge({})).toMatchObject({ state: "merge", sha: "sha1" });
  });

  it("reads every page of a pull request with more than 100 files (022)", async () => {
    const records = Array.from({ length: 172 }, (_, i) => ({
      ...file,
      filename: i < 72 ? `data/surfaces/s-${i}.yaml` : `data/observations/s-${i}.yaml`,
    }));
    expect(await judge({ files: records })).toMatchObject({ state: "merge" });
    const late = [...records.slice(0, 171), { ...file, filename: ".github/workflows/ci.yml" }];
    expect(await judge({ files: late })).toMatchObject({ state: "held" });
  });

  it.each<[string, Fake, string]>([
    ["a draft", { pull: { draft: true } }, "draft"],
    ["someone else's", { pull: { user: { login: "mallory" } } }, "mallory"],
    ["closed", { pull: { state: "closed" } }, "no longer open"],
    ["code", { files: [file, { ...file, filename: "src/scanner/fetch.ts" }] }, "fetch.ts"],
    ["a removed line", { files: [{ ...file, deletions: 1 }] }, "more than append"],
    ["a renamed file", { files: [{ ...file, status: "renamed" }] }, "more than append"],
    ["files GitHub does not list", { pull: { changed_files: 2 } }, "could not all be checked"],
    ["no file at all", { files: [] }, "changes nothing"],
    ["more reviews than one page", { reviews: Array(100).fill(approval) }, "too many reviews"],
    ["a comment review", { reviews: [{ ...approval, state: "COMMENTED" }] }, "without approving"],
    [
      "a person's request beside the approval",
      { reviews: [approval, { user: { login: "p" }, state: "CHANGES_REQUESTED", commit_id: "x" }] },
      "p reviewed",
    ],
  ])("holds %s for a person", async (_, fake, reason) => {
    const v = await judge(fake);
    expect(v.state).toBe("held");
    expect(v.reason).toContain(reason);
  });

  it.each<[string, Fake, string]>([
    [
      "red CI",
      { runs: [run(CI_WORKFLOW, "failure"), run(REVIEW_WORKFLOW)] },
      "CI ended with failure",
    ],
    ["a conflict", { pull: { mergeable: false } }, "conflicts"],
    [
      "a review that could not run",
      { reviews: [], runs: [run(CI_WORKFLOW), run(REVIEW_WORKFLOW, "failure")] },
      "no review approved it (the agentic review: failure)",
    ],
    [
      "an approval of an older commit",
      { reviews: [{ ...approval, commit_id: "old" }] },
      "no review",
    ],
    [
      "a stranger's approval, which anyone can give on a public repository",
      {
        reviews: [
          { ...approval, user: { login: "s" }, commit_id: "sha1", author_association: "NONE" },
        ],
      },
      "no review",
    ],
  ])("is stuck on %s", async (_, fake, reason) => {
    const v = await judge(fake);
    expect(v.state).toBe("stuck");
    expect(v.reason).toContain(reason);
  });

  it("takes a maintainer's approval in place of the agentic review", async () => {
    const mine = { ...approval, user: { login: "m" }, author_association: "MEMBER" };
    const v = await judge({
      reviews: [{ ...mine, commit_id: "sha1" }],
      runs: [run(CI_WORKFLOW), run(REVIEW_WORKFLOW, "failure")],
    });
    expect(v.state).toBe("merge");
  });

  it("waits for CI and for the review, and reads the newest run of each", async () => {
    expect((await judge({ runs: [] })).state).toBe("wait");
    expect((await judge({ runs: [run(CI_WORKFLOW, null)] })).state).toBe("wait");
    expect(
      (await judge({ reviews: [], runs: [run(CI_WORKFLOW), run(REVIEW_WORKFLOW, null)] })).state,
    ).toBe("wait");
    const rerun = [run(CI_WORKFLOW, "failure", 1), run(CI_WORKFLOW, "success", 2)];
    expect((await judge({ runs: rerun })).state).toBe("merge");
  });

  it("ignores the runs of a fork or another branch at the same commit", async () => {
    const red = [run(CI_WORKFLOW, "failure"), run(REVIEW_WORKFLOW)];
    const fork = { ...run(CI_WORKFLOW, "success", 9), head_repository: { full_name: "m/r" } };
    const other = { ...run(CI_WORKFLOW, "success", 9), head_branch: "x" };
    expect((await judge({ runs: [...red, fork] })).state).toBe("stuck");
    expect((await judge({ runs: [...red, other] })).state).toBe("stuck");
  });

  it("asks again while GitHub still computes whether the branch conflicts", async () => {
    expect((await judge({ computed: [null, null, false] })).conflict).toBe(true);
    expect((await judge({ computed: [null, true] })).state).toBe("merge");
    // no answer in time: the merge itself is refused if there is a conflict
    expect((await judge({ computed: [] })).state).toBe("merge");
  });

  it("counts the latest review of a reviewer and ignores a dismissed one", async () => {
    const mine = { ...approval, commit_id: "sha1" };
    expect((await judge({ reviews: [{ ...mine, state: "COMMENTED" }, mine] })).state).toBe("merge");
    const dismissed = { user: { login: "p" }, state: "DISMISSED", commit_id: "sha1" };
    expect((await judge({ reviews: [dismissed, mine] })).state).toBe("merge");
  });
});

describe("settle: before a scan", () => {
  it("merges the ready ones, oldest first, at the commit it judged, and sorts the rest", async () => {
    const { gh, calls, bodies } = github({
      2: { pull: { mergeable: false } },
      3: { reviews: [{ ...approval, state: "COMMENTED" }] },
    });
    const out = await settle(gh, [pull(1), pull(2), pull(3), pull(4)], BOT, quiet);
    expect(calls).toEqual(["PUT /pulls/1/merge", "PUT /pulls/4/merge"]);
    expect(bodies[0]).toEqual({ sha: "sha1", merge_method: "squash" });
    expect(out.merged.map((p) => p.number)).toEqual([1, 4]);
    expect(out.stuck.map((p) => p.number)).toEqual([2]);
    expect(out.held.map((p) => p.number)).toEqual([3]);
    expect(out.conflict).toBe(true);
  });

  it("carries one on which CI never started, and leaves one on which it still runs", async () => {
    const { gh } = github({ 1: { runs: [] }, 2: { runs: [run(CI_WORKFLOW, null)] } });
    const out = await settle(gh, [pull(1), pull(2)], BOT, quiet);
    expect(out.stuck.map((p) => p.number)).toEqual([1]);
    expect(out.held.map((p) => p.number)).toEqual([2]);
  });

  it("leaves one GitHub refuses to merge, or gives no answer for, to a person", async () => {
    const { gh } = github({ 1: { refuse: { status: 405, message: "rule violation" } } });
    const lines: string[] = [];
    const out = await settle(gh, [pull(1)], BOT, (l) => lines.push(l));
    expect(out).toMatchObject({ merged: [], stuck: [], conflict: false });
    expect(out.held).toHaveLength(1);
    expect(lines).toEqual(["#1: not merged: rule violation"]);

    const down: GitHub = { ...gh, fetch: async () => new Response("oops", { status: 502 }) };
    expect((await settle(down, [pull(1)], BOT, quiet)).held).toHaveLength(1);
  });
});

describe("mergeWhenReady: after a run opened its pull request", () => {
  it("asks until the checks are done, then merges", async () => {
    const fake: Fake = { runs: [run(CI_WORKFLOW, null)] };
    const { gh, calls } = github({ 1: fake });
    let slept = 0;
    const sleep = async () => {
      slept += 1;
      if (slept === 2) fake.runs = [run(CI_WORKFLOW), run(REVIEW_WORKFLOW)];
    };
    const options = { deadline: 1e6, now: () => slept * 30_000, sleep, log: quiet };
    expect(await mergeWhenReady(gh, 1, BOT, options)).toBe(true);
    expect(slept).toBe(2);
    expect(calls).toEqual(["PUT /pulls/1/merge"]);
  });

  it("stops at the deadline, and at once when a person has to look", async () => {
    let slept = 0;
    const options = {
      deadline: 100_000,
      now: () => slept * 30_000,
      sleep: async () => {
        slept += 1;
      },
      log: quiet,
    };
    const waiting = github({ 1: { runs: [run(CI_WORKFLOW, null)] } });
    expect(await mergeWhenReady(waiting.gh, 1, BOT, options)).toBe(false);
    expect(slept).toBe(3);
    slept = 0;
    const objected = github({ 1: { reviews: [{ ...approval, state: "COMMENTED" }] } });
    expect(await mergeWhenReady(objected.gh, 1, BOT, options)).toBe(false);
    expect(slept).toBe(0);
    expect([...waiting.calls, ...objected.calls]).toEqual([]);
  });
});

it("closes a pull request another one carries", async () => {
  const { gh, calls, bodies } = github({});
  await closePull(gh, 7);
  expect(calls).toEqual(["PATCH /pulls/7"]);
  expect(bodies).toEqual([{ state: "closed" }]);
});
