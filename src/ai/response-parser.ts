import { AIProviderError } from "./types.js";

export class AIResponseParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AIResponseParseError";
  }
}

/**
 * Extracts a JSON object from a model response. Accepts raw JSON, fenced
 * ```json blocks, or JSON embedded in surrounding prose. Arrays are rejected
 * because every P7 structured output is a JSON object.
 */
export function extractJsonObject(content: string): unknown {
  const trimmed = content.trim();
  if (trimmed.length === 0) {
    throw new AIResponseParseError("Model response is empty");
  }
  const candidates: string[] = [trimmed];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1] !== undefined) candidates.push(fence[1].trim());
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  let lastError: unknown;
  for (const candidate of candidates) {
    if (candidate.length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
      lastError = new AIResponseParseError("Model response JSON must be an object");
    } catch (cause) {
      lastError = cause;
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new AIResponseParseError(`Model response is not valid JSON: ${detail}`);
}

export function toStructuredParseError(cause: unknown): AIProviderError {
  if (cause instanceof AIProviderError) return cause;
  return new AIProviderError(
    "INVALID_RESPONSE",
    cause instanceof Error ? cause.message : String(cause),
    { cause }
  );
}
