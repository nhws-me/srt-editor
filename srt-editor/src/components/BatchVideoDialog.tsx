import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Check,
  FolderOpen,
  Image as ImageIcon,
  Images,
  Link2,
  X,
} from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { toast } from "../state/toasts";
import {
  buildBatchVideoItems,
  linkSrtToVideoItem,
  listPhotosInFolder,
  scanVideoFolder,
  type BatchVideoItem,
} from "../lib/ambient/batch";
import type { UnmatchedTxt } from "../lib/align/batch";

export function BatchVideoDialog({ onClose }: { onClose: () => void }) {
  const savedItems = useAppStore((s) => s.videoBatchItems);
  const savedSingle = useAppStore((s) => s.videoBatchPhotoSingle);
  const savedPool = useAppStore((s) => s.videoBatchPhotoPool);
  const setVideoField = useAppStore((s) => s.setVideoField);
  const t = useT();

  const [folder, setFolder] = useState("");
  const [recursive, setRecursive] = useState(false);
  const [items, setItems] = useState<BatchVideoItem[]>(savedItems);
  const [unmatchedSrts, setUnmatchedSrts] = useState<UnmatchedTxt[]>([]);
  const [singlePhoto, setSinglePhoto] = useState(savedSingle);
  const [photoPool, setPhotoPool] = useState<string[]>(savedPool);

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

  const pickSinglePhoto = async () => {
    const picked = await openDialog({
      multiple: false,
      filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] }],
    });
    if (typeof picked === "string") {
      setSinglePhoto(picked);
      setPhotoPool([]);
    }
  };

  const pickPhotoFolder = async () => {
    const picked = await openDialog({ directory: true, multiple: false });
    if (typeof picked !== "string") return;
    try {
      const photos = await listPhotosInFolder(picked);
      if (photos.length === 0) {
        toast.err(t("batchVideo.noPhotosInFolder"));
        return;
      }
      setPhotoPool(photos);
      setSinglePhoto("");
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
    }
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
  const hasPhoto = Boolean(singlePhoto) || photoPool.length > 0;

  const confirmSelection = () => {
    setVideoField({
      videoBatchItems: items,
      videoBatchPhotoSingle: singlePhoto,
      videoBatchPhotoPool: photoPool,
      videoOutDir: useAppStore.getState().videoOutDir || folder,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal-wide align-modal batch-align-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h2>
            <FolderOpen size={16} /> {t("batchVideo.title")}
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

        <div className="align-top-row" style={{ flexWrap: "wrap" }}>
          <button onClick={pickSinglePhoto}>
            <ImageIcon size={14} /> {t("batchVideo.pickOnePhoto")}
          </button>
          <button onClick={pickPhotoFolder}>
            <Images size={14} /> {t("batchVideo.pickPhotoFolder")}
          </button>
          <span className="muted" style={{ fontSize: 12 }}>
            {photoPool.length > 0
              ? t("batchVideo.photoPoolCount", { count: photoPool.length })
              : singlePhoto
                ? singlePhoto.split(/[\\/]/).pop()
                : t("ambient.noPhoto")}
          </span>
        </div>

        {items.length > 0 && (
          <div className="batch-align-summary">
            <span>
              {t("batchVideo.selectedSummary", {
                selected: selectedCount,
                total: items.length,
              })}
            </span>
            <div style={{ display: "flex", gap: 6 }}>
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

        <div className="batch-align-list">
          {items.length === 0 ? (
            <p className="muted" style={{ textAlign: "center", padding: 24 }}>
              {t("batchVideo.empty")}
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
