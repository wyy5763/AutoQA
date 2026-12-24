import type { TestCase } from "../../core/types.js";
import { CURRENT_DSL_LABEL } from "../../knowledge/dsl-capabilities.js";
import { uniqueStrings } from "../base/text.js";
import type { RequirementAnalysis } from "../requirement-analysis/types.js";
import type { PageExploration } from "../page-exploration/types.js";
import {
  featurePageMap,
  flattenFeatures,
  matchedSecurityCapabilities
} from "../test-design/rule-engine.js";
import type {
  DesignGapsFile,
  TestCasesFile,
  TestDesignCoverageFile,
  TestScenario,
  TestScenariosFile
} from "../test-design/types.js";
import type { ExecutionCaseResultRecord, ExecutionSummaryFile } from "../test-execution/types.js";
import type { QualityAssessment, QualityDefect } from "../quality-assessment/types.js";
import type { TestReport } from "./types.js";

export interface BuildReportInput {
  projectId: string;
  taskId: string;
  generatedAt: string;
  workspaceRel: (filePath: string) => string;
  analysis: RequirementAnalysis;
  exploration: PageExploration;
  scenarios: TestScenario[];
  exclusions: TestScenariosFile["exclusions"];
  cases: TestCase[];
  caseScenarioMap: Record<string, string>;
  execution: ExecutionSummaryFile;
  quality: QualityAssessment;
  designCoverage?: TestDesignCoverageFile;
  designGaps?: DesignGapsFile;
  retestHistory?: Array<Record<string, unknown>>;
  round: number;
  feature?: string;
  environment?: string;
  projectUrl?: string;
  traceabilityEntries?: Array<Record<string, unknown>>;
  agentProcess?: Array<Record<string, unknown>>;
  evidenceLookup?: (record: ExecutionCaseResultRecord) => string[];
}

export interface ReportMetrics {
  featureIdentification: { totalFeatures: number; mappedFeatures: number; rate: number };
  testDesign: { totalFeatures: number; featuresWithScenario: number; featuresChecked: number; rate: number };
  testExecution: { totalCases: number; executedCases: number; rate: number; totalFeatures: number; executedFeatures: number; featureRate: number };
  testPassRate: { executed: number; passed: number; rate: number };
  exceptionCoverage: { totalFeatures: number; featuresWithScenario: number; featuresWithExclusion: number; rate: number };
  securityCoverage: { applicableFeatures: number; featuresWithScenario: number; rate: number };
}

export interface BuiltReport {
  report: TestReport;
  metrics: ReportMetrics;
  unexecuted: Array<Record<string, unknown>>;
  traceLinks: Array<Record<string, unknown>>;
  highRiskCount: number;
  warnings: string[];
}

