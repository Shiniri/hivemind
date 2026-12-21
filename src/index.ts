import { Hono } from 'hono';
import { mcpRoute } from './routes/mcp';
import { cronRoutes } from './routes/cron';
import { consolidateRoutes } from './routes/consolidate';

const app = new Hono();

app.get('/', (c) => c.text('hivemind'));
app.route('/api/mcp', mcpRoute);
app.route('/api/cron', cronRoutes);
app.route('/api/consolidate', consolidateRoutes);

// Vercel runs the default export as a function; `bun src/index.ts` serves it locally.
export default app;
