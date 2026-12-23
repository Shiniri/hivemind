import { Hono } from 'hono';
import { createMcpHandler, withMcpAuth } from 'mcp-handler';
import { agentFromAuth, verifyAgentToken } from '../auth';
import { buildInstructions } from '../mcp/instructions';
import { registerMemoryServer } from '../mcp/server';

export const mcpRoute = new Hono();

// Instructions and tools depend on the authenticated agent, so the handler is built
// per request (mcp-handler 2.x is stateless).
const handler = withMcpAuth(
  async (req) => {
    const agent = agentFromAuth(req.auth);
    const mcp = createMcpHandler((server) => registerMemoryServer(server, agent), {
      serverInfo: { name: 'hivemind', version: '0.0.0' },
      instructions: await buildInstructions(agent),
    });
    return mcp(req);
  },
  verifyAgentToken,
  { required: true },
);

mcpRoute.all('/', (c) => handler(c.req.raw));
