# Implementation plan: Anonymous probe, step 1

**Branch**: `jb/inspiring-hamilton-dhm24d` | **Date**: 2027-01-01 | **Spec**: `spec.md`

## Approach

The probe is a second pass after the passive scan, in modules of its own. The passive scan stays as it is.

| Module in `src/scanner/` | Does | Knows nothing of |
|---|---|---|
| `mcp-steps.ts` | the closed list of methods and the limits, as plain values | the network |
| `mcp-channel.ts` | sends one message, reads one answer, holds the session, counts | what the answers mean |
| `mcp-conversation.ts` | the order of the questions | statuses and files |
| `mcp-tools.ts` | the rules for a tool definition: name, schema, header parameters, order | everything else |
| `mcp-checks.ts` | the eight requirements, from a finished conversation | the network |
| `mcp-record.ts` | the surface record, and when it is written | the network |
| `anonymous.ts` | puts them together for `pnpm scan --level anonymous` | |

`transport.ts` learns to send a body; the address checks are the same for both passes. `observations.ts`
applies the append rule to both methods, and the run summary describes the probe when a run used it.

Of these modules the site imports only `mcp-steps.ts`, which imports nothing. So the scanner page and the
code give the same numbers, and no page reaches the code that sends.

## Decisions

- **The limits are in the channel**, not in the order of the questions. It throws on a method outside the list
  and on request number 15, whoever asks.
- **Texts of the server stay in memory.** Only the channel, the conversation and the tool rules see them. What
  they hand on is a status, a name in the recommended form, a number, a flag or a digest, and evidence is
  written in fixed words. So a description cannot reach a file, the terminal or the text of a pull request.
- **A server's schema is data.** `ajv` (a new development dependency) compares it with the published
  meta-schemas. It never compiles the schema or fetches a `$ref`. Dialects 2020-12 (the default), 2019-09,
  draft 7 and draft 6 are known; a tool with another one is not judged.
- **Evidence names a number only where tools differ.** "Every tool has a valid input schema" stays the same
  when the server adds a tool, so a longer list does not write the cell again.
- **A digest is made over sorted keys** and leaves out `_meta`, which may differ with every answer.
- **A failure is no news**, as in spec 027: what could not be reached counts as before, and a record whose
  tool list could not be read is not written over one where it could.
- **`SCANNER_VERSION` becomes 0.6.0, `CHECKS_SINCE` stays 0.4.0**, because no passive check changed. The
  probe has a mark of its own, `PROBE_CHECKS_SINCE`, so changing its checks will not repeat passive cells.
- **`--all --level anonymous` is refused** until step 3, so that nobody asks every server by accident.

## Decision table

Evidence has the form `<endpoint> — <method>: <answer>; <what was seen>`, for example:

```
https://h/mcp — tools/list: HTTP 200; every tool has a valid input schema
https://h/mcp — tools/list: HTTP 200; no valid input schema: 3 of 12 tools
```

An answer is an HTTP status, a failure name or `not requested (robots.txt: …)`. An MCP error adds its number,
never its text: `HTTP 400, JSON-RPC error -32000`.

These come first, for the requirements they apply to:

| When | Status | Requirements |
|---|---|---|
| The tool list is open and empty | `not-applicable` | cache scope, order, names, schema, header parameters |
| The tool list could not be read, or asks for a sign-in | `unknown` | the same five |
| The server answers in an earlier revision | `not-applicable` | cache hints, cache scope, order, header parameters |
| No way in gave an answer | `unknown` | cache hints |

Then:

| Requirement | Status | When |
|---|---|---|
| `mcp.server.discover` | `supported` | the result names revisions and capabilities |
| | `partial` | it names one of the two |
| | `unsupported` | it names neither; or an error, and `initialize` or `tools/list` answered without an account |
| | `unknown` | a sign-in, a bare 403, a failure, or an error where nothing else answered |
| `mcp.lists.cache-hints` | `supported` | every result read has a valid `ttlMs` and `cacheScope` |
| | `partial` | some lack one |
| | `unsupported` | none has either |
| `mcp.lists.cache-scope` | `supported` | two pages or more, all with the same value |
| | `unsupported` | different values, or missing on some |
| | `not-applicable` | one page |
| | `unknown` | no page has one, or the second page could not be read |
| `mcp.tools.list-changed` | `supported` | declared, and the subscription was confirmed |
| | `partial` | declared, but not confirmed; or an earlier server answers the `GET` with 405 |
| | `not-applicable` | not declared |
| | `unknown` | its capabilities are not known; an earlier server opens a stream; the subscription could not be tried |
| `mcp.tools.stable-order` | `supported` | two readings gave the same tools in the same order |
| | `unsupported` | the same tools in a different order |
| | `not-applicable` | fewer than two tools |
| | `unknown` | the tools changed between the readings, or the second one failed |
| `mcp.tools.names` | `supported`, `partial`, `unsupported` | all, some or no names have the recommended form and are used once |
| `mcp.tools.input-schema` | `supported`, `partial`, `unsupported` | all, some or no tools have a valid schema of type `object` |
| | `unknown` | otherwise, when a schema names a dialect the scanner does not know |
| `mcp.tools.header-params` | `supported`, `partial`, `unsupported` | all, some or none of the tools that use `x-mcp-header` keep its rules |
| | `not-applicable` | no tool uses it |

For a list that goes on after five pages the evidence adds "on the pages read".

## Constitution check

- **I. One shared model**: one field is added (`more`), in the schema and in `docs/data-model.md`, in the same
  pull request and in the commit before the code that writes it.
- **II. Every claim cites a revision**: the observations name MCP 2026-07-28; the requirements and facts have
  cited their sections since spec 023.
- **III. Neutral and passive by default**: the probe goes beyond public metadata, and the spec gives the reason
  the constitution asks for. It is not the default: a person starts it, for one server. It calls nothing,
  has no account, stops at a sign-in and follows `robots.txt`. No visitor can start it.
- **IV. Open, reviewed, append-only data**: records and observations are appended by pull request. A person's
  newer observation stands, as with the passive scan.
- **V. Accessible and within budget**: static text in existing components, no script.
- **VI. Agent-legible repository**: the table above is code in one file, and the tests go through its rows.
- **VII. European by default**: unchanged.

## How it was tested

Every behaviour in the acceptance criteria runs against a local server that the tests start. In addition the
probe was run once by hand against local servers built with the official TypeScript SDKs: version 2.6.0
serving both kinds of revision and the current one alone, and version 1.32.3 with and without sessions. It
found the tools in all four and left no session open. No listed server was contacted.

## Complexity

One new development dependency, `ajv`, with four small packages of its own. Checking a schema by hand
would mean writing the meta-schemas of four dialects again.
