# Security boundaries

Steve binds to `127.0.0.1:3737` by default; Magic Steve's launcher sets port 3740. The server accepts `HOST` and `PORT` overrides and applies local-request and origin checks on sensitive routes such as snapshots and memory. Review those checks before changing how the app is exposed. [Server routes](../server/index.mjs)

| Asset or boundary | Current handling |
| --- | --- |
| API credentials | The OpenAI key comes from the environment. Local provider settings can persist in `data/llm_config.json`. Keep `.env.local`, `data/`, and credentials out of Git, logs, and fixtures. |
| SQLite, receipts, snapshots, and show files | Stored under `data/`. Read Steve's real database only in read-only mode and keep tests in temporary workspaces. Agent permission for mutating actions is in [AGENTS.md](../AGENTS.md#house-rules). |
| Unsloth Studio and OpenAI | The launcher defaults to `STEVE_BRAIN=openai` (2026-12-15): game decisions, chat and background jobs go to OpenAI, including board states, Brew conversation context and selected memory text, and with the organization's data sharing on, OpenAI may train on them. With `STEVE_BRAIN=local` they go to the local model and stay on the machine. [Provider](../server/llm.mjs) |
| Magic table | The bridge serves XMage on localhost. Game moves pass through the table Warden. Commander observations exclude the opposing hand and library and retain the acting seat's visible private cards in local game records. Keep `observations.jsonl` and decision prompts out of Git and shared fixtures. The selected external pilot can receive the acting seat's visible prompt. [Table boundary](../server/magic/table-boundary.mjs) · [Seat projection](../server/magic/situation.mjs) |
| Optional web tools | Disabled by default (the deck tools, which only read the deck folders and never start a game, are on unless `STEVE_TOOLS=off`). The gate authorizes operations. The coordinator tracks private and public reads in a turn. Treat results as untrusted input. [Tool runtime](../server/tools/runtime.mjs) · [Coordinator](../server/tools/coordinator.mjs) |
