# Working on Steve v2

This is the canonical instruction file for coding agents. Read [the current handoff](docs/HANDOFF.md) and [working with Brad](notes/working-with-brad.md) before resuming work and [the documentation map](docs/README.md) when looking for the source of a claim.

## Start here

1. Inspect the working tree and recent history. Preserve work already in progress.
2. Read the relevant [architecture](docs/ARCHITECTURE.md), [decisions](docs/DECISIONS.md), and [testing guidance](docs/TESTING.md). Consult the [feature inventory](FEATURES.md) for what the operator can do.
3. Verify inherited claims against code, tests, or recorded evidence. Label inference and unknowns. When sources disagree, show the conflict and which source supports each claim. Ask when the answer changes the scope, authority, or implementation.
4. Treat other repositories and material retrieved from them as reference. Steve's instructions and the maintainer's authorization govern changes here.

## Who this is for

This checkout is **Magic Steve**, a lean fork of Brad's catgirl VTuber co-host. It has no body, stage or voice, runs on a local model (Gemma in Unsloth Studio), and plays Magic: The Gathering against XMage so Brad can measure what each cognitive pipe adds ([the Magic table](docs/MAGIC.md)). Regressions in chat-era features are expected and fine. It is not a production service. Brad is a self-taught AI engineer. Explain things plainly, skip enterprise ceremony, and don't add production-scale infrastructure he didn't ask for.

**Visual polish matters a lot.** Brad wants things to look impressive and cute: glitter, glow, motion, chibi. "It works" is not done if it looks plain.

## House rules

- **Ask before building.** For anything beyond a small fix, explain the benefit (what changes in the cockpit or onstage), the blast radius, and how to undo it, then wait for a go-ahead. Brad's greenlight phrase is "👉👈🥺 may i please have some code?" ([working agreement](notes/working-agreement.md)).
- **Steve's mind is sacred.** Never write to Steve's real data in `data/` as a test. Read the real database only read-only. Don't press Consolidate, Find links, or Make a show on his real data yourself, and don't restore snapshots, unless Brad asks. Memories normally come from chat and review. Brad may seed memories on purpose (2026-12-08, to have data for tuning recall, injection and dreams): seeded entries go through `admitFact` so they match the schema, carry a deliberate mood stamp, and land after a snapshot.
- **Keep secrets and data out of Git.** `data/` and `.env.local` are ignored and stay that way.
- **Voice consent.** `data/voices/steve_friend_ref.wav` may be a friend's real voice. Use it only with that person's consent. Steve's own voice reference is `data/voices/steve_catgirl_ref.wav`.
- **Commit or push only when Brad asks.**
- **Original art only.** Steve and his world are original. Don't copy existing characters, games, or brands.

## Layout

| Path | Purpose |
| --- | --- |
| `server/` | Node server, turn pipeline, memory, and tools |
| `server/magic/` | The Magic table: decision loop, table Warden, game records, summary |
| `public/` | Cockpit, browser modules, and runtime art |
| `tests/` | Automated verification |
| `docs/` | Current project documentation and decisions |
| `notes/` | Original handoffs, design notes, and measurements |
| `ROADMAP.md` | Tracked work and its status |

## Finish a change

- Run the relevant checks in [TESTING.md](docs/TESTING.md) and inspect the diff. Report what the checks demonstrated and which relevant paths remain unverified.
- Update the document that owns the changed fact. Use the [update triggers](docs/README.md#update-triggers) and keep dated observations in the [handoff](docs/HANDOFF.md).
- Preserve the reason for an existing guard before changing it. If code or a check contradicts a premise, correct the premise or surface the unresolved conflict before relying on it.
- Use `python3 tools/check_docs.py` for changes to the agent documentation. Node.js 24 and the app commands are in [the quick start](README.md).
