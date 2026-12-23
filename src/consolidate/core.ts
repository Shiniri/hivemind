// Step 4: keep each agent's core within the instructions budget.
import type { RoleFlags } from '../agents';
import { coreSpace, renderCore, renderProtocol } from '../mcp/render';
import { short, type RunContext } from './context';

type CoreRow = { id: string; content: string; importance: number; last_confirmed_at: Date };

const fits = (items: CoreRow[], space: number) => renderCore(items, space).dropped.length === 0;

// Without the LLM: take out the preferences unconfirmed for longest first, then the least important.
function fallbackOrder(items: CoreRow[]): CoreRow[] {
  return [...items].sort(
    (a, b) => a.last_confirmed_at.getTime() - b.last_confirmed_at.getTime() || a.importance - b.importance,
  );
}

export async function trimCores({ tx, judge, settings, log }: RunContext) {
  const counts = { coreRemoved: 0, coreFallbacks: 0 };
  const agents = await tx<(RoleFlags & { id: string; name: string })[]>`
    select id, name, can_read_private as "canReadPrivate", can_write_private as "canWritePrivate",
           can_read_shared as "canReadShared", can_write_shared as "canWriteShared"
    from agents where revoked_at is null`;

  for (const agent of agents) {
    const space = coreSpace(renderProtocol(agent), settings.INSTRUCTIONS_BUDGET);
    const core = await tx<CoreRow[]>`
      select id, content, importance, last_confirmed_at from memories
      where kind = 'preference' and in_core
        and ((visibility = 'shared' and ${agent.canReadShared})
          or (visibility = 'private' and owner_agent_id = ${agent.id} and ${agent.canReadPrivate}))`;
    if (fits(core, space)) continue;

    const remove = new Set<string>();
    try {
      const picked = await judge.trimCore(
        core.map((c) => ({ text: c.content, importance: c.importance, lastConfirmedAt: c.last_confirmed_at })),
        space,
      );
      for (const i of picked) if (core[i]) remove.add(core[i]!.id);
    } catch (e) {
      counts.coreFallbacks++;
      log(`core for ${agent.name}: LLM failed (${(e as Error).message}), using fallback order`);
    }
    // Whatever the LLM chose, make sure the rest fits.
    for (const item of fallbackOrder(core)) {
      if (fits(core.filter((c) => !remove.has(c.id)), space)) break;
      remove.add(item.id);
    }

    for (const id of remove) {
      await tx`update memories set in_core = false where id = ${id}`;
      counts.coreRemoved++;
      log(`core for ${agent.name}: take out ${id} ${short(core.find((c) => c.id === id)!.content)}`);
    }
  }
  return counts;
}
