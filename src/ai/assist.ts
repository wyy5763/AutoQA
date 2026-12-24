import { generateStructured } from "./structured-output.js";
import { AIProviderError, type AIProvider, type AIUsageTotals } from "./types.js";
import { getSchemaValidator } from "../agents/base/schema-validator.js";
import type { TraceabilityEntry } from "../agents/base/types.js";

export interface AIAssistRequest {
  agentType: string;
  stage: string;
  systemPrompt: string;
  userPrompt: string;
  /** Schema file under schemas/, e.g. ai-test-design.schema.json. */
  schemaFile: string;
  maxRepairAttempts?: number | undefined;
  temperature?: number | undefined;
  /** Prompt version recorded in the trace note for auditability. */
  promptVersion?: string | undefined;
  signal?: AbortSignal | undefined;
  trace?: TraceabilityEntry[] | undefined;
}

export type AIAssistStatus = "used" | "skipped" | "unavailable" | "budget" | "cancelled";

export interface AIAssistResult<T> {
  status: AIAssistStatus;
  data?: T;
  model?: string;
  errorCode?: string;
  message?: string;
}

export interface AIAssistOptions {
  provider?: AIProvider;
  maxCalls?: number;
  now?: () => Date;
}

/**
 * Thin, budget-aware helper wrapping a provider for the six agents.
 * AI is always advisory: failures never throw, they are reported as a
 * degraded status so deterministic agent logic stays authoritative.
 */
export class AIAssist {
  private readonly provider: AIProvider | undefined;
  private readonly maxCalls: number | undefined;
  private readonly now: () => Date;
  private callCount = 0;
  private usedCount = 0;
  private failureCount = 0;
  private inputTokens = 0;
  private outputTokens = 0;

  constructor(options: AIAssistOptions = {}) {
    this.provider = options.provider;
    this.maxCalls = options.maxCalls;
    this.now = options.now ?? (() => new Date());
  }

  get enabled(): boolean {
    return this.provider !== undefined;
  }

  get providerName(): string {
    return this.provider?.name ?? "none";
  }

  get calls(): number {
    return this.callCount;
  }

  usage(): AIUsageTotals {
    return {
      calls: this.callCount,
      failures: this.failureCount,
      promptChars: 0,
      responseChars: 0,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens
    };
  }

  private recordTrace(request: AIAssistRequest, status: AIAssistStatus, model?: string, note?: string): void {
    const version = request.promptVersion ? `promptVersion=${request.promptVersion}` : undefined;
    const combined = [version, note].filter((item): item is string => item !== undefined && item.length > 0).join("; ");
    const entry: TraceabilityEntry = {
      artifact: "ai-suggestion",
      agentType: request.agentType,
      stage: request.stage,
      aiUsed: status === "used",
      note: model !== undefined ? `model=${model}${combined ? `; ${combined}` : ""}` : combined || `status=${status}`
    };
    if (model !== undefined) entry.model = model;
    if (request.trace !== undefined) request.trace.push(entry);
  }

  /**
   * Requests a structured suggestion. Returns `skipped` when no provider is
   * configured, `budget` when the AI call budget is exhausted, `cancelled`
   * when the signal is aborted and `unavailable` on any provider/parse error.
   */
  async suggest<T>(request: AIAssistRequest): Promise<AIAssistResult<T>> {
    if (!this.provider) {
      this.recordTrace(request, "skipped", undefined, "AI provider not configured");
      return { status: "skipped" };
    }
    if (request.signal?.aborted) {
      this.recordTrace(request, "cancelled");
      return { status: "cancelled", errorCode: "CANCELLED", message: "AI suggestion cancelled" };
    }
    if (this.maxCalls !== undefined && this.callCount >= this.maxCalls) {
      this.recordTrace(request, "budget", undefined, `max AI calls ${this.maxCalls} exceeded`);
      return {
        status: "budget",
        errorCode: "BUDGET_EXCEEDED",
        message: `AI call budget exhausted (max ${this.maxCalls})`
      };
    }
    this.callCount += 1;
    try {
      const validator = getSchemaValidator<T>(request.schemaFile);
      const structured = await generateStructured<T>(
        this.provider,
        {
          systemPrompt: request.systemPrompt,
          userPrompt: request.userPrompt,
          responseSchema: { type: "object" },
          agentType: request.agentType,
          stage: request.stage,
          callId: `ai-${request.agentType}-${this.callCount}`,
          ...(request.signal !== undefined ? { signal: request.signal } : {})
        },
        validator,
        {
          maxRepairAttempts: request.maxRepairAttempts ?? 2,
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          agentType: request.agentType,
          stage: request.stage,
          ...(request.signal !== undefined ? { signal: request.signal } : {})
        }
      );
      this.usedCount += 1;
      const usage = structured.raw.usage;
      if (usage?.inputTokens !== undefined) this.inputTokens += usage.inputTokens;
      if (usage?.outputTokens !== undefined) this.outputTokens += usage.outputTokens;
      const model = structured.raw.model ?? this.provider.name;
      this.recordTrace(request, "used", model, `repairAttempts=${structured.repairAttempts}`);
      return { status: "used", data: structured.data, model };
    } catch (cause) {
      if (cause instanceof AIProviderError && cause.code === "CANCELLED") {
        this.recordTrace(request, "cancelled", undefined, cause.message);
        return { status: "cancelled", errorCode: cause.code, message: cause.message };
      }
      this.failureCount += 1;
      const errorCode = cause instanceof AIProviderError ? cause.code : "UNAVAILABLE";
      const message = cause instanceof Error ? cause.message : String(cause);
      this.recordTrace(request, "unavailable", undefined, `${errorCode}: ${message}`);
      return { status: "unavailable", errorCode, message };
    }
  }

  /** Number of successfully used suggestions. */
  get used(): number {
    return this.usedCount;
  }
}
