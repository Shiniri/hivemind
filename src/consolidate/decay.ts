// Step 2: importance decay and pruning, non-preferences only.
import type { RunContext } from './context';

const DAY_MS = 86_400_000;

export async function decayAndPrune({ tx, settings, lastStart, now, log }: RunContext) {
  const days = lastStart ? (now.getTime() - lastStart.getTime()) / DAY_MS : 0;
  const decayed = await tx`
    update memories set
      importance = importance * power(${settings.DECAY_FACTOR}::float8, ${days}::float8)
        + ${settings.RECALL_WEIGHT}::float8 * (recall_count - recall_count_snapshot),
      recall_count_snapshot = recall_count
    where kind <> 'preference'`;

  // New items get PRUNE_MIN_AGE_DAYS to be recalled before they can be pruned.
  const pruned = await tx<{ id: string }[]>`
    delete from memories
    where kind <> 'preference'
      and importance < ${settings.PRUNE_THRESHOLD}
      and created_at < ${now}::timestamptz - ${settings.PRUNE_MIN_AGE_DAYS}::float8 * interval '1 day'
    returning id`;
  for (const { id } of pruned) log(`prune ${id}`);
  log(`decay ${decayed.count} item(s) over ${days.toFixed(2)} day(s)`);
  return { decayed: decayed.count, pruned: pruned.length };
}
