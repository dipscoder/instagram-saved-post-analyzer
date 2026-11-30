'use client';

import * as Menu from '@radix-ui/react-dropdown-menu';
import { ChevronDown, Lightbulb, RefreshCw, Search, Sparkles, TriangleAlert, Workflow } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { NO_CATEGORY, type Facets } from '@/lib/library';
import type { RunKind } from '@/lib/sorting';
import { cn } from '@/lib/utils';

/**
 * Every way to organise, behind one button beside the page title. When there are new posts
 * the button says so and organises them with one press; everything else is in its menu.
 * Each choice only asks: a dialog shows the price and waits before anything is spent.
 */
export function OrganiseMenu({
  facets,
  busy,
  onPick,
  onShowFailed,
}: {
  facets: Facets;
  /** A run is going: nothing else starts until it ends. */
  busy: boolean;
  onPick: (run: RunKind) => void;
  onShowFailed: () => void;
}) {
  const fresh = facets.unsorted;
  const upgrades = facets.unembedded + facets.untranscribed;
  const n = (count: number) => count.toLocaleString();
  return (
    <div className="flex">
      {fresh > 0 && (
        <Button size="sm" disabled={busy} onClick={() => onPick('new')} className="rounded-r-none">
          <Sparkles />
          Organise {n(fresh)}
          <span className="-ml-1 max-sm:hidden">new</span>
        </Button>
      )}
      <Menu.Root>
        <Menu.Trigger asChild>
          <Button
            variant={fresh > 0 ? 'default' : 'outline'}
            size="sm"
            disabled={busy}
            aria-label={fresh > 0 ? 'More ways to organise' : undefined}
            className={cn(fresh > 0 && 'rounded-l-none border-l border-background/20 px-2')}
          >
            {fresh === 0 && (
              <>
                <Sparkles />
                Organise
              </>
            )}
            <ChevronDown className={cn(fresh === 0 && 'opacity-50')} />
          </Button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            align="end"
            sideOffset={6}
            collisionPadding={12}
            className="z-[60] w-[min(20rem,calc(100vw-24px))] rounded-lg border bg-popover p-1 text-[13px] text-popover-foreground shadow-lg data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
          >
            {fresh > 0 && (
              <Item icon={<Sparkles />} title={`Organise ${n(fresh)} new`} onSelect={() => onPick('new')}>
                Posts you saved since last time.
              </Item>
            )}
            {facets.failed > 0 && (
              <Item icon={<TriangleAlert />} title={`${n(facets.failed)} couldn’t be organised`} onSelect={onShowFailed}>
                See why, and try again or choose a category.
              </Item>
            )}
            {facets.needsLook > 0 && (
              <Item icon={<Sparkles />} title={`Ask again about ${NO_CATEGORY}`} onSelect={() => onPick('needs')}>
                The AI reads those {n(facets.needsLook)} again and files the ones it’s now sure of.
              </Item>
            )}
            <Item icon={<RefreshCw />} title={`Re-organise all ${n(facets.total)}`} onSelect={() => onPick('everything')}>
              Reads every post afresh. Categories you chose stay.
            </Item>
            {(upgrades > 0 || facets.unsuggested > 0) && <Menu.Separator className="my-1 h-px bg-border" />}
            {upgrades > 0 && (
              <Item icon={<Search />} title={`Improve search for ${n(upgrades)}`} onSelect={() => onPick('upgrade')}>
                Optional. Older posts become findable by meaning{facets.untranscribed > 0 ? ' and by what’s said in reels' : ''}.
              </Item>
            )}
            {facets.unsuggested > 0 && (
              <Item icon={<Lightbulb />} title={`Get suggestions for ${n(facets.unsuggested)}`} onSelect={() => onPick('suggest')}>
                Likely categories for posts in {NO_CATEGORY}, for you to confirm.
              </Item>
            )}
            <Menu.Separator className="my-1 h-px bg-border" />
            <p className="px-3 pb-1 pt-1.5 text-[12px] text-muted-foreground">You always see the price before anything is spent.</p>
            <Menu.Item asChild className="flex h-9 items-center gap-2 rounded-md px-3 outline-none data-[highlighted]:bg-accent">
              <Link href="/how-it-works">
                <Workflow className="size-4" />
                How organising works
              </Link>
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}

function Item({ icon, title, children, onSelect }: { icon: ReactNode; title: string; children: ReactNode; onSelect: () => void }) {
  return (
    <Menu.Item onSelect={onSelect} className="flex gap-3 rounded-md px-3 py-2 outline-none data-[highlighted]:bg-accent [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0">
      {icon}
      <span>
        <span className="block font-medium">{title}</span>
        <span className="block leading-snug text-muted-foreground">{children}</span>
      </span>
    </Menu.Item>
  );
}
