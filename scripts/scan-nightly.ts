/**
 * The scheduled run (specs/004-scanner, research R8): the command a Scaleway Serverless Job
 * executes on its cron schedule, once a week, from the scanner image. The file, the command and
 * the module keep the name from when it ran every night, because the job definition calls it.
 *
 *   SCANNER_APP_ID, SCANNER_APP_PRIVATE_KEY
 *                     preferred: the scanner's GitHub App. Each run mints an installation token
 *                     valid for one hour, limited to the repository; commits and pull requests
 *                     show up as <app-slug>[bot]
 *   SCANNER_TOKEN     fallback when no App is configured: a fine-grained personal token with
 *                     contents and pull requests write on the repository
 *   SCANNER_REPO      owner/name (default letsauthlab/letsauth)
 *   SCANNER_BASE      base branch (default main)
 *   SCANNER_WORKDIR   where to clone (default a fresh directory under the system temp dir)
 *
 * Steps (spec 027): merge the open scanner pull requests that are ready, shallow-clone the base
 * branch, install, lay the observations of the ones still open over the clone,
 * `pnpm scan --all --write --summary`, validate the data and the append-only rule, and when the
 * scan appended anything new, commit it to a new branch scanner/<date>-<hhmm>, push it and open
 * one pull request whose description is the run summary. It also carries the observations of
 * earlier pull requests that could not merge, which are then closed; one that waits for a person
 * is left alone. Last, the run waits for CI and the review and merges what they passed. Nothing
 * is merged without an approving review and green CI. Exit 0 when nothing changed or the pull
 * request is up, merged or not; exit 1 when a step fails.
 *
 * The token never appears in a command line, a remote URL, the clone's config or a log line:
 * git reads the auth header from GIT_CONFIG_* environment variables, child processes never write
 * to the job's output directly (their output is captured and redacted first), and everything
 * this process writes to stdout and stderr passes through `redact`.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { installationToken } from "../src/scanner/github-app";
import { closePull, type GitHub, mergeWhenReady, settle } from "../src/scanner/merge";
import {
  branchFor,
  commitMessage,
  describeError,
  listPendingScannerPulls,
  type PendingPull,
  pendingNote,
  redact,
  retryingFetch,
  runStamp,
  upsertPullRequest,
} from "../src/scanner/nightly";
import {
  appendedText,
  onto,
  pendingEntries,
  SCAN_FOLDERS,
  withEntries,
} from "../src/scanner/pending";

const SECRET_VARS = ["SCANNER_TOKEN", "SCANNER_APP_PRIVATE_KEY"] as const;

// every GitHub API call goes through this: a request dropped before any response is retried
const github = retryingFetch(fetch);

// everything that must never be printed; filled before the first line is written
const secrets: string[] = SECRET_VARS.flatMap((name) => {
  const value = process.env[name];
  if (!value) return [];
  // a PEM is also matched line by line, in case one line of it ends up in a message
  return [value, ...value.split(/\\n|\n/).filter((line) => line.length >= 16)];
});
const safe = (text: string) => redact(text, secrets);

// last line of defence: whatever this process prints, by any path, is redacted on the way out
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean;
  stream.write = ((chunk: unknown, ...rest: unknown[]) =>
    write(
      typeof chunk === "string" || Buffer.isBuffer(chunk) ? safe(String(chunk)) : chunk,
      ...rest,
    )) as typeof stream.write;
}

/** How long a run waits for CI and the review of its own pull request (CI takes about 7 minutes). */
const MERGE_WAIT_MS = 15 * 60_000;
/** The job is stopped after 30 minutes; no wait goes beyond this. */
const RUN_LIMIT_MS = 27 * 60_000;

interface Credentials {
  token: string;
  name: string;
  email: string;
  via: string;
  /** The login its pull requests carry; undefined for a personal token, which never merges. */
  login?: string;
}

async function credentials(): Promise<Credentials> {
  const appId = process.env.SCANNER_APP_ID;
  const privateKey = process.env.SCANNER_APP_PRIVATE_KEY;
  if (appId && privateKey) {
    const minted = await installationToken({
      credentials: { appId, privateKey },
      repo,
      fetch: github,
    });
    secrets.push(minted.token);
    return {
      ...minted,
      login: minted.name,
      via: `GitHub App ${minted.name}, token valid until ${minted.expiresAt}`,
    };
  }
  const token = process.env.SCANNER_TOKEN;
  if (token) {
    return {
      token,
      name: "letsauth scanner",
      email: "scanner@letsauth.eu",
      via: "personal token (SCANNER_TOKEN)",
    };
  }
  throw new Error(
    "neither SCANNER_APP_ID with SCANNER_APP_PRIVATE_KEY nor SCANNER_TOKEN is set; the run cannot push or open a pull request",
  );
}

