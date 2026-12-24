export type AgentType =
  | "requirement_analysis"
  | "page_exploration"
  | "test_design"
  | "test_execution"
  | "quality_assessment"
  | "test_report";

export type StageName =
  | "REQUIREMENT_ANALYSIS"
  | "PAGE_EXPLORATION"
  | "TEST_DESIGN"
  | "DESIGN_GATE"
  | "TEST_EXECUTION"
  | "QUALITY_ASSESSMENT"
  | "TEST_REPORT";

export type WorkflowStage = StageName | "RETEST_REQUIRED" | "COMPLETED";

export type AgentTaskStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "blocked"
  | "cancelled"
  | "waiting_approval"
  | "needs_input";

export type AgentResultStatus = "completed" | "failed" | "blocked" | "cancelled" | "needs_input";

export type Priority = "P0" | "P1" | "P2" | "P3";

/**
 * Uniform task protocol shared by every agent (schemas/agent-task.schema.json).
 */
export interface AgentTask {
  schemaVersion?: 1;
  taskId: string;
  projectId: string;
  agentType: AgentType;
  stage: WorkflowStage;
  inputRefs: string[];
  outputRef: string | null;
  artifactRefs?: AgentArtifactRef[];
  status: AgentTaskStatus;
  priority: Priority;
  createdAt: string;
  updatedAt: string;
  agentRunId?: string;
}

export interface AgentResultBlocker {
  code: string;
  message: string;
  missingInputs?: string[];
}

export interface AgentArtifactRef {
  name: string;
  ref: string;
  schema?: string;
  note?: string;
}

export interface TraceabilityEntry {
  artifact: string;
  sourceRefs?: string[];
  evidenceRefs?: string[];
  note?: string;
  aiUsed?: boolean;
  model?: string;
  agentType?: string;
  stage?: string;
}

/**
 * Uniform result protocol shared by every agent (schemas/agent-result.schema.json).
 */
export interface AgentResult {
  schemaVersion?: 1;
  agentType: AgentType;
  status: AgentResultStatus;
  summary: string;
  outputRef: string | null;
  outputRefs?: string[];
  warnings: string[];
  unknowns: string[];
  blockers?: AgentResultBlocker[];
  evidenceRefs?: string[];
  nextAction: string | null;
  traceability: TraceabilityEntry[];
  createdAt?: string;
  metrics?: Record<string, unknown>;
}

export interface AgentLogEvent {
  type: string;
  agentType?: AgentType;
  stage?: string;
  detail?: Record<string, unknown>;
}
