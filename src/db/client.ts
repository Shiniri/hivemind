import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

// Connects as hivemind_app, so RLS applies to every query.
const client = postgres(process.env.DATABASE_URL!);
export const db = drizzle(client, { schema, casing: 'snake_case' });

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Runs fn in a transaction scoped to one agent. RLS reads the agent from app.agent_id.
export function withAgent<T>(agentId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    // set_config(..., true) is SET LOCAL, but takes a bind parameter.
    await tx.execute(sql`select set_config('app.agent_id', ${agentId}, true)`);
    return fn(tx);
  });
}
