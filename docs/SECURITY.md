# Security boundaries

Steve binds to `127.0.0.1:3737` by default; Magic Steve's launcher sets port 3740. The server accepts `HOST` and `PORT` overrides and applies local-request and origin checks on sensitive routes such as snapshots and Dreams. Review those checks before changing how the app is exposed. [Server routes](../server/index.mjs)

| Asset or boundary | Current handling |
| --- | --- |
| API credentials | The OpenAI key comes from the environment. Local provider settings can persist in `data/llm_config.json`. Keep `.env.local`, `data/`, and credentials out of Git, logs, and fixtures. |
| SQLite, receipts, snapshots, and show files | Stored under `data/`. Read Steve's real database only in read-only mode and keep tests in temporary workspaces. Agent permission for mutating actions is in [AGENTS.md](../AGENTS.md#house-rules). |
| Unsloth Studio and OpenAI | With `STEVE_BRAIN=local`, chat and game decisions go to the local model and stay on the machine. OpenAI chat or jobs can send conversation context and selected memory text. Dream Theater image generation sends the assembled picture prompt. [Provider](../server/llm.mjs) · [Dream Theater](../server/dream-show.mjs) |
| Magic table | The bridge serves XMage on localhost only. Every game move passes the table's Warden boundary; concede is not permitted. Game records stay under `data/magic/`. [Table boundary](../server/magic/table-boundary.mjs) |
| Optional web tools | Disabled by default. The gate authorizes operations. The coordinator tracks private and public reads in a turn. Treat results as untrusted input. [Tool runtime](../server/tools/runtime.mjs) · [Coordinator](../server/tools/coordinator.mjs) |
