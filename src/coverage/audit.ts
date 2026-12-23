import { createHash } from "node:crypto";
import { mappingTypeLabel } from "./mapping.js";
import type {
  CoverageAuditAnomaly,
  CoverageAuditCaseDetail,
  CoverageAuditConclusion,
  CoverageAuditContext,
  CoverageAuditDataSource,
  CoverageAuditDetail,
  CoverageAuditFeatureDetail,
  CoverageAuditMappingEvidence,
  CoverageAuditMetric,
  CoverageAuditOverview,
  CoverageAuditReport,
  CoverageAuditRequirementDetail,
  CoverageCaseExecutionDetail,
  CoverageFeatureResult,
  CoverageIntegrityIssue,
  CoverageMetricKey,
  CoverageReport,
  RequirementCoverageResult,
  IntegritySeverity
} from "./types.js";

export type CoverageReportWithoutAudit = Omit<CoverageReport, "audit"> & {
  audit?: CoverageAuditReport;
};

interface MetricDefinition {
  key: CoverageMetricKey;
  label: string;
  numerator: (report: CoverageReportWithoutAudit) => number;
  denominator: (report: CoverageReportWithoutAudit) => number;
  formula: string;
  denominatorKey: string;
}

const METRIC_DEFINITIONS: readonly MetricDefinition[] = [
  {
    key: "mappingCoverage",
    label: "映射覆盖率",
    numerator: (report) => report.summary.totals.mappedFeatures,
    denominator: (report) => report.summary.totals.totalFeatures,
    formula: "已建立可信映射（trust.mapped=true）的考虑功能数 / 考虑功能数",
    denominatorKey: "consideredFeatures"
  },
  {
    key: "executionCoverage",
    label: "执行覆盖率",
    numerator: (report) => report.summary.totals.executedFeatures,
    denominator: (report) => report.summary.totals.totalFeatures,
    formula: "已建立可信映射且存在可信执行证据（trust.executed=true）的考虑功能数 / 考虑功能数",
    denominatorKey: "consideredFeatures"
  },
  {
    key: "featurePassCoverage",
    label: "功能通过覆盖率",
    numerator: (report) => report.summary.totals.passedFeatures,
    denominator: (report) => report.summary.totals.totalFeatures,
    formula: "按 passStrategy 满足通过条件（trust.passed=true）的考虑功能数 / 考虑功能数",
    denominatorKey: "consideredFeatures"
  },
  {
    key: "executedCasePassRate",
    label: "已执行用例通过率",
    numerator: (report) => report.summary.totals.passedCases,
    denominator: (report) => report.summary.totals.executedCases,
    formula: "通过用例数 / 已执行用例数（passed + failed + error + unknown，不含 skipped / not-executed）",
    denominatorKey: "executedCases"
  },
  {
    key: "caseExecutionCoverage",
    label: "用例执行覆盖率",
    numerator: (report) => report.summary.totals.executedCases,
    denominator: (report) => report.summary.totals.totalCases,
    formula: "已执行用例数（passed + failed + error + unknown） / 用例总数",
    denominatorKey: "totalCases"
  }
];

export function buildCoverageAuditMetrics(
  report: CoverageReportWithoutAudit
): CoverageAuditMetric[] {
  const eligible = report.formalStats.eligible;
  const blocking = report.formalStats.blockingIssueCount;
  return METRIC_DEFINITIONS.map((definition) => ({
    key: definition.key,
    label: definition.label,
    numerator: definition.numerator(report),
    denominator: definition.denominator(report),
    value: report.summary[definition.key],
    formula: definition.formula,
    denominatorKey: definition.denominatorKey,
    integrityStatus: eligible ? "valid" : "blocked",
    integrityNote: eligible
      ? "正式统计可用（阻塞问题 0）"
      : `正式统计不可用（阻塞问题 ${blocking}），指标仅供参考`
  }));
}

function compact(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const value of values) {
    if (typeof value !== "string" || value.length === 0) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    output.push(value);
  }
  return output;
}

function featureDetail(feature: CoverageFeatureResult): CoverageAuditFeatureDetail {
  return {
    id: feature.id,
    label: feature.label,
    type: feature.type,
    route: feature.route,
    status: feature.status,
    reason: feature.reason,
    trustedMapped: feature.trust.mapped,
    confirmedCaseIds: [...feature.trust.confirmedCaseIds],
    pendingCaseIds: [...feature.trust.pendingCaseIds],
    executionStatus: feature.trust.executionStatus,
    bestCaseId: feature.bestCase?.id ?? null,
    bestCaseScore: feature.bestCase?.score ?? null
  };
}

