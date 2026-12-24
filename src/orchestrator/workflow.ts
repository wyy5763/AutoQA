import type { AgentType, StageName } from "../agents/base/types.js";
import { loadKnowledge, type WorkflowDefaults } from "../knowledge/index.js";
import { validateAgainstSchema } from "../agents/base/schema-validator.js";
import type {
  PersistedTaskInputs,
  StageState,
  StageStatus,
  TaskStatus,
  WorkflowBudgets,
  WorkflowCurrentStage,
  WorkflowEvent,
  WorkflowState
} from "./types.js";

export const STAGE_SEQUENCE: readonly StageName[] = [
  "REQUIREMENT_ANALYSIS",
  "PAGE_EXPLORATION",
  "TEST_DESIGN",
  "DESIGN_GATE",
  "TEST_EXECUTION",
  "QUALITY_ASSESSMENT",
  "TEST_REPORT"
] as const;

export const STAGE_DIRECTORIES: Record<StageName, string> = {
  REQUIREMENT_ANALYSIS: "requirement-analysis",
  PAGE_EXPLORATION: "page-exploration",
  TEST_DESIGN: "test-design",
  DESIGN_GATE: "design-gate",
  TEST_EXECUTION: "test-execution",
  QUALITY_ASSESSMENT: "quality-assessment",
  TEST_REPORT: "test-report"
};

export const STAGE_AGENTS: Record<StageName, AgentType | null> = {
  REQUIREMENT_ANALYSIS: "requirement_analysis",
  PAGE_EXPLORATION: "page_exploration",
  TEST_DESIGN: "test_design",
  DESIGN_GATE: null,
  TEST_EXECUTION: "test_execution",
  QUALITY_ASSESSMENT: "quality_assessment",
  TEST_REPORT: "test_report"
};

/** Stages that are re-executed in every retest round (requirement/exploration stay from round 1). */
export const RETEST_STAGES: readonly StageName[] = [
  "TEST_DESIGN",
  "DESIGN_GATE",
  "TEST_EXECUTION",
  "QUALITY_ASSESSMENT",
  "TEST_REPORT"
] as const;

export function knowledgeDefaultBudgets(): WorkflowBudgets {
  const defaults: WorkflowDefaults = loadKnowledge().workflow.defaults;
  return {
    maxRetestRounds: defaults.maxRetestRounds,
    maxCasesPerTask: defaults.maxCasesPerTask,
    maxAICalls: defaults.maxAICalls,
    stageTimeoutMs: defaults.stageTimeoutMs,
    maxTotalRunMs: defaults.maxTotalRunMs,
    maxStageRetries: defaults.maxStageRetries
  };
}

export function mergeBudgets(
  base: WorkflowBudgets,
  ...overrides: Array<Partial<WorkflowBudgets> | undefined>
): WorkflowBudgets {
  const merged: WorkflowBudgets = { ...base };
  for (const override of overrides) {
    if (!override) continue;
    for (const key of Object.keys(merged) as Array<keyof WorkflowBudgets>) {
      const value = override[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        merged[key] = Math.floor(value);
      }
    }
  }
  return merged;
}

export function createStageStates(): StageState[] {
  return STAGE_SEQUENCE.map((stage) => ({ stage, status: "pending" as StageStatus, attempts: 0, artifacts: [] }));
}

export function nextStageAfter(stage: StageName): StageName | "COMPLETED" {
  const index = STAGE_SEQUENCE.indexOf(stage);
  if (index < 0) return "COMPLETED";
  const next = STAGE_SEQUENCE[index + 1];
  return next ?? "COMPLETED";
}

export function stageOrderIndex(stage: StageName): number {
  const index = STAGE_SEQUENCE.indexOf(stage);
  return index < 0 ? -1 : index;
}

export function isStageName(value: string): value is StageName {
  return (STAGE_SEQUENCE as readonly string[]).includes(value);
}

export function getStageState(state: WorkflowState, stage: StageName): StageState {
  const found = state.stages.find((item) => item.stage === stage);
  if (!found) {
    const created: StageState = { stage, status: "pending", attempts: 0, artifacts: [] };
    state.stages.push(created);
    return created;
  }
  return found;
}

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return status === "COMPLETED";
}

export function isResumableTaskStatus(status: TaskStatus): boolean {
  return status === "FAILED" || status === "BLOCKED" || status === "NEEDS_INPUT" || status === "CANCELLED";
}

export function firstPendingStage(state: WorkflowState): StageName | "COMPLETED" {
  for (const stage of STAGE_SEQUENCE) {
    const record = state.stages.find((item) => item.stage === stage);
    if (!record || record.status !== "completed") return stage;
  }
  return "COMPLETED";
}

