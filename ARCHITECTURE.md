# Architecture — Saved Index

A web app, a Supabase backend and a Chrome MV3 extension (TypeScript, unpacked) that turn
Instagram's blind saved-posts grid into a searchable, AI-categorised library, and give
Instagram videos real seek controls.

For the documentation reading order, current implementation status, code ownership, and
handoff checklist, start with [`PROJECT_INDEX.md`](PROJECT_INDEX.md). This document is the
technical source of truth for architecture and design decisions.

Three surfaces:

- **The web app** (`web/`) — the product: the library, search, Index, corrections, Settings.
- **The popup** — sign in, Find new posts, open the library. Nothing else.
- **The pill** — a small Shadow DOM element inside a saved collection on instagram.com:
  what has been found, Find new posts, Remove for posts you unsaved, a link to the library.

The extension is a collector. It finds posts and syncs them; it calls no model and holds no
model key. Indexing runs in the Edge Functions, which hold the OpenAI key as a secret.

---

## 1. Trust boundary

This is the constraint everything else bends around.

```
┌─ MAIN world (page JS context) ─────────────┐
│ capture-main.js                            │   Sees Instagram's fetch/XHR.
│   patches window.fetch + XMLHttpRequest    │   Instagram's own JS can read it.
│   postMessage(JSON) ──────────┐            │   Never sees the session.
└───────────────────────────────┼────────────┘
                                │ window.postMessage
┌─ ISOLATED world (content script) ──────────┐
│ content.js                                 │   Same DOM, separate JS heap.
│   receives → chrome.runtime.sendMessage    │   Cannot read the session
│   video controls + the pill                │   (storage.local is TRUSTED_CONTEXTS).
└───────────────────────────────┼────────────┘
                                │ chrome.runtime
┌─ Service worker (extension context) ───────┐
│ background/index.js                        │   Holds the account session.
│   IndexedDB · sync · thumbnail copy        │   Only place that talks to Supabase.
└────────────────────────────────────────────┘
```

`chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })` runs on every
service-worker start. `storage.local` is content-script-readable **by default** — without
that call, any script on instagram.com in the ISOLATED world could read the session. It is
called on every startup, not just install, because the setting is per-storage-area and
cheap to re-assert.

The MAIN-world script is a manifest-declared `content_script` using `world: "MAIN"`, never
a `<script>` tag with a string body. It does not need `web_accessible_resources`; avoiding
that declaration keeps the bundle from being exposed as a page-loadable resource.

### Where the session lives, and what that does and doesn't protect against

The Supabase session (an access token and a refresh token) is the only credential in the
extension. It sits in `chrome.storage.local`, under the extension's own origin — **not**
`localStorage`, which is per-site and would put it on instagram.com's own doorstep. It is
**not encrypted at rest**, and encrypting it would be theatre: the key that decrypted it
would have to sit in the same bundle. What carries the security is the access boundary:

| Threat | What stops it |
|---|---|
| Instagram's own page JS reading it | Different world *and* different origin — page script cannot call `chrome.storage` at all |
| Our own content script being tricked into leaking it | `setAccessLevel({ TRUSTED_CONTEXTS })` — even *we* cannot read it from a content script |
| A content script acting as the user | `account:*` requests from a tab are refused; only the email ever leaves the worker |
| It appearing in a log or an error | `redact()` (`background/redact.ts`) on every error path strips `sk-*`, `Bearer …` and JWT shapes |
| Another extension reading it | Extension storage is per-extension; there is no cross-extension read |

What it does **not** protect against: anyone with your unlocked computer and Chrome profile
can open the service worker console and print it. Signing out ends the session.

The OpenAI key is not in the extension at all. Older builds stored the user's own key;
settings v3 drops it, and the worker writes the migrated settings back on every wake, so it
is deleted from storage rather than merely ignored.


## 2. Data capture — intercept, never scrape

Instagram's private GraphQL identifiers and response shapes change over time. Calling its
private endpoints directly would make the extension depend on those changes, so we never
manufacture an Instagram request — we read the responses the page fetches for itself while
you scroll.

