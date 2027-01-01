# Implementation plan: Passive signals

**Branch**: `jb/inspiring-hamilton-dhm24d` | **Date**: 2027-01-01 | **Spec**: `spec.md`

## Approach

Three commits, each of which leaves the site working:

1. **Model.** `Fact` (`data/facts.yaml`) and `Surface record` (`data/surfaces/<server>.yaml`) in
   `src/schema/`, the loader, the validator, the append-only check and `docs/data-model.md`. Two
   specifications the facts cite: MCP OAuth Client Credentials and MCP Server Cards.
2. **Scanner.**
   - `probe.ts` reads every authorization server (at most five), then the Server Card and the
     catalogue. `fetch.ts` gets a mode for each, which differ from the metadata mode in the `Accept`
     header only.
   - `surface.ts` turns a probe into a record and decides whether it is written.
   - `scan.ts` scans every listed server and writes observations only where there is OAuth to judge.
   - `scan-nightly.ts`, `merge.ts` and the review workflow treat `data/surfaces/` like
     `data/observations/`.
3. **Site.** `src/lib/facts.ts` works out the answers; a section on the server page shows them. The
   exports carry facts and records. The scanner page and `docs/scanner.md` name the new requests.

## Decisions

- **Surface records come forward from spec 023.** Facts need a place now, and 023 and 024 add to the
  same record (versions, capabilities, tools) instead of starting one. 023 keeps the core MCP
  specification and its requirements.
- **Values are stored, answers are not.** If RFC 8414's default for a missing field is read wrongly,
  one function changes and every record stays true.
- **A closed list of fields with narrow forms.** The values are a third party's text in a public
  repository, read by an agent that approves pull requests. A name has no spaces, a link is a link,
  and free text is not copied. The validator refuses the rest, so CI checks it and not the agent.
- **No version number of the card** is recorded. It changes with every release of the vendor and says
  nothing about the connection.
- **The requirement cells still judge the first authorization server.** See the spec, 5.
- **A new version no longer re-observes every cell by itself.** `SCANNER_VERSION` becomes 0.5.0,
  because the scanner sends different requests. The checks did not change, so a separate
  `CHECKS_SINCE` names the oldest version whose observations still count. Without it the first run
  would repeat about 700 unchanged cells in the same pull request as the first 72 records.
- **The first pull request can touch more than 100 files**: a record for each server, and the
  observations of the 20 new ones. `merge.ts` read one page of files and held anything larger for a
  person, so it now reads all pages.
- **A landing page is not "no authentication".** The hint of spec 009 took any 200 for it, also a web
  page on `GET` before a 401 on `POST`. It now looks at the whole ladder and the content type,
  because the site shows the class.

## Constitution check

- **I. One shared model**: the model is amended first and every view reads it. Deviation: the
  amendment is the first commit of one pull request, not a pull request of its own (see below).
- **II. Every claim cites a revision**: each fact carries a citation and the validator fails on a
  dangling one.
- **III. Neutral and passive by default**: two more public documents per server, justified in the
  spec. Facts are not counted or ranked. A missing field is "not stated".
- **IV. Open, reviewed, append-only data**: records have date, method and source, are append-only, and
  arrive by reviewed pull request.
- **V. Accessible and within budget**: static text in existing components, no script.
- **VI. Agent-legible repository**: the rules are in the validator, the review's instructions name the
  new files.
- **VII. European by default**: unchanged.

## Complexity tracking

| Deviation | Why | Alternative rejected |
|---|---|---|
| The model amendment is not in its own pull request (I) | The session works on one branch and may push to no other, as for specs 002, 005 and 009. It is the first commit, touches no page, and can be split off | A pull request for the model alone, and the rest after its merge: two reviews, the first of a model nobody uses yet |
