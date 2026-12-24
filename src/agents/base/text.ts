const ASCII_WORD = /[a-z0-9_]+/gi;
const CJK_RUN = /[\u4e00-\u9fff]+/g;

/** Normalizes text for deterministic matching (lowercase, collapsed whitespace). */
export function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Deterministic token set used for feature↔page and label matching.
 * Combines ASCII words and CJK character bigrams so Chinese labels match
 * without any external tokenizer.
 */
export function tokenize(value: string): string[] {
  const text = normalizeText(value);
  const tokens = new Set<string>();
  for (const word of text.match(ASCII_WORD) ?? []) {
    if (word.length >= 2) tokens.add(word);
  }
  for (const run of text.match(CJK_RUN) ?? []) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let index = 0; index < run.length - 1; index += 1) {
      tokens.add(run.slice(index, index + 2));
    }
  }
  return Array.from(tokens);
}

export function overlapScore(a: string, b: string): number {
  const left = new Set(tokenize(a));
  const right = new Set(tokenize(b));
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared += 1;
  }
  return shared / Math.min(left.size, right.size);
}

export function containsEither(a: string, b: string): boolean {
  const left = normalizeText(a);
  const right = normalizeText(b);
  if (left.length < 2 || right.length < 2) return false;
  return left.includes(right) || right.includes(left);
}

export function includesAnyKeyword(text: string, keywords: string[]): boolean {
  const lowered = normalizeText(text);
  return keywords.some((keyword) => lowered.includes(normalizeText(keyword)));
}

export function matchedKeywords(text: string, keywords: string[]): string[] {
  const lowered = normalizeText(text);
  return keywords.filter((keyword) => lowered.includes(normalizeText(keyword)));
}

export function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter((value) => value.trim().length > 0)));
}

export function padNumber(value: number, width = 3): string {
  return String(value).padStart(width, "0");
}
