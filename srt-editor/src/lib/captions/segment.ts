/**
 * Locale-aware text segmentation shared by word timing and line wrapping.
 *
 * Thai (and CJK) write without spaces, so splitting on `/\s+/` treats a whole
 * sentence as one unbreakable word — the caption then runs straight past the
 * wrap width. `Intl.Segmenter` does dictionary-based word breaking per locale,
 * which gives both real per-word timing and legal break points to wrap at.
 *
 * Kept in its own module so `wrap.ts` and `words.ts` can both use it without
 * importing each other.
 */

const cache = new Map<string, Intl.Segmenter>();

/** A cached segmenter for `locale`/`granularity`, or null where unsupported. */
export function segmenter(
  locale: string,
  granularity: "word" | "grapheme",
): Intl.Segmenter | null {
  if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") {
    return null;
  }
  const key = `${granularity}:${locale || "und"}`;
  const hit = cache.get(key);
  if (hit) return hit;
  try {
    const seg = new Intl.Segmenter(locale || undefined, { granularity });
    cache.set(key, seg);
    return seg;
  } catch {
    return null;
  }
}

/**
 * Break points inside a run that has no spaces to wrap at: the run's own words,
 * each keeping any trailing punctuation so nothing is lost when they are
 * rejoined. Returns `[text]` where segmentation is unavailable.
 */
export function breakableWords(text: string, locale: string): string[] {
  const seg = segmenter(locale, "word");
  if (!seg) return [text];
  const out: string[] = [];
  for (const part of seg.segment(text)) {
    if (part.isWordLike || out.length === 0) out.push(part.segment);
    else out[out.length - 1] += part.segment;
  }
  return out.length > 0 ? out : [text];
}

/**
 * Grapheme clusters, so a last-resort character break never separates a Thai
 * vowel or tone mark (or an emoji's parts) from the glyph it belongs to.
 * Falls back to code points where segmentation is unavailable.
 */
export function graphemes(text: string): string[] {
  const seg = segmenter("", "grapheme");
  if (!seg) return [...text];
  return [...seg.segment(text)].map((p) => p.segment);
}
