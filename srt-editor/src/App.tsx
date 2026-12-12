import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Captions,
  Clock,
  FileText,
  FileVideo,
  FolderOpen,
  Redo2,
  Search,
  Undo2,
} from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { DEFAULT_SETTINGS, hydrateSettings, useAppStore } from "./state/store";
import { openPath } from "./state/openFiles";
import { useT } from "./state/useT";
import { checkFfmpeg, readTextFile } from "./lib/audio/tauri";
import { dbVersion } from "./lib/db/projects";
import { AUDIO_EXT, VIDEO_EXT, firstOpenable } from "./lib/media/kind";
import { APP_VERSION } from "./lib/version";
import { applyTheme, applyUiFont } from "./lib/theme";
import { toast } from "./state/toasts";
import { Toolbar } from "./components/Toolbar";
import { ExportMenu } from "./components/ExportMenu";
import { ProcessPanel } from "./components/ProcessPanel";
import { BlockList } from "./components/BlockList";
import { AlignPanel } from "./components/AlignPanel";
import { AudioClipsTab } from "./components/AudioClipsTab";
import { VideoTab, VideoTabActions } from "./components/VideoTab";
import { BatchAlignDialog } from "./components/BatchAlignDialog";
import { FindReplaceBar } from "./components/FindReplaceBar";
import { TimingDialog } from "./components/TimingDialog";
import { Splitter } from "./components/Splitter";
import { Toasts } from "./components/Toasts";
import "./App.css";

let booted = false;

