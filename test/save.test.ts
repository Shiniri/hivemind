import { beforeEach, describe, expect, test } from 'bun:test';
import { admin, resetDb } from './helpers';
import type { Agent } from '../src/agents';
import { saveMemories } from '../src/memory/save';
import { createEmbedder } from '../src/models/embeddings';
import { callTool, createAgentWithToken, embeddings, listTools, testConfig } from './mcp';

const ALL = { canReadPrivate: true, canWritePrivate: true, canReadShared: true, canWriteShared: true };

const rows = () => admin`select id, kind, visibility, content, importance, in_core, embedding_model from memories order by content`;

beforeEach(async () => {
  await resetDb();
  embeddings.reset();
});

describe('registration', () => {
  test('agents without a write role do not see the tool', async () => {
    const { token } = await createAgentWithToken('reader', { canReadPrivate: true, canReadShared: true });
    expect((await listTools(token)).map((t) => t.name)).not.toContain('save_memory');
  });

  test('a single write role means no visibility parameter', async () => {
    const { token } = await createAgentWithToken('a', { canWriteShared: true });
    const tool = (await listTools(token)).find((t) => t.name === 'save_memory')!;
    expect(Object.keys(tool.inputSchema.properties.items.items.properties).sort()).toEqual(['content', 'kind']);
  });

  test('both write roles expose a required visibility parameter', async () => {
    const { token } = await createAgentWithToken('a', ALL);
    const tool = (await listTools(token)).find((t) => t.name === 'save_memory')!;
    const item = tool.inputSchema.properties.items.items;
    expect(Object.keys(item.properties).sort()).toEqual(['content', 'kind', 'visibility']);
    expect(item.required).toContain('visibility');
  });
});

describe('saving', () => {
  test('a batch of mixed kinds saves with a single embeddings request', async () => {
    const { token } = await createAgentWithToken('a', ALL);
    const out = await callTool(token, 'save_memory', {
      items: [
        { kind: 'fact', content: 'The office is in Berlin', visibility: 'shared' },
        { kind: 'preference', content: 'Prefers short answers', visibility: 'private' },
        { kind: 'person', content: 'Alex is the team lead', visibility: 'shared' },
      ],
    });
    expect(out.split('\n')).toHaveLength(3);
    expect(out).toMatch(/^saved [0-9a-f-]{36}$/m);
    expect(embeddings.requests).toBe(1);
    const saved = await rows();
    expect(saved.map((r) => [r.kind, r.visibility])).toEqual([
      ['person', 'shared'],
      ['preference', 'private'],
      ['fact', 'shared'],
    ]);
    expect(saved.every((r) => r.importance === 1 && r.in_core === false && r.embedding_model === 'mock-embed')).toBe(true);
  });

  test('a single write role saves with that visibility', async () => {
    const { token } = await createAgentWithToken('a', { canWriteShared: true });
    await callTool(token, 'save_memory', { items: [{ kind: 'fact', content: 'x' }] });
    expect((await rows())[0]!.visibility).toBe('shared');
  });

  test('invalid input fails the whole call', async () => {
    const { token } = await createAgentWithToken('a', ALL);
    const call = callTool(token, 'save_memory', {
      items: [
        { kind: 'fact', content: 'ok', visibility: 'shared' },
        { kind: 'opinion', content: 'bad kind', visibility: 'shared' },
      ],
    });
    expect(call).rejects.toThrow();
    await call.catch(() => {});
    expect(await rows()).toHaveLength(0);
  });
});

describe('visibility resolution', () => {
  // With a single write role the schema has no visibility parameter, so these call the pipeline directly.
  const agentWith = (id: string, roles: Partial<Agent>): Agent => ({
    id,
    name: 'a',
    tokenHash: '',
    canReadPrivate: false,
    canWritePrivate: false,
    canReadShared: false,
    canWriteShared: false,
    createdAt: new Date(),
    revokedAt: null,
    ...roles,
  });
  const deps = () => ({ embedder: createEmbedder(testConfig()), dedupeThreshold: 0.95 });

  test('shared without shared-write is saved as private', async () => {
    const roles = { canReadPrivate: true, canWritePrivate: true };
    const { id } = await createAgentWithToken('a', roles);
    const lines = await saveMemories(agentWith(id, roles), [{ kind: 'fact', content: 'x', visibility: 'shared' }], deps());
    expect(lines[0]).toMatch(/^saved [0-9a-f-]{36} as private \(no shared-write\)$/);
    expect((await rows())[0]!.visibility).toBe('private');
  });

  test('private without private-write is rejected, never saved as shared', async () => {
    const roles = { canReadShared: true, canWriteShared: true };
    const { id } = await createAgentWithToken('a', roles);
    const lines = await saveMemories(
      agentWith(id, roles),
      [
        { kind: 'fact', content: 'secret', visibility: 'private' },
        { kind: 'fact', content: 'public', visibility: 'shared' },
      ],
      deps(),
    );
    expect(lines[0]).toBe('rejected: no private-write role');
    expect(lines[1]).toMatch(/^saved /);
    expect((await rows()).map((r) => r.content)).toEqual(['public']);
  });
});

