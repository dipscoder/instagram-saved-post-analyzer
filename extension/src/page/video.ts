/**
 * Real seek controls on Instagram videos: play and pause, a scrubber, the time, speed and
 * sound, on whichever player the cursor is over.
 *
 * ## Three rules, each learned from a glitch
 *
 * **1. Instagram's page is left exactly as it was.** The bar is one element in
 * `document.body`, outside React's root, with its own shadow root so Instagram's styles
 * cannot reach in and ours cannot leak out. Nothing is written to Instagram's `<video>`
 * elements' attributes in the normal mode: an earlier version removed attributes, turned
 * looping off and watched every player with a MutationObserver, which fought React's
 * re-renders and changed how reels behave.
 *
 * **2. Sound and pause stay Instagram's.** Instagram keeps its own idea of whether sound
 * is on, shared by every reel in the tab, and re-applies it on every play. Setting
 * `video.muted` ourselves left its speaker saying the opposite of what you heard, and it
 * muted again on the next play, scrub or reel. So where Instagram has a speaker (found by
 * its accessible name, inside the player) the bar has no sound button: it sits just above
 * Instagram's row of buttons and leaves the speaker to Instagram. Only a player without
 * one gets our own. Instagram also keeps its own playing state, which follows a `play` it
 * did not start but not a `pause`; see onPageClick for how our pause stays in step.
 *
 * **3. The bar sits on what you can see of the player, or not at all.** It is placed on
 * the visible part of the picture: the `<video>` box narrowed to the picture itself
 * (`object-fit: contain` letterboxes), cut by every ancestor that clips (carousels) and by
 * the viewport, all read again every frame, because Instagram moves a playing `<video>`
 * to a new parent when a feed reel opens full size. A player counts as under the cursor only when the element actually on top
 * there belongs to that player, so a post open in a dialog, or the comments beside it,
 * never gets the bar of a video behind. While the page scrolls the bar fades out, since a
 * fixed element repositioned from script trails a scroll by a frame, and comes back where
 * the cursor settles. It also fades after a moment of stillness while a video plays.
 *
 * ## Why the bar lives outside Instagram's tree
 *
 * Instagram covers every player with a full-bleed click-catcher whose job is to open the
 * post, so events never reach the `<video>`, and its own stacking contexts can bury
 * anything placed inside. Which player the bar attaches to is decided geometrically from
 * a capture-phase `pointermove`, which the page cannot suppress.
 *
 * ## Scrubbing, frames and stills
 *
 * Setting `currentTime` while a seek is still decoding abandons it, so a drag that seeked
 * on every pointer move kept the decoder restarting and the picture frozen until you let
 * go. Seeks are coalesced: one in flight per video, and only the newest target waits
 * behind it. The slider follows the pointer directly rather than the playhead.
 *
 * Stepping goes one frame at a time, anchored on the frame actually on screen (see
 * frames.ts), and a still is drawn from the video element into a canvas of ours.
 */

import type { VideoControls } from '../types';
import { frameDuration, frameFilename, shortcodeFrom, stepTarget, timecode } from './frames';
import {
  barBox,
  bigEnough,
  boxOf,
  contains,
  isSoundLabel,
  nextSpeed,
  pictureBox,
  speedLabel,
  visibleBox,
  width,
  type Box,
} from './player';

/**
 * Frame stepping (buttons and `,` / `.`) and saving stills. Switched off for now while
 * the feature is redesigned; the code stays so turning it back on is this one line.
 * Smooth scrubbing does not depend on it.
 */
const FRAME_TOOLS = false;

const SEEK_STEP_SECONDS = 5;
const BAR_HEIGHT = 40;
/** Below this player width the frame-step buttons give their room back to the slider. */
const STEP_BUTTONS_MIN_PX = 300;
/** Below this, the speed button too: a small player keeps play, time, slider and sound. */
const SPEED_MIN_PX = 220;
const TOAST_MS = 1_600;
/** How long the pointer may rest on a playing video before the bar fades. */
const IDLE_MS = 2_200;
/** How long after the last scroll event the page counts as settled. */
const SCROLL_SETTLE_MS = 160;
/** Above Instagram's click-catcher — only needed for the native control strip. */
const NATIVE_Z_INDEX = '2147483000';
const BAR_Z_INDEX = '2147483002';
/** How far up from a video to look for the rest of its player (overlays, sound button). */
const OWNER_MAX_DEPTH = 16;
/** An ancestor this much bigger than the video is the page around it, not its player. */
const OWNER_MAX_AREA = 2.5;
/** Room left between the bar and Instagram's own row of buttons below it. */
const SOUND_ROW_GAP = 4;
/** How long to wait for Instagram's own click handler before acting on its no-op. */
const AFTER_PAGE_CLICK_MS = 50;