/** Resets the retestable stages to pending while keeping attempts and history. */
export function resetStagesForRetest(stages: StageState[]): StageState[] {
  return stages.map((record) => {
    if (!RETEST_STAGES.includes(record.stage)) return { ...record };
    return { stage: record.stage, status: "pending" as StageStatus, attempts: record.attempts, artifacts: [] };
  });
}

export function resetStageForResume(record: StageState): StageState {
  return { stage: record.stage, status: "pending", attempts: 0, artifacts: [] };
}

export function sanitizeInputs(inputs: PersistedTaskInputs): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  const assign = (key: string, value: unknown): void => {
    if (value !== undefined) output[key] = value;
  };
  assign("environment", inputs.environment);
  assign("baseUrl", inputs.baseUrl);
  assign("feature", inputs.feature);
  assign("author", inputs.author);
  assign("origin", inputs.origin);
  assign("reportsRoot", inputs.reportsRoot);
  if (inputs.uploadFixturePaths && inputs.uploadFixturePaths.length > 0) {
    output.uploadFixturePaths = [...inputs.uploadFixturePaths];
  }
  assign("allowCaution", inputs.allowCaution);
  assign("allowDestructive", inputs.allowDestructive);
  assign("ignoreHTTPSErrors", inputs.ignoreHTTPSErrors);
  if (inputs.maskSelectors && inputs.maskSelectors.length > 0) output.maskSelectors = [...inputs.maskSelectors];
  assign("exploreOptions", inputs.exploreOptions);
  assign("dryRun", inputs.dryRun);
  return output;
}

export function readPersistedInputs(state: WorkflowState): PersistedTaskInputs {
  const raw = state.inputs ?? {};
  const pickString = (key: string): string | undefined => (typeof raw[key] === "string" ? (raw[key] as string) : undefined);
  const pickBoolean = (key: string): boolean | undefined => (typeof raw[key] === "boolean" ? (raw[key] as boolean) : undefined);
  const inputs: PersistedTaskInputs = {};
  const environment = pickString("environment");
  if (environment !== undefined) inputs.environment = environment;
  const baseUrl = pickString("baseUrl");
  if (baseUrl !== undefined) inputs.baseUrl = baseUrl;
  const feature = pickString("feature");
  if (feature !== undefined) inputs.feature = feature;
  const author = pickString("author");
  if (author !== undefined) inputs.author = author;
  const origin = pickString("origin");
  if (origin !== undefined) inputs.origin = origin;
  const reportsRoot = pickString("reportsRoot");
  if (reportsRoot !== undefined) inputs.reportsRoot = reportsRoot;
  if (Array.isArray(raw.uploadFixturePaths)) {
    inputs.uploadFixturePaths = raw.uploadFixturePaths.filter((item): item is string => typeof item === "string");
  }
  const allowCaution = pickBoolean("allowCaution");
  if (allowCaution !== undefined) inputs.allowCaution = allowCaution;
  const allowDestructive = pickBoolean("allowDestructive");
  if (allowDestructive !== undefined) inputs.allowDestructive = allowDestructive;
  const ignoreHTTPSErrors = pickBoolean("ignoreHTTPSErrors");
  if (ignoreHTTPSErrors !== undefined) inputs.ignoreHTTPSErrors = ignoreHTTPSErrors;
  if (Array.isArray(raw.maskSelectors)) {
    inputs.maskSelectors = raw.maskSelectors.filter((item): item is string => typeof item === "string");
  }
  if (raw.exploreOptions && typeof raw.exploreOptions === "object") {
    inputs.exploreOptions = raw.exploreOptions as NonNullable<PersistedTaskInputs["exploreOptions"]>;
  }
  const dryRun = pickBoolean("dryRun");
  if (dryRun !== undefined) inputs.dryRun = dryRun;
  return inputs;
}

export function validateWorkflowState(value: unknown, source = "workflow-state.json"): WorkflowState {
  return validateAgainstSchema<WorkflowState>("workflow-state.schema.json", value, source);
}

export function buildEvent(type: string, taskId: string, at: string, detail?: Record<string, unknown>, stage?: string): WorkflowEvent {
  const event: WorkflowEvent = { type, taskId, at };
  if (stage !== undefined) event.stage = stage;
  if (detail !== undefined) event.detail = detail;
  return event;
}

export function currentStageOrDefault(value: string): WorkflowCurrentStage {
  if (value === "COMPLETED") return "COMPLETED";
  if (isStageName(value)) return value;
  return "REQUIREMENT_ANALYSIS";
}
