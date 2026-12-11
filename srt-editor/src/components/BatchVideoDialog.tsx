import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Check,
  FolderOpen,
  Image as ImageIcon,
  Link2,
  X,
} from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { toast } from "../state/toasts";
import {
  buildBatchVideoItems,
  linkSrtToVideoItem,
  scanVideoFolder,
  type BatchVideoItem,
} from "../lib/ambient/batch";
import type { UnmatchedTxt } from "../lib/align/batch";

export function BatchVideoDialog({ onClose }: { onClose: () => void }) {
  const savedItems = useAppStore((s) => s.videoBatchItems);
  const photoPaths = useAppStore((s) => s.videoPhotoPaths);
  const singlePhotoPath = useAppStore((s) => s.videoPhotoPath);
  const setVideoField = useAppStore((s) => s.setVideoField);
  const t = useT();

  const [folder, setFolder] = useState("");
  const [recursive, setRecursive] = useState(false);
  const [onlyExistingSrt, setOnlyExistingSrt] = useState(true);
  const [items, setItems] = useState<BatchVideoItem[]>(savedItems);
  const [unmatchedSrts, setUnmatchedSrts] = useState<UnmatchedTxt[]>([]);
  const photos =
    photoPaths.length > 0
      ? photoPaths
      : singlePhotoPath
        ? [singlePhotoPath]
        : [];

  const doScan = async (dir: string, rec: boolean) => {
    try {
      const scan = await scanVideoFolder(dir, rec);
      setFolder(dir);
      setItems(buildBatchVideoItems(scan.media));
      setUnmatchedSrts(scan.unmatchedSrts);
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
    }
  };

  const pickFolder = async () => {
    const picked = await openDialog({
      directory: true,
      multiple: false,
      defaultPath: folder || undefined,
    });
    if (typeof picked === "string") await doScan(picked, recursive);
  };

  const pickSrtForItem = async (mediaPath: string) => {
    const picked = await openDialog({
      multiple: false,
      defaultPath: folder || undefined,
      filters: [{ name: "Subtitles", extensions: ["srt"] }],
    });
    if (typeof picked !== "string") return;
    setItems((prev) => linkSrtToVideoItem(prev, mediaPath, picked));
    setUnmatchedSrts((prev) => prev.filter((u) => u.path !== picked));
  };

  const selectedCount = items.filter((it) => it.selected && it.hasSrt).length;
  const hasPhoto = photos.length > 0;
  const visibleItems = onlyExistingSrt
    ? items.filter((item) => item.hasSrt)
    : items;

  const confirmSelection = () => {
    setVideoField({
      videoBatchItems: items,
      videoOutDir: useAppStore.getState().videoOutDir || folder,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal-wide align-modal batch-align-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="batch-video-dialog-title"
      >
        <header>
          <h2>
            <FolderOpen size={16} /> <span id="batch-video-dialog-title">{t("batchVideo.title")}</span>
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
          <button onClick={pickFolder}>
            <FolderOpen size={14} /> {t("batchAlign.pickFolder")}
          </button>
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
            }}
          >
            <input
              type="checkbox"
              checked={recursive}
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

        <div className="batch-video-photo-summary">
          <ImageIcon size={15} />
          <strong>{t("batchVideo.sharedPhotoPicker")}</strong>
          <span className="muted" style={{ fontSize: 12 }}>
            {photos.length > 1
              ? `${photos.length} รูป · ${photos[0].split(/[\\/]/).pop()}`
              : photos[0]?.split(/[\\/]/).pop() ?? t("ambient.noPhoto")}
          </span>
        </div>

        {items.length > 0 && (
          <div className="batch-align-summary batch-video-summary">
            <span>
              {t("batchVideo.selectedSummary", {
                selected: selectedCount,
                total: items.length,
              })}
            </span>
            <div style={{ display: "flex", gap: 6 }}>
              <label className="batch-video-filter">
                <input
                  type="checkbox"
                  checked={onlyExistingSrt}
                  onChange={(e) => setOnlyExistingSrt(e.target.checked)}
                />
                {t("batchVideo.filterExistingSrt")}
              </label>
              <button
                onClick={() =>
                  setItems((prev) =>
                    prev.map((it) =>
                      it.hasSrt ? { ...it, selected: true } : it,
                    ),
                  )
                }
              >
                {t("clips.selectAll")}
              </button>
              <button
                onClick={() =>
                  setItems((prev) =>
                    prev.map((it) => ({ ...it, selected: false })),
                  )
                }
              >
                {t("clips.clearSelection")}
              </button>
            </div>
          </div>
        )}

        {unmatchedSrts.length > 0 && (
          <div className="batch-align-unmatched">
            <AlertTriangle size={14} />
            <div>
              <strong>
                {t("batchVideo.unmatchedSrts", { count: unmatchedSrts.length })}
              </strong>
              <div className="muted" style={{ fontSize: 11 }}>
                {unmatchedSrts.map((u) => u.name).join(" · ")}
              </div>
            </div>
          </div>
        )}

        <div className="batch-align-list batch-video-list">
          {visibleItems.length === 0 ? (
            <p className="muted" style={{ textAlign: "center", padding: 24 }}>
              {items.length === 0
                ? t("batchVideo.empty")
                : t("batchVideo.noExistingSrt")}
            </p>
          ) : (
            visibleItems.map((it) => (
              <div
                key={it.path}
                className={`batch-align-row${it.selected ? " selected" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={it.selected}
                  disabled={!it.hasSrt}
                  onChange={() =>
                    setItems((prev) =>
                      prev.map((x) =>
                        x.path === it.path && x.hasSrt
                          ? { ...x, selected: !x.selected }
                          : x,
                      ),
                    )
                  }
                />
                <div className="batch-align-info">
                  <div className="batch-align-name">
                    <strong>{it.name}</strong>
                  </div>
                  <div className="muted" style={{ fontSize: 11 }}>
                    {it.hasSrt
                      ? `srt: ${it.srtPath.split(/[\\/]/).pop()}`
                      : t("batchVideo.missingSrt")}
                  </div>
                </div>

                {!it.hasSrt && (
                  <button
                    type="button"
                    onClick={() => pickSrtForItem(it.path)}
                  >
                    <Link2 size={13} /> {t("batchVideo.linkSrt")}
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        <footer className="modal-actions">
          <button onClick={onClose}>{t("align.close")}</button>
          <button
            className="primary"
            onClick={confirmSelection}
            disabled={selectedCount === 0 || !hasPhoto}
          >
            <Check size={14} />{" "}
            {t("batchVideo.confirmQueue", { count: selectedCount })}
          </button>
        </footer>
      </div>
    </div>
  );
}
