import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { RoleFlags } from '../src/agents';
import { buildInstructions, clearInstructionsCache, CORE_HEADING, renderCore, renderProtocol } from '../src/mcp/instructions';
import { admin, createMemory, resetDb } from './helpers';
import { createAgentWithToken, rpc } from './mcp';

const NONE: RoleFlags = { canReadPrivate: false, canWritePrivate: false, canReadShared: false, canWriteShared: false };
const ALL: RoleFlags = { canReadPrivate: true, canWritePrivate: true, canReadShared: true, canWriteShared: true };

const SEARCH = 'search memory first';
const NOTHING_FOUND = 'If nothing relevant turns up';
const SAVE = 'save it with `save_memory`';
const VISIBILITY = 'Personal information about the user is private';
const CONSOLIDATE = 'If the user asks you to consolidate';

async function agentRecord(name: string, roles: RoleFlags) {
  const { id, token } = await createAgentWithToken(name, roles);
  const [row] = await admin`select * from agents where id = ${id}`;
  return {
    token,
    agent: { id, name, tokenHash: row!.token_hash, createdAt: row!.created_at, revokedAt: null, ...roles },
  };
}

const pref = (owner: string, vis: 'private' | 'shared', content: string, importance: number, inCore = true) =>
  createMemory(owner, vis, content, { kind: 'preference', inCore }).then((id) =>
    admin`update memories set importance = ${importance} where id = ${id}`,
  );

beforeEach(async () => {
  await resetDb();
  clearInstructionsCache();
});

describe('protocol', () => {
  const cases: [string, RoleFlags, string[], string[]][] = [
    ['read only', { ...NONE, canReadShared: true }, [SEARCH, NOTHING_FOUND], [SAVE, VISIBILITY, CONSOLIDATE]],
    ['private write only', { ...NONE, canWritePrivate: true }, [SAVE, CONSOLIDATE], [SEARCH, NOTHING_FOUND, VISIBILITY]],
    ['both writes, no read', { ...NONE, canWritePrivate: true, canWriteShared: true }, [SAVE, VISIBILITY, CONSOLIDATE], [SEARCH]],
    ['all roles', ALL, [SEARCH, NOTHING_FOUND, SAVE, VISIBILITY, CONSOLIDATE], []],
    ['private read + shared write', { ...NONE, canReadPrivate: true, canWriteShared: true }, [SEARCH, SAVE], [VISIBILITY]],
  ];

  for (const [name, roles, present, absent] of cases) {
    test(name, () => {
      const text = renderProtocol(roles);
      expect(text).toStartWith('Memory (hivemind):');
      for (const line of present) expect(text).toContain(line);
      for (const line of absent) expect(text).not.toContain(line);
      expect(text).not.toContain('[read]');
      expect(text).not.toContain('#');
    });
  }

  test('the full-roles protocol stays under 800 characters', () => {
    expect(renderProtocol(ALL).length).toBeLessThan(800);
  });
});

describe('core', () => {
  test('lists readable core preferences by importance, without IDs or kinds', async () => {
    const { agent } = await agentRecord('a', ALL);
    const other = await agentRecord('b', ALL);
    await pref(agent.id, 'private', 'Answer in German', 5);
    await pref(other.agent.id, 'shared', 'Use metric units', 8);
    await pref(agent.id, 'private', 'Not in core', 9, false);

    const text = await buildInstructions(agent, 2000);
    expect(text).toEndWith(`${CORE_HEADING}\n- Use metric units\n- Answer in German`);
    expect(text).not.toContain('Not in core');
  });

  test("never includes another agent's private preferences", async () => {
    const { agent } = await agentRecord('a', ALL);
    const other = await agentRecord('b', ALL);
    await pref(other.agent.id, 'private', 'B secret preference', 10);
    const text = await buildInstructions(agent, 2000);
    expect(text).not.toContain('B secret preference');
    expect(text).not.toContain(CORE_HEADING);
  });

  test('over budget, whole lowest-importance items are left out with a warning', async () => {
    const { agent } = await agentRecord('a', ALL);
    await pref(agent.id, 'private', 'high '.repeat(20).trim(), 3);
    await pref(agent.id, 'private', 'mid '.repeat(20).trim(), 2);
    await pref(agent.id, 'private', 'low '.repeat(20).trim(), 1);

    const budget = renderProtocol(ALL).length + 2 + CORE_HEADING.length + 2 * 103; // room for two items
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const text = await buildInstructions(agent, budget);
    const warnings = warn.mock.calls.length;
    warn.mockRestore();

    expect(text.length).toBeLessThanOrEqual(budget);
    expect(text).toContain('high high');
    expect(text).toContain('mid mid');
    expect(text).not.toContain('low');
    expect(warnings).toBe(1);
  });

  test('renderCore never skips an item to fit a lower one', () => {
    const { text, dropped } = renderCore(
      [
        { content: 'a'.repeat(50), importance: 3 },
        { content: 'b'.repeat(500), importance: 2 },
        { content: 'c', importance: 1 },
      ],
      CORE_HEADING.length + 60,
    );
    expect(text).toBe(`${CORE_HEADING}\n- ${'a'.repeat(50)}`);
    expect(dropped.map((d) => d.importance)).toEqual([2, 1]);
  });

  test('is cached per agent for 60 seconds', async () => {
    const { agent } = await agentRecord('a', ALL);
    const before = await buildInstructions(agent, 2000);
    await pref(agent.id, 'private', 'Added later', 5);
    expect(await buildInstructions(agent, 2000)).toBe(before);
    clearInstructionsCache();
    expect(await buildInstructions(agent, 2000)).toContain('Added later');
  });
});

describe('MCP', () => {
  test('the initialize response carries the instructions', async () => {
    const { agent, token } = await agentRecord('a', ALL);
    await pref(agent.id, 'shared', 'Keep answers short', 5);
    const result = await rpc<{ instructions: string }>(token, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    expect(result.instructions).toStartWith('Memory (hivemind):');
    expect(result.instructions).toEndWith('- Keep answers short');
  });
});