**Three layers, most-reliable first:**

| Layer | File | Survives |
|---|---|---|
| 1. fetch/XHR patch | `capture/main-world.ts` | doc_id rotation, endpoint renames (broad URL match) |
| 2. Shape-driven extraction | `capture/extract.ts` | response-shape changes (REST vs GraphQL) |
| 3. DOM fallback | `capture/dom-scrape.ts` | anything that loaded before the patch landed |

**Layer 1** patches `window.fetch` and `XMLHttpRequest.prototype.open/send` at
`document_start`, before Instagram's bundle runs. On a URL match it `.clone()`s the
response (so the page still gets its body intact) and posts the JSON out. The patch is
transparent: errors in our handler never propagate to the page.

**Layer 2** is the important one. Rather than parsing a known response shape, `extract.ts`
walks *any* JSON tree and collects objects that look like a media item — `code` (or
`shortcode`) plus an owner/user field. This makes the extractor indifferent to whether
the payload arrived as `items[].media` (REST) or
`data.xdt_api__v1__feed__saved__posts.edges[].node.media` (GraphQL), and to Instagram
renaming either. URL matching only decides *whether to look*; shape decides *what counts*.

**Layer 3** reads the first screenful of `<a href="/p/...">` tiles for the case where the
grid painted before our patch attached.

### 2a. Scope — the difference between "a post" and "a post you saved"

Everything above is good at finding media in a payload. None of it, on its own, knows
whether you *saved* that media, and the first version shipped without asking. The result
was a library full of posts the user had never saved — mostly other reels by a creator
they had saved once, picked up when they opened a saved post and Instagram loaded the
related strip. Wrong twice over: a library you don't recognise, and a bill for it.

Three fences, because no single one of them is sufficient:

| Fence | Where | Rejects |
|---|---|---|
| Route | `bridge.ts` via `routes.ts` | anything captured while you are not on `/saved` |
| Payload scope | `extract.ts` (`scope: 'saved'`) | GraphQL bodies with no saved-feed container |
| Element scope | `dom-scrape.ts` | post links outside the saved grid's `<main>` |

The payload fence is the interesting one. `/graphql/query` is **one endpoint for the whole
site** — home feed, explore, profile grids, comments, related posts — so the URL tells you
nothing, and the old body sniff only asked "does this look like media", which they all do.
Under `'saved'` scope the walker first collects subtrees hanging off a key that *names* the
saved feed (`edge_saved_media`, `xdt_api__v1__feed__saved__posts`) and only then looks for
media inside them.

That is the one naming assumption in the pipeline, and it is a deliberate trade against
§2's shape-driven principle: Instagram's codegen'd field names describe what they return,
and have through every rename we have seen. The REST saved and collection paths still prove
themselves by URL and are read whole, so they are unaffected either way.

**Reconciliation.** Every captured record is stamped `seenInSavedFeed`. A sweep that
reaches the end of the feed is therefore a census, and anything it did not touch is either
unsaved since or was swept up by an older build — the library offers to remove exactly
those, which keeps the summaries already paid for on everything genuine. Only a *completed*
sweep may prune; an interrupted one has simply not reached the rest of the feed yet. The
in-page dedupe cache is cleared when a sweep starts, or posts already seen this page
session would be missing from the census and look like strays.

**Harvest modes:**
- *Passive* — everything above runs as you scroll. Zero extra requests.
- *Active* ("Index now") — auto-scrolls with randomised **800–2000 ms** delays and halts
  immediately on any 429. Randomised because a fixed cadence is itself a bot signal.

---

## 3. Storage

**IndexedDB**, not `chrome.storage.local` — structured records, indexes, and transactions
fit this workload better than one large settings object. `unlimitedStorage` covers both
IndexedDB and extension storage and exempts them from normal quota/eviction pressure.

Stores: `posts` (the local library), `analysis` (paid verdicts), and `sync`, `ledgerSync`
and `thumbs` (what has been uploaded). All are keyed on `shortcode`. `posts` has indexes on
`category`, `postedAt`, and `categorizedAt`. DB v9 deleted `indexQueue`, the run queue of
the indexing that used to happen here.

