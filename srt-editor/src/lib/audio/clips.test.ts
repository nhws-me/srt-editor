import { describe, expect, it } from "vitest";
import { buildClipRanges } from "./clips";
import type { SubtitleBlock } from "../blocks/types";

const sampleBlocks: SubtitleBlock[] = [
  { id: "a", start: 0.2, end: 2.0, text: "First" },
  { id: "b", start: 3.0, end: 5.0, text: "Second" },
  { id: "c", start: 6.0, end: 8.5, text: "Third" },
];

describe("buildClipRanges", () => {
  it("uses only selected blocks when selectedIds is non-empty", () => {
    const ranges = buildClipRanges(sampleBlocks, ["a", "c"], 0.5, 0.5, 8.7);
    expect(ranges).toHaveLength(2);
    expect(ranges[0]).toMatchObject({ index: 1, startSec: 0, endSec: 2.5 });
    expect(ranges[1]).toMatchObject({ index: 2, startSec: 5.5, endSec: 8.7 });
  });

  it("uses all blocks when selectedIds is empty", () => {
    const ranges = buildClipRanges(sampleBlocks, [], 0, 0);
    expect(ranges).toHaveLength(3);
    expect(ranges[1].startSec).toBe(3.0);
    expect(ranges[1].endSec).toBe(5.0);
  });
});
