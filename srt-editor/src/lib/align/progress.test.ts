import { describe, expect, it } from "vitest";
import {
  parseAlignProgressLine,
  parseAmbientProgressLine,
} from "./progress";

describe("parseAlignProgressLine", () => {
  it("extracts total duration and computes percentage from Aligned up to", () => {
    const s1 = parseAlignProgressLine(
      "Detected language: th (duration 120.0s)",
      0,
    );
    expect(s1.durationSec).toBe(120);
    expect(s1.progress?.pct).toBe(5);

    const s2 = parseAlignProgressLine(
      "Aligned up to 60.0s (150 words)",
      s1.durationSec,
    );
    expect(s2.progress?.pct).toBe(50);
  });
});

describe("parseAmbientProgressLine", () => {
  it("parses make_video.py progress percentage", () => {
    const p = parseAmbientProgressLine("[long] Progress: 450/900 (50.0%)");
    expect(p).toEqual({ pct: 50, label: "450/900 (50.0%)" });
  });
});