function rate(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 10000) / 10000;
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function computeMetrics(input: BuildReportInput): ReportMetrics {
  const flat = flattenFeatures(input.analysis);
  const featurePages = featurePageMap(input.analysis, input.exploration);
  const totalFeatures = flat.length;
  const mappedFeatures = flat.filter(({ feature }) => featurePages.has(feature.featureId)).length;
  const featuresWithScenario = flat.filter(({ feature }) =>
    input.scenarios.some((scenario) => scenario.featureId === feature.featureId)
  ).length;
  const featuresChecked = flat.filter(({ feature }) => {
    const hasScenario = input.scenarios.some((scenario) => scenario.featureId === feature.featureId);
    const complete = (input.exclusions ?? []).some((exclusion) => exclusion.featureId === feature.featureId);
    return hasScenario || complete;
  }).length;

  const execution = input.execution.results;
  const executed = execution.filter((record) => record.status === "passed" || record.status === "failed");
  const unverifiedBusinessCaseIds = new Set<string>(
    Array.isArray(input.quality.summary.unverifiedBusinessCaseIds)
      ? (input.quality.summary.unverifiedBusinessCaseIds as unknown[]).filter((value): value is string => typeof value === "string")
      : []
  );
  // A5 may judge structural-only passes as unverified_business (business result not verified);
  // those cases are never counted as passed in the report metrics.
  const passed = execution.filter(
    (record) => record.status === "passed" && !unverifiedBusinessCaseIds.has(record.caseId)
  );
  const caseToFeature = new Map<string, string>();
  for (const testCase of input.cases) {
    const scenarioId = input.caseScenarioMap[testCase.id];
    const scenario = input.scenarios.find((item) => item.scenarioId === scenarioId);
    if (scenario) caseToFeature.set(testCase.id, scenario.featureId);
  }
  const executedFeatureIds = new Set(
    executed
      .map((record) => caseToFeature.get(record.caseId))
      .filter((featureId): featureId is string => typeof featureId === "string")
  );
  const exceptionFeatures = new Set(
    input.scenarios.filter((scenario) => scenario.dimension === "exception").map((scenario) => scenario.featureId)
  );
  const exceptionExclusionFeatures = new Set(
    (input.exclusions ?? []).filter((exclusion) => exclusion.dimension === "exception").map((exclusion) => exclusion.featureId)
  );
  const securityScenarioFeatures = new Set(
    input.scenarios.filter((scenario) => scenario.dimension === "security").map((scenario) => scenario.featureId)
  );
  let applicableSecurityFeatures = 0;
  let securityWithScenario = 0;
  for (const { requirement, feature } of flat) {
    if (securityScenarioFeatures.has(feature.featureId)) {
      applicableSecurityFeatures += 1;
      securityWithScenario += 1;
      continue;
    }
    const page = featurePages.get(feature.featureId);
    const caps = matchedSecurityCapabilities(requirement, feature, page);
    if (caps.length > 0) applicableSecurityFeatures += 1;
  }

  return {
    featureIdentification: {
      totalFeatures,
      mappedFeatures,
      rate: rate(mappedFeatures, totalFeatures)
    },
    testDesign: {
      totalFeatures,
      featuresWithScenario,
      featuresChecked,
      rate: rate(featuresWithScenario, totalFeatures)
    },
    testExecution: {
      totalCases: input.cases.length,
      executedCases: executed.length,
      rate: rate(executed.length, input.cases.length),
      totalFeatures,
      executedFeatures: executedFeatureIds.size,
      featureRate: rate(executedFeatureIds.size, totalFeatures)
    },
    testPassRate: {
      executed: executed.length,
      passed: passed.length,
      rate: rate(passed.length, executed.length)
    },
    exceptionCoverage: {
      totalFeatures,
      featuresWithScenario: exceptionFeatures.size,
      featuresWithExclusion: exceptionExclusionFeatures.size,
      rate: rate(exceptionFeatures.size, totalFeatures)
    },
    securityCoverage: {
      applicableFeatures: applicableSecurityFeatures,
      featuresWithScenario: securityWithScenario,
      rate: applicableSecurityFeatures > 0 ? rate(securityWithScenario, applicableSecurityFeatures) : 1
    }
  };
}

function buildUnexecuted(
  input: BuildReportInput
): Array<Record<string, unknown>> {
  const list: Array<Record<string, unknown>> = [];
  const recordsByCaseId = new Map(input.execution.results.map((record) => [record.caseId, record]));
  for (const testCase of input.cases) {
    const record = recordsByCaseId.get(testCase.id);
    if (record && (record.status === "passed" || record.status === "failed")) continue;
    const scenarioId = input.caseScenarioMap[testCase.id];
    const scenario = input.scenarios.find((item) => item.scenarioId === scenarioId);
    const entry: Record<string, unknown> = {
      type: "case",
      caseId: testCase.id,
      scenarioId: scenarioId ?? null,
      featureId: scenario?.featureId ?? null,
      title: testCase.title,
      priority: testCase.priority,
      risk: testCase.risk,
      status: record?.status ?? "not-executed",
      reason:
        record?.error ??
        (record?.blockedByApproval ? "缺少风险审批，已阻止执行" : record ? `执行状态：${record.status}` : "没有任何执行记录"),
      round: input.round
    };
    list.push(entry);
  }
  for (const scenario of input.scenarios) {
    if (scenario.automatable) continue;
    list.push({
      type: "scenario",
      scenarioId: scenario.scenarioId,
      featureId: scenario.featureId,
      dimension: scenario.dimension,
      title: scenario.title,
      priority: scenario.priority,
      status: "not-automatable",
      reason: scenario.unsupportedReason ?? "不可自动执行",
      round: input.round
    });
  }
  return list;
}

