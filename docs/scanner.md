# The scanner

The scanner (roadmap 004, `specs/004-scanner/`; the discovery challenge check is roadmap 008,
`specs/008-discovery-challenge/`; the composable discovery strategies are roadmap 010,
`specs/010-discovery-strategies/`) automates what the MCP auth atlas did by hand: it reads the
public authorization metadata of every listed server, judges the passively observable
requirements of the current MCP Authorization revision, and writes the result as observations,
each with the URL it read as evidence. Beside them it records what each server declares, as a
[surface record](#what-a-server-declares) (spec 022). A contributor can also let it
[ask one server over MCP](#asking-over-mcp) (spec 024); the scheduled job does not do that yet. It is
the one piece of the project that contacts other servers, and it runs on its own in exactly one place: a
scheduled job on the project's own backend (Scaleway, EU region). Nothing on the site triggers a scan, and
the only output of a run is a pull request against this repository.

## What it reads, and never does

This is the passive scan. `--level anonymous` adds the questions [over MCP](#asking-over-mcp).

Before the first request to a host it reads that host's `robots.txt` and follows the rules that name
it ([below](#robotstxt)). For a server URL `https://h/p` it then fetches, with `GET` over HTTPS and no
credentials:

1. `https://h/.well-known/oauth-protected-resource/p` (RFC 9728, path-aware), then
   `https://h/.well-known/oauth-protected-resource` (root);
2. `https://h/p` itself, in a ladder of unauthenticated requests that stops at the first 401
   (`src/scanner/discovery.ts`): a `GET` with the `Accept` header an MCP client sends; then, only
   when the `GET` got a definite status other than 401 or a redirect off the host, a `POST` with
   an empty body and the JSON content type, which carries no JSON-RPC message (a streamable HTTP
   server may answer `GET` with 405 before authenticating, as the transport allows, and
   authenticates the `POST` like a client's first call). Only the status and the
   `WWW-Authenticate` header are read, and the body is cancelled before a byte of it is
   consumed. A `registration_endpoint` in the metadata says that registration is offered, not
   that it is open to any client; the atlas carries that distinction as a manual `partial`.
   A 401 with a `resource_metadata` parameter is the other discovery mechanism the
   specification allows (`mcp.prm.www-authenticate`); its `scope` parameter is the scope
   challenge (`mcp.rs.scope-challenge`); any other status on every step is `unknown`, never a
   failure. A failure to connect ends the ladder;
3. when step 1 found nothing and step 2 named a `resource_metadata` URL: that document, under
   the same rules as every other metadata URL (it is guarded like an issuer, so a non-public
   host or a plain-http pointer is refused and recorded);
4. for the first issuer in `authorization_servers`:
   `/.well-known/oauth-authorization-server<path>`, `/.well-known/openid-configuration<path>` and
   `<path>/.well-known/openid-configuration` (the three locations the MCP specification names);
5. for the facts alone (spec 022): the same three locations for each further issuer, at most five
   issuers in all; `https://h/p/server-card`, the address MCP reserves for a Server Card, when the
   server speaks streamable HTTP; and `https://h/.well-known/ai-catalog.json`. No check reads these
   answers. When the endpoint could not be reached in step 2, the last two are not asked for.

That is all a passive scan sends: at most 13 requests, three of them for `robots.txt`, and at most four more for each further
issuer; never with a token, never a body sent, never a protocol message, never an authorization flow.
A catalogue on the vendor's main domain is not looked for, and a card that only the catalogue knows is
not followed. `specs/022-passive-signals/spec.md` says why both are public metadata. The request to the endpoint reads what the specification requires
the server to tell every client without a token; `specs/008-discovery-challenge/spec.md` says
why that is still a passive scan under the constitution. Redirects are followed only to the same
host over HTTPS; only those of a `robots.txt` may lead to another host. URLs that are not
HTTPS, are longer than 2048 characters, carry credentials or a port, name an IP address or a local name, or resolve to a private
address are refused, whether they are a listed server's URL or an issuer found in metadata. The
`User-Agent` is `letsauth-scanner/<version> (+https://letsauth.eu/mcp/scanner/)`.

### robots.txt

The scanner follows every rule in a host's `robots.txt` that names `letsauth-scanner`, in the scheduled
job and when a contributor runs `pnpm scan`; there is no option to switch it off (spec 028,
`src/scanner/robots.ts`). A group for `*` does not stop it. That departs from RFC 9309, and
[the spec](../specs/028-robots-txt/spec.md#departure-from-rfc-9309) says why. Everything else, such as
which of two rules wins, is read as the RFC says.

The file is read once per host, and again for the second look at the end of a run. What a rule
disallows is not requested, nor followed to by a redirect, and a cell that needed it becomes `unknown`
with the rule in its evidence. Nothing else is judged in its place:

```
https://h/p — not requested (robots.txt: "Disallow: /p" for letsauth-scanner); the challenge was not read, nothing to judge
```

This replaces the status that stood there, because nobody checks it any more. A person can record
what the documentation says; that observation stands, as [the append rule](#running-it) says.

| `robots.txt` answers | The scanner |
|---|---|
| 2xx | follows the rules that name it, and scans everything else |
| 429, 5xx, timeout, no connection | requests nothing from this host, because a rule that names it may be there; tries again at the end of the run, and leaves known cells as last observed; the run summary names the host |
| anything else: 4xx, a TLS failure, a redirect it cannot or must not follow | scans as if there were no file |

A host whose `robots.txt` answers 5xx at every run is therefore never scanned. The summary's Notes
show it as `could not reach h (robots.txt: HTTP 500)`.

### Statuses

Every status is decided by the table in `specs/004-scanner/data-model.md` (the challenge row is
in `specs/008-discovery-challenge/data-model.md`). A document that could
not be fetched (timeout, connection, TLS, 429, 5xx, refused redirect) makes every check that depends
on it `unknown`; `unsupported` is written only when a document was fetched and the field is
absent or wrong. A server where a request failed on the way (no connection, a timeout, 429 or 5xx)
is scanned once more, one minute after the last server of the run; that is the only retry (spec
027). `partial` is written only when some but not all authorization server endpoints
use HTTPS.

## Strategies: how a cell is decided

A check is an ordered list of strategies (`src/scanner/strategies.ts`, the lists in
`src/scanner/checks.ts`). Each strategy reads one source the probe discovered and either decides
the cell or passes to the next; the last one always decides, usually `unknown` with the reason.
The report's JSON names the strategy that decided (`via`), and the evidence names its URL. For
example `mcp.prm.no-offline-access` reads, in order:

1. `scopes_supported` in the protected resource metadata (`prm.scopes`);
2. the `scope` parameter of the 401 challenge, when the metadata names no scopes
   (`challenge.scope`);
3. otherwise `unknown`, with the reason (`prm.silent`). RFC 8414 §2 allows the authorization
   server to omit supported scopes; its list cannot establish which scopes this resource requests.

Before metadata drives a check or issuer discovery, its required `resource` must be a valid
HTTPS identifier bound to its discovery route (RFC 9728 §3.3). Path metadata identifies the
endpoint path; root metadata identifies the origin; challenge metadata identifies the challenged
endpoint. An invalid candidate is retained as evidence while discovery tries the remaining
locations. Without a valid candidate, `mcp.prm` is unsupported and dependent metadata is not used.
Issuer matching is exact, including trailing slashes (RFC 8414 §3.3).

Adding a way to judge a requirement is adding a strategy to its list; adding a way to reach a
source is adding a step to the ladder in `discovery.ts`. Both are tables a reader can check
against the decision table in `specs/004-scanner/data-model.md`.

When every step of the endpoint ladder answers 404 or 410, or every step is a redirect the
scanner would not follow, the report carries an `endpointNote` and the run summary shows it in
the Notes column: the listed URL is probably stale (servers that retired an `/sse` path usually
answer at `/mcp`). The fix is to the server file, by pull request; nothing is written to the
observations for it.

The report also carries an `authSuggestion` (009): `oauth` when a 401 challenge named a
`resource_metadata` pointer or a protected resource metadata document was found by either route,
`none` when a step of the ladder was answered like a client without credentials (an event stream, or
JSON for the `POST`; a web page says nothing), otherwise null (a bare 401 settles
nothing: a bearer challenge may guard an API key as well as an OAuth token). The surface record
keeps it. Where the server file states no `auth` class, or `unknown`, the site shows what the scan saw,
and a server that turns out to need no sign-in is not judged. When the scan contradicts a stated class,
the run summary's Notes column says so. Like the stale-URL note, that is a hint for the maintainer,
fixed in the server file; the scanner never changes a statement.

## Asking over MCP

No document says which revisions a server speaks or who may see its tools. `pnpm scan <server> --level
anonymous` therefore runs the passive scan and then asks the server itself, as every client does when it
connects. [The spec](../specs/024-anonymous-probe/spec.md) gives the reasons and says why this is allowed;
[the plan](../specs/024-anonymous-probe/plan.md#decision-table) has the decision table. It asks, in order and
only as far as needed:

1. `server/discover`;
2. `tools/list`, up to five pages, and the first page once more to compare the order;
3. for a server that does not know these: `initialize`, `notifications/initialized` and then `tools/list`;
4. `prompts/list` and `resources/list`, one page each, if the server says that it has them;
5. `subscriptions/listen` (on an earlier server a `GET`), if it says that it announces a changed tool list;
6. a `DELETE` of the session, if an earlier server opened one.

These methods are a closed list in `src/scanner/mcp-steps.ts`, and the channel refuses every other one, so the
scanner cannot call a tool, fetch a prompt or read a resource. It sends no credentials. A server that asks for a
sign-in gets three requests, no server more than 14, one after the other. After a failure on the way it asks
once more at the end of the run, like the passive scan, but not after a 429: that ends the probe of this server
for the run. A `robots.txt` rule for the endpoint ends it too; a rule for its path alone keeps the metadata scan.

Two kinds of result come from it, both with the method `active-scan`:

- **A surface record** of its own kind in `data/surfaces/<server>.yaml`: what the server declares, who may read
  which list, and each tool by name, hints and digest. Descriptions, schemas, instructions and error messages
  are neither stored nor printed.
- **Observations** for the eight requirements of the core protocol. One is written only where something could be
  judged, or where something judged before no longer can. They stay out of the matrix, the ledger and the
  summary until the signed-in scan (roadmap 025).

"Asks for a sign-in" is a 401, or a 403 with a `WWW-Authenticate` header. A bare 403 often comes from a filter
against bots, so it is `unknown`.

`src/scanner/mcp-channel.ts` sends and reads, `mcp-conversation.ts` decides what to ask next, `mcp-checks.ts`
and `mcp-tools.ts` judge, `mcp-record.ts` keeps. Tests run against a local server
(`tests/fixtures/mcp-server.ts`), never a real one.

## What a server declares

Most of what the metadata says is neither right nor wrong: whether a server offers refresh tokens, lets
an app without a secret connect, or has a Server Card. Such a *fact* has no status and is never counted
(`docs/data-model.md` › Fact). It says what the server declares, not that it is true: a listed grant may
be meant for the vendor's other APIs, and a listed revocation endpoint may not work. Testing that needs
a signed-in scan (roadmap 025). The scanner does not answer the facts either. It copies the fields they need into
a surface record in `data/surfaces/<server>.yaml`, and the site works out the answers
(`src/lib/facts.ts`), so a better reading needs no new scan.

- Only the fields in `src/schema/surface.ts` are copied, each in a narrow form. A value of another form
  is named in `malformed`. Descriptions and other free text are not copied: they are a third party's
  words in a public repository.
- A record is written when the server has none, or when something in it is new. A failure on the way is
  never new: what could not be reached counts as before, and when it was known before, nothing is
  written. The summary then says `surface record not renewed`.
- Every listed server gets one, also a server without OAuth, which gets no observations.

To record another field, add it to `declaredFields` and the next run writes it. To ask another question,
add the fact to `data/facts.yaml` and its reader to `src/lib/facts.ts`; a test holds the two together.

## Running it

```sh
pnpm scan https://mcp.example.com/mcp     # a report in the terminal, nothing written
pnpm scan notion                          # a listed server by id
pnpm scan notion --write                  # append what the scheduled run would
pnpm scan --all --write --summary out.md  # what the scheduled job runs
pnpm scan notion --json                   # the report as JSON (contracts/report.md)
pnpm scan notion --level anonymous        # then ask the server over MCP as well
```

`--level anonymous` takes one server; together with `--all` it is refused. With `--write` it also appends what
[the questions over MCP](#asking-over-mcp) found.

`--write` appends only what the append rule says. The scanner compares with its own last
observation of a cell, never with a person's: it writes when it has none, when its last one came
from a version with older checks, or when the status or the evidence differ from what it sees now.
A cell that rests on a request that failed on the way shows no change of the server: it is `unknown`
for that reason, or judged from the next source in line. It is written only when the scanner has no
observation of it, or when it was judged from the very document the last one was. Otherwise the cell
keeps its last status and date, and the summary names the host and the error code.
A newer `manual` or `vendor-claim` observation therefore stands until the scanner sees something
new; when such an observation disagrees with the scan (Figma advertises a registration endpoint
that only admits allowlisted client names, recorded by hand as `partial`), the run summary names
the cell as "held by hand" instead of writing over it. Nothing is edited;
`pnpm check:append-only` passes by construction. A contributor who runs `--write` opens a pull
request with the result like any other data change.

## The weekly job

A Scaleway Serverless Job runs `pnpm scan:nightly` (`scripts/scan-nightly.ts`; the name is from when
it ran every night) each Monday at 03:17 Central European time, from the image `Dockerfile` builds.
Why once a week: from 2026-10-17 to 2026-12-31 the nightly runs saw 23 changes between two known
statuses, on 14 different nights. Replayed at other intervals, those changes show up:

| Interval | Later, on average | At most | Never |
|---|---|---|---|
| a week | 3 days | 6 days | 1, which lasted two days |
| 30 days | 13 days | 29 days | 2 |

So `observedAt` says when the scanner first saw a status, up to a week after it changed. *Run job* in
the Scaleway console starts a run at any time, for example after a check has changed or to merge a
pull request that just missed its run.

One run:

1. goes through the open scanner pull requests (a `scanner/` branch of this repository against
   `main`), oldest first, and merges each one that is ready (see
   [How a scanner pull request merges](#how-a-scanner-pull-request-merges));
2. shallow-clones `main` with the job's GitHub token, installs dependencies and lays the
   observations and surface records of the pull requests still open over the clone, so the append
   rules compare with pending evidence as well as with `main` (spec 018);
3. runs `pnpm scan --all --write --summary scan-summary.md` over every listed server that is not
   withdrawn and has an HTTP transport (a server that fails does not stop the run);
4. takes the entries of *held* pull requests back out, so each file is `main`'s text, then the
   entries of the *stuck* ones, then what this scan appended;
5. runs `pnpm validate:data` and `pnpm check:append-only`; a failure aborts the run and nothing
   is pushed;
6. when the scan appended nothing, logs "nothing to append" (or "nothing new beyond main and N open
   scanner pull requests") and stops: a run that saw nothing new opens no pull request, unless
   it replaces a stuck one that conflicts, or several stuck ones;
7. otherwise commits to a new branch `scanner/<date>-<hhmm>` (UTC), pushes it, and opens one pull
   request `Scanner: <date> <hh:mm> UTC` whose description is the run summary (per server the
   scan summary, the cells appended, the checks that could not be judged and what is new in its
   surface record) and names the
   earlier pull requests it replaces or was compared with; then it closes the ones it replaces;
8. waits for CI and the review of that pull request, up to 15 minutes, and merges it when both
   passed. If they are not done by then, the next run merges it in step 1.

The token never appears in a command line, a remote URL or a log: git reads the auth header from
`GIT_CONFIG_*` environment variables, pnpm and the scanner run without it, every child process's
output is captured rather than inherited, and everything the job prints passes through a redactor
that removes the token, its basic-auth form and the App's private key. If a credential ever does
reach a log or a chat, revoke it on GitHub (the App's private key, or the personal token) and
replace the secret in Scaleway.

The pull request is opened by the scanner's own identity, so CI runs on it like on any other.
Nothing is merged without review and passing CI. `specs/004-scanner/contracts/job.md` is the
contract.

### How a scanner pull request merges

The job merges it itself (`src/scanner/merge.ts`, spec 027), because a merge by a GitHub
workflow's own token would not start the deployment. For each pull request it logs one of:

| Verdict | When | What happens |
|---|---|---|
| merge | The scanner's App opened it, it only adds observations and surface records, CI passed, and the agentic review or a maintainer approved its last commit | Squash-merged |
| stuck | It conflicts with `main`, CI failed or never started, or nothing approved it because the review did not run | The next pull request carries its observations, and it is closed |
| held | The review or a person did not approve, or it contains anything else | Left alone until a maintainer merges or closes it |
| wait | CI or the review still runs | The job asks again for 15 minutes, then at the next run |

An approval counts only from the agentic review or from an owner, member or collaborator, because
on a public repository anyone can submit one. An objection counts from anyone.

**To stop a scanner pull request from merging**, submit a review with *Request changes* or
*Comment*, or convert it to a draft. **To stop all merging**, pause the job in Scaleway.

**When none merges**, read the job's log: each open pull request has a line `#N: left open: <reason>`.
For `no review approved it (the agentic review: failure)`, open the failed *Scanner review* run on
the Actions tab. A 401 means that the secret `ANTHROPIC_API_KEY` is no longer valid: replace it,
then use *Re-run failed jobs* on that run. The next scanner run merges the pull request; start one by hand
rather than wait a week. For
`listing workflow runs: HTTP 403`, give the scanner's App the permission *Actions: Read-only*; a public
repository should not need it.

**Environment of the job**: `SCANNER_REPO` (`letsauthlab/letsauth`), `SCANNER_BASE` (`main`), and
the scanner's credentials, which live in the job definition on Scaleway, never in the image or
the repository:

- **GitHub App (preferred)**: `SCANNER_APP_ID` and the secret `SCANNER_APP_PRIVATE_KEY`. Each run
  signs a JWT with the key and exchanges it for an installation token valid for one hour, limited
  to this repository and to *Contents: write* and *Pull requests: write*. Commits and pull
  requests show up as `<app-slug>[bot]`.
- **Personal token (fallback)**: the secret `SCANNER_TOKEN`, a fine-grained token for this
  repository with the same two permissions. Used only when no App is configured.

### The scanner's GitHub App

Set up once, by the owner:

1. The `letsauthlab` organisation → Settings → Developer settings → GitHub Apps → New GitHub App
   (`https://github.com/organizations/letsauthlab/settings/apps/new`). Name it, for example,
   `letsauth-scanner` (the name becomes the bot's name). Homepage: `https://letsauth.eu/mcp/scanner/`.
   Untick *Webhook → Active*. Repository permissions: *Contents: Read and write*, *Pull requests:
   Read and write* (*Metadata: Read-only* is added automatically); nothing else. *Where can this
   GitHub App be installed?* Only on this account (the organisation).
2. On the App's page note the *App ID*, then *Generate a private key*; a `.pem` file downloads.
3. *Install App* → only `letsauthlab/letsauth`.
4. In the Scaleway job definition set `SCANNER_APP_ID` to the App ID and the secret
   `SCANNER_APP_PRIVATE_KEY` to the `.pem` contents (as is, with `\n` escapes, or
   base64-encoded on one line: all three are accepted).
5. Run the job once by hand; its log starts with `authenticated as GitHub App <slug>[bot]`. Then
   delete `SCANNER_TOKEN` from the job and revoke that personal token on GitHub.

To rotate, generate a new private key on the App's page, replace the secret, delete the old key.

**The agentic review.** `.github/workflows/scanner-review.md` is a GitHub Agentic Workflow
(gh-aw, spec 018), compiled by `gh aw compile` to `scanner-review.lock.yml`; edit the Markdown,
recompile with the version the lock's first line names, commit both. It runs on every scanner pull request (opened by
`letsauth-scanner[bot]` from a `scanner/` branch, touching `data/observations/` or `data/surfaces/`). A
shell step first fails the run when the pull request changes anything else or removes a line. The agent
then checks each appended observation against the decision table and the evidence format, and each
surface record against its own evidence (CI validates the form of its values), and submits
one review: *Approve* when every entry holds, *Comment* with line comments when one does not. It
names cells that moved from supported to unsupported or unknown in either case. It never requests
changes and never merges, and it has no web access: it does not open the evidence URLs, because
the scan never runs on GitHub. With passing CI its approval is enough for the job to merge
the pull request.

The reviewer is Claude Opus 5.6 at medium effort; gh-aw's check of its output for injected
instructions runs on Claude Haiku 5.5. Both are set in the workflow's frontmatter (`engine` and
`safe-outputs.threat-detection`), so the repository variables `GH_AW_MODEL_*` have no effect. When
`gh aw compile` cannot look up the commit of its own action (the error `CTR-002: [action-pin]`), pass
the one the lock file already names: `--action-mode action --action-tag <sha>`.

Set up once, by the owner: the repository secret `ANTHROPIC_API_KEY` (the agent's engine), and
Settings → Actions → General → *Allow GitHub Actions to create and approve pull requests*, without
which the approving review is refused. The approval comes from `github-actions[bot]`, not from
the scanner's App, so GitHub's rule that an author cannot approve their own pull request does not
apply.

**Reviewing a scanner pull request** that is held. Open each evidence URL in the diff; it is the metadata
document that decided the status. `unknown` means the scanner could not tell (the evidence names
the failure, or the `robots.txt` rule), not that the feature is missing. A wrong status is never fixed by editing the
entry: fix the check in `src/scanner/checks.ts`, bump `SCANNER_VERSION` and `CHECKS_SINCE`, and the next
run re-observes every cell.

**When to bump the version** (`src/scanner/version.ts`): `SCANNER_VERSION` whenever the scanner requests,
judges or writes something else. When that is a check's logic or its evidence text (0.3.0: the endpoint
ladder, the scope challenge and the scope fallbacks), raise `CHECKS_SINCE` to the same version: the append
rule treats cells written by an older version as not yet measured, so the next run rewrites them all.
0.5.0 added the surface records and left the checks as they were, so `CHECKS_SINCE` stayed at 0.4.0 and no
cell was repeated. 0.6.0 added the questions over MCP, whose checks have a mark of their own: raise
`PROBE_CHECKS_SINCE` when one of those changes, and the passive cells stay as they are. A change that only alters the text for some cells may leave `CHECKS_SINCE` alone when the evidence comparison already re-observes exactly those cells: spec 018
sorted the values of `scopes_supported` and `code_challenge_methods_supported` in the evidence
(a server may return the same set in any order) without one.

## Deploying to Scaleway

The image reaches Scaleway only through `.github/workflows/scanner-deploy.yml`, which runs after
CI has passed on `main` for a commit that touches the scanner (`Dockerfile`, `src/scanner/`, the
scan scripts, the lockfile), never on a red commit, or by hand from the Actions tab. It builds the image, pushes it to the project's
Scaleway Container Registry as `letsauth-scanner:<commit>` and `:latest`, and points the job
definition at the new tag. The scan itself never runs on GitHub.

Set up once, by the owner:

1. Create a Scaleway project in an EU region (`fr-par` or `nl-ams`) and a Container Registry
   namespace in it. Create an API key for the project with permissions to push to the registry
   and to manage Serverless Jobs.
2. Create the Serverless Job definition (console: Serverless → Jobs → Create job definition, or
   `scw jobs definition create`; check `scw jobs definition create --help` for the exact option
   names of your CLI version):
   - image: `rg.<region>.scw.cloud/<namespace>/letsauth-scanner:latest` (the first deploy run
     pushes it; the definition can be created before or after that),
   - command: `pnpm scan:nightly`,
   - cron schedule: `17 3 * * 1`, time zone Europe/Berlin (Mondays at 03:17),
   - resources: 1 vCPU, 1 GB memory, timeout 30 minutes, no private network,
   - environment variables: `SCANNER_REPO=letsauthlab/letsauth`, `SCANNER_BASE=main`,
   - secrets: `SCANNER_APP_ID` and `SCANNER_APP_PRIVATE_KEY` (see "The scanner's GitHub App"), or
     the fallback `SCANNER_TOKEN`, as secret references (Secret Manager) or, where the
     definition offers no secret field, as environment variables.
3. In the repository's `production` environment, set the secrets `SCW_ACCESS_KEY`,
   `SCW_SECRET_KEY`, `SCW_DEFAULT_PROJECT_ID`, `SCW_DEFAULT_ORGANIZATION_ID` and the variables
   `SCW_REGION` (if not `fr-par`), `SCW_REGISTRY_NAMESPACE` and `SCW_JOB_DEFINITION_ID` (the id
   of the definition from step 2).
4. Run the "Scanner deploy" workflow once by hand. From then on every merge that touches the
   scanner redeploys, and the job's next run uses the new image. Start the job once from the
   console to get the first scanner pull request without waiting for Monday.

The workflow never creates or changes the job's schedule, resources or secret; it only moves
the image forward, so those settings stay where the owner put them.

## The summary

The scanner does not grade, score or rank. A report shows each check with its status, and a
summary that counts those statuses per requirement level (spec 017, which replaced the A–F grade
of 004 FR-008):

```
MUST    8 checks   supported 7, unsupported 1
SHOULD  4 checks   unsupported 3, unknown 1
MAY     2 checks   unsupported 2
```

The levels are never added up into one number, and nothing on the site sorts servers by a scan.
There is no report page of its own: the server page is where a scan shows. Its status panel
prints the counts and the date, the checks are rows of its feature tables (marked passive scan,
with the metadata each read), "What it declares" holds the facts, and "What the scanner asked" lists the
requests behind both. The
atlas matrix shows the cells themselves and a faint trace mark (a link named "scan") next to
each server name that opens that section. `/mcp/servers/<id>/scan/` forwards to the server page; `scan.json` stays.

`unknown` is counted as unknown, never as unsupported. A MUST the server may meet in either of
two ways counts as supported when either way is supported, and as unknown while the other way is
unknown. Protected resource metadata may be served at a well-known location or announced in the
`WWW-Authenticate` challenge; the scanner reads both, so a server that offers only the challenge
counts as meeting discovery, and the summary says in a sentence when a count differs from its
row. Deprecated requirements are counted under their own level. Servers whose `auth` class
(`docs/data-model.md` › Server, roadmap 009) is `api-key` or `none` have no counts and read
"No OAuth"; the class is an evidenced statement on the server file or, without one, what the scan saw.

## What there is not

There is no on-demand scanning. The site has no endpoint that accepts a URL, the scanner pages
ship no JavaScript, and no visitor can cause a request to any server. A server owner who wants
to see their server's scan asks for it to be listed; a contributor who wants fresh cells runs
`pnpm scan <id> --write` and opens a pull request.

## Opting out

A server owner who does not want their server scanned says so in its `robots.txt`:

```
User-agent: letsauth-scanner
Disallow: /
```

A rule for `*` is not enough; [robots.txt](#robotstxt) has the reason.

To take the server off the atlas as well, they withdraw it through the
[issue form](https://github.com/letsauthlab/letsauth/issues/new?template=observation.yml) ("withdraw
my server"); a withdrawn server is never contacted again. The scanner only ever reads what a
server publishes for every client, its metadata, its Server Card and catalogue, and the challenge it
sends to anyone without a token, and identifies itself in every request.

### Transport safety

Each HTTPS connection uses the public DNS addresses validated for that request, through a pinned
lookup. The original hostname remains the HTTP host and TLS identity. Redirects repeat validation;
no pooled connection can bypass it. HTTP 429 is uncertainty, not missing metadata, in every fetch
mode. Timeouts and connection errors while consuming a response body are recorded as errors so
discovery can continue to its next candidate.
