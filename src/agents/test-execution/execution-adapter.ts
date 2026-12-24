import path from "node:path";
import type { TestCase, TestResult } from "../../core/types.js";
import { computeCaseVersion } from "../../core/case-version.js";
import { validateTestCase } from "../../core/schema.js";
import { createBlockedResult, evaluateCasePreconditions, runCase } from "../../core/runner.js";
import type { RiskApproval } from "../../policies/risk-policy.js";
import { FileResultStore } from "../../storage/run-store.js";
import type { SavedRun } from "../../storage/run-store.js";
import { safeSegment } from "../base/io.js";
import type {
  ExecutionApproval,
  ExecutionCaseResultRecord,
  ExecutionSummaryFile,
  TestExecutionAgentInput
} from "./types.js";

export interface LoadedCasesFile {
  schemaVersion: 1;
  projectId: string;
  cases: TestCase[];
  caseScenarioMap: Record<string, string>;
}

export interface ExecuteContext {
  projectId: string;
  taskId: string;
  round: number;
  artifactsDir: string;
  now: () => Date;
  signal?: AbortSignal;
  log?: (event: { type: string; detail?: Record<string, unknown> }) => void;
}

function toApprovalMap(approvals: ExecutionApproval[] | undefined): Map<string, RiskApproval> {
  const map = new Map<string, RiskApproval>();
  for (const approval of approvals ?? []) {
    if (!approval.caseId || !approval.approvalId) continue;
    const riskApproval: RiskApproval = { id: approval.approvalId };
    if (approval.approvedBy !== undefined) riskApproval.approvedBy = approval.approvedBy;
    map.set(approval.caseId, riskApproval);
  }
  return map;
}

function buildRecord(
  testCase: TestCase,
  scenarioId: string | undefined,
  runId: string,
  environment: string,
  result: TestResult,
  saved: SavedRun
): ExecutionCaseResultRecord {
  const record: ExecutionCaseResultRecord = {
    caseId: testCase.id,
    caseVersion: computeCaseVersion(testCase),
    title: testCase.title,
    priority: testCase.priority,
    risk: testCase.risk,
    runId: saved.runId,
    status: result.status,
    environment,
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    durationMs: result.durationMs,
    evidenceCount: result.evidence.length,
    assertionCount: result.assertions.length,
    failedAssertionCount: result.assertions.filter((assertion) => assertion.status === "failed").length,
    resultPath: saved.resultPath,
    evidenceIndexPath: saved.evidenceIndexPath,
    evidencePaths: result.evidence.map((item) => item.path).filter((item): item is string => typeof item === "string")
  };
  if (scenarioId !== undefined) record.scenarioId = scenarioId;
  if (result.diagnosis !== undefined) record.diagnosisCategory = result.diagnosis.category;
  if (result.error !== undefined) record.error = result.error;
  if (saved.eventsPath !== undefined) record.eventsPath = saved.eventsPath;
  return record;
}

function blockedRecord(
  testCase: TestCase,
  scenarioId: string | undefined,
  runId: string,
  environment: string,
  reason: string,
  stage: "risk" | "secrets" | "dsl",
  now: () => Date
): ExecutionCaseResultRecord {
  const record: ExecutionCaseResultRecord = {
    caseId: testCase.id,
    caseVersion: computeCaseVersion(testCase),
    title: testCase.title,
    priority: testCase.priority,
    risk: testCase.risk,
    runId,
    status: "blocked",
    environment,
    startedAt: now().toISOString(),
    finishedAt: now().toISOString(),
    durationMs: 0,
    evidenceCount: 0,
    assertionCount: 0,
    failedAssertionCount: 0,
    error: reason,
    blockedStage: stage
  };
  if (scenarioId !== undefined) record.scenarioId = scenarioId;
  if (stage === "risk") record.blockedByApproval = true;
  return record;
}

/**
 * Deterministic execution adapter: validates DSL, applies risk/secrets
 * preflight, delegates to the existing runCase runner + FileResultStore, and
 * persists an execution summary. It never re-implements browser execution.
 */
