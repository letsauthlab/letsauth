# Improving the MCP investigations, December 2026

A review of how the atlas collects MCP findings today, research on what else is worth measuring,
and a plan for an active scanner. Written 2026-12-31.

**Update, later the same day.** The pipeline repair of step 0 is specified in
[`specs/027-scanner-merge`](../../specs/027-scanner-merge/spec.md), and the maintainer took
[five of the eight decisions](#decisions). [The plan](#plan) shows the status of each step. The
review below describes the state of that morning.

No MCP server was contacted for this document. The figures come from `data/`, from the 23 open
scanner pull requests, from the MCP specification source and from published studies; the
[sources](#sources) are at the end.

## Summary

1. **Repair the pipeline first.** No scanner pull request has merged since 2026-11-12, the agentic
   review fails to authenticate, and nearly a third of the waiting entries record our own
   connection errors. More checks on top of that means more unread pull requests.
2. **The current data cannot say whether `tools/list` is public.** The scanner sends an empty
   `POST` with no JSON-RPC method, and it skips servers with `auth: none`. A public dataset answers
   it for 32 of the 52 listed servers: 4 list their tools to anyone, 28 answer 401.
3. **An anonymous probe is cheap and settles the question for every server that permits it.** It
   also yields protocol versions, capabilities, `listChanged` and tool metadata where the list is
   open.
4. **The signed-in view is the gap to fill.** Several large anonymous censuses exist. None of the
   ones found measured what a server offers after sign-in.
5. **CIMD and DCR remove the client-registration step, not the sign-in.** Each provider still needs
   an account and one human consent. That, and vendor terms, set the pace, not code.
6. **Some vendor terms forbid this use.** Zoom's API terms, which name MCP, prohibit monitoring
   functionality and benchmarking. Terms have to be read per provider before signing in.

Order of work: pipeline, unused fields in documents already fetched, the data model, the anonymous
probe, the signed-in scan with CIMD, DCR and custom credentials, and only then a decision on
unattended signed-in scans.

## Review of the current approach

What works and should stay: every claim cites a revision and section, observations are append-only
with evidence, `unknown` is never shown as failure, requests are pinned and guarded against private
addresses, and a run makes at most 8 requests per server.

| Finding | Evidence | Consequence |
|---|---|---|
| Scanner results no longer reach the site | 23 scanner pull requests open since 2026-11-13; the newest observation on `main` is from 2026-11-12 | The public atlas is seven weeks old. 30 cells would change, among them CIMD at ClickUp, PayPal and Ramp |
| The agentic review of those pull requests fails | The newest of nine failure issues ([letsauthlab/letsauth#142](https://github.com/letsauthlab/letsauth/issues/142)) reports HTTP 401, `authentication_failed`; every run since 2026-12-05 logs "Invalid API key" | The repository secret `ANTHROPIC_API_KEY` is no longer valid. Only the maintainer can replace it |
| Our own connection errors become observations | 42 of the 137 waiting entries, all for BigQuery; the four newest pull requests hold only BigQuery entries. The scanner's requests are not retried | Known cells flip to `unknown` and back, one pull request each time |
| Only the authorization spec is modelled | 29 features, all from `mcp-authorization`; the core specification is not in `data/specs/` | Capabilities, tools, transport and caching cannot be recorded |
| Servers without auth are skipped | AWS Knowledge, DeepWiki, Hugging Face, Microsoft Learn | The servers with public tools are the ones without data |
| Advertised is not accepted | `mcp.as.cimd` and `mcp.as.dcr` read metadata only. Vercel, Figma and Square document allowlists of clients or redirect hosts | A developer can read "CIMD supported" and still be refused |
| Fetched fields are thrown away | `grant_types_supported`, `token_endpoint_auth_methods_supported`, `revocation_endpoint`, `dpop_*` and others | Several checks are possible without one more request |
| Only the first authorization server is judged | `othersNotChecked` in the report | Multi-issuer servers are partly described |
| Stale endpoints | 10 servers are listed with the deprecated `sse` transport; Asana's `/sse` answers 410 | Checks run against addresses the vendor has left |
| `robots.txt` is not read | GitLab, Linear and Sentry disallow their MCP path for every agent (`User-agent: *`), according to the HISTOR dataset | See [rules](#rules-for-contacting-servers) |

Two citations should be corrected. `mcp.as.preregistration` puts a SHOULD on the authorization
server, but Client Registration › Pre-registration puts it on clients. `mcp.rs.bearer-header` rests
on text that mostly binds clients. In addition `data/specs/cimd.yaml` lists draft-02 as current;
draft-03 was published on 2026-11-02, while MCP 2026-07-28 still pins draft-00.

### Client registration across the 52 servers

From `main` with the waiting pull requests applied:

| Route | Servers | Which |
|---|---|---|
| CIMD, with DCR as well | 19 | Airtable, Amplitude, Apify, Atlassian, Canva, ClickUp, Fireflies, Granola, Linear, Neon, Notion, PayPal, PostHog, Postman, Ramp, Sentry, Stytch, Todoist, Vercel |
| DCR only | 19 | Attio, Buildkite, Calendly, Cloudflare, Cloudinary, Datadog, Figma, GitLab, Intercom, Miro, Mixpanel, Netlify, Prisma, Square, Stripe, Supabase, Webflow, Wix, Zapier |
| Neither | 5 | Box, GitHub, Google BigQuery, Slack, Zoom |
| Not known from metadata | 5 | Asana, HubSpot, monday.com, Plaid, Stack Overflow |
| No authorization | 4 | AWS Knowledge, DeepWiki, Hugging Face, Microsoft Learn |

So 38 servers advertise a route that needs no manual client setup, and up to 10 need custom
credentials. The vendor documentation already points to the answer for several of those: a developer
console app (Asana, Box, Slack, Zoom), a personal access token (GitHub), client credentials (Plaid).

## Is `tools/list` public?

The specification leaves it open. Authorization is optional, and the set of tools "MAY vary by the
authorization presented on the request" (Tools › Capabilities). An open list is therefore neither a
requirement nor a violation, and the atlas should report it as a fact.

HISTOR publishes, under CC BY 4.0, what every remote server in the official MCP registry returns to
an anonymous client. Matching its 2026-12-28 snapshot to our list by host gives:

| Anonymous `tools/list` | Servers | Which |
|---|---|---|
| Open | 4 | AWS Knowledge (5 tools), DeepWiki (3), Hugging Face (3), Microsoft Learn (3) |
| 401 | 28 | Airtable, Amplitude, Apify, Atlassian, Buildkite, Canva, Cloudflare, Cloudinary, Figma, Fireflies, GitHub, Miro, monday.com, Neon, Notion, PayPal, PostHog, Postman, Prisma, Stack Overflow, Stripe, Supabase, Todoist, Vercel, Webflow, Wix, Zapier, Zoom |
| Not read, `robots.txt` disallows it | 3 | GitLab, Linear, Sentry |
| Not in the registry under this host | 17 | Asana, Attio, Box, Calendly, ClickUp, Datadog, Google BigQuery, Granola, HubSpot, Intercom, Mixpanel, Netlify, Plaid, Ramp, Slack, Square, Stytch |

This is second-hand and has limits. Eight matches (Cloudinary, DeepWiki, monday.com, Notion, PayPal,
Webflow, Wix, Zapier) are for another path on the same host, usually `/mcp` where we list `/sse`.
The dataset also does not say whether the 401 came on connecting or on `tools/list` itself.

What it shows is still useful:

- **Every OAuth server that was read keeps its tool list closed.** Across the whole ecosystem the
  opposite holds: in November 2026 Spellwarden found 62% of 26,548 MCP hosts listing tools without
  sign-in. Commercial first-party servers behave differently from the registry average.
- **The middle case exists but is rare.** Agentbouncer counted 7.8% of 6,647 servers with an open
  list and gated calls. Claude's and OpenAI's connector documentation both describe this pattern
  ("lazy" or "mixed" authentication). None of our 28 does it.
- **Integrators have to connect first.** For these 28 vendors the server itself shows names, schemas
  and hints only after sign-in. Vendor documentation may describe the tools, but not in a form that
  can be compared or dated. A signed-in record would be new information.

### How to record it

One value per server and view, with the step at which access was refused:

| Value | Meaning |
|---|---|
| `open` | An anonymous client received at least one tool |
| `sign-in` | 401 or 403, on connecting or on `tools/list` (recorded which) |
| `empty` | An anonymous client received a valid list with no tools |
| `unknown` | Anything else, including disallowed by `robots.txt`, rate limited or a protocol error |

Comparing the anonymous with the signed-in view later adds a fourth fact: whether the open list is
the complete one.

## What else to measure

**Kind** separates the two things the model must keep apart. A *requirement* has a level in a
specification and becomes a feature with observations. A *fact* has no right answer and becomes part
of a dated description of the server.

### From documents already fetched: no new requests

| Dimension | Kind | Basis |
|---|---|---|
| Can a client without a secret use the token endpoint (`token_endpoint_auth_methods_supported` has `none`) | fact | RFC 8414 §2; decides whether a public CIMD client can work |
| Refresh tokens offered (`grant_types_supported`) | fact | RFC 8414 §2 |
| Revocation endpoint | fact | RFC 8414 §2, RFC 7009 |
| Machine access: client credentials extension | requirement, if claimed | MCP extension OAuth Client Credentials › Server Metadata Requirements |
| Enterprise-managed authorization: `urn:ietf:params:oauth:grant-profile:id-jag` in `authorization_grant_profiles_supported` | fact | MCP extension Enterprise-Managed Authorization |
| Sender-constrained tokens: `dpop_signing_alg_values_supported`, `dpop_bound_access_tokens_required` | fact | RFC 9449 §5.1, RFC 9728 §2 |
| Tokens accepted in the query string (`bearer_methods_supported` has `query`) | fact | RFC 9728 §2 |
| Links to documentation, policy and terms in the resource metadata | fact | RFC 9728 §2 |
| All authorization servers, not only the first | — | RFC 9728 §2 |

One extra passive request each would read the Server Card at `<endpoint>/server-card` and the
catalogue at `/.well-known/ai-catalog.json`. Server Cards leave tool lists out on purpose, so they do
not replace the probe.

### Protocol and capabilities: anonymous probe, signed-in where gated

Sections refer to MCP 2026-07-28.

| Dimension | Kind | Basis |
|---|---|---|
| `server/discover` implemented | MUST | Discovery |
| Protocol versions offered; modern, legacy or both | fact | Versioning and Compatibility › Protocol Version Negotiation |
| Capabilities declared: tools, prompts, resources, completions, logging (deprecated) | fact | Discovery › Response |
| `tools.listChanged`, `prompts.listChanged`, `resources.listChanged`, `resources.subscribe` | see below | Tools › Capabilities, List Changed Notification |
| Extensions declared (Tasks, Apps, client credentials, …) | fact | Versioning and Compatibility › Extension Negotiation |
| Cache hints `ttlMs` and `cacheScope` present and valid | MUST | Caching › Cacheable Results, Cacheable Model |
| Same `cacheScope` on every page of one list | MUST | Caching › Interaction with Pagination |
| Deterministic tool order | SHOULD | Tools › Capabilities; needs a second list request |
| Server instructions: present, length | fact | Discovery › Response |
| Counts of prompts, resources and resource templates | fact | Prompts, Resources |

### Tool metadata

| Dimension | Kind | Basis |
|---|---|---|
| Number of tools, and size of the list in bytes and estimated tokens | fact | The four open lists run from about 380 to 4,370 estimated tokens for 3 to 5 tools |
| Name rules: length, characters, uniqueness | SHOULD | Tools › Tool › Tool Names |
| Valid `inputSchema` | MUST | Tools › Tool |
| Share of tools with `outputSchema`, title, icons | fact | Tools › Tool |
| Hints: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` | fact | Tools › Tool; the vendor's claim, never verified by us |
| Per-tool auth or scope hints | fact | Vendor extension today (`securitySchemes`); no final MCP proposal |
| Valid `x-mcp-header` parameters | MUST | Streamable HTTP › Custom Headers from Tool Parameters |
| Digest per tool, so changes are dated | fact | 36.5% of hosts changed their list within four weeks (HISTOR, October 2026) |

### `listChanged`: declared is not delivered

The flag alone says little. The official TypeScript and Go SDKs set `listChanged: true` by default,
so it often reflects the SDK rather than a decision. No study found reports how many servers declare
it, let alone honour it.

Revision 2026-07-28 allows a cheap check without waiting for a change:

1. Read the declared capability.
2. Open `subscriptions/listen` asking for `toolsListChanged`, `promptsListChanged` and
   `resourcesListChanged`.
3. Read the first message. The server MUST send `notifications/subscriptions/acknowledged`, which
   lists the types it agreed to honour (Subscriptions › Acknowledgment). Close the stream.

| Result | Status |
|---|---|
| Declared and acknowledged | `supported` |
| Declared, but not acknowledged | `partial` |
| Declared by a legacy server whose `GET` stream answers 405 | `partial`: there is no channel to deliver it on |
| Declared by a legacy server that opens the stream | `unknown`, with the declaration in the evidence |

With a digest per run, the atlas can later state something stronger: the list changed between two
runs while the server had declared that it announces changes.

### Behind sign-in

| Dimension | Existing feature |
|---|---|
| CIMD client accepted, not only advertised | new; separate from `mcp.as.cimd` |
| DCR accepts an ordinary client; which restrictions apply | new; separate from `mcp.as.dcr` |
| `iss` present in the authorization response | complements `mcp.as.iss-param` |
| Refresh tokens rotate | `mcp.as.refresh-rotation` |
| Missing scope answers 403 with `insufficient_scope` | `mcp.rs.insufficient-scope`; only where a list method needs a scope |
| Signed-in tool list, and whether it depends on scopes | new |

Acceptance needs its own feature ids. If an active finding were written to `mcp.as.cimd`, the next
change seen by the passive scan, or the next scanner version, would replace it with "advertised".

### Not planned for third-party servers

Audience validation, token passthrough, consent bypass, `Origin` validation and any other negative
test need crafted requests or tokens issued for someone else. They stay `manual`, run by the owner of
the server.

## Active scanner

### Levels

| Level | Sends | Who starts it | Servers |
|---|---|---|---|
| `passive` | What runs today | Weekly job or contributor | All with OAuth |
| `anonymous` | MCP requests without credentials | Weekly job or contributor | All, unless `robots.txt` or an opt-out says no |
| `signed-in` | The same list requests with a token for a test account | Contributor only, one server at a time | Those whose terms allow it |

One command keeps the rule that only `pnpm scan` contacts servers:
`pnpm scan <server> --level anonymous`. `--all` is refused with `signed-in`.

### Anonymous probe

1. Read `robots.txt`; stop if a rule that names our agent disallows the path. Whether a rule for `*`
   counts here is open (decision 8).
2. `server/discover` with the 2026-07-28 headers. If the answer is not a modern result or a
   recognised modern error, fall back to `initialize` (Versioning and Compatibility › Backward
   Compatibility).
3. `tools/list`, then `prompts/list`, `resources/list` and `resources/templates/list` for declared
   capabilities. At most five pages each.
4. A second `tools/list` for the order check, and `subscriptions/listen` or the legacy `GET` stream
   for `listChanged`.
5. End a legacy session with `DELETE`.

It stops at the first 401, so 28 of the listed servers should cost one to three requests. It never
calls `tools/call`, `prompts/get` or `resources/read`. Agentbouncer detects gated calls by calling a
tool that does not exist; that is still a tool call to someone else's server and is not copied here.

### Signed-in scan: CIMD, then DCR, then custom credentials

```text
authorization server metadata
 ├─ CIMD advertised ───────► hosted letsauth client ──► accepted ──► sign in
 │                                └─ refused: record it, try the next route
 ├─ registration endpoint ─► register, or reuse ours for this issuer ──► sign in
 │                                └─ refused: record it, try the next route
 └─ custom credential configured? ─► use it
                                  └─ none: stop with "needs credentials" and what to create
```

A refused route is a finding and is recorded before the next one is tried. The specification puts
pre-registered clients first (Client Registration); the order here gives the same result, because a
custom credential is configured only where the other two do not work. `--route` forces one.

**CIMD.** The site serves one static document at a permanent address. The address is the client's
identity, so it must never move or redirect.

```json
{
  "client_id": "https://letsauth.eu/oauth/mcp-scan.json",
  "client_name": "letsauth.eu MCP scan",
  "client_uri": "https://letsauth.eu/mcp/scanner/",
  "redirect_uris": ["http://127.0.0.1:8765/callback"],
  "application_type": "native",
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none"
}
```

A test checks that `client_id` equals the deployed address, and that the host answers 200 with a JSON
content type. Because the client is public and redirects to loopback, anyone can present the same
`client_id`; the consent screen proves nothing about who runs the scan. An unattended client would
need its own document with `private_key_jwt`.

**DCR.** One client per issuer, registered once and reused, with `application_type: native`. If the
response has a `registration_client_uri`, a `forget` command deletes the client (RFC 7592);
otherwise the tool prints its name for manual removal. DCR is never used by a scheduled job.

**Custom credentials.** What a provider needs is public and lives in the repository. The secret never
does.

```yaml
# data/servers/box.yaml: public
connect:
  route: oauth-client # cimd | dcr | oauth-client | client-credentials | header
  issuer: https://api.box.com
  docs: https://developer.box.com/guides/box-mcp/remote/
  terms: { class: unread } # allowed | ask | prohibited | unread
```

```yaml
# ~/.config/letsauth/credentials.yaml: private, on the contributor's machine
box:
  type: oauth-client
  issuer: https://api.box.com
  client_id: abc123
  client_secret: env:LETSAUTH_BOX_SECRET # or file:/path, readable by the owner only
github:
  type: header
  origin: https://api.githubcopilot.com
  header: Authorization
  scheme: Bearer
  value: env:LETSAUTH_GITHUB_TOKEN
```

- Literal secrets are rejected; only `env:` and `file:` references are accepted.
- An OAuth credential is bound to its issuer (Client Registration › Authorization Server Binding),
  a header to its exact origin. Neither follows a redirect.
- Values are redacted from every log, report and error, and a test proves it with canary values.
- Tokens stay in memory. The run ends by revoking them where the server offers it.

**Pull request 43** ([letsauthlab/letsauth#43](https://github.com/letsauthlab/letsauth/pull/43)) already has much of this: loopback callback, PKCE,
state and issuer checks, pinned transport, redaction and tests. Its branch conflicts with `main`, its
spec number is taken, it speaks only revision 2025-11-25, and it allows `tools/call`. Recommendation:
take its OAuth, transport and redaction code with their tests into the new spec, keep its negative
recipes for servers the operator owns, and close it.

## Rules for contacting servers

1. **Never call a tool.** Only discovery and list methods. Enforced by an allowlist in the transport,
   not by convention.
2. **Say who we are.** Keep the user agent with its link, and add `/.well-known/probing.txt`
   (RFC 9511) and an opt-out that covers all levels.
3. **Respect `robots.txt` in scheduled runs.** A refusal is recorded as `unknown` with that reason.
   Decided: the existing passive scan follows it too, but only rules that name our scanner (spec 028).
4. **Read the terms before signing in**, record the date and class in the server file, and skip
   `prohibited`. Read for this document, and not legal advice:

   | Vendor | What the terms say | Suggested class |
   |---|---|---|
   | Zoom | API terms (2026-12-01) cover MCP and prohibit use "to monitor the availability, performance, or functionality" and "benchmarking" (2.7.8) | prohibited without permission |
   | Slack | Developer Program Agreement restricts its developer services the same way without prior written consent | ask |
   | Figma | Acceptable Use Policy (2026-12-07) covers MCP and restricts scanning for "limitations" and systematic collection, unless permitted in writing | ask |
   | Atlassian | Customer Agreement 2.4 allows published assessments that can be replicated, but not of free or beta products | allowed on a paid plan, if replicable |

5. **Use test accounts that hold no real data**, with the narrowest scopes that list tools.
6. **Treat tool text as untrusted input.** Descriptions can carry prompt injection. They must not
   reach the agentic reviewer as instructions, and the site renders them as plain text.
7. **Publish facts, not copies.** Names, hints, counts, sizes and digests go into the repository.
   Full descriptions and schemas do not: the rights stay with the vendor, and they are the part that
   can carry an injection. Decided: this holds for open lists too.

Constitution III already allows requests beyond public metadata when a spec justifies them and a
contributor or the scheduled job starts them. That covers the anonymous probe. Decided: before the
signed-in level, III is amended to state rules 1, 4 and 5 as law, rather than leaving them to one
spec.

## Changes to the data model

Constitution I asks for the model change first, in its own pull request.

- **Specs.** Add the core MCP specification (revisions 2025-11-25 and 2026-07-28), the client
  credentials extension, RFC 7009 and RFC 7592. Enterprise-managed authorization is already there.
- **Features.** Add the categories `protocol` and `tools`, and a feature for each requirement above.
- **Surface records.** Facts have no level, so forcing them into `supported` or `unsupported` would
  invent a judgement. Add `data/surfaces/<server>.yaml`, append-only like observations and written
  only when the content changed:

  ```yaml
  - observedAt: 2027-01-12T02:20:00Z
    observedBy: scanner@0.5.0
    method: active-scan
    view: anonymous # or signed-in, with the scopes
    versions: ["2025-11-25"]
    capabilities: { tools: { listChanged: true } }
    toolsList: { access: open, pages: 1, bytes: 1526 }
    tools:
      - { name: read_wiki_structure, readOnly: null, outputSchema: true, digest: sha256-… }
  ```

- **Server file.** Add `connect` as above.
- **Append rule.** A request that failed on the way is tried once more, and the failure never
  replaces a known status with `unknown` (spec 027).

## Plan

Each step is one spec and leaves the site working. Later steps depend on earlier ones.

| Step | Spec | Contents | Done when | Status on 2027-01-01 |
|---|---|---|---| --- |
| 0 | 027 for the pipeline, 028 for `robots.txt`, none for the corrections | Merge the 23 scanner pull requests and let later ones merge on their own; renew the reviewer's credential; retry failed requests and change the append rule; follow `robots.txt` in the passive scan; correct the two citations, the CIMD draft and the stale endpoints; delete the stray `undefined/` folder | `main` holds this week's observations, and a run without changes opens no pull request | Pipeline and `robots.txt`: done. Open: a new `ANTHROPIC_API_KEY`, without which no scanner pull request merges by itself, and the corrections |
| 1 | 022 Passive signals | The unused metadata fields, all issuers, Server Card and catalogue; include `auth: none` servers | Every listed server has a scan, with at most two more requests, plus the metadata of further issuers | Built ([spec](../../specs/022-passive-signals/spec.md)); the first records come with the next weekly run |
| 2 | 023 Core MCP and surface records | The model changes above and the pages that show them | The validator accepts a hand-written surface record and the server page renders it | Built ([spec](../../specs/023-core-mcp-model/spec.md), which also settles the shape of the record) |
| 3 | 024 Anonymous probe | Probe, `robots.txt`, `probing.txt`, weekly job, `listChanged`, tool metadata | All 52 servers have a `tools/list` value or a stated reason for `unknown` | The command for contributors is built and eleven open or mixed servers are added ([spec](../../specs/024-anonymous-probe/spec.md)); the weekly job follows |
| 4 | 025 Signed-in scan | Hosted CIMD client, DCR, custom credentials, terms field, code from pull request 43 | One server per route is recorded: CIMD, DCR, own OAuth client, header | Not started |
| 5 | 026 Unattended signed-in scan | Stored tokens or client credentials in an EU secret store | Decided after step 4; may be dropped | Undecided |

**Step 3 needs more servers.** With today's list it would describe the tools of four. Add open and
mixed-access first-party servers in the same step, chosen as before from public directories.

**Step 4 grows server by server.** Start with a fixture authorization server in the test suite, then
a server the maintainer runs, then first-party servers with CIMD, self-service accounts and terms that
allow it. Box, GitHub, BigQuery, Slack and Zoom come last, since they need custom credentials and two
of them restrict the use.

**Step 5 is where the risk is.** Long-lived tokens for many vendors in one place are a target, and
refresh tokens break without notice. A contributor repeating step 4 every quarter may be enough.

### Risks

| Risk | Answer |
|---|---|
| Vendor objects | Opt-out within one run, contact in `probing.txt`, terms read first |
| Account suspended | Test accounts only, no scheduled sign-in |
| Secret leaks through evidence or logs | References only, redaction with canary tests, a secret check on each data pull request |
| More data than one person can review | Surface records written only on change; step 0 first |
| Tool lists differ by plan, role or region | Record the view and scopes; never present one account's list as the vendor's full list |

### Decisions

Taken by the maintainer on 2026-12-31:

1. The existing passive scan follows `robots.txt`. Narrowed the same day to rules that name our
   scanner: the rules for everyone at GitLab, Linear and Sentry are not aimed at it (spec 028).
2. Only names, hints and digests of tools are published, no description text.
3. Constitution III is amended for the signed-in level before spec 025.
4. The passive scan runs once a week. Replayed on ten weeks of nightly runs, a week shows a change three
   days later on average, a month 13 days later ([numbers](../scanner.md#the-weekly-job)).
5. The atlas grows by chosen first-party servers, not by the whole MCP registry. Of its roughly 80,000
   remote servers only about 22% asked HISTOR to sign in, many entries repeat one endpoint, and nobody
   could review the evidence. The registry and HISTOR serve to find candidates and to quote figures.

Open:

6. Close pull request 43 after taking its code? Recommended: yes.
7. Ask Zoom, Slack and Figma for written permission to scan them signed in? Recommended: not before the
   first signed-in results of others exist to show. The anonymous probe includes them (spec 024).
8. Does a `robots.txt` rule for everyone stop the anonymous probe and the signed-in scan? To be decided
   in specs 024 and 025; for the passive scan it does not.

## Sources

Specification: MCP 2026-07-28 ([tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools),
[discovery](https://modelcontextprotocol.io/specification/2026-07-28/server/discover),
[subscriptions](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions),
[caching](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/caching),
[client registration](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration)),
[CIMD draft-03](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document-03),
[RFC 7592](https://www.rfc-editor.org/rfc/rfc7592.html),
[RFC 9511](https://www.rfc-editor.org/rfc/rfc9511.html),
[RFC 9728](https://www.rfc-editor.org/rfc/rfc9728.html).

Measurements, none verified by us:

- Artamokhov, A. (2026), HISTOR, snapshot 2026-12-28, CC BY 4.0:
  [dataset](https://huggingface.co/datasets/alexar76/histor-mcp-tool-definitions),
  [DOI](https://doi.org/10.5281/zenodo.23512759),
  [change rate](https://modelmarket.dev/blog/45-of-remote-mcp-servers-changed-their-tool-definitions-in-four-weeks-the-log-is-now-a-dataset/).
- [Spellwarden, November 2026](https://spellwarden.ai/research/mcp-server-security-2026-11): open
  lists, CIMD and DCR counts; states that it did not sign in.
- [Agentbouncer, December 2026](https://agentbouncer.io/en/blog/mcp-registry-security-report-2026-remote-servers-oauth):
  open list with gated calls.
- [Protogrid, October 2026](https://protogrid.dev/reports/state-of-mcp-servers-october-2026): protocol
  versions and token cost of tool lists.
- [Serverdex](https://serverdex.io/articles/mcp-server-primitives): capabilities declared, without
  `listChanged`.

Vendor documentation and terms:
[Claude, lazy authentication](https://claude.com/docs/connectors/building/lazy-authentication),
[Zoom API terms](https://www.zoom.com/en/trust/legal/zoom-api-license-and-tou/),
[Slack Developer Program Agreement](https://slack.com/terms-of-service/slack-developer-program),
[Figma Acceptable Use Policy](https://www.figma.com/legal/aup/),
[Atlassian Customer Agreement](https://www.atlassian.com/legal/atlassian-customer-agreement).
Per-server setup pages are in the [October documentation pass](2026-10-docs-pass.md).
