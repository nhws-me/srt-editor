import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Download,
  FileText,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
} from "lucide-react";
import { useAppStore } from "../state/store";
import { toast } from "../state/toasts";
import { getMedia } from "../lib/player";
import { formatSrtTime } from "../lib/srt/time";
import { blocksToSrt } from "../lib/srt/generate";
import { saveTextFile } from "../lib/audio/tauri";
import { PlayerPane } from "./PlayerPane";
import {
  buildClipRanges,
  exportAudioClips,
  type ClipExportMode,
  type ClipFormat,
  type ClipRange,
} from "../lib/audio/clips";

function formatDur(sec: number): string {
  const s = Math.max(0, sec);
  return `${s.toFixed(1)}s`;
}

export function AudioClipsTab() {
  const mediaPath = useAppStore((s) => s.mediaPath);
  const blocks = useAppStore((s) => s.blocks);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const toggleBlockSelected = useAppStore((s) => s.toggleBlockSelected);
  const selectAllBlocks = useAppStore((s) => s.selectAllBlocks);
  const clearBlockSelection = useAppStore((s) => s.clearBlockSelection);
  const invertBlockSelection = useAppStore((s) => s.invertBlockSelection);
  const setTimes = useAppStore((s) => s.setTimes);
  const mergeNext = useAppStore((s) => s.mergeNext);
  const removeBlock = useAppStore((s) => s.remove);
  const setBlocks = useAppStore((s) => s.setBlocks);
  const appendLog = useAppStore((s) => s.appendLog);

  const [search, setSearch] = useState("");
  const [tableFontPx, setTableFontPx] = useState(14);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [format, setFormat] = useState<ClipFormat>("mp3");
  const [mode, setMode] = useState<ClipExportMode>("merge");
  const [padStart, setPadStart] = useState(0.1);
  const [padEnd, setPadEnd] = useState(0.2);
  const [outDir, setOutDir] = useState("");
  const [running, setRunning] = useState(false);

  // Queue / segment preview player state
  const [previewing, setPreviewing] = useState(false);
  const [paused, setPaused] = useState(false);
  const [previewIdx, setPreviewIdx] = useState(-1);
  const [highlightedIds, setHighlightedIds] = useState<string[]>([]);
  const previewRangesRef = useRef<ClipRange[]>([]);
  const previewStepRef = useRef(0);
  const anchorIdxRef = useRef<number | null>(null);
  const tableWrapRef = useRef<HTMLDivElement>(null);

  const selectedSet = useMemo(() => new Set(selectedBlockIds), [selectedBlockIds]);

  const handleRowClick = (
    e: React.MouseEvent,
    blockId: string,
    globalIdx: number,
  ) => {
    setActiveId(blockId);
    tableWrapRef.current?.focus();
    if (e.shiftKey && anchorIdxRef.current !== null) {
      const lo = Math.min(anchorIdxRef.current, globalIdx);
      const hi = Math.max(anchorIdxRef.current, globalIdx);
      const rangeIds = blocks.slice(lo, hi + 1).map((b) => b.id);
      setHighlightedIds(rangeIds);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setHighlightedIds((current) =>
        current.includes(blockId)
          ? current.filter((id) => id !== blockId)
          : [...current, blockId],
      );
      anchorIdxRef.current = globalIdx;
      return;
    }
    setHighlightedIds([blockId]);
    anchorIdxRef.current = globalIdx;
  };

  const toggleHighlightedSelection = () => {
    const targets =
      highlightedIds.length > 0
        ? highlightedIds
        : activeBlock
          ? [activeBlock.id]
          : [];
    if (targets.length === 0) return;
    const current = useAppStore.getState().selectedBlockIds;
    const selected = new Set(current);
    const allSelected = targets.every((id) => selected.has(id));
    useAppStore.setState({
      selectedBlockIds: allSelected
        ? current.filter((id) => !targets.includes(id))
        : Array.from(new Set([...current, ...targets])),
    });
  };

  const handleTableKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (filteredBlocks.length === 0) return;
    if (e.code === "Space") {
      e.preventDefault();
      toggleHighlightedSelection();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const curPos = filteredBlocks.findIndex((b) => b.id === activeBlock?.id);
      const nextPos =
        e.key === "ArrowDown"
          ? Math.min(filteredBlocks.length - 1, curPos + 1)
          : Math.max(0, curPos - 1);
      const target = filteredBlocks[nextPos];
      if (target) {
        setActiveId(target.id);
        const gIdx = blocks.findIndex((b) => b.id === target.id);
        if (!e.shiftKey) {
          setHighlightedIds([target.id]);
          anchorIdxRef.current = gIdx;
        }
        if (e.shiftKey) {
          if (anchorIdxRef.current !== null && gIdx >= 0) {
            const lo = Math.min(anchorIdxRef.current, gIdx);
            const hi = Math.max(anchorIdxRef.current, gIdx);
            const rangeIds = blocks.slice(lo, hi + 1).map((b) => b.id);
            setHighlightedIds(rangeIds);
          }
        }
      }
    }
  };

  const filteredBlocks = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return blocks;
    return blocks.filter((b) => b.text.toLowerCase().includes(q));
  }, [blocks, search]);

  const activeIdx = useMemo(() => {
    if (!activeId) return blocks.length > 0 ? 0 : -1;
    const idx = blocks.findIndex((b) => b.id === activeId);
    return idx >= 0 ? idx : blocks.length > 0 ? 0 : -1;
  }, [blocks, activeId]);

  const activeBlock = activeIdx >= 0 ? blocks[activeIdx] : null;
  const exportCount =
    selectedBlockIds.length > 0 ? selectedBlockIds.length : blocks.length;
  const extendTargets =
    selectedBlockIds.length > 0
      ? selectedBlockIds
      : activeBlock
        ? [activeBlock.id]
        : [];
  const canExtendTargets = extendTargets.some((id) => {
    const index = blocks.findIndex((block) => block.id === id);
    return index >= 0 && index < blocks.length - 1;
  });

  useEffect(() => {
    if (mediaPath && !outDir) {
      const dir = mediaPath.replace(/[\\/][^\\/]+$/, "");
      if (dir && dir !== mediaPath) setOutDir(dir);
    }
  }, [mediaPath, outDir]);

  const stopPreview = () => {
    const media = getMedia();
    if (media && !media.paused) media.pause();
    setPreviewing(false);
    setPaused(false);
    setPreviewIdx(-1);
  };

  const playRanges = (ranges: ClipRange[]) => {
    const media = getMedia();
    if (!media || ranges.length === 0) return;
    previewRangesRef.current = ranges;
    previewStepRef.current = 0;
    setPreviewIdx(0);
    setPreviewing(true);
    setPaused(false);
    media.currentTime = ranges[0].startSec;
    void media.play().catch(() => {});
  };

  const startPreviewChecked = () => {
    const media = getMedia();
    if (!media || blocks.length === 0) return;
    const ranges = buildClipRanges(
      blocks,
      selectedBlockIds,
      padStart,
      padEnd,
      Number.isFinite(media.duration) ? media.duration : undefined,
    );
    playRanges(ranges);
  };

  const startPreviewSelectedRow = () => {
    const media = getMedia();
    if (!media || !activeBlock) return;
    const ranges = buildClipRanges(
      blocks,
      [activeBlock.id],
      padStart,
      padEnd,
      Number.isFinite(media.duration) ? media.duration : undefined,
    );
    playRanges(ranges);
  };

  const jumpPreviewStep = (delta: number) => {
    const media = getMedia();
    const ranges = previewRangesRef.current;
    if (!media || ranges.length === 0) return;
    const next = Math.max(0, Math.min(ranges.length - 1, previewStepRef.current + delta));
    previewStepRef.current = next;
    setPreviewIdx(next);
    setPaused(false);
    media.currentTime = ranges[next].startSec;
    void media.play().catch(() => {});
  };

  const togglePauseResume = () => {
    const media = getMedia();
    if (!media || !previewing) return;
    if (media.paused) {
      setPaused(false);
      void media.play().catch(() => {});
    } else {
      media.pause();
      setPaused(true);
    }
  };

  useEffect(() => {
    if (!previewing || paused) return;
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
  }, [previewing, paused]);

  const pickOutFolder = async () => {
    const picked = await openDialog({ directory: true, multiple: false });
    if (typeof picked === "string") setOutDir(picked);
  };

  const mergeSelectedRows = () => {
    const indices = blocks
      .map((b, i) => (selectedSet.has(b.id) ? i : -1))
      .filter((i) => i >= 0);
    if (indices.length < 2) return;
    // Merge from highest index down to lowest contiguous or all selected
    const firstId = blocks[indices[0]].id;
    for (let k = indices.length - 1; k >= 1; k--) {
      const curBlocks = useAppStore.getState().blocks;
      const prevIdx = indices[k - 1];
      if (prevIdx < curBlocks.length - 1) {
        mergeNext(curBlocks[prevIdx].id);
      }
    }
    setActiveId(firstId);
  };

  const addSegmentAfterActive = () => {
    const base = activeBlock;
    const idx = activeIdx >= 0 ? activeIdx : blocks.length - 1;
    const start = base ? base.end : 0;
    const nextStart =
      idx >= 0 && idx + 1 < blocks.length ? blocks[idx + 1].start : start + 3;
    const end = Math.max(start + 0.5, Math.min(start + 2.0, nextStart));
    const newId =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `seg-${Date.now()}`;
    const next = [
      ...blocks.slice(0, idx + 1),
      { id: newId, start, end, text: "(ท่อนใหม่)" },
      ...blocks.slice(idx + 1),
    ];
    setBlocks(next);
    setActiveId(newId);
  };

  const deleteActiveSegment = () => {
    if (!activeBlock) return;
    const nextIdx = Math.min(activeIdx, blocks.length - 2);
    removeBlock(activeBlock.id);
    if (nextIdx >= 0 && blocks[nextIdx]) {
      setActiveId(blocks[nextIdx === activeIdx ? activeIdx + 1 : nextIdx]?.id ?? null);
    }
  };

  const nudgeStart = (delta: number) => {
    if (!activeBlock) return;
    const nextStart = Math.max(0, Math.round((activeBlock.start + delta) * 100) / 100);
    if (nextStart < activeBlock.end - 0.1) {
      setTimes(activeBlock.id, nextStart, activeBlock.end);
    }
  };

  const nudgeEnd = (delta: number) => {
    if (!activeBlock) return;
    const nextEnd = Math.max(
      activeBlock.start + 0.1,
      Math.round((activeBlock.end + delta) * 100) / 100,
    );
    setTimes(activeBlock.id, activeBlock.start, nextEnd);
  };

  const extendToNextSegment = () => {
    const indices = extendTargets
      .map((id) => blocks.findIndex((block) => block.id === id))
      .filter((index) => index >= 0 && index < blocks.length - 1)
      .sort((a, b) => b - a);
    for (const index of indices) {
      const current = useAppStore.getState().blocks;
      const block = current[index];
      const next = current[index + 1];
      if (!block || !next) continue;
      const targetEnd = Math.round((next.start - 0.1) * 100) / 100;
      if (targetEnd > block.end) {
        setTimes(block.id, block.start, targetEnd);
      }
    }
  };

  const runExport = async () => {
    if (!mediaPath || blocks.length === 0 || running) return;
    let targetDir = outDir.trim();
    if (!targetDir) {
      const picked = await openDialog({ directory: true, multiple: false });
      if (typeof picked !== "string") return;
      targetDir = picked;
      setOutDir(picked);
    }

    setRunning(true);
    const unlisten = await listen<string>("clips-progress", (e) => {
      appendLog(`[Clips] ${e.payload}`, "info");
    });

    try {
      const media = getMedia();
      const ranges = buildClipRanges(
        blocks,
        selectedBlockIds,
        padStart,
        padEnd,
        media && Number.isFinite(media.duration) ? media.duration : undefined,
      );
      if (ranges.length === 0) {
        toast.err("ไม่มีท่อนเสียงที่เลือกสำหรับ Export");
        return;
      }
      const baseName =
        mediaPath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || "clips";
      const res = await exportAudioClips({
        mediaPath,
        outDir: targetDir,
        baseName,
        format,
        mode,
        ranges,
      });
      appendLog(`Exported ${res.files.length} audio file(s) to ${targetDir}`, "ok");
      toast.ok(`Export ไฟล์เสียงสำเร็จ (${res.files.length} ไฟล์)`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      appendLog(`Audio export failed: ${msg}`, "err");
      toast.err(`Export ไม่สำเร็จ: ${msg}`);
    } finally {
      unlisten();
      setRunning(false);
    }
  };

  const exportTextSrt = async () => {
    if (blocks.length === 0) return;
    const target =
      selectedBlockIds.length > 0
        ? blocks.filter((b) => selectedSet.has(b.id))
        : blocks;
    const path = await saveDialog({
      defaultPath: mediaPath
        ? mediaPath.replace(/\.[^.]+$/, ".srt")
        : "sermon_clips.srt",
      filters: [{ name: "SubRip (.srt)", extensions: ["srt"] }],
    });
    if (!path) return;
    await saveTextFile(path, blocksToSrt(target));
    toast.ok(`บันทึก .srt แล้ว (${target.length} ท่อน)`);
  };

  return (
    <div className="sermon-audio-tab">
      {/* Left pane: Search + Quick Actions + Timing Nudge + Table */}
      <div className="sermon-left">
        <div className="sermon-toolbar-row">
          <input
            type="text"
            className="sermon-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาข้อความในท่อนเสียง..."
          />
          {search && (
            <button type="button" onClick={() => setSearch("")} title="ล้างคำค้นหา">
              ✕
            </button>
          )}
          <button
            type="button"
            onClick={() => setTableFontPx((v) => Math.max(11, v - 1))}
            title="ลดขนาดตัวอักษร"
          >
            ก-
          </button>
          <button
            type="button"
            onClick={() => setTableFontPx((v) => Math.min(24, v + 1))}
            title="เพิ่มขนาดตัวอักษร"
          >
            ก+
          </button>
        </div>

        <div className="sermon-toolbar-row sermon-actions-single">
          <button type="button" onClick={selectAllBlocks} disabled={blocks.length === 0}>
            [✓] ทั้งหมด
          </button>
          <button
            type="button"
            onClick={clearBlockSelection}
            disabled={selectedBlockIds.length === 0}
          >
            [ ] ยกเลิก
          </button>
          <button
            type="button"
            onClick={invertBlockSelection}
            disabled={blocks.length === 0}
          >
            [⇄] สลับ
          </button>
          <button
            type="button"
            onClick={mergeSelectedRows}
            disabled={selectedBlockIds.length < 2}
          >
            รวม {selectedBlockIds.length} ประโยค
          </button>
          <button
            type="button"
            onClick={deleteActiveSegment}
            disabled={!activeBlock}
            title="ลบท่อนที่เลือกอยู่"
          >
            -
          </button>
          <button
            type="button"
            onClick={addSegmentAfterActive}
            title="เพิ่มท่อนใหม่ต่อจากแถวที่เลือก"
          >
            +
          </button>
          <span className="toolbar-sep" aria-hidden="true" />
          <span className="muted">เริ่ม:</span>
          <button type="button" onClick={() => nudgeStart(-0.1)} disabled={!activeBlock}>
            -0.1
          </button>
          <button type="button" onClick={() => nudgeStart(0.1)} disabled={!activeBlock}>
            +0.1
          </button>
          <span className="muted">จบ:</span>
          <button type="button" onClick={() => nudgeEnd(-0.1)} disabled={!activeBlock}>
            -0.1
          </button>
          <button type="button" onClick={() => nudgeEnd(0.1)} disabled={!activeBlock}>
            +0.1
          </button>
          <button
            type="button"
            onClick={extendToNextSegment}
            disabled={!canExtendTargets}
          >
            ⏭ จบชนท่อนถัดไป{selectedBlockIds.length > 1 ? ` (${selectedBlockIds.length})` : ""}
          </button>
          <span className="spacer" />
          <span className="muted" style={{ fontSize: 12 }}>
            เลือก {selectedBlockIds.length}/{blocks.length}
          </span>
        </div>

        <div
          className="sermon-table-wrap"
          style={{ fontSize: tableFontPx }}
          tabIndex={0}
          ref={tableWrapRef}
          onKeyDown={handleTableKeyDown}
          title="กด Spacebar เพื่อติ๊ก/ยกเลิก • Shift+คลิก เลือกช่วง • Ctrl+คลิก เลือกทีละแถว"
        >
          {blocks.length === 0 ? (
            <p className="muted" style={{ padding: 24, textAlign: "center" }}>
              ยังไม่มีรายการซับ — เปิดไฟล์เสียง/ซับ หรือไปสร้างซับที่แท็บ 1. ทำ Subtitles ก่อน
            </p>
          ) : (
            <table className="sermon-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}>✓</th>
                  <th style={{ width: 46 }}>#</th>
                  <th style={{ width: 92 }}>เริ่ม</th>
                  <th style={{ width: 92 }}>จบ</th>
                  <th style={{ width: 64 }}>ระยะ</th>
                  <th>ข้อความ</th>
                </tr>
              </thead>
              <tbody>
                {filteredBlocks.map((b) => {
                  const checked = selectedSet.has(b.id);
                  const isActive = activeBlock?.id === b.id;
                  const globalIdx = blocks.findIndex((x) => x.id === b.id);
                  return (
                    <tr
                      key={b.id}
                      className={`${checked ? "is-checked" : ""} ${isActive ? "is-active" : ""} ${highlightedIds.includes(b.id) ? "is-highlighted" : ""}`}
                      onClick={(e) => handleRowClick(e, b.id, globalIdx)}
                      onDoubleClick={() => {
                        setActiveId(b.id);
                        const media = getMedia();
                        if (media) {
                          playRanges([
                            {
                              index: globalIdx + 1,
                              startSec: Math.max(0, b.start - padStart),
                              endSec: b.end + padEnd,
                              text: b.text,
                            },
                          ]);
                        }
                      }}
                    >
                      <td
                        onClick={(e) => {
                          e.stopPropagation();
                          if (e.shiftKey || e.ctrlKey || e.metaKey) {
                            handleRowClick(e, b.id, globalIdx);
                            return;
                          }
                          toggleBlockSelected(b.id);
                          setActiveId(b.id);
                          setHighlightedIds([b.id]);
                          tableWrapRef.current?.focus();
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {}}
                          aria-label={`เลือกท่อน ${globalIdx + 1}`}
                        />
                      </td>
                      <td className="muted">{globalIdx + 1}</td>
                      <td className="mono">{formatSrtTime(b.start).slice(0, 10)}</td>
                      <td className="mono">{formatSrtTime(b.end).slice(0, 10)}</td>
                      <td className="muted">{formatDur(b.end - b.start)}</td>
                      <td>{b.text}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Right pane: preview and export controls */}
      <div className="sermon-right">
        <section className="sermon-group">
          <h4>1. มีเดียเพลย์เยอร์ (พรีวิวฟังท่อนที่เลือกต่อกัน)</h4>
          <div className="sermon-embedded-player">
            <PlayerPane />
          </div>
          <div className="sermon-btn-row">
            <button
              type="button"
              className="primary"
              onClick={startPreviewChecked}
              disabled={!mediaPath || blocks.length === 0}
            >
              <Play size={14} /> ฟังที่ติ๊กทั้งหมด
            </button>
            <button
              type="button"
              onClick={startPreviewSelectedRow}
              disabled={!mediaPath || !activeBlock}
            >
              <Play size={14} /> ฟังเฉพาะที่เลือกอยู่
            </button>
          </div>
          <div className="sermon-btn-row">
            <button type="button" onClick={() => jumpPreviewStep(-1)} disabled={!previewing}>
              <SkipBack size={13} /> ก่อนหน้า
            </button>
            <button type="button" onClick={togglePauseResume} disabled={!previewing}>
              <Pause size={13} /> {paused ? "ต่อ" : "พัก / ต่อ"}
            </button>
            <button type="button" onClick={stopPreview} disabled={!previewing}>
              <Square size={13} /> หยุด
            </button>
            <button type="button" onClick={() => jumpPreviewStep(1)} disabled={!previewing}>
              ถัดไป <SkipForward size={13} />
            </button>
          </div>
          {previewing && previewIdx >= 0 && (
            <div className="muted" style={{ fontSize: 12 }}>
              กำลังเล่นท่อนที่ {previewIdx + 1} / {previewRangesRef.current.length}
            </div>
          )}
        </section>

        <section className="sermon-group">
          <h4>2. รูปแบบไฟล์ & เริ่มตัดรวม (Export)</h4>
          <div className="sermon-radio-row">
            {(["mp3", "m4a", "wav"] as ClipFormat[]).map((fmt) => (
              <label key={fmt} className={`sermon-radio ${format === fmt ? "checked" : ""}`}>
                <input
                  type="radio"
                  name="clip-fmt"
                  checked={format === fmt}
                  onChange={() => setFormat(fmt)}
                />
                .{fmt}
              </label>
            ))}
          </div>

          <div className="sermon-radio-row">
            <label className={`sermon-radio ${mode === "merge" ? "checked" : ""}`}>
              <input
                type="radio"
                name="clip-mode"
                checked={mode === "merge"}
                onChange={() => setMode("merge")}
              />
              รวม 1 ไฟล์
            </label>
            <label className={`sermon-radio ${mode === "split" ? "checked" : ""}`}>
              <input
                type="radio"
                name="clip-mode"
                checked={mode === "split"}
                onChange={() => setMode("split")}
              />
              แยกไฟล์ย่อย
            </label>
            <label className={`sermon-radio ${mode === "both" ? "checked" : ""}`}>
              <input
                type="radio"
                name="clip-mode"
                checked={mode === "both"}
                onChange={() => setMode("both")}
              />
              ทั้งคู่
            </label>
          </div>

          <div className="sermon-pad-row">
            <label>
              เผื่อหัว (วิ):
              <input
                type="number"
                step="0.05"
                min="0"
                max="5"
                value={padStart}
                onChange={(e) => setPadStart(Math.max(0, Number(e.target.value) || 0))}
              />
            </label>
            <label>
              เผื่อท้าย (วิ):
              <input
                type="number"
                step="0.05"
                min="0"
                max="5"
                value={padEnd}
                onChange={(e) => setPadEnd(Math.max(0, Number(e.target.value) || 0))}
              />
            </label>
          </div>

          <div className="sermon-btn-row">
            <button type="button" onClick={pickOutFolder}>
              <FolderOpen size={14} /> เลือกโฟลเดอร์เซฟ...
            </button>
            <span className="muted sermon-path" style={{ flex: 1 }}>
              {outDir || "ยังไม่เลือกโฟลเดอร์"}
            </span>
          </div>

          <button
            type="button"
            className="primary sermon-export-btn"
            disabled={!mediaPath || blocks.length === 0 || running}
            onClick={runExport}
          >
            {running ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
            ⬇ Export ไฟล์เสียงที่ติ๊ก ({exportCount} ท่อน)
          </button>

          <button
            type="button"
            onClick={exportTextSrt}
            disabled={blocks.length === 0}
          >
            <FileText size={14} /> 📄 Export บทถอดความ (.srt)
          </button>
        </section>
      </div>
    </div>
  );
}
