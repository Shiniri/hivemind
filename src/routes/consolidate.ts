import { Hono } from 'hono';

export const consolidateRoutes = new Hono();

// Manual consolidate trigger for the own harness.
consolidateRoutes.post('/', (c) => c.text('Not implemented', 501));
