# Shared Data Model

This is the one model every letsauth.eu product reads and writes (Constitution, Principle I).
The normative version is the Zod schema that implements it; until that exists, this document is
the contract. Data lives as YAML under `data/`, one entity per file, and is validated at build
time.

```text
data/
├── specs/          # one file per spec (spec.yaml) with its revisions
├── features/       # one file per feature
├── facts.yaml      # questions about a server that have no right answer
├── relations.yaml  # edges between specs
├── servers/        # one file per public MCP server (or other agent endpoint)
├── observations/   # append-only, one file per server, a list of observations
├── surfaces/       # append-only, one file per server, a list of surface records
├── scenarios/      # explorer scenarios
└── vulnerabilities/
```

## Entities

### Spec

A standard, draft or protocol document family. Example: the MCP authorization specification,
OAuth 2.0 Token Exchange, draft-hardt-oauth-aauth-protocol.

| Field | Type | Notes |
|---|---|---|
| `id` | string | Stable kebab-case id, e.g. `mcp-authorization`, `rfc8693`, `aauth` |
| `name` | string | Display name |
| `body` | enum | `ietf-oauth`, `ietf-wimse`, `ietf-other`, `openid`, `mcp`, `a2a`, `vendor`, `eu`, `other` (CNCF, W3C and any body the list does not name) |
| `family` | enum | `protocol`, `profile`, `discovery`, `credential-format`, `regulation`, `guidance` (best current practice, architecture and threat-model documents that define no protocol) |
| `maturity` | enum | The publisher's status for the spec as a whole: `individual-draft`, `working-group-draft`, `candidate` (implementer's draft, last call), `published` (RFC, final specification, shipped revision), `in-force` (regulation), `expired`, `withdrawn`. Revision `status` keeps meaning which revision is shown by default. |
| `maturityNote` | string? | The publisher's own label, shown verbatim: "Proposed Standard", "Informational", "Implementer's Draft 2", "Regulation (EU) 2024/1183" |
| `summary` | string | One or two sentences |
| `url` | url | Canonical home |
| `revisions` | Revision[] | At least one; exactly one has `status: current` |

### Revision

A dated version of a spec. Features and citations point at revisions, never at bare specs.

| Field | Type | Notes |
|---|---|---|
| `id` | string | e.g. `2026-07-28`, `draft-09`, `rfc` |
| `date` | date | Publication date |
| `status` | enum | `draft`, `current`, `superseded`, `withdrawn`, `final` |
| `url` | url | Exact document for this revision |
| `pages` | map? | For a revision spread over several pages: the address of each by name. The first part of a cited `section` (`Caching › Cacheable Results`) is then one of these names, and the citation opens that page |
| `supersedes` | string? | Previous revision id |
| `changes` | string? | Implementer-facing summary of what changed and what breaks |

### Feature

A discrete, testable capability or requirement defined by a revision. Example: "Client ID
Metadata Documents", "RFC 9207 `iss` validation", "Resource indicators (RFC 8707)".

| Field | Type | Notes |
|---|---|---|
| `id` | string | e.g. `mcp.cimd`, `mcp.iss-validation`, `oauth.pkce-s256` |
| `name` | string | |
| `revisions` | list | One entry per revision that defines the feature: `{ spec, revision, section, level, levelNote? }`; `section` is the document's own heading or anchor; `level` is `MUST`, `SHOULD`, `MAY`, `DEPRECATED` or `REMOVED`. The first entry is the revision that introduced the feature. |
| `category` | enum | `discovery`, `registration`, `authorization`, `token`, `session`, `transport`, `delegation`, `consent`; for the core protocol `protocol` and `tools` |
| `description` | string | |
| `supersedes` | string? | Feature id this replaces (e.g. CIMD supersedes DCR as the default) |
| `observable` | enum | `passive`, `active`, `manual`: how support can be verified |
| `party` | enum | `mcp-server`, `authorization-server`, `client`: who the requirement is on |
| | | (`levelNote` lives inside each `revisions` entry) |

### Relation

An edge between two specs, for the standards atlas.

