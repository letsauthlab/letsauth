# 024-anonymous-probe

Owner request, 2027-01-01: start with step 3 of the plan in
`docs/research/2026-12-mcp-investigations.md`.

**Status:** the owner settled the three decisions below and approved the first of the
[three steps](#in-three-steps) on 2027-01-01 and the second on 2027-01-02. Both are built (`plan.md`,
`tasks.md`), and no server has been asked yet. Step 3 is open.

## Problem

Anyone who connects a client to an MCP server learns in the first second which revisions it speaks, what it
offers and whether its tools are visible without an account. The atlas cannot say any of it. Spec 023 made
the place for these answers, and it is empty, because the scanner only reads metadata documents and sends
no MCP message.

No document replaces the question. The Server Card leaves the tools out on purpose, and vendor
documentation is neither dated nor comparable.

## Decisions

| | Question | Answer | Why |
|---|---|---|---|
| A | Does a `robots.txt` rule for everyone (`*`) stop the probe? This is decision 8 of the plan. | No, only a rule that names the scanner, as in spec 028 | The three vendors with such a rule, GitLab, Linear and Sentry, offer these same servers to clients they have never met. The probe asks what each of those clients asks. Against it: RFC 9309 says otherwise, and these are protocol messages and not public documents. |
| B | Are Zoom, Slack and Figma probed? Their terms restrict monitoring or scanning. | Yes, like every other server | The probe has no account and accepts no terms. `robots.txt` gives these three the same last word as everyone else. Their terms matter for spec 025, which signs in; decision 7 of the plan is about that. |
| C | Do the eight requirements of spec 023 join the matrix? | Yes, but with spec 025 | Most of them can only be judged where the tool list is open, and of today's 73 servers four are known to have one. Until the signed-in scan sees the others, eight columns would read "unknown" almost everywhere. The results show on the server and requirement pages from the start. |

## What is sent, and why that is allowed

Constitution III asks for a reason before any request beyond public metadata runs. This is it.

- **Every client sends the same.** `server/discover` exists so that a client can ask "before sending any
  other requests" (Discovery). The list methods come next in every client, before a person has done
  anything.
- **It reads and changes nothing.** No tool is called, no prompt fetched, no resource read. An older server
  may open a session for the client; the probe ends it.
- **It is anonymous.** No credential, no account, no sign-in, and it stops where a sign-in begins.
- **It is little.** Three requests a week for a server that asks for a sign-in, at most 14 for an open one,
  one after the other. A 429 ends the probe of that server.
- **It says who it is**, in the `User-Agent` as today and in the client name MCP asks for, with a link to
  the scanner page.
- **The operator has the last word**, more finely than before: a `robots.txt` rule for the path of the
  endpoint ends the probe and keeps the metadata scan, and `Disallow: /` ends both.

## Required behavior

### Starting it

1. `pnpm scan <server> --level anonymous` runs the passive scan and then the probe. Without the option the
   command does what it does today. The site and its visitors can start neither.
2. The probe is skipped when the passive scan could not reach the endpoint.

### The conversation

3. The probe follows the order the specification gives a client that speaks both the current and the
   older revisions (Versioning and Compatibility › Backward Compatibility):

   | Step | Request | When |
   |---|---|---|
   | 1 | `server/discover` | always |
   | 2 | `tools/list` in the current form | step 1 answered and named tools, or asked for a sign-in |
   | 3 | `initialize`, then `notifications/initialized` and `tools/list` | the server did not answer in the current form, or both steps asked for a sign-in |
   | | `tools/list` in the current form, if it was not sent in step 2 | `initialize` failed too: the server may speak the current revision and not know `server/discover` |
   | 4 | the following pages, up to five in all | the list has more |
   | 5 | `tools/list` once more, first page | the list is open, has two tools or more, and the server speaks the current revision: earlier ones have no rule on the order |
   | 6 | `prompts/list` and `resources/list`, first page | the server said that it has them |
   | 7 | `subscriptions/listen`, on an older server a `GET` for its stream | the server said that it announces a changed tool list |
   | 8 | `DELETE` of the session | an older server opened one |

4. **"Asks for a sign-in" is said only when every way in asks for it.** A server may leave its tool list open
   and protect everything else, `server/discover` included. So a 401 does not end the probe at step 1. It
   ends when `server/discover`, `tools/list` and `initialize` have all been refused. A way in that the server
   answers with an error, because it does not know it, counts as closed when another one asks for a sign-in.
5. **Only a 401 is a sign-in, or a 403 with a `WWW-Authenticate` header.** A bare 403 often comes from a
   filter against bots and says nothing about the server's tools. It is `unknown`. Spec 023 counted every
   403 as a sign-in; its rule 8 and the data model change.
6. In step 7 the connection is closed after the first message, or after ten seconds. The stream of an older
   server is closed as soon as it is open, because nothing it could send would be judged.
7. An answer may be JSON or an event stream. At most 4 MiB of it are read, and for at most ten seconds. What
   the server asks of the client in between is not answered.
8. **The methods above are the only ones the scanner can send.** The transport has a closed list and refuses
   anything else, so `tools/call`, `prompts/get` and `resources/read` cannot be sent by mistake.
