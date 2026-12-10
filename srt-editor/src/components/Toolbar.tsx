import { lazy, Suspense, useState } from "react";
import {
  AudioWaveform,
  Columns2,
  Film,
  Info,
  Moon,
  PanelRight,
  PanelTop,
  Scissors,
  Settings as SettingsIcon,
  Subtitles,
  Sun,
} from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import { resolveTheme } from "../lib/theme";
import { APP_VERSION } from "../lib/version";
import { AboutDialog } from "./AboutDialog";
import { OpProgress } from "./OpProgress";

// The settings dialog carries the brand-icon set (~1.7 MB minified), which
// nothing else uses — split it out so the editor itself loads without it.
const SettingsDialog = lazy(() =>
  import("./SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);

export function Toolbar() {
  const store = useAppStore();
  const t = useT();
  const [showSettings, setShowSettings] = useState(false);
  const [showAbout, setShowAbout] = useState(false);

  return (
    <header className="toolbar toolbar-with-tabs">
      <img className="app-logo" src="/logo-srt-editor.png" alt={t("app.name")} />
      <span className="app-title">
        <small className="app-version" title={t("toolbar.version")}>
          v{APP_VERSION}
        </small>
      </span>
      <nav className="folder-tabs" role="tablist" aria-label="Workspace">
        <button
          role="tab"
          aria-selected={store.workspaceTab === "blocks"}
          className={
            store.workspaceTab === "blocks" ? "folder-tab current" : "folder-tab"
          }
          onClick={() => store.setWorkspaceTab("blocks")}
        >
          <Subtitles size={14} /> {t("workspace.subtitles")}
        </button>
        <button
          role="tab"
          aria-selected={store.workspaceTab === "audio"}
          className={
            store.workspaceTab === "audio" ? "folder-tab current" : "folder-tab"
          }
          onClick={() => store.setWorkspaceTab("audio")}
        >
          <Scissors size={14} /> {t("workspace.audio")}
        </button>
        <button
          role="tab"
          aria-selected={store.workspaceTab === "video"}
          className={
            store.workspaceTab === "video" ? "folder-tab current" : "folder-tab"
          }
          onClick={() => store.setWorkspaceTab("video")}
        >
          <Film size={14} /> {t("workspace.video")}
        </button>
      </nav>
      <span className="spacer" />
      <button
        className={store.settings.showWaveform ? "icon-only active-toggle" : "icon-only"}
        title={t("toolbar.toggleWaveformHint")}
        aria-label={t("toolbar.toggleWaveformHint")}
        onClick={() => store.setShowWaveform(!store.settings.showWaveform)}
      >
        <AudioWaveform size={14} />
      </button>
      <button
        className={store.settings.showProcessPanel ? "icon-only active-toggle" : "icon-only"}
        title={t("toolbar.toggleProcessHint")}
        aria-label={t("toolbar.toggleProcessHint")}
        onClick={() => store.setShowProcessPanel(!store.settings.showProcessPanel)}
      >
        <PanelRight size={14} />
      </button>
      <button
        className="icon-only"
        title={t("toolbar.layoutHint")}
        aria-label={t("toolbar.layoutHint")}
        onClick={() =>
          store.setLayout(store.settings.layout === "top" ? "side" : "top")
        }
      >
        {store.settings.layout === "top" ? (
          <PanelTop size={14} />
        ) : (
          <Columns2 size={14} />
        )}
      </button>
      <button
        className="icon-only"
        title={
          resolveTheme(store.settings.theme) === "dark"
            ? t("toolbar.themeToLight")
            : t("toolbar.themeToDark")
        }
        aria-label={
          resolveTheme(store.settings.theme) === "dark"
            ? t("toolbar.themeToLight")
            : t("toolbar.themeToDark")
        }
        onClick={() =>
          store.setTheme(
            resolveTheme(store.settings.theme) === "dark" ? "light" : "dark",
          )
        }
      >
        {resolveTheme(store.settings.theme) === "dark" ? (
          <Sun size={14} />
        ) : (
          <Moon size={14} />
        )}
      </button>
      <button
        className="icon-only"
        onClick={() => setShowSettings(true)}
        title={t("toolbar.settings")}
        aria-label={t("toolbar.settings")}
      >
        <SettingsIcon size={14} />
      </button>
      <button
        className="icon-only"
        onClick={() => setShowAbout(true)}
        title={t("toolbar.about")}
        aria-label={t("toolbar.about")}
      >
        <Info size={14} />
      </button>
      <OpProgress />
      {showSettings && (
        <Suspense fallback={null}>
          <SettingsDialog onClose={() => setShowSettings(false)} />
        </Suspense>
      )}
      {showAbout && <AboutDialog onClose={() => setShowAbout(false)} />}
    </header>
  );
}
