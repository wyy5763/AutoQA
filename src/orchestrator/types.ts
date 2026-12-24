import type { AIProvider } from "../ai/types.js";
import type { EgoRuntimeAdapter } from "../ego/contracts.js";
import type { ApprovalRecord, ExecutionApproval } from "../agents/test-execution/types.js";
import type { ExploreStageOptions } from "../agents/page-exploration/types.js";
import type { AgentResult, AgentType, StageName } from "../agents/base/types.js";

export type { AgentType, StageName, ApprovalRecord, ExecutionApproval };

/** Task-level states from the P7 workflow state machine. */
export type TaskStatus =
  | "CREATED"
  | "RUNNING"
  | "RETEST_REQUIRED"
  | "WAITING_APPROVAL"
  | "NEEDS_INPUT"
  | "BLOCKED"
  | "FAILED"
  | "CANCELLED"
  | "COMPLETED";

export type StageStatus = "pending" | "running" | "completed" | "failed" | "blocked" | "cancelled" | "skipped";

export type WorkflowCurrentStage = StageName | "COMPLETED";

export interface WorkflowBudgets {
  maxRetestRounds: number;
  maxCasesPerTask: number;
  maxAICalls: number;
  stageTimeoutMs: number;
  maxTotalRunMs: number;
  maxStageRetries: number;
}

export interface StageState {
  stage: StageName;
  status: StageStatus;
  attempts: number;
  startedAt?: string;
  finishedAt?: string;
  artifacts: string[];
  agentResultRef?: string;
  error?: string;
  summary?: string;
}

/**
 * Persisted runtime statistics (schemas/workflow-state.schema.json#stats).
 * Known fields are declared explicitly; the index signature keeps forward
 * compatibility with additional custom counters.
 */
export interface WorkflowStats {
  totalRunMs?: number;
  aiCalls?: number;
  requiresApproval?: string[];
  environmentMismatch?: Record<string, unknown>;
  inputWarnings?: string[];
  retestBudgetExhausted?: Record<string, unknown>;
  failedAt?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Persisted workflow state (schemas/workflow-state.schema.json).
 * Secrets (env / tokens / passwords) are never written to this file.
 */
export interface WorkflowState {
  schemaVersion: 1;
  taskId: string;
  projectId: string;
  status: TaskStatus;
  currentStage: WorkflowCurrentStage;
  stages: StageState[];
  artifactsDir?: string;
  projectUrl?: string;
  requirementFile?: string;
  featureMapFile?: string;
  retestRounds: number;
  retestHistory: Array<Record<string, unknown>>;
  budgets: WorkflowBudgets;
  stats: WorkflowStats;
  inputs: Record<string, unknown>;
  error?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  approvals?: ApprovalRecord[];
}

export interface PersistedTaskInputs {
  environment?: string;
  baseUrl?: string;
  feature?: string;
  author?: string;
  origin?: string;
  reportsRoot?: string;
  uploadFixturePaths?: string[];
  allowCaution?: boolean;
  allowDestructive?: boolean;
  ignoreHTTPSErrors?: boolean;
  maskSelectors?: string[];
  exploreOptions?: ExploreStageOptions;
  dryRun?: boolean;
}

export interface CreateTaskOptions extends PersistedTaskInputs {
  projectId: string;
  /** Deterministic task id. Re-using an existing id loads that task instead of creating a new one. */
  taskId?: string;
  requirementFile?: string;
  requirementText?: string;
  projectUrl?: string;
  featureMapFile?: string;
  budgets?: Partial<WorkflowBudgets>;
  approvals?: ExecutionApproval[];
}

export interface CreateTaskResult {
  taskId: string;
  projectId: string;
  taskDir: string;
  state: WorkflowState;
  resumed: boolean;
  /** Non-fatal input mismatches detected while resuming an existing task (e.g. environment changed). */
  warnings?: string[];
}

export interface OrchestratorOptions {
  /** Root directory for task workspaces. Default: <cwd>/reports/_runs/test-ai */
  workspaceRoot?: string;
  /** Injected Ego runtime (the orchestrator never launches a browser on its own). */
  runtime?: EgoRuntimeAdapter;
  /** Optional lazy runtime factory, invoked only by stages that need Ego. */
  runtimeFactory?: () => Promise<EgoRuntimeAdapter>;
  /** Optional AI provider (advisory only). */
  aiProvider?: AIProvider;
  /** Secrets / test-account env passed to the runner; never persisted. */
  env?: Record<string, string | undefined>;
  now?: () => Date;
  /** Global budget overrides (task creation can override per task). */
  budgets?: Partial<WorkflowBudgets>;
  log?: (event: WorkflowEvent) => void;
}

export interface WorkflowEvent {
  type: string;
  taskId: string;
  stage?: string;
  detail?: Record<string, unknown>;
  at: string;
}

export interface RunOptions {
  /** Look up task inside this project (data isolation). */
  projectId?: string;
  signal?: AbortSignal;
  runtime?: EgoRuntimeAdapter;
  aiProvider?: AIProvider;
  env?: Record<string, string | undefined>;
  /** For failed/blocked/needs_input/cancelled tasks: reset the stage and try again. */
  resume?: boolean;
  /** Run at most N completed stage transitions in this invocation. */
  maxStages?: number;
}

export interface StageExecutionOutcome {
  status: "completed" | "failed" | "blocked" | "cancelled" | "needs_input";
  summary: string;
  artifacts: string[];
  warnings: string[];
  unknowns: string[];
  nextAction?: string | null;
  agentResult?: AgentResult;
  metrics?: Record<string, unknown>;
}

export interface TaskPaths {
  workspaceRoot: string;
  projectDir: string;
  taskDir: string;
  stateFile: string;
  eventsFile: string;
  agentTasksDir: string;
  agentResultsDir: string;
  inputsDir: string;
  roundDir: (round: number) => string;
  stageDir: (round: number, stage: StageName) => string;
  agentTaskFile: (round: number, stage: StageName) => string;
  agentResultFile: (round: number, stage: StageName) => string;
}

export class OrchestratorError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "OrchestratorError";
    this.code = code;
  }
}
