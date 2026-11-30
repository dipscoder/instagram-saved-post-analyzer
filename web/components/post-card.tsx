'use client';

import * as Menu from '@radix-ui/react-dropdown-menu';
import { ChevronDown, Play } from 'lucide-react';
import { useState } from 'react';
import { CategoryItems, MENU_CONTENT, useCategoryMove } from '@/components/category-fix';
import type { Filing } from '@/lib/corrections';
import { emojiOf, labelEmojiOf } from '@/lib/emoji';
import { categoryLabel, handleOf, profileUrl, type Post } from '@/lib/library';
import { cn } from '@/lib/utils';

export function PostCard({
  post,
  thumb,
  eager,
  active,
  onOpen,
  onMoved,
}: {
  post: Post;
  thumb?: string;
  eager?: boolean;
  active?: boolean;
  onOpen: () => void;
  /** The user moved it to another category from the card. */
  onMoved: (filing: Filing) => void;
}) {
  const { saving, filed, current, move } = useCategoryMove(post, onMoved);
  const unsorted = !post.category || post.category === 'Uncategorized';
  const label = categoryLabel(post);
  const handle = handleOf(post);
  const [loaded, setLoaded] = useState(false);
  return (
    <div className="group min-w-0">
      <button onClick={onOpen} className="block w-full text-left outline-none" aria-label={`Open post by ${handle || 'unknown'}`}>
        {/* The post open in the panel stays marked, so stepping with ← and → keeps your place. */}
        <div
          className={cn(
            'relative aspect-[4/5] overflow-hidden rounded-lg bg-muted ring-offset-2 ring-offset-background transition-shadow duration-200 group-has-[button:focus-visible]:ring-2 group-has-[button:focus-visible]:ring-ring',
            active && 'ring-2 ring-foreground',
          )}
        >
          {thumb ? (
            // Signed storage URLs change every hour, so next/image's cache would only get in the way.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={thumb}
              alt=""
              loading={eager ? 'eager' : 'lazy'}
              fetchPriority={eager ? 'high' : 'auto'}
              decoding="async"
              referrerPolicy="no-referrer"
              onLoad={() => setLoaded(true)}
              className={cn(
                'size-full object-cover transition-[opacity,transform] duration-300 group-hover:scale-[1.02]',
                loaded ? 'opacity-100' : 'opacity-0',
              )}
            />
          ) : post.thumbnail_stored ? (
            <div className="size-full animate-pulse" />
          ) : (
            <div className="flex size-full items-center justify-center p-4 text-center text-xs text-muted-foreground">{post.caption.slice(0, 80) || 'No preview'}</div>
          )}
          {post.is_video && (
            <span className="absolute right-2 top-2 rounded-full bg-black/55 p-1 text-white backdrop-blur">
              <Play className="size-3 fill-current" />
            </span>
          )}
        </div>
      </button>
      {/* Two short lines: what it is, then who posted it, so neither crowds the other out. */}
      <div className="mt-2 min-w-0 text-[12px] leading-[18px]">
        {/* The category is also the quickest way to fix it: one press opens every category. */}
        <Menu.Root>
          <Menu.Trigger asChild>
            <button
              type="button"
              disabled={saving}
              aria-label={`${label}${post.also_category ? `, also in ${post.also_category}` : ''}. Change category`}
              className={cn(
                'group/cat -mx-1 flex max-w-[calc(100%+0.5rem)] min-w-0 items-center gap-1 rounded px-1 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent',
                unsorted ? 'text-muted-foreground' : 'font-medium',
              )}
            >
              <span aria-hidden>{labelEmojiOf(post)}</span>
              <span className="truncate">{saving ? 'Moving…' : label}</span>
              {post.also_category && (
                <span className="shrink-0 font-normal text-muted-foreground" title={`Also in ${post.also_category}`} aria-hidden>
                  + {emojiOf(post.also_category)}
                </span>
              )}
              <ChevronDown className="size-3 shrink-0 opacity-0 transition-opacity group-hover/cat:opacity-60 group-data-[state=open]/cat:opacity-60 [@media(hover:none)]:opacity-40" />
            </button>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content align="start" sideOffset={4} className={MENU_CONTENT}>
              <CategoryItems current={filed ? current : undefined} onPick={move} />
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
        {handle && (
          <a
            href={profileUrl(handle)}
            target="_blank"
            rel="noopener noreferrer"
            className="block truncate text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            @{handle}
          </a>
        )}
      </div>
    </div>
  );
}
