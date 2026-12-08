import { describe, expect, it } from "vitest";
import { blocksToText } from "./text";

describe("blocksToText", () => {
  it("sorts by start time and skips empty cues", () => {
    const out = blocksToText([
      { id: "2", start: 5, end: 8, text: "  โลก  " },
      { id: "3", start: 9, end: 10, text: "   " },
      { id: "1", start: 1, end: 4, text: "สวัสดี" },
    ]);
    expect(out).toBe("สวัสดี\nโลก\n");
  });

  it("returns empty string for empty blocks", () => {
    expect(blocksToText([])).toBe("");
  });
});
