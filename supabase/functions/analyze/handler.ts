/**
 * POST /functions/v1/analyze: files up to 25 posts for the signed-in caller, paid from
 * the OpenAI key held in this project's secrets.
 *
 * The caller's own session is used for everything it does in the database, so Row Level
 * Security still applies: it reads only the caller's usage and can only add to it. The
 * OpenAI key is read from the environment, used as a request header, and never echoed.
 *
 *   200 { results, usd, model }
 *   400 bad request · 401 not signed in · 402 daily limit reached
 *   429 OpenAI is rate limiting (retry) · 502 OpenAI failed · 500 not configured
 */

import { BadRequest, MODEL_LABEL, parseRequest } from './decide';
import { fileOne, inParallel, type Call } from './file-one';
import { callerOf, capReached, error, openai, recordUsage, spentToday } from '../_shared/server';

export interface Env {
  supabaseUrl: string;
  openaiKey: string;
  /** Per user, per UTC day. */
  capUsd: number;
}

export async function handle(req: Request, env: Env): Promise<Response> {
  if (req.method !== 'POST') return error(405, 'Use POST.');
  if (!env.openaiKey || !env.supabaseUrl) return error(500, 'Analysis is not set up on the server yet.');

  const who = await callerOf(req, env.supabaseUrl);
  if (!who) return error(401, 'Sign in first.');
  const { caller } = who;

  let body;
  try {
    body = parseRequest(await req.json());
  } catch (err) {
    return error(400, err instanceof BadRequest ? err.message : 'The request is not valid JSON.');
  }

  const spent = await spentToday(env.supabaseUrl, caller);
  if (spent === null) return error(502, 'Could not read today’s usage. Try again shortly.');
  if (spent >= env.capUsd) {
    return error(402, capReached(env.capUsd));
  }

  // Each post alone, as `sort` files them (see file-one.ts).
  const call: Call = (endpoint, b) => openai(endpoint, b, env.openaiKey);
  const filings = await inParallel(body.posts, 8, (p) => fileOne(p.text, body.image, call));
  const usd = filings.reduce((sum, f) => sum + f.usd, 0);
  if (usd > 0) await recordUsage(env.supabaseUrl, caller, usd, body.posts.length);

  const results = filings.flatMap((f, i) => (f.judged ? [{ ...f.judged.result, id: body.posts[i]!.id }] : []));
  if (!results.length) {
    const status = filings.some((f) => f.busy) ? 429 : 502;
    return error(status, status === 429 ? 'OpenAI is busy. Retrying shortly.' : 'OpenAI did not answer.');
  }
  return Response.json({ results, usd, model: MODEL_LABEL });
}