function App() {
  const appendLog = useAppStore((s) => s.appendLog);
  const setEnv = useAppStore((s) => s.setEnv);
  const setPaneWidth = useAppStore((s) => s.setPaneWidth);
  const layout = useAppStore((s) => s.settings.layout);
  const theme = useAppStore((s) => s.settings.theme);
  const uiFont = useAppStore((s) => s.settings.uiFont);
  const sidebarWidth = useAppStore((s) => s.settings.sidebarWidth);
  const processWidth = useAppStore((s) => s.settings.processWidth);
  const showProcessPanel = useAppStore((s) => s.settings.showProcessPanel);
  const mediaHeight = useAppStore((s) => s.settings.mediaHeight);
  const mediaPath = useAppStore((s) => s.mediaPath);
  const subtitlePath = useAppStore((s) => s.subtitlePath);
  const workspaceTab = useAppStore((s) => s.workspaceTab);
  const setWorkspaceTab = useAppStore((s) => s.setWorkspaceTab);
  const hasBlocks = useAppStore((s) => s.blocks.length > 0);
  // The label of the step either button would apply, so it can say what it undoes.
  const undoLabel = useAppStore(
    (s) => s.history.past[s.history.past.length - 1]?.label ?? null,
  );
  const redoLabel = useAppStore(
    (s) => s.history.future[s.history.future.length - 1]?.label ?? null,
  );
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const [dragging, setDragging] = useState(false);
  const [showFind, setShowFind] = useState(false);
  const [showTiming, setShowTiming] = useState(false);
  const [showBatchAlign, setShowBatchAlign] = useState(false);
  const t = useT();

  // ⌘F opens find & replace; ⌘Z / ⇧⌘Z (and Ctrl+Y) step the block history.
  // Undo works from inside a textarea on purpose: the fields are controlled by
  // the store, so the webview's own undo has nothing correct to restore.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;
      // A dialog is its own world — never edit the blocks behind it.
      if ((e.target as HTMLElement | null)?.closest?.(".modal")) return;
      const key = e.key.toLowerCase();
      if (key === "f") {
        e.preventDefault();
        setShowFind(true);
        useAppStore.getState().setWorkspaceTab("blocks");
      } else if (key === "z") {
        e.preventDefault();
        if (e.shiftKey) useAppStore.getState().redo();
        else useAppStore.getState().undo();
      } else if (key === "y") {
        e.preventDefault();
        useAppStore.getState().redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const unlisten = listen<string>("process-log", (e) =>
      appendLog(e.payload, "info"),
    );
    if (!booted) {
      booted = true;
      appendLog(`SRT Studio v${APP_VERSION}`, "info");
      dbVersion()
        .then(async (v) => {
          appendLog(`Database ready (schema v${v})`, "ok");
          setEnv({ dbSchema: v });
          await hydrateSettings();
        })
        .catch((e) => appendLog(`Database unavailable: ${e}`, "err"));
      checkFfmpeg()
        .then((v) => {
          appendLog(`ffmpeg OK: ${v}`, "ok");
          setEnv({ ffmpeg: v });
        })
        .catch((e) => {
          appendLog(String(e), "err");
          toast.err(String(e));
        });
    }
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [appendLog, setEnv]);

  // Resolve the theme to an attribute on <html>; follow the OS while on `system`.
  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => applyTheme(theme);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);

  useEffect(() => {
    applyUiFont(uiFont);
  }, [uiFont]);

  // Drop a video, an audio file or an SRT anywhere on the window to open it.
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    // Plain `bun run dev` has no Tauri webview: `getCurrentWebview()` throws
    // synchronously there, which would take the whole tree down with it.
    let webview: ReturnType<typeof getCurrentWebview>;
    try {
      webview = getCurrentWebview();
    } catch {
      return;
    }
    void webview
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragging(true);
          return;
        }
        setDragging(false);
        if (payload.type !== "drop") return;
        const path = firstOpenable(payload.paths);
        const txtPath = payload.paths.find((p) => /\.txt$/i.test(p));
        if (path) void openPath(path);
        if (txtPath) {
          void readTextFile(txtPath)
            .then((content) => {
              useAppStore.getState().setAlignTranscript(content);
              useAppStore.getState().setWorkspaceTab("blocks");
              toast.ok(`นำเข้าไฟล์บทพูด: ${txtPath.split(/[\\/]/).pop()}`);
            })
            .catch((e) => {
              appendLog(`Failed to read .txt: ${e}`, "err");
            });
        }
        if (!path && !txtPath) {
          appendLog(`Nothing to open in ${payload.paths.length} dropped item(s)`, "err");
        }
      })
      .then((fn) => {
        // The listener may resolve after the effect has been torn down.
        if (cancelled) fn();
        else dispose = fn;
      })
      // Plain `bun run dev` has no Tauri webview; drag-and-drop is simply absent.
      .catch(() => {});
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [appendLog]);

  const pickMedia = async () => {
    const path = await open({
      multiple: false,
      filters: [
        { name: "Media", extensions: [...VIDEO_EXT, ...AUDIO_EXT] },
        { name: "Video", extensions: VIDEO_EXT },
        { name: "Audio", extensions: AUDIO_EXT },
      ],
    });
    if (typeof path === "string") await openPath(path);
  };

  const pickSrt = async () => {
    const path = await open({
      multiple: false,
      filters: [
        { name: "Subtitles", extensions: ["srt", "vtt"] },
        { name: "SubRip", extensions: ["srt"] },
        { name: "WebVTT", extensions: ["vtt"] },
      ],
    });
    if (typeof path === "string") await openPath(path);
  };

  const pickTranscript = async () => {
    const path = await open({
      multiple: false,
      filters: [{ name: "Text transcript", extensions: ["txt"] }],
    });
    if (typeof path !== "string") return;
    try {
      const content = await readTextFile(path);
      useAppStore.getState().setAlignTranscript(content);
      useAppStore.getState().setWorkspaceTab("blocks");
      appendLog(`Loaded transcript from ${path}`, "ok");
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      appendLog(`Could not read transcript ${path}: ${message}`, "err");
      toast.err(message);
    }
  };

  return (
    <div
      className={`app layout-${layout}`}
      style={
        {
          "--sidebar-w": `${sidebarWidth}px`,
          "--process-w": `${processWidth}px`,
          "--media-h": `${mediaHeight}px`,
        } as React.CSSProperties
      }
    >
      <Toolbar />
      <div className="body">
        <div className="workspace">
          <div className="workspace-tabs subtitle-actions-bar">
            <button onClick={pickMedia}>
              <FileVideo size={14} /> {t("toolbar.openMedia")}
            </button>
            {mediaPath && (
              <span className="muted step-file" title={mediaPath}>
                {mediaPath.split(/[\\/]/).pop()}
              </span>
            )}
            <button onClick={pickSrt} title={t("toolbar.openSrtHint")}>
              <Captions size={14} /> {t("toolbar.openSrt")}
            </button>
            {workspaceTab === "video" && subtitlePath && (
              <span className="muted step-file" title={subtitlePath}>
                {subtitlePath.split(/[\\/]/).pop()}
              </span>
            )}
            {workspaceTab === "blocks" && (
              <>
                <button onClick={pickTranscript}>
                  <FileText size={14} /> {t("align.importTxt")}
                </button>
                <button onClick={() => setShowBatchAlign(true)}>
                  <FolderOpen size={14} /> {t("batch.openFolder")}
                </button>
              </>
            )}
            {workspaceTab === "video" && <VideoTabActions />}
            {workspaceTab === "blocks" && (
              <>
                <ExportMenu />
                <span className="spacer" />
                <button
                  className="icon-only"
                  disabled={undoLabel === null}
                  title={
                    undoLabel
                      ? t("tools.undoWhat", { what: t(undoLabel) })
                      : t("tools.undo")
                  }
                  aria-label={t("tools.undo")}
                  onClick={() => undo()}
                >
                  <Undo2 size={14} />
                </button>
                <button
                  className="icon-only"
                  disabled={redoLabel === null}
                  title={
                    redoLabel
                      ? t("tools.redoWhat", { what: t(redoLabel) })
                      : t("tools.redo")
                  }
                  aria-label={t("tools.redo")}
                  onClick={() => redo()}
                >
                  <Redo2 size={14} />
                </button>
                <button
                  className="icon-only"
                  disabled={!hasBlocks}
                  title={t("tools.findReplace")}
                  aria-label={t("tools.findReplace")}
                  onClick={() => {
                    setWorkspaceTab("blocks");
                    setShowFind((v) => !v);
                  }}
                >
                  <Search size={14} />
                </button>
                <button
                  className="icon-only"
                  disabled={!hasBlocks}
                  title={t("tools.timing")}
                  aria-label={t("tools.timing")}
                  onClick={() => setShowTiming(true)}
                >
                  <Clock size={14} />
                </button>
              </>
            )}
          </div>
          {showFind && workspaceTab === "blocks" && (
            <FindReplaceBar onClose={() => setShowFind(false)} />
          )}
          {workspaceTab === "blocks" ? (
            <>
              <AlignPanel />
              <BlockList />
            </>
          ) : workspaceTab === "audio" ? (
            <AudioClipsTab />
          ) : (
            <VideoTab />
          )}
        </div>
        {showBatchAlign && (
          <BatchAlignDialog
            open
            onClose={() => setShowBatchAlign(false)}
          />
        )}
        {showProcessPanel && (
          <>
            <Splitter
              className="splitter-process"
              cssVar="--process-w"
              width={processWidth}
              min={180}
              max={720}
              defaultWidth={DEFAULT_SETTINGS.processWidth}
              direction={-1}
              title="Process log width"
              onCommit={(px) => setPaneWidth("processWidth", px)}
            />
            <ProcessPanel />
          </>
        )}
      </div>
      {showTiming && <TimingDialog onClose={() => setShowTiming(false)} />}
      {dragging && <div className="drop-overlay">{t("player.drop")}</div>}
      <Toasts />
    </div>
  );
}

export default App;
