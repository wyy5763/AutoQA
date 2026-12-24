import path from "node:path";
import { BaseAgent } from "../base/agent.js";
import { emitAgentLog, type AgentContext } from "../base/agent-context.js";
import { AgentCancelledError, AgentInputError, throwIfAborted } from "../base/agent-errors.js";
import type { AgentExecutionOutcome } from "../base/agent-result.js";
import { ensureDir, nowIso, readJsonFile, refPath, writeJsonFile, writeTextFile } from "../base/io.js";
import { validateAgainstSchema } from "../base/schema-validator.js";
import type { TraceabilityEntry } from "../base/types.js";
import { uniqueStrings } from "../base/text.js";
import { initReportRound, ReportRoundExistsError } from "../../reporting/workspace.js";
import type { RequirementAnalysis } from "../requirement-analysis/types.js";
import type { PageExploration } from "../page-exploration/types.js";
import type {
  DesignGapsFile,
  TestCasesFile,
  TestDesignCoverageFile,
  TestScenariosFile
} from "../test-design/types.js";
import type { ExecutionSummaryFile } from "../test-execution/types.js";
import type { QualityAssessment } from "../quality-assessment/types.js";
import { renderReportHtml } from "./html.js";
import { renderDefectsMarkdown, renderReportMarkdown } from "./markdown.js";
import { buildReportNarrativePrompt, TEST_REPORT_PROMPT_VERSION } from "./prompt.js";
import { buildReport } from "./report-analyzer.js";
import type { TestReport, TestReportAgentInput, TestReportAgentOutput } from "./types.js";

interface AiReportNarrative {
  executiveSummary: string;
  riskNotes: string[];
  warnings: string[];
}

export class TestReportAgent extends BaseAgent<TestReportAgentInput> {
  readonly agentType = "test_report" as const;
  readonly description = "A6 测试报告 Agent：汇总六阶段数据，生成可追溯的 JSON/Markdown/HTML 测试报告";

