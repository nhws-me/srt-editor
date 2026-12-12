import { create } from "zustand";
import type { SubtitleBlock } from "../lib/blocks/types";
import {
  mergeWithPrevious,
  mergeWithNext,
  splitBlock,
  cutBlockAtCaret,
  setBlockTimes,
  updateBlockText,
  updateBlockTranslation,
  removeBlock,
  sameBlockList,
} from "../lib/blocks/ops";
import {
  emptyHistory,
  record,
  redo as redoStep,
  undo as undoStep,
  type History,
} from "../lib/history/stack";
import { applyTranslations, stripLanguage } from "../lib/translate/batch";
import {
  DEFAULT_TRANSLATION,
  type TranslationSettings,
} from "../lib/translate/types";
import {
  DEFAULT_TRANSCRIPTION,
  type TranscriptionSettings,
} from "../lib/transcribe/types";
import {
  DEFAULT_BUDGET,
  type BudgetSettings,
} from "../lib/budget/usage";
import {
  DEFAULT_BATCH_OPTIONS,
  type BatchItem,
  type BatchOptions,
} from "../lib/batch/queue";
import {
  DEFAULT_ALIGNMENT,
  type AlignmentSettings,
} from "../lib/align/types";
import {
  DEFAULT_LONG_STYLE,
  DEFAULT_SHORT_STYLE,
  type AmbientFontId,
  type AmbientStyleConfig,
} from "../lib/ambient/types";
import type { BatchVideoItem } from "../lib/ambient/batch";
import type { ModelProfile } from "../lib/profiles";
import {
  DEFAULT_CAPTION_LAYERS,
  makeCaptionLayer,
  nextLayerPosY,
  normalizeLayer,
  type CaptionLayer,
} from "../lib/captions/types";
import {
  DEFAULT_EXPORT_PATTERN,
  DEFAULT_EXPORT_PREFIX,
} from "../lib/srt/naming";
import { isUiLanguage, type TKey, type UiLanguage } from "../lib/i18n";
import {
  isThemeMode,
  isUiFontId,
  type ThemeMode,
  type UiFontId,
} from "../lib/theme";
import { migrateLegacySettings } from "../lib/settings/legacy";
import { getSetting, setSetting } from "../lib/db/projects";

export type LogStatus = "info" | "run" | "ok" | "err";

export interface LogEntry {
  id: number;
  time: string;
  message: string;
  status: LogStatus;
}

/** `top` stacks the player above the blocks; `side` puts it in a column, which suits 9:16 video. */
export type Layout = "top" | "side";

export interface Settings {
  transcription: TranscriptionSettings;
  layout: Layout;
  /** Color theme; `system` follows the OS preference live. */
  theme: ThemeMode;
  /** UI font preset across the entire app. */
  uiFont: UiFontId;
  /** Width of the player column in the `side` layout, pixels. */
  sidebarWidth: number;
  /** Width of the process log column, pixels. */
  processWidth: number;
  /** Max height of the video in the `top` layout, pixels. */
  mediaHeight: number;
  /** Language of the app's own interface. */
  uiLanguage: UiLanguage;
  /** Show the translated lines under each block's source text. */
  showTranslations: boolean;
  /** Languages stacked under the source line on the video overlay. */
  overlayLanguages: string[];
  /** Prepended verbatim to every exported file name. */
  exportPrefix: string;
  /** Token pattern for exported file names — see `lib/srt/naming.ts`. */
  exportPattern: string;
  translation: TranslationSettings;
  /** Saved model/prompt bundles; local-only, never exported. */
  profiles: ModelProfile[];
  /** Stacked caption lines burned in by the Caption Studio. */
  captionLayers: CaptionLayer[];
  /** Monthly API budget cap and token pricing. */
  budget: BudgetSettings;
  /** Default options for the Batch Queue dialog. */
  batchOptions: BatchOptions;
  /** Local forced-alignment settings (faster-whisper / Whisper HTTP). */
  alignment: AlignmentSettings;
  /** Show or hide the audio waveform in PlayerPane. */
  showWaveform: boolean;
  /** Show or hide the right-side Process log panel. */
  showProcessPanel: boolean;
}

const SETTINGS_KEY = "srt-editor.settings";

