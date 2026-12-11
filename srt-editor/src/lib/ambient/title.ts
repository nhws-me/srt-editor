export function stripEpisodePrefix(title: string): string {
  return title
    .replace(/^\s*EP(?:ISODE)?[ ._-]*\d{1,4}\b\s*[-_.:–—]*\s*/i, "")
    .trim();
}
