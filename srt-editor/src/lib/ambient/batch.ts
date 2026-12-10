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

/** Pick photo for item index `idx`: exact stem match if present, else rotate through pool. */
export function pickPhotoForIndex(
  mediaPath: string,
  idx: number,
  singlePhoto: string,
  photoPool: string[],
): string {
  if (photoPool.length > 0) {
    const stem =
      mediaPath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "").toLowerCase() ??
      "";
    const exact = photoPool.find((p) => {
      const pStem =
        p.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "").toLowerCase() ?? "";
      return pStem === stem;
    });
    if (exact) return exact;
    return photoPool[idx % photoPool.length];
  }
  return singlePhoto;
}

/**
 * Build a `|`-separated photo list for `make_video.py`: keeps the matched/pinned
 * first photo at index 0, and shuffles all remaining photos from `photoPool`.
 */
export function buildBatchPhotoList(
  mediaPath: string,
  idx: number,
  singlePhoto: string,
  photoPool: string[],
  rng: () => number = Math.random,
): string {
  const first = pickPhotoForIndex(mediaPath, idx, singlePhoto, photoPool);
  if (!first) return "";
  if (photoPool.length <= 1) return first;
  const rest = photoPool.filter((p) => p !== first);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [first, ...rest].join("|");
}
