# 022-passive-signals

Owner request, 2027-01-01: start with step 1 of the plan in
`docs/research/2026-12-mcp-investigations.md`.

## Problem

The scanner downloads two metadata documents per server and reads about ten of their fields. The rest
is thrown away, although it answers questions an integrator has before writing a line of code: can an app
without a secret connect, can a machine, does the sign-in last, can a token be revoked?

Three gaps belong to the same scan:

- A server that names several authorization servers is described by the first one only.
- Servers without sign-in are skipped, so the atlas says nothing about them.
- How a server signs clients in is typed in by a person from the vendor's documentation, although the
  scan can see it.

None of these answers is right or wrong. Most of the fields are optional, and no specification says
that a server should fill them. Written as `supported` or `unsupported`, they would be a judgement the
specifications do not make.

## Required behavior

1. **Facts are kept apart from requirements.** A fact has a question, a citation and an answer, and no
   level and no status. It is never counted in the matrix, the ledger or a scan summary.
2. **The record holds what the server declared, not our reading of it.** The values of a fixed list of
   fields are stored under the names the standards give them, with the address and the answer of each
   document. The answers are worked out from them when the site is built, so a better reading needs no
   new scan.
3. **These facts are recorded:**

   | Fact | Read from | Citation |
   |---|---|---|
   | A client without a secret can use the token endpoint | `token_endpoint_auth_methods_supported` | RFC 8414 §2 |
   | Refresh tokens | `grant_types_supported` | RFC 8414 §2 |
   | Token revocation | `revocation_endpoint` | RFC 8414 §2 |
   | Access without a user (client credentials) | `grant_types_supported`, `token_endpoint_auth_methods_supported`, `token_endpoint_auth_signing_alg_values_supported` | MCP OAuth Client Credentials › Server Metadata Requirements |
   | Access brokered by a company's identity provider | `authorization_grant_profiles_supported` | MCP Enterprise-Managed Authorization › For MCP Authorization Servers |
   | Tokens bound to a key, at the authorization server | `dpop_signing_alg_values_supported` | RFC 9449 §5.1 |
   | Tokens bound to a key, at the MCP server | `dpop_signing_alg_values_supported`, `dpop_bound_access_tokens_required` | RFC 9728 §2 |
   | Tokens in the address of a request | `bearer_methods_supported` | RFC 9728 §2 |
   | Links to documentation, policy and terms | `resource_documentation`, `resource_policy_uri`, `resource_tos_uri` | RFC 9728 §2 |
   | Server Card | the card | MCP Server Cards › Hosted Server Card Location |
   | AI catalogue | the catalogue | MCP Server Cards › Well-Known URI |

4. **An absent field is "not stated".** The page adds what the standard assumes in that case, where it
   assumes something. A field whose value has another form than the standard gives it is named as such
   and not read. Nothing a field says is tested, so the page words an answer as "Declared" or "Declared
   as not offered", never as "Yes" or "No", and says so above the tables. A document the scan looked for
   itself is "Found" or "Not found".
5. **Every authorization server is read**, up to five per MCP server, each with its own facts. The
   requirement cells still judge the first. No listed server names more than one today, so a rule for
   judging several would have nothing to be tested on; the run summary says when one appears.
6. **Every listed server is scanned**, also one that needs no sign-in or an API key. Only facts are
   recorded for those. Their requirement cells stay as they are.
7. **The scan says how the server signs clients in**, when it can tell:

   | What the scan saw | Class |
   |---|---|
   | resource metadata, or a 401 that points to it | OAuth |
   | 200 without credentials, no 401, and not a web page | no authentication |
   | anything else | unknown, with what was seen |

   A person's statement in the server file stands. Where there is none, or it says unknown, the site
   shows what the scan saw, marked as such, and a server that turns out to need no sign-in is not
   judged for the OAuth it does not use. A new server can therefore be listed without a statement. The
   run summary names a statement that the scan contradicts, and nothing else. An API key cannot be told from a bare
   401, so that class is only ever written by a person.
8. **A record is written only when something changed**, compared with the scanner's last one.
   - The first record of a server is always written, like its first observations.
   - A failure on the way (spec 027) is not a change. What could not be reached counts as before. When
     a document that was known before could not be reached, nothing is written, so it is not lost, and
     the run summary says so.
   - Metadata that could not be reached is asked for once more at the end of the run, like today. A
     Server Card or a catalogue is not: a server may do without them.
   - Lists are stored sorted, because their order has no meaning.
9. **Records are append-only** and merge the way observations do (spec 027).

## What is requested in addition

Two unauthenticated `GET` requests on the host of the MCP server, and the metadata of each further
authorization server:

- `<endpoint>/server-card`, the address MCP reserves for a Server Card. Only for streamable HTTP
  servers, because it is defined for those.
- `/.well-known/ai-catalog.json` on the same host.

That is at most 13 requests instead of 11, and up to four more for each further authorization server.

Constitution III allows this as public metadata. Both documents exist to be read by clients that have
never met the server: the Server Card specification calls them "publicly accessible by design", and
asks clients to try the catalogue's address when they look for servers on a domain. Neither carries a
credential or a protocol message. `robots.txt` applies to both (spec 028).

Limits, stated on the scanner page: a catalogue on the vendor's main domain is not looked for, and a
card that only the catalogue knows is not followed.

## Out of scope

- Anything that needs a protocol message: versions, capabilities, `tools/list`. That is spec 024.
- A matrix or filter of facts. Worth deciding when there is data to look at.
- Client credentials as a requirement. The extension is opt-in, and a server claims it in
  `server/discover`, which this scan does not send. The metadata alone shows that the grant is
  offered, not that it is meant for MCP. The fact says what the extension would miss.

## Acceptance criteria

1. The validator rejects a fact with a dangling citation, a record for a server that does not exist, a
   field outside the list, a card or catalogue on another host than the scanned address, and an
   authorization server that the record's resource metadata does not name.
2. A test server with two authorization servers gets the facts of both, and its requirement cells do
   not change.
3. A server without sign-in gets a record and no observation.
4. A second scan with the same answers writes nothing; nor does one where a request fails on the way.
5. For servers already scanned, no requirement cell is written again because of this change.
6. The server page shows the facts with citation, source and date, and reads fully without JavaScript.
7. The job merges a pull request that adds records, also one with more than 100 files: the first run
   writes one for every server.