const ICON_PLAY = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M6.5 5h3.5v14H6.5zM14 5h3.5v14H14z"/></svg>';
const ICON_SOUND = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const ICON_PREV_FRAME = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M6 6h2v12H6zM18 6v12l-8.5-6z"/></svg>';
const ICON_NEXT_FRAME = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M16 6h2v12h-2zM6 6v12l8.5-6z"/></svg>';
const ICON_CAMERA = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M4 8.5h3l1.6-2.5h6.8L17 8.5h3v10H4z"/><circle cx="12" cy="13.2" r="3.3"/></svg>';
const ICON_MUTED = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z"/><path d="M15.5 9.5l4 5M19.5 9.5l-4 5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';

/**
 * The newest seek target waiting behind one already in flight, per video. Applied on
 * `seeked`, so a burst of seeks decodes at most two frames instead of none.
 */
const queuedSeek = new WeakMap<HTMLVideoElement, number>();
/** The last target asked of each video, for stepping again before a seek lands. */
const requestedSeek = new WeakMap<HTMLVideoElement, number>();
const seekWired = new WeakSet<HTMLVideoElement>();

let mode: VideoControls = 'overlay';
let bar: ControlBar | null = null;
let pointerX = -1;
let pointerY = -1;
let scrolling = false;
let scrollTimer = 0;

/**
 * The speed you chose, for every video in this tab until it reloads. Applied as each
 * video starts, since Instagram loads each reel into a fresh element (or reloads one,
 * which resets its rate).
 */
let speed = 1;

/**
 * Sound wanted on players that have no sound button of Instagram's: only ever set by our
 * own button on such a player. Where Instagram's button exists, Instagram remembers.
 */
let soundWithoutButton: boolean | null = null;

/**
 * The video our pause button last paused, until it plays again. Instagram keeps its own
 * idea of whether a reel is playing: it follows a `play` it did not start, but not a
 * `pause`. So after our pause, a click on the reel (Instagram's way to resume) called
 * Instagram's pause on an already paused video, and nothing happened until a second
 * click. See onPageClick.
 */
let pausedByBar: HTMLVideoElement | null = null;

/**
 * storage.onChanged hands us the raw stored value, which on a profile that predates the
 * rename is still 'thin'. Anything that isn't explicitly 'native' means our own bar.
 */
function normalize(value: string | undefined): VideoControls {
  return value === 'native' ? 'native' : 'overlay';
}

export function startVideoControls(initial: string | undefined): void {
  mode = normalize(initial);
  if (mode === 'native') startNative();

  document.addEventListener('keydown', onKeyDown, true);
  // Capture phase: Instagram's click-catcher stops propagation on plenty of pointer
  // events, and a capture listener sees them before it can.
  document.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  // Fires once when the cursor leaves the document, unlike pointerleave, which fires for
  // every element on the way out.
  document.addEventListener('mouseleave', forgetPointer, { passive: true });
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  // Media events do not bubble, but they do pass through a capture listener on the way
  // down. This is how a chosen speed reaches every video without watching the DOM.
  document.addEventListener('play', onPlay, true);
  document.addEventListener('click', onPageClick, true);
  document.addEventListener('fullscreenchange', () => {
    if (mode === 'native' || document.fullscreenElement) startNative();
    queueRetarget();
  });
}

export function setScrubberSkin(raw: string | undefined): void {
  const next = normalize(raw);
  if (next === mode) return;
  mode = next;
  if (mode === 'native') {
    bar?.destroy();
    bar = null;
    startNative();
  }
  for (const video of document.querySelectorAll('video')) applyNative(video);
  queueRetarget();
}

function onPlay(ev: Event): void {
  const video = ev.target;
  if (!(video instanceof HTMLVideoElement)) return;
  if (video === pausedByBar) pausedByBar = null;
  applySpeed(video);
  if (soundWithoutButton !== null && !soundButtonFor(video) && video.muted === soundWithoutButton) {
    video.muted = !soundWithoutButton;
  }
}

/**
 * A click on a reel we paused: Instagram, still believing it plays, answers with its own
 * pause, which does nothing. Once its handler has run, play the reel, which Instagram
 * follows. Only a click on the player's click-catcher counts (a button as big as the
 * video), not on one of its small controls such as the speaker or a tag.
 */
function onPageClick(ev: MouseEvent): void {
  const video = pausedByBar;
  if (!video || ev.button !== 0 || !video.paused || !video.isConnected) return;
  const target = ev.composedPath()[0];
  if (!(target instanceof Element) || bar?.owns(target)) return;
  if (!ownerOf(video).contains(target)) return;
  const control = target.closest('a[href], button, [role="button"], input, textarea');
  if (control && !isCatcher(control, video)) return;
  setTimeout(() => {
    if (pausedByBar === video && video.paused && video.isConnected) void video.play().catch(() => {});
  }, AFTER_PAGE_CLICK_MS);
}

/** Instagram's full-size layer over a player, as opposed to a control on it. */
function isCatcher(el: Element, video: HTMLVideoElement): boolean {
  const a = el.getBoundingClientRect();
  const b = video.getBoundingClientRect();
  return a.width * a.height >= 0.5 * b.width * b.height;
}

