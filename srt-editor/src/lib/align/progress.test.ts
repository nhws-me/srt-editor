import { describe, expect, it } from "vitest";
import {
  humanizeAlignProgressLine,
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
    expect(s1.progress?.label).toBe("th · 2m 0s");

    const s2 = parseAlignProgressLine(
      "Aligned up to 60.0s (150 words)",
      s1.durationSec,
    );
    expect(s2.progress?.pct).toBe(50);
    expect(s2.progress?.label).toBe("1m 0s / 2m 0s");
  });

  it("formats progress past an hour without seconds-only values", () => {
    const progress = parseAlignProgressLine(
      "Aligned up to 3600.0s (150 words)",
      7200,
    ).progress;
    expect(progress?.label).toBe("1h 0m 0s / 2h 0m 0s");
  });

  it("humanizes duration values in the process log", () => {
    expect(
      humanizeAlignProgressLine("Detected language: th (duration 3600.0s)"),
    ).toBe("Detected language: th (duration 1h 0m 0s)");
    expect(humanizeAlignProgressLine("Aligned up to 60.0s (150 words)")).toBe(
      "Aligned up to 1m 0s (150 words)",
    );
  });
});

describe("parseAmbientProgressLine", () => {
  it("parses make_video.py progress percentage", () => {
    const p = parseAmbientProgressLine("[long] Progress: 450/900 (50.0%)");
    expect(p).toEqual({ pct: 50, label: "450/900 (50.0%)" });
  });
});
