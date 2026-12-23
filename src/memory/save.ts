import { sql } from 'drizzle-orm';
import type { Agent } from '../agents';
import { withAgent, type Tx } from '../db/client';
import { memories, memoryKind, visibility as visibilityEnum } from '../db/schema';
import type { Embedder } from '../models/embeddings';
import { cosineSimilarity, toVector } from './vectors';

export type Kind = (typeof memoryKind.enumValues)[number];
export type Visibility = (typeof visibilityEnum.enumValues)[number];
export type SaveItem = { kind: Kind; content: string; visibility?: Visibility };
export type SaveDeps = { embedder: Embedder; dedupeThreshold: number };

type Resolved = { visibility: Visibility; note?: string } | { rejected: string };

// Private is never upgraded to shared: the agent judged the item private.
function resolveVisibility(agent: Agent, requested: Visibility | undefined): Resolved {
  const wanted = requested ?? (agent.canWritePrivate ? 'private' : 'shared');
  if (wanted === 'private') {
    return agent.canWritePrivate ? { visibility: 'private' } : { rejected: 'no private-write role' };
  }
  if (agent.canWriteShared) return { visibility: 'shared' };
  if (agent.canWritePrivate) return { visibility: 'private', note: 'as private (no shared-write)' };
  return { rejected: 'no write role' };
}

// A shared item covers a private one, not the other way round.
const covers = (existing: Visibility, incoming: Visibility) => existing === 'shared' || incoming === 'private';

async function findStoredDuplicate(tx: Tx, kind: Kind, vis: Visibility, embedding: number[], threshold: number) {
  const vector = toVector(embedding);
  const rows = await tx.execute<{ id: string; similarity: number }>(sql`
    select id, 1 - (embedding <=> ${vector}::vector) as similarity
    from memories
    where kind = ${kind} ${vis === 'shared' ? sql`and visibility = 'shared'` : sql``}
    order by embedding <=> ${vector}::vector
    limit 1`);
  const best = rows[0];
  return best && best.similarity >= threshold ? best.id : undefined;
}

// Saves items for the agent and returns one result line per item, in order.
export async function saveMemories(agent: Agent, items: SaveItem[], deps: SaveDeps): Promise<string[]> {
  const resolved = items.map((item) => resolveVisibility(agent, item.visibility));
  const toEmbed = items.filter((_, i) => !('rejected' in resolved[i]!));
  const embeddings = await deps.embedder.embed(toEmbed.map((item) => item.content));

  return withAgent(agent.id, async (tx) => {
    // Lets the HNSW index keep scanning when RLS and the kind filter drop candidates.
    await tx.execute(sql`set local hnsw.iterative_scan = relaxed_order`);

    const saved: { id: string; kind: Kind; visibility: Visibility; embedding: number[] }[] = [];
    const results: string[] = [];
    let next = 0;

    for (const [i, item] of items.entries()) {
      const r = resolved[i]!;
      if ('rejected' in r) {
        results.push(`rejected: ${r.rejected}`);
        continue;
      }
      const embedding = embeddings[next++]!;

      const inBatch = saved.find(
        (s) =>
          s.kind === item.kind &&
          covers(s.visibility, r.visibility) &&
          cosineSimilarity(s.embedding, embedding) >= deps.dedupeThreshold,
      );
      const duplicate =
        inBatch?.id ?? (await findStoredDuplicate(tx, item.kind, r.visibility, embedding, deps.dedupeThreshold));
      if (duplicate) {
        // The user restated a stored preference: the consolidation run favours recently confirmed ones.
        if (!inBatch && item.kind === 'preference') await tx.execute(sql`select confirm_preference(${duplicate})`);
        results.push(`duplicate of ${duplicate}`);
        continue;
      }

      // ID generated here: INSERT ... RETURNING would also need read access under RLS.
      const id = crypto.randomUUID();
      await tx.insert(memories).values({
        id,
        kind: item.kind,
        visibility: r.visibility,
        ownerAgentId: agent.id,
        content: item.content,
        embedding,
        embeddingModel: deps.embedder.model,
        importance: 1,
        inCore: false,
      });
      saved.push({ id, kind: item.kind, visibility: r.visibility, embedding });
      results.push(r.note ? `saved ${id} ${r.note}` : `saved ${id}`);
    }
    return results;
  });
}
