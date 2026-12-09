import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Loader2, Play, Scissors, Square } from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { toast } from "../state/toasts";
import { getMedia, seekTo } from "../lib/player";
import { formatSrtTime } from "../lib/srt/time";
import {
  buildClipRanges,
  exportAudioClips,
  type ClipExportMode,
  type ClipFormat,
  type ClipRange,
} from "../lib/audio/clips";

export function AudioClipsTab() {
  const mediaPath = useAppStore((s) => s.mediaPath);
  const blocks = useAppStore((s) => s.blocks);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const toggleBlockSelected = useAppStore((s) => s.toggleBlockSelected);
  const selectAllBlocks = useAppStore((s) => s.selectAllBlocks);
  const clearBlockSelection = useAppStore((s) => s.clearBlockSelection);
  const appendLog = useAppStore((s) => s.appendLog);
  const t = useT();

  const [format, setFormat] = useState<ClipFormat>("wav");
  const [mode, setMode] = useState<ClipExportMode>("split");
  const [padStart, setPadStart] = useState(0.1);
  const [padEnd, setPadEnd] = useState(0.2);
  const [running, setRunning] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [previewIdx, setPreviewIdx] = useState<number>(-1);
  const previewRangesRef = useRef<ClipRange[]>([]);
  const previewStepRef = useRef<number>(0);

  const selectedSet = new Set(selectedBlockIds);
  const exportCount =
    selectedBlockIds.length > 0 ? selectedBlockIds.length : blocks.length;

  const stopPreview = () => {
    const media = getMedia();
    if (media && !media.paused) media.pause();
    setPreviewing(false);
    setPreviewIdx(-1);
  };

  const startPreview = () => {
    const media = getMedia();
    if (!media || blocks.length === 0) return;
    const ranges = buildClipRanges(
      blocks,
      selectedBlockIds,
      padStart,
      padEnd,
      Number.isFinite(media.duration) ? media.duration : undefined,
    );
    if (ranges.length === 0) return;
    previewRangesRef.current = ranges;
    previewStepRef.current = 0;
    setPreviewIdx(0);
    setPreviewing(true);
    media.currentTime = ranges[0].startSec;
    void media.play().catch(() => {});
  };

  useEffect(() => {
    if (!previewing) return;
    const timer = window.setInterval(() => {
      const media = getMedia();
      const ranges = previewRangesRef.current;
      const step = previewStepRef.current;
      if (!media || step >= ranges.length) {
        stopPreview();
        return;
      }
      if (media.currentTime >= ranges[step].endSec) {
        const next = step + 1;
        if (next >= ranges.length) {
          stopPreview();
        } else {
          previewStepRef.current = next;
          setPreviewIdx(next);
          media.currentTime = ranges[next].startSec;
        }
      }
    }, 50);
    return () => window.clearInterval(timer);
  }, [previewing]);

  const runExport = async () => {
    if (!mediaPath || blocks.length === 0 || running) return;
    const pickedDir = await openDialog({
      directory: true,
      multiple: false,
    });
    if (typeof pickedDir !== "string") return;

    setRunning(true);
    const unlisten = await listen<string>("clips-progress", (e) => {
      appendLog(`[Clips] ${e.payload}`, "info");
    });

    try {
      const ranges = buildClipRanges(blocks, selectedBlockIds, padStart, padEnd);
      const baseName =
        mediaPath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || "audio";
      appendLog(
        `Exporting ${ranges.length} audio clip(s) as .${format} (${mode})…`,
        "run",
      );
      const res = await exportAudioClips({
        mediaPath,
        outDir: pickedDir,
        baseName,
        format,
        mode,
        ranges,
      });
      appendLog(`Exported ${res.files.length} file(s) to ${pickedDir}`, "ok");
      toast.ok(t("toast.clipsDone", { count: res.files.length }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      appendLog(`Export clips failed: ${msg}`, "err");
      toast.err(t("toast.clipsFailed", { error: msg }));
    } finally {
      unlisten();
      setRunning(false);
    }
  };

  if (blocks.length === 0) {
    return (
      <div className="empty-state">
        <p className="muted">{t("clips.emptyState")}</p>
      </div>
    );
  }

  return (
    <div className="clips-tab">
      <div className="clips-controls-card">
        <div className="clips-top-bar">
          <span className="muted">
            {t("clips.selectionInfo", {
              selected: exportCount,
              total: blocks.length,
            })}
          </span>
          <div className="clips-btn-group">
            <button onClick={selectAllBlocks} disabled={running}>
              {t("clips.selectAll")}
            </button>
            <button onClick={clearBlockSelection} disabled={running}>
              {t("clips.clearSelection")}
            </button>
            {previewing ? (
              <button className="danger" onClick={stopPreview}>
                <Square size={13} /> {t("clips.stopPreview")}
              </button>
            ) : (
              <button
                onClick={startPreview}
                disabled={!mediaPath || blocks.length === 0}
              >
                <Play size={13} /> {t("clips.previewSelected")}
              </button>
            )}
          </div>
        </div>

        <div className="align-grid">
          <label>
            <span>{t("clips.format")}</span>
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as ClipFormat)}
              disabled={running}
            >
              <option value="wav">WAV (เหมาะสำหรับ Audacity)</option>
              <option value="mp3">MP3 (192 kbps)</option>
              <option value="m4a">M4A / AAC (192 kbps)</option>
            </select>
          </label>

          <label>
            <span>{t("clips.mode")}</span>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as ClipExportMode)}
              disabled={running}
            >
              <option value="split">{t("clips.modeSplit")}</option>
              <option value="merge">{t("clips.modeMerge")}</option>
              <option value="both">{t("clips.modeBoth")}</option>
            </select>
          </label>

          <label>
            <span>{t("clips.padStart")}</span>
            <input
              type="number"
              min={0}
              max={10}
              step={0.05}
              value={padStart}
              onChange={(e) => setPadStart(Number(e.target.value) || 0)}
              disabled={running}
            />
          </label>

          <label>
            <span>{t("clips.padEnd")}</span>
            <input
              type="number"
              min={0}
              max={10}
              step={0.05}
              value={padEnd}
              onChange={(e) => setPadEnd(Number(e.target.value) || 0)}
              disabled={running}
            />
          </label>
        </div>

        <div className="clips-export-row">
          <span className="muted" style={{ fontSize: 12 }}>
            {t("clips.spaceHint")}
          </span>
          <button
            className="primary"
            onClick={runExport}
            disabled={!mediaPath || blocks.length === 0 || running}
          >
            {running ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <Scissors size={14} />
            )}
            {running ? t("clips.exporting") : t("clips.export")}
          </button>
        </div>
      </div>

      <div className="clips-list">
        {blocks.map((b, i) => {
          const checked = selectedSet.has(b.id);
          const isPreview =
            previewing &&
            previewIdx >= 0 &&
            previewRangesRef.current[previewIdx]?.text === b.text;
          return (
            <div
              key={b.id}
              tabIndex={0}
              className={`clips-row${checked ? " selected" : ""}${isPreview ? " previewing" : ""}`}
              onClick={() => toggleBlockSelected(b.id)}
              onKeyDown={(e) => {
                if (e.code === "Space") {
                  e.preventDefault();
                  toggleBlockSelected(b.id);
                }
              }}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => {}}
                tabIndex={-1}
              />
              <button
                type="button"
                className="block-index"
                onClick={(e) => {
                  e.stopPropagation();
                  seekTo(b.start);
                }}
                title={t("blocks.seek")}
              >
                #{i + 1}
              </button>
              <span className="clips-time muted">
                {formatSrtTime(b.start)} → {formatSrtTime(b.end)}
              </span>
              <span className="clips-text">{b.text}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