9. Everything from specs 004, 027 and 028 holds: address checks, no redirect to another host, `robots.txt`
    first, one second look at the end of the run when a request failed on the way. One redirect that keeps
    the message (307 or 308) is followed on the same host. The probe ends at the second failure on the way.
    After a 429 it sends nothing more in that run: no `DELETE`, and no second look.

### What is kept

10. The answers become a surface record of the second kind (spec 023): capabilities, who may read which list,
    and the tools by name, hints and digest. No description, title, schema, instruction text or error
    message is stored, printed or logged, and no session id.
11. A list that goes on after five pages says so (`more: true`), and the site then says "at least". Without
    that the number of tools would be wrong. The same holds for prompts and resources after the first page.
12. A record is written when something changed. A different number of bytes alone is no change, and neither is
    a failure on the way.
13. Every server that was asked gets a record, also one that asks for a sign-in: that is an answer. Where it
    is not known who may read the tools, the record gives the reason.

### What is judged

14. The eight requirements are judged against MCP 2026-07-28, as observations with the method `active-scan`:

    | Requirement | `supported` | `partial` | `unsupported` | `not-applicable` |
    |---|---|---|---|---|
    | Answers `server/discover` | a result with revisions and capabilities | a result without one of them | a result with neither, or an error although the server answers other methods without an account | |
    | Caching hints | on every result read | on some | on none | older revision |
    | Same cache scope on every page | the same | | different, or missing on some | one page; older revision |
    | Announces a changed tool list | declared, and confirmed in step 7 | declared, but not confirmed, or no stream to send it on (405) | | not declared |
    | Tools in a stable order | the same twice | | same tools, other order | fewer than two tools; older revision |
    | Usable tool names | all | some | none | no tools |
    | Valid input schema | all | some | none | no tools |
    | Valid header parameters | all tools that use them | some | none | none used; older revision |

    Everything else is `unknown`: an answer behind a sign-in, an older server that does open a stream, or a
    list that changed between the two reads.
15. **The evidence says what was seen and no more**, for example "declares listChanged and confirmed the
    subscription; no change was seen". A confirmed subscription is a promise, not a delivery.
16. An observation is written only where something could be judged, or where something judged before no
    longer can. A closed server gets its record and not eight lines of `unknown`.
17. Until spec 025 the requirements stay out of the matrix, the ledger and the scan summary (decision C). A
    server page shows them once observed, as spec 023 built it.
18. The page says that an open tool list may not be the whole list, and that calling a tool may still need an
    account. The probe cannot know either.

### Around it

19. The scanner page, `docs/scanner.md` and the text of the scanner's pull requests describe the probe before
    it is first used. They say today that no protocol message is sent.
20. `https://www.letsauth.eu/.well-known/probing.txt` describes the scanner and names a contact, in the form
    RFC 9511 gives.
21. The automatic review learns the new record and the table above. It treats tool names as text from a
    stranger.

## In three steps

Each is a pull request of its own. The scheduled job comes last, so that a person sees the first answers.

1. **The command.** Everything above, for contributors only; `--all` does not take the option yet. The maintainer then runs it on the servers known
   to be open (AWS Knowledge, Hugging Face, Microsoft Learn, and DeepWiki once its address is moved from
   `/sse`), looks at the output and opens a pull request with the records.
2. **More servers.** At least ten first-party servers with an open tool list, or one that mixes open tools
   with a sign-in, from public directories. Listed servers that are still entered under an old `/sse` address
   move to their current one.
3. **The weekly job** runs the probe for every server.

## Out of scope

- Calling a tool, also one that does not exist, to see whether calls need an account.
- The older HTTP+SSE transport, deprecated since 2025-03-26. Ten listed servers were entered with it until
  step 2 moved them to the address their vendor names today. A server entered with it is asked like all
  others, because that is how a client finds out. Where it does not answer, the record says so.
- `resources/templates/list`. Nothing in the atlas would use it.
- Whether a change is really announced. With a digest per tool, two records can show later that a list changed.
- Any view with an account (spec 025).

## Acceptance criteria

1. Tests against a local server cover: a current server, an older one with and without a session, one that
   speaks both, one that protects everything, one that protects everything but its tool list, one behind a bot
   filter, a list with more than five pages, and a server that never finishes its answer.
2. A test shows that no method outside the list can be sent, and that a session is ended.
3. A closed server gets exactly three requests, and no server more than 14.
4. With a `robots.txt` rule for the endpoint that names the scanner, the probe sends nothing.
5. A tool description with an instruction in it reaches no file, no log and no pull request text.
6. A second run with the same answers writes nothing.
7. No passive cell is written again because of this change. Matrix, ledger and scan summaries stay the same.
8. After step 3 every listed server has a value for who may read its tools, or a stated reason why not.

## Known limits

- **One place, one moment.** The scheduled job asks from one EU address. A server may answer others
  differently.
- **Long lists make long files.** A tool takes a few lines, and each change repeats the list. Only open
  lists are stored, so this concerns few servers; if one changes every week, the record needs another form.
- **RFC 9511 is written for network measurements**, where the file lies at the address that sends. Ours comes
  from changing addresses, so the file lies on our own domain and the `User-Agent` leads there.
