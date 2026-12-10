import { describe, expect, it } from "vitest";
import {
  buildBatchPhotoList,
  buildBatchVideoItems,
  linkSrtToVideoItem,
  pickPhotoForIndex,
} from "./batch";
import type { ScannedMedia } from "../batch/queue";

const sample: ScannedMedia[] = [
  {
    path: "C:/dir/ep01.mp3",
    name: "ep01.mp3",
    srtPath: "C:/dir/ep01.srt",
    txtPath: "",
    hasSrt: true,
    hasTxt: false,
    isCloudOnly: false,
    sizeBytes: 100,
  },
  {
    path: "C:/dir/ep02.mp3",
    name: "ep02.mp3",
    srtPath: "C:/dir/ep02.srt",
    txtPath: "",
    hasSrt: false,
    hasTxt: false,
    isCloudOnly: false,
    sizeBytes: 100,
  },
];

describe("batch video helpers", () => {
  it("auto-selects matched audio+srt and links missing srt", () => {
    const items = buildBatchVideoItems(sample);
    expect(items[0].selected).toBe(true);
    expect(items[1].selected).toBe(false);
    const linked = linkSrtToVideoItem(
      items,
      "C:/dir/ep02.mp3",
      "C:/dir/ep02_v2.srt",
    );
    expect(linked[1].hasSrt).toBe(true);
    expect(linked[1].selected).toBe(true);
  });

  it("rotates photos or matches by stem", () => {
    const pool = ["C:/p/a.jpg", "C:/p/ep02.png"];
    expect(pickPhotoForIndex("C:/dir/ep01.mp3", 0, "", pool)).toBe("C:/p/a.jpg");
    expect(pickPhotoForIndex("C:/dir/ep02.mp3", 0, "", pool)).toBe(
      "C:/p/ep02.png",
    );
  });

  it("keeps matched first photo and shuffles remaining pool photos", () => {
    const pool = ["C:/p/a.jpg", "C:/p/b.jpg", "C:/p/ep02.png", "C:/p/c.jpg"];
    const out = buildBatchPhotoList("C:/dir/ep02.mp3", 0, "", pool, () => 0.1);
    const parts = out.split("|");
    expect(parts[0]).toBe("C:/p/ep02.png");
    expect(parts).toHaveLength(4);
    expect(new Set(parts)).toEqual(new Set(pool));
  });
});
