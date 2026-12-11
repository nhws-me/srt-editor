import { describe, expect, it } from "vitest";
import {
  buildBatchPhotoList,
  buildBatchVideoItems,
  linkSrtToVideoItem,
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

  it("preserves the selected photo order for each batch output", () => {
    const pool = ["C:/p/a.jpg", "C:/p/b.jpg", "C:/p/c.jpg"];
    expect(buildBatchPhotoList("", pool)).toBe(
      "C:/p/a.jpg|C:/p/b.jpg|C:/p/c.jpg",
    );
    expect(buildBatchPhotoList("C:/p/cover.jpg", [])).toBe("C:/p/cover.jpg");
  });
});
