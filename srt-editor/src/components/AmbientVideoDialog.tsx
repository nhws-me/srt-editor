import { useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { CheckCircle2, Film, Image as ImageIcon, Loader2, X, XCircle } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { toast } from "../state/toasts";
import { blocksToSrt } from "../lib/srt/generate";

const AMBIENT_THEMES = [
  { id: "auto", label: "Auto (from photo)" },
  { id: "random", label: "Random (from 14 themes)" },
  { id: "amber", label: "amber — อำพันอบอุ่น" },
  { id: "midnight", label: "midnight — รัตติกาลสงบ" },
  { id: "jade", label: "jade — หยกพนา" },
  { id: "lotus", label: "lotus — กลีบบัว" },
  { id: "saffron", label: "saffron — ทองสุวรรณ" },
  { id: "royal-indigo", label: "royal-indigo — ม่วงดอกบัว" },
  { id: "deep-teal", label: "deep-teal — ครามมหรรณพ" },
  { id: "sandalwood", label: "sandalwood — ไม้จันทน์หอม" },
  { id: "dawn-rose", label: "dawn-rose — อรุณรุ่ง" },
  { id: "deep-emerald", label: "deep-emerald — มรกตเข้ม" },
  { id: "sapphire-dusk", label: "sapphire-dusk — น้ำเงินไพลิน" },
  { id: "garnet-glow", label: "garnet-glow — พลอยโกเมน" },
  { id: "misty-slate", label: "misty-slate — หมอกขุนเขา" },
  { id: "roasted-espresso", label: "roasted-espresso — กาแฟคั่วเข้ม" },
];

export function AmbientVideoDialog({ onClose }: { onClose: () => void }) {
  const mediaPath = useAppStore((s) => s.mediaPath);
  const blocks = useAppStore((s) => s.blocks);
  const pythonPath = useAppStore((s) => s.settings.alignment.pythonPath);
  const appendLog = useAppStore((s) => s.appendLog);
  const t = useT();

  const [photoPath, setPhotoPath] = useState("");
  const [mode, setMode] = useState<"long" | "short" | "both">("both");
  const [layout, setLayout] = useState("blend");
  const [theme, setTheme] = useState("auto");
  const [title, setTitle] = useState("");
  const [speaker, setSpeaker] = useState("");
  const [fps, setFps] = useState(30);
  const [running, setRunning] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  const pickPhoto = async () => {
    const picked = await openDialog({
      multiple: false,
      filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] }],
    });
    if (typeof picked === "string") setPhotoPath(picked);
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

  const renderVideo = async () => {
    if (!mediaPath || blocks.length === 0 || !photoPath || running) return;
    const outDir = await openDialog({ directory: true, multiple: false });
    if (typeof outDir !== "string") return;

    setRunning(true);
    const unlisten = await listen<string>("ambient-progress", (e) => {
      appendLog(`[Ambient] ${e.payload}`, "info");
    });

    try {
      const srtContent = blocksToSrt(blocks);
      appendLog(
        `Rendering Ambient Lyrics Video (${mode}, ${layout}, ${theme})…`,
        "run",
      );
      const res = await invoke<{ files: string[] }>("render_ambient_video", {
        pythonPath,
        mediaPath,
        photoPath,
        srtContent,
        outDir,
        mode,
        layout,
        theme,
        title,
        speaker,
        fps,
      });
      appendLog(
        `Ambient video ready (${res.files.length} file(s)) in ${outDir}`,
        "ok",
      );
      toast.ok(t("toast.ambientDone", { count: res.files.length }));
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      appendLog(`Ambient video failed: ${msg}`, "err");
      toast.err(t("toast.ambientFailed", { error: msg }));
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
        className="modal modal-wide align-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h2>
            <Film size={16} /> {t("ambient.title")}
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

        <p className="muted align-sub">{t("ambient.subtitle")}</p>

        <div className="align-top-row">
          <button onClick={pickPhoto} disabled={running}>
            <ImageIcon size={14} /> {t("ambient.pickPhoto")}
          </button>
          <span className="muted" style={{ fontSize: 12 }}>
            {photoPath ? photoPath.split(/[\\/]/).pop() : t("ambient.noPhoto")}
          </span>
        </div>

        <div className="align-grid">
          <label>
            <span>{t("ambient.mode")}</span>
            <select
              value={mode}
              onChange={(e) =>
                setMode(e.target.value as "long" | "short" | "both")
              }
              disabled={running}
            >
              <option value="both">{t("ambient.modeBoth")}</option>
              <option value="long">16:9 (1920x1080 YouTube)</option>
              <option value="short">1:1 (1080x1080 Short / TikTok)</option>
            </select>
          </label>

          <label>
            <span>{t("ambient.layout")}</span>
            <select
              value={layout}
              onChange={(e) => setLayout(e.target.value)}
              disabled={running}
            >
              <option value="blend">blend (ภาพขอบฟุ้งกลืนฉากหลัง)</option>
              <option value="card">card (การ์ดขอบมนมีเงา อัตโนมัติ)</option>
              <option value="card-left">card-left (การ์ดซ้าย 16:9)</option>
              <option value="card-right">card-right (การ์ดขวา 16:9)</option>
              <option value="card-top">card-top (การ์ดใหญ่บน 1:1)</option>
              <option value="mini-top">mini-top (การ์ดเล็กบน 1:1)</option>
            </select>
          </label>

          <label>
            <span>{t("ambient.theme")}</span>
            <select
              value={theme}
              onChange={(e) => setTheme(e.target.value)}
              disabled={running}
            >
              {AMBIENT_THEMES.map((th) => (
                <option key={th.id} value={th.id}>
                  {th.label}
                </option>
              ))}
            </select>
          </label>

          <label>
            <span>FPS</span>
            <select
              value={fps}
              onChange={(e) => setFps(Number(e.target.value))}
              disabled={running}
            >
              <option value={24}>24 fps</option>
              <option value={30}>30 fps</option>
              <option value={60}>60 fps</option>
            </select>
          </label>

          <label>
            <span>{t("ambient.titleField")}</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="(optional, card layouts)"
              disabled={running}
            />
          </label>

          <label>
            <span>{t("ambient.speakerField")}</span>
            <input
              type="text"
              value={speaker}
              onChange={(e) => setSpeaker(e.target.value)}
              placeholder="(optional, card layouts)"
              disabled={running}
            />
          </label>
        </div>

        <div className="align-check-row">
          <button onClick={checkEnv} disabled={running || checking}>
            {checking ? <Loader2 size={14} className="spin" /> : null}
            {checking ? t("align.checking") : t("ambient.check")}
          </button>
          {checkMsg && (
            <span className={checkMsg.ok ? "form-ok" : "form-error"}>
              {checkMsg.ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />}{" "}
              {checkMsg.text}
            </span>
          )}
        </div>

        <footer className="modal-actions">
          <button onClick={onClose} disabled={running}>
            {t("align.close")}
          </button>
          <button
            className="primary"
            onClick={renderVideo}
            disabled={!mediaPath || blocks.length === 0 || !photoPath || running}
          >
            {running ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <Film size={14} />
            )}
            {running ? t("ambient.rendering") : t("ambient.render")}
          </button>
        </footer>
      </div>
    </div>
  );
}
