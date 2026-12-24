export interface PromptRenderOptions {
  maxValueChars?: number;
}

/**
 * Replaces `{{name}}` placeholders. Unknown placeholders are left untouched so
 * prompt drift is visible instead of silently disappearing.
 */
export function renderPrompt(
  template: string,
  vars: Record<string, string | number | boolean | undefined>,
  options: PromptRenderOptions = {}
): string {
  const maxChars = options.maxValueChars ?? 60_000;
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
    const value = vars[key];
    if (value === undefined) return match;
    const text = String(value);
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n...[truncated]` : text;
  });
}

export function renderJsonBlock(value: unknown, maxChars = 40_000): string {
  let text: string;
  try {
    text = JSON.stringify(value, null, 2) ?? "null";
  } catch {
    text = String(value);
  }
  if (text.length > maxChars) {
    return `${text.slice(0, maxChars)}\n...[truncated ${text.length - maxChars} chars]`;
  }
  return text;
}

export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n...[truncated ${text.length - maxChars} chars]`;
}
