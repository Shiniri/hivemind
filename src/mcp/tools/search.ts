import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Agent } from '../../agents';
import { memoryKind } from '../../db/schema';
import type { ServerDeps } from '../../deps';
import { formatHits, semanticSearch, textSearch } from '../../memory/search';

const common = {
  kinds: z.array(z.enum(memoryKind.enumValues)).optional(),
  limit: z.number().int().min(1).max(20).default(8),
};

// The two read tools. Not registered without a read role.
export function registerSearchTools(server: McpServer, agent: Agent, deps: ServerDeps) {
  if (!agent.canReadPrivate && !agent.canReadShared) return;

  server.registerTool(
    'search_memory',
    {
      description: 'Search memories by meaning.',
      inputSchema: z.object({ query: z.string().min(1).max(500), ...common }),
    },
    async ({ query, kinds, limit }) => {
      const hits = await semanticSearch(
        agent,
        query,
        { kinds, limit, minSimilarity: deps.config.SEARCH_MIN_SIMILARITY },
        deps.embedder,
      );
      return { content: [{ type: 'text', text: formatHits(hits) }] };
    },
  );

  server.registerTool(
    'search_memory_text',
    {
      description: 'Search memories by wording (names, terms, quotes); tolerates typos.',
      inputSchema: z.object({ query: z.string().min(1).max(200), ...common }),
    },
    async ({ query, kinds, limit }) => {
      const hits = await textSearch(agent, query, { kinds, limit, minSimilarity: deps.config.TEXT_MIN_SIMILARITY });
      return { content: [{ type: 'text', text: formatHits(hits) }] };
    },
  );
}
