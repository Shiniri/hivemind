// bun run consolidate [--dry-run]: one consolidation run.
import postgres from 'postgres';
import { loadConsolidatorConfig, type ConsolidatorConfig } from '../config';
import { createChat } from '../models/chat';
import { createEmbedder } from '../models/embeddings';
import { createLlmJudge } from './judge';
import { runConsolidation } from './run';

export async function consolidateOnce(config: ConsolidatorConfig, dryRun: boolean) {
  const sql = postgres(config.CONSOLIDATOR_DATABASE_URL, { max: 2, onnotice: () => {} });
  try {
    const result = await runConsolidation({
      sql,
      judge: createLlmJudge(createChat(config)),
      embedder: createEmbedder(config),
      settings: config,
      dryRun,
      log: (line) => console.log(dryRun ? `[dry-run] ${line}` : line),
    });
    console.log(`${dryRun ? 'dry run (nothing applied)' : 'run succeeded'}: ${JSON.stringify(result.counts)}`);
  } finally {
    await sql.end();
  }
}

if (import.meta.main) {
  try {
    await consolidateOnce(loadConsolidatorConfig(), Bun.argv.includes('--dry-run'));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
