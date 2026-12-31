# Implementation plan: The scanner merges its own pull requests

**Branch**: `jb/inspiring-hamilton-dhm24d` | **Date**: 2026-12-31 | **Spec**: `spec.md`

## Approach

- `src/scanner/merge.ts`: `verdict` answers merge, wait, held or stuck for one pull request;
  `settle` goes through the open ones before a scan; `mergeWhenReady` waits after it. The merge
  names the commit that was judged, so a later push is refused by GitHub.
- `scripts/scan-nightly.ts`: settle, clone, lay the stuck and the held observations over the clone,
  scan, take only the held ones back out, open the pull request, close the stuck ones, wait, merge.
- `src/scanner/run.ts`: the order of a scan, every server once and then the second look.
- `src/scanner/strategies.ts`, `checks.ts`, `report.ts`: an outcome that rests on a request that
  failed on the way is marked `unreached`; `observations.ts` applies the append rule to the mark.
- `src/scanner/transport.ts`: 2.5 seconds for each address of a host instead of Node's 250 ms, one
  possible cause of the failures; the error code of every address is kept.

## Why the nightly job merges, not a workflow or GitHub's auto-merge

- A merge by a workflow's `GITHUB_TOKEN` starts no further workflow, so the site would not deploy.
- GitHub's auto-merge needs a branch rule with required checks and an approval. That rule would also
  bind the maintainer's own pull requests.
- The scanner's App already has the one permission a merge needs, *Contents: write*. Reading
  workflow runs needs none on a public repository. No new secret and no new permission.

## SCANNER_VERSION

Not bumped. The checks decide as before and the evidence text is unchanged.

## Constitution check

- **I. One model, many views**: no new entity.
- **II. Every claim cites a revision**: unchanged.
- **III. Neutral and passive**: a server that cannot be reached is asked at most once more a night.
  The scan still runs only on Scaleway.
- **IV. Static first, open data**: data still changes only through reviewed pull requests with
  passing CI. Both are now checked by the scanner before it merges.
- **V. Craft and budgets**: no page changes.
- **VI. Agent-legible repository**: the review's instructions say that its approval leads to a merge.

## Owner setup (outside the repository)

- Replace the repository secret `ANTHROPIC_API_KEY` with a valid key.