Instagram thumbnail URLs are signed and temporary, so they are treated as refreshable
capture data rather than permanent media. Every later saved-feed capture may replace the
stored URL while preserving the post's analysis and ordering fields. The UI hides failed
image elements behind a neutral placeholder until a revisit or scan supplies a fresh URL.

Record schema (`extension/src/types.ts`) — the nullable tail exists so a later pipeline can
backfill without a migration:

```ts
shortcode, permalink, handle, caption, hashtags[], thumbnailUrl,
isVideo, durationSec, audioTrackName, altText,
postedAt, firstSeenAt, savedRank, seenInSavedFeed,
category, subcategory, tags[], summary, categorizedAt, modelUsed,
// declared, never populated by this extension:
transcript, ocrText, embedding, perceptualHash
```

`schemaVersion` is stored per record, and `db.upgrade()` is a pure function of
`(record, fromVersion)` so `npm run verify` can exercise every migration without a browser.

### 3a. Time, and what we are allowed to claim about it

Instagram sends **no save timestamp** in the saved feed — not in the REST shape, not in the
GraphQL one. Three fields carry what can honestly be said:

- `postedAt` — the post's own publish time (`taken_at`). Previously misnamed `savedAt`,
  which is exactly the confusion this split exists to end.
- `firstSeenAt` — when this extension first stored the record. Not a save date, but for
  anything saved while it is installed, within a browse of one.
- `savedRank` — the feed's *order*, which Instagram does send: newest-saved first. Each
  visit to the grid gets a session number and the rank folds session with position
  (`session * STRIDE - index`), so one descending sort reads "latest visit first, feed
  order within a visit". A record keeps the rank it was first given, so re-sweeping walks
  the whole feed without shuffling anything.

Save order is the library's default sort — ordering a saved library by publish date files a
2019 clip you saved yesterday at the very bottom. The migration leaves `firstSeenAt` and
`savedRank` null on older records rather than back-dating them from `postedAt`: a guess
that reads like a fact is worse than a blank.

**Known gap.** Saving a post and returning to the grid without a page load files it below
the backlog until the next load, because it is still the same session. Living with that is
cheaper than every alternative, all of which involve guessing.

---

### 3b. The ledger — what was paid for, kept apart from what was captured

The two durable content stores in `saved-index` look alike and are governed by opposite
rules.

`posts` is a **view of what is currently saved**. It is free to rebuild — scroll the grid
again and the same records come back — so anything that legitimately wants to discard it
may. `analysis` is a **record of work that was bought**: a summary and a category that cost
tokens and that no amount of scrolling reproduces.

Keeping the second inside the first meant every operation that correctly discarded the view
discarded the purchase with it. `prune()` hard-deleted the records for posts you had
unsaved, and Instagram's save button is a toggle people press twice. `reindex` nulled every
categorisation field and re-ran the whole library, which is the honest behaviour when the
taxonomy changed and pure waste when it had not. A cleared profile, an evicted database, or
loading the unpacked extension from a different folder — which changes the extension id,
and with it the origin the database is keyed to — started from zero.

So verdicts live in their own store, and nothing in `db.ts` is allowed to delete from it.

**Staleness is a question the ledger can answer.** Each verdict records `inputHash`, a
digest of the exact text the model was shown, and `taxonomyHash`, identifying the
vocabulary it was filed against. Free local-rule verdicts also carry `rulesHash`, so a rule
tweak reevaluates those without invalidating still-correct paid model answers. "Is this
still valid?" is then a comparison rather than a guess — which is what makes a re-index
cost only the posts that actually changed.

`TAXONOMY_HASH` is derived from the definitions at module load, never typed by hand. A
hand-maintained generation counter is worse than none: the one time somebody forgets to
bump it, every stored verdict claims to be current while pointing at a category that no
longer exists. `extension/tools/verify.ts` pins the committed value, so a taxonomy edit — which
re-bills every affected post in every installed library — shows up as a line in the diff
rather than as a surprise on someone's invoice.

Portability across machines is the account (below): `public.verdicts` mirrors the ledger.

