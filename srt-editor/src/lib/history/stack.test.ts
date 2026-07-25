import { describe, expect, it } from "vitest";
import {
  COALESCE_MS,
  canRedo,
  canUndo,
  emptyHistory,
  record,
  redo,
  undo,
  type History,
} from "./stack";

type Doc = string;
type Label = "text" | "times" | "merge";

const h = (): History<Doc, Label> => emptyHistory<Doc, Label>();

describe("record", () => {
  it("pushes the pre-change state", () => {
    const after = record(h(), "a", "text", { now: 0 });
    expect(after.past).toHaveLength(1);
    expect(after.past[0].state).toBe("a");
    expect(after.past[0].label).toBe("text");
  });

  it("collapses same-key changes inside the window, keeping the oldest state", () => {
    let history = record(h(), "a", "text", { coalesce: "text:1", now: 0 });
    history = record(history, "ab", "text", { coalesce: "text:1", now: 200 });
    history = record(history, "abc", "text", { coalesce: "text:1", now: 400 });
    expect(history.past).toHaveLength(1);
    expect(history.past[0].state).toBe("a");
  });

  it("caps a run at the window measured from its first change", () => {
    let history = record(h(), "a", "text", { coalesce: "text:1", now: 0 });
    history = record(history, "ab", "text", {
      coalesce: "text:1",
      now: COALESCE_MS + 1,
    });
    expect(history.past.map((e) => e.state)).toEqual(["a", "ab"]);
  });

  it("does not collapse different keys, or unkeyed changes", () => {
    let history = record(h(), "a", "text", { coalesce: "text:1", now: 0 });
    history = record(history, "b", "text", { coalesce: "text:2", now: 10 });
    history = record(history, "c", "merge", { now: 20 });
    history = record(history, "d", "merge", { now: 30 });
    expect(history.past).toHaveLength(4);
  });

  it("drops the redo branch", () => {
    const history = record(h(), "a", "text", { now: 0 });
    const stepped = undo(history, "b")!;
    expect(canRedo(stepped.history)).toBe(true);
    expect(canRedo(record(stepped.history, "a", "times", { now: 10 }))).toBe(
      false,
    );
  });

  it("drops the redo branch even when the change coalesces", () => {
    let history = record(h(), "a", "text", { coalesce: "text:1", now: 0 });
    history = record(history, "ab", "merge", { now: 100 });
    const stepped = undo(history, "abc")!;
    expect(canRedo(stepped.history)).toBe(true);
    history = record(stepped.history, "ab", "text", {
      coalesce: "text:1",
      now: 200,
    });
    expect(history.past).toHaveLength(1);
    expect(canRedo(history)).toBe(false);
  });

  it("keeps only the newest `limit` entries", () => {
    let history = h();
    for (let i = 0; i < 5; i++) {
      history = record(history, `s${i}`, "times", { now: i * 1000, limit: 3 });
    }
    expect(history.past.map((e) => e.state)).toEqual(["s2", "s3", "s4"]);
  });
});

describe("undo / redo", () => {
  it("round-trips through several steps", () => {
    let history = record(h(), "a", "text", { now: 0 });
    history = record(history, "ab", "merge", { now: 1000 });

    const first = undo(history, "abc")!;
    expect(first.state).toBe("ab");
    expect(first.label).toBe("merge");
    const second = undo(first.history, first.state)!;
    expect(second.state).toBe("a");
    expect(canUndo(second.history)).toBe(false);

    const forward = redo(second.history, second.state)!;
    expect(forward.state).toBe("ab");
    const forwardAgain = redo(forward.history, forward.state)!;
    expect(forwardAgain.state).toBe("abc");
    expect(canRedo(forwardAgain.history)).toBe(false);
    expect(canUndo(forwardAgain.history)).toBe(true);
  });

  it("returns null at either end", () => {
    expect(undo(h(), "a")).toBeNull();
    expect(redo(h(), "a")).toBeNull();
  });

  it("leaves the source history untouched", () => {
    const history = record(h(), "a", "text", { now: 0 });
    undo(history, "b");
    expect(history.past).toHaveLength(1);
    expect(history.future).toHaveLength(0);
  });
});
