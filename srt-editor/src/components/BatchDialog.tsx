import { useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import {
  Cloud,
  FolderPlus,
  HardDrive,
  Loader2,
  Play,
  RotateCcw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { toast } from "../state/toasts";
import { saveTextFile } from "../lib/audio/tauri";
import { blocksToSrt } from "../lib/srt/generate";
import { blocksToText } from "../lib/srt/text";
import { generateBlocks } from "../lib/pipeline/generate";
import {
  applySkipSetting,
  buildQueueItems,
  isQuotaOrAuthError,
  mergeQueueItems,
  onedriveFreeSpace,
  removeQueueItem,
  summarizeQueue,
  type BatchItem,
  type BatchOptions,
} from "../lib/batch/queue";
import {
  currentMonthKey,
  formatUsd,
  getMonthlyUsage,
  isBudgetExceeded,
  resetMonthlyUsage,
  type UsageSummary,
} from "../lib/budget/usage";

export function BatchDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const settings = useAppStore((s) => s.settings);
  const saveSettings = useAppStore((s) => s.saveSettings);
  const appendLog = useAppStore((s) => s.appendLog);
  const storedItems = useAppStore((s) => s.batchItems);
  const setBatchField = useAppStore((s) => s.setBatchField);
  const batchStartRequested = useAppStore((s) => s.batchStartRequested);
  const t = useT();

  const [items, setItemsState] = useState<BatchItem[]>(storedItems);
  const setItems = (
    action: BatchItem[] | ((previous: BatchItem[]) => BatchItem[]),
  ) => {
    setItemsState((previous) => {
      const next =
        typeof action === "function" ? action(previous) : action;
      setBatchField({ batchItems: next });
      return next;
    });
  };
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [chunkProgress, setChunkProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [usage, setUsage] = useState<UsageSummary>({
    month: currentMonthKey(),
    inputTokens: 0,
    outputTokens: 0,
    estimatedUsd: 0,
    requests: 0,
  });

  const stopRef = useRef(false);
  const opts = settings.batchOptions;
  const budget = settings.budget;

  const refreshUsage = () =>
    getMonthlyUsage(currentMonthKey())
      .then(setUsage)
      .catch(() => {});

  useEffect(() => {
    void refreshUsage();
  }, []);

  useEffect(() => {
    setItemsState(storedItems);
  }, [storedItems]);

  const updateOpts = (patch: Partial<BatchOptions>) => {
    const next = { ...opts, ...patch };
    saveSettings({ ...settings, batchOptions: next });
    if (patch.skipExistingSrt !== undefined) {
      setItems((prev) => applySkipSetting(prev, next.skipExistingSrt));
    }
  };

  const updateBudget = (
    patch: Partial<typeof budget> & {
      inputPerMillion?: number;
      outputPerMillion?: number;
    },
  ) => {
    const { inputPerMillion, outputPerMillion, ...rest } = patch;
    saveSettings({
      ...settings,
      budget: {
        ...budget,
        ...rest,
        pricing: {
          inputPerMillion:
            inputPerMillion ?? budget.pricing.inputPerMillion,
          outputPerMillion:
            outputPerMillion ?? budget.pricing.outputPerMillion,
        },
      },
    });
  };

  const addFiles = async () => {
    const picked = await openDialog({
      multiple: true,
      filters: [
        {
          name: "Audio / Video",
          extensions: [
            "mp3", "wav", "m4a", "aac", "flac", "ogg", "opus",
            "mp4", "mkv", "mov", "m4v", "webm", "avi", "wmv",
          ],
        },
      ],
    });
    const paths = Array.isArray(picked)
      ? picked
      : typeof picked === "string"
        ? [picked]
        : [];
    if (paths.length === 0) return;
    try {
      const scanned = await Promise.all(
        paths.map(async (path) => {
          const name = path.split(/[\\/]/).pop() ?? path;
          const base = path.replace(/\.[^.\\/]+$/, "");
          const srtPath = `${base}.srt`;
          const txtPath = `${base}.txt`;
          const [hasSrt, hasTxt] = await Promise.all([
            invoke<boolean>("path_exists", { path: srtPath }),
            invoke<boolean>("path_exists", { path: txtPath }),
          ]);
          return {
            path,
            name,
            srtPath,
            txtPath,
            hasSrt,
            hasTxt,
            isCloudOnly: false,
            sizeBytes: 0,
          };
        }),
      );
      const nextItems = buildQueueItems(scanned, opts.skipExistingSrt);
      setItems((prev) => mergeQueueItems(prev, nextItems));
      appendLog(
        `Batch selection: ${scanned.length} media file(s)`,
        "ok",
      );
    } catch (e) {
      toast.err(String(e));
      appendLog(`Batch scan failed: ${e}`, "err");
    }
  };

  const retryFailed = () => {
    setItems((prev) =>
      prev.map((item) =>
        item.status === "error"
          ? { ...item, status: "pending", error: undefined }
          : item,
      ),
    );
  };

  const handleResetUsage = async () => {
    if (!window.confirm(`${t("batch.resetUsage")} (${usage.month})?`)) return;
    const cleared = await resetMonthlyUsage(usage.month).catch(() => null);
    if (cleared) setUsage(cleared);
  };

  const startQueue = async () => {
    if (running) return;
    stopRef.current = false;
    setStopping(false);
    setRunning(true);
    setBatchField({
      batchRunning: true,
      batchStopping: false,
      batchStartRequested: false,
    });

    let doneCount = 0;
    let errorCount = 0;

    try {
      for (let i = 0; i < items.length; i++) {
        if (stopRef.current) break;
        const currentItem = items[i];
        if (currentItem.status !== "pending") continue;

        const latestSettings = useAppStore.getState().settings;
        const latestUsage = await getMonthlyUsage(currentMonthKey()).catch(
          () => usage,
        );
        setUsage(latestUsage);

        if (
          isBudgetExceeded(
            latestUsage.estimatedUsd,
            latestSettings.budget.monthlyLimitUsd,
          )
        ) {
          appendLog(t("batch.budgetReached"), "err");
          toast.err(t("batch.budgetReached"));
          break;
        }

        setItems((prev) =>
          prev.map((it, idx) =>
            idx === i ? { ...it, status: "running", error: undefined } : it,
          ),
        );
        appendLog(
          `[Batch ${i + 1}/${items.length}] Starting: ${currentItem.name}`,
          "run",
        );

        let fileCost = 0;
        try {
          const blocks = await generateBlocks(
            currentItem.path,
            latestSettings,
            {
              log: appendLog,
              progress: (done, total) => setChunkProgress({ done, total }),
              shouldStop: () => stopRef.current,
              onChunkUsage: (_u, cost) => {
                fileCost += cost;
                void refreshUsage();
              },
            },
          );

          await saveTextFile(currentItem.srtPath, blocksToSrt(blocks));
          if (latestSettings.batchOptions.exportTxt) {
            await saveTextFile(currentItem.txtPath, blocksToText(blocks));
          }

          if (
            latestSettings.batchOptions.freeOneDriveSpace &&
            currentItem.isCloudOnly
          ) {
            await onedriveFreeSpace(currentItem.path).catch((err) =>
              appendLog(
                `OneDrive free-space warning (${currentItem.name}): ${err}`,
                "info",
              ),
            );
          }

          doneCount++;
          setItems((prev) =>
            prev.map((it, idx) =>
              idx === i
                ? {
                    ...it,
                    status: "done",
                    hasSrt: true,
                    hasTxt: latestSettings.batchOptions.exportTxt || it.hasTxt,
                    blocksCount: blocks.length,
                    costUsd: fileCost,
                  }
                : it,
            ),
          );
          appendLog(
            `[Batch] Saved ${currentItem.name} (${blocks.length} blocks, ${formatUsd(fileCost)})`,
            "ok",
          );
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (stopRef.current) {
            setItems((prev) =>
              prev.map((it, idx) =>
                idx === i ? { ...it, status: "pending" } : it,
              ),
            );
            break;
          }
          errorCount++;
          setItems((prev) =>
            prev.map((it, idx) =>
              idx === i
                ? { ...it, status: "error", error: msg, costUsd: fileCost }
                : it,
            ),
          );
          appendLog(`[Batch] Failed ${currentItem.name}: ${msg}`, "err");

          if (
            msg.includes("Monthly budget limit reached") ||
            isQuotaOrAuthError(msg)
          ) {
            toast.err(msg);
            break;
          }
        } finally {
          setChunkProgress(null);
          await refreshUsage();
        }
      }
    } finally {
      setRunning(false);
      setStopping(false);
      setBatchField({
        batchRunning: false,
        batchStopping: false,
        batchStartRequested: false,
      });
      setChunkProgress(null);
      if (doneCount > 0 || errorCount > 0) {
        toast.ok(
          t("batch.finished", { done: doneCount, error: errorCount }),
        );
      }
    }
  };

  useEffect(() => {
    if (
      batchStartRequested &&
      !running &&
      items.some((item) => item.status === "pending")
    ) {
      void startQueue();
    } else if (batchStartRequested) {
      setBatchField({ batchStartRequested: false });
    }
    // startQueue intentionally reads the latest closure for the current queue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchStartRequested]);

  const requestStop = () => {
    stopRef.current = true;
    setStopping(true);
    setBatchField({ batchStopping: true });
  };

  const summary = summarizeQueue(items);
  const pct =
    budget.monthlyLimitUsd > 0
      ? Math.min(100, (usage.estimatedUsd / budget.monthlyLimitUsd) * 100)
      : 0;

  if (!open) {
    if (!running) return null;
    return (
      <div className="bg-progress-pill">
        <Loader2 size={14} className="spin" />
        <span>
          {t("batch.title")} ({summary.done}/{summary.total})
        </span>
        <button
          type="button"
          className="danger"
          disabled={stopping}
          onClick={requestStop}
        >
          {stopping ? t("batch.stopping") : t("batch.stop")}
        </button>
      </div>
    );
  }

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!running) onClose();
      }}
    >
      <div
        className="modal batch-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h2>{t("batch.title")}</h2>
          <button
            className="icon-only"
            onClick={onClose}
            disabled={running}
            aria-label={t("batch.close")}
          >
            <X size={14} />
          </button>
        </header>

        <div className="batch-budget-box">
          <div className="batch-budget-top">
            <span>
              {t("batch.budgetLabel", { month: usage.month })}:{" "}
              <strong>{formatUsd(usage.estimatedUsd)}</strong> /{" "}
              {budget.monthlyLimitUsd > 0
                ? formatUsd(budget.monthlyLimitUsd)
                : "∞"}
              <span className="muted">
                {" "}
                ({usage.requests} req ·{" "}
                {(
                  (usage.inputTokens + usage.outputTokens) /
                  1000
                ).toFixed(1)}
                k tok)
              </span>
            </span>
            <button
              type="button"
              onClick={handleResetUsage}
              disabled={running}
            >
              {t("batch.resetUsage")}
            </button>
          </div>
          {budget.monthlyLimitUsd > 0 && (
            <div className="batch-budget-bar">
              <div
                className={`batch-budget-fill ${pct >= 95 ? "danger" : ""}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
          <div className="batch-budget-inputs">
            <label>
              <span>{t("batch.budgetCap")}</span>
              <input
                type="number"
                min={0}
                step={0.5}
                value={budget.monthlyLimitUsd}
                disabled={running}
                onChange={(e) =>
                  updateBudget({
                    monthlyLimitUsd: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </label>
            <label>
              <span>{t("batch.inputPrice")}</span>
              <input
                type="number"
                min={0}
                step={0.05}
                value={budget.pricing.inputPerMillion}
                disabled={running}
                onChange={(e) =>
                  updateBudget({
                    inputPerMillion: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </label>
            <label>
              <span>{t("batch.outputPrice")}</span>
              <input
                type="number"
                min={0}
                step={0.1}
                value={budget.pricing.outputPerMillion}
                disabled={running}
                onChange={(e) =>
                  updateBudget({
                    outputPerMillion: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </label>
          </div>
        </div>

        <div className="batch-options">
          <label className="check">
            <input
              type="checkbox"
              checked={opts.skipExistingSrt}
              disabled={running}
              onChange={(e) =>
                updateOpts({ skipExistingSrt: e.target.checked })
              }
            />
            <span>{t("batch.skipExisting")}</span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={opts.exportTxt}
              disabled={running}
              onChange={(e) => updateOpts({ exportTxt: e.target.checked })}
            />
            <span>{t("batch.exportTxt")}</span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={opts.freeOneDriveSpace}
              disabled={running}
              onChange={(e) =>
                updateOpts({ freeOneDriveSpace: e.target.checked })
              }
            />
            <span>{t("batch.freeSpace")}</span>
          </label>
        </div>

        <label className="batch-vocab">
          <span>{t("settings.vocabulary")}</span>
          <textarea
            rows={2}
            value={settings.transcription.vocabulary}
            placeholder={t("settings.vocabularyPlaceholder")}
            disabled={running}
            onChange={(e) =>
              saveSettings({
                ...settings,
                transcription: {
                  ...settings.transcription,
                  vocabulary: e.target.value,
                },
              })
            }
          />
        </label>

        <div className="batch-actions">
          <button type="button" onClick={addFiles} disabled={running}>
            <FolderPlus size={14} /> {t("batch.addFiles")}
          </button>
          <button
            type="button"
            onClick={() => setItems([])}
            disabled={running || items.length === 0}
          >
            <Trash2 size={14} /> {t("batch.clear")}
          </button>
          {summary.error > 0 && (
            <button type="button" onClick={retryFailed} disabled={running}>
              <RotateCcw size={14} /> {t("batch.retryFailed")}
            </button>
          )}
          <span className="spacer" />
          {running ? (
            <button
              type="button"
              className="danger"
              onClick={requestStop}
              disabled={stopping}
            >
              <Square size={13} />{" "}
              {stopping ? t("batch.stopping") : t("batch.stop")}
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              onClick={startQueue}
              disabled={summary.pending === 0}
            >
              <Play size={14} /> {t("batch.start")} ({summary.pending})
            </button>
          )}
        </div>

        {items.length > 0 && (
          <div className="batch-summary muted">
            {t("batch.summary", {
              done: summary.done,
              total: summary.total,
              pending: summary.pending,
              skipped: summary.skipped,
              error: summary.error,
            })}
            {chunkProgress
              ? ` · chunk ${chunkProgress.done}/${chunkProgress.total}`
              : ""}
          </div>
        )}

        <div className="batch-list">
          {items.length === 0 ? (
            <p className="muted empty-hint">{t("batch.empty")}</p>
          ) : (
            items.map((item) => (
              <div
                key={item.path}
                className={`batch-row batch-${item.status}`}
                title={item.error ?? item.path}
              >
                <span className="batch-cloud-icon" title={item.isCloudOnly ? "OneDrive cloud-only" : "Local"}>
                  {item.isCloudOnly ? (
                    <Cloud size={13} />
                  ) : (
                    <HardDrive size={13} />
                  )}
                </span>
                <span className="batch-name">{item.name}</span>
                <span className="batch-status">
                  {item.status === "running" && (
                    <Loader2 size={12} className="spin" />
                  )}
                  {t(`batch.status.${item.status}`)}
                  {item.costUsd ? ` · ${formatUsd(item.costUsd)}` : ""}
                </span>
                <button
                  type="button"
                  className="icon-only batch-remove"
                  disabled={running}
                  title={t("batch.removeItem")}
                  aria-label={t("batch.removeItem")}
                  onClick={() =>
                    setItems((prev) => removeQueueItem(prev, item.path))
                  }
                >
                  <X size={12} />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
