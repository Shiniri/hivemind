import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { ConfigError, consolidatorConfigSchema, loadConfig, serverConfigSchema } from '../src/config';
import { createChat } from '../src/models/chat';
import { createEmbedder } from '../src/models/embeddings';

const API_KEY = 'sk-very-secret-key-123';
const DIMS = 4;

// Mock OpenAI-compatible endpoint. Each test sets what it answers.
let embeddingDims = DIMS;
let chatAnswers: string[] = [];
let chatCalls = 0;
let lastChatBody: any;
let failWith: { status: number; body: string } | null = null;

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (failWith) return new Response(failWith.body, { status: failWith.status });
    const body = (await req.json()) as { input?: string[] };
    if (url.pathname.endsWith('/embeddings')) {
      return Response.json({
        object: 'list',
        data: body.input!.map((_, index) => ({ object: 'embedding', index, embedding: Array(embeddingDims).fill(0.5) })),
        model: 'mock',
        usage: { prompt_tokens: 1, total_tokens: 1 },
      });
    }
    if (url.pathname.endsWith('/chat/completions')) {
      const content = chatAnswers[Math.min(chatCalls, chatAnswers.length - 1)];
      chatCalls++;
      lastChatBody = body;
      return Response.json({
        id: 'c1',
        object: 'chat.completion',
        created: 0,
        model: 'mock',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }
    return new Response('not found', { status: 404 });
  },
});
afterAll(() => server.stop(true));

const baseURL = `http://127.0.0.1:${server.port}/v1`;
const calls = { MODEL_TIMEOUT_MS: 5_000, MODEL_MAX_RETRIES: 0 };
const embedder = createEmbedder({
  EMBEDDING_BASE_URL: baseURL,
  EMBEDDING_API_KEY: API_KEY,
  EMBEDDING_MODEL: 'mock-embed',
  EMBEDDING_DIMENSIONS: DIMS,
  ...calls,
});
const chat = createChat({
  LLM_BASE_URL: baseURL,
  LLM_API_KEY: API_KEY,
  LLM_MODEL: 'mock-chat',
  LLM_STRUCTURED_OUTPUTS: false,
  ...calls,
});
const schema = z.object({ same: z.boolean() });
const messages = [{ role: 'user' as const, content: 'same?' }];

beforeEach(() => {
  embeddingDims = DIMS;
  chatAnswers = [];
  chatCalls = 0;
  failWith = null;
});

async function errorOf(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected a failure');
}

describe('config', () => {
  test('lists every missing name at once', () => {
    const e = (() => {
      try {
        loadConfig(consolidatorConfigSchema, { LLM_MODEL: 'x', LLM_API_KEY: '' });
      } catch (e) {
        return e as ConfigError;
      }
    })()!;
    expect(e).toBeInstanceOf(ConfigError);
    expect(e.missing.sort()).toEqual(
      [
        'CONSOLIDATOR_DATABASE_URL',
        'LLM_BASE_URL',
        'LLM_API_KEY',
        'EMBEDDING_BASE_URL',
        'EMBEDDING_API_KEY',
        'EMBEDDING_MODEL',
        'EMBEDDING_DIMENSIONS',
      ].sort(),
    );
    for (const name of e.missing) expect(e.message).toContain(name);
  });

  test('applies defaults and reports invalid values separately', () => {
    const env = {
      DATABASE_URL: 'postgres://x',
      EMBEDDING_BASE_URL: 'http://e/v1',
      EMBEDDING_API_KEY: 'k',
      EMBEDDING_MODEL: 'm',
      EMBEDDING_DIMENSIONS: '1536',
    };
    const config = loadConfig(serverConfigSchema, env);
    expect(config.EMBEDDING_DIMENSIONS).toBe(1536);
    expect(config.MODEL_MAX_RETRIES).toBe(2);

    expect(() => loadConfig(serverConfigSchema, { ...env, EMBEDDING_DIMENSIONS: 'lots' })).toThrow(
      'invalid: EMBEDDING_DIMENSIONS',
    );
    expect(loadConfig(consolidatorConfigSchema.pick({ LLM_STRUCTURED_OUTPUTS: true }), {}).LLM_STRUCTURED_OUTPUTS).toBe(false);
  });
});

describe('embeddings', () => {
  test('returns one vector per text', async () => {
    const vectors = await embedder.embed(['a', 'b', 'c']);
    expect(vectors).toHaveLength(3);
    expect(vectors[0]).toHaveLength(DIMS);
  });

  test('a dimension mismatch throws', async () => {
    embeddingDims = DIMS + 1;
    const e = await errorOf(() => embedder.embed(['a']));
    expect(e.message).toContain(`returned ${DIMS + 1} dimensions, expected EMBEDDING_DIMENSIONS=${DIMS}`);
  });

  test('errors name endpoint and model but not the API key', async () => {
    failWith = { status: 401, body: JSON.stringify({ error: { message: `Invalid key ${API_KEY}` } }) };
    const e = await errorOf(() => embedder.embed(['a']));
    expect(e.message).toContain(baseURL);
    expect(e.message).toContain('mock-embed');
    expect(e.message).not.toContain(API_KEY);
    expect(JSON.stringify(e)).not.toContain(API_KEY);
    expect(e.cause).toBeUndefined();
  });
});

describe('chat', () => {
  test('returns the parsed object', async () => {
    chatAnswers = ['{"same": true}'];
    expect(await chat.complete(messages, schema)).toEqual({ same: true });
    expect(chatCalls).toBe(1);
  });

  test('sends the system prompt, and the schema when structured outputs are on', async () => {
    chatAnswers = ['{"same": true}'];
    const structured = createChat({
      LLM_BASE_URL: baseURL,
      LLM_API_KEY: API_KEY,
      LLM_MODEL: 'mock-chat',
      LLM_STRUCTURED_OUTPUTS: true,
      ...calls,
    });
    await structured.complete([{ role: 'system', content: 'Judge this.' }, { role: 'user', content: 'x' }], schema);
    expect(lastChatBody.messages[0]).toEqual({ role: 'system', content: 'Judge this.' });
    expect(lastChatBody.response_format.json_schema.schema.properties).toHaveProperty('same');
  });

  test('a schema mismatch is retried once', async () => {
    chatAnswers = ['{"same": "maybe"}', '{"same": false}'];
    expect(await chat.complete(messages, schema)).toEqual({ same: false });
    expect(chatCalls).toBe(2);
  });

  test('a second schema mismatch fails', async () => {
    chatAnswers = ['not json', '{"different": 1}'];
    const e = await errorOf(() => chat.complete(messages, schema));
    expect(e.message).toContain('did not match the schema');
    expect(e.message).toContain('mock-chat');
    expect(chatCalls).toBe(2);
  });

  test('errors never contain the API key', async () => {
    failWith = { status: 500, body: `upstream rejected Bearer ${API_KEY}` };
    const e = await errorOf(() => chat.complete(messages, schema));
    expect(e.message).toContain(baseURL);
    expect(e.message).not.toContain(API_KEY);
    expect(chatCalls).toBe(0);
  });
});
