import { useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Loader2, Scissors, X } from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { toast } from "../state/toasts";
import {
  buildClipRanges,
  exportAudioClips,
  type ClipExportMode,
  type ClipFormat,
} from "../lib/audio/clips";

export function ClipsDialog({ onClose }: { onClose: () => void }) {
  const mediaPath = useAppStore((s) => s.mediaPath);
  const blocks = useAppStore((s) => s.blocks);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const selectAllBlocks = useAppStore((s) => s.selectAllBlocks);
  const clearBlockSelection = useAppStore((s) => s.clearBlockSelection);
  const appendLog = useAppStore((s) => s.appendLog);
  const t = useT();

  const [format, setFormat] = useState<ClipFormat>("wav");
  const [mode, setMode] = useState<ClipExportMode>("split");
  const [padStart, setPadStart] = useState(0.1);
  const [padEnd, setPadEnd] = useState(0.2);
  const [running, setRunning] = useState(false);

  const selectedCount =
    selectedBlockIds.length > 0 ? selectedBlockIds.length : blocks.length;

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
      const ranges = buildClipRanges(
        blocks,
        selectedBlockIds,
        padStart,
        padEnd,
      );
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
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      appendLog(`Export clips failed: ${msg}`, "err");
      toast.err(t("toast.clipsFailed", { error: msg }));
    } finally {
      unlisten();
      setRunning(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!running) onClose();
      }}
    >
      <div
        className="modal align-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h2>
            <Scissors size={16} /> {t("clips.title")}
          </h2>
          <button
            className="icon-only"
            onClick={onClose}
            disabled={running}
            aria-label={t("align.close")}
          >
            <X size={14} />
          </button>
        </header>

        <p className="muted align-sub">
          {t("clips.selectionInfo", {
            selected: selectedCount,
            total: blocks.length,
          })}
        </p>

        <div className="align-top-row">
          <div style={{ display: "flex", gap: 6 }}>
            <button onClick={selectAllBlocks} disabled={running}>
              {t("clips.selectAll")}
            </button>
            <button onClick={clearBlockSelection} disabled={running}>
              {t("clips.clearSelection")}
            </button>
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
              <option value="wav">WAV (uncompressed — best for Audacity)</option>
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

        <footer className="modal-actions">
          <button onClick={onClose} disabled={running}>
            {t("align.close")}
          </button>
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
        </footer>
      </div>
    </div>
  );
}