const repo = process.env.SCANNER_REPO ?? "letsauthlab/letsauth";
const base = process.env.SCANNER_BASE ?? "main";
const workdir = process.env.SCANNER_WORKDIR ?? mkdtempSync(join(tmpdir(), "letsauth-scan-"));
const now = new Date();
const stamp = runStamp(now);
const branch = branchFor(now);

function withoutSecrets(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of [...SECRET_VARS, "SCANNER_APP_ID"]) delete env[name];
  return env;
}

// git takes the auth header from the environment (GIT_CONFIG_COUNT/KEY/VALUE), so it is never
// part of an argument list that an error message or a process listing could show
let gitEnv: NodeJS.ProcessEnv = withoutSecrets();
function authenticateGit(token: string): void {
  gitEnv = {
    ...withoutSecrets(),
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
    GIT_TERMINAL_PROMPT: "0",
  };
}

interface RunOptions {
  cwd?: string;
  /** keep stdout out of the log (it is returned): a file read from a pending branch */
  quiet?: boolean;
}

/**
 * Runs a command with its output captured, never inherited, so it reaches the log only through
 * the redacting streams above. Throws on a non-zero exit with a redacted message.
 */
function run(cmd: string, args: string[], options: RunOptions = {}): string {
  console.log(`$ ${[cmd, ...args].join(" ")}`);
  // git gets the auth environment; pnpm and the scanner never see the token
  const env = cmd === "git" ? gitEnv : withoutSecrets();
  const result = spawnSync(cmd, args, {
    cwd: options.cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.stdout && !options.quiet) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw new Error(safe(`${cmd}: ${result.error.message}`));
  if (result.status !== 0) {
    throw new Error(safe(`${cmd} ${args[0] ?? ""} exited with ${result.status ?? result.signal}`));
  }
  return result.stdout ?? "";
}

const inRepo: RunOptions = { cwd: workdir };

/** Every file a scan may append to in the clone, by its path relative to the clone. */
function scanFiles(): Map<string, string> {
  const out = new Map<string, string>();
  for (const folder of SCAN_FOLDERS) {
    const dir = join(workdir, folder);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (name.endsWith(".yaml"))
        out.set(`${folder}/${name}`, readFileSync(join(dir, name), "utf8"));
    }
  }
  return out;
}

/**
 * Lays the observations of open scanner pull requests over the clone's files (spec 018), oldest
 * pull request first, so the append rule compares with them as well as with main. Returns the
 * files as they read after the overlay.
 */
function overlayPending(pending: readonly PendingPull[]): Map<string, string> {
  const files = scanFiles();
  for (const pull of pending) {
    run("git", ["fetch", "--quiet", "--depth", "1", "origin", `refs/heads/${pull.head}`], inRepo);
    const folders = SCAN_FOLDERS.map((folder) => `${folder}/`);
    const listed = run("git", ["ls-tree", "--name-only", "FETCH_HEAD", ...folders], {
      ...inRepo,
      quiet: true,
    });
    let carried = 0;
    for (const path of listed.split("\n").filter((p) => p.endsWith(".yaml"))) {
      const branchText = run("git", ["show", `FETCH_HEAD:${path}`], { ...inRepo, quiet: true });
      const current = files.get(path) ?? "";
      const entries = pendingEntries(current, branchText);
      if (entries.length === 0) continue;
      const next = withEntries(current, entries);
      files.set(path, next);
      mkdirSync(dirname(join(workdir, path)), { recursive: true });
      writeFileSync(join(workdir, path), next);
      carried += entries.length;
    }
    console.log(`#${pull.number} (${pull.head}): ${carried} pending entries compared`);
  }
  return files;
}

/**
 * Takes the observations of the held pull requests back out (spec 018, 027): every file is its
 * text in `kept` (main and the carried observations) followed by what the scan appended after the
 * overlay. Returns whether the scan appended anything.
 */
function takeOutHeld(kept: Map<string, string>, overlaid: Map<string, string>): boolean {
  let anything = false;
  for (const [path, after] of scanFiles()) {
    const before = overlaid.get(path) ?? "";
    const appended = appendedText(before, after);
    if (appended !== "") anything = true;
    const base = kept.get(path);
    if (base === undefined && appended === "") {
      // a file only a pending pull request created, with nothing new in it
      rmSync(join(workdir, path));
      continue;
    }
    writeFileSync(join(workdir, path), onto(base ?? "", appended));
  }
  return anything;
}

