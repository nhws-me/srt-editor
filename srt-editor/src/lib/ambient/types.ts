export type AmbientFontId = "sarabun" | "ibm-plex";

export interface AmbientStyleConfig {
  activeColor: string;
  activeOpacity: number;
  inactiveColor: string;
  inactiveOpacity: number;
  portraitOpacity: number;
}

export const DEFAULT_LONG_STYLE: AmbientStyleConfig = {
  activeColor: "#ffffff",
  activeOpacity: 0.72,
  inactiveColor: "#605e60",
  inactiveOpacity: 0.78,
  portraitOpacity: 0.85,
};

export const DEFAULT_SHORT_STYLE: AmbientStyleConfig = {
  activeColor: "#ffffff",
  activeOpacity: 0.72,
  inactiveColor: "#605e60",
  inactiveOpacity: 0.78,
  portraitOpacity: 0.82,
};

export const ALL_THEME_IDS = [
  "amber",
  "midnight",
  "jade",
  "lotus",
  "saffron",
  "royal-indigo",
  "deep-teal",
  "sandalwood",
  "dawn-rose",
  "deep-emerald",
  "sapphire-dusk",
  "garnet-glow",
  "misty-slate",
  "roasted-espresso",
] as const;

export const THEME_SWATCHES: Record<string, string> = {
  amber: "#eb5a0e",
  midnight: "#265cc0",
  jade: "#168858",
  lotus: "#c4326c",
  saffron: "#e09a18",
  "royal-indigo": "#7e3ed6",
  "deep-teal": "#1492a2",
  sandalwood: "#b2683a",
  "dawn-rose": "#da565e",
  "deep-emerald": "#108e48",
  "sapphire-dusk": "#206ad4",
  "garnet-glow": "#c22234",
  "misty-slate": "#546a84",
  "roasted-espresso": "#865434",
};

export function fileStem(path: string): string {
  const file = path.split(/[\\/]/).pop() ?? "";
  return file.replace(/\.[^.]+$/, "");
}