### Backend: an account the library mirrors to

The product now has a web app planned, so the earlier "stay local-first" decision was
revisited in October 2026 and the adapter it described was built. IndexedDB stays the
working copy; Supabase holds a mirror per user that the web app will read.

- **Schema.** `public.posts` (`supabase/migrations/`), keyed by `(user_id, shortcode)`,
  with Row Level Security on every operation. The browser only ever has the public
  publishable key, so the policies are the whole access model. Column limits are at least
  as wide as the capture clamps in `background/index.ts`, so a valid local record is never
  rejected.
- **Auth.** Email + password through supabase-js in the service worker. The session is a
  credential: `chrome.storage.local`, trusted contexts only (see §1).
  Only the email leaves the worker, and `account:*` requests from a content script are
  refused, because that script runs inside instagram.com.
- **Sync is a diff, not an event log** (`sync-plan.ts`). Each upload records a digest of
  the row it sent in the `sync` store; the next sync compares every local post against it.
  No write path has to remember to enqueue anything, a missed sync catches up on the next,
  and batches are recorded only after the server accepts them, so a worker killed
  mid-upload resumes. `seenInSavedFeed` is not uploaded: every sweep re-stamps it, and
  sending it would re-upload the whole library on each visit.
- **Deletes follow prune.** A post that was uploaded and is no longer local was pruned as
  unsaved, which only happens after a completed sweep of the full feed (invariant 3), so
  the account deletes it too. The ledger is untouched, as before.
- **A different user starts over.** The sync stores (`sync`, `ledgerSync`, `thumbs`)
  belong to one user id; signing in as anyone, or signing in again, clears them, pulls,
  and uploads what the account lacks.

- **The ledger goes up, and comes back down.** `public.verdicts` mirrors the local ledger
  and has no delete policy: invariant 4 holds on the server too. The first sync for an
  account pulls it into the local ledger (newer wins, per shortcode), records what the
  server holds so nothing is sent straight back, and starts nothing. Every later sync pulls
  the verdicts that changed since (a cursor on `updated_at`) and applies each to its post
  when it is newer, so the posts the extension uploads never carry an older category.
- **Thumbnails are copied, gently.** Instagram's CDN URLs are signed and expire, so each
  synced post gets one WebP, at most 800 px, in the private `thumbnails` bucket at
  `{user_id}/{shortcode}.webp` (older copies are JPEG; `posts.thumbnail_format` says
  which), and `posts.thumbnail_stored` turns true. The copy runs 20 at
  a time, one download after another with a 0.4–1.2 s pause, newest saved first, from URLs
  the page already loaded and with no cookies attached. An expired URL is remembered and
  retried only when the post comes back with a fresh one. Pruning a post removes its file.

### Indexing on the server

Indexing is started from the web app and runs in the `sort` Edge Function
(`supabase/functions/sort/`), which holds the project's OpenAI key as a function secret.
The web app quotes the run and asks for confirmation, then sends it in batches; the
function reads each post with the caller's own session, files it, and writes the verdict
with `apply_verdicts`. The extension used to index with the user's own key, through a local
run queue; that path was removed in Phase 42.

