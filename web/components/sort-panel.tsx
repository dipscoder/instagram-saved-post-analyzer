'use client';

import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import { NO_CATEGORY } from '@/lib/library';
import {
  againQuoteUsd,
  fetchAgain,
  fetchUnsorted,
  fetchUnsuggested,
  isAgain,
  isTransient,
  quoteUsd,
  retryFailed,
  runKind,
  sortBatch,
  sortBatches,
  SortError,
  suggestQuoteUsd,
  type RunKind,
  type Unsorted,
} from '@/lib/sorting';
import { useArmed } from '@/lib/use-armed';

type Run = Unsorted & { index_attempts?: number };

type Phase =
  | { kind: 'idle' }
  | { kind: 'quoting'; run: RunKind }
  | { kind: 'confirm'; run: RunKind; posts: Run[] }
  | { kind: 'running'; run: RunKind; done: number; total: number }
  | {
      kind: 'finished';
      run: RunKind;
      /** Posts the run did something for: filed, made searchable or listened to. */
      done: number;
      unreadable: number;
      /** Posts the server tried and could not organise; recorded on each post with the reason. */
      failed: number;
      /** Filed with no category: waiting for the user in Needs a category. */
      unsure: number;
      /** Filed under a second category too. */
      twoCategories: number;
      usd: number;
      stopped: string | null;
    };

function usd(n: number): string {
  return n < 0.01 ? `$${n.toFixed(3)}` : `$${n.toFixed(2)}`;
}

function posts(n: number): string {
  return `${n.toLocaleString()} post${n === 1 ? '' : 's'}`;
}

const VERB: Record<RunKind, { button: string; running: string; done: string }> = {
  new: { button: 'Organise', running: 'Organising', done: 'Organised' },
  upgrade: { button: 'Improve search for', running: 'Improving search for', done: 'Improved search for' },
  suggest: { button: 'Get suggestions for', running: 'Getting suggestions for', done: 'Got suggestions for' },
  needs: { button: 'Organise again', running: 'Organising again', done: 'Organised again' },
  everything: { button: 'Re-organise', running: 'Re-organising', done: 'Re-organised' },
};

function priceOf(run: RunKind, list: Run[]): number {
  if (run === 'suggest') return suggestQuoteUsd(list.length);
  return isAgain(run) ? againQuoteUsd(list) : quoteUsd(list);
}

async function listFor(run: RunKind): Promise<Run[]> {
  if (run === 'suggest') return fetchUnsuggested();
  if (isAgain(run)) return fetchAgain(run);
  return (await fetchUnsorted()).filter((p) => runKind(p) === run);
}

/** What the Organise button and its menu ask the panel to start. */
export interface SortPanelHandle {
  quote: (run: RunKind) => void;
}

/**
 * Runs organising on the server, and takes no room on the page until asked. Asking (the
 * Organise button) opens a short question with the most the run can cost; nothing is spent
 * until its second press, which cannot be hit by a double-click. While a run goes, one slim
 * line under the title shows its progress and Stop; when it ends, the same line says what
 * happened and links to whatever needs the user.
 */
