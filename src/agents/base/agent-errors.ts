export class AgentError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    options: { details?: Record<string, unknown>; missingInputs?: string[]; cause?: unknown } = {}
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AgentError";
    this.code = code;
    const details = {
      ...(options.details ?? {}),
      ...(options.missingInputs !== undefined ? { missingInputs: [...options.missingInputs] } : {})
    };
    if (Object.keys(details).length > 0) this.details = details;
  }
}

export class AgentInputError extends AgentError {
  constructor(message: string, options: { details?: Record<string, unknown>; missingInputs?: string[] } = {}) {
    super("AGENT_INPUT_INVALID", message, options);
    this.name = "AgentInputError";
  }
}

export class AgentValidationError extends AgentError {
  readonly errors: string[];

  constructor(message: string, errors: string[], options: { details?: Record<string, unknown> } = {}) {
    super("AGENT_OUTPUT_INVALID", `${message}: ${errors.join("; ")}`, options);
    this.name = "AgentValidationError";
    this.errors = errors;
  }
}

export class AgentBlockedError extends AgentError {
  constructor(message: string, options: { details?: Record<string, unknown>; missingInputs?: string[] } = {}) {
    super("AGENT_BLOCKED", message, options);
    this.name = "AgentBlockedError";
  }
}

export class AgentCancelledError extends AgentError {
  constructor(message = "Agent cancelled by signal") {
    super("AGENT_CANCELLED", message);
    this.name = "AgentCancelledError";
  }
}

export class AgentTimeoutError extends AgentError {
  constructor(stage: string, timeoutMs: number) {
    super("AGENT_STAGE_TIMEOUT", `Stage ${stage} timed out after ${timeoutMs}ms`, {
      details: { stage, timeoutMs }
    });
    this.name = "AgentTimeoutError";
  }
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AgentCancelledError();
}