function buildRiskAnalysis(
  input: BuildReportInput,
  metrics: ReportMetrics,
  unexecuted: Array<Record<string, unknown>>,
  defects: QualityDefect[]
): Array<Record<string, unknown>> {
  const risks: Array<Record<string, unknown>> = [];
  const p0p1Unexecuted = unexecuted.filter(
    (item) => item.type === "case" && (item.priority === "P0" || item.priority === "P1")
  );
  if (p0p1Unexecuted.length > 0) {
    risks.push({
      level: "high",
      risk: `P0/P1 用例未执行 ${p0p1Unexecuted.length} 条`,
      basis: p0p1Unexecuted.map((item) => `${item.caseId}(${item.status})`).join("、")
    });
  }
  const securityUnsupported = input.scenarios.filter((scenario) => !scenario.automatable && scenario.dimension === "security");
  if (securityUnsupported.length > 0) {
    risks.push({
      level: "medium",
      risk: `安全场景 ${securityUnsupported.length} 条未自动执行，需要人工执行或扩展 DSL`,
      basis: uniqueStrings(securityUnsupported.map((scenario) => scenario.unsupportedReason ?? "能力限制")).join("；")
    });
  }
  const unresolvedGaps = input.quality.coverageGaps.filter((gap) => gap.closable !== false);
  if (unresolvedGaps.length > 0) {
    risks.push({
      level: unresolvedGaps.some((gap) => gap.severity === "critical" || gap.severity === "high") ? "high" : "medium",
      risk: `仍有 ${unresolvedGaps.length} 项可补测覆盖缺口未关闭`,
      basis: unresolvedGaps.map((gap) => `${gap.featureId} ${gap.missingScenario}`).join("；")
    });
  }
  if (input.quality.automationIssues.length > 0) {
    risks.push({
      level: "medium",
      risk: `存在 ${input.quality.automationIssues.length} 项自动化/环境问题（不计入产品缺陷）`,
      basis: input.quality.automationIssues.map((issue) => issue.title).join("；")
    });
  }
  const mediumLow = defects.filter((defect) => defect.severity === "medium" || defect.severity === "low");
  if (mediumLow.length > 0) {
    risks.push({
      level: "medium",
      risk: `存在 ${mediumLow.length} 项中/低严重度缺陷`,
      basis: mediumLow.map((defect) => `${defect.defectId} ${defect.title}`).join("；")
    });
  }
  if (metrics.testExecution.totalCases > metrics.testExecution.executedCases) {
    risks.push({
      level: "medium",
      risk: `执行覆盖率 ${percent(metrics.testExecution.rate)}（${metrics.testExecution.executedCases}/${metrics.testExecution.totalCases}），生成用例数不等于执行覆盖率`,
      basis: "未执行用例已单独列在未执行清单，不计入通过"
    });
  }
  return risks;
}

