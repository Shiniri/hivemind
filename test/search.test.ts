import { beforeEach, describe, expect, test } from 'bun:test';
import { EMBEDDING_DIMENSIONS } from '../src/db/schema';
import { admin, createMemory, resetDb } from './helpers';
import { callTool, createAgentWithToken, embeddings, listTools } from './mcp';

const ALL = { canReadPrivate: true, canWritePrivate: true, canReadShared: true, canWriteShared: true };

// Cosine similarity to the query axis is 1 / sqrt(1 + tilt²); `side` picks a distinct second axis.
function near(tilt: number, side: number): number[] {
  const v = Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[0] = 1;
  v[1 + side] = tilt;
  return v;
}
const SIM_09 = 0.484;
const SIM_05 = 1.732;
const SIM_02 = 4.9;

// The query vector plus seeded random noise of a given size. Random noise keeps the
// HNSW graph well connected, unlike one private axis per row.
function noisy(size: number, seed: number): number[] {
  let state = seed * 7919 + 1;
  const rand = () => ((state = (state * 48271) % 2147483647) / 2147483647) * 2 - 1;
  const noise = Array.from({ length: EMBEDDING_DIMENSIONS }, rand);
  const norm = Math.hypot(...noise);
  return noise.map((n, i) => (i === 0 ? 1 : 0) + (n / norm) * size);
}

const QUERY = 'what do I know';
const ids = (out: string) => [...out.matchAll(/\(([0-9a-f-]{36})\)$/gm)].map((m) => m[1]);

beforeEach(async () => {
  await resetDb();
  embeddings.reset();
  embeddings.pinned.set(QUERY, near(0, 0));
});

describe('registration', () => {
  test('agents without a read role see neither tool', async () => {
    const { token } = await createAgentWithToken('w', { canWritePrivate: true });
    const names = (await listTools(token)).map((t) => t.name);
    expect(names).not.toContain('search_memory');
    expect(names).not.toContain('search_memory_text');
  });

  test('agents with a read role see both', async () => {
    const { token } = await createAgentWithToken('r', { canReadShared: true });
    expect((await listTools(token)).map((t) => t.name).sort()).toEqual(['search_memory', 'search_memory_text']);
  });
});

describe('search_memory', () => {
  test('finds only readable items, ordered by similarity', async () => {
    const a = await createAgentWithToken('a', ALL);
    const b = await createAgentWithToken('b', ALL);
    const mine = await createMemory(a.id, 'private', 'mine', { embedding: near(SIM_05, 1) });
    const shared = await createMemory(b.id, 'shared', 'shared', { embedding: near(SIM_09, 2) });
    await createMemory(b.id, 'private', 'theirs', { embedding: near(0.01, 3) });

    const out = await callTool(a.token, 'search_memory', { query: QUERY });
    expect(ids(out)).toEqual([shared, mine]);
    expect(out).toContain(`[fact, shared] shared (${shared})`);
  });

  test('drops results below SEARCH_MIN_SIMILARITY', async () => {
    const a = await createAgentWithToken('a', ALL);
    await createMemory(a.id, 'shared', 'far', { embedding: near(SIM_02, 1) });
    expect(await callTool(a.token, 'search_memory', { query: QUERY })).toBe('No matching memories.');
  });

  test('filters by kind and leaves out core preferences', async () => {
    const a = await createAgentWithToken('a', ALL);
    const person = await createMemory(a.id, 'shared', 'person', { kind: 'person', embedding: near(SIM_09, 1) });
    await createMemory(a.id, 'shared', 'fact', { embedding: near(SIM_09, 2) });
    const pref = await createMemory(a.id, 'shared', 'pref', { kind: 'preference', embedding: near(SIM_09, 3) });
    await createMemory(a.id, 'shared', 'core', { kind: 'preference', inCore: true, embedding: near(SIM_09, 4) });

    expect(ids(await callTool(a.token, 'search_memory', { query: QUERY, kinds: ['person'] }))).toEqual([person]);
    expect(ids(await callTool(a.token, 'search_memory', { query: QUERY, kinds: ['preference'] }))).toEqual([pref]);
  });

  test('records recalls for returned non-preferences only', async () => {
    const a = await createAgentWithToken('a', ALL);
    const fact = await createMemory(a.id, 'shared', 'fact', { embedding: near(SIM_09, 1) });
    const pref = await createMemory(a.id, 'shared', 'pref', { kind: 'preference', embedding: near(SIM_09, 2) });
    const far = await createMemory(a.id, 'shared', 'far', { embedding: near(SIM_02, 3) });

    await callTool(a.token, 'search_memory', { query: QUERY });
    const counts = Object.fromEntries(
      (await admin`select id, recall_count from memories`).map((r) => [r.id, r.recall_count]),
    );
    expect(counts).toEqual({ [fact]: 1, [pref]: 0, [far]: 0 });
  });

  test('fills the limit even when RLS filters out the nearest rows (iterative scan)', async () => {
    const a = await createAgentWithToken('a', ALL);
    const b = await createAgentWithToken('b', ALL);
    // 200 closer rows A can't read, then 10 readable ones further away.
    for (let i = 0; i < 200; i++) await createMemory(b.id, 'private', `hidden ${i}`, { embedding: noisy(0.3, i) });
    for (let i = 0; i < 10; i++) await createMemory(a.id, 'shared', `visible ${i}`, { embedding: noisy(1.2, 1000 + i) });

    const out = await callTool(a.token, 'search_memory', { query: QUERY, limit: 8 });
    expect(ids(out)).toHaveLength(8);
    expect(out).not.toContain('hidden');
  });
});

