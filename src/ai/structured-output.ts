import { AIStructuredOutputError, type AIProvider, type AIGenerateInput, type AIGenerateResult } from "./types.js";
import { extractJsonObject } from "./response-parser.js";
import { renderPrompt } from "./prompt-renderer.js";
import type { AICallLogger } from "./logging.js";

export type SchemaValidator<T> = (value: unknown) => { ok: true; value: T } | { ok: false; errors: string[] };

export interface StructuredOutputOptions {
  maxRepairAttempts?: number;
  temperature?: number;
  agentType?: string;
  stage?: string;
  signal?: AbortSignal;
}

export interface StructuredOutputResult<T> {
  data: T;
  raw: AIGenerateResult;
  repairAttempts: number;
  parsedOnAttempt: number;
}

const REPAIR_PROMPT =
  "上一次响应无效：{{errors}}\n请只返回一个符合给定 JSON Schema 的 JSON 对象，不要输出任何解释或 Markdown 代码围栏。";

/**
 * Calls a provider asking for a JSON object, validates it against the supplied
 * validator, and performs a limited number of repair attempts. It never
 * fabricates a success when the model cannot produce valid output.
 */
export async function generateStructured<T>(
  provider: AIProvider,
  input: Omit<AIGenerateInput, "temperature">,
  validate: SchemaValidator<T>,
  options: StructuredOutputOptions = {}
): Promise<StructuredOutputResult<T>> {
  const maxRepairAttempts = Math.max(0, Math.min(options.maxRepairAttempts ?? 2, 5));
  const errors: string[] = [];
  let userPrompt = input.userPrompt;
  const base: Omit<AIGenerateInput, "userPrompt"> = {
    systemPrompt: input.systemPrompt,
    ...(input.responseSchema !== undefined ? { responseSchema: input.responseSchema } : {}),
    ...(input.agentType !== undefined ? { agentType: input.agentType } : {}),
    ...(input.callId !== undefined ? { callId: input.callId } : {}),
    ...(input.stage !== undefined ? { stage: input.stage } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    ...(options.signal !== undefined && input.signal === undefined ? { signal: options.signal } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {})
  };
  for (let attempt = 0; attempt <= maxRepairAttempts; attempt += 1) {
    const raw = await provider.generate({ ...base, userPrompt });
    let parsed: unknown;
    try {
      parsed = extractJsonObject(raw.content);
    } catch (cause) {
      errors.push(cause instanceof Error ? cause.message : String(cause));
      if (attempt === maxRepairAttempts) {
        throw new AIStructuredOutputError(
          `AI structured output failed after ${attempt + 1} attempt(s): ${errors.join("; ")}`,
          attempt + 1,
          errors
        );
      }
      userPrompt = `${input.userPrompt}\n\n${renderPrompt(REPAIR_PROMPT, { errors: errors.slice(-2).join("; ") })}`;
      continue;
    }
    const result = validate(parsed);
    if (result.ok) {
      return { data: result.value, raw, repairAttempts: attempt, parsedOnAttempt: attempt + 1 };
    }
    errors.push(...result.errors);
    if (attempt === maxRepairAttempts) {
      throw new AIStructuredOutputError(
        `AI structured output failed schema validation after ${attempt + 1} attempt(s): ${result.errors.join("; ")}`,
        attempt + 1,
        errors
      );
    }
    userPrompt = `${input.userPrompt}\n\n${renderPrompt(REPAIR_PROMPT, { errors: result.errors.join("; ") })}`;
  }
  throw new AIStructuredOutputError("AI structured output failed", maxRepairAttempts + 1, errors);
}

export type { AICallLogger };
