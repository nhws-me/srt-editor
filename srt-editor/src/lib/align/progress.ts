import { formatDuration } from "../srt/time";

export interface PercentProgress {
  pct: number;
  label: string;
}

export function humanizeAlignProgressLine(line: string): string {
  return line
    .replace(/duration\s+(\d+(?:\.\d+)?)s/i, (_match, value: string) =>
      `duration ${formatDuration(Number(value))}`,
    )
    .replace(/Aligned up to\s+(\d+(?:\.\d+)?)s/i, (_match, value: string) =>
      `Aligned up to ${formatDuration(Number(value))}`,
    );
}

/**
 * Parse `align-progress` stderr lines from faster-whisper into a 0-100% progress state.
 * Returns updated `{ durationSec, progress }`.
 */
export function parseAlignProgressLine(
  line: string,
  prevDurationSec: number,
): { durationSec: number; progress: PercentProgress | null } {
  const durMatch = /duration\s+(\d+(?:\.\d+)?)s/i.exec(line);
  if (durMatch) {
    const durationSec = Number(durMatch[1]) || prevDurationSec;
    const language = /Detected language:\s*([^\s(]+)/i.exec(line)?.[1];
    return {
      durationSec,
      progress: {
        pct: 5,
        label: language
          ? `${language} · ${formatDuration(durationSec)}`
          : formatDuration(durationSec),
      },
    };
  }

  const upToMatch = /Aligned up to\s+(\d+(?:\.\d+)?)s/i.exec(line);
  if (upToMatch && prevDurationSec > 0) {
    const cur = Number(upToMatch[1]) || 0;
    const pct = Math.min(99, Math.max(5, Math.round((cur / prevDurationSec) * 100)));
    return {
      durationSec: prevDurationSec,
      progress: {
        pct,
        label: `${formatDuration(cur)} / ${formatDuration(prevDurationSec)}`,
      },
    };
  }

  return { durationSec: prevDurationSec, progress: null };
}

/**
 * Parse `ambient-progress` stdout lines from `make_video.py`, e.g.
 * `[long] Progress: 450/900 (50.0%)`.
 */
export function parseAmbientProgressLine(line: string): PercentProgress | null {
  const m = /Progress:\s*(\d+)\/(\d+)\s*\((\d+(?:\.\d+)?)%\)/i.exec(line);
  if (!m) return null;
  const pct = Math.min(100, Math.max(0, Math.round(Number(m[3]))));
  return {
    pct,
    label: `${m[1]}/${m[2]} (${m[3]}%)`,
  };
}