function caseDetail(item: CoverageCaseExecutionDetail): CoverageAuditCaseDetail {
  return {
    id: item.id,
    title: item.title,
    req: item.req,
    status: item.status,
    trusted: item.trusted,
    source: item.source,
    runId: item.runId,
    linkedFeatureIds: [...item.linkedFeatureIds],
    legacyExecuted: item.legacyExecuted,
    legacyOutcome: item.legacyOutcome
  };
}

function requirementDetail(
  requirement: RequirementCoverageResult
): CoverageAuditRequirementDetail {
  const executed = requirement.linkedCases.filter((item) => item.executed);
  return {
    id: requirement.id,
    title: requirement.title,
    observedInBaseline: requirement.observedInBaseline,
    withoutCases: requirement.withoutCases,
    notObserved: requirement.notObserved,
    caseCount: requirement.caseCount,
    matchedFeatureIds: requirement.matchedFeatures.map((item) => item.id),
    linkedCaseIds: requirement.linkedCases.map((item) => item.id),
    executedCaseIds: executed.map((item) => item.id),
    passedCaseIds: executed.filter((item) => item.passed).map((item) => item.id),
    failedCaseIds: executed
      .filter((item) => !item.passed && item.outcome === "failed")
      .map((item) => item.id)
  };
}

function buildDetails(report: CoverageReportWithoutAudit): CoverageAuditDetail {
  const features = report.features.map(featureDetail);
  const coveredFeatures = features.filter((feature) => feature.trustedMapped);
  const uncoveredFeatures = features.filter((feature) => !feature.trustedMapped);
  const requirements = report.requirements.map(requirementDetail);
  const coveredRequirements = requirements.filter((item) => item.matchedFeatureIds.length > 0);
  const uncoveredRequirements = requirements.filter((item) => item.matchedFeatureIds.length === 0);
  const executedCases = report.caseExecutions
    .filter((item) => item.status !== "not-executed" && item.status !== "skipped")
    .map(caseDetail);
  const notExecutedCases = report.caseExecutions
    .filter((item) => item.status === "not-executed" || item.status === "skipped")
    .map(caseDetail);
  return {
    coveredFeatures,
    uncoveredFeatures,
    coveredRequirements,
    uncoveredRequirements,
    executedCases,
    notExecutedCases,
    untrustedMappingObjects: {
      features: report.features
        .filter((feature) => !feature.trust.mapped)
        .map((feature) => ({
          id: feature.id,
          label: feature.label,
          status: feature.status,
          pendingCaseIds: [...feature.trust.pendingCaseIds]
        })),
      casesWithoutTrustedMapping: report.caseExecutions
        .filter((item) => item.linkedFeatureIds.length === 0)
        .map((item) => item.id)
    }
  };
}

function buildMappingEvidence(report: CoverageReportWithoutAudit): CoverageAuditMappingEvidence[] {
  return report.mappings.map((mapping) => ({
    sourceObjectId: mapping.featureId,
    targetObjectId: mapping.caseId,
    sourceType: "feature",
    targetType: "case",
    mappingType: mapping.mappingType,
    mappingTypeLabel: mappingTypeLabel(mapping.mappingType),
    method: mapping.source,
    confidence: mapping.mappingConfidence,
    reviewStatus: mapping.reviewStatus,
    trustStatus:
      mapping.reviewStatus === "confirmed"
        ? "trusted"
        : mapping.reviewStatus === "rejected"
          ? "rejected"
          : "untrusted",
    manuallyConfirmed: mapping.source === "user" || mapping.confirmedBy !== null,
    confirmedBy: mapping.confirmedBy,
    confirmedAt: mapping.confirmedAt,
    evidence: mapping.mappingEvidence.map((item) => item.description)
  }));
}