export function buildReport(input: BuildReportInput): BuiltReport {
  const warnings: string[] = [];
  const metrics = computeMetrics(input);
  const unexecuted = buildUnexecuted(input);
  const defects = input.quality.defects.map((defect) => ({
    ...defect,
    confirmed: defect.confirmed ?? false
  }));
  const severeDefects = defects.filter((defect) => defect.severity === "critical" || defect.severity === "high");
  const mediumLowDefects = defects.filter((defect) => defect.severity === "medium" || defect.severity === "low");
  const riskAnalysis = buildRiskAnalysis(input, metrics, unexecuted, defects);

  // Release recommendation
  let releaseRecommendation: string;
  if (!input.quality.gate.passed || severeDefects.length > 0) {
    releaseRecommendation = "不建议发布";
  } else if (mediumLowDefects.length > 0 || input.quality.gate.disclosures.length > 0 || unexecuted.length > 0 || riskAnalysis.length > 0) {
    releaseRecommendation = "有条件发布（需修复中低缺陷并披露残余风险）";
  } else {
    releaseRecommendation = "建议发布";
  }

  // Traceability links: requirement → feature → scenario → case → run/result/evidence → defect
  const featurePages = featurePageMap(input.analysis, input.exploration);
  const recordsByCaseId = new Map(input.execution.results.map((record) => [record.caseId, record]));
  const traceLinks: Array<Record<string, unknown>> = [];
  for (const { requirement, feature } of flattenFeatures(input.analysis)) {
    const page = featurePages.get(feature.featureId);
    const featureScenarios = input.scenarios.filter((scenario) => scenario.featureId === feature.featureId);
    if (featureScenarios.length === 0) {
      traceLinks.push({
        requirementId: requirement.requirementId,
        featureId: feature.featureId,
        featureName: feature.name,
        pageId: page?.pageId ?? null,
        scenarioId: null,
        caseId: null,
        runId: null,
        status: "no-scenario"
      });
      continue;
    }
    for (const scenario of featureScenarios) {
      const testCase = scenario.caseId ? input.cases.find((item) => item.id === scenario.caseId) : undefined;
      const record = testCase ? recordsByCaseId.get(testCase.id) : undefined;
      const featureDefects = defects.filter((defect) => defect.caseId === testCase?.id && testCase !== undefined);
      traceLinks.push({
        requirementId: requirement.requirementId,
        requirementName: requirement.name,
        featureId: feature.featureId,
        featureName: feature.name,
        pageId: scenario.pageId ?? page?.pageId ?? null,
        scenarioId: scenario.scenarioId,
        scenarioTitle: scenario.title,
        dimension: scenario.dimension,
        caseId: testCase?.id ?? null,
        runId: record?.runId ?? null,
        status: record?.status ?? (scenario.automatable ? "not-executed" : "not-automatable"),
        resultPath: record?.resultPath ? input.workspaceRel(record.resultPath) : null,
        evidencePaths: record
          ? (record.evidencePaths ?? []).map((item) => input.workspaceRel(item))
          : [],
        defectIds: featureDefects.map((defect) => defect.defectId)
      });
    }
  }

  const defectsByCategory: Record<string, number> = {};
  const defectsBySeverity: Record<string, number> = {};
  for (const defect of defects) {
    defectsByCategory[defect.category] = (defectsByCategory[defect.category] ?? 0) + 1;
    defectsBySeverity[defect.severity] = (defectsBySeverity[defect.severity] ?? 0) + 1;
  }
  const dimensionCoverage = input.designCoverage?.stats.dimensionCoverage ?? {};
  const coverageExploded = input.designCoverage?.features ?? [];
  const traceability = (input.traceabilityEntries ?? []).map((entry) => ({ ...entry }));
  // Ensure at least one trace entry exists (schema requires artifact field).
  if (traceability.length === 0) {
    traceability.push({ artifact: "test-report.json", sourceRefs: ["requirement", "page-exploration", "execution", "quality"] });
  }

  const overview: Record<string, unknown> = {
    projectId: input.projectId,
    taskId: input.taskId,
    feature: input.feature ?? input.projectId,
    environment: input.environment ?? input.execution.environment,
    projectUrl: input.projectUrl ?? null,
    round: input.round,
    generatedAt: input.generatedAt,
    engine: "Ego (src/core/runner.ts)",
    scope: {
      requirements: input.analysis.requirements.length,
      features: flattenFeatures(input.analysis).length,
      pagesDiscovered: input.exploration.coverage.discoveredPages,
      pagesExplored: input.exploration.coverage.exploredPages,
      pagesUnexplored: input.exploration.coverage.unexploredPages
    },
    execution: {
      total: input.execution.counts.total,
      executed: input.execution.counts.executed,
      passed: metrics.testPassRate.passed,
      failed: input.execution.counts.failed,
      blocked: input.execution.counts.blocked,
      skipped: input.execution.counts.skipped,
      reused: input.execution.counts.reused,
      unverifiedBusiness: input.execution.counts.passed - metrics.testPassRate.passed
    },
    qualityGate: input.quality.gate,
    designGate: input.designCoverage?.gate ?? null,
    designDisclosures: input.designCoverage?.gate.disclosures ?? [],
    defectsByCategory,
    defectsBySeverity,
    automationIssues: input.quality.automationIssues,
    unsupportedCapabilities: input.designGaps?.unsupportedCapabilities ?? [],
    retestRounds: input.retestHistory?.length ?? 0,
    traceabilityLinks: traceLinks,
    agentProcess: input.agentProcess ?? [],
    aiAutomationNotes: {
      aiUsage: "AI 仅提供需求理解、页面原型、测试场景、质量叙述与报告叙述建议；所有执行结果、断言、证据、覆盖率与结论均由确定性代码产生",
      limitations: [
        `安全场景、权限越权与部分异常/边界断言受 ${CURRENT_DSL_LABEL} 能力限制，标记为不可自动执行并披露`,
        "真实账号密码与 Token 不进入用例、Prompt 或报告",
        "未提供无害测试夹具、账号角色上下文、下载校验与内容安全断言时不会伪装为可执行用例"
      ],
      dslCapabilityGaps: input.designGaps?.unsupportedCapabilities ?? []
    }
  };
  if (input.retestHistory !== undefined && input.retestHistory.length > 0) {
    overview.retestHistory = input.retestHistory;
  }

  const coverage: Record<string, unknown> = {
    metrics: {
      featureIdentificationCoverage: metrics.featureIdentification,
      testDesignCoverage: metrics.testDesign,
      testExecutionCoverage: metrics.testExecution,
      testPassRate: metrics.testPassRate,
      exceptionScenarioCoverage: metrics.exceptionCoverage,
      securityScenarioCoverage: metrics.securityCoverage,
      dimensionCoverage,
      definitions: {
        featureIdentificationCoverage: "已与页面探索结果建立映射的功能点数 / 需求功能点总数",
        testDesignCoverage: "至少有 1 条测试场景的功能点数 / 功能点总数（排除项不等于场景）",
        testExecutionCoverage: "实际执行（通过+失败）的用例数 / 生成用例总数；生成用例数不等于执行覆盖率",
        testPassRate: "通过用例数 / 实际执行用例数；阻塞/跳过/未执行不计为通过",
        exceptionScenarioCoverage: "有异常场景的功能点数 / 功能点总数（排除项单独统计）",
        securityScenarioCoverage: "有安全场景的命中安全能力功能点数 / 触发安全能力的功能点数"
      }
    },
    designStats: input.designCoverage?.stats ?? null,
    features: coverageExploded,
    gaps: input.quality.coverageGaps,
    unsupportedCapabilities: input.designGaps?.unsupportedCapabilities ?? []
  };

  const report: TestReport = {
    schemaVersion: 1,
    projectId: input.projectId,
    taskId: input.taskId,
    generatedAt: input.generatedAt,
    overview,
    metrics: {
      featureIdentificationCoverage: metrics.featureIdentification,
      testDesignCoverage: metrics.testDesign,
      testExecutionCoverage: metrics.testExecution,
      testPassRate: metrics.testPassRate,
      exceptionScenarioCoverage: metrics.exceptionCoverage,
      securityScenarioCoverage: metrics.securityCoverage,
      counts: {
        requirements: input.analysis.requirements.length,
        features: metrics.featureIdentification.totalFeatures,
        scenarios: input.scenarios.length,
        exclusions: input.exclusions?.length ?? 0,
        automatableScenarios: input.scenarios.filter((scenario) => scenario.automatable).length,
        cases: input.cases.length,
        executed: input.execution.counts.executed,
        passed: metrics.testPassRate.passed,
        failed: input.execution.counts.failed,
        blocked: input.execution.counts.blocked,
        skipped: input.execution.counts.skipped,
        reused: input.execution.counts.reused,
        defects: defects.length,
        severeDefects: severeDefects.length,
        automationIssues: input.quality.automationIssues.length,
        coverageGaps: input.quality.coverageGaps.length,
        unexecuted: unexecuted.length,
        retestRounds: input.retestHistory?.length ?? 0
      },
      defectsByCategory,
      defectsBySeverity,
      dimensionCoverage
    },
    defects: defects as Array<Record<string, unknown>>,
    coverage,
    unexecuted,
    qualityConclusion: input.quality.qualityConclusion ?? buildFallbackConclusion(input.quality),
    releaseRecommendation,
    riskAnalysis,
    traceability
  };
  if (input.retestHistory !== undefined && input.retestHistory.length > 0) {
    report.retestHistory = input.retestHistory;
  }
  return { report, metrics, unexecuted, traceLinks, highRiskCount: severeDefects.length, warnings };
}

function buildFallbackConclusion(quality: QualityAssessment): string {
  const gate = quality.gate.passed ? "质量门禁通过" : "质量门禁未通过";
  return `${gate}；缺陷 ${quality.defects.length} 项；覆盖缺口 ${quality.coverageGaps.length} 项`;
}

// Kept here only to keep helper names discoverable for future report templates.
export function formatRate(value: number): string {
  return percent(value);
}
