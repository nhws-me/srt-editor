import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openPath as openSystemPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileAudio,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  RotateCcw,
  Square,
  XCircle,
} from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { toast } from "../state/toasts";
import { blocksToSrt } from "../lib/srt/generate";
import { readTextFile } from "../lib/audio/tauri";
import { AUDIO_EXT, VIDEO_EXT, extensionOf } from "../lib/media/kind";
import { parseAmbientProgressLine } from "../lib/align/progress";
import { playAlignNotificationSound } from "../lib/align/notify";
import {
  ALL_THEME_IDS,
  DEFAULT_LONG_STYLE,
  DEFAULT_SHORT_STYLE,
  THEME_SWATCHES,
  fileStem,
  type AmbientFontId,
  type AmbientStyleConfig,
} from "../lib/ambient/types";
import { buildBatchPhotoList } from "../lib/ambient/batch";
import { BatchVideoDialog } from "./BatchVideoDialog";

const PHOTO_EXT = ["jpg", "jpeg", "png", "webp"];

const THEME_LABELS: Record<string, string> = {
  amber: "อำพันอบอุ่น",
  midnight: "รัตติกาลสงบ",
  jade: "หยกพนา",
  lotus: "กลีบบัว",
  saffron: "ทองสุวรรณ",
  "royal-indigo": "ม่วงดอกบัว",
  "deep-teal": "ครามมหรรณพ",
  sandalwood: "ไม้จันทน์หอม",
  "dawn-rose": "อรุณรุ่ง",
  "deep-emerald": "มรกตเข้ม",
  "sapphire-dusk": "น้ำเงินไพลิน",
  "garnet-glow": "พลอยโกเมน",
  "misty-slate": "หมอกขุนเขา",
  "roasted-espresso": "กาแฟคั่วเข้ม",
};

const LAYOUTS_16X9 = [
  { id: "blend", label: "ภาพขอบฟุ้งกลืนฉากหลัง (blend)" },
  { id: "card-left", label: "การ์ดขอบมนด้านซ้าย (card-left)" },
  { id: "card-right", label: "การ์ดขอบมนด้านขวา (card-right)" },
  { id: "card-top", label: "การ์ดใหญ่ด้านบน (card-top)" },
  { id: "mini-top", label: "การ์ดเล็กด้านบน (mini-top)" },
];

const LAYOUTS_1X1 = [
  { id: "blend", label: "ภาพขอบฟุ้งกลืนฉากหลัง (blend)" },
  { id: "card-top", label: "การ์ดใหญ่ด้านบน (card-top)" },
  { id: "mini-top", label: "การ์ดเล็กด้านบน (mini-top)" },
];

const LAYOUTS_9X16 = [
  { id: "blend", label: "ภาพขอบฟุ้งกลืนฉากหลัง (blend)" },
  { id: "card-top", label: "การ์ดใหญ่ด้านบน (card-top)" },
  { id: "mini-top", label: "การ์ดเล็กด้านบน (mini-top)" },
];

function toggleListItem(list: string[], id: string): string[] {
  if (list.includes(id)) {
    const next = list.filter((x) => x !== id);
    return next.length > 0 ? next : list;
  }
  return [...list, id];
}

