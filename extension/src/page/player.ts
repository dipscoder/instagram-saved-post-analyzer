/**
 * The geometry and small decisions behind the video controls. Pure, so `npm run verify`
 * checks them in plain Node; video.ts does the DOM side.
 */

/** A rectangle in viewport pixels, as `getBoundingClientRect` gives one. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function boxOf(r: { left: number; top: number; right: number; bottom: number }): Box {
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

export function width(b: Box): number {
  return b.right - b.left;
}

export function height(b: Box): number {
  return b.bottom - b.top;
}

export function contains(b: Box, x: number, y: number): boolean {
  return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
}

/** The overlap of two boxes, or null when they do not overlap. */
export function intersect(a: Box, b: Box): Box | null {
  const out = {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
  return out.right > out.left && out.bottom > out.top ? out : null;
}

/**
 * Where the picture actually is inside a `<video>` box. With `object-fit: contain` a
 * landscape clip in a tall player sits in a band with black above and below; the bar
 * belongs on the picture, not on the black. Any other fit fills the box.
 */
export function pictureBox(box: Box, videoWidth: number, videoHeight: number, fit: string): Box {
  if (fit !== 'contain' || videoWidth <= 0 || videoHeight <= 0) return box;
  const w = width(box);
  const h = height(box);
  if (w <= 0 || h <= 0) return box;
  const scale = Math.min(w / videoWidth, h / videoHeight);
  const pw = videoWidth * scale;
  const ph = videoHeight * scale;
  const left = box.left + (w - pw) / 2;
  const top = box.top + (h - ph) / 2;
  return { left, top, right: left + pw, bottom: top + ph };
}

/**
 * The part of a player you can actually see: its picture, cut by every ancestor that
 * clips (a carousel hides the slides beside the one shown this way) and by the viewport.
 * Null when nothing of it shows.
 */
export function visibleBox(picture: Box, clips: readonly Box[], viewport: Box): Box | null {
  let seen: Box | null = intersect(picture, viewport);
  for (const clip of clips) {
    if (!seen) return null;
    seen = intersect(seen, clip);
  }
  return seen;
}

/** Players smaller than this, either way, get no bar: tracking pixels and thumbnails. */
export const MIN_PLAYER_PX = 120;

export function bigEnough(b: Box | null): b is Box {
  return b !== null && width(b) >= MIN_PLAYER_PX && height(b) >= MIN_PLAYER_PX;
}

/**
 * The bar spans the bottom of what is visible of the player, so it never floats off it.
 * With a `floor` (the top of Instagram's own row of buttons at the bottom of the player:
 * its speaker, the tagged-people icon) it sits just above that row instead, so those
 * stay visible and clickable. A floor too high up to leave room is ignored.
 */
export function barBox(visible: Box, barHeight: number, floor?: number | null): { left: number; top: number; width: number } {
  let bottom = visible.bottom;
  if (floor != null && floor < bottom && floor - barHeight >= visible.top + height(visible) / 2) bottom = floor;
  return { left: visible.left, top: bottom - barHeight, width: width(visible) };
}

/** Playback speeds the speed button steps through, in order, wrapping round. */
export const SPEEDS = [1, 1.25, 1.5, 2, 0.5] as const;

export function nextSpeed(rate: number): number {
  const at = SPEEDS.findIndex((s) => Math.abs(s - rate) < 1e-6);
  return SPEEDS[(at + 1) % SPEEDS.length] ?? 1;
}

export function speedLabel(rate: number): string {
  return `${Number(rate.toFixed(2))}×`;
}

/**
 * Whether an accessible name is a sound toggle: Instagram labels its own as "Audio is
 * muted" / "Audio is playing", older builds "Toggle audio", and other players say mute
 * or sound. A volume slider is not a toggle, and a link to a track's page ("Original
 * audio") is filtered out by the caller, which only accepts buttons outside links.
 */
export function isSoundLabel(label: string | null | undefined): boolean {
  if (!label) return false;
  if (/\bvolume\b/i.test(label)) return false;
  return /\b(audio is|toggle audio|mute|unmute|sound (on|off)|turn (on|off) (sound|audio))\b/i.test(label);
}
