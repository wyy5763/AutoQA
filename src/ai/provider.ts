import { AIProviderError, type AIProvider } from "./types.js";
import { OpenAICompatibleProvider } from "./model-adapter.js";
import { MockAIProvider, type MockResponder } from "./mock-provider.js";
import type { AICallLogger } from "./logging.js";

export type AIProviderMode = "none" | "openai-compatible" | "mock";

export interface CreateAIProviderOptions {
  env?: Record<string, string | undefined>;
  logger?: AICallLogger;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  mockResponder?: MockResponder;
  forbiddenSecrets?: string[];
}

export function resolveAIProviderMode(
  env: Record<string, string | undefined> = process.env
): AIProviderMode {
  const raw = (env.AUTOQA_AI_PROVIDER ?? "none").trim().toLowerCase();
  if (raw === "" || raw === "none" || raw === "off" || raw === "disabled") return "none";
  if (raw === "mock") return "mock";
  if (raw === "openai-compatible" || raw === "openai") return "openai-compatible";
  throw new AIProviderError(
    "NOT_CONFIGURED",
    `Unsupported AUTOQA_AI_PROVIDER "${env.AUTOQA_AI_PROVIDER ?? ""}" (supported: none, mock, openai-compatible)`
  );
}

/**
 * Builds a provider from environment configuration. Returns undefined when AI
 * is disabled; never hardcodes credentials.
 */
export function createAIProviderFromEnv(options: CreateAIProviderOptions = {}): AIProvider | undefined {
  const env = options.env ?? process.env;
  const mode = resolveAIProviderMode(env);
  if (mode === "none") return undefined;
  if (mode === "mock") {
    if (!options.mockResponder) {
      throw new AIProviderError("NOT_CONFIGURED", "AUTOQA_AI_PROVIDER=mock requires a mockResponder");
    }
    return new MockAIProvider(options.mockResponder);
  }
  const apiKey = (env.AUTOQA_AI_API_KEY ?? "").trim();
  const model = (env.AUTOQA_AI_MODEL ?? "").trim();
  const baseUrl = (env.AUTOQA_AI_BASE_URL ?? "https://api.openai.com/v1").trim();
  if (apiKey.length === 0) {
    throw new AIProviderError("NOT_CONFIGURED", "AUTOQA_AI_API_KEY is required when AUTOQA_AI_PROVIDER=openai-compatible");
  }
  if (model.length === 0) {
    throw new AIProviderError("NOT_CONFIGURED", "AUTOQA_AI_MODEL is required when AUTOQA_AI_PROVIDER=openai-compatible");
  }
  const timeoutRaw = Number(env.AUTOQA_AI_TIMEOUT_MS ?? "");
  const retriesRaw = Number(env.AUTOQA_AI_MAX_RETRIES ?? "");
  const config = {
    baseUrl,
    apiKey,
    model,
    ...(Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? { timeoutMs: timeoutRaw } : {}),
    ...(Number.isFinite(retriesRaw) && retriesRaw >= 0 ? { maxRetries: retriesRaw } : {}),
    ...(options.logger !== undefined ? { logger: options.logger } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.forbiddenSecrets !== undefined ? { forbiddenSecrets: options.forbiddenSecrets } : {})
  };
  return new OpenAICompatibleProvider(config);
}
