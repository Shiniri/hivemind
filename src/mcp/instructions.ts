import { sql } from 'drizzle-orm';
import type { Agent } from '../agents';
import { withAgent } from '../db/client';
import { coreSpace, renderCore, renderProtocol, type CoreItem } from './render';

export { CORE_HEADING, coreSpace, renderCore, renderProtocol, type CoreItem } from './render';

const CACHE_TTL_MS = 60_000;

async function readCore(agent: Agent): Promise<CoreItem[]> {
  // RLS limits this to the agent's own private and readable shared preferences.
  const rows = await withAgent(agent.id, (tx) =>
    tx.execute<CoreItem>(sql`select content, importance from memories where kind = 'preference' and in_core`),
  );
  return [...rows];
}

const cache = new Map<string, { text: string; expires: number }>();
export const clearInstructionsCache = () => cache.clear();

// Protocol tailored to the agent's roles, followed by its preference core, within `budget`.
// Cached per agent for 60s: mcp-handler builds a handler (and instructions) per request.
export async function buildInstructions(agent: Agent, budget: number): Promise<string> {
  const hit = cache.get(agent.id);
  if (hit && hit.expires > Date.now()) return hit.text;

  const protocol = renderProtocol(agent);
  const { text: core, dropped } = renderCore(await readCore(agent), coreSpace(protocol, budget));
  if (dropped.length) {
    console.warn(
      `instructions: core for agent ${agent.name} exceeds INSTRUCTIONS_BUDGET=${budget}; left out ${dropped.length} preference(s)`,
    );
  }
  const text = core ? `${protocol}\n\n${core}` : protocol;
  cache.set(agent.id, { text, expires: Date.now() + CACHE_TTL_MS });
  return text;
}