export function SortPanel({
  ref,
  onSorted,
  onRunning,
  onTriage,
  onShowFailed,
}: {
  ref?: Ref<SortPanelHandle>;
  onSorted: () => void;
  /** A run started or ended, so the Organise button can wait. */
  onRunning: (running: boolean) => void;
  /** Opens the one-post-at-a-time view for posts that need a category. */
  onTriage: () => void;
  /** Shows the posts that couldn't be organised. */
  onShowFailed: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const stop = useRef<AbortController | null>(null);
  const toast = useToast();

  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => onRunning(phase.kind === 'running'), [phase.kind, onRunning]);

  async function quote(run: RunKind) {
    if (phase.kind === 'running') return;
    setPhase({ kind: 'quoting', run });
    try {
      const list = await listFor(run);
      if (list.length === 0) {
        setPhase({ kind: 'idle' });
        toast('Nothing needs doing right now ✨');
        return;
      }
      setPhase((p) => (p.kind === 'quoting' ? { kind: 'confirm', run, posts: list } : p));
    } catch (e) {
      setPhase({ kind: 'idle' });
      toast((e as Error).message);
    }
  }
  useImperativeHandle(ref, () => ({ quote: (run) => void quote(run) }));

  async function start(run: RunKind, list: Run[]) {
    const controller = new AbortController();
    stop.current = controller;
    // Organise again files each post filed before this moment once; a resent batch bills nothing more.
    const againBefore = isAgain(run) ? new Date().toISOString() : null;
    let done = 0;
    let finished = 0;
    let unreadable = 0;
    let failed = 0;
    let spent = 0;
    let stopped: string | null = null;
    setPhase({ kind: 'running', run, done, total: list.length });

    // Posts given up on are part of the run the user just confirmed: put them back first. Free.
    if (isAgain(run) && list.some((p) => (p.index_attempts ?? 0) >= 3)) {
      try {
        await retryFailed();
      } catch {
        // They are skipped this run and stay as they were.
      }
    }

    let unsure = 0;
    let twoCategories = 0;
    const options = { suggest: run === 'suggest', againBefore };

    // Sends batches two at a time. Returns the posts that failed, for one more pass.
    const pass = async (batches: string[][], countProgress: boolean): Promise<string[]> => {
      const failedHere: string[] = [];
      let next = 0;
      const lane = async () => {
        while (next < batches.length && stopped === null) {
          const batch = batches[next++]!;
          if (controller.signal.aborted) {
            stopped = 'Stopped.';
            return;
          }
          try {
            const reply = await sendWithRetry(batch, controller.signal, options);
            finished += run === 'suggest' ? reply.suggested : Math.max(reply.sorted, reply.embedded, reply.transcribed);
            unsure += reply.unsure;
            twoCategories += reply.twoCategories;
            unreadable += reply.unreadable.length;
            failedHere.push(...reply.failed.filter((s) => !reply.unreadable.includes(s)));
            spent += reply.usd;
          } catch (e) {
            if (controller.signal.aborted) {
              stopped = 'Stopped.';
              return;
            }
            // A refusal (sign in, daily limit) ends the run; anything else fails only this batch.
            if (!isTransient(e)) {
              stopped = (e as Error).message;
              return;
            }
            failedHere.push(...batch);
          }
          if (countProgress) {
            done += batch.length;
            setPhase({ kind: 'running', run, done, total: list.length });
          }
        }
      };
      await Promise.all([lane(), lane()]);
      return failedHere;
    };

    const firstFailures = await pass(sortBatches(list), true);
    // One more go for whatever failed, one post per request, so nothing is left behind
    // quietly. A post filed by the first pass is never billed again.
    const retry = stopped === null && firstFailures.length ? await pass(firstFailures.map((s) => [s]), false) : firstFailures;
    failed = retry.length;

    stop.current = null;
    setPhase({ kind: 'finished', run, done: finished, unreadable, failed, unsure, twoCategories, usd: spent, stopped });
    // Failures are recorded on the posts too, so the counts change even when nothing was done.
    if (finished > 0 || failed > 0 || unreadable > 0) onSorted();
  }

  const asking = phase.kind === 'quoting' || phase.kind === 'confirm';
  const showing = phase.kind === 'running' || phase.kind === 'finished';

  return (
    <>
      <Dialog open={asking} onOpenChange={(o) => !o && asking && setPhase({ kind: 'idle' })}>
        <DialogContent aria-describedby={undefined}>
          {phase.kind === 'quoting' && (
            <>
              <DialogTitle className="text-base font-semibold">{title(phase.run, null)}</DialogTitle>
              <p className="mt-2 animate-pulse text-sm text-muted-foreground">Working out the price…</p>
            </>
          )}
          {phase.kind === 'confirm' && <Confirm phase={phase} onCancel={() => setPhase({ kind: 'idle' })} onStart={() => void start(phase.run, phase.posts)} />}
        </DialogContent>
      </Dialog>

      <AnimatePresence initial={false}>
        {showing && (
          <motion.div
            key="activity"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
            className="overflow-hidden"
          >
            <div className="mb-5 rounded-lg border px-3.5 py-2.5 text-[13px] text-muted-foreground">
              {phase.kind === 'running' && (
                <div className="flex items-center gap-3">
                  <span className="shrink-0 font-medium tabular-nums text-foreground">
                    {VERB[phase.run].running} {phase.done.toLocaleString()} of {posts(phase.total)}
                  </span>
                  <div className="h-1 min-w-12 flex-1 overflow-hidden rounded bg-border">
                    <div className="h-full bg-foreground transition-[width] duration-500 ease-out" style={{ width: `${(phase.done / Math.max(1, phase.total)) * 100}%` }} />
                  </div>
                  <Button size="sm" variant="ghost" className="-my-1 h-7" onClick={() => stop.current?.abort()}>
                    Stop
                  </Button>
                </div>
              )}
              {phase.kind === 'finished' && (
                <Summary phase={phase} onDone={() => setPhase({ kind: 'idle' })} onTriage={onTriage} onShowFailed={onShowFailed} />
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/**
 * What a run did and what it left for the user, in one line, each with the way to it: the
 * posts that need a category open one by one, the ones that couldn't be organised as a list.
 */
function Summary({
  phase,
  onDone,
  onTriage,
  onShowFailed,
}: {
  phase: Extract<Phase, { kind: 'finished' }>;
  onDone: () => void;
  onTriage: () => void;
  onShowFailed: () => void;
}) {
  const filing = phase.run !== 'upgrade' && phase.run !== 'suggest';
  const filed = filing ? phase.done - phase.unsure : 0;
  const link = 'font-medium text-foreground underline underline-offset-2';
  const parts: ReactNode[] = [];
  if (filing && filed > 0) parts.push(<span key="f">✅ {filed.toLocaleString()} filed</span>);
  if (filing && phase.twoCategories > 0) parts.push(<span key="t">➕ {phase.twoCategories.toLocaleString()} in two categories</span>);
  if (filing && phase.unsure > 0)
    parts.push(
      <button key="u" type="button" onClick={onTriage} className={link}>
        🤔 {phase.unsure.toLocaleString()} {phase.unsure === 1 ? 'needs' : 'need'} you
      </button>,
    );
  if (phase.failed > 0)
    parts.push(
      <button key="x" type="button" onClick={onShowFailed} className={link}>
        ⚠️ {phase.failed.toLocaleString()} couldn’t be organised
      </button>,
    );
  if (phase.unreadable > 0) parts.push(<span key="r">🫥 {phase.unreadable.toLocaleString()} had nothing to read</span>);
  return (
    <div className="flex items-start gap-3">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
        <span className="font-medium text-foreground">
          {phase.done > 0 ? `${VERB[phase.run].done} ${posts(phase.done)} for ${usd(phase.usd)}` : 'Nothing was done'}
          {phase.stopped && <span className="font-normal text-muted-foreground"> · {phase.stopped}</span>}
        </span>
        {parts}
      </div>
      <button type="button" onClick={onDone} aria-label="Dismiss" className="-m-1 rounded-md p-1 hover:bg-accent hover:text-foreground">
        <X className="size-4" />
      </button>
    </div>
  );
}

function title(run: RunKind, count: number | null): string {
  const n = count === null ? '' : ` ${posts(count)}`;
  switch (run) {
    case 'upgrade':
      return `Improve search for${n}?`;
    case 'suggest':
      return `Get suggestions for${n}?`;
    case 'needs':
      return `Ask the AI again about${n}?`;
    case 'everything':
      return `Re-organise${count === null ? ' everything' : ` all${n}`}?`;
    default:
      return `Organise${n}?`;
  }
}

/** What a run does, in a sentence, beside its price. */
function explain(run: RunKind): string {
  switch (run) {
    case 'upgrade':
      return 'Older posts get searchable by meaning, and reels by what is said in them. Their categories stay as they are.';
    case 'suggest':
      return 'The AI only picks likely categories for you to confirm; it changes nothing.';
    case 'needs':
      return `The AI reads every post in ${NO_CATEGORY} again and files the ones it is now sure of. Posts you put there yourself stay.`;
    case 'everything':
      return 'The AI reads every post again and replaces its category, summary and tags. Categories you chose yourself stay.';
    default:
      return 'The AI looks at each post and its picture, files it under a topic and writes a short summary, so you can find it by searching.';
  }
}

/**
 * The price, and the button that spends it. It only arms after a moment, so the second
 * click of a double-click on Organise never pays.
 */
function Confirm({ phase, onCancel, onStart }: { phase: Extract<Phase, { kind: 'confirm' }>; onCancel: () => void; onStart: () => void }) {
  const armed = useArmed();
  const price = usd(priceOf(phase.run, phase.posts));
  return (
    <>
      <DialogTitle className="text-base font-semibold">{title(phase.run, phase.posts.length)}</DialogTitle>
      <DialogDescription className="mt-2 text-sm leading-relaxed text-muted-foreground">{explain(phase.run)}</DialogDescription>
      <p className="mt-4 rounded-lg bg-muted/60 px-3 py-2.5 text-sm">
        At most <span className="font-semibold">{price}</span>
        <span className="text-muted-foreground">, usually much less. Reels cost a little more, because the AI listens to them.</span>
      </p>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button disabled={!armed} onClick={onStart}>
          {VERB[phase.run].button} {posts(phase.posts.length)}
        </Button>
      </div>
    </>
  );
}

/**
 * A rate limit or a server hiccup is temporary: wait and send the same batch again. A
 * rate limit gets a few tries; any other failure one, since the server may have billed it.
 */
async function sendWithRetry(batch: string[], signal: AbortSignal, options: { suggest: boolean; againBefore: string | null }) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sortBatch(batch, signal, options);
    } catch (e) {
      const limited = e instanceof SortError && e.status === 429;
      if (!isTransient(e)) throw e;
      if (attempt >= (limited ? 3 : 1)) throw e;
      await new Promise((resolve) => setTimeout(resolve, 5_000 * (attempt + 1)));
      if (signal.aborted) throw e;
    }
  }
}
