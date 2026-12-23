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

await runMigrations(testUrl);
