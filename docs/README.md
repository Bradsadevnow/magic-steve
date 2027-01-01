# Documentation map

Give each fact one home. Use current documents to describe the checkout, and append to records that explain how it got there.

| Document | Owns |
| --- | --- |
| [README](../README.md) | Purpose, quick start, and public entry points |
| [Features](../FEATURES.md) | What the operator can do in the cockpit |
| [Magic table](MAGIC.md) | Running Steve against XMage, the decision loop, game records |
| [Episode files](EPISODES.md) | The format of a finished game's story file, as a contract for other programs |
| [Agents at the table](AGENT-SEAT.md) | Dealing and playing a game as an agent, and the sheet for the other seat |
| [Agent instructions](../AGENTS.md) | Standing rules, maintainer preferences, and approval boundaries |
| [Roadmap](../ROADMAP.md) | Tracked work and status across Steve's fork |
| [Commander learning roadmap](COMMANDER-ROADMAP.md) | Commander milestones, comparison protocol, and verification checkpoints |
| [Modern metagame manifest](MODERN-METAGAME.md) | Seeded 2026 Modern metagame archetypes, provenance, and XMage exclusions |
| [Handoff](HANDOFF.md) | Current work, last verified results, limits, and next steps |
| [Architecture](ARCHITECTURE.md) | Current system shape, code map, and contracts |
| [Decisions](DECISIONS.md) | Durable choices, their sources, and unresolved questions |
| [Testing](TESTING.md) | How to verify a change and what the checks cover |
| [Security](SECURITY.md) | Sensitive assets and runtime trust boundaries |
| [Project notes](../notes/README.md) | Original handoffs, design notes, observations, and measurements |

## Update triggers

| When this changes | Update |
| --- | --- |
| How someone starts or uses Steve | README or Features, where the reader starts |
| Interface, component, data flow, or runtime contract | Architecture |
| Consequential choice, reversal, or unresolved question | Decisions |
| Suite, fixture, command, or verification limit | Testing |
| Data exposure, credentials, or trust boundary | Security |
| Authority, standing preference, or working rule | Agent instructions |
| Agreed scope or status | Roadmap, keeping existing IDs stable |
| Material current state or context a later session needs | Handoff |

## Evidence

- Cite the code, test, decision, or dated observation behind a consequential claim. Identify the checkout and environment when they affect the result.
- Separate a source observation, a test result, and a live run. Carry earlier results with their date and scope. Record unresolved contradictions where a reader would rely on the claim.
- Keep the current handoff under about 80 lines and at most 10 session entries. Move older entries to `docs/archive/` when needed and keep IDs intact. The existing dated notes stay at their original paths.
- Run `python3 tools/check_docs.py` to check structure and local references. Read the linked evidence to check factual claims.
