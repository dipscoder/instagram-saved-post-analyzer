/**
 * Files one post with OpenAI: the first reader describes it, the second decides its
 * category from the post and those notes, and `judge` files from both (see decide.ts).
 *
 * The OpenAI call is passed in, so the `sort` function, the eval and `npm run verify`
 * (with a fake) all run exactly this.
 */

import type { ModelResult } from '@saved-index/shared/filing';
import {
  costUsd,
  decisionsBody,
  judge,
  readDecisions,
  readSummaries,
  summaryBody,
  usageOf,
  withNotes,
  type Decision,
  type Judged,
} from './decide';

export type Call = (endpoint: 'responses' | 'decisions', body: object) => Promise<{ reply: unknown; status: number }>;

export interface OneFiling {
  /** Null when neither reader answered: the post failed this time. */
  judged: Judged | null;
  usd: number;
  /** OpenAI was rate limiting: not the post's fault, so not held against it. */
  busy: boolean;
}

export async function fileOne(text: string, image: string | undefined, call: Call): Promise<OneFiling> {
  const described = await call('responses', summaryBody({ posts: [{ id: 0, text }], image }));
  const notes: ModelResult | undefined = readSummaries(described.reply).find((r) => Number(r.id) === 0) ?? readSummaries(described.reply)[0];
  const decided = await call('decisions', decisionsBody({ posts: [{ id: 0, text: withNotes(text, notes) }], image }));
  const decision: Decision | undefined = readDecisions(decided.reply).get(0);
  return {
    judged: judge(decision, notes),
    usd: costUsd(usageOf(decided.reply), usageOf(described.reply)),
    busy: described.status === 429 || decided.status === 429,
  };
}

/**
 * Only the category decision, from what is already known about a post (its stored summary
 * and tags as the notes). For suggestions, which rewrite nothing.
 */
export async function decideOne(
  text: string,
  notes: Pick<ModelResult, 'summary' | 'tags'> | undefined,
  image: string | undefined,
  call: Call,
): Promise<{ decision: Decision | undefined; usd: number; busy: boolean }> {
  const decided = await call('decisions', decisionsBody({ posts: [{ id: 0, text: withNotes(text, notes as ModelResult | undefined) }], image }));
  return {
    decision: readDecisions(decided.reply).get(0),
    usd: costUsd(usageOf(decided.reply), { inputTokens: 0, outputTokens: 0 }),
    busy: decided.status === 429,
  };
}

/** Runs `work` over `items`, at most `limit` at a time, keeping their order. */
export async function inParallel<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]!);
    }
  });
  await Promise.all(lanes);
  return out;
}