function integrityCategory(
  issue: CoverageIntegrityIssue
): { category: CoverageAuditAnomaly["category"]; severity: IntegritySeverity } {
  switch (issue.code) {
    case "DUPLICATE_EXECUTION_RUN_ID":
      return { category: "duplicate-execution", severity: issue.severity };
    case "ORPHAN_REQUIREMENT_CASE":
    case "MISSING_REQUIREMENT":
    case "EXECUTION_UNKNOWN_CASE":
      return { category: "missing-object", severity: issue.severity };
    case "DUPLICATE_MAPPING":
    case "MAPPING_UNKNOWN_FEATURE":
    case "MAPPING_UNKNOWN_CASE":
    case "CONFLICTING_MAPPING":
      return { category: "invalid-mapping", severity: issue.severity };
    default:
      return { category: "data-inconsistency", severity: issue.severity };
  }
}

function buildAnomalies(
  report: CoverageReportWithoutAudit,
  context?: CoverageAuditContext
): CoverageAuditAnomaly[] {
  const anomalies: CoverageAuditAnomaly[] = [];
  for (const issue of report.integrity.issues) {
    const { category, severity } = integrityCategory(issue);
    anomalies.push({
      category,
      severity,
      code: issue.code,
      message: issue.message,
      objectIds: compact([issue.requirementId, issue.caseId, issue.path])
    });
  }
  for (const feature of report.features) {
    if (feature.status !== "AMBIGUOUS") continue;
    anomalies.push({
      category: "ambiguous-mapping",
      severity: "warning",
      code: "AMBIGUOUS_FEATURE",
      message: `功能 ${feature.id} ${feature.label} 映射存在歧义：${feature.reason}`,
      objectIds: compact([
        feature.id,
        feature.bestCase?.id,
        feature.bestRequirement?.id
      ])
    });
  }
  for (const requirement of report.requirements) {
    if (requirement.withoutCases) {
      anomalies.push({
        category: "missing-object",
        severity: "warning",
        code: "REQUIREMENT_WITHOUT_CASE",
        message: `需求 ${requirement.id} 没有任何有效测试用例`,
        objectIds: [requirement.id]
      });
    }
    if (requirement.notObserved) {
      anomalies.push({
        category: "data-inconsistency",
        severity: "info",
        code: "REQUIREMENT_NOT_OBSERVED",
        message: `需求 ${requirement.id} 在页面功能基线中未观测到对应功能`,
        objectIds: [requirement.id]
      });
    }
  }
  for (const item of report.caseExecutions) {
    const unknownStatus = item.status === "unknown" || item.legacyOutcome === "unknown";
    if (!unknownStatus) continue;
    anomalies.push({
      category: "unknown-execution-result",
      severity: "warning",
      code: "EXECUTION_UNKNOWN_RESULT",
      message: `用例 ${item.id} 存在未知执行结果（status=${item.status}，legacy=${item.legacyOutcome ?? "-"}）`,
      objectIds: [item.id]
    });
  }
  if (report.executionDataSummary.legacyCases > report.executionDataSummary.legacyTrustedCases) {
    const untrustedLegacy =
      report.executionDataSummary.legacyCases - report.executionDataSummary.legacyTrustedCases;
    anomalies.push({
      category: "data-inconsistency",
      severity: "warning",
      code: "LEGACY_EXECUTIONS_UNTRUSTED",
      message: `存在 ${untrustedLegacy} 条历史 legacy 执行结果因信任策略未被采纳为可信证据`,
      objectIds: []
    });
  }
  for (const diagnostic of context?.diagnostics ?? []) {
    const category: CoverageAuditAnomaly["category"] =
      diagnostic.code === "duplicate-run-id"
        ? "duplicate-execution"
        : [
              "invalid-json",
              "invalid-record",
              "unsupported-schema",
              "unreadable",
              "not-a-run",
              "conversion-failed"
            ].includes(diagnostic.code)
          ? "corrupt-record"
          : "data-inconsistency";
    anomalies.push({
      category,
      severity:
        category === "corrupt-record" || category === "duplicate-execution" ? "error" : "warning",
      code: diagnostic.code,
      message: diagnostic.message,
      objectIds: compact([diagnostic.file, diagnostic.runId])
    });
  }
  return anomalies;
}

