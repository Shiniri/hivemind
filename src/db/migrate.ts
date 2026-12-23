// Applies migrations as the owner role, then sets the login passwords of the
// roles that migration 0001 creates (SQL migrations can't read env).
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const ROLE_PASSWORDS = {
  hivemind_app: 'HIVEMIND_APP_PASSWORD',
  hivemind_consolidator: 'HIVEMIND_CONSOLIDATOR_PASSWORD',
} as const;

export async function runMigrations(url: string) {
  const missing = Object.values(ROLE_PASSWORDS).filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`Missing env: ${missing.join(', ')}`);

  const client = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(client), {
      migrationsFolder: new URL('../../drizzle', import.meta.url).pathname,
    });
    for (const [role, env] of Object.entries(ROLE_PASSWORDS)) {
      // ALTER ROLE takes no bind parameters; quote the literal instead.
      const literal = `'${process.env[env]!.replaceAll("'", "''")}'`;
      await client.unsafe(`ALTER ROLE ${role} PASSWORD ${literal}`);
    }
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  const url = process.env.ADMIN_DATABASE_URL;
  if (!url) throw new Error('Missing env: ADMIN_DATABASE_URL');
  await runMigrations(url);
  console.log('migrations applied');
}