function applySpeed(video: HTMLVideoElement): void {
  if (video.playbackRate !== speed) video.playbackRate = speed;
  if (video.defaultPlaybackRate !== speed) video.defaultPlaybackRate = speed;
}

// --- native controls (opt-in, and fullscreen) --------------------------------

let nativeObserver: MutationObserver | null = null;
let nativeQueued = false;

/**
 * The browser's own control strip, for anyone who chose it, and in fullscreen, where our
 * bar (in document.body) cannot appear above the fullscreen element. This is the only
 * mode that changes Instagram's videos, and it watches for new ones only while it is on.
 */
function startNative(): void {
  for (const video of document.querySelectorAll('video')) applyNative(video);
  if (nativeObserver) return;
  nativeObserver = new MutationObserver(() => {
    if (nativeQueued) return;
    nativeQueued = true;
    requestAnimationFrame(() => {
      nativeQueued = false;
      const wanted = mode === 'native' || document.fullscreenElement !== null;
      for (const video of document.querySelectorAll('video')) applyNative(video);
      if (!wanted) {
        nativeObserver?.disconnect();
        nativeObserver = null;
      }
    });
  });
  nativeObserver.observe(document.documentElement, { childList: true, subtree: true, attributeFilter: ['controls'] });
}

function applyNative(video: HTMLVideoElement): void {
  const fullscreen = document.fullscreenElement;
  const want = mode === 'native' || fullscreen === video || Boolean(fullscreen?.contains(video));
  if (want) {
    if (!video.controls) video.controls = true;
    if (video.style.zIndex !== NATIVE_Z_INDEX) {
      video.style.zIndex = NATIVE_Z_INDEX;
      if (getComputedStyle(video).position === 'static') video.style.position = 'relative';
    }
  } else if (video.style.zIndex === NATIVE_Z_INDEX) {
    // Put back exactly what we changed, and nothing else.
    video.controls = false;
    video.style.zIndex = '';
  }
}

// --- seeking ------------------------------------------------------------------

/** Seek without abandoning one already decoding; see the file comment. */
function seek(video: HTMLVideoElement, seconds: number): void {
  if (!seekWired.has(video)) {
    seekWired.add(video);
    video.addEventListener('seeked', () => {
      const next = queuedSeek.get(video);
      if (next === undefined) return;
      queuedSeek.delete(video);
      video.currentTime = next;
    });
  }
  requestedSeek.set(video, seconds);
  if (video.seeking) queuedSeek.set(video, seconds);
  else video.currentTime = seconds;
}

// --- sound --------------------------------------------------------------------

/**
 * The element a player is part of: the video's ancestors for as long as they hold this
 * one video and are not much bigger than it. Instagram's overlays (the click-catcher, the
 * sound button) are siblings of the video somewhere inside it.
 */
function ownerOf(video: HTMLVideoElement): Element {
  const own = video.getBoundingClientRect();
  const area = Math.max(1, own.width * own.height);
  let owner: Element = video;
  let node = video.parentElement;
  for (let depth = 0; node && node !== document.body && depth < OWNER_MAX_DEPTH; depth++) {
    if (node.querySelectorAll('video').length > 1) break;
    const r = node.getBoundingClientRect();
    if (r.width * r.height > area * OWNER_MAX_AREA) break;
    owner = node;
    node = node.parentElement;
  }
  return owner;
}

/**
 * Instagram's own sound button for this player, if it has one: a button inside the
 * player, sitting on the video, and named like a sound toggle. A button inside a link is
 * a link to the track ("Original audio"), unless that link wraps the whole player: in the
 * home feed every video sits inside a link that opens the reel, and refusing those left
 * the feed with no button found, so the bar muted the video itself and Instagram, which
 * still thought sound was off, muted it again on the next play, scrub or reel.
 */
function soundButtonFor(video: HTMLVideoElement): HTMLElement | null {
  const owner = ownerOf(video);
  const r = boxOf(video.getBoundingClientRect());
  for (const el of owner.querySelectorAll<HTMLElement>('[aria-label]')) {
    if (!isSoundLabel(el.getAttribute('aria-label'))) continue;
    const button = el.closest<HTMLElement>('button, [role="button"]');
    if (!button || !owner.contains(button)) continue;
    const link = button.closest('a');
    if (link && !link.contains(video)) continue;
    const b = button.getBoundingClientRect();
    if (b.width === 0 || !contains(r, b.left + b.width / 2, b.top + b.height / 2)) continue;
    return button;
  }
  return null;
}

/**
 * Our sound button, shown only on a player that has no speaker of Instagram's. Where
 * Instagram has one, the bar leaves it in view and never touches `muted`: Instagram
 * re-applies its own setting on every play, so only its own button can change it.
 */
function toggleSound(video: HTMLVideoElement): void {
  const before = video.muted;
  video.muted = !before;
  soundWithoutButton = before;
}

