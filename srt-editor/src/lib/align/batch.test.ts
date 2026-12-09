import { describe, expect, it } from "vitest";
import {
  buildBatchAlignItems,
  linkTxtToItem,
  summarizeBatchAlign,
} from "./batch";
import type { ScannedMedia } from "../batch/queue";

const sample: ScannedMedia[] = [
  {
    path: "C:/dir/ep01.mp3",
    name: "ep01.mp3",
    srtPath: "C:/dir/ep01.srt",
    txtPath: "C:/dir/ep01.txt",
    hasSrt: false,
    hasTxt: true,
    isCloudOnly: false,
    sizeBytes: 100,
  },
  {
    path: "C:/dir/ep02.mp3",
    name: "ep02.mp3",
    srtPath: "C:/dir/ep02.srt",
    txtPath: "C:/dir/ep02.txt",
    hasSrt: false,
    hasTxt: false,
    isCloudOnly: false,
    sizeBytes: 100,
  },
];

describe("batch align helpers", () => {
  it("auto-selects matched pairs and allows linking missing txt", () => {
    const items = buildBatchAlignItems(sample);
    expect(items[0].selected).toBe(true);
    expect(items[1].selected).toBe(false);
    expect(summarizeBatchAlign(items)).toMatchObject({
      total: 2,
      matched: 1,
      missingTxt: 1,
      selected: 1,
    });

    const linked = linkTxtToItem(items, "C:/dir/ep02.mp3", "C:/dir/ep02_v2.txt");
    expect(linked[1].hasTxt).toBe(true);
    expect(linked[1].selected).toBe(true);
    expect(linked[1].txtPath).toBe("C:/dir/ep02_v2.txt");
  });
});
