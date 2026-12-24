import {
  AgentCancelledError,
  AgentError,
  AgentInputError,
  AgentValidationError,
  throwIfAborted
} from "./agent-errors.js";
import type { AgentContext } from "./agent-context.js";
import { buildAgentResult, type AgentExecutionOutcome } from "./agent-result.js";
import type { AgentResult, AgentResultBlocker, AgentType, TraceabilityEntry } from "./types.js";

/**
 * Base class for the six business agents. It standardises tracing, result
 * protocol validation and error mapping while leaving the business logic to
 * `execute`.
 */
export abstract class BaseAgent<I> {
  abstract readonly agentType: AgentType;
  abstract readonly description: string;

  async run(input: I, context: AgentContext): Promise<AgentResult> {
    const startedAt = context.now();
    const trace: TraceabilityEntry[] = context.trace ?? [];
    try {
      throwIfAborted(context.signal);
      const outcome = await this.execute(input, context, trace);
      throwIfAborted(context.signal);
      const result = buildAgentResult(
        this.agentType,
        { ...outcome, traceability: outcome.traceability ?? trace },
        startedAt.toISOString()
      );
      return result;
    } catch (cause) {
      const warnings: string[] = [];
      let status: AgentResult["status"] = "failed";
      let summary = "Agent failed";
      const blockers: AgentResultBlocker[] = [];
      if (cause instanceof AgentCancelledError || context.signal?.aborted) {
        status = "cancelled";
        summary = "Agent cancelled";
        warnings.push("error: CANCELLED");
      } else if (cause instanceof AgentValidationError) {
        warnings.push(`error: ${cause.code}: ${cause.message}`);
        summary = `Agent output failed schema validation`;
        blockers.push({ code: cause.code, message: cause.message });
      } else if (cause instanceof AgentInputError) {
        status = "needs_input";
        warnings.push(`error: ${cause.code}: ${cause.message}`);
        summary = cause.message;
        blockers.push(buildErrorBlocker(cause));
      } else if (cause instanceof AgentError) {
        if (cause.code === "AGENT_BLOCKED") status = "blocked";
        warnings.push(`error: ${cause.code}: ${cause.message}`);
        summary = cause.message;
        blockers.push(buildErrorBlocker(cause));
      } else {
        const message = cause instanceof Error ? cause.message : String(cause);
        warnings.push(`error: ${message}`);
        summary = `Agent failed: ${message}`;
        blockers.push({ code: "AGENT_FAILED", message });
      }
      const outcome: AgentExecutionOutcome = {
        status,
        summary,
        outputRef: null,
        warnings,
        unknowns: [],
        nextAction: null,
        traceability: trace
      };
      if (blockers.length > 0) outcome.blockers = blockers;
      return buildAgentResult(this.agentType, outcome, startedAt.toISOString());
    }
  }

  protected abstract execute(
    input: I,
    context: AgentContext,
    trace: TraceabilityEntry[]
  ): Promise<AgentExecutionOutcome>;
}

function buildErrorBlocker(cause: AgentError): AgentResultBlocker {
  const blocker: AgentResultBlocker = { code: cause.code, message: cause.message };
  const missing = cause.details?.missingInputs;
  if (Array.isArray(missing)) {
    const inputs = missing.filter((item): item is string => typeof item === "string");
    if (inputs.length > 0) blocker.missingInputs = inputs;
  }
  return blocker;
}
