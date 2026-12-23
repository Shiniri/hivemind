// Typed config from env. Each entry point validates only what it needs and fails
// fast with every missing or invalid name at once.
import { z } from 'zod';

// Empty values (e.g. `LLM_API_KEY=` in .env) count as missing.
const required = z.preprocess((v) => (v === '' ? undefined : v), z.string());
const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema);
const int = (fallback?: number) => {
  const base = z.coerce.number().int().positive();
  return fallback === undefined ? optional(base) : optional(base.default(fallback));
};
const fraction = (fallback: number) => optional(z.coerce.number().min(0).max(1).default(fallback));
const nonNegative = (fallback: number) => optional(z.coerce.number().min(0).default(fallback));
const bool = (fallback: boolean) =>
  optional(z.enum(['true', 'false']).default(fallback ? 'true' : 'false').transform((v) => v === 'true'));

const modelCallSettings = {
  MODEL_TIMEOUT_MS: int(30_000),
  MODEL_MAX_RETRIES: optional(z.coerce.number().int().min(0).default(2)),
};

const embeddingSettings = {
  EMBEDDING_BASE_URL: required.pipe(z.url()),
  EMBEDDING_API_KEY: required,
  EMBEDDING_MODEL: required,
  EMBEDDING_DIMENSIONS: int(),
  ...modelCallSettings,
};

export const serverConfigSchema = z.object({
  DATABASE_URL: required,
  DEDUPE_THRESHOLD: fraction(0.95),
  SEARCH_MIN_SIMILARITY: fraction(0.35),
  TEXT_MIN_SIMILARITY: fraction(0.3),
  INSTRUCTIONS_BUDGET: int(2000),
  ...embeddingSettings,
});

export const consolidatorConfigSchema = z.object({
  CONSOLIDATOR_DATABASE_URL: required,
  LLM_BASE_URL: required.pipe(z.url()),
  LLM_API_KEY: required,
  LLM_MODEL: required,
  LLM_STRUCTURED_OUTPUTS: bool(false),
  CONSOLIDATION_SCHEDULE: optional(z.string().default('0 3 * * *')),
  MERGE_CANDIDATE_THRESHOLD: fraction(0.85),
  MERGE_BUMP: nonNegative(0.1),
  DECAY_FACTOR: fraction(0.97),
  RECALL_WEIGHT: nonNegative(0.2),
  PRUNE_THRESHOLD: nonNegative(0.2),
  PRUNE_MIN_AGE_DAYS: nonNegative(14),
  // Same budget as the server: the run keeps each agent's core within it.
  INSTRUCTIONS_BUDGET: int(2000),
  ...embeddingSettings,
});

export const adminConfigSchema = z.object({
  ADMIN_DATABASE_URL: required,
});

export type ServerConfig = z.infer<typeof serverConfigSchema>;
export type ConsolidatorConfig = z.infer<typeof consolidatorConfigSchema>;
export type AdminConfig = z.infer<typeof adminConfigSchema>;
export type EmbeddingConfig = Pick<ServerConfig, keyof typeof embeddingSettings>;
export type ChatConfig = Pick<
  ConsolidatorConfig,
  'LLM_BASE_URL' | 'LLM_API_KEY' | 'LLM_MODEL' | 'LLM_STRUCTURED_OUTPUTS' | keyof typeof modelCallSettings
>;

export class ConfigError extends Error {
  constructor(
    readonly missing: string[],
    readonly invalid: string[],
  ) {
    const parts = [];
    if (missing.length) parts.push(`missing: ${missing.join(', ')}`);
    if (invalid.length) parts.push(`invalid: ${invalid.join(', ')}`);
    super(`Invalid configuration (${parts.join('; ')}). See .env.example.`);
    this.name = 'ConfigError';
  }
}

export function loadConfig<T extends z.ZodObject>(schema: T, env: Record<string, string | undefined> = process.env): z.infer<T> {
  const result = schema.safeParse(env);
  if (result.success) return result.data;
  const missing = new Set<string>();
  const invalid = new Set<string>();
  for (const issue of result.error.issues) {
    const name = String(issue.path[0]);
    const value = env[name];
    (value === undefined || value === '' ? missing : invalid).add(name);
  }
  throw new ConfigError([...missing], [...invalid]);
}

export const loadServerConfig = () => loadConfig(serverConfigSchema);
export const loadConsolidatorConfig = () => loadConfig(consolidatorConfigSchema);
export const loadAdminConfig = () => loadConfig(adminConfigSchema);
