import { beforeEach, describe, expect, test } from 'bun:test';
import postgres from 'postgres';
import type { Settings } from '../src/consolidate/context';
import type { Judge, PairInput, PreferenceInput, PreferenceVerdict } from '../src/consolidate/judge';
import { LOCK_KEY, RunInProgressError, runConsolidation } from '../src/consolidate/run';
import { EMBEDDING_DIMENSIONS } from '../src/db/schema';
import { CORE_HEADING, renderProtocol } from '../src/mcp/render';
import { admin, createMemory, resetDb } from './helpers';
import { callTool, createAgentWithToken, embeddings as mcpEmbeddings } from './mcp';

const consolidatorSql = postgres(process.env.CONSOLIDATOR_DATABASE_URL!, { max: 2, onnotice: () => {} });
const ALL = { canReadPrivate: true, canWritePrivate: true, canReadShared: true, canWriteShared: true };

const settings: Settings = {
  MERGE_CANDIDATE_THRESHOLD: 0.85,
  MERGE_BUMP: 0.1,
  DECAY_FACTOR: 0.97,
  RECALL_WEIGHT: 0.2,
  PRUNE_THRESHOLD: 0.2,
  PRUNE_MIN_AGE_DAYS: 14,
  INSTRUCTIONS_BUDGET: 2000,
};

// Vectors: `axis(i)` and `axis(i, 0.1)` are near-duplicates (cosine ~0.995); distinct i are orthogonal.
function axis(i: number, tilt = 0): number[] {
  const v = Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[i] = 1;
  v[i + 1] = tilt;
  return v;
}
const embedder = { model: 'fake-embed', embed: async (texts: string[]) => texts.map(() => axis(900)) };

// Mock LLM. Each test overrides what it needs; calls are recorded.
type Calls = { duplicates: PairInput[][]; preferences: PreferenceInput[][]; trimCore: number };
let calls: Calls;
let judge: Judge;
function resetJudge() {
  calls = { duplicates: [], preferences: [], trimCore: 0 };
  judge = {
    async duplicates(pairs) {
      calls.duplicates.push(pairs);
      return pairs.map(() => ({ same: false, merged: null, sharedCoversPrivate: null }));
    },
    async preferences(items) {
      calls.preferences.push(items);
      return items.map(() => ({ general: false, importance: 5, replaces: [] }));
    },
    async trimCore() {
      calls.trimCore++;
      return [];
    },
  };
}
const track = <K extends keyof Judge>(key: K, impl: Judge[K]) => {
  const original = judge[key] as (...args: unknown[]) => unknown;
  judge[key] = (async (...args: unknown[]) => {
    await original(...args); // records the call
    return (impl as (...args: unknown[]) => unknown)(...args);
  }) as Judge[K];
};

const run = (extra: Partial<Parameters<typeof runConsolidation>[0]> = {}) =>
  runConsolidation({ sql: consolidatorSql, judge, embedder, settings, ...extra });

const all = () =>
  admin`select id, kind, visibility, content, importance, in_core, last_confirmed_at, owner_agent_id from memories order by content`;
const byId = async (id: string) => (await admin`select * from memories where id = ${id}`)[0];
const set = (id: string, fields: Record<string, unknown>) => admin`update memories set ${admin(fields)} where id = ${id}`;
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
const pastRun = (d: number) =>
  admin`insert into consolidation_runs (started_at, finished_at, status) values (${daysAgo(d)}, ${daysAgo(d)}, 'succeeded')`;

beforeEach(async () => {
  await resetDb();
  await admin`truncate consolidation_runs`;
  resetJudge();
});

