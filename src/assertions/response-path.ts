const FORBIDDEN_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

/**
 * Parses a restricted response-field path such as `data.items[0].name`.
 * Only dotted identifiers and non-negative numeric bracket indexes are
 * accepted; prototype-chain segments are rejected. Returns undefined when the
 * path is malformed so callers can produce a deterministic validation error.
 */
export function parseResponseFieldPath(pathValue: string): string[] | undefined {
  if (pathValue.length === 0 || pathValue.length > 200) return undefined;
  const first = /^[A-Za-z_][A-Za-z0-9_]*/.exec(pathValue);
  if (!first) return undefined;
  const segments: string[] = [first[0]];
  let index = first[0].length;
  while (index < pathValue.length) {
    const char = pathValue[index];
    if (char === ".") {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(pathValue.slice(index + 1));
      if (!match) return undefined;
      segments.push(match[0]);
      index += 1 + match[0].length;
    } else if (char === "[") {
      const match = /^(\d+)\]/.exec(pathValue.slice(index + 1));
      if (!match?.[1]) return undefined;
      segments.push(String(Number(match[1])));
      index += 1 + match[0].length;
    } else {
      return undefined;
    }
  }
  if (segments.some((segment) => FORBIDDEN_SEGMENTS.has(segment))) return undefined;
  return segments;
}

export interface ResponseFieldLookup {
  found: boolean;
  value: unknown;
}

/** Reads a parsed JSON value by the restricted path without eval(). */
export function readResponseField(root: unknown, pathValue: string): ResponseFieldLookup {
  const segments = parseResponseFieldPath(pathValue);
  if (!segments) return { found: false, value: undefined };
  let current: unknown = root;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) return { found: false, value: undefined };
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return { found: false, value: undefined };
      }
      current = current[index];
    } else if (current !== null && typeof current === "object") {
      if (!Object.prototype.hasOwnProperty.call(current, segment)) {
        return { found: false, value: undefined };
      }
      current = (current as Record<string, unknown>)[segment];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: current };
}
