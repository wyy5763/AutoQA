import type { AgentType, AgentLogEvent, TraceabilityEntry } from "./types.js";
import type { AIAssist } from "../../ai/assist.js";

export interface AgentContext {
  projectId: string;
  taskId: string;
  agentType: AgentType;
  stage: string;
  round: number;
  /** Task workspace root (projectId/taskId scoped). */
  workspaceDir: string;
  /** Directory where this agent writes its artifacts. */
  artifactsDir: string;
  now: () => Date;
  signal?: AbortSignal;
  ai?: AIAssist;
  log?: (event: AgentLogEvent) => void;
  /** Shared traceability entries collected for this agent run. */
  trace?: TraceabilityEntry[];
  /** Per-agent-call budget for generated cases (0/undefined = unlimited). */
  maxCases?: number;
  /** Previous round artifacts directory, used for retest rounds. */
  previousRoundDir?: string;
}

/** Env-independent default context for standalone agent calls/tests. */
export function createAgentContext(input: {
  projectId: string;
  taskId?: string;
  agentType: AgentType;
  stage: string;
  round?: number;
  workspaceDir: string;
  artifactsDir: string;
  now?: () => Date;
  signal?: AbortSignal;
  ai?: AIAssist;
  log?: (event: AgentLogEvent) => void;
  trace?: TraceabilityEntry[];
  maxCases?: number;
  previousRoundDir?: string;
}): AgentContext {
  const context: AgentContext = {
    projectId: input.projectId,
    taskId: input.taskId ?? `${input.projectId}-local`,
    agentType: input.agentType,
    stage: input.stage,
    round: input.round ?? 1,
    workspaceDir: input.workspaceDir,
    artifactsDir: input.artifactsDir,
    now: input.now ?? (() => new Date())
  };
  if (input.signal !== undefined) context.signal = input.signal;
  if (input.ai !== undefined) context.ai = input.ai;
  if (input.log !== undefined) context.log = input.log;
  if (input.trace !== undefined) context.trace = input.trace;
  if (input.maxCases !== undefined) context.maxCases = input.maxCases;
  if (input.previousRoundDir !== undefined) context.previousRoundDir = input.previousRoundDir;
  return context;
}

export function emitAgentLog(context: AgentContext, event: AgentLogEvent): void {
  context.log?.({ ...event, agentType: event.agentType ?? context.agentType, stage: event.stage ?? context.stage });
}
