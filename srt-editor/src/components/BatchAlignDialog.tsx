import { useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Link2,
  Loader2,
  Play,
  Square,
  X,
  XCircle,
} from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { toast } from "../state/toasts";
import { readTextFile, saveTextFile } from "../lib/audio/tauri";
import { blocksToSrt } from "../lib/srt/generate";
import { runForcedAlignment } from "../lib/pipeline/align";
import { playAlignNotificationSound } from "../lib/align/notify";
import {
  buildBatchAlignItems,
  linkTxtToItem,
  scanAlignFolder,
  summarizeBatchAlign,
  type BatchAlignItem,
  type UnmatchedTxt,
} from "../lib/align/batch";

export function BatchAlignDialog({
  open,
  onOpen,
  onClose,
}: {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const settings = useAppStore((s) => s.settings);
  const appendLog = useAppStore((s) => s.appendLog);
  const t = useT();

  const [folder, setFolder] = useState("");
  const [recursive, setRecursive] = useState(false);
  const [items, setItems] = useState<BatchAlignItem[]>([]);
  const [unmatchedTxts, setUnmatchedTxts] = useState<UnmatchedTxt[]>([]);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stopRef = useRef(false);

  const pickFolder = async (overrideRecursive?: boolean) => {
    const picked = folder
      ? await openDialog({ directory: true, multiple: false, defaultPath: folder })
      : await openDialog({ directory: true, multiple: false });
    if (typeof picked !== "string") return;
    await doScan(picked, overrideRecursive ?? recursive);
  };

  const doScan = async (dir: string, rec: boolean) => {
    try {
      const scan = await scanAlignFolder(dir, rec);
      setFolder(dir);
      setItems(buildBatchAlignItems(scan.media));
      setUnmatchedTxts(scan.unmatchedTxts);
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
    }
  };

  const toggleItem = (path: string) => {
    setItems((prev) =>
      prev.map((it) =>
        it.path === path && it.hasTxt ? { ...it, selected: !it.selected } : it,
      ),
    );
  };

  const selectAllMatched = () => {
    setItems((prev) =>
      prev.map((it) => (it.hasTxt ? { ...it, selected: true } : it)),
    );
  };

  const clearAll = () => {
    setItems((prev) => prev.map((it) => ({ ...it, selected: false })));
  };

  const pickTxtForItem = async (mediaPath: string) => {
    const picked = await openDialog({
      multiple: false,
      defaultPath: folder || undefined,
      filters: [{ name: "Text transcript", extensions: ["txt"] }],
    });
    if (typeof picked !== "string") return;
    setItems((prev) => linkTxtToItem(prev, mediaPath, picked));
    setUnmatchedTxts((prev) => prev.filter((u) => u.path !== picked));
  };

  const runBatch = async () => {
    const targets = items.filter((it) => it.selected && it.hasTxt);
    if (targets.length === 0 || running) return;

    stopRef.current = false;
    setStopping(false);
    setRunning(true);

    let doneCount = 0;
    let errCount = 0;

    for (let i = 0; i < items.length; i++) {
      if (stopRef.current) break;
      const cur = items[i];
      if (!cur.selected || !cur.hasTxt) continue;

      setItems((prev) =>
        prev.map((it, idx) =>
          idx === i ? { ...it, status: "running", pct: 0, error: undefined } : it,
        ),
      );

      try {
        const transcriptText = await readTextFile(cur.txtPath);
        const blocks = await runForcedAlignment(
          cur.path,
          transcriptText,
          settings.alignment,
          {
            log: (msg, status) => appendLog(`[Batch ${cur.name}] ${msg}`, status),
            onProgress: (p) => {
              setItems((prev) =>
                prev.map((it, idx) =>
                  idx === i ? { ...it, pct: p.pct } : it,
                ),
              );
            },
          },
        );
        await saveTextFile(cur.srtPath, blocksToSrt(blocks));
        doneCount++;
        setItems((prev) =>
          prev.map((it, idx) =>
            idx === i
              ? {
                  ...it,
                  status: "done",
                  pct: 100,
                  hasSrt: true,
                  blocksCount: blocks.length,
                }
              : it,
          ),
        );
        appendLog(`[Batch] Saved ${cur.srtPath} (${blocks.length} blocks)`, "ok");
      } catch (e) {
        errCount++;
        const msg = e instanceof Error ? e.message : String(e);
        setItems((prev) =>
          prev.map((it, idx) =>
            idx === i ? { ...it, status: "error", error: msg } : it,
          ),
        );
        appendLog(`[Batch] Failed ${cur.name}: ${msg}`, "err");
      }
    }

    setRunning(false);
    setStopping(false);
    if ((settings.alignment.notifySound ?? true) && doneCount > 0) {
      playAlignNotificationSound();
    }
    toast.ok(
      t("batchAlign.finished", { done: doneCount, error: errCount }),
    );
  };

  const summary = summarizeBatchAlign(items);

  if (!open && !running) {
    return null;
  }

  if (!open && running) {
    return (
      <div className="bg-progress-pill">
        <Loader2 size={14} className="spin" />
        <span>
          กำลังจัดเวลาทั้งโฟลเดอร์ ({summary.done}/{summary.selected || summary.total})
        </span>
        <button type="button" onClick={onOpen}>
          เปิดดู
        </button>
        <button
          type="button"
          className="danger"
          disabled={stopping}
          onClick={() => {
            stopRef.current = true;
            setStopping(true);
          }}
        >
          {stopping ? t("toolbar.stopping") : t("toolbar.stop")}
        </button>
      </div>
    );
  }

  return (
    <div
      className="modal-backdrop"
      onClick={onClose}
    >
      <div
        className="modal modal-wide align-modal batch-align-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h2>
            <FolderOpen size={16} /> {t("batchAlign.title")}
          </h2>
          <button
            className="icon-only"
            onClick={onClose}
            aria-label={t("align.close")}
          >
            <X size={14} />
          </button>
        </header>

        <div className="align-top-row">
          <button onClick={() => pickFolder()} disabled={running}>
            <FolderOpen size={14} /> {t("batchAlign.pickFolder")}
          </button>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={recursive}
              disabled={running}
              onChange={(e) => {
                const next = e.target.checked;
                setRecursive(next);
                if (folder) void doScan(folder, next);
              }}
            />
            {t("batch.recursive")}
          </label>
          <span className="spacer" />
          {folder && (
            <span className="muted" style={{ fontSize: 11 }}>
              {folder}
            </span>
          )}
        </div>

        {items.length > 0 && (
          <div className="batch-align-summary">
            <span>
              {t("batchAlign.summary", {
                total: summary.total,
                matched: summary.matched,
                missing: summary.missingTxt,
                selected: summary.selected,
              })}
            </span>
            <div style={{ display: "flex", gap: 6 }}>
              <button onClick={selectAllMatched} disabled={running}>
                {t("clips.selectAll")}
              </button>
              <button onClick={clearAll} disabled={running}>
                {t("clips.clearSelection")}
              </button>
            </div>
          </div>
        )}

        {unmatchedTxts.length > 0 && (
          <div className="batch-align-unmatched">
            <AlertTriangle size={14} />
            <div>
              <strong>
                {t("batchAlign.unmatchedTxts", { count: unmatchedTxts.length })}
              </strong>
              <div className="muted" style={{ fontSize: 11 }}>
                {unmatchedTxts.map((u) => u.name).join(" · ")}
              </div>
            </div>
          </div>
        )}

        <div className="batch-align-list">
          {items.length === 0 ? (
            <p className="muted" style={{ textAlign: "center", padding: 24 }}>
              {t("batchAlign.empty")}
            </p>
          ) : (
            items.map((it) => (
              <div
                key={it.path}
                className={`batch-align-row${it.selected ? " selected" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={it.selected}
                  disabled={!it.hasTxt || running}
                  onChange={() => toggleItem(it.path)}
                />
                <div className="batch-align-info">
                  <div className="batch-align-name">
                    <strong>{it.name}</strong>
                    {it.hasSrt && (
                      <span className="batch-tag ok">{t("batchAlign.hasSrt")}</span>
                    )}
                  </div>
                  <div className="muted" style={{ fontSize: 11 }}>
                    {it.hasTxt
                      ? `txt: ${it.txtPath.split(/[\\/]/).pop()}`
                      : t("batchAlign.missingTxt")}
                  </div>
                  {it.error && (
                    <div className="form-error" style={{ fontSize: 11 }}>
                      {it.error}
                    </div>
                  )}
                </div>

                {!it.hasTxt && !running && (
                  <button
                    type="button"
                    onClick={() => pickTxtForItem(it.path)}
                    title={t("batchAlign.linkTxtHint")}
                  >
                    <Link2 size={13} /> {t("batchAlign.linkTxt")}
                  </button>
                )}

                <span className="batch-align-status">
                  {it.status === "running" && (
                    <span className="form-ok">
                      <Loader2 size={13} className="spin" /> {it.pct}%
                    </span>
                  )}
                  {it.status === "done" && (
                    <span className="form-ok">
                      <CheckCircle2 size={13} /> {it.blocksCount} blocks
                    </span>
                  )}
                  {it.status === "error" && (
                    <span className="form-error">
                      <XCircle size={13} /> {t("batch.status.error")}
                    </span>
                  )}
                </span>
              </div>
            ))
          )}
        </div>

        <footer className="modal-actions">
          <button onClick={onClose}>
            {running ? "ซ่อนไว้เบื้องหลัง" : t("align.close")}
          </button>
          {running ? (
            <button
              className="danger"
              disabled={stopping}
              onClick={() => {
                stopRef.current = true;
                setStopping(true);
              }}
            >
              <Square size={13} />{" "}
              {stopping ? t("toolbar.stopping") : t("toolbar.stop")}
            </button>
          ) : (
            <button
              className="primary"
              onClick={runBatch}
              disabled={summary.selected === 0}
            >
              <Play size={14} />{" "}
              {t("batchAlign.run", { count: summary.selected })}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
