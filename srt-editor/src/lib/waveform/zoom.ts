/**
 * Waveform zoom, in pixels per second, and what a wheel gesture over the
 * waveform means. Kept pure because the gesture is the part that differs per
 * platform, and a webview is the worst place to debug it.
 */

/** `FIT` is not a zoom level: it lets the whole clip fill the pane. */
export const FIT = 0;
export const ZOOM_MIN = 4;
export const ZOOM_MAX = 600;
/** One mouse-wheel notch. */
export const ZOOM_STEP = 1.4;

/** Chromium reports a notch as 100px; lines and pages are scaled onto that. */
const NOTCH_PX = 100;
const LINE_PX = 16;
const PAGE_PX = 400;
/** Bounds per event, so a flung trackpad cannot jump straight to a limit. */
const MIN_NOTCHES = 0.15;
const MAX_NOTCHES = 3;

export const clampZoom = (pxPerSec: number): number =>
  Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, pxPerSec));

/** Pixels per second that makes `durationSec` exactly fill `widthPx`. */
export const fitZoom = (widthPx: number, durationSec: number): number =>
  widthPx / Math.max(durationSec, 0.001);

/** The fields of a `WheelEvent` the decision needs, so tests need no DOM. */
export interface WheelLike {
  deltaX: number;
  deltaY: number;
  /** 0 = pixels, 1 = lines, 2 = pages. */
  deltaMode?: number;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

export type WheelIntent =
  | { kind: "zoom"; factor: number }
  | { kind: "scroll" };

function toPixels(delta: number, mode = 0): number {
  if (mode === 1) return delta * LINE_PX;
  if (mode === 2) return delta * PAGE_PX;
  return delta;
}

/**
 * A vertical wheel zooms; Shift, or a horizontal wheel, pans. Zoom used to
 * require Ctrl/⌘/Alt, which left it unreachable on Windows — WebView2 claims
 * Ctrl+wheel for its own page zoom before the page sees a usable event — so
 * the modifier is now optional rather than required. The waveform has nothing
 * to scroll vertically, so nothing is lost by taking the plain wheel.
 */
export function wheelIntent(e: WheelLike): WheelIntent {
  const modified = Boolean(e.ctrlKey || e.metaKey || e.altKey);
  if (e.shiftKey && !modified) return { kind: "scroll" };
  const dy = toPixels(e.deltaY, e.deltaMode);
  const dx = toPixels(e.deltaX, e.deltaMode);
  // A trackpad swipe sideways is a pan, unless a modifier says otherwise.
  if (dy === 0 || (!modified && Math.abs(dx) > Math.abs(dy))) {
    return { kind: "scroll" };
  }
  const notches = Math.min(
    MAX_NOTCHES,
    Math.max(MIN_NOTCHES, Math.abs(dy) / NOTCH_PX),
  );
  // Wheel up (negative delta) zooms in, as in every timeline editor.
  return { kind: "zoom", factor: ZOOM_STEP ** (dy < 0 ? notches : -notches) };
}
