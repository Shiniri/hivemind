# hivemind

A self-evolving memory system for AI agents - shared if wanted and separated if needed.

## Architecture

- Standalone service, harness-agnostic.
- Interface: MCP server over HTTP. Memory guidance goes into MCP `instructions`, built per connection after auth.
  - Budget ≤ ~2,000 chars (OpenClaw cap; Claude Code 4,096). Keep the tool list small (OpenClaw defers tools above ~8 KB of schemas).
- Storage: Postgres + pgvector, with RLS per agent.
- Auth: one bearer token per agent; identity comes only from the credential, never from tool args. One user per agent.
- Roles per agent: private-read, private-write, shared-read, shared-write. Private = private to that agent.
- Models: consolidation LLM and embeddings, each set via env vars (base URL, key, model), any OpenAI-compatible API.

## Features

- Typed memory items: fact, preference, person, event, skill.
- `instructions` contents:
  - Protocol: search memory when the user assumes prior knowledge or before a distinct task. If nothing is found, say so and ask.
  - Save new info with the save tool. The agent picks private/shared per item, within its roles.
  - Ends with the preference core.
- Importance (non-preferences): rises with recalls (every search hit counts), decays otherwise.
- Preferences: no decay or reranking. Consolidation puts general ones into the core; specific ones stay out and are found by search. Core over budget → consolidator reshuffles.
- Consolidation: fixed schedule, RLS-bypassing role. Dedupe and drop stale/unimportant items.
  - Private + shared duplicate → keep the shared item, score = max + small bump, no private text copied over.
  - Private memories never become shared.
- Manual consolidate (MCP prompt): agent saves the conversation's key points. An HTTP trigger only works for the own harness.

## Dev
- `cp .env.example .env`, fill in the `EMBEDDING_*` settings (the server refuses to start without them), then `docker compose up` → Postgres (pgvector, pg_trgm), migrations applied, dev server with hot reload (MCP at `localhost:3000/api/mcp`).
- `bun run agent create <name> --roles private-read,private-write,shared-read,shared-write` prints the agent's bearer token once. Also `list`, `revoke <name>`, `rotate <name>`.
- `bun run consolidate [--dry-run]` runs one consolidation pass (needs `LLM_*`); the `consolidator` compose service runs it on `CONSOLIDATION_SCHEDULE`.
- `bun test` runs against the `hivemind_test` database in the compose Postgres (`docker compose up -d db` is enough).
- `docker compose down -v` resets everything.
- Stack: Bun, Hono, `mcp-handler` + MCP SDK v2, Drizzle + postgres.js, pgvector. Runs locally via docker compose.

## Production
Runs on one server, reachable only from that server until you put something like `tailscale serve` in front.

1. `scripts/init-prod-env.sh` asks for the Cortecs API key and writes `.env` with random database passwords.
2. `docker compose -f docker-compose.prod.yml up -d --build` → database (no published port), migrations, app on `127.0.0.1:3000`, consolidator.
3. `docker compose -f docker-compose.prod.yml run --rm migrate bun run agent create <name> --roles ...` creates an agent. Same for `list`, `revoke`, `rotate`.
4. `sudo tailscale serve --bg 3000` makes it available to your own devices at `https://<server>.<tailnet>.ts.net/api/mcp`.

- Update: `git pull`, then step 2 again.
- The vector column is fixed at 1024 dimensions (`bge-m3`). Another size needs a new migration and re-embedding.
- `docker compose -f docker-compose.prod.yml down` keeps the data; adding `-v` deletes every memory.