// --- pointer, scroll and targeting --------------------------------------------

function onPointerMove(ev: PointerEvent): void {
  // Hover-capable pointers only. A touch drag set these coordinates and nothing ever
  // cleared them, so on a touchscreen the bar latched onto a video permanently.
  if (ev.pointerType === 'touch') return;
  pointerX = ev.clientX;
  pointerY = ev.clientY;
  bar?.nudge();
  queueRetarget();
}

function forgetPointer(): void {
  pointerX = -1;
  pointerY = -1;
  queueRetarget();
}

function onScroll(): void {
  if (!scrolling) {
    scrolling = true;
    bar?.conceal();
  }
  clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(() => {
    scrolling = false;
    queueRetarget();
  }, SCROLL_SETTLE_MS);
}

/** pointermove fires far faster than we need to re-run a layout-reading hit test. */
let retargetQueued = false;

function queueRetarget(): void {
  if (retargetQueued) return;
  retargetQueued = true;
  requestAnimationFrame(() => {
    retargetQueued = false;
    retarget();
  });
}

/**
 * Every ancestor that clips its content, from the video up. Read fresh each time, never
 * cached: Instagram moves a playing `<video>` element to a new parent (a feed reel opened
 * full size keeps the same element), and a remembered list then cut the bar down to the
 * old place in the feed, halfway up the new player.
 */
function clippingAncestors(video: HTMLVideoElement): Element[] {
  const out: Element[] = [];
  for (let node = video.parentElement; node && node !== document.documentElement; node = node.parentElement) {
    const cs = getComputedStyle(node);
    if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') out.push(node);
  }
  return out;
}

/** The visible part of a player's picture, or null. */
function seenBox(video: HTMLVideoElement): Box | null {
  const picture = pictureBox(boxOf(video.getBoundingClientRect()), video.videoWidth, video.videoHeight, getComputedStyle(video).objectFit);
  const viewport = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  return visibleBox(picture, clippingAncestors(video).map((c) => boxOf(c.getBoundingClientRect())), viewport);
}

/**
 * The player the cursor is really on: the smallest one whose visible picture contains it,
 * provided the element on top at that point belongs to the same player.
 */
function videoUnderPointer(): HTMLVideoElement | null {
  if (pointerX < 0) return null;
  let top: Element | null = null;
  let best: HTMLVideoElement | null = null;
  let bestArea = Infinity;

  for (const video of document.querySelectorAll('video')) {
    const raw = video.getBoundingClientRect();
    if (!contains(boxOf(raw), pointerX, pointerY)) continue;
    const seen = seenBox(video);
    if (!bigEnough(seen) || !contains(seen, pointerX, pointerY)) continue;
    top ??= document.elementFromPoint(pointerX, pointerY);
    // On our own bar: it already sits on the right player.
    if (top && bar?.owns(top)) return bar.current() ?? video;
    if (!top || (top !== video && !ownerOf(video).contains(top))) continue;
    const area = raw.width * raw.height;
    if (area < bestArea) {
      bestArea = area;
      best = video;
    }
  }
  return best;
}

function retarget(): void {
  if (mode !== 'overlay' || document.fullscreenElement) return void bar?.hide();
  if (bar?.isBusy()) return; // never yank the bar out from under a drag or the cursor
  if (scrolling) return;

  const video = videoUnderPointer();
  if (!video) return void bar?.hide();
  bar ??= new ControlBar();
  bar.attach(video);
}

// --- keyboard ---------------------------------------------------------------

