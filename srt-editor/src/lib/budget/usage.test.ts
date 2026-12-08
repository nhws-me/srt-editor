import { describe, expect, it } from "vitest";
import {
  currentMonthKey,
  estimateCostUsd,
  formatUsd,
  isBudgetExceeded,
  remainingBudgetUsd,
} from "./usage";

describe("budget usage helpers", () => {
  it("formats calendar month key as YYYY-MM", () => {
    expect(currentMonthKey(new Date(2026, 0, 5))).toBe("2026-01");
    expect(currentMonthKey(new Date(2026, 11, 8))).toBe("2026-12");
  });

  it("estimates USD cost from token counts", () => {
    const usd = estimateCostUsd(1_000_000, 100_000, {
      inputPerMillion: 1.25,
      outputPerMillion: 10,
    });
    expect(usd).toBeCloseTo(2.25, 6);
  });

  it("detects when monthly budget is reached or exceeded", () => {
    expect(isBudgetExceeded(9.99, 10)).toBe(false);
    expect(isBudgetExceeded(10.0, 10)).toBe(true);
    expect(isBudgetExceeded(12.5, 10)).toBe(true);
    expect(isBudgetExceeded(50, 0)).toBe(false);
  });

  it("computes remaining budget and formats USD", () => {
    expect(remainingBudgetUsd(2.5, 10)).toBeCloseTo(7.5, 6);
    expect(remainingBudgetUsd(12, 10)).toBe(0);
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.0025)).toBe("$0.0025");
    expect(formatUsd(3.456)).toBe("$3.46");
  });
});
