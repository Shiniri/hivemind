// Points every connection URL at the test database, then migrates it.
// Runs before any test file imports src/db/client.ts.
import { runMigrations } from '../src/db/migrate';

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl) throw new Error('TEST_DATABASE_URL is not set (see .env.example)');
const testDb = new URL(testUrl).pathname;

for (const name of ['DATABASE_URL', 'CONSOLIDATOR_DATABASE_URL'] as const) {
  const url = new URL(process.env[name]!);
  url.pathname = testDb;
  process.env[name] = url.toString();
}
process.env.ADMIN_DATABASE_URL = testUrl;

// The server validates embedding settings at startup; tests never reach this endpoint.
process.env.EMBEDDING_BASE_URL ||= 'http://127.0.0.1:9/v1';
process.env.EMBEDDING_API_KEY ||= 'test-key';
process.env.EMBEDDING_MODEL ||= 'test-embedding';

await runMigrations(testUrl);

// Close the shared fixture connection once, after every test file has run.
const { afterAll } = await import('bun:test');
afterAll(async () => (await import('./helpers')).admin.end());