export const DEFAULT_SETTINGS: Settings = {
  transcription: DEFAULT_TRANSCRIPTION,
  layout: "top",
  theme: "dhamma",
  uiFont: "tahoma",
  sidebarWidth: 360,
  processWidth: 320,
  mediaHeight: 260,
  uiLanguage: detectUiLanguage(),
  showTranslations: true,
  overlayLanguages: [],
  exportPrefix: DEFAULT_EXPORT_PREFIX,
  exportPattern: DEFAULT_EXPORT_PATTERN,
  translation: DEFAULT_TRANSLATION,
  profiles: [],
  captionLayers: DEFAULT_CAPTION_LAYERS,
  budget: DEFAULT_BUDGET,
  batchOptions: DEFAULT_BATCH_OPTIONS,
  alignment: DEFAULT_ALIGNMENT,
  showWaveform: true,
  showProcessPanel: true,
};

/** First run follows the OS language when the app is available in it. */
function detectUiLanguage(): UiLanguage {
  const tag = (globalThis.navigator?.language ?? "en").slice(0, 2).toLowerCase();
  return isUiLanguage(tag) ? tag : "en";
}

/**
 * Read caption layers out of a stored snapshot: the new array as-is (each
 * layer filled to the full shape), or the pre-0.4 single `captionStyle` object
 * wrapped in a one-element list, or the default.
 */
function migrateCaptionLayers(
  current: Partial<Settings> & Record<string, unknown>,
  base: Settings,
): CaptionLayer[] {
  if (Array.isArray(current.captionLayers)) {
    const layers = current.captionLayers.map(normalizeLayer);
    return layers.length > 0 ? layers : base.captionLayers;
  }
  const legacy = current.captionStyle as Partial<CaptionLayer> | undefined;
  if (legacy && typeof legacy === "object") return [normalizeLayer(legacy)];
  return base.captionLayers;
}

/**
 * Shallow-merge would replace the whole `translation` object when a stored
 * snapshot predates a field, so nested settings are merged one level deeper.
 */
export function mergeSettings(
  base: Settings,
  patch: Partial<Settings> | null | undefined,
): Settings {
  if (!patch) return base;
  const current = migrateLegacySettings(
    patch as Partial<Settings> & Record<string, unknown>,
  );
  const merged = {
    ...base,
    ...current,
    transcription: { ...base.transcription, ...(current.transcription ?? {}) },
    translation: { ...base.translation, ...(current.translation ?? {}) },
    captionLayers: migrateCaptionLayers(current, base),
    budget: {
      ...base.budget,
      ...(current.budget ?? {}),
      pricing: {
        ...base.budget.pricing,
        ...(current.budget?.pricing ?? {}),
      },
    },
    batchOptions: { ...base.batchOptions, ...(current.batchOptions ?? {}) },
    alignment: { ...base.alignment, ...(current.alignment ?? {}) },
  };
  // A stored snapshot could carry anything; the attribute ends up on <html>.
  if (!isThemeMode(merged.theme)) merged.theme = base.theme;
  if (!isUiFontId(merged.uiFont)) merged.uiFont = base.uiFont;
  return merged;
}

/**
 * Synchronous first paint comes from `localStorage`; SQLite is the durable copy
 * and overrides it right after launch (see `hydrateSettings`).
 */
function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw
      ? mergeSettings(DEFAULT_SETTINGS, JSON.parse(raw) as Partial<Settings>)
      : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function persistSettings(settings: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode — SQLite still has it */
  }
  // Fire-and-forget: outside Tauri (plain `bun run dev`) there is no backend.
  void setSetting(SETTINGS_KEY, JSON.stringify(settings)).catch(() => {});
}

export type MediaKind = "video" | "audio";

/**
 * Undo history over the block list. Labels are dictionary keys so the buttons
 * can name what they are about to undo in the interface's own language.
 */
export type BlockHistory = History<SubtitleBlock[], TKey>;

/** Which view fills the workspace zone: 1. Subtitles, 2. Audio Clips, 3. Video. */
export type WorkspaceTab = "blocks" | "audio" | "video";

