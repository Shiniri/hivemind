import { beforeEach, describe, expect, test } from 'bun:test';
import app from '../src/index';
import { hashToken } from '../src/tokens';
import { admin, resetDb } from './helpers';

async function cli(...args: string[]) {
  const proc = Bun.spawn(['bun', 'src/cli/agent.ts', ...args], { env: process.env, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

async function create(name: string, roles = 'private-read,shared-write') {
  const result = await cli('create', name, '--roles', roles);
  expect(result.code).toBe(0);
  const token = result.stdout.match(/hm_[A-Za-z0-9_-]+/)?.[0];
  expect(token).toBeDefined();
  return token!;
}

// An MCP initialize request; any non-401 answer means auth passed.
function mcpInit(token?: string) {
  return app.fetch(
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
      }),
    }),
  );
}

beforeEach(resetDb);

describe('create', () => {
  test('prints an hm_ token once and stores only its hash', async () => {
    const token = await create('a');
    expect(token).toMatch(/^hm_[A-Za-z0-9_-]{43}$/);
    const [row] = await admin`select * from agents where name = 'a'`;
    expect(row!.token_hash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect([row!.can_read_private, row!.can_write_private, row!.can_read_shared, row!.can_write_shared]).toEqual([
      true,
      false,
      false,
      true,
    ]);
  });

  test('fails without roles', async () => {
    const result = await cli('create', 'a');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('At least one role is required');
  });

  test('fails with an unknown role', async () => {
    const result = await cli('create', 'a', '--roles', 'private-read,admin');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Unknown role(s): admin');
  });

  test('fails when the name is taken', async () => {
    await create('a');
    const result = await cli('create', 'a', '--roles', 'shared-read');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('already exists');
  });
});

describe('list', () => {
  test('shows agents without tokens or token hashes', async () => {
    const token = await create('a');
    await cli('revoke', 'a');
    const result = await cli('list');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('private-read,shared-write');
    expect(result.stdout).not.toContain(token);
    expect(result.stdout).not.toContain(hashToken(token));
  });
});

describe('auth', () => {
  test('a created token authenticates on /api/mcp', async () => {
    const token = await create('a');
    const res = await mcpInit(token);
    expect(res.status).toBe(200);
  });

  test('missing and unknown tokens get 401', async () => {
    expect((await mcpInit()).status).toBe(401);
    expect((await mcpInit('hm_unknown')).status).toBe(401);
  });

  test('a revoked token gets 401', async () => {
    const token = await create('a');
    expect((await cli('revoke', 'a')).code).toBe(0);
    expect((await mcpInit(token)).status).toBe(401);
  });

  test('after rotate, the old token gets 401 and the new one works', async () => {
    const oldToken = await create('a');
    const result = await cli('rotate', 'a');
    expect(result.code).toBe(0);
    const newToken = result.stdout.match(/hm_[A-Za-z0-9_-]+/)![0];
    expect((await mcpInit(oldToken)).status).toBe(401);
    expect((await mcpInit(newToken)).status).toBe(200);
  });
});
