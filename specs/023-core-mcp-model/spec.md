# 023-core-mcp-model

Owner request, 2027-01-01: continue with the plan in `docs/research/2026-12-mcp-investigations.md`.
This is step 2.

## Problem

The atlas models MCP authorization only. What a server does once a client is connected has no place in
the data: which protocol revisions it speaks, what it offers, whether anyone may see its tools, whether
it announces changes. The anonymous probe (spec 024) will ask for exactly that and would have nowhere
to write it.

Two gaps show as soon as the core specification is added:

- A revision has one address, but the specification is spread over many pages. A citation of
  "Caching › Cacheable Results" would open the front page.
- A surface record (spec 022) describes metadata documents. What a server answers over the protocol comes
  from another scan, at another time, and would overwrite it or be overwritten by it.

## Required behavior

1. **The core specification is data**: `mcp`, with the revisions 2025-11-25 and 2026-07-28. MCP
   Authorization builds on it. RFC 7009 (token revocation) and RFC 7592 (managing a registration) are
   added too; the signed-in scan (025) will lean on both.
2. **A citation opens the page it names.** A revision may list its pages. The first part of a `section` is
   then the name of a page, and the validator rejects a name that is not in the list. MCP Authorization
   2026-07-28, which is also spread over several pages, gets the list too.
3. **Eight requirements are added**, each on the MCP server:

   | Requirement | Level | Section, revision 2026-07-28 | In 2025-11-25 |
   |---|---|---|---|
   | Answers `server/discover` | MUST | Discovery | no |
   | Caching hints on its lists | MUST | Caching › Cacheable Results | no |
   | The same cache scope on every page of a list | MUST | Caching › Interaction with Pagination | no |
   | Announces a changed tool list, if it says so | SHOULD | Tools › List Changed Notification | SHOULD |
   | Tools in a stable order | SHOULD | Tools › Capabilities | no |
   | Tool names clients can use | SHOULD | Tools › Tool Names | SHOULD |
   | A valid input schema for every tool | MUST | Tools › Tool | MUST |
   | Valid header parameters | MUST | Tools › x-mcp-header | no |

4. **They stay out of the matrix, the ledger and the scan summary.** Nobody has observed one yet, and eight
   columns of "unknown" for every server help no one. Each has its page, the page of the specification
   lists them, and a server page shows a table of them once the server has an observation of one. Whether
   they join the matrix is decided in spec 024, with data to look at.
5. **There are two kinds of surface record**, told apart by `method`: `passive-scan` holds the metadata
   documents, as today, and `active-scan` what the server answered over MCP. The newest of each kind is
   the current one, so neither hides the other.
6. **The second kind holds** each MCP method sent with the answer to it, the protocol versions, the
   capabilities under the names the specification gives them, the length of the instructions, and for each
   list that was asked for who may read it. Of a list that anyone may read it also holds how many entries
   and bytes it has, and for the tool list the tools.
7. **A tool is its name, its hints and a digest.** No title, description or schema is stored or shown
   (decision 2 of the plan), only whether it has a title, an icon or an output schema. A tool whose name
   has another form than the specification recommends, or is used twice, is counted and not copied.
8. **Who may read a list has four values**: `open` (at least one entry without credentials), `empty` (a
   valid list without entries), `sign-in` (401 or 403) and `unknown` (anything else). Spec 024 narrowed
   this: a 403 counts as a sign-in only with a `WWW-Authenticate` header, because filters against bots
   send one without.
9. **Nine facts are read from it**, with a citation each, shown on the server page under "What it offers":
   protocol versions, capabilities, announced changes, extensions, instructions, who sees the tools, their
   number, their hints, and how many describe their result. A fact that cannot be known is left out: nobody
   counts the tools of a list that asks for a sign-in. A server without such a record shows no such
   section.

A hint is the vendor's claim about its own tool. The page says so, as the specification does: clients
"MUST consider tool annotations to be untrusted unless they come from trusted servers".

## Out of scope

- Sending any MCP request. That is spec 024, which also justifies it against constitution III.
- A matrix or a ledger of the eight requirements (024).
- The view of a signed-in client (025).

## Acceptance criteria

1. The validator accepts a hand-written record of the second kind, and the server page renders it.
2. It rejects a list that says `open` without entries or `sign-in` with some, tools without an open list, a
   number of tools that does not match, a description, and a citation of a page the revision does not have.
3. The matrix, the ledger and every scan summary are the same as before.
4. With records of both kinds, the page shows both and the newest of each.
5. `pnpm observe` records one of the new requirements against the core specification.
