// Step 1: merge duplicates where at least one item is new or changed.
import { toVector } from '../memory/vectors';
import { changedSince, short, type Memory, type RunContext } from './context';

type Pair = { a: Memory; b: Memory; similarity: number };
const NEIGHBOURS = 5;

async function candidatePairs({ tx, lastStart, settings }: RunContext): Promise<Pair[]> {
  // Private items of different agents are never paired.
  const rows = await tx<{ a: Memory; b: Memory; similarity: number }[]>`
    select to_jsonb(c) - 'embedding' as a, to_jsonb(n) - 'embedding' - 'similarity' as b, n.similarity
    from memories c
    cross join lateral (
      select m.*, 1 - (m.embedding <=> c.embedding) as similarity
      from memories m
      where m.id <> c.id and m.kind = c.kind
        and not (m.visibility = 'private' and c.visibility = 'private' and m.owner_agent_id <> c.owner_agent_id)
      order by m.embedding <=> c.embedding
      limit ${NEIGHBOURS}
    ) n
    where ${changedSince(tx, lastStart, 'c')} and n.similarity >= ${settings.MERGE_CANDIDATE_THRESHOLD}`;

  const seen = new Set<string>();
  const pairs: Pair[] = [];
  for (const row of rows.sort((x, y) => y.similarity - x.similarity)) {
    const key = [row.a.id, row.b.id].sort().join();
    if (seen.has(key)) continue;
    seen.add(key);
    // jsonb turns timestamps into strings.
    for (const m of [row.a, row.b]) {
      m.created_at = new Date(m.created_at);
      m.last_confirmed_at = new Date(m.last_confirmed_at);
    }
    pairs.push(row);
  }
  return pairs;
}

const later = (x: Date, y: Date) => (x > y ? x : y);

export async function mergeDuplicates(ctx: RunContext) {
  const { tx, judge, embedder, settings, log } = ctx;
  const counts = { merged: 0, mergedIntoShared: 0, privateCoveredDeleted: 0 };

  const pairs = (await candidatePairs(ctx)).map((p) =>
    // In mixed pairs, a is always the private item.
    p.a.visibility === 'shared' && p.b.visibility === 'private' ? { ...p, a: p.b, b: p.a } : p,
  );
  if (pairs.length === 0) return counts;

  const verdicts = await judge.duplicates(
    pairs.map((p) => ({ a: p.a.content, b: p.b.content, mode: p.a.visibility === p.b.visibility ? 'merge' : 'cover' })),
  );

  // Same-visibility merges get new text, embedded in one call.
  const merges = pairs
    .map((pair, i) => ({ pair, verdict: verdicts[i]! }))
    .filter(({ pair, verdict }) => verdict.same && pair.a.visibility === pair.b.visibility && verdict.merged);
  const embeddings = await embedder.embed(merges.map((m) => m.verdict.merged!));
  const embeddingFor = new Map(merges.map((m, i) => [m.pair, embeddings[i]!]));

  // An item takes part in at most one merge per run; later pairs with it wait for the next run.
  const consumed = new Set<string>();
  for (const [i, pair] of pairs.entries()) {
    const verdict = verdicts[i]!;
    const { a, b } = pair;
    if (!verdict.same || consumed.has(a.id) || consumed.has(b.id)) continue;
    consumed.add(a.id).add(b.id);
    const importance = Math.max(a.importance, b.importance) + settings.MERGE_BUMP;
    const confirmed = later(a.last_confirmed_at, b.last_confirmed_at);

    if (a.visibility === b.visibility) {
      if (!verdict.merged) continue;
      const [keep, drop] = a.importance > b.importance || (a.importance === b.importance && a.created_at <= b.created_at) ? [a, b] : [b, a];
      await tx`
        update memories set
          content = ${verdict.merged},
          embedding = ${toVector(embeddingFor.get(pair)!)}::vector,
          embedding_model = ${embedder.model},
          importance = ${importance},
          recall_count = ${a.recall_count + b.recall_count},
          recall_count_snapshot = ${a.recall_count_snapshot + b.recall_count_snapshot},
          in_core = ${a.in_core || b.in_core},
          last_confirmed_at = ${confirmed},
          updated_at = now()
        where id = ${keep.id}`;
      await tx`delete from memories where id = ${drop.id}`;
      counts.merged++;
      log(`merge ${drop.id} into ${keep.id}: ${short(verdict.merged)}`);
    } else {
      // Private + shared: the shared text stays as it is.
      await tx`update memories set importance = ${importance}, last_confirmed_at = ${confirmed} where id = ${b.id}`;
      counts.mergedIntoShared++;
      log(`bump shared ${b.id} (duplicate of private ${a.id}) to ${importance.toFixed(2)}`);
      if (verdict.sharedCoversPrivate) {
        await tx`delete from memories where id = ${a.id}`;
        counts.privateCoveredDeleted++;
        log(`delete private ${a.id}, fully covered by shared ${b.id}`);
      }
    }
  }
  return counts;
}
