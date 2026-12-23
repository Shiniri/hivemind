// Long-running consolidator service: one run per CONSOLIDATION_SCHEDULE tick.
import { Cron } from 'croner';
import { loadConsolidatorConfig } from '../config';
import { consolidateOnce } from './cli';

const config = loadConsolidatorConfig();

// protect: skip a tick while the previous run is still going (the advisory lock also guards this).
const job = new Cron(config.CONSOLIDATION_SCHEDULE, { protect: true }, async () => {
  try {
    await consolidateOnce(config, false);
  } catch (e) {
    console.error(`consolidation run failed: ${(e as Error).message}`);
  }
});

console.log(`consolidator scheduled (${config.CONSOLIDATION_SCHEDULE}), next run ${job.nextRun()?.toISOString()}`);
