import { describe, expect, it } from "vitest";
import { stripEpisodePrefix } from "./title";

describe("stripEpisodePrefix", () => {
  it("removes a leading episode number and keeps the title", () => {
    expect(stripEpisodePrefix("EP.001 - The Middle Way")).toBe("The Middle Way");
    expect(stripEpisodePrefix("Episode 12: ธรรมะ")).toBe("ธรรมะ");
  });

  it("leaves titles without a leading episode number unchanged", () => {
    expect(stripEpisodePrefix("The Middle Way")).toBe("The Middle Way");
  });
});
