// Shared harness for MCP tool tests: a mock embeddings endpoint and a JSON-RPC client.
import { loadServerConfig, type ServerConfig } from '../src/config';
import { createServerDeps } from '../src/deps';
import { createMcpRoute } from '../src/routes/mcp';
import { EMBEDDING_DIMENSIONS } from '../src/db/schema';
import { generateToken, hashToken } from '../src/tokens';
import { admin } from './helpers';

// Each distinct text gets its own axis unless a test pins its vector.
export const embeddings = {
  requests: 0,
  pinned: new Map<string, number[]>(),
  axes: new Map<string, number>(),
  reset() {
    this.requests = 0;
    this.pinned.clear();
    this.axes.clear();
  },
  axis(i: number, tilt = 0): number[] {
    const v = Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    v[i] = 1;
    v[(i + 1) % EMBEDDING_DIMENSIONS] = tilt;
    return v;
  },
  vectorFor(text: string): number[] {
    const pinned = this.pinned.get(text);
    if (pinned) return pinned;
    if (!this.axes.has(text)) this.axes.set(text, 500 + this.axes.size);
    return this.axis(this.axes.get(text)!);
  },
};

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const { input } = (await req.json()) as { input: string[] };
    embeddings.requests++;
    return Response.json({
      object: 'list',
      data: input.map((text, index) => ({ object: 'embedding', index, embedding: embeddings.vectorFor(text) })),
      model: 'mock',
      usage: { prompt_tokens: 1, total_tokens: 1 },
    });
  },
});
// Shared by every test file in the run, so it lives as long as the process.
server.unref();

export function testConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    ...loadServerConfig(),
    EMBEDDING_BASE_URL: `http://127.0.0.1:${server.port}/v1`,
    EMBEDDING_MODEL: 'mock-embed',
    MODEL_MAX_RETRIES: 0,
    ...overrides,
  };
}

export const route = createMcpRoute(createServerDeps(testConfig()));

type Roles = Partial<Record<'canReadPrivate' | 'canWritePrivate' | 'canReadShared' | 'canWriteShared', boolean>>;

export async function createAgentWithToken(name: string, roles: Roles) {
  const token = generateToken();
  const [row] = await admin`
    insert into agents (name, token_hash, can_read_private, can_write_private, can_read_shared, can_write_shared)
    values (${name}, ${hashToken(token)}, ${!!roles.canReadPrivate}, ${!!roles.canWritePrivate},
            ${!!roles.canReadShared}, ${!!roles.canWriteShared})
    returning id`;
  return { id: row!.id as string, token };
}

let nextId = 1;

// Sends one JSON-RPC request and returns its result (throws on a JSON-RPC error).
export async function rpc<T = any>(token: string, method: string, params: object = {}): Promise<T> {
  const res = await route.fetch(
    new Request('http://localhost/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    }),
  );
  const text = await res.text();
  const json = res.headers.get('content-type')?.includes('text/event-stream')
    ? JSON.parse(text.split('\n').find((l) => l.startsWith('data:'))!.slice(5))
    : JSON.parse(text);
  if (json.error) throw new Error(`${json.error.code}: ${json.error.message}`);
  return json.result;
}

// A server with no tools doesn't advertise the capability, so tools/list is "method not found".
export async function listTools(token: string) {
  try {
    const { tools } = await rpc<{ tools: { name: string; inputSchema: any }[] }>(token, 'tools/list');
    return tools;
  } catch (e) {
    if ((e as Error).message.startsWith('-32601')) return [];
    throw e;
  }
}

// Calls a tool and returns its text output.
export async function callTool(token: string, name: string, args: object) {
  const result = await rpc<{ content: { text: string }[]; isError?: boolean }>(token, 'tools/call', {
    name,
    arguments: args,
  });
  const text = result.content.map((c) => c.text).join('\n');
  if (result.isError) throw new Error(text);
  return text;
}
