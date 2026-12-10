import { listen } from "@tauri-apps/api/event";
import {
  alignTranscriptToSegments,
  alignTranscriptToWords,
  extendBlocksToNextStart,
  parseTranscriptLines,
} from "../align/align";
import { alignWhisperHttp, alignWhisperLocal } from "../align/client";
import {
  applyGlossaryReplacements,
  buildWhisperInitialPrompt,
  parseGlossary,
} from "../align/glossary";
import {
  parseAlignProgressLine,
  type PercentProgress,
} from "../align/progress";
import type { AlignmentSettings } from "../align/types";
import type { SubtitleBlock } from "../blocks/types";

export interface AlignCallbacks {
  log: (message: string, status?: "info" | "run" | "ok" | "err") => void;
  onProgress?: (progress: PercentProgress) => void;
}

/**
 * Forced Alignment pipeline (0 API tokens):
 * 1. Apply any `wrong => right` glossary auto-corrections to the transcript.
 * 2. Extract 16 kHz mono WAV and run local `faster-whisper` or Whisper HTTP.
 * 3. Align the corrected `.txt` transcript lines to the returned word/segment
 *    timestamps without altering the transcript wording.
 */
export async function runForcedAlignment(
  mediaPath: string,
  transcriptText: string,
  settings: AlignmentSettings,
  cb: AlignCallbacks,
): Promise<SubtitleBlock[]> {
  const { rules, vocabTerms } = parseGlossary(settings.glossary ?? "");
  const correctedText = applyGlossaryReplacements(transcriptText, rules);
  const initialPrompt = buildWhisperInitialPrompt(vocabTerms);

  const lines = parseTranscriptLines(
    correctedText,
    settings.maxCharsPerCue ?? 70,
  );
  if (lines.length === 0) {
    throw new Error("Transcript is empty — paste or import a .txt file first.");
  }

  const engineLabel =
    settings.backend === "faster-whisper"
      ? `faster-whisper (${settings.model}, ${settings.device})`
      : `Whisper HTTP (${settings.endpointUrl})`;

  cb.log(
    `Step 1/2 — running ${engineLabel} locally (0 API tokens)…`,
    "run",
  );
  cb.onProgress?.({ pct: 2, label: "กำลังเตรียมไฟล์เสียง…" });

  let knownDuration = 0;
  const unlisten = await listen<string>("align-progress", (e) => {
    cb.log(`Align: ${e.payload}`, "info");
    const parsed = parseAlignProgressLine(e.payload, knownDuration);
    knownDuration = parsed.durationSec;
    if (parsed.progress) cb.onProgress?.(parsed.progress);
  });

  try {
    const out =
      settings.backend === "faster-whisper"
        ? await alignWhisperLocal(mediaPath, settings, initialPrompt)
        : await alignWhisperHttp(mediaPath, settings);

    cb.onProgress?.({ pct: 99, label: "กำลังจับคู่ข้อความกับเวลา…" });
    cb.log(
      `Whisper finished: ${out.words.length} word(s), ${out.segments.length} segment(s)`,
      "ok",
    );

    cb.log(
      `Step 2/2 — aligning ${lines.length} transcript line(s) to timestamps…`,
      "run",
    );

    const rawBlocks =
      out.words.length > 0
        ? alignTranscriptToWords(lines, out.words, out.durationSec)
        : alignTranscriptToSegments(lines, out.segments, out.durationSec);
    const blocks =
      (settings.extendToNext ?? true)
        ? extendBlocksToNextStart(rawBlocks, 0.1)
        : rawBlocks;

    cb.onProgress?.({ pct: 100, label: "เสร็จเรียบร้อย" });
    cb.log(`Done: ${blocks.length} aligned subtitle block(s)`, "ok");
    return blocks;
  } finally {
    unlisten();
  }
}
