import { sql, type SQL } from 'drizzle-orm';
import type { Agent } from '../agents';
import { withAgent, type Tx } from '../db/client';
import type { Embedder } from '../models/embeddings';
import type { Kind, Visibility } from './save';
import { toVector } from './vectors';

export type SearchOptions = { kinds?: Kind[]; limit: number };
export type SearchHit = { id: string; kind: Kind; visibility: Visibility; content: string; similarity: number };

// Core preferences are already in `instructions`, so search leaves them out.
function filters(opts: SearchOptions): SQL {
  const kinds = opts.kinds?.length
    ? sql`and kind in (${sql.join(opts.kinds.map((k) => sql`${k}`), sql`, `)})`
    : sql``;
  return sql`not (kind = 'preference' and in_core) ${kinds}`;
}

// Every returned non-preference counts as a recall; the consolidation run turns counts into importance.
async function recordRecalls(tx: Tx, hits: SearchHit[]) {
  const ids = hits.filter((h) => h.kind !== 'preference').map((h) => h.id);
  if (ids.length) await tx.execute(sql`select record_recalls(${`{${ids.join(',')}}`}::uuid[])`);
}

export async function semanticSearch(
  agent: Agent,
  query: string,
  opts: SearchOptions & { minSimilarity: number },
  embedder: Embedder,
): Promise<SearchHit[]> {
  const [embedding] = await embedder.embed([query]);
  const vector = toVector(embedding!);
  return withAgent(agent.id, async (tx) => {
    // Keeps the HNSW scan going when RLS and the kind filter drop candidates.
    await tx.execute(sql`set local hnsw.iterative_scan = relaxed_order`);
    const rows = await tx.execute<SearchHit>(sql`
      select id, kind, visibility, content, 1 - (embedding <=> ${vector}::vector) as similarity
      from memories
      where ${filters(opts)}
      order by embedding <=> ${vector}::vector
      limit ${opts.limit}`);
    // relaxed_order may return slightly out of order.
    const hits = [...rows].filter((r) => r.similarity >= opts.minSimilarity).sort((a, b) => b.similarity - a.similarity);
    await recordRecalls(tx, hits);
    return hits;
  });
}

export async function textSearch(
  agent: Agent,
  query: string,
  opts: SearchOptions & { minSimilarity: number },
): Promise<SearchHit[]> {
  return withAgent(agent.id, async (tx) => {
    // `<%` uses the trigram index with this threshold; word_similarity finds the query inside longer text.
    await tx.execute(sql`select set_config('pg_trgm.word_similarity_threshold', ${String(opts.minSimilarity)}, true)`);
    const rows = await tx.execute<SearchHit>(sql`
      select id, kind, visibility, content, word_similarity(${query}, content) as similarity
      from memories
      where ${query} <% content and ${filters(opts)}
      order by similarity desc
      limit ${opts.limit}`);
    const hits = [...rows];
    await recordRecalls(tx, hits);
    return hits;
  });
}

export function formatHits(hits: SearchHit[]): string {
  if (hits.length === 0) return 'No matching memories.';
  return hits.map((h) => `[${h.kind}, ${h.visibility}] ${h.content} (${h.id})`).join('\n');
}