interface AppState {
  mediaPath: string | null;
  mediaUrl: string | null;
  mediaKind: MediaKind;
  blocks: SubtitleBlock[];
  selectedBlockIds: string[];
  log: LogEntry[];
  generating: boolean;
  progress: { done: number; total: number } | null;
  alignTranscript: string;
  alignRunning: boolean;
  alignProgress: { pct: number; label: string } | null;
  subtitlePath: string | null;
  batchItems: BatchItem[];
  batchRunning: boolean;
  batchStopping: boolean;
  batchStartRequested: boolean;
  batchAlignItems: import("../lib/align/batch").BatchAlignItem[];
  batchAlignRunning: boolean;
  batchAlignStopping: boolean;
  videoAudioPath: string;
  videoPhotoPath: string;
  videoPhotoPaths: string[];
  videoUse16x9: boolean;
  videoUse1x1: boolean;
  videoUse9x16: boolean;
  videoLayouts16x9: string[];
  videoLayouts1x1: string[];
  videoLayouts9x16: string[];
  videoThemes16x9: string[];
  videoThemes1x1: string[];
  videoThemes9x16: string[];
  videoStyle16x9: AmbientStyleConfig;
  videoStyle1x1: AmbientStyleConfig;
  videoStyle9x16: AmbientStyleConfig;
  videoIntroCard: boolean;
  videoIntroCue: 1 | 2 | 3;
  videoFont: AmbientFontId;
  videoCycleSecs: number;
  videoEncoder: "auto" | "nvenc" | "cpu";
  videoTitle: string;
  videoSpeaker: string;
  videoOutDir: string;
  videoOutName: string;
  videoStripEpisodePrefix: boolean;
  videoNotifySound: boolean;
  videoFps: number;
  videoRunning: boolean;
  videoStopping: boolean;
  videoStopRequested: boolean;
  videoProgress: { pct: number; label: string } | null;
  videoBatchItems: BatchVideoItem[];
  videoBatchDialogOpen: boolean;
  translating: boolean;
  translateProgress: { done: number; total: number } | null;
  workspaceTab: WorkspaceTab;
  /** Caption layer being edited / highlighted in the studio, by id. */
  captionSelectedLayer: string | null;
  exporting: boolean;
  /** Seconds done / total while ffmpeg burns captions. */
  exportProgress: { done: number; total: number } | null;
  /** Polled by the run between requests; see `requestStopTranslation`. */
  translateStopRequested: boolean;
  currentTime: number;
  /** Snapshots of the block list, one per edit; see `lib/history/stack.ts`. */
  history: BlockHistory;
  settings: Settings;
  /** Row id of the open project, or null when nothing has been saved yet. */
  projectId: number | null;
  projectName: string;
  /** What the boot checks found, so About can report it without re-probing. */
  env: { ffmpeg: string | null; dbSchema: number | null };

  setMedia: (path: string, url: string, kind: MediaKind) => void;
  appendLog: (message: string, status?: LogStatus) => void;
  setGenerating: (v: boolean) => void;
  setProgress: (p: { done: number; total: number } | null) => void;
  setAlignTranscript: (text: string) => void;
  setAlignRunning: (v: boolean) => void;
  setAlignProgress: (p: { pct: number; label: string } | null) => void;
  setSubtitlePath: (path: string | null) => void;
  setBatchField: (
    patch: Partial<
      Pick<
        AppState,
        | "batchItems"
        | "batchRunning"
        | "batchStopping"
        | "batchStartRequested"
        | "batchAlignItems"
        | "batchAlignRunning"
        | "batchAlignStopping"
      >
    >,
  ) => void;
  setVideoField: (
    patch: Partial<
      Pick<
        AppState,
        | "videoPhotoPath"
        | "videoAudioPath"
        | "videoPhotoPaths"
        | "videoUse16x9"
        | "videoUse1x1"
        | "videoUse9x16"
        | "videoLayouts16x9"
        | "videoLayouts1x1"
        | "videoLayouts9x16"
        | "videoThemes16x9"
        | "videoThemes1x1"
        | "videoThemes9x16"
        | "videoStyle16x9"
        | "videoStyle1x1"
        | "videoStyle9x16"
        | "videoIntroCard"
        | "videoIntroCue"
        | "videoFont"
        | "videoCycleSecs"
        | "videoEncoder"
        | "videoTitle"
        | "videoSpeaker"
        | "videoOutDir"
        | "videoOutName"
        | "videoStripEpisodePrefix"
        | "videoNotifySound"
        | "videoFps"
        | "videoRunning"
        | "videoStopping"
        | "videoStopRequested"
        | "videoProgress"
        | "videoBatchItems"
        | "videoBatchDialogOpen"
      >
    >,
  ) => void;
  setTranslating: (v: boolean) => void;
  setTranslateProgress: (p: { done: number; total: number } | null) => void;
  setWorkspaceTab: (tab: WorkspaceTab) => void;
  setExporting: (v: boolean) => void;
  setExportProgress: (p: { done: number; total: number } | null) => void;
  updateCaptionLayer: (id: string, patch: Partial<CaptionLayer>) => void;
  addCaptionLayer: (language: string) => void;
  removeCaptionLayer: (id: string) => void;
  resetCaptionLayer: (id: string) => void;
  selectCaptionLayer: (id: string) => void;
  requestStopTranslation: () => void;
  setCurrentTime: (t: number) => void;
  setBlocks: (blocks: SubtitleBlock[]) => void;
  toggleBlockSelected: (id: string) => void;
  selectAllBlocks: () => void;
  clearBlockSelection: () => void;
  invertBlockSelection: () => void;
  editText: (id: string, text: string) => void;
  editTranslation: (id: string, lang: string, text: string) => void;
  applyTranslationBatch: (
    lang: string,
    indices: number[],
    results: Map<number, string>,
  ) => void;
  dropLanguage: (lang: string) => void;
  mergePrev: (id: string) => void;
  mergeNext: (id: string) => void;
  split: (id: string, wordIndex?: number) => void;
  cutAtCaret: (id: string, caret: number | null) => void;
  setTimes: (id: string, start: number, end: number) => void;
  remove: (id: string) => void;
  /** Replace the whole list in one undoable step (replace-all, batch retiming). */
  applyBulkEdit: (blocks: SubtitleBlock[], label?: TKey) => void;
  undo: () => void;
  redo: () => void;
  saveSettings: (s: Settings) => void;
  setLayout: (layout: Layout) => void;
  setTheme: (theme: ThemeMode) => void;
  setUiFont: (uiFont: UiFontId) => void;
  setShowWaveform: (v: boolean) => void;
  setShowProcessPanel: (v: boolean) => void;
  setPaneWidth: (
    pane: "sidebarWidth" | "processWidth" | "mediaHeight",
    px: number,
  ) => void;
  setProject: (id: number | null, name: string) => void;
  setEnv: (env: Partial<AppState["env"]>) => void;
  closeWorkspace: () => void;
}

