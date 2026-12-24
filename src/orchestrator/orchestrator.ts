import { stat } from "node:fs/promises";
import path from "node:path";
import { AIAssist } from "../ai/assist.js";
import type { AIProvider } from "../ai/types.js";
import { createAgentInstances, type AgentInstances } from "../agents/index.js";
import { AgentRegistry } from "../agents/base/agent-registry.js";
import { createAgentContext, type AgentContext } from "../agents/base/agent-context.js";
import { ensureDir, readJsonFile, tryReadJsonFile, writeJsonFile } from "../agents/base/io.js";
import { validateAgainstSchema } from "../agents/base/schema-validator.js";
import type {
  AgentArtifactRef,
  AgentLogEvent,
  AgentResult,
  AgentTask,
  AgentType,
  StageName,
  TraceabilityEntry
} from "../agents/base/types.js";
import { uniqueStrings } from "../agents/base/text.js";
import { DEFAULT_TEST_AI_WORKSPACE } from "../reporting/run-layout.js";
import type { PageExplorationAgentInput } from "../agents/page-exploration/types.js";
import type { ExploreStageOptions } from "../agents/page-exploration/types.js";
import type { QualityAssessment, QualityAssessmentAgentInput } from "../agents/quality-assessment/types.js";
import type { RequirementAnalysis, RequirementAnalysisAgentInput } from "../agents/requirement-analysis/types.js";
import { evaluateDesignGate } from "../agents/test-design/coverage-gate.js";
import type {
  RetestRequest,
  TestCasesFile,
  TestDesignAgentInput,
  DesignGapsFile,
  TestDesignCoverageFile,
  TestScenariosFile
} from "../agents/test-design/types.js";
import type { ExecutionApproval, TestExecutionAgentInput } from "../agents/test-execution/types.js";
import type { AgentProcessStage, ReportRoundArtifacts, TestReportAgentInput } from "../agents/test-report/types.js";
import type { EgoRuntimeAdapter } from "../ego/contracts.js";
import { TaskManager, toApprovalRecords } from "./task-manager.js";
import { createStageAbort, canRetryStage } from "./retry-manager.js";
import {
  activeRound,
  applyRetestTransition,
  buildRetestDesignInput,
  decideRetest
} from "./retest-manager.js";
import {
  buildEvent,
  firstPendingStage,
  getStageState,
  isResumableTaskStatus,
  isStageName,
  mergeBudgets,
  knowledgeDefaultBudgets,
  nextStageAfter,
  readPersistedInputs,
  resetStageForResume,
  STAGE_SEQUENCE,
  validateWorkflowState
} from "./workflow.js";
import { fromRef, toRef, type WorkflowStore } from "./workflow-store.js";
import {
  OrchestratorError,
  type ApprovalRecord,
  type CreateTaskOptions,
  type CreateTaskResult,
  type OrchestratorOptions,
  type RunOptions,
  type StageExecutionOutcome,
  type TaskPaths,
  type WorkflowBudgets,
  type WorkflowEvent,
  type WorkflowState
} from "./types.js";

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function errorMessageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

interface RuntimeResolution {
  runtime: EgoRuntimeAdapter | undefined;
  resolved: boolean;
  pending?: Promise<EgoRuntimeAdapter | undefined>;
}

/**
 * P7 Orchestrator: schedules the six fixed business agents through the
 * workflow state machine. It is infrastructure (not a seventh business
 * agent): it never makes quality judgements itself, it routes stages and
 * persists state under <workspaceRoot>/<projectId>/<taskId>/.
 */
export class AgentOrchestrator {
  readonly workspaceRoot: string;
  readonly taskManager: TaskManager;
  private readonly options: OrchestratorOptions;
  private readonly now: () => Date;
  private readonly registry: AgentRegistry;
  private readonly agents: AgentInstances;
  private readonly active = new Map<string, AbortController>();