export async function executeTestCases(
  input: TestExecutionAgentInput,
  casesFile: LoadedCasesFile,
  context: ExecuteContext
): Promise<ExecutionSummaryFile> {
  const environment = input.environment ?? casesFile.cases[0]?.environment ?? "test";
  const resultsDir = input.resultsDir ?? path.join(context.artifactsDir, "runs");
  const evidenceBase = input.evidenceDir ?? path.join(context.artifactsDir, "evidence");
  const store = new FileResultStore(resultsDir, context.now);
  const warnings: string[] = [];
  const unknowns: string[] = [];
  const approvalMap = toApprovalMap(input.approvals);

  // Reuse results from previous rounds only when the case content is unchanged
  // (identity = caseId + caseVersion content hash).
  const previousRecords = new Map<string, ExecutionCaseResultRecord>();
  if (input.previousExecutionFile) {
    const previous = await readPreviousSummary(input.previousExecutionFile);
    if (previous) {
      for (const record of previous.results) {
        if (record.status === "blocked" && record.blockedByApproval) continue;
        if (!previousRecords.has(record.caseId)) previousRecords.set(record.caseId, record);
      }
      if (previous.results.length > 0) {
        warnings.push(`已读取上一轮执行记录：仅复用 caseId 与用例内容哈希（caseVersion）均一致的记录，不自动重复执行已执行用例`);
      }
    }
  }

  // Reuse results already present in the current round summary (resume).
  const currentSummaryPath = path.join(context.artifactsDir, "execution-summary.json");
  const currentRecords = new Map<string, ExecutionCaseResultRecord>();
  const currentAll: ExecutionCaseResultRecord[] = [];
  const existing = await readPreviousSummary(currentSummaryPath, true);
  if (existing) {
    for (const record of existing.results) {
      currentAll.push(record);
      if (record.status === "blocked" && record.blockedByApproval) continue;
      currentRecords.set(record.caseId, record);
    }
  }

  const batchId = `${context.taskId}-R${context.round}`;
  const records: ExecutionCaseResultRecord[] = [];
  const requiresApproval: string[] = [];
  let cancelled = false;
  let reusedCount = 0;
  let sawDslErrors = false;

  for (const rawCase of casesFile.cases) {
    const scenarioId = casesFile.caseScenarioMap?.[rawCase.id];
    const runId = `${batchId}-${rawCase.id}`;
    if (context.signal?.aborted) {
      cancelled = true;
      break;
    }
    // 1. DSL validation (invalid cases are never executed).
    let testCase: TestCase;
    try {
      testCase = validateTestCase(rawCase, rawCase.id);
      if (testCase.project !== context.projectId) {
        throw new Error(`用例项目 ${testCase.project} 与当前项目 ${context.projectId} 不一致（项目数据隔离）`);
      }
    } catch (cause) {
      sawDslErrors = true;
      const message = cause instanceof Error ? cause.message : String(cause);
      const record = blockedRecord(rawCase, scenarioId, runId, environment, `DSL 校验失败：${message}`, "dsl", context.now);
      records.push(record);
      warnings.push(`用例 ${rawCase.id} 未通过 DSL/项目校验，已阻止执行：${message}`);
      continue;
    }

    // 2. Previous round / current round reuse: identity = caseId + case content hash.
    const caseVersion = computeCaseVersion(testCase);
    const previousRecord = previousRecords.get(testCase.id);
    const currentRecord = currentRecords.get(testCase.id);
    const reusable =
      previousRecord !== undefined && previousRecord.caseVersion === caseVersion
        ? previousRecord
        : currentRecord !== undefined && currentRecord.caseVersion === caseVersion
          ? currentRecord
          : undefined;
    const contentChanged =
      (previousRecord !== undefined && previousRecord.caseVersion !== caseVersion) ||
      (currentRecord !== undefined && currentRecord.caseVersion !== caseVersion);
    if (contentChanged) {
      warnings.push(
        `用例 ${testCase.id} 内容已变化（旧版本 ${previousRecord?.caseVersion ?? currentRecord?.caseVersion ?? "缺失"} → 当前 ${caseVersion}），不复用旧执行结果`
      );
    }
    if (reusable) {
      const reused: ExecutionCaseResultRecord = { ...reusable, reused: true };
      if (previousRecords.has(testCase.id) && reusable.runId !== runId) reused.reusedFromRound = context.round - 1;
      records.push(reused);
      reusedCount += 1;
      context.log?.({ type: "case:reused", detail: { caseId: testCase.id, runId: reusable.runId } });
      continue;
    }

    // 3. Preflight: risk policy + secrets (shared with runner).
    // A changed caution/destructive case must be re-approved after the change:
    // a stale approval from before the content change is never reused.
    const approval = approvalMap.get(testCase.id);
    const approvalRecord = input.approvals?.find((item) => item.caseId === testCase.id);
    const reapprovalRequest = currentAll.find(
      (record) =>
        record.caseId === testCase.id &&
        record.caseVersion === caseVersion &&
        record.blockedByApproval === true
    );
    const reapprovalFresh =
      approval !== undefined &&
      reapprovalRequest !== undefined &&
      approvalRecord?.approvedAt !== undefined &&
      reapprovalRequest.finishedAt !== undefined &&
      Date.parse(approvalRecord.approvedAt) >= Date.parse(reapprovalRequest.finishedAt);
    const staleDangerousApproval = contentChanged && testCase.risk !== "safe" && !reapprovalFresh;
    const effectiveApproval = staleDangerousApproval ? undefined : approval;
    const preflightOptions: {
      env?: Record<string, string | undefined>;
      allowCaution?: boolean;
      allowDestructive?: boolean;
      approval?: RiskApproval;
    } = {};
    if (input.env !== undefined) preflightOptions.env = input.env;
    if (input.allowCaution !== undefined) preflightOptions.allowCaution = input.allowCaution;
    if (input.allowDestructive !== undefined) preflightOptions.allowDestructive = input.allowDestructive;
    if (effectiveApproval !== undefined) preflightOptions.approval = effectiveApproval;
    const preflight = evaluateCasePreconditions(testCase, preflightOptions);
    if (!preflight.allowed) {
      const optedIn =
        (testCase.risk === "caution" && input.allowCaution === true) ||
        (testCase.risk === "destructive" && input.allowDestructive === true);
      const approvalNeeded =
        preflight.stage === "risk" &&
        (testCase.risk === "caution" || testCase.risk === "destructive") &&
        optedIn &&
        effectiveApproval === undefined;
      if (approvalNeeded) {
        requiresApproval.push(testCase.id);
        const blocked = createBlockedResult(testCase, preflight.riskDecision, preflight.reason, context.now, undefined, {
          runId
        });
        const saved = await store.save(blocked, { runId, batchId });
        const record = buildRecord(testCase, scenarioId, runId, environment, blocked, saved);
        record.blockedByApproval = true;
        record.blockedStage = "risk";
        records.push(record);
        warnings.push(
          staleDangerousApproval
            ? `用例 ${testCase.id} 内容已变化（风险等级 ${testCase.risk}），旧审批不再适用，已阻止执行并等待重新审批`
            : `用例 ${testCase.id} 风险等级为 ${testCase.risk}，缺少审批，已阻止执行并等待审批`
        );
      } else {
        const blocked = createBlockedResult(testCase, preflight.riskDecision, preflight.reason, context.now, undefined, {
          runId
        });
        const saved = await store.save(blocked, { runId, batchId });
        const record = buildRecord(testCase, scenarioId, runId, environment, blocked, saved);
        record.blockedStage = preflight.stage;
        records.push(record);
        warnings.push(`用例 ${testCase.id} 前置检查未通过（${preflight.stage}），已阻止执行：${preflight.reason}`);
      }
      unknowns.push(`用例 ${testCase.id} 未执行：${preflight.reason}`);
      continue;
    }

    if (input.dryRun) {
      const dryRecord: ExecutionCaseResultRecord = {
        caseId: testCase.id,
        caseVersion,
        title: testCase.title,
        priority: testCase.priority,
        risk: testCase.risk,
        runId,
        status: "blocked",
        environment,
        startedAt: context.now().toISOString(),
        finishedAt: context.now().toISOString(),
        durationMs: 0,
        evidenceCount: 0,
        assertionCount: 0,
        failedAssertionCount: 0,
        error: "dry-run：仅完成前置检查，未启动浏览器执行",
        blockedStage: "dsl"
      };
      if (scenarioId !== undefined) dryRecord.scenarioId = scenarioId;
      records.push(dryRecord);
      continue;
    }

    if (!input.runtime) {
      throw new Error("测试执行需要注入 Ego runtime（Agent 不会自行启动浏览器进程）");
    }

    // 4. Execute via existing runner + Ego adapter.
    const evidenceDir = path.join(evidenceBase, safeSegment(runId, "run"));
    const runnerOptions: Parameters<typeof runCase>[1] = {
      runtime: input.runtime,
      runId,
      evidenceDir,
      now: context.now,
      onEvent: (event) => context.log?.({ type: "runner:event", detail: { ...event } })
    };
    if (input.baseUrl !== undefined) runnerOptions.baseUrl = input.baseUrl;
    if (input.env !== undefined) runnerOptions.env = input.env;
    if (input.allowCaution !== undefined) runnerOptions.allowCaution = input.allowCaution;
    if (input.allowDestructive !== undefined) runnerOptions.allowDestructive = input.allowDestructive;
    if (effectiveApproval !== undefined) runnerOptions.approval = effectiveApproval;
    if (context.signal !== undefined) runnerOptions.signal = context.signal;
    if (input.ignoreHTTPSErrors !== undefined) runnerOptions.ignoreHTTPSErrors = input.ignoreHTTPSErrors;
    if (input.maskSelectors !== undefined) runnerOptions.maskSelectors = input.maskSelectors;
    const result = await runCase(testCase, runnerOptions);
    if (context.signal?.aborted && result.status === "blocked") {
      cancelled = true;
    }
    const saved = await store.save(result, { runId, batchId });
    const record = buildRecord(testCase, scenarioId, runId, environment, result, saved);
    records.push(record);
    context.log?.({
      type: "case:executed",
      detail: { caseId: testCase.id, runId, status: result.status, savedTo: saved.resultPath }
    });
    if (context.signal?.aborted) {
      cancelled = true;
      break;
    }
  }

  const counts = {
    total: records.length,
    passed: records.filter((record) => record.status === "passed").length,
    failed: records.filter((record) => record.status === "failed").length,
    blocked: records.filter((record) => record.status === "blocked").length,
    skipped: records.filter((record) => record.status === "skipped").length,
    // Reused results were really executed (earlier in this round or a previous round)
    // and must stay counted as executed coverage; `reused` separately marks not re-run.
    executed: records.filter((record) => record.status === "passed" || record.status === "failed").length,
    reused: reusedCount
  };
  if (sawDslErrors) warnings.push("存在未通过 DSL 校验的用例，已阻止执行（不会伪装成可执行或通过）");
  const summary: ExecutionSummaryFile = {
    schemaVersion: 1,
    projectId: context.projectId,
    taskId: context.taskId,
    round: context.round,
    generatedAt: context.now().toISOString(),
    environment,
    counts,
    requiresApproval,
    results: records,
    warnings: Array.from(new Set(warnings)),
    unknowns: Array.from(new Set(unknowns))
  };
  if (input.baseUrl !== undefined) summary.baseUrl = input.baseUrl;
  if (cancelled) summary.cancelled = true;
  return summary;
}

async function readPreviousSummary(filePath: string, optional = false): Promise<ExecutionSummaryFile | undefined> {
  try {
    const { readJsonFile } = await import("../base/io.js");
    const raw = await readJsonFile<ExecutionSummaryFile>(path.resolve(filePath));
    if (!raw || !Array.isArray(raw.results)) return undefined;
    return raw;
  } catch (cause) {
    if (optional && (cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    if (optional) return undefined;
    throw cause;
  }
}
