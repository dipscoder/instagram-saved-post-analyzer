'use client';

import { ArrowRight, CircleHelp } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Tooltip } from '@/components/ui/tooltip';

/** The few things people ask, in the order they meet them: collect, organise, find, fix. */
const ANSWERS: { emoji: string; title: string; body: string }[] = [
  {
    emoji: '📥',
    title: 'Add new saves',
    body: 'On a computer, open Instagram in Chrome, go to your profile, then Saved, then All posts, and press Find new posts on the Saved Index bar. New posts show up here as they’re found.',
  },
  {
    emoji: '✨',
    title: 'Organise them',
    body: 'Press Organise. The AI looks at each post and its picture, files it under a topic and writes a short summary. It costs about 7¢ per 100 posts, and you always see the price first.',
  },
  {
    emoji: '🔎',
    title: 'Find anything',
    body: 'Search the way you remember it, like “cafe in Ahmedabad” or “that gym split”. Pick a category first to search only inside it.',
  },
  {
    emoji: '🤔',
    title: 'Needs a category',
    body: 'Posts the AI wasn’t sure about wait here. Press Sort one by one and choose for each in a tap.',
  },
  {
    emoji: '✏️',
    title: 'Fix a category',
    body: 'Tap the category under any post and pick another. It’s free, it sticks, and Undo puts it back.',
  },
  {
    emoji: '📱',
    title: 'On your phone',
    body: 'Browsing, search and fixing work everywhere. Only finding new saves needs the extension, in Chrome on a computer.',
  },
];

const KEYS: [string, string][] = [
  ['⌘ K', 'Search'],
  ['← →', 'Previous or next post, in a post'],
  ['1 2 3', 'Pick a suggestion, in Sort one by one'],
  ['S', 'Skip, in Sort one by one'],
  ['Esc', 'Close'],
];

/** Help, from the ? in the header: short answers, the keyboard, and the deeper page. */
export function HelpMenu() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip label="Help">
        <Button variant="ghost" size="icon" aria-label="Help" onClick={() => setOpen(true)}>
          <CircleHelp />
        </Button>
      </Tooltip>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent>
          <div className="flex-1 overflow-y-auto p-6">
            <SheetTitle className="text-lg font-semibold tracking-tight">Help</SheetTitle>
            <SheetDescription className="mt-1 text-[13px] text-muted-foreground">Everything you saved on Instagram, easy to find again.</SheetDescription>
            <ol className="mt-6 space-y-5">
              {ANSWERS.map((a) => (
                <li key={a.title} className="flex gap-3">
                  <span aria-hidden className="text-lg leading-6">{a.emoji}</span>
                  <div>
                    <p className="text-sm font-medium">{a.title}</p>
                    <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{a.body}</p>
                  </div>
                </li>
              ))}
            </ol>
            <section className="mt-8 border-t pt-5 max-md:hidden">
              <h2 className="mb-2 text-[13px] font-semibold">Keyboard</h2>
              <dl className="space-y-1.5 text-[13px]">
                {KEYS.map(([key, what]) => (
                  <div key={key} className="flex items-center justify-between gap-4">
                    <dt className="text-muted-foreground">{what}</dt>
                    <dd>
                      <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[11px]">{key}</kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
            <Link
              href="/how-it-works"
              className="mt-8 flex items-center justify-between rounded-lg border p-4 text-sm transition-colors hover:bg-accent"
            >
              <span>
                <span className="block font-medium">How organising works</span>
                <span className="block text-[13px] text-muted-foreground">Each step, what it costs, and one of your posts taken apart.</span>
              </span>
              <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
