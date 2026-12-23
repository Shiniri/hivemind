import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Agent } from '../../agents';
import { memoryKind, visibility } from '../../db/schema';
import type { ServerDeps } from '../../deps';
import { saveMemories } from '../../memory/save';

// The only write tool. Not registered without a write role; the visibility
// parameter only exists when the agent can write both.
export function registerSaveMemory(server: McpServer, agent: Agent, deps: ServerDeps) {
  if (!agent.canWritePrivate && !agent.canWriteShared) return;

  const base = { kind: z.enum(memoryKind.enumValues), content: z.string().min(1).max(2000) };
  const item =
    agent.canWritePrivate && agent.canWriteShared
      ? z.object({ ...base, visibility: z.enum(visibility.enumValues) })
      : z.object(base);

  server.registerTool(
    'save_memory',
    {
      description: 'Save new long-term memories, one item per point.',
      inputSchema: z.object({ items: z.array(item).min(1).max(20) }),
    },
    async ({ items }) => {
      const lines = await saveMemories(agent, items, {
        embedder: deps.embedder,
        dedupeThreshold: deps.config.DEDUPE_THRESHOLD,
      });
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    },
  );
}
