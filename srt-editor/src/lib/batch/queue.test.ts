import { describe, expect, it } from "vitest";
import {
  applySkipSetting,
  buildQueueItems,
  isQuotaOrAuthError,
  mergeQueueItems,
  removeQueueItem,
  summarizeQueue,
  type ScannedMedia,
} from "./queue";

const sample = (name: string, hasSrt = false): ScannedMedia => ({
  path: `C:\\OneDrive\\${name}`,
  name,
  srtPath: `C:\\OneDrive\\${name}.srt`,
  txtPath: `C:\\OneDrive\\${name}.txt`,
  hasSrt,
  hasTxt: false,
  isCloudOnly: true,
  sizeBytes: 1024,
});

describe("batch queue helpers", () => {
  it("marks existing SRT items as skipped when skipExistingSrt is true", () => {
    const items = buildQueueItems([sample("a.mp3", true), sample("b.mp3", false)], true);
    expect(items[0].status).toBe("skipped");
    expect(items[1].status).toBe("pending");
  });

  it("merges folders without duplicating paths", () => {
    const first = buildQueueItems([sample("a.mp3")], true);
    const second = buildQueueItems([sample("a.mp3"), sample("b.m4a")], true);
    const merged = mergeQueueItems(first, second);
    expect(merged.map((i) => i.name)).toEqual(["a.mp3", "b.m4a"]);
  });

  it("toggles pending/skipped when skipExistingSrt changes", () => {
    const items = buildQueueItems([sample("a.mp3", true)], true);
    expect(applySkipSetting(items, false)[0].status).toBe("pending");
    expect(applySkipSetting(applySkipSetting(items, false), true)[0].status).toBe("skipped");
  });

  it("summarizes queue counts and cost", () => {
    const items = buildQueueItems([sample("a.mp3", true), sample("b.mp3")], true);
    items[1].status = "done";
    items[1].costUsd = 0.12;
    expect(summarizeQueue(items)).toEqual({
      total: 2,
      pending: 0,
      running: 0,
      done: 1,
      skipped: 1,
      error: 0,
      totalCostUsd: 0.12,
    });
  });

  it("detects fatal quota and auth errors", () => {
    expect(isQuotaOrAuthError("Gemini returned 403 Forbidden: API key invalid")).toBe(true);
    expect(isQuotaOrAuthError("Quota exceeded for metric")).toBe(true);
    expect(isQuotaOrAuthError("ffmpeg failed: corrupt stream")).toBe(false);
  });

  it("removes a specific item by path", () => {
    const items = buildQueueItems([sample("a.mp3"), sample("b.mp3")], false);
    const next = removeQueueItem(items, items[0].path);
    expect(next.map((i) => i.name)).toEqual(["b.mp3"]);
  });
});
