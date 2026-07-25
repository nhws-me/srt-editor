/**
 * Undo/redo over whole-state snapshots.
 *
 * The editor's document is one array of blocks — small enough that snapshotting
 * beats diffing, and immune to an edit op forgetting to describe its inverse.
 * An entry stores the state as it was *before* its change, so undoing is
 * "restore that snapshot" and redoing is "restore the one we left".
 */

export interface HistoryEntry<T, L extends string = string> {
  /** State as it was before the change this entry records. */
  state: T;
  /** Names the action, for the undo/redo tooltip. */
  label: L;
  /**
   * Consecutive changes sharing a key collapse into a single entry, so typing
   * is not undone one character at a time. `null` never collapses.
   */
  coalesce: string | null;
  /** When the entry was pushed, in ms. */
  at: number;
}

export interface History<T, L extends string = string> {
  past: HistoryEntry<T, L>[];
  future: HistoryEntry<T, L>[];
}

/** Snapshots kept per direction. A translation run pushes one entry per batch. */
export const HISTORY_LIMIT = 200;
/** Same-key changes started within this window are one undo step. */
export const COALESCE_MS = 700;

export const emptyHistory = <T, L extends string = string>(): History<T, L> => ({
  past: [],
  future: [],
});

export const canUndo = (history: History<unknown, string>): boolean =>
  history.past.length > 0;

export const canRedo = (history: History<unknown, string>): boolean =>
  history.future.length > 0;

export interface RecordOptions {
  coalesce?: string | null;
  now?: number;
  limit?: number;
  coalesceMs?: number;
}

/**
 * Push the pre-change state. Any redo branch is dropped: once the document
 * moves forward again, what used to be ahead of it never applied.
 */
export function record<T, L extends string>(
  history: History<T, L>,
  before: T,
  label: L,
  options: RecordOptions = {},
): History<T, L> {
  const {
    coalesce = null,
    now = Date.now(),
    limit = HISTORY_LIMIT,
    coalesceMs = COALESCE_MS,
  } = options;
  const last = history.past[history.past.length - 1];
  // Still in the same run: the snapshot already stored is the one to come back
  // to, so keep it untouched — including its `at`, which caps how long a run
  // can swallow changes.
  if (
    last &&
    coalesce !== null &&
    last.coalesce === coalesce &&
    now - last.at <= coalesceMs
  ) {
    return history.future.length === 0
      ? history
      : { past: history.past, future: [] };
  }
  const past = [...history.past, { state: before, label, coalesce, at: now }];
  return {
    past: past.length > limit ? past.slice(past.length - limit) : past,
    future: [],
  };
}

export interface Step<T, L extends string> {
  history: History<T, L>;
  /** State to restore. */
  state: T;
  label: L;
}

/** Step back one entry; `current` is the live state, kept so redo can return to it. */
export function undo<T, L extends string>(
  history: History<T, L>,
  current: T,
): Step<T, L> | null {
  const entry = history.past[history.past.length - 1];
  if (!entry) return null;
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, { ...entry, state: current }],
    },
    state: entry.state,
    label: entry.label,
  };
}

/** Step forward one entry, undoing an undo. */
export function redo<T, L extends string>(
  history: History<T, L>,
  current: T,
): Step<T, L> | null {
  const entry = history.future[history.future.length - 1];
  if (!entry) return null;
  return {
    history: {
      past: [...history.past, { ...entry, state: current }],
      future: history.future.slice(0, -1),
    },
    state: entry.state,
    label: entry.label,
  };
}