async function main(): Promise<void> {
  try {
    const auth = await credentials();
    const token = auth.token;
    authenticateGit(token);
    console.log(`authenticated as ${auth.via}`);
    const gh: GitHub = { repo, token, fetch: github };

    // merge what is ready before anything else, so the scan compares with an up-to-date main
    const open = await listPendingScannerPulls({ repo, token, base, fetch: github });
    const { held, stuck, conflict } = auth.login
      ? await settle(gh, open, auth.login)
      : { held: open, stuck: [], conflict: false };

    run("git", [
      "clone",
      "--depth",
      "1",
      "--branch",
      base,
      `https://github.com/${repo}.git`,
      workdir,
    ]);
    // --prod=false: the image sets NODE_ENV=production and tsx is a dev dependency
    run("pnpm", ["install", "--frozen-lockfile", "--prod=false", "--prefer-offline"], inRepo);

    // the observations open scanner pull requests already hold: the scan compares with them too
    const kept = overlayPending(stuck);
    const overlaid = overlayPending(held);

    // a refused or failing server exits 1 but the others are still written; the summary says which
    try {
      run("pnpm", ["scan", "--all", "--write", "--summary", "scan-summary.md"], inRepo);
    } catch {
      console.warn("some servers could not be scanned; see the summary");
    }

    const anything = takeOutHeld(kept, overlaid);

    run("pnpm", ["validate:data"], inRepo);
    run("pnpm", ["check:append-only", "HEAD"], inRepo);

    // without a new observation, only several stuck pull requests or a conflicting one are worth
    // a new pull request: a single one that waits for CI or a review can still merge as it is
    const pending = held.length + stuck.length;
    const replace = stuck.length > 1 || (stuck.length === 1 && conflict);
    const changed = run("git", ["status", "--porcelain", "--", ...SCAN_FOLDERS], inRepo).trim();
    if (!changed) {
      // main already has every observation of the stuck ones, and the scan added none
      for (const pull of stuck) {
        await closePull(gh, pull.number);
        console.log(`closed #${pull.number}: ${base} already has its observations`);
      }
    }
    if (!changed || (!anything && !replace)) {
      console.log(
        pending > 0
          ? `nothing new beyond main and ${pending} open scanner pull request${pending === 1 ? "" : "s"}`
          : "nothing to append",
      );
      return;
    }

    const note = pendingNote(stuck, held);
    const scanned = readFileSync(join(workdir, "scan-summary.md"), "utf8");
    const summary = note ? `${scanned.trimEnd()}\n\n${note}` : scanned;
    run("git", ["config", "user.name", auth.name], inRepo);
    run("git", ["config", "user.email", auth.email], inRepo);
    run("git", ["checkout", "-B", branch], inRepo);
    // git refuses a path that does not exist, and a folder is only there once it has a file
    const present = SCAN_FOLDERS.filter((folder) => existsSync(join(workdir, folder)));
    run("git", ["add", ...present], inRepo);
    run("git", ["commit", "-q", "-m", commitMessage(stamp, summary)], inRepo);
    // a new branch per run: a plain push, nothing to overwrite
    run("git", ["push", "origin", `HEAD:refs/heads/${branch}`], inRepo);

    const pr = await upsertPullRequest({
      repo,
      token,
      head: branch,
      base,
      title: `Scanner: ${stamp}`,
      body: summary,
      labels: ["data"],
      fetch: github,
    });
    console.log(`${pr.action} pull request #${pr.number}: ${pr.url}`);
    // only now, with their observations safe in the new one
    for (const pull of stuck) {
      await closePull(gh, pull.number);
      console.log(`closed #${pull.number}: #${pr.number} carries its observations`);
    }
    if (auth.login) {
      const deadline = Math.min(Date.now() + MERGE_WAIT_MS, now.getTime() + RUN_LIMIT_MS);
      // the pull request is up; a failure here leaves it to the next run
      await mergeWhenReady(gh, pr.number, auth.login, { deadline }).catch((error) =>
        console.warn(`#${pr.number}: left open: ${describeError(error)}`),
      );
    }
  } catch (error) {
    console.error(safe(describeError(error)));
    process.exitCode = 1;
  } finally {
    if (!process.env.SCANNER_WORKDIR) rmSync(workdir, { recursive: true, force: true });
  }
}

main().then(() => process.exit());