function AspectConfigCard({
  label,
  layoutsList,
  selectedLayouts,
  onChangeLayouts,
  selectedThemes,
  onChangeThemes,
  style,
  defaultStyle,
  onChangeStyle,
  disabled,
}: {
  label: string;
  layoutsList: Array<{ id: string; label: string }>;
  selectedLayouts: string[];
  onChangeLayouts: (next: string[]) => void;
  selectedThemes: string[];
  onChangeThemes: (next: string[]) => void;
  style: AmbientStyleConfig;
  defaultStyle: AmbientStyleConfig;
  onChangeStyle: (next: AmbientStyleConfig) => void;
  disabled: boolean;
}) {
  const t = useT();
  const [showColors, setShowColors] = useState(false);
  const [showTextStyle, setShowTextStyle] = useState(false);
  const isProceduralTheme =
    selectedThemes.includes("procedural") ||
    (selectedThemes.length === 1 && selectedThemes[0] === "auto");
  const allThemesSelected =
    !isProceduralTheme && ALL_THEME_IDS.every((id) => selectedThemes.includes(id));

  return (
    <div className="ambient-subcard">
      <div className="ambient-subcard-head">
        <strong>{label}</strong>
        <button
          type="button"
          onClick={() => onChangeStyle(defaultStyle)}
          disabled={disabled}
          title={t("ambient.resetStyle")}
        >
          <RotateCcw size={12} /> {t("ambient.resetStyle")}
        </button>
      </div>

      <div className="ambient-group">
        <div className="ambient-group-head">
          <span className="muted">{t("ambient.pickLayouts")}</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChangeLayouts(layoutsList.map((l) => l.id))}
          >
            {t("clips.selectAll")}
          </button>
        </div>
        <div className="ambient-checks-row">
          {layoutsList.map((l) => (
            <label key={l.id} className="ambient-check-item">
              <input
                type="checkbox"
                checked={selectedLayouts.includes(l.id)}
                disabled={disabled}
                onChange={() =>
                  onChangeLayouts(toggleListItem(selectedLayouts, l.id))
                }
              />
              <span>{l.label}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="ambient-group">
        <div className="ambient-checks-row">
          <button
            type="button"
            disabled={disabled}
            className={showColors ? "primary" : ""}
            onClick={() => {
              setShowColors((v) => !v);
              setShowTextStyle(false);
            }}
          >
            เลือกสี ({isProceduralTheme ? "สุ่มอิสระไม่ซ้ำ" : `${selectedThemes.length} สี`})
          </button>
          <button
            type="button"
            disabled={disabled}
            className={showTextStyle ? "primary" : ""}
            onClick={() => {
              setShowTextStyle((v) => !v);
              setShowColors(false);
            }}
          >
            สีตัวอักษร
          </button>
        </div>

        {showColors && (
          <div className="ambient-popover-panel">
            <div className="ambient-group-head">
              <span className="muted">{t("ambient.pickThemes")}</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  disabled={disabled}
                  className={isProceduralTheme ? "primary" : ""}
                  onClick={() => onChangeThemes(["procedural"])}
                >
                  สุ่มอิสระไม่ซ้ำ (รวมขาวนวล)
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  className={allThemesSelected ? "primary" : ""}
                  onClick={() => onChangeThemes([...ALL_THEME_IDS])}
                >
                  เลือกทั้ง 14 สี
                </button>
              </div>
            </div>
            <div className="ambient-theme-grid">
              {ALL_THEME_IDS.map((id) => {
                const checked = !isProceduralTheme && selectedThemes.includes(id);
                return (
                  <label key={id} className="ambient-check-item">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => {
                        const base = isProceduralTheme ? [] : selectedThemes;
                        const next = base.includes(id)
                          ? base.filter((x) => x !== id)
                          : [...base, id];
                        onChangeThemes(next.length > 0 ? next : ["procedural"]);
                      }}
                    />
                    <span
                      className="theme-swatch"
                      style={{ background: THEME_SWATCHES[id] }}
                    />
                    <span>{THEME_LABELS[id]}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {showTextStyle && (
          <div className="ambient-popover-panel">
            <div className="ambient-style-grid" style={{ borderTop: "none", paddingTop: 0 }}>
              <label className="style-ctrl">
                <span>{t("ambient.activeColor")}</span>
                <div className="style-row">
                  <input
                    type="color"
                    value={style.activeColor}
                    disabled={disabled}
                    onChange={(e) =>
                      onChangeStyle({ ...style, activeColor: e.target.value })
                    }
                  />
                  <input
                    type="range"
                    min={0.2}
                    max={1}
                    step={0.02}
                    value={style.activeOpacity}
                    disabled={disabled}
                    onChange={(e) =>
                      onChangeStyle({
                        ...style,
                        activeOpacity: Number(e.target.value),
                      })
                    }
                  />
                  <span className="muted">
                    {Math.round(style.activeOpacity * 100)}%
                  </span>
                </div>
              </label>

              <label className="style-ctrl">
                <span>{t("ambient.inactiveColor")}</span>
                <div className="style-row">
                  <input
                    type="color"
                    value={style.inactiveColor}
                    disabled={disabled}
                    onChange={(e) =>
                      onChangeStyle({ ...style, inactiveColor: e.target.value })
                    }
                  />
                  <input
                    type="range"
                    min={0.15}
                    max={1}
                    step={0.02}
                    value={style.inactiveOpacity}
                    disabled={disabled}
                    onChange={(e) =>
                      onChangeStyle({
                        ...style,
                        inactiveOpacity: Number(e.target.value),
                      })
                    }
                  />
                  <span className="muted">
                    {Math.round(style.inactiveOpacity * 100)}%
                  </span>
                </div>
              </label>

              <label className="style-ctrl">
                <span>{t("ambient.portraitOpacity")}</span>
                <div className="style-row">
                  <input
                    type="range"
                    min={0.2}
                    max={1}
                    step={0.02}
                    value={style.portraitOpacity}
                    disabled={disabled}
                    onChange={(e) =>
                      onChangeStyle({
                        ...style,
                        portraitOpacity: Number(e.target.value),
                      })
                    }
                  />
                  <span className="muted">
                    {Math.round(style.portraitOpacity * 100)}%
                  </span>
                </div>
              </label>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function VideoTab() {
  const [showTech, setShowTech] = useState(false);
  const [showBatchVideo, setShowBatchVideo] = useState(false);
  const [showPhotoList, setShowPhotoList] = useState(false);
  const [photoFilter, setPhotoFilter] = useState("");
  const [completedFiles, setCompletedFiles] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  const mediaPath = useAppStore((s) => s.mediaPath);
  const blocks = useAppStore((s) => s.blocks);
  const pythonPath = useAppStore((s) => s.settings.alignment.pythonPath);
  const appendLog = useAppStore((s) => s.appendLog);

  const audioPath = useAppStore((s) => s.videoAudioPath);
  const srtPath = useAppStore((s) => s.videoSrtPath);
  const photoPath = useAppStore((s) => s.videoPhotoPath);
  const photoPaths = useAppStore((s) => s.videoPhotoPaths);
  const effectivePhotos =
    photoPaths.length > 0 ? photoPaths : photoPath ? [photoPath] : [];
  const setPhotos = (paths: string[]) => {
    const clean = Array.from(new Set(paths.filter(Boolean)));
    setVideoField({
      videoPhotoPaths: clean,
      videoPhotoPath: clean[0] ?? "",
    });
  };
  const use16x9 = useAppStore((s) => s.videoUse16x9);
  const use1x1 = useAppStore((s) => s.videoUse1x1);
  const use9x16 = useAppStore((s) => s.videoUse9x16);
  const layouts16x9 = useAppStore((s) => s.videoLayouts16x9);
  const layouts1x1 = useAppStore((s) => s.videoLayouts1x1);
  const layouts9x16 = useAppStore((s) => s.videoLayouts9x16);
  const themes16x9 = useAppStore((s) => s.videoThemes16x9);
  const themes1x1 = useAppStore((s) => s.videoThemes1x1);
  const themes9x16 = useAppStore((s) => s.videoThemes9x16);
  const style16x9 = useAppStore((s) => s.videoStyle16x9);
  const style1x1 = useAppStore((s) => s.videoStyle1x1);
  const style9x16 = useAppStore((s) => s.videoStyle9x16);
  const introCard = useAppStore((s) => s.videoIntroCard);
  const introCue = useAppStore((s) => s.videoIntroCue);
  const font = useAppStore((s) => s.videoFont);
  const cycleSecs = useAppStore((s) => s.videoCycleSecs);
  const encoder = useAppStore((s) => s.videoEncoder);
  const title = useAppStore((s) => s.videoTitle);
  const speaker = useAppStore((s) => s.videoSpeaker);
  const outDir = useAppStore((s) => s.videoOutDir);
  const outName = useAppStore((s) => s.videoOutName);
  const notifySound = useAppStore((s) => s.videoNotifySound);
  const fps = useAppStore((s) => s.videoFps);
  const running = useAppStore((s) => s.videoRunning);
  const stopping = useAppStore((s) => s.videoStopping);
  const progress = useAppStore((s) => s.videoProgress);
  const batchItems = useAppStore((s) => s.videoBatchItems);
  const batchPhotoSingle = useAppStore((s) => s.videoBatchPhotoSingle);
  const batchPhotoPool = useAppStore((s) => s.videoBatchPhotoPool);
  const setVideoField = useAppStore((s) => s.setVideoField);

  const selectedBatch = batchItems.filter((it) => it.selected && it.hasSrt);
  const isBatchMode = selectedBatch.length > 0;

  const t = useT();

  const effectiveAudio = audioPath || mediaPath || "";
  const hasSubtitles = Boolean(srtPath) || blocks.length > 0;
  const hasPhotos = isBatchMode
    ? Boolean(batchPhotoSingle) || batchPhotoPool.length > 0
    : effectivePhotos.length > 0;
  const missingItems: string[] = [];
  if (!isBatchMode) {
    if (!effectiveAudio) missingItems.push("ยังไม่ได้เลือกไฟล์เสียง");
    if (!hasSubtitles) missingItems.push("ยังไม่ได้เลือกไฟล์ .srt");
  }
  if (!hasPhotos) missingItems.push("ยังไม่ได้เลือกรูปภาพ");
  if (!use16x9 && !use1x1 && !use9x16) missingItems.push("ยังไม่ได้เลือกขนาดวิดีโอ");
  if (!outDir.trim()) missingItems.push("ยังไม่ได้เลือกโฟลเดอร์เซฟไฟล์");

  const pickAudioAndSrt = async () => {
    const picked = await openDialog({
      multiple: true,
      filters: [
        {
          name: "เสียง / ซับ (.srt)",
          extensions: [...AUDIO_EXT, ...VIDEO_EXT, "srt"],
        },
      ],
    });
    if (!picked) return;
    const list = Array.isArray(picked) ? picked : [picked];
    for (const p of list) {
      const ext = extensionOf(p);
      if (ext === "srt") {
        setVideoField({ videoSrtPath: p });
      } else if (AUDIO_EXT.includes(ext) || VIDEO_EXT.includes(ext)) {
        const stem = fileStem(p);
        setVideoField({
          videoAudioPath: p,
          videoTitle: stem,
          videoOutName: stem,
        });
      }
    }
  };

  // Auto-populate Episode Title and Output Name from the active audio filename.
  useEffect(() => {
    if (!effectiveAudio) return;
    const stem = fileStem(effectiveAudio);
    const patch: Record<string, string> = {};
    if (!title) patch.videoTitle = stem;
    if (!outName) patch.videoOutName = stem;
    if (!outDir) {
      const dir = effectiveAudio.replace(/[\\/][^\\/]+$/, "");
      if (dir && dir !== effectiveAudio) patch.videoOutDir = dir;
    }
    if (Object.keys(patch).length > 0) setVideoField(patch);
  }, [effectiveAudio, title, outName, outDir, setVideoField]);

  // Drag-and-drop audio, .srt, or photo files directly while on Tab 3.
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    let webview: ReturnType<typeof getCurrentWebview>;
    try {
      webview = getCurrentWebview();
    } catch {
      return;
    }
    webview
      .onDragDropEvent((event) => {
        if (event.payload.type !== "drop") return;
        const droppedPhotos: string[] = [];
        for (const p of event.payload.paths) {
          const ext = extensionOf(p);
          if (PHOTO_EXT.includes(ext)) {
            droppedPhotos.push(p);
          } else if (ext === "srt") {
            setVideoField({ videoSrtPath: p });
          } else if (AUDIO_EXT.includes(ext) || VIDEO_EXT.includes(ext)) {
            const stem = fileStem(p);
            setVideoField({
              videoAudioPath: p,
              videoTitle: stem,
              videoOutName: stem,
            });
          }
        }
        if (droppedPhotos.length > 0) {
          setPhotos(droppedPhotos);
        }
      })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else dispose = unlisten;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [setVideoField]);

  const pickPhoto = async () => {
    const picked = await openDialog({
      multiple: true,
      filters: [{ name: "Images", extensions: PHOTO_EXT }],
    });
    if (Array.isArray(picked) && picked.length > 0) {
      setPhotos(picked);
    } else if (typeof picked === "string") {
      setPhotos([picked]);
    }
  };

  const pickPhotoFolder = async () => {
    const folder = await openDialog({ directory: true, multiple: false });
    if (typeof folder !== "string") return;
    try {
      const list = await invoke<string[]>("list_photos_in_folder", { folder });
      if (list.length > 0) setPhotos(list);
    } catch (e) {
      appendLog(`Photo folder scan failed: ${e}`, "err");
    }
  };

  const pickOutDir = async () => {
    const picked = await openDialog({
      directory: true,
      multiple: false,
      defaultPath: outDir || undefined,
    });
    if (typeof picked === "string") setVideoField({ videoOutDir: picked });
  };

  const checkEnv = async () => {
    setChecking(true);
    setCheckMsg(null);
    try {
      const res = await invoke<{ ok: boolean; detail: string }>(
        "check_ambient_python",
        { pythonPath },
      );
      setCheckMsg({ ok: res.ok, text: res.detail });
    } catch (e) {
      setCheckMsg({
        ok: false,
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setChecking(false);
    }
  };

  const needsCycle =
    effectivePhotos.length > 1 ||
    (use16x9 && (layouts16x9.length > 1 || themes16x9.length > 1)) ||
    (use1x1 && (layouts1x1.length > 1 || themes1x1.length > 1)) ||
    (use9x16 && (layouts9x16.length > 1 || themes9x16.length > 1));

  const stopRender = async () => {
    setVideoField({ videoStopping: true, videoStopRequested: true });
    await invoke("cancel_ambient_video").catch(() => {});
  };

  const renderVideo = async () => {
    if (!outDir || (!use16x9 && !use1x1 && !use9x16) || running) return;
    if (!isBatchMode && (!effectiveAudio || !hasSubtitles || effectivePhotos.length === 0)) return;

    setVideoField({
      videoRunning: true,
      videoStopping: false,
      videoStopRequested: false,
      videoProgress: { pct: 0, label: "กำลังเริ่มต้นเรนเดอร์…" },
    });

    let activeBatchLabel = "";
    const unlisten = await listen<string>("ambient-progress", (e) => {
      appendLog(`[Ambient] ${e.payload}`, "info");
      const parsed = parseAmbientProgressLine(e.payload);
      if (parsed) {
        setVideoField({
          videoProgress: {
            pct: parsed.pct,
            label: activeBatchLabel
              ? `${activeBatchLabel} · ${parsed.label}`
              : parsed.label,
          },
        });
      }
    });

    try {
      const buildJobs = () => {
        const jobs = [];
        if (use16x9) {
          jobs.push({
            mode: "long",
            layout: layouts16x9.join(","),
            theme: themes16x9.join(","),
            ...style16x9,
          });
        }
        if (use1x1) {
          jobs.push({
            mode: "short",
            layout: layouts1x1.join(","),
            theme: themes1x1.join(","),
            ...style1x1,
          });
        }
        if (use9x16) {
          jobs.push({
            mode: "vertical",
            layout: layouts9x16.join(","),
            theme: themes9x16.join(","),
            ...style9x16,
          });
        }
        return jobs;
      };

      if (isBatchMode) {
        let doneCount = 0;
        let errCount = 0;
        const jobs = buildJobs();

        const batchCreated: string[] = [];
        for (let i = 0; i < selectedBatch.length; i++) {
          if (useAppStore.getState().videoStopRequested) break;
          const cur = selectedBatch[i];
          const stem = fileStem(cur.path);
          const chosenPhoto = buildBatchPhotoList(
            cur.path,
            i,
            batchPhotoSingle,
            batchPhotoPool,
          );
          activeBatchLabel = `[${i + 1}/${selectedBatch.length}] ${cur.name}`;
          setVideoField({
            videoProgress: { pct: 0, label: activeBatchLabel },
          });

          try {
            const srtContent = await readTextFile(cur.srtPath);
            const res = await invoke<{ files: string[] }>("render_ambient_video", {
              pythonPath,
              mediaPath: cur.path,
              photoPath: chosenPhoto,
              srtContent,
              outDir,
              outName: stem,
              jobs,
              fontFamily: font,
              title: stem,
              speaker,
              fps,
              cycleSecs,
              encoder,
              introCard,
              introCue,
            });
            doneCount++;
            batchCreated.push(...res.files);
            appendLog(`[Batch Video] Done ${cur.name}`, "ok");
            if (notifySound && i < selectedBatch.length - 1) {
              playAlignNotificationSound(1);
            }
          } catch (e) {
            if (useAppStore.getState().videoStopRequested) break;
            errCount++;
            const msg = e instanceof Error ? e.message : String(e);
            appendLog(`[Batch Video] Failed ${cur.name}: ${msg}`, "err");
          }
        }

        if (!useAppStore.getState().videoStopRequested) {
          setVideoField({
            videoProgress: { pct: 100, label: "เสร็จทั้งหมด" },
          });
          if (notifySound && doneCount > 0) {
            playAlignNotificationSound(2);
          }
          if (batchCreated.length > 0) {
            setCompletedFiles(batchCreated);
          }
          toast.ok(t("batchVideo.finished", { done: doneCount, error: errCount }));
        } else {
          toast.ok(t("toolbar.stopping"));
        }
      } else {
        const srtContent = srtPath
          ? await readTextFile(srtPath)
          : blocksToSrt(blocks);

        const jobs = buildJobs();
        appendLog(
          `Rendering Ambient Video (${jobs.map((j) => j.mode).join(" + ")}, font=${font}, ${encoder})…`,
          "run",
        );
        const res = await invoke<{ files: string[] }>("render_ambient_video", {
          pythonPath,
          mediaPath: effectiveAudio,
          photoPath: effectivePhotos.join("|"),
          srtContent,
          outDir,
          outName: outName || fileStem(effectiveAudio),
          jobs,
          fontFamily: font,
          title,
          speaker,
          fps,
          cycleSecs,
          encoder,
          introCard,
          introCue,
        });
        setVideoField({
          videoProgress: { pct: 100, label: "เสร็จเรียบร้อย" },
        });
        if (notifySound) {
          playAlignNotificationSound(1);
        }
        appendLog(
          `Ambient video ready (${res.files.length} file(s)) in ${outDir}`,
          "ok",
        );
        if (res.files.length > 0) {
          setCompletedFiles(res.files);
        }
        toast.ok(t("toast.ambientDone", { count: res.files.length }));
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!useAppStore.getState().videoStopRequested) {
        appendLog(`Ambient video failed: ${msg}`, "err");
        toast.err(t("toast.ambientFailed", { error: msg }));
      }
    } finally {
      unlisten();
      setVideoField({
        videoRunning: false,
        videoStopping: false,
        videoStopRequested: false,
        videoProgress: null,
      });
    }
  };

  return (
    <div className="video-tab">
      <div className="video-topbar">
        <div className="video-topbar-files">
          <button
            type="button"
            className={!isBatchMode && (!effectiveAudio || !hasSubtitles) ? "needs-input" : ""}
            onClick={pickAudioAndSrt}
            disabled={running}
            title="เลือกไฟล์เสียงและไฟล์ .srt พร้อมกัน หรือเลือกทีละไฟล์ได้"
          >
            <FileAudio size={14} /> เลือกเสียง / .srt...
          </button>
          <span className={`muted step-file ${!isBatchMode && !effectiveAudio ? "missing-text" : ""}`}>
            {effectiveAudio
              ? effectiveAudio.split(/[\\/]/).pop()
              : t("ambient.noAudio")}
          </span>
          <span className="muted">•</span>
          <span className={`muted step-file ${!isBatchMode && !hasSubtitles ? "missing-text" : ""}`}>
            {srtPath
              ? srtPath.split(/[\\/]/).pop()
              : blocks.length > 0
                ? t("ambient.usingEditorSrt", { count: blocks.length })
                : t("ambient.noSrt")}
          </span>

          <button
            type="button"
            className={!hasPhotos ? "needs-input" : ""}
            onClick={pickPhoto}
            disabled={running}
          >
            <ImageIcon size={14} /> {t("ambient.pickPhoto")}
          </button>
          <button
            type="button"
            className={!hasPhotos ? "needs-input" : ""}
            onClick={pickPhotoFolder}
            disabled={running}
          >
            <FolderOpen size={14} /> ทั้งโฟลเดอร์รูป...
          </button>
          <span className={`muted step-file ${!hasPhotos ? "missing-text" : ""}`}>
            {effectivePhotos.length > 1
              ? `${effectivePhotos.length} รูป (รูปแรก: ${effectivePhotos[0].split(/[\\/]/).pop()})`
              : effectivePhotos.length === 1
                ? effectivePhotos[0].split(/[\\/]/).pop()
                : t("ambient.noPhoto")}
          </span>

          <button
            type="button"
            onClick={() => setShowBatchVideo(true)}
            disabled={running}
          >
            <FolderOpen size={14} /> {t("batchVideo.openBtn")}
          </button>
        </div>

        <div className="video-topbar-right">
          <span className="muted" style={{ fontSize: 11 }}>
            {t("ambient.dropHint")}
          </span>
        </div>
      </div>

      {missingItems.length > 0 && (
        <div className="video-missing-banner" role="status">
          <span>⚠️ ยังขาดข้อมูล: {missingItems.join(" • ")}</span>
        </div>
      )}

      {!isBatchMode && effectivePhotos.length > 1 && (
        <>
          <div className="video-photo-summary">
            <span className="video-photo-chip is-first">
              📌 รูปแรก: {effectivePhotos[0].split(/[\\/]/).pop()}
            </span>
            <button
              type="button"
              disabled={running}
              onClick={() => setShowPhotoList((v) => !v)}
            >
              {showPhotoList
                ? `ซ่อนรายการรูป (${effectivePhotos.length})`
                : `ดู/เปลี่ยนรูปแรก (${effectivePhotos.length} รูป)`}
            </button>
            <button
              type="button"
              disabled={running}
              onClick={() => {
                setPhotos([]);
                setShowPhotoList(false);
                setPhotoFilter("");
              }}
            >
              ล้างรูป
            </button>
          </div>
          {showPhotoList && (
            <div className="video-photo-drawer">
              {effectivePhotos.length > 6 && (
                <input
                  type="text"
                  value={photoFilter}
                  onChange={(e) => setPhotoFilter(e.target.value)}
                  placeholder="ค้นหาชื่อรูป..."
                  style={{ maxWidth: 260 }}
                />
              )}
              <div className="video-photo-chips">
                {effectivePhotos
                  .filter((p) => {
                    const q = photoFilter.trim().toLowerCase();
                    if (!q) return true;
                    return (p.split(/[\\/]/).pop() ?? p)
                      .toLowerCase()
                      .includes(q);
                  })
                  .map((p) => {
                    const idx = effectivePhotos.indexOf(p);
                    return (
                      <span
                        key={p}
                        className={`video-photo-chip ${idx === 0 ? "is-first" : ""}`}
                      >
                        <span>
                          {idx === 0 ? "📌 รูปแรก: " : `${idx + 1}. `}
                          {p.split(/[\\/]/).pop()}
                        </span>
                        {idx > 0 && (
                          <button
                            type="button"
                            disabled={running}
                            onClick={() =>
                              setPhotos([
                                p,
                                ...effectivePhotos.filter((x) => x !== p),
                              ])
                            }
                          >
                            ตั้งเป็นรูปแรก
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={running}
                          onClick={() =>
                            setPhotos(effectivePhotos.filter((x) => x !== p))
                          }
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
              </div>
            </div>
          )}
        </>
      )}

      {isBatchMode && (
        <div className="batch-align-unmatched" style={{ margin: "10px 14px 0" }}>
          <FolderOpen size={14} />
          <div style={{ flex: 1 }}>
            <strong>
              {t("batchVideo.queueBanner", { count: selectedBatch.length })}
            </strong>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={() => setShowBatchVideo(true)}
          >
            {t("batchVideo.editQueue")}
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() =>
              setVideoField({
                videoBatchItems: [],
                videoBatchPhotoSingle: "",
                videoBatchPhotoPool: [],
              })
            }
          >
            {t("batchVideo.clearQueue")}
          </button>
        </div>
      )}

      <div className="video-columns">
        <div className="video-col">
          <div className="ambient-step">
            <label className="step-title">{t("ambient.step3")}</label>
            <div className="ambient-checks">
              <label className="ambient-check-item">
                <input
                  type="checkbox"
                  checked={use16x9}
                  disabled={running}
                  onChange={(e) =>
                    setVideoField({ videoUse16x9: e.target.checked })
                  }
                />
                <span>16:9 (1920×1080 YouTube แนวนอน)</span>
              </label>
              <label className="ambient-check-item">
                <input
                  type="checkbox"
                  checked={use1x1}
                  disabled={running}
                  onChange={(e) =>
                    setVideoField({ videoUse1x1: e.target.checked })
                  }
                />
                <span>1:1 (1080×1080 Short / TikTok)</span>
              </label>
              <label className="ambient-check-item">
                <input
                  type="checkbox"
                  checked={use9x16}
                  disabled={running}
                  onChange={(e) =>
                    setVideoField({ videoUse9x16: e.target.checked })
                  }
                />
                <span>9:16 (1080×1920 TikTok / Shorts แนวตั้ง)</span>
              </label>
            </div>
          </div>

          {(use16x9 || use1x1 || use9x16) && (
            <div className="ambient-step">
              <label className="step-title">{t("ambient.step4")}</label>

              {use16x9 && (
                <AspectConfigCard
                  label="ตั้งค่าเฉพาะ 16:9 (แนวนอน)"
                  layoutsList={LAYOUTS_16X9}
                  selectedLayouts={layouts16x9}
                  onChangeLayouts={(next) =>
                    setVideoField({ videoLayouts16x9: next })
                  }
                  selectedThemes={themes16x9}
                  onChangeThemes={(next) =>
                    setVideoField({ videoThemes16x9: next })
                  }
                  style={style16x9}
                  defaultStyle={DEFAULT_LONG_STYLE}
                  onChangeStyle={(next) =>
                    setVideoField({ videoStyle16x9: next })
                  }
                  disabled={running}
                />
              )}

              {use1x1 && (
                <AspectConfigCard
                  label="ตั้งค่าเฉพาะ 1:1 (จัตุรัส)"
                  layoutsList={LAYOUTS_1X1}
                  selectedLayouts={layouts1x1}
                  onChangeLayouts={(next) =>
                    setVideoField({ videoLayouts1x1: next })
                  }
                  selectedThemes={themes1x1}
                  onChangeThemes={(next) =>
                    setVideoField({ videoThemes1x1: next })
                  }
                  style={style1x1}
                  defaultStyle={DEFAULT_SHORT_STYLE}
                  onChangeStyle={(next) =>
                    setVideoField({ videoStyle1x1: next })
                  }
                  disabled={running}
                />
              )}

              {use9x16 && (
                <AspectConfigCard
                  label="ตั้งค่าเฉพาะ 9:16 (แนวตั้ง TikTok / Shorts)"
                  layoutsList={LAYOUTS_9X16}
                  selectedLayouts={layouts9x16}
                  onChangeLayouts={(next) =>
                    setVideoField({ videoLayouts9x16: next })
                  }
                  selectedThemes={themes9x16}
                  onChangeThemes={(next) =>
                    setVideoField({ videoThemes9x16: next })
                  }
                  style={style9x16}
                  defaultStyle={DEFAULT_SHORT_STYLE}
                  onChangeStyle={(next) =>
                    setVideoField({ videoStyle9x16: next })
                  }
                  disabled={running}
                />
              )}

              {needsCycle && (
                <label className="step-inline">
                  <span>{t("ambient.cycleSecs")}</span>
                  <select
                    value={cycleSecs}
                    onChange={(e) =>
                      setVideoField({ videoCycleSecs: Number(e.target.value) })
                    }
                    disabled={running}
                  >
                    <option value={20}>20 วินาที</option>
                    <option value={30}>30 วินาที</option>
                    <option value={45}>45 วินาที</option>
                    <option value={60}>60 วินาที</option>
                    <option value={90}>90 วินาที</option>
                  </select>
                </label>
              )}
            </div>
          )}
        </div>

        <div className="video-col">
          <div className="ambient-step">
            <div className="ambient-subcard-head">
              <label className="step-title">{t("ambient.step5")}</label>
              <button
                type="button"
                disabled={running}
                onClick={() =>
                  setVideoField({
                    videoFont: "sarabun",
                    videoEncoder: "auto",
                    videoFps: 30,
                    videoTitle: effectiveAudio ? fileStem(effectiveAudio) : "",
                    videoOutName: effectiveAudio ? fileStem(effectiveAudio) : "",
                    videoSpeaker: "",
                  })
                }
              >
                <RotateCcw size={12} /> {t("ambient.resetStyle")}
              </button>
            </div>

            <label className="step-inline">
              <span>{t("ambient.fontLabel")}</span>
              <select
                value={font}
                onChange={(e) =>
                  setVideoField({ videoFont: e.target.value as AmbientFontId })
                }
                disabled={running}
              >
                <option value="sarabun">
                  Sarabun (อ่านง่าย สบายตา — ค่าตั้งต้น)
                </option>
                <option value="ibm-plex">
                  IBM Plex Sans Thai (ทันสมัย คมชัด)
                </option>
              </select>
            </label>

            <select
              value={encoder}
              onChange={(e) =>
                setVideoField({
                  videoEncoder: e.target.value as "auto" | "nvenc" | "cpu",
                })
              }
              disabled={running}
            >
              <option value="auto">{t("ambient.encAuto")}</option>
              <option value="nvenc">{t("ambient.encNvenc")}</option>
              <option value="cpu">{t("ambient.encCpu")}</option>
            </select>

            <input
              type="text"
              value={title}
              onChange={(e) => setVideoField({ videoTitle: e.target.value })}
              placeholder={t("ambient.titleField")}
              disabled={running}
            />
            <input
              type="text"
              value={speaker}
              onChange={(e) => setVideoField({ videoSpeaker: e.target.value })}
              placeholder={t("ambient.speakerField")}
              disabled={running}
            />
            <div className="ambient-checks-row">
              <label className="ambient-check-item">
                <input
                  type="checkbox"
                  checked={introCard}
                  disabled={running}
                  onChange={(e) =>
                    setVideoField({ videoIntroCard: e.target.checked })
                  }
                />
                <span>แสดงการ์ดชื่อเรื่องใหญ่ก่อนเข้าเนื้อหา</span>
              </label>
              {introCard && (
                <label className="ambient-check-item">
                  <span className="muted">Transition เมื่อถึง</span>
                  <select
                    value={introCue}
                    disabled={running}
                    onChange={(e) =>
                      setVideoField({
                        videoIntroCue: Number(e.target.value) as 1 | 2 | 3,
                      })
                    }
                  >
                    <option value={1}>ประโยคที่ 1</option>
                    <option value={2}>ประโยคที่ 2</option>
                    <option value={3}>ประโยคที่ 3</option>
                  </select>
                </label>
              )}
            </div>
          </div>

          <div className="ambient-step">
            <label className="step-title">{t("ambient.saveStep")}</label>
            <div className="step-row">
              <button
                type="button"
                className={!outDir.trim() ? "needs-input" : ""}
                onClick={pickOutDir}
                disabled={running}
              >
                <FolderOpen size={14} /> {t("ambient.pickOutDir")}
              </button>
              <span className={`muted step-file ${!outDir.trim() ? "missing-text" : ""}`}>
                {outDir || t("ambient.noOutDir")}
              </span>
            </div>
            <label className="style-ctrl">
              <span>{t("ambient.outNameLabel")}</span>
              <input
                type="text"
                value={outName}
                onChange={(e) => setVideoField({ videoOutName: e.target.value })}
                placeholder="filename"
                disabled={running}
              />
            </label>
            <label className="ambient-check-item">
              <input
                type="checkbox"
                checked={notifySound}
                disabled={running}
                onChange={(e) =>
                  setVideoField({ videoNotifySound: e.target.checked })
                }
              />
              <span>{t("align.notifySound")}</span>
            </label>

            <div className="step-row">
              {running ? (
                <button
                  className="danger"
                  disabled={stopping}
                  onClick={stopRender}
                >
                  <Square size={13} />{" "}
                  {stopping ? t("toolbar.stopping") : t("toolbar.stop")}
                </button>
              ) : (
                <button
                  className="primary"
                  onClick={renderVideo}
                  disabled={
                    !outDir ||
                    (!use16x9 && !use1x1 && !use9x16) ||
                    (!isBatchMode && (!effectiveAudio || !hasSubtitles || effectivePhotos.length === 0))
                  }
                >
                  <Film size={14} />{" "}
                  {isBatchMode
                    ? t("batchVideo.run", { count: selectedBatch.length })
                    : t("ambient.renderBtn")}
                </button>
              )}
            </div>

            {running && progress && (
              <div className="pct-progress-wrap">
                <div className="pct-progress-bar">
                  <div
                    className="pct-progress-fill"
                    style={{ width: `${progress.pct}%` }}
                  />
                </div>
                <span className="pct-progress-text">
                  {progress.pct}% · {progress.label}
                </span>
              </div>
            )}
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowTech((v) => !v)}
              disabled={running}
            >
              {showTech ? (
                <ChevronDown size={13} />
              ) : (
                <ChevronRight size={13} />
              )}
              {t("ambient.techCheck")}
            </button>
            {showTech && (
              <div className="align-check-row" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  onClick={checkEnv}
                  disabled={running || checking}
                >
                  {checking ? <Loader2 size={14} className="spin" /> : null}
                  {checking ? t("align.checking") : t("ambient.check")}
                </button>
                {checkMsg && (
                  <span className={checkMsg.ok ? "form-ok" : "form-error"}>
                    {checkMsg.ok ? (
                      <CheckCircle2 size={13} />
                    ) : (
                      <XCircle size={13} />
                    )}{" "}
                    {checkMsg.text}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {showBatchVideo && (
        <BatchVideoDialog onClose={() => setShowBatchVideo(false)} />
      )}

      {completedFiles.length > 0 && (
        <div className="modal-backdrop" onClick={() => setCompletedFiles([])}>
          <div className="modal modal-narrow" onClick={(e) => e.stopPropagation()}>
            <h2>
              <CheckCircle2 size={18} style={{ color: "var(--ok)" }} />{" "}
              สร้างวิดีโอเสร็จเรียบร้อยแล้ว!
            </h2>
            <p style={{ margin: "6px 0 12px" }}>
              ต้องการเปิดดูไฟล์วิดีโอที่สร้างเสร็จเลยไหม?
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 240, overflowY: "auto" }}>
              {completedFiles.map((file) => (
                <div
                  key={file}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: "1px solid var(--border)",
                    background: "var(--bg-raised)",
                  }}
                >
                  <span style={{ flex: 1, fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={file}>
                    {file.split(/[\\/]/).pop()}
                  </span>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => void openSystemPath(file)}
                  >
                    ▶ เปิดดูไฟล์
                  </button>
                  <button
                    type="button"
                    onClick={() => void revealItemInDir(file)}
                  >
                    <FolderOpen size={13} /> โฟลเดอร์
                  </button>
                </div>
              ))}
            </div>
            <div className="modal-actions" style={{ marginTop: 14 }}>
              <span className="spacer" />
              <button type="button" onClick={() => setCompletedFiles([])}>
                ปิด
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
