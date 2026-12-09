import { invoke } from "@tauri-apps/api/core";
import type { SubtitleBlock } from "../blocks/types";

export type ClipFormat = "wav" | "mp3" | "m4a";
export type ClipExportMode = "split" | "merge" | "both";

export interface ClipRange {
  index: number;
  startSec: number;
  endSec: number;
  text: string;
}

export interface ExportClipsResult {
  files: string[];
}

/**
 * Build clamped clip ranges from selected blocks (or all blocks if none are
 * selected), applying start/end padding in seconds.
 */
export function buildClipRanges(
  blocks: SubtitleBlock[],
  selectedIds: string[],
  padStartSec = 0,
  padEndSec = 0,
  maxDurationSec?: number,
): ClipRange[] {
  const selectedSet = new Set(selectedIds);
  const chosen =
    selectedSet.size > 0
      ? blocks.filter((b) => selectedSet.has(b.id))
      : blocks;

  const padS = Math.max(0, padStartSec);
  const padE = Math.max(0, padEndSec);

  return chosen
    .map((b, i) => {
      const startSec = Math.max(0, Math.round((b.start - padS) * 1000) / 1000);
      let endSec = Math.round((b.end + padE) * 1000) / 1000;
      if (maxDurationSec !== undefined && maxDurationSec > 0) {
        endSec = Math.min(maxDurationSec, endSec);
      }
      return {
        index: i + 1,
        startSec,
        endSec: Math.max(startSec + 0.05, endSec),
        text: b.text,
      };
    })
    .filter((r) => r.endSec > r.startSec);
}

export async function exportAudioClips(params: {
  mediaPath: string;
  outDir: string;
  baseName: string;
  format: ClipFormat;
  mode: ClipExportMode;
  ranges: ClipRange[];
}): Promise<ExportClipsResult> {
  return invoke<ExportClipsResult>("export_audio_clips", params);
}