function buildConclusion(
  report: CoverageReportWithoutAudit,
  anomalies: CoverageAuditAnomaly[]
): CoverageAuditConclusion {
  const summary = report.summary;
  const totals = summary.totals;
  const confirmedMappings = report.mappingSummary.confirmed;
  const trustedExecutionRecords = report.executionDataSummary.trustedRecords;
  const legacyTrustedCases = report.executionDataSummary.legacyTrustedCases;
  const warningIssueCount = report.integrity.issues.filter(
    (issue) => issue.severity === "warning"
  ).length;
  const corruptAnomalies = anomalies.filter(
    (item) => item.category === "corrupt-record" && item.severity === "error"
  );
  const blockingIssueCount = report.formalStats.blockingIssueCount;
  const criteria: CoverageAuditConclusion["criteria"] = {
    integrityValid: report.integrity.valid,
    formalStatsEligible: report.formalStats.eligible,
    blockingIssueCount,
    warningIssueCount,
    confirmedMappings,
    trustedMappedFeatures: totals.mappedFeatures,
    trustedExecutedFeatures: totals.executedFeatures,
    trustedPassedFeatures: totals.passedFeatures,
    trustedExecutionRecords,
    legacyTrustedCases,
    executedCases: totals.executedCases,
    failedCases: totals.failedCases,
    errorCases: totals.errorCases,
    pendingMappings: report.mappingSummary.pending
  };

  const failReasons: string[] = [];
  if (blockingIssueCount > 0) {
    failReasons.push(`数据完整性存在 ${blockingIssueCount} 个阻塞问题，正式统计不可用`);
  }
  if (corruptAnomalies.length > 0) {
    failReasons.push(`存在 ${corruptAnomalies.length} 条损坏或无法解析的执行记录`);
  }

  const riskReasons: string[] = [];
  if (warningIssueCount > 0) {
    riskReasons.push(`存在 ${warningIssueCount} 个非阻塞数据完整性警告`);
  }
  if (report.mappingSummary.pending > 0) {
    riskReasons.push(`存在 ${report.mappingSummary.pending} 条待人工确认映射（pending）`);
  }
  if (report.mappingSummary.pendingFeatures > 0) {
    riskReasons.push(`${report.mappingSummary.pendingFeatures} 个功能的映射尚未确认`);
  }
  if (summary.ambiguous > 0) {
    riskReasons.push(`${summary.ambiguous} 个功能映射存在歧义`);
  }
  if (report.executionDataSummary.untrustedRecords > 0) {
    riskReasons.push(
      `${report.executionDataSummary.untrustedRecords} 条执行记录未被信任（来源未知、legacy 或时间异常）`
    );
  }
  const untrustedLegacy =
    report.executionDataSummary.legacyCases - report.executionDataSummary.legacyTrustedCases;
  if (untrustedLegacy > 0) {
    riskReasons.push(`${untrustedLegacy} 条历史 legacy 执行结果未纳入可信统计`);
  }
  if (report.executionDataSummary.orphanRecords > 0) {
    riskReasons.push(`${report.executionDataSummary.orphanRecords} 条执行记录引用了不存在的用例`);
  }
  if (report.executionDataSummary.timeAnomalyRecords > 0) {
    riskReasons.push(`${report.executionDataSummary.timeAnomalyRecords} 条执行记录存在时间异常`);
  }
  if (totals.unmappedFeatures > 0) {
    riskReasons.push(`${totals.unmappedFeatures} 个功能尚未建立可信映射`);
  }
  if (totals.notExecutedCases > 0) {
    riskReasons.push(`${totals.notExecutedCases} 个用例尚未执行`);
  }
  if (summary.covered + summary.mapped === 0 && totals.totalFeatures > 0) {
    riskReasons.push("没有任何功能达到覆盖或弱映射门禁");
  }
  if (totals.failedCases + totals.errorCases > 0) {
    riskReasons.push(
      `存在 ${totals.failedCases} 个失败用例与 ${totals.errorCases} 个错误用例`
    );
  }
  if (totals.unknownCases > 0) {
    riskReasons.push(`${totals.unknownCases} 个已执行用例结果未知`);
  }
  if (totals.notExecutedFeatures > 0) {
    riskReasons.push(`${totals.notExecutedFeatures} 个已映射功能尚无执行证据`);
  }

  const insufficientReasons: string[] = [];
  if (totals.totalFeatures === 0 || totals.totalCases === 0) {
    insufficientReasons.push("缺少页面功能基线或用例数据，无法判断覆盖率质量");
  } else if (
    confirmedMappings === 0 &&
    totals.mappedFeatures === 0 &&
    totals.executedFeatures === 0 &&
    trustedExecutionRecords === 0 &&
    legacyTrustedCases === 0 &&
    totals.executedCases === 0
  ) {
    insufficientReasons.push(
      "没有已确认映射或可信执行证据（全部为待审核映射或未信任历史数据），无法判断覆盖率质量"
    );
  }

  if (failReasons.length > 0) {
    return {
      status: "fail",
      label: "不通过",
      reasons: [...failReasons, ...riskReasons],
      criteria
    };
  }
  if (insufficientReasons.length > 0) {
    return {
      status: "insufficient",
      label: "数据不足，无法判断",
      reasons: [...insufficientReasons, ...riskReasons],
      criteria
    };
  }
  if (riskReasons.length > 0) {
    return {
      status: "risk",
      label: "有风险",
      reasons: riskReasons,
      criteria
    };
  }
  return {
    status: "pass",
    label: "通过",
    reasons: [
      "数据完整性通过、正式统计可用",
      "所有考虑功能均已建立可信映射并具备可信执行证据",
      "无待审核映射、未信任执行、歧义映射或失败用例"
    ],
    criteria
  };
}