let logId = 0;

/**
 * One undoable edit: record the list as it was, then swap in the new one.
 * A change that leaves every value where it was records nothing, so undo never
 * has a step that does nothing visible. `coalesce` groups a run of changes —
 * keystrokes in one block, a burst of arrow-key nudges — into a single step.
 */
function edit(
  state: Pick<AppState, "blocks" | "history">,
  next: SubtitleBlock[],
  label: TKey,
  coalesce: string | null = null,
): Partial<AppState> {
  if (sameBlockList(state.blocks, next)) return {};
  return {
    blocks: next,
    history: record(state.history, state.blocks, label, { coalesce }),
  };
}

export const useAppStore = create<AppState>((set) => ({
  mediaPath: null,
  mediaUrl: null,
  mediaKind: "video",
  blocks: [],
  selectedBlockIds: [],
  log: [],
  generating: false,
  progress: null,
  alignTranscript: "",
  alignRunning: false,
  alignProgress: null,
  subtitlePath: null,
  batchItems: [],
  batchRunning: false,
  batchStopping: false,
  batchStartRequested: false,
  batchAlignItems: [],
  batchAlignRunning: false,
  batchAlignStopping: false,
  videoAudioPath: "",
  videoPhotoPath: "",
  videoPhotoPaths: [],
  videoUse16x9: true,
  videoUse1x1: true,
  videoUse9x16: true,
  videoLayouts16x9: ["blend", "card-left", "card-right", "card-top", "mini-top"],
  videoLayouts1x1: ["blend", "card-top", "mini-top"],
  videoLayouts9x16: ["blend", "card-top", "mini-top"],
  videoThemes16x9: ["procedural"],
  videoThemes1x1: ["procedural"],
  videoThemes9x16: ["procedural"],
  videoStyle16x9: DEFAULT_LONG_STYLE,
  videoStyle1x1: DEFAULT_SHORT_STYLE,
  videoStyle9x16: DEFAULT_SHORT_STYLE,
  videoIntroCard: true,
  videoIntroCue: 1,
  videoFont: "sarabun",
  videoCycleSecs: 45,
  videoEncoder: "auto",
  videoTitle: "",
  videoSpeaker: "",
  videoOutDir: "",
  videoOutName: "",
  videoStripEpisodePrefix: false,
  videoNotifySound: true,
  videoFps: 30,
  videoRunning: false,
  videoStopping: false,
  videoStopRequested: false,
  videoProgress: null,
  videoBatchItems: [],
  videoBatchDialogOpen: false,
  translating: false,
  translateProgress: null,
  workspaceTab: "blocks",
  captionSelectedLayer: null,
  exporting: false,
  exportProgress: null,
  translateStopRequested: false,
  currentTime: 0,
  history: emptyHistory<SubtitleBlock[], TKey>(),
  settings: loadSettings(),
  projectId: null,
  projectName: "Untitled project",
  env: { ffmpeg: null, dbSchema: null },

  setMedia: (path, url, kind) =>
    set({
      mediaPath: path,
      mediaUrl: url,
      mediaKind: kind,
      blocks: [],
      subtitlePath: null,
      history: emptyHistory<SubtitleBlock[], TKey>(),
    }),
  appendLog: (message, status = "info") =>
    set((s) => ({
      log: [
        ...s.log,
        {
          id: ++logId,
          time: new Date().toLocaleTimeString(),
          message,
          status,
        },
      ],
    })),
  setGenerating: (generating) => set({ generating }),
  setProgress: (progress) => set({ progress }),
  setAlignTranscript: (alignTranscript) => set({ alignTranscript }),
  setAlignRunning: (alignRunning) => set({ alignRunning }),
  setAlignProgress: (alignProgress) => set({ alignProgress }),
  setSubtitlePath: (subtitlePath) => set({ subtitlePath }),
  setBatchField: (patch) => set(patch),
  setVideoField: (patch) => set(patch),
  // Starting a run clears any stop left over from the previous one.
  setTranslating: (translating) =>
    set(translating ? { translating, translateStopRequested: false } : { translating }),
  setTranslateProgress: (translateProgress) => set({ translateProgress }),
  setWorkspaceTab: (workspaceTab) => set({ workspaceTab }),
  setExporting: (exporting) => set({ exporting }),
  setExportProgress: (exportProgress) => set({ exportProgress }),
  updateCaptionLayer: (id, patch) =>
    set((s) => {
      const settings = {
        ...s.settings,
        captionLayers: s.settings.captionLayers.map((l) =>
          l.id === id ? { ...l, ...patch } : l,
        ),
      };
      persistSettings(settings);
      return { settings };
    }),
  addCaptionLayer: (language) =>
    set((s) => {
      const layer = makeCaptionLayer({
        language,
        posY: nextLayerPosY(s.settings.captionLayers),
      });
      const settings = {
        ...s.settings,
        captionLayers: [...s.settings.captionLayers, layer],
      };
      persistSettings(settings);
      return { settings, captionSelectedLayer: layer.id };
    }),
  removeCaptionLayer: (id) =>
    set((s) => {
      // Never leave the studio with nothing to style.
      const rest = s.settings.captionLayers.filter((l) => l.id !== id);
      const captionLayers = rest.length > 0 ? rest : [makeCaptionLayer()];
      const settings = { ...s.settings, captionLayers };
      persistSettings(settings);
      return {
        settings,
        captionSelectedLayer:
          s.captionSelectedLayer === id ? captionLayers[0].id : s.captionSelectedLayer,
      };
    }),
  selectCaptionLayer: (captionSelectedLayer) => set({ captionSelectedLayer }),
  resetCaptionLayer: (id) =>
    set((s) => {
      const settings = {
        ...s.settings,
        captionLayers: s.settings.captionLayers.map((l) =>
          l.id === id
            ? makeCaptionLayer({ id: l.id, language: l.language, posY: l.posY })
            : l,
        ),
      };
      persistSettings(settings);
      return { settings };
    }),
  requestStopTranslation: () => set({ translateStopRequested: true }),
  setCurrentTime: (currentTime) => set({ currentTime }),
  // A fresh list (open, generate) belongs to another document: nothing before
  // it is worth stepping back into.
  setBlocks: (blocks) =>
    set({
      blocks,
      selectedBlockIds: [],
      history: emptyHistory<SubtitleBlock[], TKey>(),
    }),
  toggleBlockSelected: (id) =>
    set((s) => ({
      selectedBlockIds: s.selectedBlockIds.includes(id)
        ? s.selectedBlockIds.filter((x) => x !== id)
        : [...s.selectedBlockIds, id],
    })),
  selectAllBlocks: () =>
    set((s) => ({ selectedBlockIds: s.blocks.map((b) => b.id) })),
  clearBlockSelection: () => set({ selectedBlockIds: [] }),
  invertBlockSelection: () =>
    set((s) => {
      const sel = new Set(s.selectedBlockIds);
      return {
        selectedBlockIds: s.blocks.filter((b) => !sel.has(b.id)).map((b) => b.id),
      };
    }),
  applyBulkEdit: (blocks, label = "history.bulk") =>
    set((s) => edit(s, blocks, label)),
  undo: () =>
    set((s) => {
      const step = undoStep(s.history, s.blocks);
      return step ? { blocks: step.state, history: step.history } : {};
    }),
  redo: () =>
    set((s) => {
      const step = redoStep(s.history, s.blocks);
      return step ? { blocks: step.state, history: step.history } : {};
    }),
  editText: (id, text) =>
    set((s) =>
      edit(s, updateBlockText(s.blocks, id, text), "history.text", `text:${id}`),
    ),
  editTranslation: (id, lang, text) =>
    set((s) =>
      edit(
        s,
        updateBlockTranslation(s.blocks, id, lang, text),
        "history.translationText",
        `translation:${id}:${lang}`,
      ),
    ),
  applyTranslationBatch: (lang, indices, results) =>
    set((s) =>
      edit(
        s,
        applyTranslations(s.blocks, lang, indices, results),
        "history.translate",
      ),
    ),
  dropLanguage: (lang) =>
    set((s) => edit(s, stripLanguage(s.blocks, lang), "history.dropLanguage")),
  mergePrev: (id) =>
    set((s) => edit(s, mergeWithPrevious(s.blocks, id), "history.merge")),
  mergeNext: (id) =>
    set((s) => edit(s, mergeWithNext(s.blocks, id), "history.merge")),
  split: (id, wordIndex) =>
    set((s) => edit(s, splitBlock(s.blocks, id, wordIndex), "history.cut")),
  cutAtCaret: (id, caret) =>
    set((s) => edit(s, cutBlockAtCaret(s.blocks, id, caret), "history.cut")),
  setTimes: (id, start, end) =>
    set((s) =>
      edit(
        s,
        setBlockTimes(s.blocks, id, start, end),
        "history.times",
        `times:${id}`,
      ),
    ),
  remove: (id) => set((s) => edit(s, removeBlock(s.blocks, id), "history.delete")),
  saveSettings: (settings) => {
    persistSettings(settings);
    set({ settings });
  },
  setLayout: (layout) =>
    set((s) => {
      const settings = { ...s.settings, layout };
      persistSettings(settings);
      return { settings };
    }),
  setTheme: (theme) =>
    set((s) => {
      const settings = { ...s.settings, theme };
      persistSettings(settings);
      return { settings };
    }),
  setUiFont: (uiFont) =>
    set((s) => {
      const settings = { ...s.settings, uiFont };
      persistSettings(settings);
      return { settings };
    }),
  setShowWaveform: (showWaveform) =>
    set((s) => {
      const settings = { ...s.settings, showWaveform };
      persistSettings(settings);
      return { settings };
    }),
  setShowProcessPanel: (showProcessPanel) =>
    set((s) => {
      const settings = { ...s.settings, showProcessPanel };
      persistSettings(settings);
      return { settings };
    }),
  setPaneWidth: (pane, px) =>
    set((s) => {
      const settings = { ...s.settings, [pane]: Math.round(px) };
      persistSettings(settings);
      return { settings };
    }),
  setProject: (projectId, projectName) => set({ projectId, projectName }),
  setEnv: (env) => set((s) => ({ env: { ...s.env, ...env } })),
  // Settings and the process log survive: they describe the app, not the work.
  closeWorkspace: () =>
    set({
      mediaPath: null,
      mediaUrl: null,
      mediaKind: "video",
      blocks: [],
      history: emptyHistory<SubtitleBlock[], TKey>(),
      currentTime: 0,
      progress: null,
      translateProgress: null,
      exportProgress: null,
      workspaceTab: "blocks",
      subtitlePath: null,
      projectId: null,
      projectName: "Untitled project",
    }),
}));

/** Replace the bootstrap settings with the durable SQLite copy, if there is one. */
export async function hydrateSettings(): Promise<void> {
  const raw = await getSetting(SETTINGS_KEY);
  if (!raw) return;
  const stored = JSON.parse(raw) as Partial<Settings>;
  useAppStore.setState((s) => ({ settings: mergeSettings(s.settings, stored) }));
}

// Dev-only handle so tooling/agents can drive the store from the console.
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__store = useAppStore;
}
