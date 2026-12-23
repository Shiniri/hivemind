import postgres from 'postgres';
import { EMBEDDING_DIMENSIONS } from '../src/db/schema';

// Owner connection to the test database, for fixtures. Bypasses RLS as table owner.
export const admin = postgres(process.env.ADMIN_DATABASE_URL!, { max: 1, onnotice: () => {} });

export const vec = (x = 1): number[] => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === 0 ? x : 0));

type Roles = Partial<Record<'canReadPrivate' | 'canWritePrivate' | 'canReadShared' | 'canWriteShared', boolean>>;

export async function resetDb() {
  await admin`truncate memories, agents cascade`;
}

export async function createAgent(name: string, roles: Roles = {}): Promise<string> {
  const [row] = await admin`
    insert into agents (name, token_hash, can_read_private, can_write_private, can_read_shared, can_write_shared)
    values (${name}, ${'hash-' + name + '-' + crypto.randomUUID()}, ${!!roles.canReadPrivate}, ${!!roles.canWritePrivate},
            ${!!roles.canReadShared}, ${!!roles.canWriteShared})
    returning id`;
  return row!.id;
}

type MemoryOptions = { kind?: string; embedding?: number[]; inCore?: boolean };

export async function createMemory(
  owner: string,
  vis: 'private' | 'shared',
  content: string,
  { kind = 'fact', embedding = vec(), inCore = false }: MemoryOptions = {},
): Promise<string> {
  const [row] = await admin`
    insert into memories (kind, visibility, owner_agent_id, content, embedding, in_core)
    values (${kind}, ${vis}, ${owner}, ${content}, ${JSON.stringify(embedding)}, ${inCore})
    returning id`;
  return row!.id;
}