  constructor(options: OrchestratorOptions = {}) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? DEFAULT_TEST_AI_WORKSPACE);
    const budgets: WorkflowBudgets = mergeBudgets(knowledgeDefaultBudgets(), options.budgets);
    this.taskManager = new TaskManager(this.workspaceRoot, budgets, this.now);
    this.registry = new AgentRegistry();
    this.agents = createAgentInstances();
    for (const agent of Object.values(this.agents)) this.registry.register(agent);
  }

  /** Registered business agents (always the six fixed agents). */
  listAgents(): AgentType[] {
    return this.registry.list();
  }

  async createTask(options: CreateTaskOptions): Promise<CreateTaskResult> {
    return this.taskManager.createTask(options, this.options.budgets);
  }

  async getStatus(taskId: string, projectId?: string): Promise<WorkflowState> {
    const { state } = await this.taskManager.openTask(taskId, projectId);
    return state;
  }

  /**
   * Runs the workflow from the current stage until completion or a state that
   * requires external action (WAITING_APPROVAL / BLOCKED / FAILED / NEEDS_INPUT
   * / CANCELLED), or until `maxStages` stage transitions were completed.
   */
  async runTask(taskId: string, options: RunOptions = {}): Promise<WorkflowState> {
    this.assertNotBusy(taskId);
    const controller = new AbortController();
    this.active.set(taskId, controller);
    try {
      return await this.runLoop(taskId, options, controller);
    } finally {
      this.active.delete(taskId);
    }
  }

  async resumeTask(taskId: string, options: RunOptions = {}): Promise<WorkflowState> {
    return this.runTask(taskId, { ...options, resume: true });
  }

  /**
   * Runs exactly one stage (staged mode). The stage must be the current stage;
   * completed stages keep their artifacts and later calls continue from the
   * next stage.
   */
  async runStage(taskId: string, stage: string, options: RunOptions = {}): Promise<WorkflowState> {
    if (!isStageName(stage)) {
      throw new OrchestratorError("STAGE_INVALID", `未知阶段 ${stage}（支持：${STAGE_SEQUENCE.join("、")}）`);
    }
    this.assertNotBusy(taskId);
    const snapshot = await this.taskManager.openTask(taskId, options.projectId);
    const state = snapshot.state;
    if (state.status === "COMPLETED") {
      throw new OrchestratorError("STAGE_ORDER", `任务 ${taskId} 已完成，无法再执行阶段 ${stage}`);
    }
    if (state.currentStage !== stage) {
      throw new OrchestratorError(
        "STAGE_ORDER",
        `阶段顺序错误：任务 ${taskId} 当前阶段为 ${state.currentStage}，不能跳过前置阶段直接执行 ${stage}`
      );
    }
    if (state.status === "WAITING_APPROVAL") {
      throw new OrchestratorError("WAITING_APPROVAL", "任务正在等待风险操作审批，请先 approve 后再执行 TEST_EXECUTION");
    }
    const controller = new AbortController();
    this.active.set(taskId, controller);
    try {
      return await this.runLoop(taskId, { ...options, maxStages: 1 }, controller);
    } finally {
      this.active.delete(taskId);
    }
  }

  /** Records risk approvals for a task waiting on approval; the task then resumes at TEST_EXECUTION. */
  async approve(
    taskId: string,
    approvals: ExecutionApproval[],
    options: { projectId?: string } = {}
  ): Promise<WorkflowState> {
    this.assertNotBusy(taskId);
    if (!approvals || approvals.length === 0) {
      throw new OrchestratorError("APPROVAL_INVALID", "至少需要一条审批记录（caseId + approvalId）");
    }
    for (const approval of approvals) {
      if (!approval.caseId || !approval.approvalId) {
        throw new OrchestratorError("APPROVAL_INVALID", "审批记录需要 caseId 与 approvalId");
      }
    }
    const { state, store, paths } = await this.taskManager.openTask(taskId, options.projectId);
    if (state.status !== "WAITING_APPROVAL") {
      throw new OrchestratorError("APPROVAL_NOT_EXPECTED", `任务 ${taskId} 当前状态为 ${state.status}，不在等待审批`);
    }
    // Existing Risk Policy stays authoritative: approvals are auditable ids,
    // but caution/destructive execution also needs the project-level opt-in
    // recorded on the task (allowCaution / allowDestructive).
    const taskInputs = readPersistedInputs(state);
    const casesPath = path.join(paths.stageDir(activeRound(state), "TEST_DESIGN"), "test-cases.json");
    const riskByCase = new Map<string, string>();
    try {
      const casesFile = await readJsonFile<TestCasesFile>(casesPath);
      for (const item of casesFile.cases ?? []) riskByCase.set(item.id, item.risk);
    } catch {
      // Case file missing is reported by the execution stage; approval validation stays conservative below.
    }
    const blockedByPolicy: string[] = [];
    for (const approval of approvals) {
      const risk = riskByCase.get(approval.caseId);
      if (risk === "caution" && taskInputs.allowCaution !== true) blockedByPolicy.push(`${approval.caseId}(caution 风险，未启用 allowCaution)`);
      if (risk === "destructive" && taskInputs.allowDestructive !== true) blockedByPolicy.push(`${approval.caseId}(destructive 风险，未启用 allowDestructive)`);
    }
    if (blockedByPolicy.length > 0) {
      throw new OrchestratorError(
        "APPROVAL_POLICY_BLOCKED",
        `风险策略阻止：${blockedByPolicy.join("、")}。审批不能绕过项目级风险开关，请在创建任务时显式启用对应的 allowCaution / allowDestructive`
      );
    }
    const nowText = this.now().toISOString();
    const byCase = new Map<string, ApprovalRecord>();
    for (const record of state.approvals ?? []) byCase.set(record.caseId, record);
    for (const record of toApprovalRecords(approvals, nowText)) byCase.set(record.caseId, record);
    state.approvals = Array.from(byCase.values());
    // TEST_EXECUTION resumes with fresh attempts; already-executed cases are
    // reused from the round execution summary (by caseId/runId), so dangerous
    // operations that already ran are never repeated automatically.
    state.stages = state.stages.map((record) =>
      record.stage === "TEST_EXECUTION" ? resetStageForResume(record) : record
    );
    state.status = "RUNNING";
    delete state.error;
    delete state.stats.requiresApproval;
    state.updatedAt = nowText;
    await store.saveState(state);
    await store.appendEvent(
      buildEvent("task:approved", taskId, nowText, {
        approvals: approvals.map((item) => ({
          caseId: item.caseId,
          approvalId: item.approvalId,
          approvedBy: item.approvedBy ?? null
        }))
      }, "TEST_EXECUTION")
    );
    return state;
  }

  async cancelTask(taskId: string, options: { projectId?: string; reason?: string } = {}): Promise<WorkflowState> {
    const controller = this.active.get(taskId);
    if (controller) controller.abort();
    const { state, store } = await this.taskManager.openTask(taskId, options.projectId);
    if (state.status === "COMPLETED" || state.status === "CANCELLED") return state;
    const nowText = this.now().toISOString();
    state.status = "CANCELLED";
    state.error = options.reason ?? "任务已取消";
    state.finishedAt = nowText;
    state.updatedAt = nowText;
    for (const record of state.stages) {
      if (record.status === "running") record.status = "cancelled";
    }
    await store.saveState(state);
    await store.appendEvent(buildEvent("task:cancelled", taskId, nowText, { reason: state.error }));
    return state;
  }

  private assertNotBusy(taskId: string): void {
    if (this.active.has(taskId)) {
      throw new OrchestratorError("TASK_BUSY", `任务 ${taskId} 正在运行中，拒绝并发执行同一任务`);
    }
  }

  private async runLoop(taskId: string, options: RunOptions, activeController: AbortController): Promise<WorkflowState> {
    const opened = await this.taskManager.openTask(taskId, options.projectId);
    const state = opened.state;
    const paths = opened.paths;
    const store = opened.store;
    const now = this.now;
    const nowIso = (): string => now().toISOString();

    const pendingEvents: WorkflowEvent[] = [];
    const emit = (type: string, stage?: string, detail?: Record<string, unknown>): void => {
      const event = buildEvent(type, state.taskId, nowIso(), detail, stage);
      pendingEvents.push(event);
      this.options.log?.(event);
    };
    const flushEvents = async (): Promise<void> => {
      while (pendingEvents.length > 0) {
        const next = pendingEvents.shift();
        if (next) await store.appendEvent(next);
      }
    };

    // Combine caller cancellation with cancelTask() cancellation.
    const external = new AbortController();
    const abortFromOuter = (): void => external.abort();
    if (options.signal?.aborted) external.abort();
    else options.signal?.addEventListener("abort", abortFromOuter, { once: true });
    if (activeController.signal.aborted) external.abort();
    else activeController.signal.addEventListener("abort", abortFromOuter, { once: true });

    const onAgentLog = (event: AgentLogEvent): void => {
      emit(event.type, event.stage, {
        ...(event.agentType !== undefined ? { agentType: event.agentType } : {}),
        ...(event.detail ?? {})
      });
    };

    try {
      if (opened.reconciled.issues.length > 0 || opened.reconciled.warnings.length > 0) {
        emit("state:reconciled", undefined, {
          issues: opened.reconciled.issues,
          warnings: opened.reconciled.warnings
        });
      }
      if (state.status === "COMPLETED") {
        await flushEvents();
        return state;
      }
      if (state.status === "WAITING_APPROVAL") {
        await flushEvents();
        return state;
      }
      if (isResumableTaskStatus(state.status)) {
        if (!options.resume) {
          await flushEvents();
          return state;
        }
        if (state.currentStage === "COMPLETED") {
          state.status = "COMPLETED";
          await store.saveState(state);
          await flushEvents();
          return state;
        }
        const stageName = state.currentStage;
        state.stages = state.stages.map((record) =>
          record.stage === stageName ? resetStageForResume(record) : record
        );
        state.status = "RUNNING";
        delete state.error;
        emit("task:resumed", stageName, { manual: true, previousStatus: opened.reconciled.state.status });
      }
      if (state.status === "CREATED") {
        state.status = "RUNNING";
        state.startedAt = state.startedAt ?? nowIso();
        state.updatedAt = nowIso();
        emit("task:started", undefined, { projectId: state.projectId, budgets: state.budgets as unknown as Record<string, unknown> });
      } else if (state.status === "RUNNING" || state.status === "RETEST_REQUIRED") {
        state.status = "RUNNING";
        state.startedAt = state.startedAt ?? nowIso();
        state.updatedAt = nowIso();
      }

      const priorRunMs = numberOr(state.stats.totalRunMs, 0);
      const priorAiCalls = numberOr(state.stats.aiCalls, 0);
      const runStartMs = now().getTime();
      const aiProvider: AIProvider | undefined = options.aiProvider ?? this.options.aiProvider;
      const remainingAi = Math.max(0, state.budgets.maxAICalls - priorAiCalls);
      const ai = new AIAssist({
        ...(aiProvider !== undefined ? { provider: aiProvider } : {}),
        maxCalls: remainingAi,
        now
      });
      const env = options.env ?? this.options.env;
      const runtimeResolution: RuntimeResolution = { runtime: undefined, resolved: false };
      const getRuntime = async (): Promise<EgoRuntimeAdapter | undefined> => {
        if (runtimeResolution.resolved) return runtimeResolution.runtime;
        if (!runtimeResolution.pending) {
          runtimeResolution.pending = (async () => {
            if (options.runtime) return options.runtime;
            if (this.options.runtime) return this.options.runtime;
            if (this.options.runtimeFactory) {
              try {
                return await this.options.runtimeFactory();
              } catch (cause) {
                emit("runtime:error", undefined, { error: errorMessageOf(cause) });
                return undefined;
              }
            }
            return undefined;
          })();
          runtimeResolution.runtime = await runtimeResolution.pending;
          runtimeResolution.resolved = true;
        } else {
          runtimeResolution.runtime = await runtimeResolution.pending;
          runtimeResolution.resolved = true;
        }
        return runtimeResolution.runtime;
      };

      const maxStages = options.maxStages ?? Number.POSITIVE_INFINITY;
      let completedThisRun = 0;

      while (true) {
        if (completedThisRun >= maxStages) break;
        if (state.currentStage === "COMPLETED") break;

        if (external.signal.aborted) {
          state.status = "CANCELLED";
          state.error = "任务已取消（取消信号）";
          const current = getStageState(state, state.currentStage);
          if (current.status === "running" || current.status === "pending") current.status = "cancelled";
          state.finishedAt = nowIso();
          emit("task:cancelled", state.currentStage, { reason: "abort_signal" });
          break;
        }
        if (state.status === "RETEST_REQUIRED") {
          state.status = "RUNNING";
          emit("retest:started", "TEST_DESIGN", { round: activeRound(state), retestRounds: state.retestRounds });
        }

        const stage = state.currentStage;
        const round = activeRound(state);

        // Total run-time budget check (persisted prior run time + current run elapsed).
        const usedMs = priorRunMs + Math.max(0, now().getTime() - runStartMs);
        if (usedMs >= state.budgets.maxTotalRunMs) {
          const remaining = remainingStages(state, stage);
          state.status = "FAILED";
          state.error = `全流程运行时间超出预算（maxTotalRunMs=${state.budgets.maxTotalRunMs}，已用约 ${Math.round(usedMs)}ms）；已停止，剩余阶段：${remaining.join("、")}`;
          state.stats.remainingStages = remaining;
          state.stats.totalRunMs = Math.round(usedMs);
          emit("budget:exceeded", stage, {
            kind: "maxTotalRunMs",
            maxTotalRunMs: state.budgets.maxTotalRunMs,
            usedMs: Math.round(usedMs),
            remainingStages: remaining
          });
          break;
        }
        const remainingMs = Math.max(1, state.budgets.maxTotalRunMs - usedMs);
        const stageBudgetBound = remainingMs < state.budgets.stageTimeoutMs;
        const timeoutMs = Math.min(state.budgets.stageTimeoutMs, remainingMs);

        const record = getStageState(state, stage);
        record.attempts += 1;
        record.status = "running";
        record.startedAt = nowIso();
        record.artifacts = [];
        delete record.finishedAt;
        delete record.error;
        delete record.summary;
        delete record.agentResultRef;
        state.status = "RUNNING";
        state.updatedAt = nowIso();
        await store.saveState(state);
        emit("stage:started", stage, { attempt: record.attempts, round, timeoutMs });

        const stageStart = now().getTime();
        const handle = createStageAbort(external.signal, timeoutMs);
        let outcome: StageExecutionOutcome;
        try {
          outcome = await this.executeStage(stage, {
            state,
            paths,
            store,
            round,
            ai,
            abortSignal: handle.signal,
            getRuntime,
            env,
            onLog: onAgentLog,
            nowIso
          });
        } catch (cause) {
          const message = errorMessageOf(cause);
          outcome = {
            status: "failed",
            summary: `阶段执行异常：${message}`,
            artifacts: [],
            warnings: [message],
            unknowns: [],
            nextAction: null
          };
        } finally {
          handle.cleanup();
        }
        if (handle.timedOut() && (outcome.status === "cancelled" || outcome.status === "failed")) {
          const message = stageBudgetBound
            ? `全流程运行时间超出预算（maxTotalRunMs=${state.budgets.maxTotalRunMs}），在阶段 ${stage} 停止并保留剩余缺口`
            : `阶段 ${stage} 超时（stageTimeoutMs=${state.budgets.stageTimeoutMs}ms）`;
          outcome = {
            ...outcome,
            status: "failed",
            summary: message,
            warnings: uniqueStrings([...outcome.warnings, message])
          };
        }
        const durationMs = Math.max(0, now().getTime() - stageStart);
        state.stats.totalRunMs = Math.round(priorRunMs + Math.max(0, now().getTime() - runStartMs));
        state.stats.aiCalls = priorAiCalls + ai.calls;
        record.finishedAt = nowIso();
        record.summary = outcome.summary;
        record.artifacts = outcome.artifacts;
        if (outcome.agentResult) {
          try {
            record.agentResultRef = await store.saveAgentResult(round, stage, outcome.agentResult);
          } catch (cause) {
            outcome.warnings = uniqueStrings([...outcome.warnings, `无法保存 AgentResult：${errorMessageOf(cause)}`]);
          }
        }
        emit("stage:finished", stage, {
          status: outcome.status,
          attempt: record.attempts,
          round,
          durationMs,
          warnings: outcome.warnings.length,
          unknowns: outcome.unknowns.length
        });

        if (outcome.status === "cancelled") {
          record.status = "cancelled";
          state.status = "CANCELLED";
          state.error = outcome.summary || "任务已取消";
          state.finishedAt = nowIso();
          emit("task:cancelled", stage, { reason: outcome.summary });
          break;
        }
        if (outcome.status === "needs_input") {
          record.status = "blocked";
          state.status = "NEEDS_INPUT";
          state.error = outcome.summary;
          state.stats.blockedAt = { stage, status: "NEEDS_INPUT", reason: outcome.summary, unknowns: outcome.unknowns };
          emit("stage:needs_input", stage, { summary: outcome.summary, unknowns: outcome.unknowns });
          break;
        }
        if (outcome.status === "blocked") {
          record.status = "blocked";
          if (outcome.nextAction === "approval_required") {
            state.status = "WAITING_APPROVAL";
            delete state.error;
            const requires = await this.readRequiresApproval(paths, round);
            state.stats.requiresApproval = requires;
            emit("task:waiting_approval", stage, { stage, requiresApproval: requires, round });
          } else {
            state.status = "BLOCKED";
            state.error = outcome.summary;
            state.stats.blockedAt = { stage, status: "BLOCKED", reason: outcome.summary, unknowns: outcome.unknowns };
            emit("stage:blocked", stage, { summary: outcome.summary, unknowns: outcome.unknowns });
          }
          break;
        }
        if (outcome.status === "failed") {
          if (handle.timedOut() && stageBudgetBound) {
            const remaining = remainingStages(state, stage);
            record.status = "failed";
            record.error = outcome.summary;
            state.status = "FAILED";
            state.error = outcome.summary;
            state.stats.remainingStages = remaining;
            emit("budget:exceeded", stage, {
              kind: "maxTotalRunMs",
              maxTotalRunMs: state.budgets.maxTotalRunMs,
              remainingStages: remaining
            });
            break;
          }
          if (canRetryStage(record, state.budgets.maxStageRetries) && !external.signal.aborted) {
            record.status = "pending";
            record.artifacts = [];
            record.error = outcome.summary;
            delete record.finishedAt;
            delete record.agentResultRef;
            state.updatedAt = nowIso();
            emit("stage:retry", stage, {
              attempt: record.attempts,
              nextAttempt: record.attempts + 1,
              maxStageRetries: state.budgets.maxStageRetries,
              error: outcome.summary
            });
            await store.saveState(state);
            await flushEvents();
            continue;
          }
          record.status = "failed";
          record.error = outcome.summary;
          state.status = "FAILED";
          state.error = outcome.summary;
          state.stats.failedAt = { stage, reason: outcome.summary, unknowns: outcome.unknowns };
          emit("stage:failed", stage, { summary: outcome.summary, attempts: record.attempts });
          break;
        }

        // outcome.status === "completed"
        record.status = "completed";
        delete record.error;
        completedThisRun += 1;

        if (stage === "DESIGN_GATE") {
          state.currentStage = "TEST_EXECUTION";
          emit("stage:advanced", stage, { next: "TEST_EXECUTION" });
        } else if (stage === "QUALITY_ASSESSMENT") {
          const qualityDir = paths.stageDir(round, "QUALITY_ASSESSMENT");
          const assessment = await tryReadJsonFile<QualityAssessment>(path.join(qualityDir, "quality-assessment.json"));
          let retestRequest: RetestRequest | undefined;
          if (assessment?.retestRequestRef) {
            retestRequest = await tryReadJsonFile<RetestRequest>(fromRef(paths.taskDir, assessment.retestRequestRef));
          }
          if (!retestRequest && (await pathExists(path.join(qualityDir, "retest-request.json")))) {
            retestRequest = await tryReadJsonFile<RetestRequest>(path.join(qualityDir, "retest-request.json"));
          }
          // quality-assessment.json#retestRequested is the single source of truth.
          // outcome.nextAction stays as a one-version compatibility fallback for
          // historical assessments that do not carry the flag.
          const retestRequested =
            assessment !== undefined && typeof assessment.retestRequested === "boolean"
              ? assessment.retestRequested === true
              : outcome.nextAction === "test_design";
          const decision = decideRetest({
            round,
            retestRounds: state.retestRounds,
            maxRetestRounds: state.budgets.maxRetestRounds,
            retestRequested,
            ...(assessment?.retestRequestRef !== undefined ? { retestRequestRef: assessment.retestRequestRef } : {})
          });
          if (decision.retest) {
            applyRetestTransition(state, {
              round,
              request: retestRequest,
              requestRef: assessment?.retestRequestRef,
              assessment,
              nowIso: nowIso(),
              reason: decision.reason
            });
            state.status = "RETEST_REQUIRED";
            emit("retest:requested", stage, {
              nextRound: decision.nextRound,
              reason: decision.reason,
              gaps: retestRequest?.gaps.length ?? 0,
              requestRef: assessment?.retestRequestRef ?? null
            });
          } else {
            if (decision.budgetExhausted) {
              state.stats.retestBudgetExhausted = {
                at: nowIso(),
                round,
                reason: decision.reason,
                remainingGaps: (assessment?.coverageGaps ?? [])
                  .filter((gap) => gap.closable !== false)
                  .map((gap) => ({
                    gapId: gap.gapId,
                    featureId: gap.featureId,
                    category: gap.category,
                    missingScenario: gap.missingScenario
                  }))
              };
              emit("retest:budget_exhausted", stage, { reason: decision.reason, round });
            }
            state.currentStage = "TEST_REPORT";
            emit("stage:advanced", stage, { next: "TEST_REPORT" });
          }
        } else {
          const next = nextStageAfter(stage);
          if (next === "COMPLETED") {
            state.status = "COMPLETED";
            state.currentStage = "COMPLETED";
            state.finishedAt = state.finishedAt ?? nowIso();
            delete state.error;
            emit("task:completed", undefined, { retestRounds: state.retestRounds });
          } else {
            state.currentStage = next;
            emit("stage:advanced", stage, { next });
          }
        }
        state.updatedAt = nowIso();
        await store.saveState(state);
        await flushEvents();
      }

      // Finalization: reconcile terminal state and persist.
      if (state.currentStage === "COMPLETED") {
        state.status = "COMPLETED";
        state.finishedAt = state.finishedAt ?? nowIso();
      } else if (state.status === "RUNNING" && firstPendingStage(state) === "COMPLETED") {
        state.status = "COMPLETED";
        state.currentStage = "COMPLETED";
        state.finishedAt = state.finishedAt ?? nowIso();
      }
      state.stats.totalRunMs = Math.round(priorRunMs + Math.max(0, now().getTime() - runStartMs));
      state.stats.aiCalls = priorAiCalls + ai.calls;
      state.updatedAt = nowIso();
      validateWorkflowState(state);
      await store.saveState(state);
      await flushEvents();
      return state;
    } finally {
      options.signal?.removeEventListener("abort", abortFromOuter);
      activeController.signal.removeEventListener("abort", abortFromOuter);
    }
  }

  private async readRequiresApproval(paths: TaskPaths, round: number): Promise<string[]> {
    const file = path.join(paths.stageDir(round, "TEST_EXECUTION"), "execution-summary.json");
    try {
      const summary = await readJsonFile<{ requiresApproval?: string[] }>(file);
      return Array.isArray(summary.requiresApproval) ? summary.requiresApproval : [];
    } catch {
      return [];
    }
  }

  private async executeStage(
    stage: StageName,
    args: {
      state: WorkflowState;
      paths: TaskPaths;
      store: WorkflowStore;
      round: number;
      ai: AIAssist;
      abortSignal: AbortSignal;
      getRuntime: () => Promise<EgoRuntimeAdapter | undefined>;
      env: Record<string, string | undefined> | undefined;
      onLog: (event: AgentLogEvent) => void;
      nowIso: () => string;
    }
  ): Promise<StageExecutionOutcome> {
    const { state, paths } = args;
    const inputs = readPersistedInputs(state);
    const round = args.round;

    if (stage === "REQUIREMENT_ANALYSIS") {
      if (!state.requirementFile) {
        return {
          status: "needs_input",
          summary: "缺少需求输入文件（requirementFile），无法进行需求分析",
          artifacts: [],
          warnings: [],
          unknowns: ["需求输入缺失"],
          nextAction: null
        };
      }
      const input: RequirementAnalysisAgentInput = { sources: [{ filePath: state.requirementFile }] };
      return this.invokeAgent({
        stage,
        agentType: "requirement_analysis",
        agent: this.agents.requirement_analysis,
        input,
        inputRefs: [state.requirementFile.replace(/\\/g, "/")],
        artifactRefs: [{ name: "requirement", ref: state.requirementFile.replace(/\\/g, "/"), note: "需求输入文件" }],
        ...args
      });
    }

    if (stage === "PAGE_EXPLORATION") {
      if (!state.featureMapFile && !state.projectUrl) {
        return {
          status: "needs_input",
          summary: "页面探索缺少输入：需要 projectUrl 或 featureMapFile",
          artifacts: [],
          warnings: [],
          unknowns: ["页面探索缺少目标地址或已有 feature map"],
          nextAction: null
        };
      }
      let runtime: EgoRuntimeAdapter | undefined;
      if (!state.featureMapFile) {
        runtime = await args.getRuntime();
        if (!runtime) {
          return {
            status: "needs_input",
            summary: "页面探索需要注入 Ego runtime（Agent 不会自行启动浏览器进程）",
            artifacts: [],
            warnings: [],
            unknowns: ["缺少 Ego runtime"],
            nextAction: null
          };
        }
      }
      const exploreOptions: ExploreStageOptions = {
        ...(inputs.exploreOptions ?? {}),
        ...(inputs.ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {})
      };
      const input: PageExplorationAgentInput = {
        ...(state.projectUrl !== undefined ? { projectUrl: state.projectUrl } : {}),
        ...(state.featureMapFile !== undefined ? { featureMapFile: state.featureMapFile } : {}),
        ...(runtime !== undefined ? { runtime } : {}),
        ...(Object.keys(exploreOptions).length > 0 ? { exploreOptions } : {})
      };
      const inputRefs: string[] = [];
      const artifactRefs: AgentArtifactRef[] = [];
      if (state.projectUrl) {
        inputRefs.push(state.projectUrl);
        artifactRefs.push({ name: "projectUrl", ref: state.projectUrl });
      }
      if (state.featureMapFile) {
        const featureMapRef = state.featureMapFile.replace(/\\/g, "/");
        inputRefs.push(featureMapRef);
        artifactRefs.push({ name: "featureMap", ref: featureMapRef, note: "已有功能图输入" });
      }
      return this.invokeAgent({
        stage,
        agentType: "page_exploration",
        agent: this.agents.page_exploration,
        input,
        inputRefs,
        artifactRefs,
        ...args
      });
    }

    if (stage === "TEST_DESIGN") {
      const requirementsFile = requirementAnalysisFile(paths);
      const explorationFile = pageExplorationFile(paths);
      if (!(await pathExists(requirementsFile)) || !(await pathExists(explorationFile))) {
        return failedOutcome(`缺少测试设计输入：${path.basename(requirementsFile)} 或 ${path.basename(explorationFile)} 不存在`);
      }
      const previousRound = round > 1 ? round - 1 : undefined;
      let retestRequestFile: string | undefined;
      let previousScenariosFile: string | undefined;
      let previousCasesFile: string | undefined;
      if (previousRound !== undefined) {
        const candidateRequest = path.join(paths.stageDir(previousRound, "QUALITY_ASSESSMENT"), "retest-request.json");
        if (await pathExists(candidateRequest)) retestRequestFile = candidateRequest;
        const candidateScenarios = path.join(paths.stageDir(previousRound, "TEST_DESIGN"), "test-scenarios.json");
        if (await pathExists(candidateScenarios)) previousScenariosFile = candidateScenarios;
        const candidateCases = path.join(paths.stageDir(previousRound, "TEST_DESIGN"), "test-cases.json");
        if (await pathExists(candidateCases)) previousCasesFile = candidateCases;
      }
      const input: TestDesignAgentInput = buildRetestDesignInput({
        requirementsFile,
        explorationFile,
        ...(retestRequestFile !== undefined ? { retestRequestFile } : {}),
        ...(previousScenariosFile !== undefined ? { previousScenariosFile } : {}),
        ...(previousCasesFile !== undefined ? { previousCasesFile } : {}),
        maxCases: state.budgets.maxCasesPerTask,
        ...(inputs.environment !== undefined ? { environment: inputs.environment } : {}),
        ...(inputs.uploadFixturePaths !== undefined && inputs.uploadFixturePaths.length > 0
          ? { uploadFixturePaths: inputs.uploadFixturePaths }
          : {})
      });
      const inputRefs = [
        toRef(paths.taskDir, requirementsFile),
        toRef(paths.taskDir, explorationFile),
        ...(retestRequestFile !== undefined ? [toRef(paths.taskDir, retestRequestFile)] : []),
        ...(previousScenariosFile !== undefined ? [toRef(paths.taskDir, previousScenariosFile)] : []),
        ...(previousCasesFile !== undefined ? [toRef(paths.taskDir, previousCasesFile)] : [])
      ];
      const artifactRefs: AgentArtifactRef[] = [
        { name: "requirements", ref: toRef(paths.taskDir, requirementsFile), schema: "requirement-analysis.schema.json" },
        { name: "exploration", ref: toRef(paths.taskDir, explorationFile), schema: "page-exploration.schema.json" },
        ...(retestRequestFile !== undefined
          ? [{ name: "retestRequest", ref: toRef(paths.taskDir, retestRequestFile), schema: "retest-request.schema.json" }]
          : []),
        ...(previousScenariosFile !== undefined
          ? [{ name: "previousScenarios", ref: toRef(paths.taskDir, previousScenariosFile), schema: "test-scenarios.schema.json" }]
          : []),
        ...(previousCasesFile !== undefined
          ? [{ name: "previousCases", ref: toRef(paths.taskDir, previousCasesFile), schema: "test-cases.schema.json" }]
          : [])
      ];
      return this.invokeAgent({
        stage,
        agentType: "test_design",
        agent: this.agents.test_design,
        input,
        inputRefs,
        artifactRefs,
        maxCases: state.budgets.maxCasesPerTask,
        ...(previousRound !== undefined ? { previousRoundDir: paths.roundDir(previousRound) } : {}),
        ...args
      });
    }

    if (stage === "DESIGN_GATE") {
      return this.runDesignGateStage(state, paths, round, args.nowIso);
    }

    if (stage === "TEST_EXECUTION") {
      const casesFile = path.join(paths.stageDir(round, "TEST_DESIGN"), "test-cases.json");
      if (!(await pathExists(casesFile))) {
        return failedOutcome("缺少测试用例文件 test-cases.json，无法执行");
      }
      let runtime: EgoRuntimeAdapter | undefined;
      if (!inputs.dryRun) {
        runtime = await args.getRuntime();
        if (!runtime) {
          return {
            status: "needs_input",
            summary: "测试执行需要注入 Ego runtime（Agent 不会自行启动浏览器进程）",
            artifacts: [],
            warnings: [],
            unknowns: ["缺少 Ego runtime"],
            nextAction: null
          };
        }
      }
      const approvals: ExecutionApproval[] = (state.approvals ?? []).map((record) => ({
        caseId: record.caseId,
        approvalId: record.approvalId,
        ...(record.approvedBy !== undefined ? { approvedBy: record.approvedBy } : {}),
        ...(record.approvedAt !== undefined ? { approvedAt: record.approvedAt } : {})
      }));
      let previousExecutionFile: string | undefined;
      if (round > 1) {
        const candidate = path.join(paths.stageDir(round - 1, "TEST_EXECUTION"), "execution-summary.json");
        if (await pathExists(candidate)) previousExecutionFile = candidate;
      }
      const baseUrl = inputs.baseUrl ?? deriveBaseUrl(state.projectUrl);
      const environmentMismatch = state.stats.environmentMismatch !== undefined && state.stats.environmentMismatch !== null;
      const input: TestExecutionAgentInput = {
        casesFile,
        environment: inputs.environment ?? "test",
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(runtime !== undefined ? { runtime } : {}),
        ...(inputs.allowCaution ? { allowCaution: true } : {}),
        ...(inputs.allowDestructive ? { allowDestructive: true } : {}),
        ...(approvals.length > 0 ? { approvals } : {}),
        ...(args.env !== undefined ? { env: args.env } : {}),
        ...(inputs.ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
        ...(inputs.maskSelectors !== undefined && inputs.maskSelectors.length > 0
          ? { maskSelectors: inputs.maskSelectors }
          : {}),
        ...(environmentMismatch ? { disableReuse: true } : {}),
        ...(previousExecutionFile !== undefined ? { previousExecutionFile } : {}),
        ...(inputs.dryRun ? { dryRun: true } : {})
      };
      const inputRefs = [toRef(paths.taskDir, casesFile)];
      if (previousExecutionFile !== undefined) inputRefs.push(toRef(paths.taskDir, previousExecutionFile));
      return this.invokeAgent({
        stage,
        agentType: "test_execution",
        agent: this.agents.test_execution,
        input,
        inputRefs,
        artifactRefs: [
          { name: "cases", ref: toRef(paths.taskDir, casesFile), schema: "test-cases.schema.json" },
          ...(previousExecutionFile !== undefined
            ? [
                {
                  name: "previousExecution",
                  ref: toRef(paths.taskDir, previousExecutionFile),
                  schema: "execution-summary.schema.json"
                }
              ]
            : [])
        ],
        ...args
      });
    }

    if (stage === "QUALITY_ASSESSMENT") {
      const requirementsFile = requirementAnalysisFile(paths);
      const explorationFile = pageExplorationFile(paths);
      const designDir = paths.stageDir(round, "TEST_DESIGN");
      const executionDir = paths.stageDir(round, "TEST_EXECUTION");
      const scenariosFile = path.join(designDir, "test-scenarios.json");
      const casesFile = path.join(designDir, "test-cases.json");
      const coverageFile = path.join(designDir, "test-design-coverage.json");
      const gapsFile = path.join(designDir, "design-gaps.json");
      const executionFile = path.join(executionDir, "execution-summary.json");
      const missing = [
        [requirementsFile, "requirement-analysis.json"],
        [explorationFile, "page-exploration.json"],
        [scenariosFile, "test-scenarios.json"],
        [casesFile, "test-cases.json"],
        [executionFile, "execution-summary.json"]
      ] as const;
      for (const [file, label] of missing) {
        if (!(await pathExists(file))) return failedOutcome(`质量判断缺少输入 ${label}`);
      }
      const previousRound = round > 1 ? round - 1 : undefined;
      let previousQualityFile: string | undefined;
      let previousRetestRequestFile: string | undefined;
      if (previousRound !== undefined) {
        const prevQuality = path.join(paths.stageDir(previousRound, "QUALITY_ASSESSMENT"), "quality-assessment.json");
        if (await pathExists(prevQuality)) previousQualityFile = prevQuality;
        const prevRequest = path.join(paths.stageDir(previousRound, "QUALITY_ASSESSMENT"), "retest-request.json");
        if (await pathExists(prevRequest)) previousRetestRequestFile = prevRequest;
      }
      const input: QualityAssessmentAgentInput = {
        requirementsFile,
        explorationFile,
        scenariosFile,
        casesFile,
        executionFile,
        ...(await pathExists(coverageFile) ? { coverageFile } : {}),
        ...(await pathExists(gapsFile) ? { gapsFile } : {}),
        maxRounds: state.budgets.maxRetestRounds,
        ...(previousQualityFile !== undefined ? { previousQualityFile } : {}),
        ...(previousRetestRequestFile !== undefined ? { previousRetestRequestFile } : {})
      };
      const inputRefs = [
        toRef(paths.taskDir, requirementsFile),
        toRef(paths.taskDir, explorationFile),
        toRef(paths.taskDir, scenariosFile),
        toRef(paths.taskDir, casesFile),
        toRef(paths.taskDir, executionFile),
        ...(previousRetestRequestFile !== undefined ? [toRef(paths.taskDir, previousRetestRequestFile)] : [])
      ];
      const artifactRefs: AgentArtifactRef[] = [
        { name: "requirements", ref: toRef(paths.taskDir, requirementsFile), schema: "requirement-analysis.schema.json" },
        { name: "exploration", ref: toRef(paths.taskDir, explorationFile), schema: "page-exploration.schema.json" },
        { name: "scenarios", ref: toRef(paths.taskDir, scenariosFile), schema: "test-scenarios.schema.json" },
        { name: "cases", ref: toRef(paths.taskDir, casesFile), schema: "test-cases.schema.json" },
        { name: "execution", ref: toRef(paths.taskDir, executionFile), schema: "execution-summary.schema.json" },
        ...(await pathExists(coverageFile)
          ? [{ name: "designCoverage", ref: toRef(paths.taskDir, coverageFile), schema: "test-design-coverage.schema.json" }]
          : []),
        ...(await pathExists(gapsFile)
          ? [{ name: "designGaps", ref: toRef(paths.taskDir, gapsFile), schema: "design-gaps.schema.json" }]
          : []),
        ...(previousQualityFile !== undefined
          ? [
              {
                name: "previousQuality",
                ref: toRef(paths.taskDir, previousQualityFile),
                schema: "quality-assessment.schema.json"
              }
            ]
          : []),
        ...(previousRetestRequestFile !== undefined
          ? [
              {
                name: "previousRetestRequest",
                ref: toRef(paths.taskDir, previousRetestRequestFile),
                schema: "retest-request.schema.json"
              }
            ]
          : [])
      ];
      return this.invokeAgent({
        stage,
        agentType: "quality_assessment",
        agent: this.agents.quality_assessment,
        input,
        inputRefs,
        artifactRefs,
        ...args
      });
    }

    // TEST_REPORT
    const requirementsFile = requirementAnalysisFile(paths);
    const explorationFile = pageExplorationFile(paths);
    const designDir = paths.stageDir(round, "TEST_DESIGN");
    const executionDir = paths.stageDir(round, "TEST_EXECUTION");
    const qualityDir = paths.stageDir(round, "QUALITY_ASSESSMENT");
    const requiredFiles: Array<[string, string]> = [
      [requirementsFile, "requirement-analysis.json"],
      [explorationFile, "page-exploration.json"],
      [path.join(designDir, "test-scenarios.json"), "test-scenarios.json"],
      [path.join(designDir, "test-cases.json"), "test-cases.json"],
      [path.join(executionDir, "execution-summary.json"), "execution-summary.json"],
      [path.join(qualityDir, "quality-assessment.json"), "quality-assessment.json"]
    ];
    for (const [file, label] of requiredFiles) {
      if (!(await pathExists(file))) return failedOutcome(`测试报告缺少输入 ${label}`);
    }
    const rounds: ReportRoundArtifacts[] = [];
    for (let index = 1; index <= round; index += 1) {
      const entry: ReportRoundArtifacts = { round: index };
      const designRound = paths.stageDir(index, "TEST_DESIGN");
      const execRound = paths.stageDir(index, "TEST_EXECUTION");
      const qualityRound = paths.stageDir(index, "QUALITY_ASSESSMENT");
      const candidates: Array<[keyof ReportRoundArtifacts, string]> = [
        ["scenariosFile", path.join(designRound, "test-scenarios.json")],
        ["casesFile", path.join(designRound, "test-cases.json")],
        ["coverageFile", path.join(designRound, "test-design-coverage.json")],
        ["gapsFile", path.join(designRound, "design-gaps.json")],
        ["executionFile", path.join(execRound, "execution-summary.json")],
        ["qualityFile", path.join(qualityRound, "quality-assessment.json")],
        ["retestRequestFile", path.join(qualityRound, "retest-request.json")]
      ];
      for (const [key, file] of candidates) {
        if (await pathExists(file)) {
          (entry as unknown as Record<string, unknown>)[key] = file;
        }
      }
      rounds.push(entry);
    }
    const history = await args.store.loadAgentResults();
    const traceability: TraceabilityEntry[] = [];
    for (const item of history) {
      for (const entry of item.result.traceability ?? []) traceability.push({ ...entry });
    }
    const agentProcess: AgentProcessStage[] = state.stages.map((record) => ({
      stage: record.stage,
      status: record.status,
      attempts: record.attempts,
      ...(record.summary !== undefined ? { summary: record.summary } : {}),
      ...(record.startedAt !== undefined ? { startedAt: record.startedAt } : {}),
      ...(record.finishedAt !== undefined ? { finishedAt: record.finishedAt } : {}),
      artifacts: [...record.artifacts]
    }));
    const retestRequestFile = path.join(qualityDir, "retest-request.json");
    const reportOutputDir = paths.stageDir(round, "TEST_REPORT");
    await ensureDir(reportOutputDir);
    const input: TestReportAgentInput = {
      requirementsFile,
      explorationFile,
      scenariosFile: path.join(designDir, "test-scenarios.json"),
      casesFile: path.join(designDir, "test-cases.json"),
      executionFile: path.join(executionDir, "execution-summary.json"),
      qualityFile: path.join(qualityDir, "quality-assessment.json"),
      ...(await pathExists(path.join(designDir, "test-design-coverage.json"))
        ? { coverageFile: path.join(designDir, "test-design-coverage.json") }
        : {}),
      ...(await pathExists(path.join(designDir, "design-gaps.json"))
        ? { gapsFile: path.join(designDir, "design-gaps.json") }
        : {}),
      ...(await pathExists(retestRequestFile) ? { retestRequestFile } : {}),
      rounds,
      retestHistory: state.retestHistory,
      traceability,
      agentProcess,
      outputDir: reportOutputDir,
      ...(inputs.reportsRoot !== undefined ? { reportsRoot: path.resolve(inputs.reportsRoot) } : {}),
      ...(inputs.feature !== undefined ? { feature: inputs.feature } : {}),
      ...(inputs.author !== undefined ? { author: inputs.author } : {}),
      ...(inputs.origin !== undefined ? { origin: inputs.origin } : {}),
      env: inputs.environment ?? "test",
      ...(state.projectUrl !== undefined ? { projectUrl: state.projectUrl } : {})
    };
    const reportArtifactRefs: AgentArtifactRef[] = [
      { name: "requirements", ref: toRef(paths.taskDir, requirementsFile), schema: "requirement-analysis.schema.json" },
      { name: "exploration", ref: toRef(paths.taskDir, explorationFile), schema: "page-exploration.schema.json" },
      {
        name: "scenarios",
        ref: toRef(paths.taskDir, path.join(designDir, "test-scenarios.json")),
        schema: "test-scenarios.schema.json"
      },
      {
        name: "cases",
        ref: toRef(paths.taskDir, path.join(designDir, "test-cases.json")),
        schema: "test-cases.schema.json"
      },
      {
        name: "execution",
        ref: toRef(paths.taskDir, path.join(executionDir, "execution-summary.json")),
        schema: "execution-summary.schema.json"
      },
      {
        name: "quality",
        ref: toRef(paths.taskDir, path.join(qualityDir, "quality-assessment.json")),
        schema: "quality-assessment.schema.json"
      },
      ...(input.coverageFile !== undefined
        ? [
            {
              name: "designCoverage",
              ref: toRef(paths.taskDir, input.coverageFile),
              schema: "test-design-coverage.schema.json"
            }
          ]
        : []),
      ...(input.gapsFile !== undefined
        ? [{ name: "designGaps", ref: toRef(paths.taskDir, input.gapsFile), schema: "design-gaps.schema.json" }]
        : []),
      ...(input.retestRequestFile !== undefined
        ? [
            {
              name: "retestRequest",
              ref: toRef(paths.taskDir, input.retestRequestFile),
              schema: "retest-request.schema.json"
            }
          ]
        : [])
    ];
    return this.invokeAgent({
      stage,
      agentType: "test_report",
      agent: this.agents.test_report,
      input,
      inputRefs: [
        toRef(paths.taskDir, requirementsFile),
        toRef(paths.taskDir, explorationFile),
        toRef(paths.taskDir, path.join(designDir, "test-scenarios.json")),
        toRef(paths.taskDir, path.join(designDir, "test-cases.json")),
        toRef(paths.taskDir, path.join(executionDir, "execution-summary.json")),
        toRef(paths.taskDir, path.join(qualityDir, "quality-assessment.json"))
      ],
      artifactRefs: reportArtifactRefs,
      ...args
    });
  }

  /**
   * DESIGN_GATE re-evaluates the deterministic design gate from the persisted
   * analysis/exploration/scenarios/cases (never trusting only the stored flag)
   * and records its own result artifact before TEST_EXECUTION may start.
   */
  private async runDesignGateStage(
    state: WorkflowState,
    paths: TaskPaths,
    round: number,
    nowIso: () => string
  ): Promise<StageExecutionOutcome> {
    const requirementsFile = requirementAnalysisFile(paths);
    const explorationFile = pageExplorationFile(paths);
    const designDir = paths.stageDir(round, "TEST_DESIGN");
    const scenariosFile = path.join(designDir, "test-scenarios.json");
    const casesFile = path.join(designDir, "test-cases.json");
    const coverageFile = path.join(designDir, "test-design-coverage.json");
    const gapsFile = path.join(designDir, "design-gaps.json");
    for (const [file, label] of [
      [requirementsFile, "requirement-analysis.json"],
      [explorationFile, "page-exploration.json"],
      [scenariosFile, "test-scenarios.json"],
      [casesFile, "test-cases.json"]
    ] as const) {
      if (!(await pathExists(file))) {
        return failedOutcome(`设计门禁缺少输入 ${label}`);
      }
    }
    let analysis: RequirementAnalysis;
    let exploration: import("../agents/page-exploration/types.js").PageExploration;
    let scenariosFileData: TestScenariosFile;
    let casesFileData: TestCasesFile;
    let storedCoverage: TestDesignCoverageFile | undefined;
    let storedGaps: DesignGapsFile | undefined;
    try {
      analysis = await readJsonFile<RequirementAnalysis>(requirementsFile);
      exploration = await readJsonFile<import("../agents/page-exploration/types.js").PageExploration>(explorationFile);
      scenariosFileData = await readJsonFile<TestScenariosFile>(scenariosFile);
      casesFileData = await readJsonFile<TestCasesFile>(casesFile);
      if (await pathExists(coverageFile)) storedCoverage = await readJsonFile<TestDesignCoverageFile>(coverageFile);
      if (await pathExists(gapsFile)) storedGaps = await readJsonFile<DesignGapsFile>(gapsFile);
    } catch (cause) {
      return failedOutcome(`设计门禁读取输入失败：${errorMessageOf(cause)}`);
    }
    if (analysis.projectId !== state.projectId || exploration.projectId !== state.projectId) {
      return {
        status: "needs_input",
        summary: "设计门禁检测到输入项目不一致（项目数据隔离）",
        artifacts: [],
        warnings: [],
        unknowns: ["输入 projectId 与任务项目不一致"],
        nextAction: null
      };
    }
    const regenerated = evaluateDesignGate({
      projectId: state.projectId,
      round,
      generatedAt: nowIso(),
      analysis,
      exploration,
      scenarios: scenariosFileData.scenarios ?? [],
      exclusions: scenariosFileData.exclusions ?? [],
      cases: casesFileData.cases ?? [],
      caseScenarioMap: casesFileData.caseScenarioMap ?? {},
      ...(storedCoverage?.selfCheck?.budgetTruncated !== undefined
        ? { budgetTruncated: storedCoverage.selfCheck.budgetTruncated }
        : {}),
      ...(storedCoverage?.selfCheck?.controlMatchingDisclosures !== undefined
        ? { controlMatchingDisclosures: storedCoverage.selfCheck.controlMatchingDisclosures }
        : {})
    });
    const gate = regenerated.coverage.gate;
    const storedGatePassed = storedCoverage?.gate?.passed;
    const matchesStoredGate = storedGatePassed === undefined ? true : storedGatePassed === gate.passed;
    const statsMatch =
      storedCoverage?.stats === undefined
        ? true
        : JSON.stringify(storedCoverage.stats) === JSON.stringify(regenerated.coverage.stats);
    const gateDir = paths.stageDir(round, "DESIGN_GATE");
    await ensureDir(gateDir);
    const gateResultFile = path.join(gateDir, "design-gate-result.json");
    const gateResult = {
      schemaVersion: 1,
      projectId: state.projectId,
      taskId: state.taskId,
      round,
      checkedAt: nowIso(),
      passed: gate.passed,
      blockers: gate.blockers,
      disclosures: gate.disclosures,
      storedGatePassed: storedGatePassed ?? null,
      matchesStoredGate,
      statsMatch,
      stats: regenerated.coverage.stats as unknown as Record<string, unknown>,
      gaps: regenerated.gaps.gaps.map((gap) => ({
        gapId: gap.gapId,
        featureId: gap.featureId,
        dimension: gap.dimension,
        missingScenario: gap.missingScenario,
        closable: gap.closable
      })),
      unsupportedCapabilities: regenerated.gaps.unsupportedCapabilities.map((item) => item.capabilityId)
    };
    try {
      const validatedGateResult = validateAgainstSchema<Record<string, unknown>>(
        "design-gate-result.schema.json",
        gateResult,
        "design-gate-result.json"
      );
      await writeJsonFile(gateResultFile, validatedGateResult);
    } catch (cause) {
      return failedOutcome(`设计门禁结果校验失败：${errorMessageOf(cause)}`);
    }
    const artifacts = [toRef(paths.taskDir, gateResultFile)];
    for (const file of [coverageFile, gapsFile]) {
      if (await pathExists(file)) artifacts.push(toRef(paths.taskDir, file));
    }
    if (!gate.passed) {
      const warnings = matchesStoredGate ? [] : ["设计门禁重新评估结果与测试设计阶段记录不一致，已按重新评估结果阻断"];
      if (!statsMatch) warnings.push("设计门禁重新评估统计与测试设计阶段记录不一致");
      return {
        status: "blocked",
        summary: `设计门禁未通过（第 ${round} 轮）：${gate.blockers.length} 项阻断`,
        artifacts,
        warnings,
        unknowns: gate.blockers,
        nextAction: null
      };
    }
    const warnings: string[] = [];
    if (regenerated.gaps.unsupportedCapabilities.length > 0) {
      warnings.push(`存在 ${regenerated.gaps.unsupportedCapabilities.length} 项 DSL 能力缺口，相关场景已标记为不可自动执行`);
    }
    if (!statsMatch) warnings.push("设计门禁重新评估统计与测试设计阶段记录不一致（已记录到 design-gate-result.json）");
    return {
      status: "completed",
      summary: `设计门禁通过（第 ${round} 轮）：${regenerated.coverage.stats.features} 个功能，${regenerated.coverage.stats.cases} 条用例，${
        regenerated.gaps.unsupportedCapabilities.length
      } 项 DSL 能力缺口`,
      artifacts,
      warnings,
      unknowns: [],
      nextAction: "test_execution"
    };
  }

  private async invokeAgent<I>(args: {
    stage: StageName;
    agentType: AgentType;
    agent: { agentType: AgentType; run(input: I, context: AgentContext): Promise<AgentResult> };
    input: I;
    inputRefs: string[];
    artifactRefs?: AgentArtifactRef[];
    state: WorkflowState;
    paths: TaskPaths;
    store: WorkflowStore;
    round: number;
    ai: AIAssist;
    abortSignal: AbortSignal;
    onLog: (event: AgentLogEvent) => void;
    nowIso: () => string;
    maxCases?: number | undefined;
    previousRoundDir?: string | undefined;
    env?: Record<string, string | undefined> | undefined;
    getRuntime?: (() => Promise<EgoRuntimeAdapter | undefined>) | undefined;
  }): Promise<StageExecutionOutcome> {
    const { state, paths, store, stage, agentType, round } = args;
    const artifactsDir = paths.stageDir(round, stage);
    await ensureDir(artifactsDir);
    const createdAt = args.nowIso();
    const attempt = getStageState(state, stage).attempts;
    const agentTask: AgentTask = {
      schemaVersion: 1,
      taskId: state.taskId,
      projectId: state.projectId,
      agentType,
      stage,
      inputRefs: args.inputRefs,
      outputRef: null,
      ...(args.artifactRefs !== undefined && args.artifactRefs.length > 0
        ? { artifactRefs: args.artifactRefs }
        : {}),
      status: "running",
      priority: "P2",
      createdAt,
      updatedAt: createdAt,
      agentRunId: `${state.taskId}-R${round}-${stage}-A${attempt}`
    };
    await store.saveAgentTask(round, stage, agentTask);
    const context = createAgentContext({
      projectId: state.projectId,
      taskId: state.taskId,
      agentType,
      stage,
      round,
      workspaceDir: paths.taskDir,
      artifactsDir,
      now: this.now,
      signal: args.abortSignal,
      ai: args.ai,
      log: args.onLog,
      ...(args.maxCases !== undefined ? { maxCases: args.maxCases } : {}),
      ...(args.previousRoundDir !== undefined ? { previousRoundDir: args.previousRoundDir } : {})
    });
    const result = await args.agent.run(args.input, context);
    const finishedTask: AgentTask = {
      ...agentTask,
      outputRef: result.outputRef,
      status: result.status,
      updatedAt: args.nowIso()
    };
    try {
      await store.saveAgentTask(round, stage, finishedTask);
    } catch {
      // Agent task bookkeeping failure must not hide the agent result.
    }
    const artifacts = result.outputRefs && result.outputRefs.length > 0
      ? result.outputRefs
      : result.outputRef
        ? [result.outputRef]
        : [];
    return {
      status: result.status,
      summary: result.summary,
      artifacts: uniqueStrings(artifacts),
      warnings: result.warnings,
      unknowns: result.unknowns,
      nextAction: result.nextAction,
      agentResult: result,
      ...(result.metrics !== undefined ? { metrics: result.metrics } : {})
    };
  }
}

