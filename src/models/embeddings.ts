import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { embedMany } from 'ai';
import type { EmbeddingConfig } from '../config';
import { ModelError, modelError } from './errors';

export type Embedder = { embed(texts: string[]): Promise<number[][]>; model: string };

export function createEmbedder(config: EmbeddingConfig): Embedder {
  const { EMBEDDING_BASE_URL: baseURL, EMBEDDING_API_KEY: apiKey, EMBEDDING_MODEL: model } = config;
  const provider = createOpenAICompatible({ name: 'embeddings', baseURL, apiKey });
  const embeddingModel = provider.embeddingModel(model);

  return {
    model,
    async embed(texts) {
      if (texts.length === 0) return [];
      let embeddings: number[][];
      try {
        ({ embeddings } = await embedMany({
          model: embeddingModel,
          values: texts,
          maxRetries: config.MODEL_MAX_RETRIES,
          abortSignal: AbortSignal.timeout(config.MODEL_TIMEOUT_MS),
        }));
      } catch (e) {
        throw modelError('Embedding request', baseURL, model, apiKey, e);
      }
      // Catches a model swapped without re-migrating the vector column.
      const bad = embeddings.find((v) => v.length !== config.EMBEDDING_DIMENSIONS);
      if (bad) {
        throw new ModelError(
          `Embedding model ${model} (${baseURL}) returned ${bad.length} dimensions, expected EMBEDDING_DIMENSIONS=${config.EMBEDDING_DIMENSIONS}. ` +
            'Changing the embedding model needs a new migration and re-embedding.',
        );
      }
      return embeddings;
    },
  };
}