describe('duplicates', () => {
  test('two shared items merge into one re-embedded text with max score + bump', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    const x = await createMemory(a, 'shared', 'Office is in Berlin', { embedding: axis(10) });
    const y = await createMemory(a, 'shared', 'The office is located in Berlin', { embedding: axis(10, 0.1) });
    await set(x, { importance: 0.5, last_confirmed_at: daysAgo(3) });
    await set(y, { importance: 0.8 });
    track('duplicates', async (pairs) => pairs.map(() => ({ same: true, merged: 'The office is in Berlin', sharedCoversPrivate: null })));

    const { counts } = await run();
    expect(counts.merged).toBe(1);
    const rows = await all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(y);
    expect(rows[0]!.content).toBe('The office is in Berlin');
    expect(rows[0]!.importance).toBeCloseTo(0.9, 5);
    expect((await admin`select embedding = ${JSON.stringify(axis(900))}::vector as reembedded from memories`)[0]!.reembedded).toBe(true);
    expect(calls.duplicates[0]![0]!.mode).toBe('merge');
  });

  test('two private items of the same agent merge', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    await createMemory(a, 'private', 'Has a cat', { embedding: axis(10) });
    await createMemory(a, 'private', 'Owns a cat', { embedding: axis(10, 0.1) });
    track('duplicates', async (pairs) => pairs.map(() => ({ same: true, merged: 'Has a cat', sharedCoversPrivate: null })));
    await run();
    expect((await all()).map((r) => [r.visibility, r.content])).toEqual([['private', 'Has a cat']]);
  });

  test('private + shared: shared text unchanged and bumped, private kept unless fully covered', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    const shared = await createMemory(a, 'shared', 'Team standup is at 9', { embedding: axis(10) });
    const priv = await createMemory(a, 'private', 'My standup is at 9, I hate it', { embedding: axis(10, 0.1) });
    await set(priv, { importance: 1.5 });
    // The mock even tries to leak merged text; it must be ignored for mixed pairs.
    track('duplicates', async (pairs) => pairs.map(() => ({ same: true, merged: 'LEAKED private text', sharedCoversPrivate: false })));

    await run();
    expect(calls.duplicates[0]![0]).toEqual({ a: 'My standup is at 9, I hate it', b: 'Team standup is at 9', mode: 'cover' });
    const s = await byId(shared);
    expect(s!.content).toBe('Team standup is at 9');
    expect(s!.importance).toBeCloseTo(1.6, 5);
    expect(await byId(priv)).toBeDefined();
    expect(JSON.stringify(await all())).not.toContain('LEAKED');
  });

  test('a fully covered private item is deleted', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    const shared = await createMemory(a, 'shared', 'Standup is at 9', { embedding: axis(10) });
    const priv = await createMemory(a, 'private', 'Standup at 9', { embedding: axis(10, 0.1) });
    track('duplicates', async (pairs) => pairs.map(() => ({ same: true, merged: null, sharedCoversPrivate: true })));
    const { counts } = await run();
    expect(counts.privateCoveredDeleted).toBe(1);
    expect((await all()).map((r) => r.id)).toEqual([shared]);
    expect(await byId(priv)).toBeUndefined();
  });

  test('private items of different agents are never paired', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    const { id: b } = await createAgentWithToken('b', ALL);
    await createMemory(a, 'private', 'Likes tea', { embedding: axis(10) });
    await createMemory(b, 'private', 'Likes tea a lot', { embedding: axis(10, 0.1) });
    track('duplicates', async (pairs) => pairs.map(() => ({ same: true, merged: 'merged', sharedCoversPrivate: null })));
    await run();
    expect(calls.duplicates).toHaveLength(0);
    expect(await all()).toHaveLength(2);
  });
});

describe('decay and pruning', () => {
  test('decays by days since the last run, adds new recalls, prunes only old items', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    await pastRun(10);
    const old = await createMemory(a, 'shared', 'old unimportant', { embedding: axis(10) });
    const young = await createMemory(a, 'shared', 'young unimportant', { embedding: axis(20) });
    const recalled = await createMemory(a, 'shared', 'old but recalled', { embedding: axis(30) });
    const pref = await createMemory(a, 'shared', 'old preference', { kind: 'preference', embedding: axis(40) });
    for (const id of [old, young, recalled, pref]) await set(id, { importance: 0.25, created_at: daysAgo(20), updated_at: daysAgo(20) });
    await set(young, { created_at: daysAgo(5), updated_at: daysAgo(5) });
    await set(recalled, { recall_count: 3, recall_count_snapshot: 1 });

    const { counts } = await run();
    expect(counts.pruned).toBe(1);
    expect(await byId(old)).toBeUndefined();
    expect((await byId(young))!.importance).toBeCloseTo(0.25 * 0.97 ** 10, 3);
    const r = (await byId(recalled))!;
    expect(r.importance).toBeCloseTo(0.25 * 0.97 ** 10 + 0.4, 3);
    expect(r.recall_count_snapshot).toBe(3);
    expect((await byId(pref))!.importance).toBe(0.25);
  });
});

describe('only changed items', () => {
  test('items unchanged since the last run are not paired or sorted', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    const x = await createMemory(a, 'shared', 'Likes tea', { kind: 'preference', embedding: axis(10) });
    const y = await createMemory(a, 'shared', 'Likes tea a lot', { kind: 'preference', embedding: axis(10, 0.1) });
    for (const id of [x, y]) await set(id, { created_at: daysAgo(2), updated_at: daysAgo(2) });
    await pastRun(1);
    await run();
    expect(calls.duplicates).toHaveLength(0);
    expect(calls.preferences).toHaveLength(0);
  });
});

