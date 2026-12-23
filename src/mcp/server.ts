import type { McpServer } from '@modelcontextprotocol/server';
import type { Agent } from '../agents';
import type { ServerDeps } from '../deps';
import { registerSaveMemory } from './tools/save';

// Register memory tools for the authenticated agent. Keep the tool surface small:
// each tool is only registered when the agent's roles allow it.
export function registerMemoryServer(server: McpServer, agent: Agent, deps: ServerDeps) {
  registerSaveMemory(server, agent, deps);
  // TODO tools: search_memory, search_memory_text
}
