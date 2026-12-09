import { invoke } from "@tauri-apps/api/core";
import type { ScannedMedia } from "../batch/queue";

export interface UnmatchedTxt {
  path: string;
  name: string;
}

export interface AlignFolderScan {
  media: ScannedMedia[];
  unmatchedTxts: UnmatchedTxt[];
}

export type BatchAlignStatus = "pending" | "running" | "done" | "error";

export interface BatchAlignItem {
  path: string;
  name: string;
  srtPath: string;
  txtPath: string;
  hasTxt: boolean;
  hasSrt: boolean;
  selected: boolean;
  status: BatchAlignStatus;
  pct: number;
  blocksCount?: number;
  error?: string;
}

export async function scanAlignFolder(
  folder: string,
  recursive: boolean,
): Promise<AlignFolderScan> {
  return invoke<AlignFolderScan>("scan_align_folder", { folder, recursive });
}

export function buildBatchAlignItems(
  media: ScannedMedia[],
  skipExistingSrt = false,
): BatchAlignItem[] {
  return media.map((m) => ({
    path: m.path,
    name: m.name,
    srtPath: m.srtPath,
    txtPath: m.hasTxt ? m.txtPath : "",
    hasTxt: m.hasTxt,
    hasSrt: m.hasSrt,
    selected: m.hasTxt && (!skipExistingSrt || !m.hasSrt),
    status: "pending",
    pct: 0,
  }));
}

export function linkTxtToItem(
  items: BatchAlignItem[],
  mediaPath: string,
  txtPath: string,
): BatchAlignItem[] {
  return items.map((it) =>
    it.path === mediaPath
      ? {
          ...it,
          txtPath,
          hasTxt: true,
          selected: true,
          status: "pending",
          error: undefined,
        }
      : it,
  );
}

export function summarizeBatchAlign(items: BatchAlignItem[]) {
  let matched = 0;
  let missingTxt = 0;
  let selected = 0;
  let done = 0;
  let error = 0;
  for (const it of items) {
    if (it.hasTxt) matched++;
    else missingTxt++;
    if (it.selected && it.hasTxt) selected++;
    if (it.status === "done") done++;
    else if (it.status === "error") error++;
  }
  return { total: items.length, matched, missingTxt, selected, done, error };
}
