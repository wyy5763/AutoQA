export type AIErrorCode =
  | "NOT_CONFIGURED"
  | "TIMEOUT"
  | "CANCELLED"
  | "HTTP_ERROR"
  | "INVALID_RESPONSE"
  | "UNAVAILABLE"
  | "SECRET_DETECTED"
  | "INVALID_OUTPUT"
  | "BUDGET_EXCEEDED";

export interface AIUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface AIGenerateInput {
  systemPrompt: string;
  userPrompt: string;
  responseSchema?: object;
  temperature?: number;
  signal?: AbortSignal;
  /** Optional trace metadata (not sent to the model). */
  agentType?: string;
  callId?: string;
  stage?: string;
}

export interface AIGenerateResult {
  content: string;
  usage?: AIUsage;
  model?: string;
}

export interface AIProvider {
  readonly name: string;
  generate(input: AIGenerateInput): Promise<AIGenerateResult>;
}

export class AIProviderError extends Error {
  readonly code: AIErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: AIErrorCode,
    message: string,
    options: { status?: number; retryable?: boolean; cause?: unknown } = {}
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AIProviderError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.status !== undefined) this.status = options.status;
  }
}

export class AIStructuredOutputError extends AIProviderError {
  readonly attempts: number;
  readonly validationErrors: string[];

  constructor(message: string, attempts: number, validationErrors: string[]) {
    super("INVALID_OUTPUT", message);
    this.name = "AIStructuredOutputError";
    this.attempts = attempts;
    this.validationErrors = validationErrors;
  }
}

export type AICallStatus = "success" | "error" | "cancelled";

export interface AICallLogEntry {
  callId: string;
  sequence: number;
  provider: string;
  model?: string;
  agentType?: string;
  stage?: string;
  startedAt: string;
  durationMs: number;
  status: AICallStatus;
  promptChars: number;
  responseChars?: number;
  inputTokens?: number;
  outputTokens?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface AIUsageTotals {
  calls: number;
  failures: number;
  promptChars: number;
  responseChars: number;
  inputTokens: number;
  outputTokens: number;
}
