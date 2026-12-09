import { describe, expect, it } from "vitest";
import {
  applyGlossaryReplacements,
  buildWhisperInitialPrompt,
  parseGlossary,
} from "./glossary";

describe("glossary", () => {
  it("parses replacement rules and vocabulary terms", () => {
    const raw = `
      เคสสตั้ดดี้ => เคสสตั๊ดดี้
      ดุสิตบุรีย์ -> ดุสิตบุรี
      ภุมมเทวา, อากาสเทวา
      ปฏิจจสมุปบาท
    `;
    const parsed = parseGlossary(raw);
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.vocabTerms).toContain("เคสสตั๊ดดี้");
    expect(parsed.vocabTerms).toContain("ดุสิตบุรี");
    expect(parsed.vocabTerms).toContain("ภุมมเทวา");
    expect(parsed.vocabTerms).toContain("ปฏิจจสมุปบาท");

    const fixed = applyGlossaryReplacements(
      "วันนี้มี เคสสตั้ดดี้ จาก ดุสิตบุรีย์",
      parsed.rules,
    );
    expect(fixed).toBe("วันนี้มี เคสสตั๊ดดี้ จาก ดุสิตบุรี");
    expect(buildWhisperInitialPrompt(parsed.vocabTerms)).toContain(
      "คำศัพท์เฉพาะทาง:",
    );
  });
});
