// Step 3: sort new preferences into or out of the core, and replace outdated ones.
import { changedSince, short, type Memory, type RunContext } from './context';

const CANDIDATES = 5;

export async function sortPreferences(ctx: RunContext) {
  const { tx, judge, lastStart, log } = ctx;
  const counts = { preferencesSorted: 0, preferencesReplaced: 0 };

  const fresh = await tx<Memory[]>`
    select * from memories m
    where kind = 'preference' and ${changedSince(tx, lastStart)}
    order by created_at`;
  if (fresh.length === 0) return counts;

  // Older preferences the owner can read. A private preference never replaces a shared one,
  // so those pairs aren't even offered.
  const candidates = await Promise.all(
    fresh.map(
      (n) => tx<Memory[]>`
        select o.* from memories o join agents a on a.id = ${n.owner_agent_id}
        where o.kind = 'preference' and o.id <> ${n.id} and o.created_at <= ${n.created_at}
          and ((o.visibility = 'shared' and a.can_read_shared)
            or (o.visibility = 'private' and o.owner_agent_id = ${n.owner_agent_id} and a.can_read_private))
          and not (${n.visibility} = 'private' and o.visibility = 'shared')
        order by o.embedding <=> (select embedding from memories where id = ${n.id})
        limit ${CANDIDATES}`,
    ),
  );

  const verdicts = await judge.preferences(
    fresh.map((n, i) => ({
      text: n.content,
      candidates: candidates[i]!.map((o) => ({
        text: o.content,
        requiresFullCover: n.visibility === 'shared' && o.visibility === 'private',
      })),
    })),
  );

  const deleted = new Set<string>();
  for (const [i, n] of fresh.entries()) {
    if (deleted.has(n.id)) continue;
    const verdict = verdicts[i]!;
    const importance = Math.min(10, Math.max(1, Math.round(verdict.importance)));
    // Not a content change, so updated_at stays.
    await tx`update memories set in_core = ${verdict.general}, importance = ${importance} where id = ${n.id}`;
    counts.preferencesSorted++;
    log(`preference ${n.id} ${short(n.content)}: ${verdict.general ? 'general (core)' : 'specific'}, importance ${importance}`);

    for (const { candidate, coversCompletely } of verdict.replaces) {
      const old = candidates[i]![candidate];
      if (!old || deleted.has(old.id)) continue;
      // A shared preference replaces a private one only if it covers it completely.
      if (n.visibility === 'shared' && old.visibility === 'private' && !coversCompletely) continue;
      await tx`delete from memories where id = ${old.id}`;
      deleted.add(old.id);
      counts.preferencesReplaced++;
      log(`replace preference ${old.id} ${short(old.content)} with ${n.id}`);
    }
  }
  return counts;
}
