import { afterAll, expect, test } from 'bun:test';
import postgres from 'postgres';
import { EMBEDDING_DIMENSIONS } from '../src/db/schema';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
afterAll(() => sql.end());

test('runs against the test database with extensions and migrations', async () => {
  const [{ db }] = await sql`select current_database() as db`;
  expect(db).toBe('hivemind_test');

  const exts = await sql`select extname from pg_extension where extname in ('vector', 'pg_trgm') order by extname`;
  expect(exts.map((e) => e.extname)).toEqual(['pg_trgm', 'vector']);

  const [{ memories }] = await sql`select to_regclass('public.memories') is not null as memories`;
  expect(memories).toBe(true);
});

test('the migrated vector column matches the default embedding dimensions', async () => {
  const [{ type }] = await sql`
    select format_type(atttypid, atttypmod) as type from pg_attribute
    where attrelid = 'public.memories'::regclass and attname = 'embedding'`;
  expect(type).toBe(`vector(${EMBEDDING_DIMENSIONS})`);
});
