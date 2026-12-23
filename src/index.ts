import { Hono } from 'hono';
import { loadServerConfig } from './config';
import { createServerDeps } from './deps';
import { createMcpRoute } from './routes/mcp';
import { consolidateRoutes } from './routes/consolidate';

// Fail fast on missing settings, before serving anything.
const deps = createServerDeps(loadServerConfig());

const app = new Hono();

app.get('/', (c) => c.text('hivemind'));
app.route('/api/mcp', createMcpRoute(deps));
app.route('/api/consolidate', consolidateRoutes);

// `bun src/index.ts` serves the default export (port 3000).
export default app;
