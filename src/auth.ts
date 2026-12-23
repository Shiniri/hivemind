import type { AuthInfo } from '@modelcontextprotocol/server';
import { and, eq, isNull } from 'drizzle-orm';
import { rolesOf, type Agent } from './agents';
import { db } from './db/client';
import { agents } from './db/schema';
import { hashToken } from './tokens';

// Token-to-agent lookup, independent of the MCP transport. Revoked agents don't match.
export async function findAgentByToken(token: string): Promise<Agent | undefined> {
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.tokenHash, hashToken(token)), isNull(agents.revokedAt)));
  return agent;
}

// Resolve an agent identity from its bearer token. Identity never comes from tool args.
// Returning undefined makes withMcpAuth answer 401.
export async function verifyAgentToken(_req: Request, bearerToken?: string): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined;
  const agent = await findAgentByToken(bearerToken);
  if (!agent) return undefined;
  return { token: bearerToken, clientId: agent.id, scopes: rolesOf(agent), extra: { agent } };
}

export function agentFromAuth(auth: AuthInfo | undefined): Agent {
  const agent = auth?.extra?.agent as Agent | undefined;
  if (!agent) throw new Error('No authenticated agent on the request');
  return agent;
}
