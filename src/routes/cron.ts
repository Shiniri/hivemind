import { Hono } from 'hono';

export const cronRoutes = new Hono();

// Scheduled consolidation run, triggered by Vercel Cron (see vercel.json).
cronRoutes.get('/consolidate', (c) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || c.req.header('Authorization') !== `Bearer ${secret}`) {
    return c.text('Unauthorized', 401);
  }
  // TODO: consolidation run
  return c.json({ ok: true });
});
