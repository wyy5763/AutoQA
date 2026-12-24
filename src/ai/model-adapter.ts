import { AIProviderError, type AIProvider, type AIGenerateInput, type AIGenerateResult } from "./types.js";
import { AICallLogger, makeAICallId } from "./logging.js";

export interface OpenAIChatCompletionResponse {
  model?: string;
  choices?: Array<{
    message?: { content?: unknown };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

export interface OpenAICompatibleConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  maxRetries?: number;
  temperature?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  logger?: AICallLogger;
  /** Extra secret values that must never be sent to the model. */
  forbiddenSecrets?: string[];
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 1;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

/**
 * Real model adapter for any OpenAI-compatible chat completions endpoint.
 * API keys come only from configuration; secrets are rejected from prompts and
 * never logged.
 */
export class OpenAICompatibleProvider implements AIProvider {
  readonly name = "openai-compatible";
  private readonly config: OpenAICompatibleConfig;
  private readonly logger: AICallLogger | undefined;
  private readonly now: () => Date;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(config: OpenAICompatibleConfig) {
    if (config.apiKey.trim().length === 0) {
      throw new AIProviderError("NOT_CONFIGURED", "AI API key is required for openai-compatible provider");
    }
    if (config.baseUrl.trim().length === 0 || config.model.trim().length === 0) {
      throw new AIProviderError("NOT_CONFIGURED", "AI base URL and model are required");
    }
    this.config = config;
    this.logger = config.logger;
    this.now = config.now ?? (() => new Date());
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.sleep = config.sleep ?? defaultSleep;
  }

  private assertNoSecrets(input: AIGenerateInput): void {
    const secrets = [this.config.apiKey, ...(this.config.forbiddenSecrets ?? [])].filter(
      (secret) => secret.trim().length >= 4
    );
    for (const secret of secrets) {
      if (input.systemPrompt.includes(secret) || input.userPrompt.includes(secret)) {
        throw new AIProviderError(
          "SECRET_DETECTED",
          "Refusing to send a prompt containing a configured secret value to the model"
        );
      }
    }
  }

  async generate(input: AIGenerateInput): Promise<AIGenerateResult> {
    this.assertNoSecrets(input);
    const startedAt = this.now();
    const startMs = Date.now();
    const callId = input.callId ?? makeAICallId("ai");
    const timeoutMs = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxRetries = Math.max(0, this.config.maxRetries ?? DEFAULT_MAX_RETRIES);
    const requestBody: Record<string, unknown> = {
      model: this.config.model,
      messages: [
        { role: "system", content: input.systemPrompt },
        { role: "user", content: input.userPrompt }
      ],
      temperature: input.temperature ?? this.config.temperature ?? 0.2
    };
    if (input.responseSchema !== undefined) {
      requestBody.response_format = { type: "json_object" };
    }

    let lastError: AIProviderError | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (input.signal?.aborted) {
        const cancelled = new AIProviderError("CANCELLED", "AI request was cancelled");
        this.recordFailure(input, callId, startedAt, promptChars(input), "cancelled", cancelled);
        throw cancelled;
      }
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onAbort = (): void => controller.abort();
      input.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const response = await this.fetchImpl(`${normalizeBaseUrl(this.config.baseUrl)}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.config.apiKey}`
          },
          body: JSON.stringify(requestBody),
          signal: controller.signal
        });
        if (!response.ok) {
          const retryable = response.status === 429 || response.status >= 500;
          const text = await safeReadText(response);
          const error = new AIProviderError(
            "HTTP_ERROR",
            `AI provider returned HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ""}`,
            { status: response.status, retryable }
          );
          if (retryable && attempt < maxRetries) {
            lastError = error;
            await this.sleep(200 * (attempt + 1));
            continue;
          }
          this.recordFailure(input, callId, startedAt, promptChars(input), "error", error);
          throw error;
        }
        const payload = (await response.json()) as OpenAIChatCompletionResponse;
        const content = payload.choices?.[0]?.message?.content;
        if (typeof content !== "string" || content.trim().length === 0) {
          const error = new AIProviderError("INVALID_RESPONSE", "AI response did not contain choices[0].message.content");
          this.recordFailure(input, callId, startedAt, promptChars(input), "error", error);
          throw error;
        }
        const model = typeof payload.model === "string" && payload.model.length > 0 ? payload.model : this.config.model;
        const usage: { inputTokens?: number; outputTokens?: number } = {};
        if (typeof payload.usage?.prompt_tokens === "number") usage.inputTokens = payload.usage.prompt_tokens;
        if (typeof payload.usage?.completion_tokens === "number") usage.outputTokens = payload.usage.completion_tokens;
        this.logger?.record({
          callId,
          provider: this.name,
          model,
          ...(input.agentType !== undefined ? { agentType: input.agentType } : {}),
          ...(input.stage !== undefined ? { stage: input.stage } : {}),
          startedAt: startedAt.toISOString(),
          durationMs: Date.now() - startMs,
          status: "success",
          promptChars: promptChars(input),
          responseChars: content.length,
          ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
          ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {})
        });
        const result: AIGenerateResult = { content, model };
        if (Object.keys(usage).length > 0) result.usage = usage;
        return result;
      } catch (cause) {
        if (cause instanceof AIProviderError) {
          if (cause.code === "HTTP_ERROR" && lastError === cause) continue;
          throw cause;
        }
        if (timedOut) {
          const error = new AIProviderError("TIMEOUT", `AI request timed out after ${timeoutMs}ms`, {
            retryable: true,
            cause
          });
          if (attempt < maxRetries) {
            lastError = error;
            await this.sleep(200 * (attempt + 1));
            continue;
          }
          this.recordFailure(input, callId, startedAt, promptChars(input), "error", error);
          throw error;
        }
        if (input.signal?.aborted) {
          const error = new AIProviderError("CANCELLED", "AI request was cancelled", { cause });
          this.recordFailure(input, callId, startedAt, promptChars(input), "cancelled", error);
          throw error;
        }
        const error = new AIProviderError(
          attempt < maxRetries ? "UNAVAILABLE" : "UNAVAILABLE",
          `AI request failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          { retryable: true, cause }
        );
        if (attempt < maxRetries) {
          lastError = error;
          await this.sleep(200 * (attempt + 1));
          continue;
        }
        this.recordFailure(input, callId, startedAt, promptChars(input), "error", error);
        throw error;
      } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", onAbort);
      }
    }
    throw lastError ?? new AIProviderError("UNAVAILABLE", "AI request failed");
  }

  private recordFailure(
    input: AIGenerateInput,
    callId: string,
    startedAt: Date,
    promptCharacterCount: number,
    status: "error" | "cancelled",
    error: AIProviderError
  ): void {
    this.logger?.record({
      callId,
      provider: this.name,
      model: this.config.model,
      ...(input.agentType !== undefined ? { agentType: input.agentType } : {}),
      ...(input.stage !== undefined ? { stage: input.stage } : {}),
      startedAt: startedAt.toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      status,
      promptChars: promptCharacterCount,
      errorCode: error.code,
      errorMessage: error.message
    });
  }
}

function promptChars(input: AIGenerateInput): number {
  return input.systemPrompt.length + input.userPrompt.length;
}

async function safeReadText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}
