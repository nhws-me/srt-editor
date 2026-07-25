import { describe, expect, it } from "vitest";
import {
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
  clampZoom,
  fitZoom,
  wheelIntent,
} from "./zoom";

const zoomFactor = (e: Parameters<typeof wheelIntent>[0]): number => {
  const intent = wheelIntent(e);
  if (intent.kind !== "zoom") throw new Error("expected a zoom");
  return intent.factor;
};

describe("clampZoom", () => {
  it("keeps the level inside the usable range", () => {
    expect(clampZoom(50)).toBe(50);
    expect(clampZoom(0)).toBe(ZOOM_MIN);
    expect(clampZoom(1e6)).toBe(ZOOM_MAX);
  });
});

describe("fitZoom", () => {
  it("fills the pane with the clip", () => {
    expect(fitZoom(600, 30)).toBe(20);
  });

  it("survives a zero duration", () => {
    expect(Number.isFinite(fitZoom(600, 0))).toBe(true);
  });
});

describe("wheelIntent", () => {
  it("zooms in on a plain wheel up, out on a wheel down", () => {
    expect(zoomFactor({ deltaX: 0, deltaY: -100 })).toBeCloseTo(ZOOM_STEP);
    expect(zoomFactor({ deltaX: 0, deltaY: 100 })).toBeCloseTo(1 / ZOOM_STEP);
  });

  it("still zooms with Ctrl held, as on macOS pinch", () => {
    expect(zoomFactor({ deltaX: 0, deltaY: -100, ctrlKey: true })).toBeCloseTo(
      ZOOM_STEP,
    );
  });

  it("treats a Windows line-mode notch as a notch", () => {
    // 3 lines × 16px ≈ half a notch, so less than a full step.
    const factor = zoomFactor({ deltaX: 0, deltaY: -3, deltaMode: 1 });
    expect(factor).toBeGreaterThan(1);
    expect(factor).toBeLessThan(ZOOM_STEP);
  });

  it("pans on Shift+wheel and on a horizontal wheel", () => {
    expect(wheelIntent({ deltaX: 0, deltaY: -100, shiftKey: true })).toEqual({
      kind: "scroll",
    });
    expect(wheelIntent({ deltaX: -80, deltaY: 2 })).toEqual({ kind: "scroll" });
    expect(wheelIntent({ deltaX: 0, deltaY: 0 })).toEqual({ kind: "scroll" });
  });

  it("zooms on a horizontal wheel when a modifier is held", () => {
    expect(zoomFactor({ deltaX: -80, deltaY: -20, ctrlKey: true })).toBeGreaterThan(1);
  });

  it("bounds one event's zoom", () => {
    expect(zoomFactor({ deltaX: 0, deltaY: -100_000 })).toBeLessThanOrEqual(
      ZOOM_STEP ** 3,
    );
    expect(zoomFactor({ deltaX: 0, deltaY: -1 })).toBeGreaterThan(1);
  });
});
