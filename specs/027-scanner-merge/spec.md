# 027-scanner-merge

Owner request, 2026-12-31: find and fix the cause of the scanner pipeline's problems; in the end
the scanner's pull requests merge on their own.

## Problem

On the morning of 2026-12-31, 23 scanner pull requests were open and none had merged since
2026-11-12. Four causes:

1. **Merging was manual, and every run made the next merge harder.** Each run branched from `main`
   and appended to the end of the same files, so after one merge the others conflicted.
2. **The agentic review stopped on 2026-12-05.** Its model API answers 401, "Invalid API key":
   the repository secret `ANTHROPIC_API_KEY` is no longer valid. Without the review nothing is
   approved.
3. **A failed connection counted as a finding.** The hosts `bigquery.googleapis.com` and
   `accounts.google.com` could not be reached in some runs. Nothing was tried twice, and the
   append rule let the failure replace a known status with `unknown`, then the next good run
   replaced it back: 70 of 133 pending entries. The network cause is not known, because the
   evidence did not record the error code.
4. **Tests depended on the nightly data.** Two end-to-end tests assumed that the newest ledger line
   shows one change, and the ledger's screenshot compared live data with a fixed picture. CI was
   red on seven pull requests for that reason alone.

## Required behavior

1. A nightly run first merges every open scanner pull request that is ready, oldest first. Ready
   means all of:
   - opened by the scanner's own GitHub App from a `scanner/` branch of this repository, not a draft;
   - it only adds lines to `data/observations/*.yaml`;
   - CI passed on its head commit, in a run of this pull request's own branch;
   - the agentic review or a maintainer approved exactly that commit, and nobody's latest review
     says anything else. An approval by anyone else does not count: on a public repository every
     GitHub user can submit one.
2. A pull request that nobody objected to but that cannot merge (a conflict, CI that failed or never
   started, no approval because the review did not run) is *stuck*. The run's own pull request carries its observations
   unchanged, and the stuck one is closed once the new one is open.
3. A pull request with an objection, or that is not only the scanner's work, is *held* for a
   person. It is never merged, carried or closed; the run only compares with it (018).
4. After opening its pull request, the run waits for CI and the review and merges when both passed.
   What is not ready before the job's time limit waits for the next run.
5. No run fails because of a merge: the scan and its pull request come first.
6. A server where a request failed on the way (no connection, timeout, 429, 5xx) is scanned once
   more at the end of the run, after a pause of one minute. That is the only retry.
7. A cell that rests on such a request never replaces an observation the scanner already has,
   whether it is `unknown` for that reason or was judged from the next source in line. Exception:
   it was judged from the very document the last observation was. The run summary names the host and
   the error code.
8. No test may depend on what the nightly scan found.

This replaces criterion 2 of 014 (keep every pending pull request open) and behavior 3 of 018 (never
close earlier ones). Their purpose, that no pending observation is lost, is kept by behavior 2.

## Acceptance criteria

1. Unit tests cover each condition of behavior 1, the sorting into merged, stuck and held, the wait,
   the second scan and the append rule for cells that could not be reached.
2. A simulated run over the pull requests that were open on 2026-12-31 ends with no pull request open
   except the one the review commented on, and with no observation lost.
3. With the review out of order, there is one open pull request instead of one per night.
4. The screenshots are the same with and without the observations of those pull requests.
5. `docs/scanner.md`, `specs/004-scanner/contracts/job.md` and the review's instructions describe
   the new behavior.

## Known limits

- A server that stays unreachable keeps the statuses last observed, with their dates. Only the run
  summary and the job's log say so, and a run that finds nothing else opens no pull request.
- A listed endpoint that is gone for good (no DNS name) is treated the same way. Taking it off the
  list stays a maintainer's decision.
