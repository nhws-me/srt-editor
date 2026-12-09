export interface GlossaryRule {
  wrong: string;
  right: string;
}

export interface ParsedGlossary {
  rules: GlossaryRule[];
  vocabTerms: string[];
}

/**
 * Parse glossary text:
 * - Lines with `=>`, `->`, or `=` define auto-correct pairs (`wrong => right`).
 * - Other non-empty lines (or comma-separated terms) become Whisper vocabulary hints.
 */
export function parseGlossary(raw: string): ParsedGlossary {
  const rules: GlossaryRule[] = [];
  const vocabTerms: string[] = [];

  for (const line of raw.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const match = /^(.+?)\s*(?:=>|->|=)\s*(.+)$/.exec(trimmed);
    if (match) {
      const wrong = match[1].trim();
      const right = match[2].trim();
      if (wrong && right) {
        rules.push({ wrong, right });
        vocabTerms.push(right);
      }
      continue;
    }

    for (const part of trimmed.split(",")) {
      const term = part.trim();
      if (term) vocabTerms.push(term);
    }
  }

  // Apply longer source phrases first so shorter ones don't shadow them.
  rules.sort((a, b) => b.wrong.length - a.wrong.length);
  return { rules, vocabTerms: [...new Set(vocabTerms)] };
}

/** Replace all configured `wrong => right` terms in the transcript text. */
export function applyGlossaryReplacements(
  text: string,
  rules: GlossaryRule[],
): string {
  let out = text;
  for (const { wrong, right } of rules) {
    if (!wrong) continue;
    out = out.split(wrong).join(right);
  }
  return out;
}

/** Format vocabulary terms into a Whisper `initial_prompt` string. */
export function buildWhisperInitialPrompt(vocabTerms: string[]): string {
  if (vocabTerms.length === 0) return "";
  return `คำศัพท์เฉพาะทาง: ${vocabTerms.join(", ")}`;
}