describe('duplicates', () => {
  const near = () => {
    embeddings.pinned.set('Likes tea', embeddings.axis(10));
    embeddings.pinned.set('Likes tea a lot', embeddings.axis(10, 0.1)); // cosine ~0.995
  };

  test('a near-identical stored item is skipped', async () => {
    near();
    const { token } = await createAgentWithToken('a', ALL);
    const first = await callTool(token, 'save_memory', { items: [{ kind: 'preference', content: 'Likes tea', visibility: 'private' }] });
    const id = first.split(' ')[1];
    const second = await callTool(token, 'save_memory', {
      items: [{ kind: 'preference', content: 'Likes tea a lot', visibility: 'private' }],
    });
    expect(second).toBe(`duplicate of ${id}`);
    expect(await rows()).toHaveLength(1);
  });

  test('a near-identical item earlier in the batch is skipped', async () => {
    near();
    const { token } = await createAgentWithToken('a', ALL);
    const out = await callTool(token, 'save_memory', {
      items: [
        { kind: 'preference', content: 'Likes tea', visibility: 'private' },
        { kind: 'preference', content: 'Likes tea a lot', visibility: 'private' },
      ],
    });
    const [first, second] = out.split('\n');
    expect(second).toBe(`duplicate of ${first!.split(' ')[1]}`);
    expect(await rows()).toHaveLength(1);
  });

  test('the batch check also works for agents that cannot read', async () => {
    near();
    const { token } = await createAgentWithToken('w', { canWriteShared: true });
    const out = await callTool(token, 'save_memory', {
      items: [
        { kind: 'fact', content: 'Likes tea' },
        { kind: 'fact', content: 'Likes tea a lot' },
      ],
    });
    expect(out.split('\n')[1]).toStartWith('duplicate of ');
  });

  test('items of another kind are not duplicates', async () => {
    near();
    const { token } = await createAgentWithToken('a', ALL);
    const out = await callTool(token, 'save_memory', {
      items: [
        { kind: 'preference', content: 'Likes tea', visibility: 'private' },
        { kind: 'fact', content: 'Likes tea a lot', visibility: 'private' },
      ],
    });
    expect(out).not.toContain('duplicate');
  });

  test('a private duplicate of a shared item is skipped', async () => {
    near();
    const { token } = await createAgentWithToken('a', ALL);
    const first = await callTool(token, 'save_memory', { items: [{ kind: 'fact', content: 'Likes tea', visibility: 'shared' }] });
    const second = await callTool(token, 'save_memory', {
      items: [{ kind: 'fact', content: 'Likes tea a lot', visibility: 'private' }],
    });
    expect(second).toBe(`duplicate of ${first.split(' ')[1]}`);
  });

  test('a shared duplicate of a private item is saved', async () => {
    near();
    const { token } = await createAgentWithToken('a', ALL);
    await callTool(token, 'save_memory', { items: [{ kind: 'fact', content: 'Likes tea', visibility: 'private' }] });
    const second = await callTool(token, 'save_memory', {
      items: [{ kind: 'fact', content: 'Likes tea a lot', visibility: 'shared' }],
    });
    expect(second).toMatch(/^saved /);
    expect((await rows()).map((r) => r.visibility).sort()).toEqual(['private', 'shared']);
  });

  test("another agent's private items are not seen as duplicates", async () => {
    near();
    const a = await createAgentWithToken('a', ALL);
    const b = await createAgentWithToken('b', ALL);
    await callTool(a.token, 'save_memory', { items: [{ kind: 'fact', content: 'Likes tea', visibility: 'private' }] });
    const out = await callTool(b.token, 'save_memory', {
      items: [{ kind: 'fact', content: 'Likes tea a lot', visibility: 'private' }],
    });
    expect(out).toMatch(/^saved /);
  });
});