describe('preferences', () => {
  const answer = (verdict: Partial<PreferenceVerdict>) =>
    track('preferences', async (items) => items.map(() => ({ general: true, importance: 7, replaces: [], ...verdict })));

  test('general preferences go into the core with the LLM importance', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    const p = await createMemory(a, 'private', 'Answer in German', { kind: 'preference', embedding: axis(10) });
    answer({});
    await run();
    const row = (await byId(p))!;
    expect(row.in_core).toBe(true);
    expect(row.importance).toBe(7);
  });

  test('a contradicting new preference replaces the old one', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    const old = await createMemory(a, 'private', 'Prefers long answers', { kind: 'preference', embedding: axis(10) });
    await set(old, { created_at: daysAgo(3), updated_at: daysAgo(3) });
    await pastRun(2);
    const fresh = await createMemory(a, 'private', 'Prefers short answers', { kind: 'preference', embedding: axis(20) });
    answer({ replaces: [{ candidate: 0, coversCompletely: true }] });

    const { counts } = await run();
    expect(calls.preferences[0]![0]!.candidates.map((c) => c.text)).toEqual(['Prefers long answers']);
    expect(counts.preferencesReplaced).toBe(1);
    expect((await all()).map((r) => r.id)).toEqual([fresh]);
  });

  test('a private preference never replaces a shared one', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    const shared = await createMemory(a, 'shared', 'Use metric units', { kind: 'preference', embedding: axis(10) });
    await set(shared, { created_at: daysAgo(3), updated_at: daysAgo(3) });
    await pastRun(2);
    await createMemory(a, 'private', 'Use imperial units', { kind: 'preference', embedding: axis(20) });
    answer({ replaces: [{ candidate: 0, coversCompletely: true }] });

    await run();
    expect(calls.preferences[0]![0]!.candidates).toEqual([]);
    expect(await byId(shared)).toBeDefined();
  });

  test('a shared preference replaces a private one only if it covers it completely', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    const priv = await createMemory(a, 'private', 'Use tabs, width 4', { kind: 'preference', embedding: axis(10) });
    await set(priv, { created_at: daysAgo(3), updated_at: daysAgo(3) });
    await pastRun(2);
    await createMemory(a, 'shared', 'Use spaces', { kind: 'preference', embedding: axis(20) });

    answer({ replaces: [{ candidate: 0, coversCompletely: false }] });
    await run({ dryRun: true });
    expect(calls.preferences[0]![0]!.candidates[0]!.requiresFullCover).toBe(true);
    expect(await byId(priv)).toBeDefined();

    resetJudge();
    answer({ replaces: [{ candidate: 0, coversCompletely: true }] });
    await run();
    expect(await byId(priv)).toBeUndefined();
  });
});

describe('re-confirmation', () => {
  test('a save_memory duplicate hit moves last_confirmed_at forward', async () => {
    mcpEmbeddings.reset();
    mcpEmbeddings.pinned.set('Likes tea', axis(10));
    mcpEmbeddings.pinned.set('Really likes tea', axis(10, 0.1));
    const { id, token } = await createAgentWithToken('a', ALL);
    const p = await createMemory(id, 'private', 'Likes tea', { kind: 'preference', embedding: axis(10) });
    await set(p, { last_confirmed_at: daysAgo(30) });

    const out = await callTool(token, 'save_memory', {
      items: [{ kind: 'preference', content: 'Really likes tea', visibility: 'private' }],
    });
    expect(out).toBe(`duplicate of ${p}`);
    expect((await byId(p))!.last_confirmed_at.getTime()).toBeGreaterThan(daysAgo(1).getTime());
  });

  test('a merge keeps the later last_confirmed_at', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    const x = await createMemory(a, 'private', 'Likes tea', { kind: 'preference', embedding: axis(10) });
    const y = await createMemory(a, 'private', 'Likes tea a lot', { kind: 'preference', embedding: axis(10, 0.1) });
    const recent = daysAgo(1);
    await set(x, { last_confirmed_at: recent, importance: 2 });
    await set(y, { last_confirmed_at: daysAgo(40), importance: 1 });
    track('duplicates', async (pairs) => pairs.map(() => ({ same: true, merged: 'Likes tea', sharedCoversPrivate: null })));
    await run();
    const rows = await all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.last_confirmed_at.getTime()).toBe(recent.getTime());
  });
});

