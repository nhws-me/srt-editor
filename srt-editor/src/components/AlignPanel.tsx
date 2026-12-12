import { useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  KeyRound,
  Loader2,
  Play,
  Square,
  XCircle,
} from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { toast } from "../state/toasts";
import { readTextFile, saveTextFile } from "../lib/audio/tauri";
import { blocksToSrt } from "../lib/srt/generate";
import { parseTranscriptLines } from "../lib/align/align";
import {
  applyGlossaryReplacements,
  parseGlossary,
} from "../lib/align/glossary";
import { cancelAlignment, checkFasterWhisper } from "../lib/align/client";
import { playAlignNotificationSound } from "../lib/align/notify";
import {
  GPU_PROFILES,
  matchGpuProfile,
  type AlignBackend,
  type AlignmentSettings,
} from "../lib/align/types";
import { runForcedAlignment } from "../lib/pipeline/align";
import { generateBlocks } from "../lib/pipeline/generate";

export function AlignPanel() {
  const mediaPath = useAppStore((s) => s.mediaPath);
  const settings = useAppStore((s) => s.settings);
  const saveSettings = useAppStore((s) => s.saveSettings);
  const setBlocks = useAppStore((s) => s.setBlocks);
  const setSubtitlePath = useAppStore((s) => s.setSubtitlePath);
  const setGenerating = useAppStore((s) => s.setGenerating);
  const appendLog = useAppStore((s) => s.appendLog);
  const transcript = useAppStore((s) => s.alignTranscript);
  const setTranscript = useAppStore((s) => s.setAlignTranscript);
  const running = useAppStore((s) => s.alignRunning);
  const setRunning = useAppStore((s) => s.setAlignRunning);
  const progress = useAppStore((s) => s.alignProgress);
  const setProgress = useAppStore((s) => s.setAlignProgress);
  const batchAlignItems = useAppStore((s) => s.batchAlignItems);
  const batchAlignRunning = useAppStore((s) => s.batchAlignRunning);
  const setBatchField = useAppStore((s) => s.setBatchField);
  const t = useT();

  const [expanded, setExpanded] = useState(true);
  const [showGlossary, setShowGlossary] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [savedSrtModalPath, setSavedSrtModalPath] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<"align" | "api" | "batchAlign" | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const apiStopRef = useRef(false);
  const batchAlignStopRef = useRef(false);
  const [alignSettings, setAlignSettings] = useState<AlignmentSettings>(
    settings.alignment,
  );
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  const maxChars = alignSettings.maxCharsPerCue ?? 70;
  const linesCount = parseTranscriptLines(transcript, maxChars).length;
  const currentProfile = matchGpuProfile(alignSettings);
  const batchPendingCount = batchAlignItems.filter(
    (item) => item.status === "pending",
  ).length;

  const updateAlign = (patch: Partial<AlignmentSettings>) => {
    setAlignSettings((prev) => ({ ...prev, ...patch }));
  };

  const applyGlossaryNow = () => {
    const { rules } = parseGlossary(alignSettings.glossary ?? "");
    if (rules.length === 0 || !transcript) return;
    const fixed = applyGlossaryReplacements(transcript, rules);
    setTranscript(fixed);
    toast.ok(t("align.glossaryApplied"));
  };

  const selectGpuProfile = (profileId: string) => {
    const p = GPU_PROFILES.find((x) => x.id === profileId);
    if (!p) return;
    updateAlign({
      device: p.device,
      computeType: p.computeType,
      batchSize: p.batchSize,
    });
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
            ? `${res.detail}${res.cuda ? " (พร้อมใช้การ์ดจอ NVIDIA GPU)" : " (โหมด CPU)"}`
            : res.detail,
        });
      } else {
        const base = alignSettings.endpointUrl.trim().replace(/\/+$/, "");
        const res = await fetch(`${base}/models`).catch(() => null);
        setCheckMsg(
          res && res.ok
            ? { ok: true, text: `เชื่อมต่อเซิร์ฟเวอร์สำเร็จ (${res.status})` }
            : { ok: false, text: `ติดต่อ ${base}/models ไม่ได้` },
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
    setActiveRun("align");
    setRunning(true);
    setGenerating(true);
    setProgress({ pct: 0, label: "กำลังเริ่มต้น…" });
    try {
      await saveSettings({ ...settings, alignment: alignSettings });
      const blocks = await runForcedAlignment(
        mediaPath,
        transcript,
        alignSettings,
        {
          log: appendLog,
          onProgress: (p) => setProgress(p),
        },
      );
      setBlocks(blocks);
      const autoSrtPath = mediaPath.replace(/\.[^.\\/]+$/, "") + ".srt";
      try {
        await saveTextFile(autoSrtPath, blocksToSrt(blocks));
        setSubtitlePath(autoSrtPath);
        appendLog(`Auto-saved ${autoSrtPath} (${blocks.length} blocks)`, "ok");
        setSavedSrtModalPath(autoSrtPath);
      } catch (saveErr) {
        const saveMsg = saveErr instanceof Error ? saveErr.message : String(saveErr);
        appendLog(`Auto-save .srt failed: ${saveMsg}`, "err");
      }
      if (alignSettings.notifySound ?? true) {
        playAlignNotificationSound();
      }
      toast.ok(t("toast.alignDone", { count: blocks.length }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("Stopped by user")) {
        appendLog(t("align.stopped"), "info");
      } else {
        appendLog(`Alignment failed: ${msg}`, "err");
        toast.err(t("toast.alignFailed", { error: msg }));
      }
    } finally {
      setActiveRun(null);
      setRunning(false);
      setGenerating(false);
      setProgress(null);
    }
  };

  const runBatchAlign = async () => {
    const targets = batchAlignItems.filter(
      (item) => item.selected && item.hasTxt,
    );
    if (targets.length === 0 || running || batchAlignRunning) return;

    batchAlignStopRef.current = false;
    setActiveRun("batchAlign");
    setRunning(true);
    setGenerating(true);
    setBatchField({ batchAlignRunning: true, batchAlignStopping: false });
    let doneCount = 0;
    let errorCount = 0;

    for (let i = 0; i < batchAlignItems.length; i++) {
      if (batchAlignStopRef.current) break;
      const item = batchAlignItems[i];
      if (!item.selected || !item.hasTxt) continue;

      doneCount > 0
        ? setProgress({
            pct: Math.round((doneCount / targets.length) * 100),
            label: `กำลังจัดเวลาทั้งโฟลเดอร์ ${doneCount}/${targets.length}: ${item.name}`,
          })
        : setProgress({
            pct: 0,
            label: `กำลังจัดเวลาทั้งโฟลเดอร์ 0/${targets.length}: ${item.name}`,
          });

      setBatchField({
        batchAlignItems: batchAlignItems.map((it, idx) =>
          idx === i
            ? { ...it, status: "running", pct: 0, error: undefined }
            : it,
        ),
      });

      appendLog(
        `กำลังจัดเวลาทั้งโฟลเดอร์ ${doneCount + 1}/${targets.length}: ${item.name}`,
        "run",
      );

      try {
        const transcriptText = await readTextFile(item.txtPath);
        const blocks = await runForcedAlignment(
          item.path,
          transcriptText,
          alignSettings,
          {
            log: (msg, status) =>
              appendLog(`[Batch ${item.name}] ${msg}`, status),
            onProgress: (p) => {
              setProgress({
                pct: p.pct,
                label: `กำลังจัดเวลาทั้งโฟลเดอร์ ${doneCount}/${targets.length}: ${item.name} (${p.pct}%)`,
              });
            },
          },
        );
        await saveTextFile(item.srtPath, blocksToSrt(blocks));
        doneCount++;
        setBatchField({
          batchAlignItems: batchAlignItems.map((it, idx) =>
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
        });
        setProgress({
          pct: Math.round((doneCount / targets.length) * 100),
          label: `กำลังจัดเวลาทั้งโฟลเดอร์ ${doneCount}/${targets.length}: ${item.name}`,
        });
        appendLog(
          `[Batch ${doneCount}/${targets.length}] Saved ${item.srtPath} (${blocks.length} blocks)`,
          "ok",
        );
      } catch (e) {
        errorCount++;
        const msg = e instanceof Error ? e.message : String(e);
        setBatchField({
          batchAlignItems: batchAlignItems.map((it, idx) =>
            idx === i
              ? { ...it, status: "error", error: msg, pct: 0 }
              : it,
          ),
        });
        appendLog(
          `[Batch ${doneCount + errorCount}/${targets.length}] Failed ${item.name}: ${msg}`,
          "err",
        );
      }
    }

    setActiveRun(null);
    setRunning(false);
    setGenerating(false);
    setProgress(null);
    setBatchField({ batchAlignRunning: false, batchAlignStopping: false });
    appendLog(
      `Batch alignment finished: ${doneCount}/${targets.length} done, ${errorCount} failed`,
      errorCount > 0 ? "err" : "ok",
    );
  };

  const runApiTranscription = async () => {
    if (!mediaPath || running) return;
    if (
      settings.transcription.provider !== "acp" &&
      settings.transcription.apiKey.trim() === ""
    ) {
      setShowApiKey(true);
      toast.err(t("align.enterApiKey"));
      return;
    }
    apiStopRef.current = false;
    setActiveRun("api");
    setRunning(true);
    setGenerating(true);
    setProgress({ pct: 0, label: t("align.transcribing") });
    try {
      const blocks = await generateBlocks(mediaPath, settings, {
        log: appendLog,
        progress: (done, total) =>
          setProgress({
            pct: total > 0 ? Math.round((done / total) * 100) : 0,
            label: `${t("align.transcribing")} ${done}/${total}`,
          }),
        shouldStop: () => apiStopRef.current,
      });
      if (apiStopRef.current) {
        appendLog(t("align.stopped"), "info");
        return;
      }
      setBlocks(blocks);
      const autoSrtPath = mediaPath.replace(/\.[^.\\/]+$/, "") + ".srt";
      try {
        await saveTextFile(autoSrtPath, blocksToSrt(blocks));
        setSubtitlePath(autoSrtPath);
        appendLog(`Auto-saved ${autoSrtPath} (${blocks.length} blocks)`, "ok");
        setSavedSrtModalPath(autoSrtPath);
      } catch (saveErr) {
        const saveMsg =
          saveErr instanceof Error ? saveErr.message : String(saveErr);
        appendLog(`Auto-save .srt failed: ${saveMsg}`, "err");
      }
      toast.ok(t("toast.alignDone", { count: blocks.length }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (apiStopRef.current || msg.includes("Stopped by user")) {
        appendLog(t("align.stopped"), "info");
      } else {
        appendLog(`API transcription failed: ${msg}`, "err");
        toast.err(t("toast.transcribeFailed", { error: msg }));
      }
    } finally {
      setActiveRun(null);
      setRunning(false);
      setGenerating(false);
      setProgress(null);
    }
  };

  const stopRun = async () => {
    if (activeRun === "api") {
      apiStopRef.current = true;
      appendLog(t("align.stopRequested"), "info");
      return;
    }
    if (activeRun === "batchAlign") {
      batchAlignStopRef.current = true;
      setBatchField({ batchAlignStopping: true });
      try {
        await cancelAlignment();
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        appendLog(`Could not stop batch alignment: ${message}`, "err");
      }
      appendLog(t("align.stopRequested"), "info");
      return;
    }
    if (activeRun === "align") {
      try {
        await cancelAlignment();
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        appendLog(`Could not stop alignment: ${message}`, "err");
        toast.err(message);
      }
    }
  };

  return (
    <section className="align-panel">
      <div className="align-panel-head">
        <button
          className="align-collapse-btn"
          onClick={() => setExpanded((v) => !v)}
          type="button"
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <FileText size={14} />
          <strong>{t("align.panelTitle")}</strong>
          <span className="muted" style={{ fontWeight: 400 }}>
            ({t("align.linesCount", { count: linesCount })})
          </span>
        </button>

      </div>

      {expanded && (
        <div className="align-panel-body">
          <div className="align-simple-row">
            <label className="align-profile-label">
              <span>{t("align.gpuProfile")}</span>
              <select
                value={currentProfile}
                onChange={(e) => selectGpuProfile(e.target.value)}
                disabled={running}
              >
                <option value="gpu16">{t("align.profileGpu16")}</option>
                <option value="gpu8fast">{t("align.profileGpu8Fast")}</option>
                <option value="cpu">{t("align.profileCpu")}</option>
              </select>
            </label>

            <div className="align-model-badge muted">
              <span>
                {t("align.activeSummary", {
                  model: alignSettings.model,
                  lang: alignSettings.language || "auto",
                })}
              </span>
            </div>
          </div>

          <div className="align-panel-footer">
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={(alignSettings.maxCharsPerCue ?? 70) > 0}
                onChange={(e) =>
                  updateAlign({ maxCharsPerCue: e.target.checked ? 70 : 0 })
                }
                disabled={running}
              />
              {t("align.autoSplit")}
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={alignSettings.notifySound ?? true}
                onChange={(e) => {
                  const next = { ...alignSettings, notifySound: e.target.checked };
                  setAlignSettings(next);
                  void saveSettings({ ...settings, alignment: next });
                }}
                disabled={running}
              />
              {t("align.notifySound")}
            </label>
            <button
              type="button"
              onClick={() => setShowGlossary((v) => !v)}
              disabled={running}
            >
              {showGlossary ? (
                <ChevronDown size={13} />
              ) : (
                <ChevronRight size={13} />
              )}
              {t("align.glossaryBtn")}
            </button>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              disabled={running}
            >
              {showAdvanced ? (
                <ChevronDown size={13} />
              ) : (
                <ChevronRight size={13} />
              )}
              {t("align.advanced")}
            </button>
            <button
              type="button"
              onClick={checkEnv}
              disabled={running || checking}
            >
              {checking ? <Loader2 size={13} className="spin" /> : null}
              {checking ? t("align.checking") : t("align.check")}
            </button>
            <span className="spacer" />
            <button
              type="button"
              className={activeRun === "align" || activeRun === "batchAlign" ? "danger" : "primary"}
              onClick={
                activeRun === "batchAlign"
                  ? stopRun
                  : batchPendingCount > 0
                  ? () => void runBatchAlign()
                  : activeRun === "align"
                    ? stopRun
                    : runAlign
              }
              disabled={
                batchAlignRunning && activeRun !== "batchAlign" ||
                activeRun === "api" ||
                (!mediaPath &&
                  batchPendingCount === 0 &&
                  activeRun !== "align") ||
                (batchPendingCount === 0 &&
                  activeRun !== "align" &&
                  linesCount === 0)
              }
            >
              {activeRun === "align" || activeRun === "batchAlign" ? (
                <Square size={13} />
              ) : running ? (
                <Loader2 size={14} className="spin" />
              ) : (
                <Play size={14} />
              )}
              {activeRun === "align" || activeRun === "batchAlign"
                ? t("toolbar.stop")
                : running
                  ? `${t("align.running")} ${progress ? `${progress.pct}%` : ""}`
                  : t("align.run")}
            </button>
            <button
              type="button"
              className={activeRun === "api" ? "danger" : "primary"}
              onClick={
                activeRun === "api"
                  ? stopRun
                  : () => {
                      if (
                        settings.transcription.provider !== "acp" &&
                        settings.transcription.apiKey.trim() === ""
                      ) {
                        setShowApiKey(true);
                        toast.err(t("align.enterApiKey"));
                        return;
                      }
                      void runApiTranscription();
                    }
              }
              disabled={
                activeRun === "align" ||
                (!mediaPath && activeRun !== "api")
              }
              title={t("align.transcribeApi")}
            >
              {activeRun === "api" ? (
                <Square size={13} />
              ) : running ? (
                <Loader2 size={14} className="spin" />
              ) : (
                <KeyRound size={14} />
              )}
              {activeRun === "api"
                ? t("toolbar.stop")
                : t("align.transcribeApi")}
            </button>
          </div>

          {showApiKey && (
            <div className="align-api-key-row">
              <label>
                <span>{t("settings.apiKey")}</span>
                <input
                  type="password"
                  value={settings.transcription.apiKey}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => {
                    void saveSettings({
                      ...settings,
                      transcription: {
                        ...settings.transcription,
                        apiKey: e.target.value,
                      },
                    });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && settings.transcription.apiKey.trim()) {
                      setShowApiKey(false);
                      void runApiTranscription();
                    }
                  }}
                  disabled={running}
                />
              </label>
              <button
                type="button"
                className="primary"
                disabled={running || settings.transcription.apiKey.trim() === ""}
                onClick={() => {
                  setShowApiKey(false);
                  void runApiTranscription();
                }}
              >
                {t("align.transcribeApi")}
              </button>
            </div>
          )}

          {checkMsg && (
            <div className={checkMsg.ok ? "form-ok" : "form-error"}>
              {checkMsg.ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />}{" "}
              {checkMsg.text}
            </div>
          )}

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

          {showGlossary && (
            <div className="align-advanced-box" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12 }}>{t("align.glossaryHint")}</span>
                <button
                  type="button"
                  onClick={applyGlossaryNow}
                  disabled={running || !transcript}
                >
                  {t("align.applyGlossaryNow")}
                </button>
              </div>
              <textarea
                rows={4}
                style={{ width: "100%", fontSize: 12 }}
                value={alignSettings.glossary ?? ""}
                onChange={(e) => {
                  const next = { ...alignSettings, glossary: e.target.value };
                  setAlignSettings(next);
                  saveSettings({ ...settings, alignment: next });
                }}
                placeholder={t("align.glossaryPlaceholder")}
                disabled={running}
              />
            </div>
          )}

          {showAdvanced && (
            <div className="align-grid align-advanced-box">
              <label>
                <span>{t("align.model")}</span>
                <input
                  type="text"
                  value={alignSettings.model}
                  onChange={(e) => updateAlign({ model: e.target.value })}
                  placeholder="large-v3-turbo"
                  disabled={running}
                />
              </label>

              <label>
                <span>{t("align.language")}</span>
                <input
                  type="text"
                  value={alignSettings.language}
                  onChange={(e) => updateAlign({ language: e.target.value })}
                  placeholder="th"
                  disabled={running}
                />
              </label>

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

              {alignSettings.backend === "faster-whisper" ? (
                <label>
                  <span>{t("align.pythonPath")}</span>
                  <input
                    type="text"
                    value={alignSettings.pythonPath}
                    onChange={(e) =>
                      updateAlign({ pythonPath: e.target.value })
                    }
                    disabled={running}
                  />
                </label>
              ) : (
                <label>
                  <span>{t("align.endpointUrl")}</span>
                  <input
                    type="text"
                    value={alignSettings.endpointUrl}
                    onChange={(e) =>
                      updateAlign({ endpointUrl: e.target.value })
                    }
                    disabled={running}
                  />
                </label>
              )}
            </div>
          )}
        </div>
      )}

      {savedSrtModalPath && (
        <div
          className="modal-backdrop"
          onClick={() => setSavedSrtModalPath(null)}
        >
          <div className="modal modal-narrow" onClick={(e) => e.stopPropagation()}>
            <h2>
              <CheckCircle2 size={18} style={{ color: "var(--ok)" }} />{" "}
              {t("align.completedTitle")}
            </h2>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                margin: "8px 0 14px",
                padding: "10px 12px",
                borderRadius: 8,
                border: "1px solid var(--border)",
                background: "var(--bg-raised)",
                fontSize: 13,
              }}
            >
              <div>
                <strong>{t("align.fileLabel")}</strong>{" "}
                {savedSrtModalPath.split(/[\\/]/).pop()}
              </div>
              <div className="muted" style={{ wordBreak: "break-all" }}>
                <strong>{t("align.folderLabel")}</strong>{" "}
                {savedSrtModalPath.replace(/[\\/][^\\/]+$/, "")}
              </div>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                onClick={() => void revealItemInDir(savedSrtModalPath)}
              >
                <FolderOpen size={14} /> {t("align.openFolder")}
              </button>
              <span className="spacer" />
              <button
                type="button"
                className="primary"
                onClick={() => setSavedSrtModalPath(null)}
              >
                ปิด
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
