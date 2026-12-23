import { Hono } from 'hono';
import { createMcpHandler, withMcpAuth } from 'mcp-handler';
import { verifyAgentToken } from '../auth';
import { buildInstructions } from '../mcp/instructions';
import { registerMemoryServer } from '../mcp/server';

export const mcpRoute = new Hono();

// Instructions depend on the authenticated agent, so the handler is built per request
// (mcp-handler 2.x is stateless).
const handler = withMcpAuth(
  async (req) => {
    const agent = null; // TODO: read agent from auth info
    const mcp = createMcpHandler(registerMemoryServer, {
      serverInfo: { name: 'hivemind', version: '0.0.0' },
      instructions: await buildInstructions(agent),
    });
    return mcp(req);
  },
  verifyAgentToken,
  { required: true },
);

mcpRoute.all('/', (c) => handler(c.req.raw));
