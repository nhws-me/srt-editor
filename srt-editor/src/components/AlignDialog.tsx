import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { CheckCircle2, FileText, Loader2, Play, X, XCircle } from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { toast } from "../state/toasts";
import { readTextFile } from "../lib/audio/tauri";
import { parseTranscriptLines } from "../lib/align/align";
import { checkFasterWhisper } from "../lib/align/client";
import type {
  AlignBackend,
  AlignComputeType,
  AlignDevice,
  AlignmentSettings,
} from "../lib/align/types";
import { runForcedAlignment } from "../lib/pipeline/align";

export function AlignDialog({ onClose }: { onClose: () => void }) {
  const mediaPath = useAppStore((s) => s.mediaPath);
  const settings = useAppStore((s) => s.settings);
  const saveSettings = useAppStore((s) => s.saveSettings);
  const setBlocks = useAppStore((s) => s.setBlocks);
  const setGenerating = useAppStore((s) => s.setGenerating);
  const appendLog = useAppStore((s) => s.appendLog);
  const t = useT();

  const [transcript, setTranscript] = useState("");
  const [alignSettings, setAlignSettings] = useState<AlignmentSettings>(
    settings.alignment,
  );
  const [running, setRunning] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  const linesCount = parseTranscriptLines(transcript).length;

  const updateAlign = (patch: Partial<AlignmentSettings>) => {
    setAlignSettings((prev) => ({ ...prev, ...patch }));
  };

  const importTxt = async () => {
    const picked = await openDialog({
      multiple: false,
      filters: [{ name: "Text transcript", extensions: ["txt"] }],
    });
    if (typeof picked !== "string") return;
    try {
      const content = await readTextFile(picked);
      setTranscript(content);
      appendLog(`Loaded transcript from ${picked}`, "ok");
    } catch (e) {
      toast.err(e instanceof Error ? e.message : String(e));
    }
  };

  const checkEnv = async () => {
    setChecking(true);
    setCheckMsg(null);
    try {
      if (alignSettings.backend === "faster-whisper") {
        const res = await checkFasterWhisper(alignSettings.pythonPath);
        setCheckMsg({
          ok: res.ok,
          text: res.ok
            ? `${res.detail}${res.cuda ? " (CUDA GPU ready)" : " (CPU mode)"}`
            : res.detail,
        });
      } else {
        const base = alignSettings.endpointUrl.trim().replace(/\/+$/, "");
        const res = await fetch(`${base}/models`).catch(() => null);
        setCheckMsg(
          res && res.ok
            ? { ok: true, text: `Endpoint reachable (${res.status})` }
            : { ok: false, text: `Cannot reach ${base}/models` },
        );
      }
    } catch (e) {
      setCheckMsg({
        ok: false,
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setChecking(false);
    }
  };

  const runAlign = async () => {
    if (!mediaPath || running || linesCount === 0) return;
    setRunning(true);
    setGenerating(true);
    try {
      await saveSettings({ ...settings, alignment: alignSettings });
      const blocks = await runForcedAlignment(
        mediaPath,
        transcript,
        alignSettings,
        { log: appendLog },
      );
      setBlocks(blocks);
      toast.ok(t("toast.alignDone", { count: blocks.length }));
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      appendLog(`Alignment failed: ${msg}`, "err");
      toast.err(t("toast.alignFailed", { error: msg }));
    } finally {
      setRunning(false);
      setGenerating(false);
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
            <FileText size={16} /> {t("align.title")}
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

        <p className="muted align-sub">{t("align.subtitle")}</p>

        <div className="align-top-row">
          <button onClick={importTxt} disabled={running}>
            <FileText size={14} /> {t("align.importTxt")}
          </button>
          <span className="muted">
            {t("align.linesCount", { count: linesCount })}
          </span>
        </div>

        <textarea
          className="align-textarea"
          rows={8}
          value={transcript}
          onChange={(e) => setTranscript(e.target.value)}
          placeholder={t("align.transcriptPlaceholder")}
          disabled={running}
        />

        <div className="align-grid">
          <label>
            <span>{t("align.backend")}</span>
            <select
              value={alignSettings.backend}
              onChange={(e) =>
                updateAlign({ backend: e.target.value as AlignBackend })
              }
              disabled={running}
            >
              <option value="faster-whisper">
                {t("align.backendFasterWhisper")}
              </option>
              <option value="whisper-http">{t("align.backendHttp")}</option>
            </select>
          </label>

          <label>
            <span>{t("align.model")}</span>
            <input
              type="text"
              value={alignSettings.model}
              onChange={(e) => updateAlign({ model: e.target.value })}
              placeholder="base / small / large-v3-turbo"
              disabled={running}
            />
          </label>

          {alignSettings.backend === "faster-whisper" ? (
            <>
              <label>
                <span>{t("align.pythonPath")}</span>
                <input
                  type="text"
                  value={alignSettings.pythonPath}
                  onChange={(e) => updateAlign({ pythonPath: e.target.value })}
                  disabled={running}
                />
              </label>

              <label>
                <span>{t("align.device")}</span>
                <select
                  value={alignSettings.device}
                  onChange={(e) =>
                    updateAlign({ device: e.target.value as AlignDevice })
                  }
                  disabled={running}
                >
                  <option value="auto">auto</option>
                  <option value="cuda">cuda (GPU)</option>
                  <option value="cpu">cpu</option>
                </select>
              </label>

              <label>
                <span>{t("align.computeType")}</span>
                <select
                  value={alignSettings.computeType}
                  onChange={(e) =>
                    updateAlign({
                      computeType: e.target.value as AlignComputeType,
                    })
                  }
                  disabled={running}
                >
                  <option value="auto">auto</option>
                  <option value="float16">float16</option>
                  <option value="int8_float16">int8_float16</option>
                  <option value="int8">int8</option>
                </select>
              </label>

              <label>
                <span>{t("align.batchSize")}</span>
                <select
                  value={alignSettings.batchSize ?? 8}
                  onChange={(e) =>
                    updateAlign({ batchSize: Number(e.target.value) })
                  }
                  disabled={running}
                >
                  <option value={1}>1 (VRAM low / sequential)</option>
                  <option value={4}>4 (8GB float16)</option>
                  <option value={8}>8 (8GB int8_float16 fast)</option>
                  <option value={16}>16 (16GB GPU max speed)</option>
                </select>
              </label>
            </>
          ) : (
            <label className="align-span-2">
              <span>{t("align.endpointUrl")}</span>
              <input
                type="text"
                value={alignSettings.endpointUrl}
                onChange={(e) => updateAlign({ endpointUrl: e.target.value })}
                placeholder="http://localhost:8000/v1"
                disabled={running}
              />
            </label>
          )}

          <label>
            <span>{t("align.language")}</span>
            <input
              type="text"
              value={alignSettings.language}
              onChange={(e) => updateAlign({ language: e.target.value })}
              placeholder={t("align.languagePlaceholder")}
              disabled={running}
            />
          </label>
        </div>

        <div className="align-check-row">
          <button onClick={checkEnv} disabled={running || checking}>
            {checking ? <Loader2 size={14} className="spin" /> : null}
            {checking ? t("align.checking") : t("align.check")}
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
            onClick={runAlign}
            disabled={!mediaPath || running || linesCount === 0}
          >
            {running ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <Play size={14} />
            )}
            {running ? t("align.running") : t("align.run")}
          </button>
        </footer>
      </div>
    </div>
  );
}
