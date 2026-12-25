import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, NoObjectGeneratedError, NoOutputGeneratedError, Output, type ModelMessage } from 'ai';
import type { z } from 'zod';
import type { ChatConfig } from '../config';
import { modelError } from './errors';

export type Chat = { complete<T extends z.ZodType>(messages: ModelMessage[], schema: T): Promise<z.infer<T>> };

const isSchemaMismatch = (e: unknown) => NoObjectGeneratedError.isInstance(e) || NoOutputGeneratedError.isInstance(e);

// Structured completions for the consolidation run.
export function createChat(config: ChatConfig): Chat {
  const { LLM_BASE_URL: baseURL, LLM_API_KEY: apiKey, LLM_MODEL: model } = config;
  const provider = createOpenAICompatible({
    name: 'llm',
    baseURL,
    apiKey,
    // Only for providers with strict JSON schema output; otherwise JSON mode plus validation.
    supportsStructuredOutputs: config.LLM_STRUCTURED_OUTPUTS,
  });
  const chatModel = provider.chatModel(model);

  return {
    async complete(messages, schema) {
      // An answer that doesn't match the schema is retried once.
      for (let attempt = 1; ; attempt++) {
        try {
          const { output } = await generateText({
            model: chatModel,
            messages,
            // The SDK rejects system messages by default; ours are fixed prompts from judge.ts.
            allowSystemInMessages: true,
            output: Output.object({ schema }),
            maxRetries: config.MODEL_MAX_RETRIES,
            timeout: config.MODEL_TIMEOUT_MS,
          });
          return output as z.infer<typeof schema>;
        } catch (e) {
          if (attempt < 2 && isSchemaMismatch(e)) continue;
          const what = isSchemaMismatch(e) ? 'Chat completion (answer did not match the schema twice)' : 'Chat completion';
          throw modelError(what, baseURL, model, apiKey, e);
        }
      }
    },
  };
}
