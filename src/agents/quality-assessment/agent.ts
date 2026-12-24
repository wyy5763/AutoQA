import path from "node:path";
import type { TestCase, TestResult } from "../../core/types.js";
import { loadKnowledge } from "../../knowledge/index.js";
import { BaseAgent } from "../base/agent.js";
import { emitAgentLog, type AgentContext } from "../base/agent-context.js";
import { AgentCancelledError, AgentInputError, throwIfAborted } from "../base/agent-errors.js";
import type { AgentExecutionOutcome } from "../base/agent-result.js";
import { ensureDir, nowIso, readJsonFile, refPath, writeJsonFile } from "../base/io.js";
import { validateAgainstSchema } from "../base/schema-validator.js";
import type { TraceabilityEntry } from "../base/types.js";
import { padNumber, uniqueStrings } from "../base/text.js";
import type {
  DesignGapsFile,
  PageExploration,
  ScenarioExclusion,
  TestCasesFile,
  TestDesignCoverageFile,
  TestScenariosFile,
  TestScenario
} from "../test-design/types.js";
import type { RequirementAnalysis } from "../requirement-analysis/types.js";
import type { ExecutionSummaryFile } from "../test-execution/types.js";
import { analyzeQualityGaps } from "./gap-analyzer.js";
import { buildQualityNarrativePrompt, QUALITY_ASSESSMENT_PROMPT_VERSION } from "./prompt.js";
import { loadResultForRecord, reviewResults } from "./result-reviewer.js";
import { classifyRetestRoute, planRetest, retestGapKey } from "./retest-planner.js";
import type {
  QualityAssessment,
  QualityAssessmentAgentInput,
  QualityAssessmentAgentOutput,
  QualityCoverageGap,
  QualityDefect,
  QualityGateResult
} from "./types.js";

interface AiQualityNarrative {
  qualityConclusion: string;
  defectSuggestions: Array<{ defectId: string; suggestion: string }>;
  warnings: string[];
}

export class QualityAssessmentAgent extends BaseAgent<QualityAssessmentAgentInput> {
  readonly agentType = "quality_assessment" as const;
  readonly description = "A5 质量判断 Agent：独立复核执行结果、识别缺陷与漏测、生成补测请求与质量门禁";