- **Each post alone, with its picture, read twice** (`analyze/file-one.ts`, rules in
  `analyze/decide.ts`). Posts used to go 25 to one request, and the category call mixed
  neighbours up (a dating-app post came back as Food beside a cafe guide); and captions
  lie (reposts paste viral text over any video), so the stored thumbnail goes with every
  post, not only thin ones. First the filing prompt (`shared/src/filing.ts`, `gpt-5.6-luna`)
  describes the post: summary, tags, subcategory and a category. Then the Decisions API
  (`gpt-6-luna`) gives every category a probability, from the post, its picture and those
  notes (not the first reader's category). `judge` files: 0.6 or more files the post, with a
  runner-up at 0.25 or more as `also_category` ("Also in"); a close split (the top two each
  0.3 or more, together 0.8 or more) files under both, the first reader's pick leading;
  an unsure decision that still gives the first reader's category 0.3 or more means the two
  agree, and it is filed there. Otherwise the post goes to Needs a category with both
  readers' picks as suggestions. Up to 8 posts are filed at once, so one slow or refused
  post fails only itself. The free keyword rules no longer file anything on the server: a
  caption alone can be about something else.
- **The caller's own session does the database work.** The function checks the caller with
  `/auth/v1/user`, then reads `public.usage` and calls `record_usage` with that session, so
  Row Level Security applies and no service-role key exists anywhere. `record_usage` only
  ever adds.
- **A daily cap per user.** `DAILY_CAP_USD` (default $1) per UTC day. Over it the function
  answers 402, which the web app treats as final rather than retrying, and the run stops
  with the message.
- **The request is untrusted.** At most 25 posts, 1,500 characters each, ids reassigned as
  positions, and an image only with a single post, as a small base64 data URL.

The function is bundled with esbuild (`npm run build:functions`) because `shared/` uses
extensionless imports, and deployed with the Supabase CLI (`supabase/README.md`).

Reels have no caption track in Instagram's web payload, so `sort` transcribes their audio
with `gpt-transcribe` (at most four per request, Instagram's CDN only, 25 MB, 10 minutes)
and files the reel from its caption, transcript and cover. A post that fails three times is
left out of Index until it changes or the user presses Try again.

---

## 4. Categorisation — cheapest thing that works

Every post is filed by the model, on its own, with its caption, hashtags, handle, a
reel's transcript and its stored thumbnail at low detail (about 85 image tokens). This
used to be three cheaper tiers: keyword rules, then 25 posts per text request, then the
picture only for an empty caption. On a real library that saved a fraction of a cent per
post and filed dating posts as Food, because neighbours in a batch bled into each other
and captions were believed over pictures. About $0.0007 a post buys getting it right.

The keyword rules (`taxonomy.ts`) are still used by the free `npm run eval` baseline.

**Accuracy.** The prompt carries each category's subcategory list, which turns that field
from free text into a closed vocabulary. Every post is described with its handle, caption,
hashtags, media type, audio track and — importantly — Instagram's own alt text, which on a
caption-less reel is usually the strongest signal available and costs nothing. The model
returns a `confidence`; a `low` answer keeps its summary but drops the category, so an
unplaceable post lands in Uncategorized rather than somewhere you would never look for it.

**Execution:** the web app sends a run in batches, retries a failed batch once and then
skips it, and records which posts failed and why. A user's own correction (`model_used =
'you'`) is never re-filed.

---

## 4a. Cost accounting

Every OpenAI response reports its token usage, and the server records the dollars with
`record_usage` into `public.usage`, per user and UTC day; `DAILY_CAP_USD` bounds it. A run
is quoted before it starts at `SERVER_QUOTE_USD_PER_POST` (a ceiling, since the free rules
take a share first) plus the transcription minutes, and the web app asks for confirmation.

The cost of a **capture** is zero: it reads responses the page was already fetching.

---

## 5. OpenAI calls

Server-side only, hand-written against the REST API (`supabase/functions/_shared/server.ts`,
`supabase/functions/analyze/decide.ts`): the Decisions API for the category, the Responses
API for the summary, embeddings for search, and `/v1/audio/transcriptions`. Each call has a
time limit that fits inside the function's own request limit. OpenAI is the only provider
by product decision.

---

## 5a. Theme

Light is the default; dark is a choice, stored as `Settings.theme` in the worker like any
other setting. The pill sets `data-theme` on its shadow host and the popup on `<html>`;
both stylesheets define their colours as tokens, so a theme is one attribute, not a second
stylesheet. The system's `prefers-color-scheme` is deliberately ignored: the person asked
for light unless they say otherwise.

Only the popup changes it, through `theme:set`; the worker broadcasts the new settings and
the pill repaints. The popup also caches the theme in its own `localStorage`, so it
paints in the right colours before the worker answers.

## 6. Video controls

`page/video.ts`, ISOLATED world, `instagram.com/*`.

**The problem is the click-catcher.** Instagram covers every player with a full-bleed
overlay whose job is to open the post. Two consequences, and the first build lost to both:

1. `pointerenter` on the `<video>` never fires — the pointer is over the catcher, not the
   video — so a scrubber that waited for it appeared only intermittently.
2. Clicks on the browser's own control strip land on the catcher, so the native scrubber
   looks live and does nothing. Raising the video's `z-index` only wins when no ancestor
   has opened its own stacking context, which on Instagram is a coin flip.

**The fix is to stop playing on their field.** The control bar is a `<div>` appended to
`document.body` — a *sibling* of React's root container, not a descendant. Two things
follow for free: React's delegated handlers never see our clicks, because they are bound at
that root container; and no stacking context inside their tree can bury us.

Targeting is **geometric, not event-driven**: a `document`-level `pointermove` listener in
the **capture phase** records the cursor, and the bar binds to the smallest `<video>` whose
*visible* box contains it. A capture-phase listener cannot be suppressed by the page, so
this holds whatever the catcher does with events.

**The bar sits on what you can see, not on the element.** A `<video>`'s rect lies on
Instagram in three ways, and each one put the bar over empty space or the comments:
a carousel lays every slide out side by side and clips all but one; `object-fit: contain`
letterboxes a wide clip inside a tall box; and a reel can be half under the fold. So the
box is the picture (`pictureBox`), cut by every clipping ancestor and the viewport
(`visibleBox`), and the bar spans that box's bottom edge (`barBox`), followed every frame.
A video only counts when `elementFromPoint` lands inside its **owner**, the highest ancestor
that holds that one video and is not much bigger than it: a dialog, a comment panel or the
next post laid over it wins. While the page scrolls the bar fades and comes back 160 ms
after it stops, on the new edge; while a video plays under a resting cursor it fades after
2.2 s. The geometry is pure (`page/player.ts`) and checked by `npm run verify`.

**Leave Instagram's page alone.** Overlay mode changes nothing on Instagram's elements:
no attribute edits, no `loop` change, no page-wide `MutationObserver`. The bar is one host
`<div data-saved-index="video-controls">` in `document.body` with its UI in a shadow root,
so neither side's CSS reaches the other, and the host stops pointer and click events so
they never reach the page. Native mode (and fullscreen) is the one place we touch the
`<video>`: it sets `controls` and the z-index lift, watched by an observer that only runs
in that mode, and undoes both exactly when it is no longer wanted. Arrow keys seek ±5 s.

**Speed** cycles 1× → 1.25× → 1.5× → 2× → 0.5× from a button on the bar (hidden on
players under 220 px wide). It is one choice for the visit: a capture-phase `play`
listener sets it on every video that starts, so the next reel plays at the same speed.

Two modes, toggled in settings:

| | |
|---|---|
| **overlay** (default) | our bar: play/pause, elapsed/duration, drag-to-seek, speed, sound (frame step and save frame behind `FRAME_TOOLS`, off for now) |
| **native** | the browser's own strip, plus the old `z-index` lift — volume and PiP, at the mercy of the catcher |

Ending a drag installs a one-shot capture-phase `click` swallow, or releasing the scrubber
would open the post underneath.

**Scrubbing is one seek at a time.** Setting `currentTime` while a seek is still decoding
abandons it, so the old drag, which seeked on every pointer move, finished 4 of 122 seeks
and showed a frozen picture until release. Now each video has at most one seek in flight
and the newest target waits behind it, applied on `seeked`; the same drag shows 46 of 47.
The slider is painted from the pointer, not the playhead, and a playing video is paused
for the drag and resumed after, so playback is not fighting the decoder.

**Frame stepping and stills are switched off for now** by `FRAME_TOOLS` in `page/video.ts`,
while they are redesigned; the bar shows neither and `,` / `.` pass through to the page.
What follows is how they work when on.

**Frame stepping is anchored on the frame on screen.** Browsers do not expose a frame
rate. `requestVideoFrameCallback` reports each presented frame's own timestamp, so while
the bar is on a player we keep the current frame's start and the gaps between consecutive
frames during playback; the smallest believable gap is the frame length (30 fps until
playback says otherwise). A step seeks half a frame into the neighbour, which lands
inside it whatever the rounding. Repeated steps before a seek lands build on the pending
target. The arithmetic is pure (`page/frames.ts`) and checked by `npm run verify`.

**Stills are read, not fetched.** The camera button draws the video element into a canvas
at `videoWidth × videoHeight` and downloads it as PNG (Shift-click: clipboard). Instagram
streams through MediaSource, which is same-origin, so the canvas is not tainted; a video
served cross-origin without CORS reports that it cannot be captured rather than being
downloaded again. The download link lives inside our bar, so its click stops there like
every other click on the bar.

**Sound is Instagram's.** Instagram keeps one sound setting for the whole visit and
re-applies it (`setMuted`) on every play, and its speaker icon shows that setting. Anything
that sets `video.muted` behind its back is undone on the next play: after a scrub, on a
loop, on the next reel. So where a player has Instagram's speaker (inside the video's
owner, a `button` or `[role=button]` whose accessible name is a sound toggle, `isSoundLabel`:
"Audio is muted" / "Audio is playing" today) the bar has no sound button and sits just
above Instagram's bottom row (`barBox`'s floor), shade running down behind it, so the
speaker and the tagged-people icon stay in view and clickable. A link around the button is
a track link unless it wraps the whole player: every home-feed video is inside a link that
opens the reel, and rejecting those (Phase 53) left the feed with no button found and the
bar muting the video itself, which is exactly the "mutes when I scrub, mutes on the next
reel" report of Phase 54. Only a player without Instagram's speaker gets our own, which
sets `muted` directly. Browsers still start each fresh page load muted until the first
click: that is the browser's autoplay rule.

**Pause has to stay in step with Instagram.** Instagram also keeps its own playing state.
Measured on the live site: it follows a `play` it did not start (and re-applies its sound
setting there), but not a `pause`. So after our pause button, a click on the reel, which
is how Instagram resumes, called Instagram's `pause()` on a paused video and nothing
happened until a second click: the "laggy" play and pause. The bar remembers the video it
paused, and a click on that player's click-catcher (a `[role=button]` at least half the
video's size, not a small control) plays it 50 ms later if it is still paused. Instagram
follows that `play`, so the next click pauses again as usual. Scrubbing pauses and resumes
within one drag, which leaves Instagram's state as it was.

**The same `<video>` moves.** Opening a feed reel full size re-parents the playing element
into the reel view. Clipping ancestors are therefore read every frame, never cached: a
cached list kept cutting the bar to the old feed position, halfway up the open reel.

**Testing it on the real site.** The behaviour above was measured, not guessed: patch
`HTMLMediaElement.prototype` (`muted` setter, `play`, `pause`) in the page to log each
call with its stack, which shows Instagram's own `setMuted` / `pause` calls, then inject a
bundle of `page/video.ts` with a different host attribute and hide the installed bar.

**Keyboard guards** read `composedPath()[0]` rather than `ev.target`, because `ev.target`
retargets to the shadow host for anything inside a shadow root: arrow keys typed in a
search box were seeking the video instead of moving the caret.

---

## 7. Permissions

```
storage           settings, the account session + IndexedDB quota
unlimitedStorage  thousands of posts
host_permissions  https://www.instagram.com/*, Instagram's CDNs (thumbnail copy),
                  the Supabase project (sign-in and sync)
```

No `tabs`, no `scripting`, no `<all_urls>`, no `activeTab`. The popup reaches the active
tab through `chrome.runtime` messaging from the content script, which needs no extra
permission.

---

## 8. Build

esbuild → `extension/dist/`, four bundles (`capture-main`, `content`, `background`, `popup`), each
IIFE, no code splitting (MV3 service workers and content scripts can't share chunks).
`npm run build` for production, `npm run watch` for a rebuild-on-save loop. No runtime
dependencies.

The repo is a set of npm workspaces. `shared/` (`@saved-index/shared`) holds pure code the
extension, the planned backend and the planned web app all need: the taxonomy and the input
digest. Its `exports` point straight at TypeScript source, so esbuild bundles it like any
local module and there is nothing to prebuild.
