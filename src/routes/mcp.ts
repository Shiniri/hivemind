import { Hono } from 'hono';
import { createMcpHandler, withMcpAuth } from 'mcp-handler';
import { agentFromAuth, verifyAgentToken } from '../auth';
import type { ServerDeps } from '../deps';
import { buildInstructions } from '../mcp/instructions';
import { registerMemoryServer } from '../mcp/server';

// Instructions and tools depend on the authenticated agent, so the handler is built
// per request (mcp-handler 2.x is stateless).
export function createMcpRoute(deps: ServerDeps) {
  const handler = withMcpAuth(
    async (req) => {
      const agent = agentFromAuth(req.auth);
      const mcp = createMcpHandler((server) => registerMemoryServer(server, agent, deps), {
        serverInfo: { name: 'hivemind', version: '0.0.0' },
        instructions: await buildInstructions(agent, deps.config.INSTRUCTIONS_BUDGET),
      });
      return mcp(req);
    },
    verifyAgentToken,
    { required: true },
  );
  return new Hono().all('/', (c) => handler(c.req.raw));
}
