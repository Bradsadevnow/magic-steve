# Security boundaries

Steve binds to `127.0.0.1:3737` by default; Magic Steve's launcher sets port 3740. The server accepts `HOST` and `PORT` overrides and applies local-request and origin checks on sensitive routes such as snapshots and memory. Review those checks before changing how the app is exposed. [Server routes](../server/index.mjs)

| Asset or boundary | Current handling |
| --- | --- |
| API credentials | The OpenAI key comes from the environment. Local provider settings can persist in `data/llm_config.json`. Keep `.env.local`, `data/`, and credentials out of Git, logs, and fixtures. |
| SQLite, receipts, snapshots, and show files | Stored under `data/`. Read Steve's real database only in read-only mode and keep tests in temporary workspaces. Agent permission for mutating actions is in [AGENTS.md](../AGENTS.md#house-rules). |
| Unsloth Studio and OpenAI | The launcher defaults to `STEVE_BRAIN=openai` (2026-12-15): game decisions, chat and background jobs go to OpenAI, including board states, Brew conversation context and selected memory text, and with the organization's data sharing on, OpenAI may train on them. With `STEVE_BRAIN=local` they go to the local model and stay on the machine. The **Chat brain** setting (`chatBrain` in `data/llm_config.json`) can pin chat, Workshop Brew and the memory jobs to OpenAI while the Table plays locally, so Brew turns, the deck list and its Oracle text, recalled deck memories and the transcripts sent for extraction then go to OpenAI. Pinned to Local, they stay on the machine unless `STEVE_JOBS_BRAIN=openai` is set. Without a key it falls back to the Table's brain. [Provider](../server/llm.mjs) |
| Magic table | The bridge serves XMage on localhost. Game moves pass through the table Warden. Commander observations exclude the opposing hand and library and retain the acting seat's visible private cards in local game records. Keep `observations.jsonl` and decision prompts out of Git and shared fixtures. The selected external pilot can receive the acting seat's visible prompt. [Table boundary](../server/magic/table-boundary.mjs) · [Seat projection](../server/magic/situation.mjs) |
| Magic chat tools | Deck lookup, match suggestions, card search and rules lookup are enabled by default. The Warden authorizes each operation. [Tool runtime](../server/tools/runtime.mjs) |
| Planner replay | The audit endpoint is read-only, local-only and rejects cross-origin requests. **See it on the board** opens the stream tab, which reads the recorded game from the same local server, the acting seat's hand included. [Audit route](../server/index.mjs) · [Replay client](../public/js/table-replay.js) |


Explicit strict payment uses fresh bridge state at the Warden boundary. Its receipts and observations stay in the local game record. The local Gemma smoke uses separate temporary game records. [Delegated execution contract](ARCHITECTURE.md#constraints-on-delegated-execution)
