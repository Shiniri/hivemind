import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { db, withAgent } from '../src/db/client';
import { memories } from '../src/db/schema';
import { admin, createAgent, createMemory, resetDb, vec } from './helpers';

const ALL = { canReadPrivate: true, canWritePrivate: true, canReadShared: true, canWriteShared: true };

const readContents = (agentId: string) =>
  withAgent(agentId, (tx) => tx.select({ content: memories.content }).from(memories)).then((rows) =>
    rows.map((r) => r.content).sort(),
  );

const insertAs = (agentId: string, owner: string, vis: 'private' | 'shared') =>
  withAgent(agentId, (tx) =>
    tx.insert(memories).values({ kind: 'fact', visibility: vis, ownerAgentId: owner, content: 'x', embedding: vec() }),
  );

// Drizzle wraps driver errors; the Postgres message is in `cause`.
async function pgError(run: () => PromiseLike<unknown>): Promise<string> {
  try {
    await run();
  } catch (e) {
    return String((e as { cause?: Error }).cause?.message ?? (e as Error).message);
  }
  throw new Error('expected the query to fail');
}

beforeEach(resetDb);
afterAll(() => admin.end());

describe('select', () => {
  test("an agent can't read another agent's private items", async () => {
    const a = await createAgent('a', ALL);
    const b = await createAgent('b', ALL);
    await createMemory(a, 'private', 'a-private');
    await createMemory(b, 'private', 'b-private');
    await createMemory(b, 'shared', 'b-shared');

    expect(await readContents(a)).toEqual(['a-private', 'b-shared']);
  });

  test('without can_read_private, own private items are hidden', async () => {
    const a = await createAgent('a', { ...ALL, canReadPrivate: false });
    await createMemory(a, 'private', 'a-private');
    expect(await readContents(a)).toEqual([]);
  });

  test('without can_read_shared, no shared items are visible', async () => {
    const a = await createAgent('a', { ...ALL, canReadShared: false });
    await createMemory(a, 'shared', 'a-shared');
    await createMemory(a, 'private', 'a-private');
    expect(await readContents(a)).toEqual(['a-private']);
  });

  test('a revoked agent sees nothing', async () => {
    const a = await createAgent('a', ALL);
    await createMemory(a, 'shared', 'a-shared');
    await admin`update agents set revoked_at = now() where id = ${a}`;
    expect(await readContents(a)).toEqual([]);
  });

  test('with no agent ID set, no rows are visible', async () => {
    const a = await createAgent('a', ALL);
    await createMemory(a, 'shared', 'a-shared');
    await createMemory(a, 'private', 'a-private');
    expect(await db.select().from(memories)).toEqual([]);
  });
});

describe('insert', () => {
  test('an agent can insert its own items with the matching write flag', async () => {
    const a = await createAgent('a', ALL);
    await insertAs(a, a, 'private');
    await insertAs(a, a, 'shared');
    const [{ n }] = await admin`select count(*)::int as n from memories`;
    expect(n).toBe(2);
  });

  test('an insert with the wrong owner is rejected', async () => {
    const a = await createAgent('a', ALL);
    const b = await createAgent('b', ALL);
    expect(await pgError(() => insertAs(a, b, 'shared'))).toMatch(/row-level security/);
  });

  test('an insert without the write flag is rejected', async () => {
    const a = await createAgent('a', { ...ALL, canWriteShared: false });
    const b = await createAgent('b', { ...ALL, canWritePrivate: false });
    expect(await pgError(() => insertAs(a, a, 'shared'))).toMatch(/row-level security/);
    expect(await pgError(() => insertAs(b, b, 'private'))).toMatch(/row-level security/);
  });

  test('with no agent ID set, inserts are rejected', async () => {
    const a = await createAgent('a', ALL);
    const insert = () =>
      db.insert(memories).values({ kind: 'fact', visibility: 'shared', ownerAgentId: a, content: 'x', embedding: vec() });
    expect(await pgError(insert)).toMatch(/row-level security/);
  });

  test('the app role has no UPDATE or DELETE rights', async () => {
    const a = await createAgent('a', ALL);
    await createMemory(a, 'shared', 'a-shared');
    expect(await pgError(() => withAgent(a, (tx) => tx.update(memories).set({ content: 'y' })))).toMatch(/permission denied/);
    expect(await pgError(() => withAgent(a, (tx) => tx.delete(memories)))).toMatch(/permission denied/);
  });
});

describe('record_recalls', () => {
  test('bumps readable items and ignores the rest', async () => {
    const a = await createAgent('a', ALL);
    const b = await createAgent('b', ALL);
    const own = await createMemory(a, 'private', 'a-private');
    const shared = await createMemory(b, 'shared', 'b-shared');
    const foreign = await createMemory(b, 'private', 'b-private');

    const result = await withAgent(a, (tx) =>
      tx.execute<{ n: number }>(sql`select record_recalls(${`{${[own, shared, foreign].join(',')}}`}::uuid[]) as n`),
    );
    expect(result[0]!.n).toBe(2);

    const rows = await admin`select id, recall_count, last_recalled_at from memories`;
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId[own].recall_count).toBe(1);
    expect(byId[shared].recall_count).toBe(1);
    expect(byId[own].last_recalled_at).not.toBeNull();
    expect(byId[foreign].recall_count).toBe(0);
    expect(byId[foreign].last_recalled_at).toBeNull();
  });
});

describe('consolidator role', () => {
  test('sees all rows', async () => {
    const a = await createAgent('a', ALL);
    const b = await createAgent('b');
    await createMemory(a, 'private', 'a-private');
    await createMemory(b, 'private', 'b-private');
    await createMemory(a, 'shared', 'a-shared');

    const consolidator = postgres(process.env.CONSOLIDATOR_DATABASE_URL!, { max: 1 });
    try {
      const rows = await consolidator`select content from memories order by content`;
      expect(rows.map((r) => r.content)).toEqual(['a-private', 'a-shared', 'b-private']);
    } finally {
      await consolidator.end();
    }
  });
});
