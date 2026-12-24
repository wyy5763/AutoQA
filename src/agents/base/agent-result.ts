import type { AgentResult, AgentResultStatus, AgentType, TraceabilityEntry } from "./types.js";
import { validateAgainstSchema } from "./schema-validator.js";

export interface AgentExecutionOutcome {
  status?: AgentResultStatus;
  summary: string;
  outputRef: string | null;
  outputRefs?: string[];
  warnings?: string[];
  unknowns?: string[];
  nextAction?: string | null;
  traceability?: TraceabilityEntry[];
  metrics?: Record<string, unknown>;
}

export function buildAgentResult(
  agentType: AgentType,
  outcome: AgentExecutionOutcome,
  createdAt: string
): AgentResult {
  const result: AgentResult = {
    schemaVersion: 1,
    agentType,
    status: outcome.status ?? "completed",
    summary: outcome.summary,
    outputRef: outcome.outputRef,
    warnings: outcome.warnings ?? [],
    unknowns: outcome.unknowns ?? [],
    nextAction: outcome.nextAction ?? null,
    traceability: outcome.traceability ?? [],
    createdAt
  };
  if (outcome.outputRefs !== undefined) result.outputRefs = outcome.outputRefs;
  if (outcome.metrics !== undefined) result.metrics = outcome.metrics;
  return validateAgainstSchema<AgentResult>("agent-result.schema.json", result, `${agentType} result`);
}
