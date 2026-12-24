import {
  AgentCancelledError,
  AgentError,
  AgentInputError,
  AgentValidationError,
  throwIfAborted
} from "./agent-errors.js";
import type { AgentContext } from "./agent-context.js";
import { buildAgentResult, type AgentExecutionOutcome } from "./agent-result.js";
import type { AgentResult, AgentType, TraceabilityEntry } from "./types.js";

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
      if (cause instanceof AgentCancelledError || context.signal?.aborted) {
        status = "cancelled";
        summary = "Agent cancelled";
        warnings.push("error: CANCELLED");
      } else if (cause instanceof AgentValidationError) {
        warnings.push(`error: ${cause.code}: ${cause.message}`);
        summary = `Agent output failed schema validation`;
      } else if (cause instanceof AgentInputError) {
        status = "needs_input";
        warnings.push(`error: ${cause.code}: ${cause.message}`);
        summary = cause.message;
      } else if (cause instanceof AgentError) {
        if (cause.code === "AGENT_BLOCKED") status = "blocked";
        warnings.push(`error: ${cause.code}: ${cause.message}`);
        summary = cause.message;
      } else {
        const message = cause instanceof Error ? cause.message : String(cause);
        warnings.push(`error: ${message}`);
        summary = `Agent failed: ${message}`;
      }
      return buildAgentResult(
        this.agentType,
        { status, summary, outputRef: null, warnings, unknowns: [], nextAction: null, traceability: trace },
        startedAt.toISOString()
      );
    }
  }

  protected abstract execute(
    input: I,
    context: AgentContext,
    trace: TraceabilityEntry[]
  ): Promise<AgentExecutionOutcome>;
}
