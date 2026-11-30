'use client';

import type { Session } from '@supabase/supabase-js';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { clearLibrary, fetchSpend, type Spend } from '@/lib/account';
import { countCorrections, downloadCorrections } from '@/lib/corrections';
import type { Facets } from '@/lib/library';
import { supabase } from '@/lib/supabase';
import { readTheme, setTheme, type Theme } from '@/lib/theme';
import { cn } from '@/lib/utils';

function usd(n: number): string {
  return n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`;
}

/** Account, spend and the one destructive action: everything the extension used to hold. */
export function SettingsSheet({
  open,
  onOpenChange,
  session,
  facets,
  onCleared,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: Session;
  facets: Facets | null;
  onCleared: () => void;
}) {
  const [spend, setSpend] = useState<Spend | null>(null);
  const [spendError, setSpendError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [cleared, setCleared] = useState(false);
  const [corrections, setCorrections] = useState<number | null>(null);
  const [correctionsError, setCorrectionsError] = useState<string | null>(null);
  const [theme, setThemeState] = useState<Theme>('light');

  useEffect(() => {
    if (!open) return;
    setConfirming(false);
    setClearError(null);
    setCleared(false);
    setThemeState(readTheme());
    fetchSpend().then(setSpend, (e: Error) => setSpendError(e.message));
    countCorrections().then(setCorrections, () => setCorrections(null));
  }, [open]);

  const total = facets?.total ?? 0;
  // Posts the AI has read: filed, or filed as not sure. Not those never tried or given up on.
  const organised = facets ? facets.total - facets.unsorted - facets.failed : 0;
  const waiting = facets ? facets.needsLook : 0;

  async function clear() {
    setClearing(true);
    setClearError(null);
    try {
      await clearLibrary(session.user.id);
      setConfirming(false);
      setCleared(true);
      onCleared();
    } catch (e) {
      setClearError((e as Error).message);
    } finally {
      setClearing(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <div className="flex-1 overflow-y-auto p-6">
          <SheetTitle className="text-lg font-semibold tracking-tight">Settings</SheetTitle>
          <SheetDescription className="sr-only">Your account, what indexing has cost, and clearing your library.</SheetDescription>

          <Section title="Account">
            <div className="flex items-center justify-between gap-4">
              <span className="min-w-0 truncate text-sm">{session.user.email ?? ''}</span>
              <Button variant="outline" size="sm" onClick={() => void supabase.auth.signOut()}>
                Sign out
              </Button>
            </div>
          </Section>

          <Section title="Appearance">
            <div role="radiogroup" aria-label="Appearance" className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
              {(['light', 'dark', 'system'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={theme === t}
                  onClick={() => {
                    setTheme(t);
                    setThemeState(t);
                  }}
                  className={cn(
                    'h-8 rounded-md text-[13px] transition-colors',
                    theme === t ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {{ light: 'Light', dark: 'Dark', system: 'Match device' }[t]}
                </button>
              ))}
            </div>
          </Section>

          <Section title="Library">
            <Row label="Posts" value={total.toLocaleString()} />
            <Row label="Organised" value={organised.toLocaleString()} />
            <Row label="Needs a category" value={waiting.toLocaleString()} />
            <p className="pt-2 text-[13px] leading-relaxed text-muted-foreground">
              New posts come from the Saved Index extension: on a computer, open your saved posts on Instagram and press Find
              new posts.
            </p>
          </Section>

          <Section title="Spend">
            {spendError ? (
              <p className="text-[13px] text-destructive">{spendError}</p>
            ) : (
              <>
                <Row label="This month" value={spend ? usd(spend.monthUsd) : '…'} />
                <Row label="All time" value={spend ? usd(spend.usd) : '…'} />
                <p className="pt-2 text-[13px] leading-relaxed text-muted-foreground">
                  Organising costs about 7¢ per 100 posts, a little more for reels. You always see the price before anything is
                  spent.
                </p>
              </>
            )}
          </Section>

          <section className="mt-8 rounded-lg border border-destructive/30 p-4">
            <h2 className="text-[13px] font-semibold text-destructive">Clear library</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
              Erases every post, picture, collection, AI summary and category fix in your account, and in the extension the next
              time it syncs. Organising them again is paid again. Your spend record is kept. This can’t be undone.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-3">
              {confirming ? (
                // Cancel lands where Clear library was, so a double-click erases nothing.
                <>
                  <Button variant="ghost" size="sm" disabled={clearing} onClick={() => setConfirming(false)}>
                    Cancel
                  </Button>
                  <Button variant="destructive" size="sm" disabled={clearing} onClick={() => void clear()}>
                    {clearing ? 'Clearing…' : `Erase ${total.toLocaleString()} posts and ${organised.toLocaleString()} summaries`}
                  </Button>
                </>
              ) : (
                <Button variant="outline" size="sm" className="text-destructive" disabled={total === 0} onClick={() => setConfirming(true)}>
                  Clear library
                </Button>
              )}
            </div>
            {cleared && <p className="pt-2 text-[13px]">Library cleared.</p>}
            {clearError && <p className="pt-2 text-[13px] text-destructive">{clearError}</p>}
          </section>

          <details className="mt-6 border-t pt-5">
            <summary className="cursor-pointer text-[13px] font-semibold text-muted-foreground hover:text-foreground">For developers</summary>
            <div className="pt-3">
              <Row label="Categories you fixed" value={corrections === null ? '…' : corrections.toLocaleString()} />
              <p className="pt-2 text-[13px] leading-relaxed text-muted-foreground">
                Each fix is a real mistake to measure the AI against. Download them to run the accuracy eval on your own posts.
              </p>
              <div className="pt-3">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!corrections}
                  onClick={() => downloadCorrections().catch((e: Error) => setCorrectionsError(e.message))}
                >
                  Download corrections
                </Button>
              </div>
              {correctionsError && <p className="pt-2 text-[13px] text-destructive">{correctionsError}</p>}
            </div>
          </details>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6 border-t pt-5">
      <h2 className="mb-2 text-[13px] font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate tabular-nums">{value}</span>
    </div>
  );
}
