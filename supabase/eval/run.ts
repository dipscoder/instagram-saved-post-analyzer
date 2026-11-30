/**
 * `npm run eval`: files every post in labeled.json exactly as the `sort` function does
 * (each post alone: described, then decided; see analyze/file-one.ts) and reports how many
 * land in the right category.
 *
 *   npm run eval                 the free keyword rules only, as a baseline; no key needed
 *   OPENAI_API_KEY=… npm run eval -- --model
 *                                the full pipeline; costs about a tenth of a cent
 *   npm run eval -- --with /path/to/saved-index-corrections.json
 *                                adds the categories you fixed in the web app (Settings →
 *                                Download corrections): real mistakes, on your own posts.
 *                                Keep that file out of the repository; it is your library.
 *
 * The key is read from the environment of your own shell and sent only to OpenAI. Never
 * put it in a file in this repository.
 */

import { filedFromResult, signature, type FilingInput } from '@saved-index/shared/filing';
import { classifyByRules, UNCATEGORIZED } from '@saved-index/shared/taxonomy';
import { fileOne } from '../functions/analyze/file-one';
import labeled from './labeled.json';
import { report, score, type Labeled, type Outcome } from './score';

declare const process: { argv: string[]; env: Record<string, string | undefined>; exit(code: number): never };

const useModel = process.argv.includes('--model');
const extra = process.argv[process.argv.indexOf('--with') + 1];
const posts = [...(labeled.posts as Labeled[]), ...(process.argv.includes('--with') ? await readCases(extra) : [])];
const key = process.env['OPENAI_API_KEY'];
if (useModel && !key) {
  console.error('Set OPENAI_API_KEY in your shell to run the model. Rules only: npm run eval');
  process.exit(1);
}

const input = (p: Labeled): FilingInput => ({
  handle: p.handle,
  caption: p.caption,
  hashtags: p.hashtags,
  altText: null,
  isVideo: false,
  durationSec: null,
  audioTrackName: null,
});
const asCategory = (c: string | null) => (c && c !== UNCATEGORIZED ? c : null);

const outcomes: Outcome[] = [];
let usd = 0;
for (const p of posts) {
  if (!useModel) {
    const hit = classifyByRules(input(p));
    outcomes.push({ id: p.id, expected: p.expected, got: hit ? asCategory(hit.category) : null, byRules: true });
    continue;
  }
  const one = await fileOne(signature(input(p)), undefined, call);
  usd += one.usd;
  const got = one.judged ? asCategory(filedFromResult(input(p), one.judged.result).category) : null;
  outcomes.push({ id: p.id, expected: p.expected, got, also: got ? one.judged?.also ?? null : null, byRules: false });
}

console.log(useModel ? 'Full pipeline: each post described, then decided\n' : 'Keyword rules only (free). Add --model for the full pipeline.\n');
console.log(report(score(outcomes), usd));

/** Eval cases from a corrections file. Loaded at run time, so it is never bundled in. */
async function readCases(path: string | undefined): Promise<Labeled[]> {
  if (!path) {
    console.error('Name the file: npm run eval -- --with /path/to/saved-index-corrections.json');
    process.exit(1);
  }
  const fs = (await import('node:fs' as string)) as { readFileSync(p: string, encoding: 'utf8'): string };
  const cases = (JSON.parse(fs.readFileSync(path, 'utf8')) as { posts?: Labeled[] }).posts ?? [];
  console.log(`+ ${cases.length} of your corrections\n`);
  return cases;
}

async function call(endpoint: string, body: object): Promise<{ reply: unknown; status: number }> {
  const res = await fetch(`https://api.openai.com/v1/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    console.error(`OpenAI ${endpoint} ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return { reply: null, status: res.status };
  }
  return { reply: await res.json(), status: res.status };
}