function failedOutcome(message: string): StageExecutionOutcome {
  return { status: "failed", summary: message, artifacts: [], warnings: [message], unknowns: [], nextAction: null };
}

/** Derives a base URL from projectUrl when no explicit baseUrl was provided for relative DSL steps. */
function deriveBaseUrl(projectUrl: string | undefined): string | undefined {
  if (!projectUrl) return undefined;
  try {
    return new URL(projectUrl).origin;
  } catch {
    return undefined;
  }
}

function requirementAnalysisFile(paths: TaskPaths): string {
  return path.join(paths.stageDir(1, "REQUIREMENT_ANALYSIS"), "requirement-analysis.json");
}

function pageExplorationFile(paths: TaskPaths): string {
  return path.join(paths.stageDir(1, "PAGE_EXPLORATION"), "page-exploration.json");
}

function remainingStages(state: WorkflowState, currentStage: StageName): StageName[] {
  const startIndex = STAGE_SEQUENCE.indexOf(currentStage);
  const remaining: StageName[] = [];
  for (let index = Math.max(0, startIndex); index < STAGE_SEQUENCE.length; index += 1) {
    const stage = STAGE_SEQUENCE[index]!;
    const record = state.stages.find((item) => item.stage === stage);
    if (!record || record.status !== "completed") remaining.push(stage);
  }
  return remaining;
}
