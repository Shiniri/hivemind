// Agent administration, run as the owner role (ADMIN_DATABASE_URL).
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { parseRoles, rolesOf, type Agent } from '../agents';
import * as schema from '../db/schema';
import { agents } from '../db/schema';
import { generateToken, hashToken } from '../tokens';

export function connectAdmin(url = process.env.ADMIN_DATABASE_URL) {
  if (!url) throw new Error('Missing env: ADMIN_DATABASE_URL');
  const client = postgres(url, { max: 1, onnotice: () => {} });
  return { db: drizzle(client, { schema, casing: 'snake_case' }), close: () => client.end() };
}

type AdminDb = ReturnType<typeof connectAdmin>['db'];

async function findByName(db: AdminDb, name: string): Promise<Agent> {
  const [agent] = await db.select().from(agents).where(eq(agents.name, name));
  if (!agent) throw new Error(`No agent named "${name}"`);
  return agent;
}

// Returns the plaintext token; it is not stored and can't be shown again.
export async function createAgent(db: AdminDb, name: string, roles: string | undefined) {
  const flags = parseRoles(roles);
  const [existing] = await db.select({ id: agents.id }).from(agents).where(eq(agents.name, name));
  if (existing) throw new Error(`An agent named "${name}" already exists`);
  const token = generateToken();
  const [agent] = await db
    .insert(agents)
    .values({ name, tokenHash: hashToken(token), ...flags })
    .returning();
  return { agent: agent!, token };
}

export async function listAgents(db: AdminDb) {
  const rows = await db.select().from(agents).orderBy(agents.createdAt);
  return rows.map((a) => ({
    name: a.name,
    id: a.id,
    roles: rolesOf(a).join(','),
    created: a.createdAt.toISOString(),
    revoked: a.revokedAt?.toISOString() ?? '',
  }));
}

export async function revokeAgent(db: AdminDb, name: string) {
  const agent = await findByName(db, name);
  if (agent.revokedAt) throw new Error(`Agent "${name}" is already revoked`);
  await db.update(agents).set({ revokedAt: new Date() }).where(eq(agents.id, agent.id));
}

// The old token stops working as soon as the hash is replaced.
export async function rotateToken(db: AdminDb, name: string) {
  const agent = await findByName(db, name);
  if (agent.revokedAt) throw new Error(`Agent "${name}" is revoked`);
  const token = generateToken();
  await db.update(agents).set({ tokenHash: hashToken(token) }).where(eq(agents.id, agent.id));
  return token;
}