describe('search_memory_text', () => {
  test('finds a name inside a longer memory, and despite a typo', async () => {
    const a = await createAgentWithToken('a', ALL);
    const id = await createMemory(a.id, 'shared', 'Had a long call with Mrs Kowalski about the budget');
    await createMemory(a.id, 'shared', 'Lunch was pasta');

    expect(ids(await callTool(a.token, 'search_memory_text', { query: 'Kowalski' }))).toEqual([id]);
    expect(ids(await callTool(a.token, 'search_memory_text', { query: 'Kowalsky' }))).toEqual([id]);
    expect(embeddings.requests).toBe(0);
  });

  test('finds only readable items', async () => {
    const a = await createAgentWithToken('a', { canReadPrivate: true });
    const b = await createAgentWithToken('b', ALL);
    const mine = await createMemory(a.id, 'private', 'Kowalski is my dentist');
    await createMemory(b.id, 'private', 'Kowalski owes me money');
    await createMemory(b.id, 'shared', 'Kowalski joined the team');
    expect(ids(await callTool(a.token, 'search_memory_text', { query: 'Kowalski' }))).toEqual([mine]);
  });

  test('drops results below TEXT_MIN_SIMILARITY', async () => {
    const a = await createAgentWithToken('a', ALL);
    await createMemory(a.id, 'shared', 'Lunch was pasta');
    expect(await callTool(a.token, 'search_memory_text', { query: 'Kowalski' })).toBe('No matching memories.');
  });

  test('filters by kind, leaves out core preferences, records recalls for non-preferences', async () => {
    const a = await createAgentWithToken('a', ALL);
    const fact = await createMemory(a.id, 'shared', 'Kowalski fact');
    const person = await createMemory(a.id, 'shared', 'Kowalski person', { kind: 'person' });
    const pref = await createMemory(a.id, 'shared', 'Kowalski pref', { kind: 'preference' });
    await createMemory(a.id, 'shared', 'Kowalski core', { kind: 'preference', inCore: true });

    expect(ids(await callTool(a.token, 'search_memory_text', { query: 'Kowalski', kinds: ['person'] }))).toEqual([person]);
    const all = ids(await callTool(a.token, 'search_memory_text', { query: 'Kowalski' }));
    expect(all.sort()).toEqual([fact, person, pref].sort());

    const counts = Object.fromEntries(
      (await admin`select id, recall_count from memories where kind <> 'preference' or not in_core`).map((r) => [r.id, r.recall_count]),
    );
    expect(counts).toEqual({ [fact]: 1, [person]: 2, [pref]: 0 });
  });
});
