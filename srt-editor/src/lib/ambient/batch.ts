import { invoke } from "@tauri-apps/api/core";
import type { ScannedMedia } from "../batch/queue";
import type { UnmatchedTxt } from "../align/batch";

export interface VideoFolderScan {
  media: ScannedMedia[];
  unmatchedSrts: UnmatchedTxt[];
}

export interface BatchVideoItem {
  path: string;
  name: string;
  srtPath: string;
  hasSrt: boolean;
  selected: boolean;
  status: "pending" | "running" | "done" | "error";
  pct: number;
  error?: string;
}

export async function scanVideoFolder(
  folder: string,
  recursive: boolean,
): Promise<VideoFolderScan> {
  return invoke<VideoFolderScan>("scan_video_folder", { folder, recursive });
}

export async function listPhotosInFolder(folder: string): Promise<string[]> {
  return invoke<string[]>("list_photos_in_folder", { folder });
}

export function buildBatchVideoItems(media: ScannedMedia[]): BatchVideoItem[] {
  return media.map((m) => ({
    path: m.path,
    name: m.name,
    srtPath: m.hasSrt ? m.srtPath : "",
    hasSrt: m.hasSrt,
    selected: m.hasSrt,
    status: "pending",
    pct: 0,
  }));
}

export function linkSrtToVideoItem(
  items: BatchVideoItem[],
  mediaPath: string,
  srtPath: string,
): BatchVideoItem[] {
  return items.map((it) =>
    it.path === mediaPath
      ? {
          ...it,
          srtPath,
          hasSrt: true,
          selected: true,
          status: "pending",
          error: undefined,
        }
      : it,
  );
}

/**
 * Build an ordered `|`-separated photo list for `make_video.py`, shared by every
 * item in the batch.
 */
export function buildBatchPhotoList(
  singlePhoto: string,
  photoPool: string[],
): string {
  return photoPool.length > 0 ? photoPool.join("|") : singlePhoto;
}
