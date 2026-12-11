import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  Film,
  Info,
  Palette,
  PanelRight,
  Scissors,
  Settings as SettingsIcon,
  Subtitles,
  Type,
} from "lucide-react";
import { useAppStore } from "../state/store";
import { useT } from "../state/useT";
import {
  THEME_PRESETS,
  UI_FONT_PRESETS,
  type ThemeMode,
  type UiFontId,
} from "../lib/theme";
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
  const [openPicker, setOpenPicker] = useState<"theme" | "font" | null>(null);
  const pickerGroupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openPicker) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!pickerGroupRef.current?.contains(event.target as Node)) {
        setOpenPicker(null);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenPicker(null);
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [openPicker]);

  return (
    <header className="toolbar toolbar-with-tabs">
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
        className={store.settings.showProcessPanel ? "icon-only active-toggle" : "icon-only"}
        title={t("toolbar.toggleProcessHint")}
        aria-label={t("toolbar.toggleProcessHint")}
        onClick={() => store.setShowProcessPanel(!store.settings.showProcessPanel)}
      >
        <PanelRight size={14} />
      </button>
      <div className="toolbar-picker-group" ref={pickerGroupRef}>
        <div className="toolbar-picker">
          <button
            type="button"
            className={openPicker === "theme" ? "icon-only active-toggle" : "icon-only"}
            title={t("toolbar.themePicker")}
            aria-label={t("toolbar.themePicker")}
            aria-haspopup="menu"
            aria-expanded={openPicker === "theme"}
            onClick={() =>
              setOpenPicker((current) => (current === "theme" ? null : "theme"))
            }
          >
            <Palette size={15} />
          </button>
          {openPicker === "theme" && (
            <div className="toolbar-picker-menu" role="menu" aria-label={t("toolbar.themePicker")}>
              {THEME_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={store.settings.theme === preset.id}
                  className={store.settings.theme === preset.id ? "toolbar-picker-option selected" : "toolbar-picker-option"}
                  onClick={() => {
                    store.setTheme(preset.id as ThemeMode);
                    setOpenPicker(null);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="toolbar-picker">
          <button
            type="button"
            className={openPicker === "font" ? "icon-only active-toggle" : "icon-only"}
            title={t("toolbar.fontPicker")}
            aria-label={t("toolbar.fontPicker")}
            aria-haspopup="menu"
            aria-expanded={openPicker === "font"}
            onClick={() =>
              setOpenPicker((current) => (current === "font" ? null : "font"))
            }
          >
            <Type size={15} />
          </button>
          {openPicker === "font" && (
            <div className="toolbar-picker-menu" role="menu" aria-label={t("toolbar.fontPicker")}>
              {UI_FONT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={store.settings.uiFont === preset.id}
                  className={store.settings.uiFont === preset.id ? "toolbar-picker-option selected" : "toolbar-picker-option"}
                  onClick={() => {
                    store.setUiFont(preset.id as UiFontId);
                    setOpenPicker(null);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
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
