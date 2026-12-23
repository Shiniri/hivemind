import type { McpServer } from '@modelcontextprotocol/server';
import type { Agent } from '../agents';
import type { ServerDeps } from '../deps';
import { registerSaveMemory } from './tools/save';
import { registerSearchTools } from './tools/search';

// Register memory tools for the authenticated agent. Keep the tool surface small:
// each tool is only registered when the agent's roles allow it.
export function registerMemoryServer(server: McpServer, agent: Agent, deps: ServerDeps) {
  registerSearchTools(server, agent, deps);
  registerSaveMemory(server, agent, deps);
}
