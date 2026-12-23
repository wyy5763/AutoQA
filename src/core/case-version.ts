import { createHash } from "node:crypto";
import type { TestCase } from "./types.js";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) output[key] = canonicalize(item);
    }
    return output;
  }
  return value;
}

/** Stable short content hash of a test case, used for history/version tracking. */
export function computeCaseVersion(testCase: TestCase): string {
  const canonical = JSON.stringify(canonicalize(testCase));
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}
