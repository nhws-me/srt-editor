import { describe, expect, it } from "vitest";
import { buildTranscriptionPrompt } from "./prompt";

describe("buildTranscriptionPrompt", () => {
  it("returns base prompt unchanged when vocabulary is empty", () => {
    expect(buildTranscriptionPrompt("Transcribe.", "")).toBe("Transcribe.");
    expect(buildTranscriptionPrompt("Transcribe.", "  , \n ")).toBe("Transcribe.");
  });

  it("appends normalized domain terms when provided", () => {
    const out = buildTranscriptionPrompt(
      "Transcribe.",
      "ปฏิจจสมุปบาท, ขันธ์ 5\nวิสุทธิวาจา",
    );
    expect(out).toContain("ปฏิจจสมุปบาท, ขันธ์ 5, วิสุทธิวาจา");
  });
});
