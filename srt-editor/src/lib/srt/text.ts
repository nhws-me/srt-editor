import type { SubtitleBlock } from "../blocks/types";

/**
 * Serialize subtitle blocks into a plain-text transcript (one cue per line,
 * in start-time order). Costs zero extra API tokens when generated alongside SRT.
 */
export function blocksToText(blocks: SubtitleBlock[]): string {
  const sorted = [...blocks].sort((a, b) => a.start - b.start);
  const lines = sorted
    .map((b) => b.text.trim())
    .filter((line) => line.length > 0);
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}
