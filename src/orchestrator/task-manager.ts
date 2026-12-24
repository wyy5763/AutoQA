import { mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { ensureDir, safeSegment, writeTextFile } from "../agents/base/io.js";
import { SchemaValidationError, validateAgainstSchema } from "../agents/base/schema-validator.js";
import { resolveTaskPaths, WorkflowStore } from "./workflow-store.js";
import {
  createStageStates,
  firstPendingStage,
  mergeBudgets,
  readPersistedInputs,
  sanitizeInputs,
  STAGE_SEQUENCE,
  validateWorkflowState
} from "./workflow.js";
import { normalizeBaseUrl } from "../agents/test-execution/environment-fingerprint.js";
import {
  OrchestratorError,
  type ApprovalRecord,
  type CreateTaskOptions,
  type CreateTaskResult,
  type StageState,
  type TaskPaths,
  type WorkflowBudgets,
  type WorkflowState
} from "./types.js";
import type { ExecutionApproval } from "../agents/test-execution/types.js";

export interface ReconcileResult {
  state: WorkflowState;
  changed: boolean;
  warnings: string[];
  issues: string[];
}

function compactTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
}

function cloneState(state: WorkflowState): WorkflowState {
  return JSON.parse(JSON.stringify(state)) as WorkflowState;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

function normalizeStages(stages: StageState[]): { stages: StageState[]; changed: boolean } {
  let changed = false;
  const byStage = new Map<StageState["stage"], StageState>();
  for (const record of stages) {
    if (!STAGE_SEQUENCE.includes(record.stage)) {
      changed = true;
      continue;
    }
    if (!byStage.has(record.stage)) {
      byStage.set(record.stage, record);
    } else {
      changed = true;
    }
  }
  const ordered: StageState[] = [];
  for (const stage of STAGE_SEQUENCE) {
    const existing = byStage.get(stage);
    if (existing) {
      ordered.push(existing);
    } else {
      ordered.push({ stage, status: "pending", attempts: 0, artifacts: [] });
      changed = true;
    }
  }
  return { stages: ordered, changed };
}

function resetStageToPending(record: StageState, reason: string): StageState {
  return { stage: record.stage, status: "pending", attempts: 0, artifacts: [], error: reason };
}

/**
 * Checks state/data consistency before resuming: interrupted "running"
 * stages become pending, completed stages with missing artifacts are reset
 * (along with all dependent later stages), and currentStage is recomputed.
 */
export async function reconcileWorkflowState(
  input: WorkflowState,
  paths: TaskPaths,
  now: () => Date
): Promise<ReconcileResult> {
  let state: WorkflowState;
  try {
    state = cloneState(input);
    validateWorkflowState(state);
  } catch (cause) {
    if (cause instanceof SchemaValidationError) {
      throw new OrchestratorError("STATE_INVALID", `工作流状态文件不符合 Schema：${cause.message}`);
    }
    throw cause;
  }
  const warnings: string[] = [];
  const issues: string[] = [];
  let changed = false;

  const normalized = normalizeStages(state.stages);
  state.stages = normalized.stages;
  if (normalized.changed) changed = true;

  let resetFromIndex = STAGE_SEQUENCE.length;
  for (const record of state.stages) {
    if (record.status === "running") {
      record.status = "pending";
      record.artifacts = [];
      delete record.startedAt;
      delete record.finishedAt;
      record.error = "上次运行在该阶段中断，恢复时重新执行该阶段";
      issues.push(`阶段 ${record.stage} 上次运行被中断，已重置为 pending`);
      changed = true;
    }
  }
  for (let index = 0; index < state.stages.length; index += 1) {
    const record = state.stages[index]!;
    if (record.status !== "completed") continue;
    if (index >= resetFromIndex) {
      record.status = "pending";
      record.artifacts = [];
      delete record.agentResultRef;
      delete record.summary;
      delete record.error;
      changed = true;
      continue;
    }
    const missing: string[] = [];
    for (const ref of record.artifacts) {
      const absolute = path.resolve(paths.taskDir, ref);
      if (!(await exists(absolute))) missing.push(ref);
    }
    if (missing.length > 0) {
      resetFromIndex = Math.min(resetFromIndex, index);
      record.status = "pending";
      record.attempts = 0;
      record.artifacts = [];
      delete record.agentResultRef;
      delete record.summary;
      delete record.startedAt;
      delete record.finishedAt;
      record.error = `已完成阶段产物缺失：${missing.join("、")}`;
      issues.push(`阶段 ${record.stage} 的产物缺失（${missing.join("、")}），已重置该阶段及后续阶段`);
      changed = true;
    }
  }

  const pending = firstPendingStage(state);
  if (pending === "COMPLETED") {
    if (state.status !== "COMPLETED") {
      state.status = "COMPLETED";
      state.currentStage = "COMPLETED";
      state.finishedAt = state.finishedAt ?? now().toISOString();
      delete state.error;
      changed = true;
    }
  } else {
    if (state.status === "COMPLETED") {
      state.status = "CREATED";
      delete state.finishedAt;
      warnings.push(`任务曾标记为 COMPLETED，但阶段 ${pending} 尚未完成，已回到可恢复状态`);
      changed = true;
    }
    if (state.currentStage !== pending) {
      state.currentStage = pending;
      changed = true;
    }
  }
  if (changed) state.updatedAt = now().toISOString();
  return { state, changed, warnings, issues };
}

export function toApprovalRecords(approvals: ExecutionApproval[] | undefined, at: string): ApprovalRecord[] {
  if (!approvals) return [];
  return approvals.map((approval) => ({
    caseId: approval.caseId,
    approvalId: approval.approvalId,
    ...(approval.approvedBy !== undefined ? { approvedBy: approval.approvedBy } : {}),
    approvedAt: at
  }));
}

export class TaskManager {
  readonly workspaceRoot: string;

  constructor(
    workspaceRoot: string,
    private readonly defaultBudgets: WorkflowBudgets,
    private readonly now: () => Date = () => new Date()
  ) {
    this.workspaceRoot = path.resolve(workspaceRoot);
  }

  paths(projectId: string, taskId: string): TaskPaths {
    return resolveTaskPaths(this.workspaceRoot, projectId, taskId);
  }

  store(paths: TaskPaths): WorkflowStore {
    return new WorkflowStore(paths, this.now);
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  async createTask(options: CreateTaskOptions, globalBudgetOverrides?: Partial<WorkflowBudgets>): Promise<CreateTaskResult> {
    if (!options.projectId || options.projectId.trim().length === 0) {
      throw new OrchestratorError("TASK_INPUT_INVALID", "创建任务需要 projectId（项目数据隔离标识）");
    }
    const now = this.now();
    const nowText = now.toISOString();
    const taskId = options.taskId?.trim() || `task-${compactTimestamp(now)}`;
    const paths = this.paths(options.projectId, taskId);
    const store = this.store(paths);
    const existing = await store.loadState();
    if (existing) {
      if (existing.projectId !== options.projectId) {
        throw new OrchestratorError(
          "TASK_PROJECT_MISMATCH",
          `任务 ${taskId} 已存在且属于项目 ${existing.projectId}，拒绝在项目 ${options.projectId} 下复用（项目数据隔离）`
        );
      }
      const reconciled = await reconcileWorkflowState(existing, paths, this.now);
      // Environment inputs are facts of the existing task: never silently
      // overwrite them. A mismatch is surfaced as warning + event, and the
      // execution stage stops reusing historical results for this task.
      const inputWarnings: string[] = [];
      const persisted = readPersistedInputs(existing);
      const persistedEnvironment = persisted.environment ?? "test";
      const requestedEnvironment = options.environment;
      if (requestedEnvironment !== undefined && requestedEnvironment !== persistedEnvironment) {
        inputWarnings.push(
          `任务 ${taskId} 已存在，持久化执行环境为 ${persistedEnvironment}，本次传入 ${requestedEnvironment} 不一致；未覆盖持久化输入，执行仍使用 ${persistedEnvironment}（如需切换环境请新建任务）`
        );
      }
      const persistedUrl = persisted.baseUrl ?? existing.projectUrl;
      const requestedUrl = options.baseUrl ?? options.projectUrl;
      if (
        requestedUrl !== undefined &&
        persistedUrl !== undefined &&
        normalizeBaseUrl(requestedUrl) !== normalizeBaseUrl(persistedUrl)
      ) {
        inputWarnings.push(
          `任务 ${taskId} 已存在，持久化 baseUrl 为 ${persistedUrl}，本次传入 ${requestedUrl} 不一致；未覆盖持久化输入（如需切换环境请新建任务）`
        );
      }
      if (inputWarnings.length > 0) {
        const priorWarnings = Array.isArray(reconciled.state.stats.inputWarnings)
          ? (reconciled.state.stats.inputWarnings as unknown[]).filter((item): item is string => typeof item === "string")
          : [];
        reconciled.state.stats.inputWarnings = Array.from(new Set([...priorWarnings, ...inputWarnings]));
        reconciled.state.stats.environmentMismatch = {
          persisted: { environment: persistedEnvironment, baseUrl: persistedUrl ?? null },
          requested: { environment: requestedEnvironment ?? null, baseUrl: requestedUrl ?? null },
          at: nowText,
          warnings: inputWarnings
        };
        reconciled.changed = true;
        await store.saveState(reconciled.state);
        await store.appendEvent({
          type: "task:warning",
          taskId,
          at: nowText,
          detail: { kind: "environment_input_mismatch", warnings: inputWarnings }
        });
      } else if (reconciled.changed) {
        await store.saveState(reconciled.state);
      }
      return {
        taskId,
        projectId: existing.projectId,
        taskDir: paths.taskDir,
        state: reconciled.state,
        resumed: true,
        ...(inputWarnings.length > 0 ? { warnings: inputWarnings } : {})
      };
    }
    if (!options.requirementFile && (!options.requirementText || options.requirementText.trim().length === 0)) {
      throw new OrchestratorError("TASK_INPUT_INVALID", "创建任务需要 requirementFile 或 requirementText");
    }
    const budgets = mergeBudgets(this.defaultBudgets, globalBudgetOverrides, options.budgets);
    await ensureDir(paths.taskDir);

    let requirementFile: string | undefined;
    if (options.requirementFile) {
      const resolved = path.resolve(options.requirementFile);
      if (!(await exists(resolved))) {
        throw new OrchestratorError("TASK_INPUT_INVALID", `需求文件不存在：${resolved}`);
      }
      requirementFile = resolved;
    } else {
      const file = path.join(paths.inputsDir, "requirement.md");
      await writeTextFile(file, options.requirementText ?? "");
      requirementFile = file;
    }

    const approvals = toApprovalRecords(options.approvals, nowText);
    const state: WorkflowState = {
      schemaVersion: 1,
      taskId,
      projectId: options.projectId,
      status: "CREATED",
      currentStage: "REQUIREMENT_ANALYSIS",
      stages: createStageStates(),
      artifactsDir: paths.taskDir,
      ...(requirementFile !== undefined ? { requirementFile } : {}),
      ...(options.projectUrl !== undefined ? { projectUrl: options.projectUrl } : {}),
      ...(options.featureMapFile !== undefined ? { featureMapFile: path.resolve(options.featureMapFile) } : {}),
      retestRounds: 0,
      retestHistory: [],
      budgets,
      stats: { totalRunMs: 0, aiCalls: 0 },
      inputs: sanitizeInputs(options),
      ...(approvals.length > 0 ? { approvals } : {}),
      createdAt: nowText,
      updatedAt: nowText
    };
    let validated: WorkflowState;
    try {
      validated = validateAgainstSchema<WorkflowState>("workflow-state.schema.json", state, "workflow-state.json");
    } catch (cause) {
      throw new OrchestratorError("STATE_INVALID", `工作流状态不符合 Schema：${cause instanceof Error ? cause.message : String(cause)}`);
    }
    await store.saveState(validated);
    await store.appendEvent({
      type: "task:created",
      taskId,
      at: nowText,
      detail: {
        projectId: options.projectId,
        budgets: budgets as unknown as Record<string, unknown>,
        hasRequirementFile: requirementFile !== undefined,
        projectUrl: options.projectUrl ?? null
      }
    });
    return { taskId, projectId: options.projectId, taskDir: paths.taskDir, state: validated, resumed: false };
  }

  async findTask(
    taskId: string,
    projectId?: string
  ): Promise<{ state: WorkflowState; paths: TaskPaths; store: WorkflowStore }> {
    const matches: Array<{ state: WorkflowState; paths: TaskPaths; store: WorkflowStore }> = [];
    const projectDirs = projectId
      ? [safeSegment(projectId, "project")]
      : await this.listDirectories(this.workspaceRoot);
    for (const projectDirName of projectDirs) {
      const projectDir = path.join(this.workspaceRoot, projectDirName);
      const taskDirs = await this.listDirectories(projectDir);
      for (const taskDirName of taskDirs) {
        const candidateDir = path.join(projectDir, taskDirName);
        const stateFile = path.join(candidateDir, "workflow-state.json");
        if (!(await exists(stateFile))) continue;
        const paths = resolveTaskPaths(this.workspaceRoot, projectDirName, taskDirName);
        const store = new WorkflowStore(paths, this.now);
        const state = await store.loadState();
        if (!state || state.taskId !== taskId) continue;
        if (projectId && state.projectId !== projectId) continue;
        matches.push({ state, paths, store });
      }
    }
    if (matches.length === 0) {
      throw new OrchestratorError("TASK_NOT_FOUND", `未找到任务 ${taskId}${projectId ? `（项目 ${projectId}）` : ""}`);
    }
    if (matches.length > 1) {
      throw new OrchestratorError(
        "TASK_AMBIGUOUS",
        `任务 ${taskId} 在多个项目中存在，请用 projectId 指定项目（${matches.map((item) => item.state.projectId).join("、")}）`
      );
    }
    return matches[0]!;
  }

  /**
   * Resolves the task by scanning the workspace, then loads + reconciles its
   * state. Used by all orchestrator operations.
   */
  async openTask(
    taskId: string,
    projectId?: string
  ): Promise<{ state: WorkflowState; paths: TaskPaths; store: WorkflowStore; reconciled: ReconcileResult }> {
    const found = await this.findTask(taskId, projectId);
    const reconciled = await reconcileWorkflowState(found.state, found.paths, this.now);
    if (reconciled.changed) await found.store.saveState(reconciled.state);
    return { state: reconciled.state, paths: found.paths, store: found.store, reconciled };
  }

  private async listDirectories(root: string): Promise<string[]> {
    try {
      const entries = await readdir(root, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw cause;
    }
  }
}

export async function ensureTaskDir(paths: TaskPaths): Promise<void> {
  await mkdir(paths.taskDir, { recursive: true });
}
