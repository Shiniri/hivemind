// Pure rendering of the instructions text, shared by the MCP server and the consolidation run.
import type { RoleFlags } from '../agents';
import template from './protocol.txt' with { type: 'text' };

export const CORE_HEADING = 'Core preferences (always apply):';

type Tag = 'read' | 'write' | 'both-write';
const allows: Record<Tag, (a: RoleFlags) => boolean> = {
  read: (a) => a.canReadPrivate || a.canReadShared,
  write: (a) => a.canWritePrivate || a.canWriteShared,
  'both-write': (a) => a.canWritePrivate && a.canWriteShared,
};

// The protocol lines from protocol.txt that apply to the agent's roles.
export function renderProtocol(agent: RoleFlags): string {
  const lines: string[] = [];
  for (const raw of template.split('\n')) {
    if (raw.startsWith('#') || raw.trim() === '') continue;
    const match = raw.match(/^\[(read|write|both-write)\] (.*)$/);
    if (!match) lines.push(raw);
    else if (allows[match[1] as Tag](agent)) lines.push(match[2]!);
  }
  return lines.join('\n');
}

export type CoreItem = { content: string; importance: number };

// Fits core preferences into `space` characters (heading included). Items are kept
// from the highest importance down and never cut mid-item. Shared with the
// consolidation run, which uses `dropped` to decide what to take out of the core.
export function renderCore(items: CoreItem[], space: number): { text: string; dropped: CoreItem[] } {
  const sorted = [...items].sort((a, b) => b.importance - a.importance);
  let text = '';
  const dropped: CoreItem[] = [];
  for (const item of sorted) {
    const next = `${text || CORE_HEADING}\n- ${item.content}`;
    if (dropped.length === 0 && next.length <= space) text = next;
    else dropped.push(item);
  }
  return { text, dropped };
}

// Space left for the core after the protocol and the blank line between them.
export const coreSpace = (protocol: string, budget: number) => budget - protocol.length - 2;
