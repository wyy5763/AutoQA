import type { EgoRuntimeAdapter } from "../../ego/contracts.js";
import type { FailureCategory } from "../../judgment/failure-classifier.js";
import type { TestStatus } from "../../core/types.js";
import type { Priority } from "../base/types.js";

export interface ExecutionApproval {
  caseId: string;
  approvalId: string;
  approvedBy?: string;
  /** ISO timestamp when the approval was recorded; used to prove re-approval after a case changed. */
  approvedAt?: string;
}

export interface ApprovalRecord {
  caseId: string;
  approvalId: string;
  approvedBy?: string;
  approvedAt?: string;
}

export interface EnvironmentMetadata {
  environment: string;
  baseUrl: string | null;
  runtimeName?: string;
  runtimeVersion?: string;
}

export interface ExecutionCaseResultRecord {
  caseId: string;
  /** Stable content hash of the executed case; reuse requires the same caseVersion. */
  caseVersion?: string;
  /** Stable fingerprint of the execution environment; reuse requires the same environmentFingerprint. */
  environmentFingerprint?: string;
  title: string;
  priority?: Priority;
  risk: "safe" | "caution" | "destructive";
  scenarioId?: string;
  runId: string;
  status: TestStatus;
  environment: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  evidenceCount: number;
  assertionCount: number;
  failedAssertionCount: number;
  diagnosisCategory?: FailureCategory;
  error?: string;
  resultPath?: string;
  evidenceIndexPath?: string;
  eventsPath?: string;
  evidencePaths?: string[];
  blockedByApproval?: boolean;
  blockedStage?: "risk" | "secrets" | "dsl";
  reused?: boolean;
  reusedFromRound?: number;
}

export interface ExecutionCounts {
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  executed: number;
  reused: number;
}

export interface ApprovalRequest {
  caseId: string;
  risk: "caution" | "destructive";
  title: string;
  /** Never contains step values / secrets; action and target only. */
  stepsSummary: string;
  approvalId: string;
}

export interface ExecutionSummaryFile {
  schemaVersion: 1;
  projectId: string;
  taskId: string;
  round: number;
  generatedAt: string;
  environment: string;
  baseUrl?: string;
  /** Fingerprint of project + environment + normalized baseUrl; legacy summaries may omit it. */
  environmentFingerprint?: string;
  environmentMetadata?: EnvironmentMetadata;
  counts: ExecutionCounts;
  requiresApproval: string[];
  approvalRequests?: ApprovalRequest[];
  results: ExecutionCaseResultRecord[];
  warnings: string[];
  unknowns: string[];
  cancelled?: boolean;
}

export interface TestExecutionAgentInput {
  /** test-cases.json produced by the Test Design Agent. */
  casesFile: string;
  environment?: string;
  baseUrl?: string;
  /** Injected Ego runtime; the agent never creates a browser process itself. */
  runtime?: EgoRuntimeAdapter;
  /** Evidence output directory (default <artifactsDir>/evidence). */
  evidenceDir?: string;
  /** FileResultStore base directory (default <artifactsDir>/runs). */
  resultsDir?: string;
  allowCaution?: boolean;
  allowDestructive?: boolean;
  approvals?: ExecutionApproval[];
  env?: Record<string, string | undefined>;
  ignoreHTTPSErrors?: boolean;
  maskSelectors?: string[];
  /** Previous round execution summary; results for unchanged cases in the same environment are reused. */
  previousExecutionFile?: string;
  /** When true no historical result is reused (used when the task's environment input changed). */
  disableReuse?: boolean;
  /** Test-environment only helpful flag: validate/preflight without browser actions. */
  dryRun?: boolean;
}

export interface TestExecutionAgentOutput {
  summaryFile: string;
  summary: ExecutionSummaryFile;
}
