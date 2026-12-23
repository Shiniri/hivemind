import type { McpServer } from '@modelcontextprotocol/server';
import type { Agent } from '../agents';

// Register memory tools for the authenticated agent. Keep the tool surface small.
// Tools run all DB access through withAgent(agent.id, ...).
export function registerMemoryServer(_server: McpServer, _agent: Agent) {
  // TODO tools: search_memory, search_memory_text, save_memory
}
