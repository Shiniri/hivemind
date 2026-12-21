import { pgTable, pgEnum, uuid, text, timestamp, real, integer, boolean, vector, index } from 'drizzle-orm/pg-core';

// Fixed at migration time; changing the embedding model means re-embedding.
export const EMBEDDING_DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS ?? 1536);

export const memoryKind = pgEnum('memory_kind', ['fact', 'preference', 'person', 'event', 'skill']);
export const visibility = pgEnum('visibility', ['private', 'shared']);

export const agents = pgTable('agents', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  tokenHash: text().notNull().unique(),
  canReadPrivate: boolean().notNull().default(false),
  canWritePrivate: boolean().notNull().default(false),
  canReadShared: boolean().notNull().default(false),
  canWriteShared: boolean().notNull().default(false),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

// TODO: RLS policies (pgPolicy) per agent and visibility
export const memories = pgTable(
  'memories',
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: memoryKind().notNull(),
    visibility: visibility().notNull(),
    ownerAgentId: uuid().notNull().references(() => agents.id),
    content: text().notNull(),
    embedding: vector({ dimensions: EMBEDDING_DIMENSIONS }),
    embeddingModel: text(),
    importance: real().notNull().default(0),
    recallCount: integer().notNull().default(0),
    inCore: boolean().notNull().default(false), // preferences only
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastRecalledAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('memories_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops'))],
);
