// One consolidation run: duplicates, decay and pruning, preferences, core budget.
// Runs in a single transaction, so --dry-run is the same run rolled back.
import type { Sql } from 'postgres';
import type { Embedder } from '../models/embeddings';
import type { RunContext, Settings } from './context';
import { trimCores } from './core';
import { decayAndPrune } from './decay';
import { mergeDuplicates } from './duplicates';
import type { Judge } from './judge';
import { sortPreferences } from './preferences';

// Arbitrary, fixed key for the advisory lock that prevents overlapping runs.
export const LOCK_KEY = 4_812_390_117;

export class RunInProgressError extends Error {
  constructor() {
    super('Another consolidation run is in progress');
    this.name = 'RunInProgressError';
  }
}

class DryRunRollback extends Error {}

export type RunOptions = {
  sql: Sql;
  judge: Judge;
  embedder: Embedder;
  settings: Settings;
  dryRun?: boolean;
  log?: (line: string) => void;
};

export type RunResult = { counts: Record<string, number>; dryRun: boolean; log: string[] };

export async function runConsolidation({ sql, judge, embedder, settings, dryRun = false, log: sink }: RunOptions) {
  const lines: string[] = [];
  const log = (line: string) => {
    lines.push(line);
    sink?.(line);
  };
  let counts: Record<string, number> = {};
  let runId: string | undefined;

  try {
    await sql.begin(async (tx) => {
      const [{ locked }] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(${LOCK_KEY}) as locked`;
      if (!locked) throw new RunInProgressError();

      const [{ now }] = await tx<{ now: Date }[]>`select now() as now`;
      const [{ last }] = await tx<{ last: Date | null }[]>`
        select max(started_at) as last from consolidation_runs where status = 'succeeded'`;
      // Recorded outside the transaction, so a failed run still leaves its row. Dry runs leave none.
      if (!dryRun) [{ id: runId }] = await sql<{ id: string }[]>`
        insert into consolidation_runs (started_at) values (${now}) returning id`;

      await tx`set local hnsw.iterative_scan = relaxed_order`;
      const ctx: RunContext = { tx, judge, embedder, settings, lastStart: last, now, log };
      counts = {
        ...(await mergeDuplicates(ctx)),
        ...(await decayAndPrune(ctx)),
        ...(await sortPreferences(ctx)),
        ...(await trimCores(ctx)),
      };
      if (dryRun) throw new DryRunRollback();
    });
  } catch (e) {
    if (e instanceof DryRunRollback) return { counts, dryRun: true, log: lines } satisfies RunResult;
    if (runId) {
      await sql`update consolidation_runs set status = 'failed', finished_at = now(), error = ${(e as Error).message}
        where id = ${runId}`;
    }
    throw e;
  }
  await sql`update consolidation_runs set status = 'succeeded', finished_at = now(), counts = ${sql.json(counts)}
    where id = ${runId!}`;
  return { counts, dryRun: false, log: lines } satisfies RunResult;
}
