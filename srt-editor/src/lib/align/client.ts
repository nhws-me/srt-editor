import { invoke } from "@tauri-apps/api/core";
import type {
  AlignmentSettings,
  WhisperCheckResult,
  WhisperOutput,
} from "./types";

export async function checkFasterWhisper(
  pythonPath: string,
): Promise<WhisperCheckResult> {
  return invoke<WhisperCheckResult>("check_faster_whisper", { pythonPath });
}

export async function cancelAlignment(): Promise<void> {
  await invoke("cancel_alignment");
}

export async function alignWhisperLocal(
  mediaPath: string,
  settings: AlignmentSettings,
  initialPrompt = "",
): Promise<WhisperOutput> {
  return invoke<WhisperOutput>("align_whisper_local", {
    mediaPath,
    pythonPath: settings.pythonPath,
    model: settings.model,
    device: settings.device,
    computeType: settings.computeType,
    batchSize: settings.batchSize ?? 8,
    language: settings.language,
    initialPrompt,
  });
}

export async function alignWhisperHttp(
  mediaPath: string,
  settings: AlignmentSettings,
): Promise<WhisperOutput> {
  return invoke<WhisperOutput>("align_whisper_http", {
    mediaPath,
    endpointUrl: settings.endpointUrl,
    model: settings.model,
    language: settings.language,
  });
}
