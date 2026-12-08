import { invoke } from "@tauri-apps/api/core";

export interface ScannedMedia {
  path: string;
  name: string;
  srtPath: string;
  txtPath: string;
  hasSrt: boolean;
  hasTxt: boolean;
  isCloudOnly: boolean;
  sizeBytes: number;
}

export type BatchItemStatus =
  | "pending"
  | "skipped"
  | "running"
  | "done"
  | "error";

export interface BatchItem extends ScannedMedia {
  status: BatchItemStatus;
  error?: string;
  blocksCount?: number;
  costUsd?: number;
}

export interface BatchOptions {
  skipExistingSrt: boolean;
  exportTxt: boolean;
  freeOneDriveSpace: boolean;
  recursive: boolean;
}

export const DEFAULT_BATCH_OPTIONS: BatchOptions = {
  skipExistingSrt: true,
  exportTxt: true,
  freeOneDriveSpace: true,
  recursive: true,
};

export interface QueueSummary {
  total: number;
  pending: number;
  running: number;
  done: number;
  skipped: number;
  error: number;
  totalCostUsd: number;
}

export function buildQueueItems(
  scanned: ScannedMedia[],
  skipExistingSrt: boolean,
): BatchItem[] {
  return scanned.map((item) => ({
    ...item,
    status: skipExistingSrt && item.hasSrt ? "skipped" : "pending",
  }));
}

export function mergeQueueItems(
  existing: BatchItem[],
  incoming: BatchItem[],
): BatchItem[] {
  const seen = new Set(existing.map((i) => i.path));
  const added = incoming.filter((i) => !seen.has(i.path));
  return [...existing, ...added];
}

export function removeQueueItem(items: BatchItem[], path: string): BatchItem[] {
  return items.filter((item) => item.path !== path);
}

export function applySkipSetting(
  items: BatchItem[],
  skipExistingSrt: boolean,
): BatchItem[] {
  return items.map((item) => {
    if (item.status === "pending" && skipExistingSrt && item.hasSrt) {
      return { ...item, status: "skipped" };
    }
    if (item.status === "skipped" && !skipExistingSrt) {
      return { ...item, status: "pending" };
    }
    return item;
  });
}

export function summarizeQueue(items: BatchItem[]): QueueSummary {
  let pending = 0;
  let running = 0;
  let done = 0;
  let skipped = 0;
  let error = 0;
  let totalCostUsd = 0;
  for (const item of items) {
    if (item.status === "pending") pending++;
    else if (item.status === "running") running++;
    else if (item.status === "done") done++;
    else if (item.status === "skipped") skipped++;
    else if (item.status === "error") error++;
    if (item.costUsd) totalCostUsd += item.costUsd;
  }
  return {
    total: items.length,
    pending,
    running,
    done,
    skipped,
    error,
    totalCostUsd,
  };
}

/** Detect fatal auth, billing, or quota errors where retrying other files would fail too. */
export function isQuotaOrAuthError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("401") ||
    lower.includes("402") ||
    lower.includes("403") ||
    lower.includes("api_key") ||
    lower.includes("api key") ||
    lower.includes("quota") ||
    lower.includes("billing") ||
    lower.includes("insufficient")
  );
}

export const scanMediaFolder = (
  folder: string,
  recursive: boolean,
): Promise<ScannedMedia[]> =>
  invoke("scan_media_folder", { folder, recursive });

export const onedriveFreeSpace = (path: string): Promise<void> =>
  invoke("onedrive_free_space", { path });
