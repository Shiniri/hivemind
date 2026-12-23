// The LLM decisions the consolidation run needs, behind an interface so tests can mock them.
import { z } from 'zod';
import type { Chat } from '../models/chat';

// "merge": same visibility, write one merged text. "cover": private A vs shared B, never merge
// text (private wording must not reach a shared item), only say whether B covers A completely.
export type PairInput = { a: string; b: string; mode: 'merge' | 'cover' };
export type PairVerdict = { same: boolean; merged: string | null; sharedCoversPrivate: boolean | null };

// requiresFullCover: the new preference is shared and the older one private.
export type PreferenceInput = { text: string; candidates: { text: string; requiresFullCover: boolean }[] };
export type PreferenceVerdict = {
  general: boolean;
  importance: number;
  replaces: { candidate: number; coversCompletely: boolean }[];
};

export type CoreCandidate = { text: string; importance: number; lastConfirmedAt: Date };

export interface Judge {
  duplicates(pairs: PairInput[]): Promise<PairVerdict[]>;
  preferences(items: PreferenceInput[]): Promise<PreferenceVerdict[]>;
  // Returns indexes of the items to take out of the core.
  trimCore(items: CoreCandidate[], space: number): Promise<number[]>;
}

const BATCH = 20;

async function inBatches<I, O>(items: I[], run: (batch: I[]) => Promise<O[]>): Promise<O[]> {
  const out: O[] = [];
  for (let i = 0; i < items.length; i += BATCH) out.push(...(await run(items.slice(i, i + BATCH))));
  return out;
}

// Maps answers back by index; anything the model left out gets the fallback.
function byIndex<T extends { index: number }, O>(answers: T[], count: number, fallback: O, pick: (a: T) => O): O[] {
  const found = new Map(answers.map((a) => [a.index, a]));
  return Array.from({ length: count }, (_, i) => (found.has(i) ? pick(found.get(i)!) : fallback));
}

const DUPLICATES_PROMPT = `You deduplicate an agent memory store. For each pair, decide whether A and B say the same thing.
- mode "merge": if they say the same thing, write one concise merged text that keeps every detail from both. Otherwise merged is null.
- mode "cover": A is private, B is shared. Never write merged text (merged is null). Set sharedCoversPrivate to true only if B contains every piece of information in A.
For mode "merge", sharedCoversPrivate is null. Answer for every pair index.`;

const PREFERENCES_PROMPT = `You sort a user's preferences for an AI agent.
For each new preference:
- general: true if it applies to every conversation (e.g. tone, language, format), false if it only applies in specific situations (e.g. "when reviewing code, ...").
- importance: 1 (minor) to 10 (essential).
- replaces: older preferences (by candidate index) that the new one contradicts or updates. For a candidate with requiresFullCover, also say whether the new preference covers it completely (coversCompletely); otherwise coversCompletely is true.
Answer for every preference index.`;

const CORE_PROMPT = `An agent's core preferences no longer fit their character budget. Choose which to take out of the core (they stay searchable).
Remove the preferences that have gone unconfirmed the longest and have the lowest importance first. Remove as few as needed so the rest fits.`;

const user = (content: unknown) => ({ role: 'user' as const, content: JSON.stringify(content) });

export function createLlmJudge(chat: Chat): Judge {
  return {
    duplicates: (pairs) =>
      inBatches(pairs, async (batch) => {
        const schema = z.object({
          verdicts: z.array(
            z.object({
              index: z.number().int(),
              same: z.boolean(),
              merged: z.string().nullable(),
              sharedCoversPrivate: z.boolean().nullable(),
            }),
          ),
        });
        const { verdicts } = await chat.complete(
          [{ role: 'system', content: DUPLICATES_PROMPT }, user(batch.map((p, index) => ({ index, ...p })))],
          schema,
        );
        return byIndex(verdicts, batch.length, { same: false, merged: null, sharedCoversPrivate: null }, (v) => ({
          same: v.same,
          merged: v.merged,
          sharedCoversPrivate: v.sharedCoversPrivate,
        }));
      }),

    preferences: (items) =>
      inBatches(items, async (batch) => {
        const schema = z.object({
          verdicts: z.array(
            z.object({
              index: z.number().int(),
              general: z.boolean(),
              importance: z.number().int().min(1).max(10),
              replaces: z.array(z.object({ candidate: z.number().int(), coversCompletely: z.boolean() })),
            }),
          ),
        });
        const input = batch.map((p, index) => ({
          index,
          text: p.text,
          candidates: p.candidates.map((c, candidate) => ({ candidate, ...c })),
        }));
        const { verdicts } = await chat.complete([{ role: 'system', content: PREFERENCES_PROMPT }, user(input)], schema);
        return byIndex(verdicts, batch.length, { general: false, importance: 5, replaces: [] }, (v) => ({
          general: v.general,
          importance: v.importance,
          replaces: v.replaces,
        }));
      }),

    async trimCore(items, space) {
      const schema = z.object({ remove: z.array(z.number().int()) });
      const input = {
        budgetChars: space,
        preferences: items.map((p, index) => ({
          index,
          text: p.text,
          importance: p.importance,
          lastConfirmedAt: p.lastConfirmedAt.toISOString(),
        })),
      };
      const { remove } = await chat.complete([{ role: 'system', content: CORE_PROMPT }, user(input)], schema);
      return remove;
    },
  };
}
