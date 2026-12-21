// stdio shim for harnesses without HTTP MCP support. Agent token comes from HIVEMIND_TOKEN.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { registerMemoryServer } from './mcp/server';

serveStdio(() => {
  // TODO: resolve agent from process.env.HIVEMIND_TOKEN, build instructions
  const server = new McpServer({ name: 'hivemind', version: '0.0.0' });
  registerMemoryServer(server);
  return server;
});
