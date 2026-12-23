import type { TransactionSql } from 'postgres';
import type { ConsolidatorConfig } from '../config';
import type { Embedder } from '../models/embeddings';
import type { Judge } from './judge';

export type Settings = Pick<
  ConsolidatorConfig,
  | 'MERGE_CANDIDATE_THRESHOLD'
  | 'MERGE_BUMP'
  | 'DECAY_FACTOR'
  | 'RECALL_WEIGHT'
  | 'PRUNE_THRESHOLD'
  | 'PRUNE_MIN_AGE_DAYS'
  | 'INSTRUCTIONS_BUDGET'
>;

export type RunContext = {
  tx: TransactionSql;
  judge: Judge;
  embedder: Embedder;
  settings: Settings;
  // Start of the last succeeded run; null on the first run.
  lastStart: Date | null;
  now: Date;
  log: (line: string) => void;
};

export type Memory = {
  id: string;
  kind: string;
  visibility: 'private' | 'shared';
  owner_agent_id: string;
  content: string;
  importance: number;
  recall_count: number;
  recall_count_snapshot: number;
  in_core: boolean;
  created_at: Date;
  last_confirmed_at: Date;
};

export const short = (text: string) => JSON.stringify(text.length > 60 ? `${text.slice(0, 57)}...` : text);

// SQL condition for "new or changed since the last run".
export const changedSince = (tx: TransactionSql, lastStart: Date | null, alias = 'm') =>
  lastStart
    ? tx`(${tx(alias)}.created_at > ${lastStart} or ${tx(alias)}.updated_at > ${lastStart})`
    : tx`true`;