  protected async execute(
    input: TestReportAgentInput,
    context: AgentContext,
    trace: TraceabilityEntry[]
  ): Promise<AgentExecutionOutcome> {
    const missingInputs: string[] = [];
    for (const [label, value] of [
      ["requirementsFile", input.requirementsFile],
      ["explorationFile", input.explorationFile],
      ["scenariosFile", input.scenariosFile],
      ["casesFile", input.casesFile],
      ["executionFile", input.executionFile],
      ["qualityFile", input.qualityFile]
    ] as const) {
      if (!value) missingInputs.push(label);
    }
    if (missingInputs.length > 0) {
      throw new AgentInputError(`测试报告缺少输入 ${missingInputs.join("、")}`, { missingInputs });
    }
    throwIfAborted(context.signal);
    await ensureDir(context.artifactsDir);
    const warnings: string[] = [];
    const workspaceRel = (filePath: string): string => refPath(context.workspaceDir, filePath);

    const analysis = await loadArtifact<RequirementAnalysis>(input.requirementsFile, "requirement-analysis.schema.json", "requirement-analysis.json");
    const exploration = await loadArtifact<PageExploration>(input.explorationFile, "page-exploration.schema.json", "page-exploration.json");
    const scenariosFile = await loadArtifactTolerant<TestScenariosFile>(input.scenariosFile, "test-scenarios.schema.json", "test-scenarios.json", warnings);
    const casesFile = await loadArtifactTolerant<TestCasesFile>(input.casesFile, "test-cases.schema.json", "test-cases.json", warnings);
    const execution = await loadArtifactTolerant<ExecutionSummaryFile>(input.executionFile, "execution-summary.schema.json", "execution-summary.json", warnings);
    const quality = await loadArtifact<QualityAssessment>(input.qualityFile, "quality-assessment.schema.json", "quality-assessment.json");
    const projectChecks: Array<[string, string]> = [
      ["requirement-analysis.json", analysis.projectId],
      ["page-exploration.json", exploration.projectId],
      ["test-scenarios.json", scenariosFile.projectId],
      ["test-cases.json", casesFile.projectId],
      ["execution-summary.json", execution.projectId],
      ["quality-assessment.json", quality.projectId]
    ];
    for (const [label, projectId] of projectChecks) {
      if (projectId !== context.projectId) {
        throw new AgentInputError(`${label} 项目不一致：projectId=${projectId}，当前项目=${context.projectId}（项目数据隔离）`);
      }
    }
    let designCoverage: TestDesignCoverageFile | undefined;
    if (input.coverageFile) {
      try {
        designCoverage = await readJsonFile<TestDesignCoverageFile>(path.resolve(input.coverageFile));
      } catch (cause) {
        warnings.push(`无法读取覆盖分析文件：${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    let designGaps: DesignGapsFile | undefined;
    if (input.gapsFile) {
      try {
        designGaps = await readJsonFile<DesignGapsFile>(path.resolve(input.gapsFile));
      } catch (cause) {
        warnings.push(`无法读取设计缺口文件：${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    const round = input.rounds && input.rounds.length > 0
      ? Math.max(...input.rounds.map((item) => item.round))
      : Math.max(scenariosFile.round ?? 1, context.round);

    // Build traceability entries: upstream agent trace + artifact files + run results.
    const traceabilityEntries: Array<Record<string, unknown>> = [];
    for (const entry of input.traceability ?? []) {
      traceabilityEntries.push({ ...entry });
    }
    for (const entry of trace) {
      if (entry.artifact === "ai-suggestion") continue;
      traceabilityEntries.push({ ...entry });
    }
    const artifactFiles: Array<[string, string[]]> = [
      [input.requirementsFile, ["input:requirement"]],
      [input.explorationFile, [workspaceRel(path.resolve(input.requirementsFile))]]
    ];
    if (input.coverageFile) artifactFiles.push([input.coverageFile, [workspaceRel(path.resolve(input.scenariosFile))]]);
    if (input.gapsFile) artifactFiles.push([input.gapsFile, [workspaceRel(path.resolve(input.scenariosFile))]]);
    artifactFiles.push(
      [input.scenariosFile, [workspaceRel(path.resolve(input.requirementsFile)), workspaceRel(path.resolve(input.explorationFile))]],
      [input.casesFile, [workspaceRel(path.resolve(input.scenariosFile))]],
      [input.executionFile, [workspaceRel(path.resolve(input.casesFile))]],
      [input.qualityFile, [workspaceRel(path.resolve(input.scenariosFile)), workspaceRel(path.resolve(input.executionFile))]]
    );
    if (input.retestRequestFile) artifactFiles.push([input.retestRequestFile, [workspaceRel(path.resolve(input.qualityFile))]]);
    for (const [filePath, sourceRefs] of artifactFiles) {
      const ref = workspaceRel(path.resolve(filePath));
      if (!traceabilityEntries.some((entry) => entry.artifact === ref)) {
        traceabilityEntries.push({ artifact: ref, sourceRefs });
      }
    }
    for (const record of execution.results) {
      if (!record.resultPath) continue;
      const ref = workspaceRel(record.resultPath);
      if (traceabilityEntries.some((entry) => entry.artifact === ref)) continue;
      traceabilityEntries.push({
        artifact: ref,
        sourceRefs: [`case:${record.caseId}`, ...(record.scenarioId ? [`scenario:${record.scenarioId}`] : []), `run:${record.runId}`],
        note: `status=${record.status}; evidence=${record.evidenceCount}`
      });
    }

    const built = buildReport({
      projectId: context.projectId,
      taskId: context.taskId,
      generatedAt: nowIso(context.now),
      workspaceRel,
      analysis,
      exploration,
      scenarios: scenariosFile.scenarios ?? [],
      exclusions: scenariosFile.exclusions ?? [],
      cases: casesFile.cases ?? [],
      caseScenarioMap: casesFile.caseScenarioMap ?? {},
      execution,
      quality,
      round,
      ...(designCoverage !== undefined ? { designCoverage } : {}),
      ...(designGaps !== undefined ? { designGaps } : {}),
      ...(input.retestHistory !== undefined ? { retestHistory: input.retestHistory } : {}),
      ...(input.feature !== undefined ? { feature: input.feature } : {}),
      ...(input.env !== undefined ? { environment: input.env } : {}),
      ...(input.projectUrl !== undefined ? { projectUrl: input.projectUrl } : {}),
      traceabilityEntries,
      ...(input.agentProcess !== undefined
        ? { agentProcess: input.agentProcess as unknown as Array<Record<string, unknown>> }
        : {})
    });
    warnings.push(...built.warnings);
    const report: TestReport = built.report;

    // Optional AI narrative: advisory text only; numbers/gate/recommendation stay deterministic.
    if (context.ai?.enabled) {
      const prompt = buildReportNarrativePrompt({
        overviewSummary: JSON.stringify(report.overview),
        conclusion: report.qualityConclusion,
        recommendation: report.releaseRecommendation,
        metricsSummary: JSON.stringify(report.metrics),
        risksSummary: JSON.stringify(report.riskAnalysis ?? [])
      });
      const narrative = await context.ai.suggest<AiReportNarrative>({
        agentType: this.agentType,
        stage: context.stage,
        schemaFile: "ai-report-narrative.schema.json",
        systemPrompt: prompt.systemPrompt,
        userPrompt: prompt.userPrompt,
        promptVersion: TEST_REPORT_PROMPT_VERSION,
        signal: context.signal,
        trace
      });
      if (narrative.status === "cancelled") throw new AgentCancelledError("测试报告 AI 调用被取消");
      if (narrative.status === "used" && narrative.data) {
        report.overview.aiNarrative = {
          executiveSummary: narrative.data.executiveSummary,
          riskNotes: narrative.data.riskNotes,
          model: narrative.model ?? null,
          note: "模型生成的建议性摘要，不改变统计数字、缺陷、质量结论与发布建议"
        };
        warnings.push("AI 报告摘要已写入 overview.aiNarrative（仅作参考），统计数字与结论保持确定性输出");
        warnings.push(...narrative.data.warnings);
      } else if (narrative.status === "unavailable" || narrative.status === "budget") {
        warnings.push(`AI 报告摘要不可用（${narrative.errorCode ?? narrative.status}）：已仅使用确定性报告内容`);
      }
    }

    // Validate final report BEFORE writing.
    const validated = validateAgainstSchema<TestReport>("test-report.schema.json", report, "test-report.json");
    validated.traceability.push({ artifact: "test-report.json", sourceRefs: ["test-scenarios.json", "execution-summary.json", "quality-assessment.json"] });

    const outputDir = path.resolve(input.outputDir ?? context.artifactsDir);
    await ensureDir(outputDir);
    const reportFile = path.join(outputDir, "test-report.json");
    const markdownFile = path.join(outputDir, "test-report.md");
    const htmlFile = path.join(outputDir, "test-report.html");
    const defectsFile = path.join(outputDir, "defects.md");
    const coverageFile = path.join(outputDir, "coverage-analysis.json");
    const unexecutedFile = path.join(outputDir, "unexecuted.json");
    const markdown = renderReportMarkdown(validated);
    const defectsMarkdown = renderDefectsMarkdown(validated);
    const html = renderReportHtml(validated);
    await writeJsonFile(reportFile, validated);
    await writeTextFile(markdownFile, markdown);
    await writeTextFile(htmlFile, html);
    await writeTextFile(defectsFile, defectsMarkdown);
    const coverageAnalysis = validateAgainstSchema<Record<string, unknown>>(
      "coverage-analysis.schema.json",
      validated.coverage,
      "coverage-analysis.json"
    );
    const unexecutedData = validateAgainstSchema<Record<string, unknown>>(
      "unexecuted.schema.json",
      {
        projectId: validated.projectId,
        taskId: validated.taskId,
        generatedAt: validated.generatedAt,
        unexecuted: validated.unexecuted
      },
      "unexecuted.json"
    );
    await writeJsonFile(coverageFile, coverageAnalysis);
    await writeJsonFile(unexecutedFile, unexecutedData);

    // Reuse the tester-bak compatible report workspace when a reports root is requested.
    let reportsRoundDir: string | undefined;
    if (input.reportsRoot) {
      try {
        const workspace = await initReportRound({
          reportsRoot: input.reportsRoot,
          project: context.projectId,
          feature: input.feature ?? context.projectId,
          round: Math.max(round, (input.retestHistory?.length ?? 0) + 1),
          ...(input.author !== undefined ? { author: input.author } : {}),
          ...(input.origin !== undefined ? { origin: input.origin } : {}),
          env: input.env ?? execution.environment,
          now: context.now(),
          createTemplates: true
        });
        await writeTextFile(path.join(workspace.roundDir, "05-测试交付报告.md"), markdown);
        await writeTextFile(path.join(workspace.roundDir, "04-缺陷清单.md"), defectsMarkdown);
        await writeTextFile(path.join(workspace.roundDir, "测试报告.html"), html);
        await writeJsonFile(path.join(workspace.roundDir, "test-report.json"), validated);
        reportsRoundDir = workspace.roundDir;
      } catch (cause) {
        if (cause instanceof ReportRoundExistsError) {
          warnings.push(`报告工作区轮次目录已存在，未覆盖历史报告：${cause.roundDir}；报告已写入 ${outputDir}`);
        } else {
          warnings.push(`写入报告工作区失败：${cause instanceof Error ? cause.message : String(cause)}；报告已写入 ${outputDir}`);
        }
      }
    }

    const reportRef = workspaceRel(reportFile);
    trace.push({ artifact: reportRef, sourceRefs: [workspaceRel(path.resolve(input.scenariosFile)), workspaceRel(path.resolve(input.executionFile)), workspaceRel(path.resolve(input.qualityFile))] });
    emitAgentLog(context, {
      type: "artifact:written",
      detail: { artifact: reportRef, defects: validated.defects.length, releaseRecommendation: validated.releaseRecommendation }
    });

    const output: TestReportAgentOutput = {
      reportFile,
      markdownFile,
      htmlFile,
      defectsFile,
      coverageFile,
      unexecutedFile,
      report: validated,
      ...(reportsRoundDir !== undefined ? { reportsRoundDir } : {})
    };
    const defects = validated.defects;
    const severeDefects = defects.filter((defect) => defect.severity === "critical" || defect.severity === "high");
    const metrics = {
      defects: defects.length,
      severeDefects: severeDefects.length,
      automationIssues: Array.isArray((validated.overview as { automationIssues?: unknown }).automationIssues)
        ? ((validated.overview as { automationIssues: unknown[] }).automationIssues.length)
        : 0,
      coverageGaps: quality.coverageGaps.length,
      unexecuted: validated.unexecuted.length,
      releaseRecommendation: validated.releaseRecommendation,
      reportsRoundDir: reportsRoundDir ?? null,
      aiUsed: trace.some((entry) => entry.artifact === "ai-suggestion" && entry.aiUsed === true),
      files: {
        report: reportFile,
        markdown: markdownFile,
        html: htmlFile,
        defects: defectsFile,
        coverage: coverageFile,
        unexecuted: unexecutedFile
      }
    };
    return {
      status: "completed",
      summary: `测试报告生成完成：缺陷 ${defects.length} 项（严重 ${severeDefects.length}），未执行项 ${validated.unexecuted.length}，发布建议：${validated.releaseRecommendation}`,
      outputRef: reportRef,
      outputRefs: [
        reportRef,
        workspaceRel(markdownFile),
        workspaceRel(htmlFile),
        workspaceRel(defectsFile),
        workspaceRel(coverageFile),
        workspaceRel(unexecutedFile)
      ],
      warnings: uniqueStrings(warnings),
      unknowns: [],
      nextAction: null,
      metrics
    };
  }
}

async function loadArtifactTolerant<T>(
  filePath: string,
  schemaFile: string,
  label: string,
  warnings: string[]
): Promise<T> {
  const absolute = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = await readJsonFile(absolute);
  } catch (cause) {
    throw new AgentInputError(`无法读取 ${label}（${absolute}）：${cause instanceof Error ? cause.message : String(cause)}`);
  }
  try {
    return validateAgainstSchema<T>(schemaFile, raw, label);
  } catch (cause) {
    const errors = cause instanceof Error ? (cause as { errors?: string[] }).errors ?? [cause.message] : [String(cause)];
    warnings.push(`历史产物 ${label} 未通过文件级 Schema 校验（已按兼容模式读取）：${errors.slice(0, 3).join("; ")}`);
    return raw as T;
  }
}

async function loadArtifact<T>(filePath: string, schemaFile: string | undefined, label: string): Promise<T> {
  const absolute = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = await readJsonFile(absolute);
  } catch (cause) {
    throw new AgentInputError(`无法读取 ${label}（${absolute}）：${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (!schemaFile) return raw as T;
  try {
    return validateAgainstSchema<T>(schemaFile, raw, label);
  } catch (cause) {
    const errors = cause instanceof Error ? (cause as { errors?: string[] }).errors ?? [cause.message] : [String(cause)];
    throw new AgentInputError(`输入产物 ${label} 未通过 Schema 校验：${errors.join("; ")}`);
  }
}