describe('core budget', () => {
  // Room for the protocol plus the heading and about two 100-character items.
  const tight = { ...settings, INSTRUCTIONS_BUDGET: renderProtocol(ALL).length + 2 + CORE_HEADING.length + 210 };

  async function overfullCore() {
    const { id: a } = await createAgentWithToken('a', ALL);
    const ids: string[] = [];
    for (const [i, confirmedDaysAgo] of [1, 50, 10].entries()) {
      const id = await createMemory(a, 'private', `${'preference '.repeat(9)}${i}`, { kind: 'preference', inCore: true, embedding: axis(10 + 10 * i) });
      await set(id, { last_confirmed_at: daysAgo(confirmedDaysAgo), importance: 5, created_at: daysAgo(60), updated_at: daysAgo(60) });
      ids.push(id);
    }
    await pastRun(30);
    return ids;
  }

  test('the LLM picks what leaves the core', async () => {
    const ids = await overfullCore();
    track('trimCore', async () => [2]);
    const { counts } = await run({ settings: tight });
    expect(calls.trimCore).toBe(1);
    expect(counts.coreRemoved).toBe(1);
    expect((await byId(ids[2]!))!.in_core).toBe(false);
    expect((await byId(ids[1]!))!.in_core).toBe(true);
  });

  test('without the LLM, the preference unconfirmed for longest leaves first', async () => {
    const ids = await overfullCore();
    track('trimCore', async () => {
      throw new Error('LLM down');
    });
    const { counts } = await run({ settings: tight });
    expect(counts.coreFallbacks).toBe(1);
    expect((await all()).filter((r) => r.in_core).map((r) => r.id).sort()).toEqual([ids[0]!, ids[2]!].sort());
    expect(await byId(ids[1]!)).toBeDefined(); // taken out of the core, not deleted
  });
});

describe('runs', () => {
  test('a run is recorded with its counts', async () => {
    await run();
    const [row] = await admin`select status, counts, finished_at from consolidation_runs`;
    expect(row!.status).toBe('succeeded');
    expect(row!.counts).toHaveProperty('merged', 0);
    expect(row!.finished_at).not.toBeNull();
  });

  test('overlapping runs are blocked', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = admin.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${LOCK_KEY})`;
      locked();
      await held;
    });
    await isLocked;
    try {
      const error = await run().then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(RunInProgressError);
    } finally {
      release();
      await holder;
    }
    expect(await admin`select * from consolidation_runs`).toHaveLength(0);
  });

  test('--dry-run changes nothing', async () => {
    const { id: a } = await createAgentWithToken('a', ALL);
    await createMemory(a, 'shared', 'Office is in Berlin', { embedding: axis(10) });
    await createMemory(a, 'shared', 'The office is located in Berlin', { embedding: axis(10, 0.1) });
    await createMemory(a, 'private', 'Answer in German', { kind: 'preference', embedding: axis(30) });
    track('duplicates', async (pairs) => pairs.map(() => ({ same: true, merged: 'merged', sharedCoversPrivate: null })));
    track('preferences', async (items) => items.map(() => ({ general: true, importance: 9, replaces: [] })));
    const before = await all();

    const result = await run({ dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.counts.merged).toBe(1);
    expect(result.log.some((l) => l.startsWith('merge '))).toBe(true);
    expect(await all()).toEqual(before);
    expect(await admin`select * from consolidation_runs`).toHaveLength(0);
  });
});

describe('LLM judge', () => {
  test('maps answers back by index, with a safe default for anything left out', async () => {
    const { createLlmJudge } = await import('../src/consolidate/judge');
    const seen: unknown[] = [];
    const chat = {
      complete: async (messages: { content: unknown }[]) => {
        seen.push(JSON.parse(messages[1]!.content as string));
        return { verdicts: [{ index: 1, same: true, merged: 'm', sharedCoversPrivate: null }] } as never;
      },
    };
    const verdicts = await createLlmJudge(chat).duplicates([
      { a: 'x', b: 'y', mode: 'merge' },
      { a: 'p', b: 'q', mode: 'merge' },
    ]);
    expect(seen[0]).toEqual([
      { index: 0, a: 'x', b: 'y', mode: 'merge' },
      { index: 1, a: 'p', b: 'q', mode: 'merge' },
    ]);
    expect(verdicts).toEqual([
      { same: false, merged: null, sharedCoversPrivate: null },
      { same: true, merged: 'm', sharedCoversPrivate: null },
    ]);
  });
});
