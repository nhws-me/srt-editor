/** Theme & UI font plumbing: tokens live in App.css, this file flips attributes. */

export type ThemeMode =
  | "dhamma"
  | "indigo"
  | "studio-dark"
  | "calm"
  | "light"
  | "dark"
  | "system";

export type UiFontId = "tahoma" | "ibm-plex" | "noto-sans" | "serif-sarabun";

export const THEME_PRESETS: Array<{ id: ThemeMode; label: string }> = [
  { id: "dhamma", label: "Dhamma (น้ำตาลทอง)" },
  { id: "indigo", label: "Indigo (ขาวม่วง)" },
  { id: "studio-dark", label: "Studio Dark (มืดเขียวมิ้นต์)" },
  { id: "calm", label: "Calm (เขียวสบายตา)" },
];

export const UI_FONT_PRESETS: Array<{ id: UiFontId; label: string; css: string }> = [
  { id: "tahoma", label: "Tahoma (เดิม)", css: '"Tahoma", sans-serif' },
  {
    id: "ibm-plex",
    label: "IBM Plex Sans Thai",
    css: '"IBM Plex Sans Thai", "IBM Plex Sans Thai Looped", "Tahoma", sans-serif',
  },
  {
    id: "noto-sans",
    label: "Noto Sans Thai",
    css: '"Noto Sans Thai", "Noto Sans Thai Looped", "Tahoma", sans-serif',
  },
  {
    id: "serif-sarabun",
    label: "Noto Serif + Sarabun",
    css: '"Sarabun", "TH Sarabun New", "Noto Serif Thai", "Tahoma", sans-serif',
  },
];

export const THEME_EVENT = "srt-theme-changed";

export function isThemeMode(v: unknown): v is ThemeMode {
  return (
    v === "dhamma" ||
    v === "indigo" ||
    v === "studio-dark" ||
    v === "calm" ||
    v === "light" ||
    v === "dark" ||
    v === "system"
  );
}

export function isUiFontId(v: unknown): v is UiFontId {
  return (
    v === "tahoma" ||
    v === "ibm-plex" ||
    v === "noto-sans" ||
    v === "serif-sarabun"
  );
}

function systemPrefersLight(): boolean {
  return globalThis.matchMedia?.("(prefers-color-scheme: light)").matches ?? false;
}

export function resolveTheme(
  mode: ThemeMode,
): "dhamma" | "indigo" | "studio-dark" | "calm" | "light" | "dark" {
  return mode === "system" ? (systemPrefersLight() ? "light" : "dark") : mode;
}

/**
 * Stamps the resolved theme on <html> and announces it, so canvas consumers
 * (the waveform reads its colors at draw time) can re-read the CSS variables.
 */
export function applyTheme(mode: ThemeMode): void {
  document.documentElement.dataset.theme = resolveTheme(mode);
  window.dispatchEvent(new Event(THEME_EVENT));
}

export function applyUiFont(fontId: UiFontId): void {
  const preset = UI_FONT_PRESETS.find((f) => f.id === fontId) ?? UI_FONT_PRESETS[0];
  document.documentElement.style.fontFamily = preset.css;
}

/**
 * Colors for canvases that cannot use `var()` directly (wavesurfer paints on
 * canvas). Read at creation and again on THEME_EVENT.
 */
export function waveColors(): {
  wave: string;
  progress: string;
  cursor: string;
} {
  const css = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) =>
    css.getPropertyValue(name).trim() || fallback;
  return {
    wave: read("--wave", "#584a3e"),
    progress: read("--wave-progress", "#d2782f"),
    cursor: read("--wave-cursor", "#f0d9c4"),
  };
}
