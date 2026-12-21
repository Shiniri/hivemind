# hivemind

A self-evolving memory system for AI agents - shared if wanted and separated if needed.

## Architecture

- Standalone service, harness-agnostic.
- Interface: MCP server (HTTP + stdio shim). Memory guidance goes into MCP `instructions`, built per connection after auth.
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
- `bun run db:up` → `bun run db:migrate` → `bun run dev` (MCP at `localhost:3000/api/mcp`).
- Stack: Bun, Hono, `mcp-handler` + MCP SDK v2, Drizzle + postgres.js, pgvector. Deploy: Vercel (Bun runtime, cron for consolidation).