| Field | Type | Notes |
|---|---|---|
| `from`, `to` | spec id | |
| `type` | enum | `builds-on`, `profiles`, `competes-with`, `solves-same-problem-as`, `references`, `replaces` |
| `note` | string? | One line; required for `competes-with` and `solves-same-problem-as`, which are judgement calls |
| `source` | url? | Where the relation is stated |

Relations live in one list, `data/relations.yaml`. `competes-with` and `solves-same-problem-as`
are symmetric and are stored once per pair; the other types are directed from `from` to `to`.

### Server

A public MCP server (or, later, another agent endpoint) that the MCP Atlas tracks.

| Field | Type | Notes |
|---|---|---|
| `id` | string | kebab-case |
| `name` | string | |
| `vendor` | string? | |
| `url` | url | MCP endpoint |
| `homepage` | url? | |
| `transport` | enum | `streamable-http`, `sse`, `stdio-only` |
| `listed` | enum | `opt-in`, `public-directory`, `maintainer-added`: why it is in the atlas |
| `source` | url | Where the listing came from; required unless `opt-in` |
| `access` | Classification? | Who can connect: `public` (anyone; where an account is needed, anyone can create one by self-service), `closed` (an existing contract, a tenant an admin must enable, a sales process or a private beta stands in the way; a catalog of approved clients is not an obstacle to the person and stays in the evidence note), `unknown` |
| `auth` | Classification? | How the endpoint authenticates clients: `oauth` (an OAuth 2.x authorization through the server's authorization server), `api-key` (a static credential the user pastes into the client), `none` (it answers a client without credentials, also when a sign-in adds to what it offers), `unknown` |
| `withdrawn` | object? | `{ at, reason }`; a withdrawn server is excluded from pages and exports |
| `notes` | string? | |

A **Classification** is a dated, evidenced statement about the server as a whole, where an
observation is one about a feature: `{ class, method, evidence, observedAt, observedBy }`, with
`method` and `evidence` as on an observation. It is written by a person or recorded from a vendor
page and corrected in place by pull request; git keeps the history. A server without one is
rendered as a *derived* `unknown`, like a cell without an observation, never as a verdict. For
`auth` the newest surface record comes first: where the server file has no statement, or says
`unknown`, the atlas shows the class of that record, marked as the scanner's. The
atlas filters and groups by both classes. For a server whose stated `auth` is `api-key` or `none`
the scanner writes no observations, only surface records, and it reports in its run summary when what
an endpoint answered does not sit with the stated class. The scanner never writes a
classification.

### Observation

One dated statement that a server does or does not support a feature. Append-only; the newest
observation per `(server, feature)` is the current one, older ones are history.

| Field | Type | Notes |
|---|---|---|
| `server` | server id | |
| `feature` | feature id | |
| `status` | enum | `supported`, `partial`, `unsupported`, `unknown`, `not-applicable` |
| `method` | enum | `manual`, `vendor-claim`, `passive-scan`, `active-scan` |
| `observedAt` | datetime | |
| `observedBy` | string | handle or `scanner@<version>` |
| `evidence` | url or string | Metadata URL, doc link, or a short note |
| `revision` | ref | Spec revision the feature was judged against |

### Fact

A question about a server that has an answer but no right one, such as "can a client end its own
access?". A requirement is a Feature; a Fact is what no specification demands. It has no level and no
status, and is never counted in the matrix, the ledger or a scan summary. All facts are in one list,
`data/facts.yaml`, in the order the server page shows them.

| Field | Type | Notes |
|---|---|---|
| `id` | string | kebab-case, e.g. `refresh-tokens` |
| `name` | string | |
| `about` | string | What the answer means for someone who connects a client |
| `document` | enum | The document the answer is read from: `protected-resource` (RFC 9728), `authorization-server` (RFC 8414), `server-card`, `ai-catalog`; or `mcp`, what the server answered over the protocol |
| `fields` | string[] | The fields it is read from, all of them kept in a surface record; empty when the document itself is the answer |
| `cites` | Citation | The revision and section that define the fields |

The answer is not stored. It is worked out from the newest surface record (`src/lib/facts.ts`) as
*yes*, *no*, *not stated* or *not read*, so a better reading needs no new scan. Nothing a field says is
tested, so the page words *yes* as "Declared" and *no* as "Declared as not offered"; for a document,
which the scan looks for itself, as "Found" and "Not found". An answer that is more than a yes, such as
a revision or a number, is shown as it is.

### Surface record

What a server declared about itself on one day. Append-only. There are two kinds, told apart by `method`,
because they come from different scans on different days: `passive-scan` holds the server's public
metadata, `active-scan` what it answered over MCP. The newest record per `(server, view, method)` is the
current one, so neither kind hides the other. A new one is written only when something changed.

Both kinds have:

| Field | Type | Notes |
|---|---|---|
| `server` | server id | |
| `view` | enum | Who was asking: `anonymous`, a client without credentials |
| `endpoint` | url | The address scanned, which is the server's `url` on that day |
| `method` | enum | `passive-scan` or `active-scan` |
| `observedAt` | datetime | |
| `observedBy` | string | handle or `scanner@<version>` |

The metadata (`passive-scan`) adds:

| Field | Type | Notes |
|---|---|---|
| `auth` | object | `{ class, evidence }`: how the server signs clients in, as far as this scan can tell; `class` as on a Server |
| `documents` | Document[] | At least one; each document the scan looked for, found or not |

A **Document** is `{ kind, issuer?, url, answer, declares?, malformed? }`. `kind` is a Fact's
`document`. An `authorization-server` carries the `issuer` the resource metadata names, and there is
one for each that was read. `url` is where the document was read, or the last place it was looked for;
`answer` is the server's answer in the words of an observation's evidence (`HTTP 200`, `HTTP 404`).
`declares` is there only when the document was found. It holds the values of a fixed list of fields
(`declaredFields` in `src/schema/surface.ts`) under the names the standards give them, sets sorted.
A field that is missing is absent from the document. A field whose value has another form than the
standard gives it is named in `malformed` and not copied.

The answers over MCP (`active-scan`) add:

| Field | Type | Notes |
|---|---|---|
| `requests` | list | At least one `{ method, answer }`, one per MCP method sent: `tools/list`, `HTTP 401`. Where a method was sent more than once, the answer that decided |
| `declares` | object? | What the server says about itself in `server/discover` or `initialize`, under the specification's names: `supportedVersions`, `protocolVersion`, `capabilities` (`tools`, `resources`, `prompts`, `completions`, `logging`, `tasks`, and the ids of its `extensions`). Of its `instructions` only the length, `instructionsLength`. Missing when it did not introduce itself |
| `malformed` | string[]? | As on a Document |
| `lists` | object? | `tools`, `resources` and `prompts`, each `{ access }`: `open` (with `count`, `pages` and `bytes`, and `more: true` when the list goes on after the pages that were read), `empty` (a valid list without entries), `sign-in` (a 401, or a 403 with a `WWW-Authenticate` header), `unknown` (anything else, a bare 403 included) |
| `tools` | Tool[]? | The tools of an open list, sorted by name |
| `toolsLeftOut` | number? | Tools of that list that are not in `tools`, because their name has another form than the specification recommends or is used twice |

A **Tool** is `{ name, digest, title?, icons?, outputSchema?, annotations? }`. `digest` is the first 16
hexadecimal digits of a SHA-256 over its definition and says that the tool changed. `title`, `icons` and
`outputSchema` are `true` when the tool has one. `annotations` holds the vendor's four hints
(`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) as sent.

The values come from a third party and are shown as text. Descriptions, titles, schemas and other free
text are not recorded.

### Scenario

A Delegation Chain Explorer scenario: actors, steps, tokens at each hop, attack toggles. One
file per scenario under `data/scenarios/`; the explorer renders the diagram, the step list and
the token views from this one definition.

| Field | Type | Notes |
|---|---|---|
| `id` | string | kebab-case, equals the file name |
| `title` | string | |
| `summary` | string | One or two sentences |
| `actors` | Actor[] | At least two; `{ id, kind, name }` with `kind` one of `user`, `agent`, `mcp-client`, `mcp-server`, `authorization-server`, `resource`, `idp`; the order is the diagram's lane order |
| `features` | feature id[] | Features the scenario exercises |
| `steps` | Step[] | At least one, ids unique within the scenario |
| `toggles` | Toggle[] | May be empty, ids unique within the scenario |

A **Step** is `{ id, from, to, message, note?, cites, token? }`: `from` and `to` are actor ids
(equal for a self-message such as a server validating a token), `message` is one line, `note` a
sentence or two of context, `cites` a Citation, `token` the TokenView the message carries.

A **Citation** is `{ spec, revision, section }`: a revision reference plus the document's own
heading or anchor. Every step and every toggle carries one.

A **TokenView** is a decoded token: `{ name, header?, claims, note? }`, with `header` and
`claims` as maps of claim name to value (string, number, boolean, list of strings, or a nested
map for `act`). The marks on claims that changed since the previous hop are derived by the
explorer, never stored.

A **Toggle** is `{ id, name, kind, summary, cites, replaces, violates?, vulnerability? }`: `kind`
is `attack` or `misconfiguration`; `replaces` maps a step id of this scenario to the list of
steps that take its place (an empty list removes the step); `violates` lists the feature ids the
toggle defeats, so the explorer can point at the atlas; `vulnerability` names a replay.

### Vulnerability

A published vulnerability or incident in how an agent system was authorized, written from its
advisory or the vendor's notice. Breach Anatomy renders one page per entry.

| Field | Type | Notes |
|---|---|---|
| `id` | string | CVE id (`cve-2025-4144`) or advisory slug |
| `title` | string | What failed, in one line |
| `class` | enum | `confused-deputy`, `token-passthrough`, `audience-missing`, `scope-accumulation`, `consent-bypass`, `issuer-confusion`, `redirect-uri`, `pkce-bypass`, `untrusted-metadata`, `tenant-isolation`, `token-theft`, `other` |
| `summary` | string | What failed and which control would have stopped it, in the atlas vocabulary; nothing beyond what the advisory states |
| `disclosed` | date | Date of the public advisory or notice the entry is written from |
| `fixed` | string? | The fixed version or the remediation, as the advisory states it |
| `affects` | string[] | Products, versions or servers; at least one |
| `features` | feature id[] | Requirements whose absence or misuse caused it; may be empty when the atlas has none, and the page says so |
| `scenario` | scenario id? | The scenario whose toggle replays it; that toggle names this id back (rule 8) |
| `sources` | url[] | At least one; the advisory first |

## Rules

1. Ids are stable. Renaming an id is a migration with a redirect.
2. Every `cites` or `revisions[]` reference must resolve to a revision that exists in `data/specs`,
   and where that revision has `pages`, to one of them. The build fails otherwise. A scenario's actors, features, toggled steps and vulnerabilities
   must resolve the same way: a step names a declared actor, a toggle replaces a step that exists,
   and ids stay unique across the chain a toggle produces.
3. Observations and surface records are never edited or deleted, only appended. Corrections are new
   entries.
4. `unknown` is written explicitly and rendered as unknown, never as unsupported.
5. A feature's `level` belongs to the revision that defines it. When a new revision changes the
   level (for example DCR moving to `DEPRECATED`), a new entry is appended to that feature's
   `revisions` list; the id stays the same, and the revision diff is derived from the list.
6. A spec is never deleted. A withdrawn or expired document keeps its file with `maturity`
   set to `withdrawn` or `expired`; a withdrawn spec leaves the map and the export's `specs`
   list but keeps its page, its relations and its history.
7. A relation names two existing, distinct specs. `(from, to, type)` is unique, and for the
   symmetric types `(to, from, type)` counts as the same relation. `competes-with` and
   `solves-same-problem-as` carry a `note`. The directed dependency types (`builds-on`,
   `profiles`, `replaces`) form no cycle, because the standards map lays specs out along them.
8. A vulnerability's `scenario` and a toggle's `vulnerability` point at each other: the scenario
   has a toggle naming the vulnerability, and that vulnerability names the scenario. A replay is
   never a dangling link in either direction.
9. A surface record is consistent in itself: its authorization servers are named in its resource
   metadata and were read on the issuer's host, and its Server Card and catalogue were looked for on
   the endpoint's host. Its lists were asked for, and its tools are as many as its tool list counts. It
   is not compared with today's server file, whose address may have moved.
10. The matrix, the ledger and the scan summary cover MCP Authorization. A requirement of the core
   protocol has its page, and a server page shows it once it was observed there.

## Examples

```yaml
# data/specs/mcp-authorization.yaml
id: mcp-authorization
name: MCP Authorization
body: mcp
family: profile
maturity: published
maturityNote: Specification revision 2026-07-28
summary: OAuth 2.1 profile for MCP clients obtaining access to MCP servers.
url: https://modelcontextprotocol.io/specification/
revisions:
  - id: "2025-11-25"
    date: 2025-11-25
    status: superseded
    url: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
  - id: "2026-07-28"
    date: 2026-07-28
    status: current
    supersedes: "2025-11-25"
    url: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization
    changes: >
      Deprecates Dynamic Client Registration in favour of Client ID Metadata Documents,
      requires RFC 9207 iss validation, keys stored credentials by issuer, removes sessions.
```

```yaml
# data/features/mcp.cimd.yaml
id: mcp.cimd
name: Client ID Metadata Documents
revisions:
  - { spec: mcp-authorization, revision: "2025-11-25", section: "Client Registration", level: SHOULD }
  - { spec: mcp-authorization, revision: "2026-07-28", section: "Client Registration › Client ID Metadata Documents", level: SHOULD }
category: registration
observable: passive
description: >
  Clients identify themselves with a URL that serves their metadata instead of registering
  dynamically. Preferred over Dynamic Client Registration from this revision on.
supersedes: mcp.dcr
```

```yaml
# data/servers/example-mcp.yaml (the two classes)
access:
  class: public
  method: manual
  evidence: "https://example.com/docs/mcp — any account can connect; sign-up is self-service"
  observedAt: 2026-10-17T00:00:00Z
  observedBy: jbspeakr
auth:
  class: oauth
  method: manual
  evidence: "https://example.com/docs/mcp — the client is sent through the OAuth sign-in"
  observedAt: 2026-10-17T00:00:00Z
  observedBy: jbspeakr
```

```yaml
# data/observations/example-mcp.yaml
- server: example-mcp
  feature: mcp.cimd
  status: unknown
  method: manual
  observedAt: 2026-10-13T00:00:00Z
  observedBy: jbspeakr
  evidence: "No public statement; passive scan not yet run."
  revision: { spec: mcp-authorization, revision: "2026-07-28" }
```

```yaml
# data/surfaces/example-mcp.yaml
- server: example-mcp
  view: anonymous
  endpoint: https://mcp.example.com/mcp
  method: passive-scan
  observedAt: 2027-01-04T02:17:00Z
  observedBy: scanner@0.5.0
  auth:
    class: oauth
    evidence: "https://mcp.example.com/mcp — HTTP 401; WWW-Authenticate names resource metadata"
  documents:
    - kind: protected-resource
      url: https://mcp.example.com/.well-known/oauth-protected-resource/mcp
      answer: HTTP 200
      declares:
        authorization_servers: [https://auth.example.com]
        bearer_methods_supported: [header]
    - kind: authorization-server
      issuer: https://auth.example.com
      url: https://auth.example.com/.well-known/oauth-authorization-server
      answer: HTTP 200
      declares:
        grant_types_supported: [authorization_code, refresh_token]
        token_endpoint_auth_methods_supported: [none]
    - kind: server-card
      url: https://mcp.example.com/mcp/server-card
      answer: HTTP 404
- server: example-mcp
  view: anonymous
  endpoint: https://mcp.example.com/mcp
  method: active-scan
  observedAt: 2027-02-01T02:17:00Z
  observedBy: scanner@0.6.0
  requests:
    - { method: server/discover, answer: HTTP 200 }
    - { method: tools/list, answer: HTTP 200 }
  declares:
    supportedVersions: ["2025-11-25", "2026-07-28"]
    capabilities: { tools: { listChanged: true } }
    instructionsLength: 840
  lists:
    tools: { access: open, count: 2, pages: 1, bytes: 1526 }
  tools:
    - { name: delete_page, digest: 0123456789abcdef, annotations: { destructiveHint: true } }
    - { name: search, digest: fedcba9876543210, outputSchema: true, annotations: { readOnlyHint: true } }
```
