# Implementation plan: Core MCP in the model

**Branch**: `jb/inspiring-hamilton-dhm24d` | **Date**: 2027-01-01 | **Spec**: `spec.md`

## Approach

Two commits, each of which leaves the site working:

1. **Model.** `pages` on a revision, the categories `protocol` and `tools`, the second kind of surface record
   and the source a fact is read from, in `src/schema/`; the cross-checks in `src/lib/data.ts`;
   `docs/data-model.md`; the specifications, their relations, eight features and nine facts as data, with a
   reader for each fact; requirement pages and `pnpm observe` follow the specification of the requirement.
2. **Site.** "What it offers" and the requirements of the core protocol on the server page; the other docs.

## Decisions

- **`method` tells the two kinds apart.** It is there already, says what it means (an active scan sends
  protocol messages), and the records the weekly scan writes stay as they are. A third folder would need the
  job, the merge rule and the review workflow to learn about it.
- **The names of the specification are kept** (`capabilities.tools.listChanged`), for the reason of spec 022:
  if we read one wrongly, a function changes and every record stays true.
- **A digest of 16 hexadecimal digits** tells that a tool changed, which is all it is for. 64 digits for every
  tool of every server would be most of the file.
- **Pages are named in the revision, not in each citation.** One address in one place, and a typing error in
  a section fails the build.
- **`listChanged` is judged by what the server acknowledges**, which the research note describes. The
  requirement's level is the SHOULD on sending the notification; that a server acknowledges a subscription at
  all is a MUST of its own (Subscriptions › Acknowledgment) and stays in the description.
- **Facts get answers other than yes and no.** "2025-11-25" and "34" are answers. A reading may carry its own
  words, and the page shows them in place of the label.

## Constitution check

- **I. One shared model**: amended first, in the first commit. Same deviation as spec 022 (one branch, one pull
  request), for the same reason.
- **II. Every claim cites a revision**: each requirement and fact carries one, now down to the page.
- **III. Neutral and passive by default**: nothing is sent. Nothing is counted or ranked.
- **IV. Open, reviewed, append-only data**: the same file, the same rules.
- **V. Accessible and within budget**: static tables; the tool list is a `details` element, readable without
  JavaScript.
- **VI. Agent-legible repository**: the rules are in the validator.
- **VII. European by default**: unchanged.

## Complexity tracking

| Deviation | Why | Alternative rejected |
|---|---|---|
| The model amendment is not in its own pull request (I) | The session may push to one branch only. It is the first commit and can be split off | Two reviews, the first of a model nobody uses yet |
