import { Hono } from 'hono';
import { mcpRoute } from './routes/mcp';
import { consolidateRoutes } from './routes/consolidate';

const app = new Hono();

app.get('/', (c) => c.text('hivemind'));
app.route('/api/mcp', mcpRoute);
app.route('/api/consolidate', consolidateRoutes);

// `bun src/index.ts` serves the default export (port 3000).
export default app;
