# Roadmap

The constitution holds the rules every feature follows. This roadmap is the part that changes:
what comes next, in what order, and why. Each feature gets its own spec under `specs/` when work
on it starts. Implemented features leave this list; their specs under `specs/` and the live site
describe them. Rows are in working order; numbers are only spec numbers. The research and the reasons
behind 022 to 026 are in [`research/2026-12-mcp-investigations.md`](research/2026-12-mcp-investigations.md).

| # | Feature | Why this order | Status |
|---|---|---|---|
| 022 | **Passive signals** | Extend the scan to what it already downloads but does not record: machine access, revocation, sender-constrained tokens, every authorization server instead of the first, and the servers without auth that are skipped today. | In progress ([spec](../specs/022-passive-signals/spec.md)): built; done once the first weekly run has recorded every listed server |
| 023 | **Core MCP in the model** | The atlas models only MCP authorization. Add the core specification and a dated record of what a server offers (versions, capabilities, tools), so facts that are neither right nor wrong have a place. | In progress ([spec](../specs/023-core-mcp-model/spec.md)): built |
| 024 | **Anonymous probe** | Ask each server, without credentials, what any client may ask: versions, capabilities, whether `tools/list` is public, tool metadata, and whether `listChanged` is honoured. Never calls a tool. Adds more servers that are open or mix open and signed-in access, since only four of today's list are. Its spec justifies the requests against constitution III. | Planned |
| 025 | **Signed-in scan** | A contributor signs in with a test account, through CIMD where possible, DCR where not, and custom credentials where neither is offered. Shows what 28 of the listed servers hide from anonymous clients. Vendor terms are read first. | Planned |
| 026 | **Unattended signed-in scan** | Only if 025 shows that repeating it by hand is not enough, because it means keeping long-lived tokens. | Undecided |
| 020 | **Agentic correctness and completeness checks** | More rows and columns mean more cells that can be wrong, stale or missing. Extend the agentic review from 018 so agents check that each observation's evidence still says what the cell claims, that each citation resolves, which server and feature pairs have no observation yet, and which listed endpoints or revisions have moved. Agents propose by pull request and never merge; a maintainer reviews every change. Only the scanner's own observations merge without one (027). | Planned |
| 021 | **Talks and presentations from the observations** | The dataset now holds dated observations across many servers and scanner runs. Turn them into talks and slide decks on what the atlas shows: which requirements servers meet, where they diverge and how that changed over time. Each figure on a slide is built from a dated snapshot of the data and cites the observations behind it, so a claim in a talk traces back to a cell. | Planned |

Review after each feature: does it still pass the three honesty tests, and did it make the shared
model better or worse?
