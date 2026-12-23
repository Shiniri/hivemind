import { Hono } from 'hono';
import { loadServerConfig } from './config';
import { mcpRoute } from './routes/mcp';
import { consolidateRoutes } from './routes/consolidate';

// Fail fast on missing settings, before serving anything.
export const config = loadServerConfig();

const app = new Hono();

app.get('/', (c) => c.text('hivemind'));
app.route('/api/mcp', mcpRoute);
app.route('/api/consolidate', consolidateRoutes);

// `bun src/index.ts` serves the default export (port 3000).
export default app;
