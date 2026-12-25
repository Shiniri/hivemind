import { sql } from 'drizzle-orm';
import {
  pgTable,
  pgEnum,
  pgRole,
  pgPolicy,
  uuid,
  text,
  timestamp,
  real,
  integer,
  boolean,
  vector,
  index,
  jsonb,
} from 'drizzle-orm/pg-core';

// Fixed at migration time; changing the embedding model means re-embedding.
export const EMBEDDING_DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS ?? 1024);

export const memoryKind = pgEnum('memory_kind', ['fact', 'preference', 'person', 'event', 'skill']);
export const visibility = pgEnum('visibility', ['private', 'shared']);

// Created (with BYPASSRLS for the consolidator) in the custom part of migration 0001;
// passwords are set from env by src/db/migrate.ts.
export const appRole = pgRole('hivemind_app').existing();

export const agents = pgTable('agents', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull().unique(),
  tokenHash: text().notNull().unique(),
  canReadPrivate: boolean().notNull().default(false),
  canWritePrivate: boolean().notNull().default(false),
  canReadShared: boolean().notNull().default(false),
  canWriteShared: boolean().notNull().default(false),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp({ withTimezone: true }),
});

// Access rules live in the SQL functions memory_readable / memory_writable (migration 0001),
// keyed on current_agent_id() and the agent's role flags in `agents`.
export const memories = pgTable(
  'memories',
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: memoryKind().notNull(),
    visibility: visibility().notNull(),
    ownerAgentId: uuid().notNull().references(() => agents.id), // creator; informational for shared items
    content: text().notNull(),
    embedding: vector({ dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    embeddingModel: text(),
    importance: real().notNull().default(0),
    recallCount: integer().notNull().default(0),
    inCore: boolean().notNull().default(false), // preferences only
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastRecalledAt: timestamp({ withTimezone: true }),
    // Recall count at the last consolidation run, so the run can tell how many recalls are new.
    recallCountSnapshot: integer().notNull().default(0),
    // Moves forward when the user restates a preference (save_memory duplicate hit, or a merge).
    lastConfirmedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('memories_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('memories_owner_visibility_kind_idx').on(t.ownerAgentId, t.visibility, t.kind),
    index('memories_content_trgm_idx').using('gin', t.content.op('gin_trgm_ops')),
    pgPolicy('memories_select', {
      for: 'select',
      to: appRole,
      using: sql`memory_readable(${t.visibility}, ${t.ownerAgentId})`,
    }),
    pgPolicy('memories_insert', {
      for: 'insert',
      to: appRole,
      withCheck: sql`memory_writable(${t.visibility}, ${t.ownerAgentId})`,
    }),
  ],
);

export const runStatus = pgEnum('consolidation_run_status', ['running', 'succeeded', 'failed']);

// One row per (non-dry) consolidation run. "Changed since last run" means created_at or
// updated_at is later than started_at of the last succeeded run.
export const consolidationRuns = pgTable('consolidation_runs', {
  id: uuid().primaryKey().defaultRandom(),
  startedAt: timestamp({ withTimezone: true }).notNull(),
  finishedAt: timestamp({ withTimezone: true }),
  status: runStatus().notNull().default('running'),
  counts: jsonb().$type<Record<string, number>>(),
  error: text(),
});
