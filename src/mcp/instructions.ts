import type { Agent } from '../agents';

// Builds the MCP `instructions` text for an agent: usage protocol + preference core.
// Budget: ~2,000 chars (OpenClaw cap).
export const INSTRUCTIONS_BUDGET = 2000;

export async function buildInstructions(_agent: Agent): Promise<string> {
  // TODO
  return '';
}
