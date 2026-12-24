import path from "node:path";
import { BaseAgent } from "../base/agent.js";
import { emitAgentLog, type AgentContext } from "../base/agent-context.js";
import { AgentInputError, throwIfAborted } from "../base/agent-errors.js";
import type { AgentExecutionOutcome } from "../base/agent-result.js";
import { ensureDir, readJsonFile, refPath, writeJsonFile } from "../base/io.js";
import { validateAgainstSchema } from "../base/schema-validator.js";
import { uniqueStrings } from "../base/text.js";
import type { TraceabilityEntry } from "../base/types.js";
import { executeTestCases, type LoadedCasesFile } from "./execution-adapter.js";
import type { TestExecutionAgentInput, TestExecutionAgentOutput } from "./types.js";

export class TestExecutionAgent extends BaseAgent<TestExecutionAgentInput> {
  readonly agentType = "test_execution" as const;
  readonly description = "A4 测试执行 Agent：校验 DSL 与风险策略，调用现有 Runner/Ego 执行并收集证据";

  protected async execute(
    input: TestExecutionAgentInput,
    context: AgentContext,
    trace: TraceabilityEntry[]
  ): Promise<AgentExecutionOutcome> {
    if (!input.casesFile) {
      throw new AgentInputError("测试执行需要 casesFile（test-cases.json）", { missingInputs: ["casesFile"] });
    }
    throwIfAborted(context.signal);
    await ensureDir(context.artifactsDir);

    const casesPath = path.resolve(input.casesFile);
    let loaded: LoadedCasesFile;
    try {
      loaded = await readJsonFile<LoadedCasesFile>(casesPath);
    } catch (cause) {
      throw new AgentInputError(`无法读取用例文件 ${casesPath}：${cause instanceof Error ? cause.message : String(cause)}`);
    }
    if (!Array.isArray(loaded.cases)) {
      throw new AgentInputError(`用例文件 ${casesPath} 缺少 cases 数组`);
    }
    if (loaded.projectId && loaded.projectId !== context.projectId) {
      throw new AgentInputError(
        `用例文件项目不一致：projectId=${loaded.projectId}，当前项目=${context.projectId}（项目数据隔离）`
      );
    }
    if (loaded.projectId === undefined) loaded.projectId = context.projectId;
    if (!loaded.caseScenarioMap) loaded.caseScenarioMap = {};

    const summary = await executeTestCases(input, loaded, {
      projectId: context.projectId,
      taskId: context.taskId,
      round: context.round,
      artifactsDir: context.artifactsDir,
      now: context.now,
      ...(context.signal !== undefined ? { signal: context.signal } : {}),
      log: (event) => emitAgentLog(context, { type: event.type, ...(event.detail !== undefined ? { detail: event.detail } : {}) })
    });
    const summaryPath = path.join(context.artifactsDir, "execution-summary.json");
    const validatedSummary = validateAgainstSchema<typeof summary>(
      "execution-summary.schema.json",
      summary,
      "execution-summary.json"
    );
    await writeJsonFile(summaryPath, validatedSummary);
    const summaryRef = refPath(context.workspaceDir, summaryPath);
    const casesRef = input.casesFile.replace(/\\/g, "/");
    trace.push({ artifact: summaryRef, sourceRefs: [casesRef] });
    for (const record of summary.results) {
      if (record.resultPath) {
        trace.push({
          artifact: refPath(context.workspaceDir, record.resultPath),
          sourceRefs: [record.caseId, ...(record.scenarioId !== undefined ? [record.scenarioId] : [])]
        });
      }
    }
    emitAgentLog(context, {
      type: "artifact:written",
      detail: { artifact: summaryRef, counts: summary.counts, requiresApproval: summary.requiresApproval.length }
    });

    const counts = summary.counts;
    const evidenceRefs = uniqueStrings(
      summary.results.flatMap((record) => [
        ...(record.resultPath ? [refPath(context.workspaceDir, record.resultPath)] : []),
        ...(record.evidenceIndexPath ? [refPath(context.workspaceDir, record.evidenceIndexPath)] : []),
        ...(record.eventsPath ? [refPath(context.workspaceDir, record.eventsPath)] : []),
        ...(record.evidencePaths ?? [])
      ])
    );
    const output: TestExecutionAgentOutput = { summaryFile: summaryPath, summary };
    const metrics = {
      round: context.round,
      total: counts.total,
      passed: counts.passed,
      failed: counts.failed,
      blocked: counts.blocked,
      skipped: counts.skipped,
      executed: counts.executed,
      reused: counts.reused,
      requiresApproval: summary.requiresApproval.length,
      cancelled: summary.cancelled === true,
      outputFile: output.summaryFile
    };
    if (summary.cancelled) {
      return {
        status: "cancelled",
        summary: `测试执行已取消（第 ${context.round} 轮）：已完成 ${counts.executed} 条，共记录 ${counts.total} 条`,
        outputRef: summaryRef,
        outputRefs: [summaryRef],
        evidenceRefs,
        warnings: summary.warnings,
        unknowns: summary.unknowns,
        nextAction: null,
        metrics
      };
    }
    if (summary.requiresApproval.length > 0) {
      return {
        status: "blocked",
        summary: `测试执行等待风险审批（第 ${context.round} 轮）：${summary.requiresApproval.length} 条 caution/destructive 用例缺少审批，已阻止执行`,
        outputRef: summaryRef,
        outputRefs: [summaryRef],
        evidenceRefs,
        warnings: summary.warnings,
        unknowns: summary.unknowns,
        nextAction: "approval_required",
        metrics
      };
    }
    return {
      status: "completed",
      summary: `测试执行完成（第 ${context.round} 轮）：共 ${counts.total} 条，通过 ${counts.passed}，失败 ${counts.failed}，阻塞 ${counts.blocked}，跳过 ${counts.skipped}，复用 ${counts.reused}，实际执行 ${counts.executed}`,
      outputRef: summaryRef,
      outputRefs: [summaryRef],
      evidenceRefs,
      warnings: summary.warnings,
      unknowns: summary.unknowns,
      nextAction: "quality_assessment",
      metrics
    };
  }
}
