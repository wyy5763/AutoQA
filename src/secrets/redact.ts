export type Redactor = (text: string) => string;

/** Builds a replacement function that masks all resolved secret values. */
export function createRedactor(secretValues: string[]): Redactor {
  const values = secretValues
    .filter((value) => value.length > 0)
    .sort((a, b) => b.length - a.length);
  if (values.length === 0) return (text: string) => text;
  return (text: string) => {
    let result = text;
    for (const secret of values) {
      result = result.split(secret).join("***");
    }
    return result;
  };
}

/** Deeply redacts string values in JSON-like data (objects/arrays). */
export function redactUnknown<T>(value: T, redact: Redactor): T {
  if (typeof value === "string") return redact(value) as unknown as T;
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, redact)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = redactUnknown(item, redact);
    }
    return output as T;
  }
  return value;
}
