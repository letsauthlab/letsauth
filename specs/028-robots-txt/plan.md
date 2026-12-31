# Implementation plan: The passive scan follows robots.txt

**Branch**: `jb/inspiring-hamilton-dhm24d` | **Date**: 2026-12-31 | **Spec**: `spec.md`

## Approach

- `src/scanner/robots.ts`: the parser and matcher of RFC 9309 as pure functions, and `readRobots`,
  which turns the answer to one `robots.txt` request into "may this URL be requested?".
- `src/scanner/fetch.ts`: a mode `robots` for that request (text, cut after 512 KiB, up to five
  redirects that may leave the host), an error `robots` for a URL that was not requested, and a
  question before every redirect: may the target be requested?
- `src/scanner/probe.ts`: one function, `ask`, sends every request of a probe and looks at
  `robots.txt` first. Nothing in the probe calls the fetcher in another way, so no later step can
  forget the rule.
- `src/scanner/run.ts`: the files read are kept for one round, as the authorization servers'
  metadata are. The second look reads them again.
- `src/scanner/checks.ts`: `not requested (robots.txt: …)` in the evidence.
- `src/lib/scanner.ts`: the server page shows such a line as not requested.

## Decisions

- **Only named groups count.** The reasons are in the spec. A file that cannot be read for good
  names nobody, so the scan goes on; a file that cannot be read tonight may name the scanner, so it
  waits.
- **No dependency.** The rules fit in one small file, and matching must be safe on untrusted
  patterns: a pattern is split at `*` and searched from left to right, never turned into a regular
  expression.
- **One mark, `withheld`**, for everything `robots.txt` kept back, a URL or the target of a redirect.
  The probe ends a search at it, and the checks pass over sources that would stand in for it.
- **429 counts as unreachable**, although RFC 9309 puts all of 4xx under "unavailable". A host that
  asks for fewer requests should not get more of them.
- **A refusal is a definite answer**, not a failure on the way. It is recorded the first night and
  then not again until the rule or the answer changes.
- **`SCANNER_VERSION` is not bumped.** The evidence of an allowed scan does not change.

## Constitution check

- **I. One model, many views**: no new entity and no new status.
- **II. Every claim cites a revision**: unchanged.
- **III. Neutral and passive**: one more public file per host, justified in the spec, and fewer
  requests where an operator names the scanner. That a rule for `*` does not count is stated on the
  scanner page.
- **IV. Open, reviewed, append-only data**: unchanged. The reason for `unknown` is in the evidence.
- **V. Accessible and within budget**: text on one page; no script, no new component.
- **VI. Agent-legible repository**: the review's instructions name the new evidence.
