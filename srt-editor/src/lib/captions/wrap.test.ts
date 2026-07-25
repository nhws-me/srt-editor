import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The wrapper measures through a canvas, which the test environment has none
 * of, so stand one in: every glyph is half the font size wide. Widths stay
 * predictable, and the break points are the wrapper's own decisions.
 */
const ctx = {
  font: "",
  measureText(text: string) {
    const px = Number(/(\d+(?:\.\d+)?)px/.exec(ctx.font)?.[1] ?? 10);
    return { width: [...text].length * px * 0.5 };
  },
};

let wrapCaptionLines: typeof import("./wrap").wrapCaptionLines;

beforeAll(async () => {
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => ctx }),
  });
  ({ wrapCaptionLines } = await import("./wrap"));
});

/** 10px glyphs (5px each), so `max` is given in glyphs for readability. */
const wrap = (text: string, glyphs: number, locale = "") =>
  wrapCaptionLines(text, glyphs * 5, 10, "Arial", false, locale);

describe("wrapCaptionLines", () => {
  it("breaks English on spaces and keeps every line within the width", () => {
    const lines = wrap("one two three four", 9);
    expect(lines).toEqual(["one two", "three", "four"]);
  });

  it("keeps existing hard breaks", () => {
    expect(wrap("one\ntwo", 20)).toEqual(["one", "two"]);
  });

  it("wraps a space-less Thai run instead of overflowing the line", () => {
    // The whole sentence is one whitespace-delimited "word"; it used to be
    // pushed out as a single overlong line that ran past the caption box.
    const text = "ควรจะมีมูลค่าที่คุ้มค่าในการลงทุนอันมหาศาลนี้";
    const lines = wrap(text, 12, "th");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect([...line].length).toBeLessThanOrEqual(12);
    expect(lines.join("")).toBe(text);
  });

  it("breaks an unbreakable run between glyph clusters as a last resort", () => {
    const lines = wrap("aaaaaaaaaa", 4);
    expect(lines).toEqual(["aaaa", "aaaa", "aa"]);
  });

  it("returns the text unwrapped when the width or font size is unusable", () => {
    expect(wrap("one two", 0)).toEqual(["one two"]);
  });
});
