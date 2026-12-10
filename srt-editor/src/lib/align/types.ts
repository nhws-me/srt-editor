export type AlignBackend = "faster-whisper" | "whisper-http";
export type AlignDevice = "auto" | "cuda" | "cpu";
export type AlignComputeType = "auto" | "float16" | "int8" | "int8_float16";

export interface AlignmentSettings {
  backend: AlignBackend;
  /** Python executable for `faster-whisper` (e.g. `python`, `python3`, or venv path). */
  pythonPath: string;
  /** Whisper model size or local path (e.g. `large-v3-turbo`, `large-v3`, `medium`). */
  model: string;
  /** Execution device for `faster-whisper`. */
  device: AlignDevice;
  /** CTranslate2 compute precision. */
  computeType: AlignComputeType;
  /** Batch size for faster-whisper BatchedInferencePipeline (1 = unbatched, 8/16 = GPU batched). */
  batchSize: number;
  /** Base URL for an OpenAI-compatible `/audio/transcriptions` Whisper server. */
  endpointUrl: string;
  /** Optional ISO-639-1 language hint (e.g. `th`, `en`); empty = auto-detect. */
  language: string;
  /** Auto-split long `.txt` paragraphs into subtitle cues of at most this many chars (0 = keep original lines). */
  maxCharsPerCue: number;
  /** Auto-correct rules (`wrong => right`) and Dhamma vocabulary hints. */
  glossary: string;
  /** Play notification sound when alignment finishes. */
  notifySound: boolean;
  /** Extend each cue's end time to 0.1s before the next cue's start (true) or cut at last spoken word (false). */
  extendToNext?: boolean;
}

export interface GpuProfilePreset {
  id: string;
  device: AlignDevice;
  computeType: AlignComputeType;
  batchSize: number;
}

export const GPU_PROFILES: GpuProfilePreset[] = [
  { id: "gpu16", device: "cuda", computeType: "float16", batchSize: 1 },
  { id: "gpu8fast", device: "cuda", computeType: "int8_float16", batchSize: 1 },
  { id: "cpu", device: "cpu", computeType: "int8", batchSize: 1 },
];

export function matchGpuProfile(s: AlignmentSettings): string {
  if (s.device === "cpu") return "cpu";
  if (s.computeType === "int8_float16") return "gpu8fast";
  return "gpu16";
}

export const THAI_DHAMMA_PRESET: Partial<AlignmentSettings> = {
  backend: "faster-whisper",
  model: "large-v3",
  device: "cuda",
  computeType: "float16",
  batchSize: 1,
  language: "th",
  maxCharsPerCue: 70,
  glossary: "",
  notifySound: true,
  extendToNext: true,
};

export const DEFAULT_ALIGNMENT: AlignmentSettings = {
  backend: "faster-whisper",
  pythonPath: "python",
  model: "large-v3",
  device: "cuda",
  computeType: "float16",
  batchSize: 1,
  endpointUrl: "http://localhost:8000/v1",
  language: "th",
  maxCharsPerCue: 70,
  glossary: "",
  notifySound: true,
  extendToNext: true,
};

export interface TimedWord {
  word: string;
  start: number;
  end: number;
}

export interface TimedSegment {
  text: string;
  start: number;
  end: number;
}

export interface WhisperOutput {
  language?: string;
  durationSec: number;
  segments: TimedSegment[];
  words: TimedWord[];
}

export interface WhisperCheckResult {
  ok: boolean;
  detail: string;
  cuda: boolean;
}
