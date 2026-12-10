import { describe, expect, it } from "vitest";
import {
  alignTranscriptToSegments,
  alignTranscriptToWords,
  extendBlocksToNextStart,
  parseTranscriptLines,
  splitLineToCues,
  tokenizeForAlignment,
} from "./align";
import type { TimedSegment, TimedWord } from "./types";

describe("parseTranscriptLines", () => {
  it("trims lines and drops empty lines while preserving exact text", () => {
    const raw = "\r\n  Hello world! \r\n\r\n   Second line.  \n\n";
    expect(parseTranscriptLines(raw)).toEqual(["Hello world!", "Second line."]);
  });

  it("splits long Thai paragraphs into subtitle cues when maxCharsPerCue is set", () => {
    const longThai =
      "วันนี้มีเคสสตั๊ดดี้ที่น่าสนใจมากเลยนะจ๊ะ อยากจะเล่าให้ฟังกันตั้งแต่ต้นจนจบเลยทีเดียว";
    const cues = splitLineToCues(longThai, 35);
    expect(cues.length).toBeGreaterThanOrEqual(2);
    expect(cues.every((c) => c.length <= 45)).toBe(true);
    expect(cues.join(" ").replace(/\s+/g, "")).toBe(
      longThai.replace(/\s+/g, ""),
    );
  });
});

describe("tokenizeForAlignment", () => {
  it("tokenizes English and Thai text", () => {
    expect(tokenizeForAlignment("Hello, world!")).toEqual(["hello", "world"]);
    const th = tokenizeForAlignment("สวัสดีครับทุกคน");
    expect(th.length).toBeGreaterThanOrEqual(2);
  });
});

describe("alignTranscriptToWords", () => {
  it("aligns English transcript lines to word timestamps", () => {
    const lines = ["Hello world", "This is a test", "Goodbye now"];
    const words: TimedWord[] = [
      { word: "Hello", start: 0.5, end: 0.9 },
      { word: "world", start: 0.95, end: 1.4 },
      { word: "This", start: 2.0, end: 2.3 },
      { word: "is", start: 2.35, end: 2.5 },
      { word: "a", start: 2.55, end: 2.65 },
      { word: "test", start: 2.7, end: 3.2 },
      { word: "Goodbye", start: 4.0, end: 4.5 },
      { word: "now", start: 4.55, end: 5.0 },
    ];

    const blocks = alignTranscriptToWords(lines, words, 6.0);
    expect(blocks).toHaveLength(3);
    expect(blocks[0].text).toBe("Hello world");
    expect(blocks[0].start).toBeCloseTo(0.5, 2);
    expect(blocks[0].end).toBeCloseTo(1.4, 2);

    expect(blocks[1].text).toBe("This is a test");
    expect(blocks[1].start).toBeCloseTo(2.0, 2);
    expect(blocks[1].end).toBeCloseTo(3.2, 2);

    expect(blocks[2].text).toBe("Goodbye now");
    expect(blocks[2].start).toBeCloseTo(4.0, 2);
    expect(blocks[2].end).toBeCloseTo(5.0, 2);
  });

  it("ignores a stray far-away word match so it does not stretch the line", () => {
    const lines = ["one two three four"];
    const words: TimedWord[] = [
      { word: "one", start: 1.0, end: 1.2 },
      { word: "two", start: 20.0, end: 20.3 },
      { word: "three", start: 20.4, end: 20.7 },
      { word: "four", start: 20.8, end: 21.1 },
    ];
    const blocks = alignTranscriptToWords(lines, words, 25.0);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].start).toBeCloseTo(20.0, 2);
    expect(blocks[0].end).toBeCloseTo(21.1, 2);
  });

  it("interpolates an unmatched line between matched anchors without overlap", () => {
    const lines = ["First line", "Unmatched middle line", "Last line"];
    const words: TimedWord[] = [
      { word: "First", start: 0.0, end: 0.5 },
      { word: "line", start: 0.5, end: 1.0 },
      { word: "Last", start: 4.0, end: 4.5 },
      { word: "line", start: 4.5, end: 5.0 },
    ];

    const blocks = alignTranscriptToWords(lines, words, 5.5);
    expect(blocks).toHaveLength(3);
    expect(blocks[0].end).toBeLessThanOrEqual(blocks[1].start);
    expect(blocks[1].start).toBeGreaterThanOrEqual(1.0);
    expect(blocks[1].end).toBeLessThanOrEqual(4.0);
    expect(blocks[2].start).toBeCloseTo(4.0, 2);
  });

  it("falls back to even distribution when Whisper returns no words", () => {
    const lines = ["Line one", "Line two"];
    const blocks = alignTranscriptToWords(lines, [], 10.0);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].start).toBe(0);
    expect(blocks[0].end).toBeCloseTo(5.0, 1);
    expect(blocks[1].start).toBeCloseTo(5.0, 1);
    expect(blocks[1].end).toBeCloseTo(10.0, 1);
  });
});

describe("alignTranscriptToSegments", () => {
  it("aligns lines when only segment-level timestamps are available", () => {
    const lines = ["Welcome to the show", "Let us begin"];
    const segments: TimedSegment[] = [
      { text: "Welcome to the show.", start: 1.0, end: 3.0 },
      { text: "Let us begin.", start: 3.5, end: 5.0 },
    ];
    const blocks = alignTranscriptToSegments(lines, segments, 6.0);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].start).toBeGreaterThanOrEqual(1.0);
    expect(blocks[0].end).toBeLessThanOrEqual(blocks[1].start);
    expect(blocks[1].end).toBeLessThanOrEqual(5.1);
  });
});

describe("extendBlocksToNextStart", () => {
  it("extends each cue end to 0.1s before the next cue start without shrinking close cues", () => {
    const blocks = extendBlocksToNextStart(
      [
        { id: "1", start: 59.4, end: 67.4, text: "First" },
        { id: "2", start: 69.5, end: 69.8, text: "Second" },
        { id: "3", start: 69.85, end: 71.0, text: "Third" },
      ],
      0.1,
    );
    expect(blocks[0].end).toBeCloseTo(69.4, 3);
    expect(blocks[1].end).toBeCloseTo(69.8, 3);
    expect(blocks[2].end).toBeCloseTo(71.0, 3);
  });
});

describe("long audio alignment stability", () => {
  it("handles huge unmatched spans (m*n > 4_000_000) without stack overflow", () => {
    const lines = Array.from({ length: 140 }, () => "ธรรมะ สติ สมาธิ ปัญญา บุญ");
    const words: TimedWord[] = Array.from({ length: 6500 }, (_, i) => ({
      word: "ธรรมะ",
      start: i * 0.8,
      end: i * 0.8 + 0.5,
    }));
    const blocks = alignTranscriptToWords(lines, words, 5400);
    expect(blocks).toHaveLength(140);
    expect(blocks[0].start).toBeGreaterThanOrEqual(0);
    expect(blocks[blocks.length - 1].end).toBeGreaterThan(0);
  });
});