function onKeyDown(ev: KeyboardEvent): void {
  // Off means off: with the browser's own controls chosen, its keys stay Instagram's.
  if (mode === 'native') return;
  const step = !FRAME_TOOLS ? 0 : ev.key === ',' ? -1 : ev.key === '.' ? 1 : 0;
  if (!step && ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  // Never steal keys from a text field. composedPath()[0] is the node actually focused,
  // even inside a shadow root.
  const target = (ev.composedPath()[0] ?? ev.target) as HTMLElement | null;
  if (target?.isContentEditable) return;
  if (target?.tagName && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;

  // Only the player the bar is showing on. In the story viewer focus sits on <body>, and
  // falling back to "the largest video" scrubbed a story instead of going to the next.
  const video = bar?.current();
  if (!video || !Number.isFinite(video.duration)) return;

  ev.preventDefault();
  ev.stopPropagation();
  bar?.nudge();
  if (step) return stepFrame(video, step);
  const delta = ev.key === 'ArrowRight' ? SEEK_STEP_SECONDS : -SEEK_STEP_SECONDS;
  seek(video, clamp((requestedSeekIfPending(video) ?? video.currentTime) + delta, 0, video.duration));
}

// --- frames -----------------------------------------------------------------

/**
 * What the browser has told us about one player's frames: the start of the frame on
 * screen, and recent gaps between frames during playback, from which frames.ts learns
 * the frame length.
 */
interface FrameClock {
  frameStart: number | null;
  /** False from a `seeked` until the frame it landed on has been presented. */
  fresh: boolean;
  presented: number;
  gaps: number[];
  handle: number;
}

const clocks = new WeakMap<HTMLVideoElement, FrameClock>();
const MAX_GAPS = 12;

/** Follow presented frames while the bar is on this player. */
function watchFrames(video: HTMLVideoElement): void {
  if (typeof video.requestVideoFrameCallback !== 'function') return;
  let clock = clocks.get(video);
  if (!clock) {
    const created: FrameClock = { frameStart: null, fresh: false, presented: 0, gaps: [], handle: 0 };
    video.addEventListener('seeked', () => {
      created.fresh = false;
    });
    clocks.set(video, created);
    clock = created;
  }
  if (clock.handle) return;

  const c = clock;
  const onFrame = (_now: number, meta: VideoFrameCallbackMetadata): void => {
    // Only consecutive frames during playback measure the frame length; a seek or a
    // dropped frame would not.
    if (c.frameStart !== null && meta.presentedFrames === c.presented + 1 && !video.paused && !video.seeking) {
      c.gaps.push(meta.mediaTime - c.frameStart);
      if (c.gaps.length > MAX_GAPS) c.gaps.shift();
    }
    c.frameStart = meta.mediaTime;
    c.presented = meta.presentedFrames;
    c.fresh = true;
    c.handle = video.requestVideoFrameCallback(onFrame);
  };
  c.handle = video.requestVideoFrameCallback(onFrame);
}

function unwatchFrames(video: HTMLVideoElement): void {
  const clock = clocks.get(video);
  if (!clock?.handle) return;
  video.cancelVideoFrameCallback(clock.handle);
  clock.handle = 0;
}

/** The target of a seek that has not landed yet, so repeated steps build on each other. */
function requestedSeekIfPending(video: HTMLVideoElement): number | undefined {
  const landed = !video.seeking && !queuedSeek.has(video) && clocks.get(video)?.fresh !== false;
  return landed ? undefined : requestedSeek.get(video);
}

/** Pause and show the neighbouring frame. Holding the key steps continuously. */
function stepFrame(video: HTMLVideoElement, direction: 1 | -1): void {
  if (!Number.isFinite(video.duration)) return;
  if (!video.paused) video.pause();

  const clock = clocks.get(video);
  const frame = frameDuration(clock?.gaps ?? []);
  const pending = requestedSeekIfPending(video);
  const anchor =
    pending !== undefined
      ? pending - frame / 2
      : clock?.fresh && clock.frameStart !== null
        ? clock.frameStart
        : Math.floor(video.currentTime / frame + 1e-6) * frame;
  seek(video, stepTarget(anchor, frame, direction, video.duration));
}

/**
 * The timestamp of the frame on screen. `currentTime` can sit just before it after a
 * pause, which would name a still after the frame before the one it shows.
 */
function shownAt(video: HTMLVideoElement): number {
  const clock = clocks.get(video);
  return clock?.fresh && clock.frameStart !== null ? clock.frameStart : video.currentTime;
}

/** The post a player belongs to: the open post's URL, or the feed card it sits in. */
function shortcodeOf(video: HTMLVideoElement): string | null {
  const link = video.closest('article')?.querySelector('a[href*="/p/"], a[href*="/reel/"]');
  return shortcodeFrom(location.pathname) ?? shortcodeFrom(link?.getAttribute('href') ?? '');
}

/**
 * The frame on screen as a PNG at the video's own resolution, not the size it is shown
 * at. Drawing reads the element; it does not seek, pause or reload it.
 */
async function grabFrame(video: HTMLVideoElement): Promise<Blob | string> {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) {
    return 'This frame hasn’t loaded yet.';
  }
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return 'Couldn’t capture this frame.';
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  try {
    // Throws when the video came straight from another origin without CORS. Instagram's
    // players stream through MediaSource, which is same-origin, so this is the exception.
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    return blob ?? 'Couldn’t capture this frame.';
  } catch {
    return 'This video can’t be captured.';
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

// --- the control bar --------------------------------------------------------

const BAR_CSS = `
:host { all: initial; }
.bar {
  position: fixed; left: 0; top: 0; z-index: ${BAR_Z_INDEX};
  display: flex; align-items: center; gap: 4px;
  box-sizing: border-box; height: ${BAR_HEIGHT}px; padding: 6px 8px 0;
  color: #fff; font: 500 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: .02em; touch-action: none; user-select: none; -webkit-user-select: none;
  opacity: 0; pointer-events: none; transition: opacity 140ms ease;
  will-change: transform, opacity;
}
.bar.shown { opacity: 1; pointer-events: auto; }
/* The shade runs from the bar down to the player's edge, under Instagram's own buttons
   when the bar sits above them, and never takes a click. */
.shade {
  position: absolute; left: 0; right: 0; top: 0; height: ${BAR_HEIGHT}px; z-index: -1;
  background: linear-gradient(to top, rgba(0,0,0,.6), rgba(0,0,0,0)); pointer-events: none;
}
button {
  all: unset; display: flex; align-items: center; justify-content: center; flex: none;
  min-width: 28px; height: 28px; border-radius: 7px; color: #fff; cursor: pointer;
  opacity: .92; transition: background 110ms ease, opacity 110ms ease;
}
button:hover { background: rgba(255,255,255,.16); opacity: 1; }
button:focus-visible { outline: 2px solid rgba(255,255,255,.8); outline-offset: -2px; }
button svg { display: block; filter: drop-shadow(0 1px 1px rgba(0,0,0,.35)); }
.speed { padding: 0 6px; font: 600 11px/1 system-ui, -apple-system, sans-serif; letter-spacing: 0; }
.time { flex: none; margin: 0 4px; opacity: .9; font-variant-numeric: tabular-nums; text-shadow: 0 1px 2px rgba(0,0,0,.4); }
.hit { position: relative; flex: 1; min-width: 40px; height: 28px; display: flex; align-items: center; cursor: pointer; }
.track { position: relative; width: 100%; height: 3px; border-radius: 2px; background: rgba(255,255,255,.3); transition: height 110ms ease; }
.fill { position: absolute; inset: 0 auto 0 0; width: 0; border-radius: inherit; background: #fff; }
.knob {
  position: absolute; top: 50%; left: 0; width: 12px; height: 12px; margin: -6px 0 0 -6px;
  border-radius: 50%; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.5);
  opacity: 0; transform: scale(.6); transition: opacity 110ms ease, transform 110ms ease; pointer-events: none;
}
.bar.active .track { height: 5px; }
.bar.active .knob { opacity: 1; transform: scale(1); }
.toast {
  position: absolute; right: 8px; bottom: ${BAR_HEIGHT + 4}px; padding: 6px 10px; border-radius: 8px;
  background: rgba(20,20,22,.84); font: 500 12px/1.2 system-ui, -apple-system, sans-serif; letter-spacing: 0;
  white-space: nowrap; opacity: 0; transform: translateY(4px); transition: opacity 160ms ease, transform 160ms ease;
  pointer-events: none;
}
.toast.on { opacity: 1; transform: none; }
`;

/**
 * One reusable bar, moved onto whichever player the cursor is on. Lives in a shadow root
 * on its own element in `document.body`, so React never tears it out, no stacking
 * context can bury it, and no stylesheet crosses either way. While attached it re-reads
 * the player's position each frame; detached, it costs nothing.
 */
class ControlBar {
  private readonly host = document.createElement('div');
  private readonly root = document.createElement('div');
  private readonly playBtn = document.createElement('button');
  private readonly prevBtn = document.createElement('button');
  private readonly nextBtn = document.createElement('button');
  private readonly shotBtn = document.createElement('button');
  private readonly speedBtn = document.createElement('button');
  private readonly muteBtn = document.createElement('button');
  private readonly time = document.createElement('span');
  private readonly hit = document.createElement('div');
  private readonly track = document.createElement('div');
  private readonly fill = document.createElement('div');
  private readonly knob = document.createElement('div');
  private readonly toast = document.createElement('div');
  private readonly shade = document.createElement('div');

  private video: HTMLVideoElement | null = null;
  private shown = false;
  private dragging = false;
  /** Where the pointer is on the track while dragging, 0–1. Painted instead of the playhead. */
  private dragAt = 0;
  private resumeAfterDrag = false;
  private hovering = false;
  private raf = 0;
  private toastTimer = 0;
  private lastNudge = 0;
  // paint() runs every frame; these keep it from rewriting markup that hasn't changed.
  private shownPaused: boolean | null = null;
  private shownMuted: boolean | null = null;
  private shownSpeed = 0;
  private shownTime = '';
  private shownWidth = -1;
  private shownActive: boolean | null = null;
  private shownOwnSound: boolean | null = null;
  private shownShade = -1;

  constructor() {
    this.host.setAttribute('data-saved-index', 'video-controls');
    const shadow = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = BAR_CSS;
    this.root.className = 'bar';
    this.speedBtn.className = 'speed';
    this.time.className = 'time';
    this.hit.className = 'hit';
    this.track.className = 'track';
    this.fill.className = 'fill';
    this.knob.className = 'knob';
    this.toast.className = 'toast';
    this.shade.className = 'shade';
    this.toast.setAttribute('role', 'status');

    const buttons: [HTMLButtonElement, string, string][] = [
      [this.playBtn, ICON_PLAY, 'Play'],
      [this.prevBtn, ICON_PREV_FRAME, 'Previous frame ( , )'],
      [this.nextBtn, ICON_NEXT_FRAME, 'Next frame ( . )'],
      [this.shotBtn, ICON_CAMERA, 'Save this frame · Shift-click to copy it'],
      [this.speedBtn, '1×', 'Playback speed'],
      [this.muteBtn, ICON_SOUND, 'Mute'],
    ];
    for (const [btn, content, title] of buttons) {
      btn.type = 'button';
      btn.innerHTML = content;
      btn.title = title;
      btn.setAttribute('aria-label', title);
    }

    this.track.append(this.fill, this.knob);
    this.hit.append(this.track);
    this.root.append(
      this.shade,
      this.playBtn,
      ...(FRAME_TOOLS ? [this.prevBtn, this.nextBtn] : []),
      this.time,
      this.hit,
      ...(FRAME_TOOLS ? [this.shotBtn] : []),
      this.speedBtn,
      this.muteBtn,
      this.toast,
    );
    shadow.append(style, this.root);
    document.body.appendChild(this.host);

    this.root.addEventListener('pointerenter', () => {
      this.hovering = true;
      this.paint();
    });
    this.root.addEventListener('pointerleave', () => {
      this.hovering = false;
      this.paint();
      queueRetarget();
    });

    // Instagram delegates through React's root container, which is not an ancestor of
    // this element, so its handlers never fire here. Stopping propagation anyway covers
    // the handful of listeners bound directly to document or window.
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu']) {
      this.host.addEventListener(type, (ev) => ev.stopPropagation());
    }

    this.playBtn.addEventListener('click', () => {
      const video = this.video;
      if (!video) return;
      if (video.paused) {
        void video.play().catch(() => {});
      } else {
        video.pause();
        pausedByBar = video;
      }
      this.paint();
    });
    this.prevBtn.addEventListener('click', () => this.video && stepFrame(this.video, -1));
    this.nextBtn.addEventListener('click', () => this.video && stepFrame(this.video, 1));
    this.shotBtn.addEventListener('click', (ev) => this.video && void this.capture(this.video, ev.shiftKey));
    this.speedBtn.addEventListener('click', () => {
      speed = nextSpeed(speed);
      if (this.video) applySpeed(this.video);
      this.say(speed === 1 ? 'Normal speed' : `${speedLabel(speed)} speed`);
      this.paint();
    });
    this.muteBtn.addEventListener('click', () => {
      if (!this.video) return;
      toggleSound(this.video);
      this.paint();
    });

    this.hit.addEventListener('pointerdown', this.onDown);
  }

  isBusy(): boolean {
    return this.dragging || this.hovering;
  }

  owns(el: Element): boolean {
    return el === this.host;
  }

  current(): HTMLVideoElement | null {
    return this.shown ? this.video : null;
  }

  attach(video: HTMLVideoElement): void {
    if (this.video !== video) {
      if (this.video) unwatchFrames(this.video);
      this.video = video;
      applySpeed(video);
      watchFrames(video);
      this.shownPaused = this.shownMuted = this.shownOwnSound = null;
      this.shownTime = '';
      this.shownSpeed = 0;
    }
    this.nudge();
    if (!this.raf) this.tick();
  }

  /** The pointer moved or a key was pressed: show the bar and restart the idle clock. */
  nudge(): void {
    this.lastNudge = performance.now();
    if (this.video && !scrolling) this.show(true);
  }

  /** Fade out at once (the page is scrolling), keeping the player for when it settles. */
  conceal(): void {
    if (!this.dragging) this.show(false);
  }

  hide(): void {
    if (this.dragging) return;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.video) unwatchFrames(this.video);
    this.video = null;
    // A hidden bar never gets its pointerleave; without this, isBusy() would stay true.
    this.hovering = false;
    this.show(false);
  }

  destroy(): void {
    this.hide();
    this.host.remove();
  }

  private show(on: boolean): void {
    if (this.shown === on) return;
    this.shown = on;
    this.root.classList.toggle('shown', on);
  }

  /** Download the frame on screen, or with `copy`, put it on the clipboard. */
  private async capture(video: HTMLVideoElement, copy: boolean): Promise<void> {
    const shot = await grabFrame(video);
    if (typeof shot === 'string') return this.say(shot);
    const size = `${video.videoWidth} × ${video.videoHeight}`;

    if (copy) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': shot })]);
        return this.say(`Copied · ${size}`);
      } catch {
        return this.say('Couldn’t copy. Click to download instead.');
      }
    }

    const url = URL.createObjectURL(shot);
    const link = document.createElement('a');
    link.href = url;
    link.download = frameFilename(shortcodeOf(video), shownAt(video));
    link.hidden = true;
    this.root.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    this.say(`Saved · ${size}`);
  }

  private say(message: string): void {
    this.toast.textContent = message;
    this.toast.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toast.classList.remove('on'), TOAST_MS);
  }

  /** Follow the player's visible part and playhead. Only runs while attached. */
  private tick = (): void => {
    this.raf = 0;
    const video = this.video;
    if (!video || !video.isConnected) return this.hide();

    const seen = seenBox(video);
    if (!bigEnough(seen)) return this.hide();

    // Instagram's own buttons along the bottom (its speaker, the tagged-people icon) stay
    // in view and clickable: the bar sits just above that row. With Instagram's speaker
    // right there, the bar has no sound button of its own.
    const igSound = soundButtonFor(video);
    const floor = igSound ? igSound.getBoundingClientRect().top - SOUND_ROW_GAP : null;
    const place = barBox(seen, BAR_HEIGHT, floor);
    if (this.shownOwnSound !== !igSound) {
      this.shownOwnSound = !igSound;
      this.muteBtn.style.display = igSound ? 'none' : '';
    }
    this.root.style.transform = `translate3d(${place.left}px, ${place.top}px, 0)`;
    const shade = Math.round(seen.bottom - place.top);
    if (this.shownShade !== shade) {
      this.shownShade = shade;
      this.shade.style.height = `${shade}px`;
    }
    if (this.shownWidth !== place.width) {
      this.shownWidth = place.width;
      this.root.style.width = `${place.width}px`;
      const steps = FRAME_TOOLS && place.width >= STEP_BUTTONS_MIN_PX;
      this.prevBtn.style.display = this.nextBtn.style.display = steps ? '' : 'none';
      this.speedBtn.style.display = place.width >= SPEED_MIN_PX ? '' : 'none';
    }

    // Out of the way while a video plays and the cursor rests; back on the next move.
    const idle = performance.now() - this.lastNudge > IDLE_MS;
    if (idle && !video.paused && !this.isBusy()) this.show(false);

    this.paint();
    this.raf = requestAnimationFrame(this.tick);
  };

  private paint(): void {
    const video = this.video;
    if (!video) return;

    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    // While dragging, the slider is where the pointer is; the picture catches up behind.
    const at = this.dragging ? this.dragAt * duration : video.currentTime;
    const pct = duration > 0 ? clamp(at / duration, 0, 1) * 100 : 0;
    this.fill.style.width = `${pct}%`;
    this.knob.style.left = `${pct}%`;

    const active = this.hovering || this.dragging;
    if (this.shownActive !== active) {
      this.shownActive = active;
      this.root.classList.toggle('active', active);
    }
    if (this.shownPaused !== video.paused) {
      this.shownPaused = video.paused;
      this.playBtn.innerHTML = video.paused ? ICON_PLAY : ICON_PAUSE;
      this.playBtn.title = video.paused ? 'Play' : 'Pause';
      this.playBtn.setAttribute('aria-label', this.playBtn.title);
    }
    // Read from the video every frame, so a press of Instagram's own button shows here too.
    if (this.shownMuted !== video.muted) {
      this.shownMuted = video.muted;
      this.muteBtn.innerHTML = video.muted ? ICON_MUTED : ICON_SOUND;
      this.muteBtn.title = video.muted ? 'Turn sound on' : 'Mute';
      this.muteBtn.setAttribute('aria-label', this.muteBtn.title);
    }
    if (this.shownSpeed !== video.playbackRate) {
      this.shownSpeed = video.playbackRate;
      this.speedBtn.textContent = speedLabel(video.playbackRate);
    }
    // Hundredths only when still: enough to tell frames apart, without a blur of digits.
    const precise = video.paused || this.dragging;
    const label = `${timecode(at, precise)} / ${timecode(duration)}`;
    if (this.shownTime !== label) {
      this.shownTime = label;
      this.time.textContent = label;
    }
  }

  private onDown = (ev: PointerEvent): void => {
    const video = this.video;
    if (!video) return;
    ev.preventDefault();

    this.dragging = true;
    // A playing video fights the drag for the decoder; hold it still and carry on after.
    this.resumeAfterDrag = !video.paused;
    if (this.resumeAfterDrag) video.pause();
    this.hit.setPointerCapture(ev.pointerId);
    this.seekTo(ev.clientX);

    this.hit.addEventListener('pointermove', this.onMove);
    this.hit.addEventListener('pointerup', this.onUp, { once: true });
    this.hit.addEventListener('pointercancel', this.onUp, { once: true });
  };

  private onMove = (ev: PointerEvent): void => {
    if (this.dragging) this.seekTo(ev.clientX);
  };

  private onUp = (): void => {
    this.dragging = false;
    this.hit.removeEventListener('pointermove', this.onMove);
    if (this.resumeAfterDrag) void this.video?.play().catch(() => {});
    this.resumeAfterDrag = false;
    // A drag that ends off the bar ends in a click on the page. Swallow exactly that one,
    // or releasing the scrubber opens the post underneath.
    window.addEventListener('click', swallowOnce, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallowOnce, { capture: true }), 0);
    this.nudge();
    this.paint();
  };

  private seekTo(clientX: number): void {
    const video = this.video;
    if (!video || !Number.isFinite(video.duration)) return;
    const r = this.track.getBoundingClientRect();
    if (width(boxOf(r)) === 0) return;
    this.dragAt = clamp((clientX - r.left) / r.width, 0, 1);
    seek(video, this.dragAt * video.duration);
    this.paint();
  }
}

function swallowOnce(ev: Event): void {
  ev.stopPropagation();
  ev.preventDefault();
}
