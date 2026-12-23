import type { agents } from './db/schema';

export type Agent = typeof agents.$inferSelect;

// Role names as used by the CLI and in AuthInfo scopes, mapped to the agents columns.
export const ROLES = {
  'private-read': 'canReadPrivate',
  'private-write': 'canWritePrivate',
  'shared-read': 'canReadShared',
  'shared-write': 'canWriteShared',
} as const;

export type Role = keyof typeof ROLES;
export type RoleFlags = { [K in (typeof ROLES)[Role]]: boolean };

export function rolesOf(agent: RoleFlags): Role[] {
  return (Object.keys(ROLES) as Role[]).filter((role) => agent[ROLES[role]]);
}

// Parses "private-read,shared-write" into role flags. Throws on unknown or missing roles.
export function parseRoles(input: string | undefined): RoleFlags {
  const names = (input ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (names.length === 0) throw new Error(`At least one role is required: ${Object.keys(ROLES).join(', ')}`);
  const unknown = names.filter((n) => !(n in ROLES));
  if (unknown.length) throw new Error(`Unknown role(s): ${unknown.join(', ')}`);
  const flags = { canReadPrivate: false, canWritePrivate: false, canReadShared: false, canWriteShared: false };
  for (const n of names) flags[ROLES[n as Role]] = true;
  return flags;
}
