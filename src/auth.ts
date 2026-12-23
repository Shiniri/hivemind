import type { AuthInfo } from '@modelcontextprotocol/server';

// Resolve an agent identity from its bearer token. Identity never comes from tool args.
export async function verifyAgentToken(
  _req: Request,
  _bearerToken?: string,
): Promise<AuthInfo | undefined> {
  // TODO
  return undefined;
}