function defaultDataSources(report: CoverageReportWithoutAudit): CoverageAuditDataSource[] {
  const sources: CoverageAuditDataSource[] = [];
  if (report.sources.featureMap) {
    sources.push({ role: "featureMap", path: report.sources.featureMap });
  }
  if (report.sources.requirements) {
    sources.push({ role: "requirements", path: report.sources.requirements });
  }
  for (const item of report.sources.cases) {
    sources.push({ role: "cases", path: item });
  }
  if (report.lineage.mappingPath) {
    sources.push({ role: "mappings", path: report.lineage.mappingPath });
  }
  for (const item of report.lineage.executionRecordPaths) {
    sources.push({ role: "executions", path: item });
  }
  if (report.lineage.runsDir) {
    sources.push({ role: "runsDir", path: report.lineage.runsDir });
  }
  return sources;
}

function computeDataVersion(report: CoverageReportWithoutAudit): string {
  const payload = {
    project: report.project,
    env: report.env,
    consideredFeatures: report.summary.consideredFeatures,
    requirementCount: report.summary.requirementCount,
    totalCases: report.summary.totals.totalCases,
    mappingSummary: report.mappingSummary,
    executionDataSummary: report.executionDataSummary,
    trustPolicy: report.trustPolicy
  };
  const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return `sha256:${digest.slice(0, 16)}`;
}

/**
 * Builds the traceable audit layer of a coverage report. It keeps the five
 * trusted metric definitions untouched and adds numerator/denominator
 * breakdowns, coverage details, mapping evidence, anomaly inventory and an
 * explicit audit conclusion that never treats coverage percentage alone as a
 * quality pass.
 */
export function buildCoverageAudit(
  report: CoverageReportWithoutAudit,
  context?: CoverageAuditContext
): CoverageAuditReport {
  const anomalies = buildAnomalies(report, context);
  const auditTime = context?.auditTime ?? report.generatedAt;
  const overview: CoverageAuditOverview = {
    project: report.project,
    env: report.env,
    auditTime,
    dataVersion: context?.dataVersion ?? computeDataVersion(report),
    dataSources:
      context?.dataSources !== undefined && context.dataSources.length > 0
        ? context.dataSources
        : defaultDataSources(report),
    featureCount: report.summary.consideredFeatures,
    baselineFeatureCount: report.summary.totalBaselineFeatures,
    requirementCount: report.summary.requirementCount,
    caseCount: report.summary.totals.totalCases,
    executionRecordCount: report.executionDataSummary.totalRecords,
    legacyExecutionCaseCount: report.executionDataSummary.legacyCases,
    mappingCount: report.mappingSummary.total
  };
  return {
    overview,
    metrics: buildCoverageAuditMetrics(report),
    integrityStatus: {
      valid: report.integrity.valid,
      issueCount: report.integrity.issueCount,
      blockingIssueCount: report.integrity.blockingIssueCount,
      formalStatsEligible: report.formalStats.eligible
    },
    details: buildDetails(report),
    mappingEvidence: buildMappingEvidence(report),
    anomalies,
    conclusion: buildConclusion(report, anomalies)
  };
}
