# 028-robots-txt

Owner request, 2026-12-31: the passive scan follows `robots.txt`. Decision 1 of
`docs/research/2026-12-mcp-investigations.md`. Changed by the owner the same day, before the merge:
only rules that name the scanner count.

## Problem

An operator who does not want our scanner has to find the repository and withdraw the server. The
usual place to say "not here" to an automatic client is `robots.txt`, and the scanner does not read
it.

A rule for everyone (`User-agent: *`) is not that message. GitLab disallows its whole API
(`/api/v*`), Linear its whole MCP host (`/`) and Sentry `/mcp`, and all three offer that same server
to outside MCP clients. Following these rules would turn cells the atlas knows into `unknown`, for Linear all 14
that are scanned, although nobody there has objected to the scan.

## Required behavior

1. Before the first request to a host, the scanner reads `https://<host>/robots.txt`. This holds for
   every host it contacts: the server, the host the challenge points at, and the authorization
   server. A host is asked for the file once, however many servers share it, and once more if the
   run takes a second look (spec 027).
2. Only groups that name `letsauth-scanner` apply. A group for `*` is ignored. Everything else is
   read as RFC 9309 says: the longest matching rule wins, and `Allow` wins a tie; `*` and `$` work in
   paths.
3. What a rule disallows is not requested. The same holds for the target of a redirect.
4. A cell that needed such a request becomes `unknown`, and the evidence quotes the rule. It is
   never `unsupported`. It replaces an earlier status, because nobody checks that status any more;
   the ledger keeps the history.
5. Nothing is judged from second best when `robots.txt` kept the best back. A metadata location that
   may not be requested, or that redirects to one that may not, ends the search there. The same
   holds for the endpoint, and for a check that reads one source after another. Only the document
   that the server's own challenge names is still read: a client uses that one first.
6. Without a readable file:

   | `robots.txt` answers | The scanner |
   |---|---|
   | 2xx | follows the rules that name it, and scans everything else |
   | 429, 5xx, a timeout or no connection | requests nothing from this host, because a rule that names it may be there; looks once more at the end of the run, and leaves known cells as they are (spec 027) |
   | anything else: 4xx, a TLS failure, a redirect it must not or cannot follow | scans as before |

7. The rule applies to every scan, by the nightly job and by a contributor with `pnpm scan`. There
   is no option to switch it off.
8. The file is untrusted. At most 512 KiB of it are read, also when it arrives compressed, and the
   scanner opens no URL longer than 2048 characters, so that no file can hold up a run.
9. The scanner page tells operators how to write the rule, names `robots.txt` as the first request,
   and says openly that a rule for `*` does not stop the scan.

## Departure from RFC 9309

Section 2.2.1 says that a crawler which no group names must obey the group for `*`. The scanner does
not, for these reasons:

- It does not crawl. It opens a fixed list of addresses, follows no links and indexes nothing.
- It reads what an MCP server publishes for clients it has never met: the metadata documents, and the
  answer every client gets before it signs in. About ten requests per scan.
- A rule that names it is always followed, so the operator keeps the last word.

This is decided for the passive scan only. Specs 024 and 025 send protocol messages and decide the
question again for theirs.

## What is requested in addition

One unauthenticated `GET` of a public file per host: at most three more requests per server (server,
challenge pointer, authorization server), eleven instead of eight. `robots.txt` is published for
automatic clients, so constitution III holds. Its redirects may leave the host, as RFC 9309 asks;
each target passes the same address check as every other request.

## Acceptance criteria

1. The examples of RFC 9309 (sections 2.2.1 to 2.2.3 and 5) are unit tests, for groups with a name.
2. Tests show that a disallowed URL is never requested: metadata, endpoint, pointer, authorization
   server and redirect target.
3. For servers whose `robots.txt` does not name the scanner, statuses and evidence are unchanged, so
   no cell is written again because of this change.
4. No status `unsupported` can come from a request that `robots.txt` prevented.
5. `docs/scanner.md`, the scanner page, the job contract, the decision table and the review's
   instructions describe the new behavior.

## Known limits

- `Crawl-delay` is not part of RFC 9309 and is ignored. A server gets about ten requests a night.
- A host whose `robots.txt` always answers 5xx is not scanned; its cells stay as last observed. The
  RFC allows treating the file as absent after about 30 days. That would need a record of failures
  across runs, and is left out until a listed server needs it.
- `robots.txt` says nothing about people. A person can still record what documentation says, and
  that observation stands (append rule).
