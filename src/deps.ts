import type { ServerConfig } from './config';
import { createEmbedder, type Embedder } from './models/embeddings';

// What the MCP tools need besides the agent. Built once per process.
export type ServerDeps = { config: ServerConfig; embedder: Embedder };

export function createServerDeps(config: ServerConfig): ServerDeps {
  return { config, embedder: createEmbedder(config) };
}
