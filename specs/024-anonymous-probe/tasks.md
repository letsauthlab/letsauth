# Tasks

## Step 1: the command

Model

- [x] `more` on a list; the 403 rule; what `requests` holds (`src/schema/surface.ts`, `docs/data-model.md`).

Scanner

- [x] A transport that sends a body, with the same address checks.
- [x] The channel: closed list of methods, limits, sessions, JSON and event streams, one redirect.
- [x] The conversation in both kinds of revision.
- [x] The rules for a tool definition; the eight checks.
- [x] The record, and when it is written.
- [x] The append rule and the run summary for both methods.
- [x] `pnpm scan <server> --level anonymous`, with and without `--write`.

Site

- [x] "At least" for a list that goes on; the reason where nobody knows who may read the tools.
- [x] The scanner page describes the probe; `/.well-known/probing.txt`.

Around it

- [x] Tests against a local server for every acceptance criterion of this step; table tests for the checks.
- [x] One run against local servers built with the official SDKs.
- [x] Review instructions and their compiled workflow.
- [x] `docs/scanner.md` and the documents that name the scanner's commands; roadmap and plan status.
- [ ] First results: the maintainer runs the command on AWS Knowledge, Hugging Face and Microsoft Learn, and
  opens a pull request with the records.

## Step 2: more servers

- [ ] Listed servers still entered under an old `/sse` address move to their current one.
- [ ] At least ten first-party servers with an open tool list, or one that mixes open tools with a sign-in.

## Step 3: the weekly job

- [ ] The owner has looked at the first results.
- [ ] The job runs the probe for every server; `--all` takes `--level anonymous`.