  protected async execute(
    input: QualityAssessmentAgentInput,
    context: AgentContext,
    trace: TraceabilityEntry[]
  ): Promise<AgentExecutionOutcome> {
    if (!input.executionFile || !input.scenariosFile || !input.casesFile) {
      const missing: string[] = [];
      if (!input.executionFile) missing.push("executionFile");
      if (!input.scenariosFile) missing.push("scenariosFile");
      if (!input.casesFile) missing.push("casesFile");
      throw new AgentInputError("质量判断需要 executionFile、scenariosFile 与 casesFile", { missingInputs: missing });
    }
    throwIfAborted(context.signal);
    await ensureDir(context.artifactsDir);
    const warnings: string[] = [];

    const analysis = await loadArtifact<RequirementAnalysis>(
      input.requirementsFile,
      "requirement-analysis.schema.json",
      "requirement-analysis.json"
    );
    const exploration = await loadArtifact<PageExploration>(
      input.explorationFile,
      "page-exploration.schema.json",
      "page-exploration.json"
    );
    const scenariosFile = await loadArtifactTolerant<TestScenariosFile>(
      input.scenariosFile,
      "test-scenarios.schema.json",
      "test-scenarios.json",
      warnings
    );
    const casesFile = await loadArtifactTolerant<TestCasesFile>(
      input.casesFile,
      "test-cases.schema.json",
      "test-cases.json",
      warnings
    );
    const execution = await loadArtifactTolerant<ExecutionSummaryFile>(
      input.executionFile,
      "execution-summary.schema.json",
      "execution-summary.json",
      warnings
    );
    for (const [label, projectId] of [
      ["requirement-analysis.json", analysis.projectId],
      ["page-exploration.json", exploration.projectId],
      ["test-scenarios.json", scenariosFile.projectId],
      ["test-cases.json", casesFile.projectId],
      ["execution-summary.json", execution.projectId]
    ] as const) {
      if (projectId !== context.projectId) {
        throw new AgentInputError(`${label} 项目不一致：projectId=${projectId}，当前项目=${context.projectId}（项目数据隔离）`);
      }
    }

    const scenarios = scenariosFile.scenarios ?? [];
    const exclusions = scenariosFile.exclusions ?? [];
    const cases = casesFile.cases ?? [];
    const casesById = new Map(cases.map((testCase) => [testCase.id, testCase]));
    const caseScenarioMap = casesFile.caseScenarioMap ?? {};

    // Load persisted TestResult files for independent evidence review.
    const resultsByRunId = new Map<string, TestResult>();
    for (const record of execution.results) {
      const result = await loadResultForRecord(record);
      if (result) resultsByRunId.set(record.runId, result);
      else if (record.status !== "blocked") warnings.push(`未找到用例 ${record.caseId} 的执行结果文件（${record.resultPath ?? "无路径"}）`);
    }

    // Optional design artifacts: capability gaps and the design coverage matrix.
    let designGaps: DesignGapsFile | undefined;
    if (input.gapsFile) {
      try {
        const raw = await readJsonFile<DesignGapsFile>(path.resolve(input.gapsFile));
        if (raw.projectId !== context.projectId) {
          warnings.push(`design-gaps.json 项目不一致（projectId=${raw.projectId}），已忽略（项目数据隔离）`);
        } else {
          designGaps = raw;
        }
      } catch (cause) {
        warnings.push(`无法读取设计缺口清单：${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    let designCoverage: TestDesignCoverageFile | undefined;
    if (input.coverageFile) {
      try {
        const raw = await readJsonFile<TestDesignCoverageFile>(path.resolve(input.coverageFile));
        if (raw.projectId !== context.projectId) {
          warnings.push(`test-design-coverage.json 项目不一致（projectId=${raw.projectId}），已忽略（项目数据隔离）`);
        } else {
          designCoverage = raw;
        }
      } catch (cause) {
        warnings.push(`无法读取设计覆盖矩阵：${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    throwIfAborted(context.signal);

    const review = reviewResults({
      scenarios,
      exclusions,
      casesById,
      caseScenarioMap,
      execution,
      resultsByRunId,
      workspaceRel: (filePath) => refPath(context.workspaceDir, filePath),
      now: context.now
    });

    const maxRounds = input.maxRounds ?? loadKnowledge().workflow.defaults.maxRetestRounds;
    const previousGapKeys = new Set<string>();
    if (input.previousRetestRequestFile) {
      try {
        const previousRequest = await readJsonFile<{
          gaps?: Array<{ featureId: string; category: string; missingScenario: string }>;
        }>(path.resolve(input.previousRetestRequestFile));
        for (const gap of previousRequest.gaps ?? []) {
          previousGapKeys.add(
            retestGapKey({
              featureId: gap.featureId,
              category: gap.category,
              dimension: gap.category,
              missingScenario: gap.missingScenario
            })
          );
        }
      } catch (cause) {
        warnings.push(`无法读取上一轮补测请求：${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }

    const gapAnalysis = analyzeQualityGaps(
      {
        projectId: context.projectId,
        taskId: context.taskId,
        analysis,
        exploration,
        scenarios,
        exclusions,
        cases,
        caseScenarioMap,
        execution,
        ...(input.coverageFile !== undefined ? { coverageFile: input.coverageFile } : {}),
        ...(designCoverage !== undefined ? { designCoverage } : {}),
        ...(designGaps !== undefined ? { designGaps } : {}),
        round: context.round,
        maxRounds,
        previousGapKeys
      },
      review.reviews
    );
    const coverageGaps: QualityCoverageGap[] = gapAnalysis.gaps.map((gap) => ({
      ...gap,
      route: gap.route ?? classifyRetestRoute(gap)
    }));
    const retestPlan = planRetest({
      round: context.round,
      maxRounds,
      gaps: coverageGaps,
      previousGapKeys
    });

    // Quality gate
    const blockers: string[] = [...review.blockers, ...gapAnalysis.blockers];
    const disclosures: string[] = [...review.disclosures, ...gapAnalysis.disclosures];
    const severeDefects = review.defects.filter((defect) => defect.severity === "critical" || defect.severity === "high");
    const otherDefects = review.defects.filter((defect) => defect.severity !== "critical" && defect.severity !== "high");
    for (const defect of severeDefects) {
      blockers.push(`存在${defect.severity}缺陷 ${defect.defectId}：${defect.title}`);
    }
    if (otherDefects.length > 0) {
      disclosures.push(`存在 ${otherDefects.length} 项中/低严重度缺陷：${otherDefects.map((defect) => `${defect.defectId}(${defect.severity})`).join("、")}`);
    }
    const unconfirmedDefects = review.defects.filter((defect) => defect.confirmed === false);
    for (const defect of unconfirmedDefects) {
      disclosures.push(`缺陷 ${defect.defectId} 证据不足或未确认，需人工复核`);
    }
    if (retestPlan.budgetExhausted) {
      blockers.push(retestPlan.reason ?? "补测轮次已用尽，仍存在未关闭覆盖缺口");
    } else if (retestPlan.request && coverageGaps.length > 0) {
      disclosures.push(
        `发现 ${coverageGaps.length} 项覆盖缺口，已生成补测请求 ${retestPlan.request.requestId}（路由回测试设计 Agent 第 ${context.round + 1} 轮）`
      );
    }
    const gate: QualityGateResult = {
      passed: uniqueStrings(blockers).length === 0,
      blockers: uniqueStrings(blockers),
      disclosures: uniqueStrings(disclosures)
    };

    const counts = {
      scenarios: scenarios.length,
      automatableScenarios: scenarios.filter((scenario) => scenario.automatable).length,
      nonAutomatableScenarios: scenarios.filter((scenario) => !scenario.automatable).length,
      cases: cases.length,
      executionTotal: execution.counts.total,
      executed: execution.counts.executed,
      passed: execution.counts.passed,
      failed: execution.counts.failed,
      blocked: execution.counts.blocked,
      skipped: execution.counts.skipped,
      reused: execution.counts.reused
    };
    const defectsByCategory: Record<string, number> = {};
    const defectsBySeverity: Record<string, number> = {};
    for (const defect of review.defects) {
      defectsByCategory[defect.category] = (defectsByCategory[defect.category] ?? 0) + 1;
      defectsBySeverity[defect.severity] = (defectsBySeverity[defect.severity] ?? 0) + 1;
    }
    const summary: Record<string, unknown> = {
      round: context.round,
      maxRounds,
      ...counts,
      defects: review.defects.length,
      defectsByCategory,
      defectsBySeverity,
      severeDefects: severeDefects.length,
      automationIssues: review.automationIssues.length,
      coverageGaps: coverageGaps.length,
      closableCoverageGaps: coverageGaps.filter((gap) => gap.closable !== false).length,
      passedWithoutAssertions: review.passedWithoutAssertions,
      passedWithoutEvidence: review.passedWithoutEvidence,
      unverifiedBusiness: review.unverifiedBusiness,
      weakAssertionPasses: review.weakAssertionPasses,
      unverifiedBusinessCaseIds: review.unverifiedBusinessCaseIds,
      evidenceIssues: review.evidenceIssues,
      resultInconsistencies: review.resultInconsistencies,
      unsupportedCapabilities: gapAnalysis.unsupportedCapabilities,
      gatePassed: gate.passed,
      gateBlockers: gate.blockers.length,
      gateDisclosures: gate.disclosures.length,
      retestRequested: retestPlan.retestRequested,
      retestReason: retestPlan.reason ?? null
    };

    // Deterministic conclusion (AI may only add advisory narrative text).
    const deterministicConclusion = buildConclusion({
      gate,
      defects: review.defects,
      counts,
      coverageGaps,
      retestPlan,
      round: context.round,
      maxRounds,
      unverifiedBusiness: review.unverifiedBusiness
    });

    let qualityAssessment: QualityAssessment = {
      schemaVersion: 1,
      projectId: context.projectId,
      taskId: context.taskId,
      generatedAt: nowIso(context.now),
      defects: review.defects,
      automationIssues: review.automationIssues,
      coverageGaps,
      gate,
      summary,
      qualityConclusion: deterministicConclusion,
      retestRequested: retestPlan.retestRequested
    };

    // Optional AI advisory narrative (never changes gate/defects/counts).
    if (context.ai?.enabled) {
      const prompt = buildQualityNarrativePrompt({
        deterministicConclusion,
        gate,
        summary,
        defectsSummary: review.defects
          .map((defect) => `${defect.defectId} | ${defect.category} | ${defect.severity} | ${defect.title} | ${defect.description}`)
          .join("\n")
      });
      const narrative = await context.ai.suggest<AiQualityNarrative>({
        agentType: this.agentType,
        stage: context.stage,
        schemaFile: "ai-quality-narrative.schema.json",
        systemPrompt: prompt.systemPrompt,
        userPrompt: prompt.userPrompt,
        promptVersion: QUALITY_ASSESSMENT_PROMPT_VERSION,
        signal: context.signal,
        trace
      });
      if (narrative.status === "cancelled") throw new AgentCancelledError("质量判断 AI 调用被取消");
      if (narrative.status === "used" && narrative.data) {
        const suggestionsApplied: string[] = [];
        for (const suggestion of narrative.data.defectSuggestions) {
          const defect = qualityAssessment.defects.find((item) => item.defectId === suggestion.defectId);
          if (!defect) {
            warnings.push(`AI 建议引用了不存在的缺陷 ${suggestion.defectId}，已忽略`);
            continue;
          }
          if (!defect.suggestion || defect.suggestion.trim().length === 0) {
            defect.suggestion = suggestion.suggestion;
            suggestionsApplied.push(defect.defectId);
          }
        }
        summary.aiNarrative = {
          qualityConclusion: narrative.data.qualityConclusion,
          defectSuggestionsApplied: suggestionsApplied,
          model: narrative.model ?? null
        };
        warnings.push("AI 质量叙述建议已写入 summary.aiNarrative 与空 suggestion 字段，未改变确定性结论、缺陷分类与门禁");
        warnings.push(...narrative.data.warnings);
        // Rebuild the object with the same deterministic conclusion/gate.
        qualityAssessment = {
          ...qualityAssessment,
          defects: qualityAssessment.defects.map(stripUndefined),
          summary
        };
      } else if (narrative.status === "unavailable" || narrative.status === "budget") {
        warnings.push(`AI 质量叙述建议不可用（${narrative.errorCode ?? narrative.status}）：已仅使用确定性结论`);
      }
    }

    if (retestPlan.request) {
      const requestFile = path.join(context.artifactsDir, "retest-request.json");
      const validatedRequest = validateAgainstSchema<Record<string, unknown>>(
        "retest-request.schema.json",
        retestPlan.request,
        "retest-request.json"
      );
      await writeJsonFile(requestFile, validatedRequest);
      const requestRef = refPath(context.workspaceDir, requestFile);
      qualityAssessment.retestRequestRef = requestRef;
    }

    const validated = validateAgainstSchema<QualityAssessment>(
      "quality-assessment.schema.json",
      qualityAssessment,
      "quality-assessment.json"
    );
    const filePath = path.join(context.artifactsDir, "quality-assessment.json");
    await writeJsonFile(filePath, validated);
    const outputRef = refPath(context.workspaceDir, filePath);
    const sourceRefs = [
      input.requirementsFile.replace(/\\/g, "/"),
      input.explorationFile.replace(/\\/g, "/"),
      input.scenariosFile.replace(/\\/g, "/"),
      input.casesFile.replace(/\\/g, "/"),
      input.executionFile.replace(/\\/g, "/"),
      ...(input.coverageFile ? [input.coverageFile.replace(/\\/g, "/")] : []),
      ...(input.gapsFile ? [input.gapsFile.replace(/\\/g, "/")] : [])
    ];
    trace.push({ artifact: outputRef, sourceRefs });
    if (validated.retestRequestRef) {
      trace.push({ artifact: validated.retestRequestRef, sourceRefs: [outputRef] });
    }
    emitAgentLog(context, {
      type: "artifact:written",
      detail: {
        artifact: outputRef,
        defects: validated.defects.length,
        gaps: validated.coverageGaps.length,
        gatePassed: validated.gate.passed,
        retestRequested: validated.retestRequested === true
      }
    });

    const output: QualityAssessmentAgentOutput = {
      filePath,
      ...(validated.retestRequestRef !== undefined
        ? { retestRequestFile: path.join(context.artifactsDir, "retest-request.json") }
        : {}),
      assessment: validated
    };
    const evidenceRefs = uniqueStrings([
      input.executionFile.replace(/\\/g, "/"),
      ...execution.results.flatMap((record) => [
        ...(record.resultPath ? [refPath(context.workspaceDir, record.resultPath)] : []),
        ...(record.evidenceIndexPath ? [refPath(context.workspaceDir, record.evidenceIndexPath)] : []),
        ...(record.eventsPath ? [refPath(context.workspaceDir, record.eventsPath)] : []),
        ...(record.evidencePaths ?? [])
      ])
    ]);
    const metrics = {
      round: context.round,
      maxRounds,
      defects: validated.defects.length,
      severeDefects: severeDefects.length,
      automationIssues: validated.automationIssues.length,
      coverageGaps: validated.coverageGaps.length,
      closableCoverageGaps: validated.coverageGaps.filter((gap) => gap.closable !== false).length,
      gatePassed: validated.gate.passed,
      retestRequested: validated.retestRequested === true,
      retestRequestRef: validated.retestRequestRef ?? null,
      aiUsed: trace.some((entry) => entry.artifact === "ai-suggestion" && entry.aiUsed === true),
      outputFile: output.filePath
    };
    return {
      status: "completed",
      summary: `质量判断完成（第 ${context.round} 轮）：缺陷 ${validated.defects.length} 项（严重 ${severeDefects.length}），自动化问题 ${validated.automationIssues.length} 项，覆盖缺口 ${validated.coverageGaps.length} 项；质量门禁${validated.gate.passed ? "通过" : "未通过"}${validated.retestRequested ? "，已发起补测请求" : ""}`,
      outputRef,
      outputRefs: [outputRef, ...(validated.retestRequestRef ? [validated.retestRequestRef] : [])],
      evidenceRefs,
      warnings: uniqueStrings(warnings),
      unknowns: uniqueStrings(gate.blockers),
      nextAction: validated.retestRequested ? "test_design" : "test_report",
      metrics
    };
  }
}

function stripUndefined<T extends object>(value: T): T {
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) output[key] = item;
  }
  return output as T;
}

async function loadArtifact<T>(filePath: string, schemaFile: string | undefined, label: string): Promise<T> {
  const absolute = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = await readJsonFile(absolute);
  } catch (cause) {
    throw new AgentInputError(`无法读取 ${label}（${absolute}）：${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (schemaFile) {
    try {
      return validateAgainstSchema<T>(schemaFile, raw, label);
    } catch (cause) {
      const errors = cause instanceof Error ? (cause as { errors?: string[] }).errors ?? [cause.message] : [String(cause)];
      throw new AgentInputError(`输入产物 ${label} 未通过 Schema 校验：${errors.join("; ")}`);
    }
  }
  return raw as T;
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

function buildConclusion(input: {
  gate: QualityGateResult;
  defects: QualityDefect[];
  counts: Record<string, number>;
  coverageGaps: QualityCoverageGap[];
  retestPlan: { retestRequested: boolean; budgetExhausted: boolean };
  round: number;
  maxRounds: number;
  unverifiedBusiness?: number;
}): string {
  const parts: string[] = [];
  parts.push(
    `第 ${input.round} 轮质量评估：执行用例 ${input.counts.executionTotal} 条，通过 ${input.counts.passed}，失败 ${input.counts.failed}，阻塞 ${input.counts.blocked}，跳过 ${input.counts.skipped}`
  );
  if ((input.unverifiedBusiness ?? 0) > 0) {
    parts.push(`其中 ${input.unverifiedBusiness} 条仅通过页面结构断言，业务结果未验证（不计为通过）`);
  }
  parts.push(`识别产品缺陷 ${input.defects.length} 项`);
  parts.push(`覆盖缺口 ${input.coverageGaps.length} 项`);
  if (input.gate.passed) {
    parts.push("质量门禁通过");
    if (input.coverageGaps.length > 0) parts.push("但存在已披露的非阻断缺口/披露项，不建议表述为无风险发布");
  } else {
    parts.push(`质量门禁未通过（${input.gate.blockers.length} 项阻断）：${input.gate.blockers.slice(0, 3).join("；")}`);
  }
  if (input.retestPlan.retestRequested) {
    parts.push(`已生成补测请求，进入第 ${input.round + 1} 轮（上限 ${input.maxRounds} 轮）`);
  } else if (input.retestPlan.budgetExhausted) {
    parts.push("补测轮次已用尽，仍存在未关闭覆盖缺口");
  }
  return parts.join("；");
}
