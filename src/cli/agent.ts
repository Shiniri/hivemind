// Admin CLI: bun run agent <create|list|revoke|rotate> ...
import { parseArgs } from 'node:util';
import { connectAdmin, createAgent, listAgents, revokeAgent, rotateToken } from '../admin/agents';
import { ROLES } from '../agents';

const USAGE = `Usage:
  bun run agent create <name> --roles ${Object.keys(ROLES).join(',')}
  bun run agent list
  bun run agent revoke <name>
  bun run agent rotate <name>`;

const { positionals, values } = parseArgs({
  args: Bun.argv.slice(2),
  options: { roles: { type: 'string' } },
  allowPositionals: true,
});
const [command, name] = positionals;

function requireName(): string {
  if (!name) throw new Error(`Missing agent name\n\n${USAGE}`);
  return name;
}

const { db, close } = connectAdmin();
try {
  switch (command) {
    case 'create': {
      const { agent, token } = await createAgent(db, requireName(), values.roles);
      console.log(`Created agent "${agent.name}" (${agent.id}).`);
      console.log(`Token (shown once, store it now):\n${token}`);
      break;
    }
    case 'list': {
      const rows = await listAgents(db);
      if (rows.length === 0) console.log('No agents.');
      else console.table(rows);
      break;
    }
    case 'revoke':
      await revokeAgent(db, requireName());
      console.log(`Revoked agent "${name}". Its memories stay.`);
      break;
    case 'rotate': {
      const token = await rotateToken(db, requireName());
      console.log(`New token for "${name}" (shown once; the old one no longer works):\n${token}`);
      break;
    }
    default:
      throw new Error(USAGE);
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await close();
}
