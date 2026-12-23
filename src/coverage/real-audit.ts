import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { analyzeCoverageGap } from "./engine.js";
import { buildCoverageAuditMetrics } from "./audit.js";
import { isGeneralizedLabel } from "./mapping.js";
import { loadFeatureMapFile, loadRequirementsFile } from "./io.js";
import type {
  CoverageAuditConclusion,
  CoverageAuditContext,
  CoverageAuditDataSource,
  CoverageAuditMetric,
  CoverageReport,
  CoverageTrustPolicy
} from "./types.js";

export interface RealAuditBaselineMetrics {
  featureCount: number;
  requirementCount: number;
  caseCount: number;
  legacyExecutedCases: number;
  legacyPassedCases: number;
  legacyFailedCases: number;
  legacyUnknownCases: number;
  rawMappingCandidates: number;
}

export interface RealAuditBaseline {
  name: string;
  project: string;
  metrics: RealAuditBaselineMetrics;
}

export type BaselineMetricKey = keyof RealAuditBaselineMetrics;

export const BASELINE_METRIC_LABELS: Record<BaselineMetricKey, string> = {
  featureCount: "功能数量",
  requirementCount: "需求数量",
  caseCount: "测试用例数量",
  legacyExecutedCases: "历史执行用例",
  legacyPassedCases: "历史通过",
  legacyFailedCases: "历史失败",
  legacyUnknownCases: "历史未知结果",
  rawMappingCandidates: "原始映射候选"
};

/** P5.3.1 recorded historical baseline for 习思三期. Treated as an expectation to verify, never as an answer. */
export const P531_XISI_BASELINE: RealAuditBaseline = {
  name: "P5.3.1 习思三期历史基线",
  project: "习思三期",
  metrics: {
    featureCount: 140,
    requirementCount: 34,
    caseCount: 287,
    legacyExecutedCases: 217,
    legacyPassedCases: 206,
    legacyFailedCases: 9,
    legacyUnknownCases: 2,
    rawMappingCandidates: 1715
  }
};

export class RealAuditDataMissingError extends Error {
  readonly missing: string[];
  readonly reportDir: string;

  constructor(reportDir: string, missing: string[]) {
    super(
      `Real-project audit data is missing under ${reportDir}: ${missing.join(", ")}. Audit was NOT executed (no fabricated result produced).`
    );
    this.name = "RealAuditDataMissingError";
    this.missing = missing;
    this.reportDir = reportDir;
  }
}

export interface RealAuditFileInfo {
  role: "featureMap" | "matrix" | "legacyReport";
  path: string;
  bytes: number;
  sha256: string;
  modifiedAt: string;
}

export interface BaselineMetricComparison {
  key: BaselineMetricKey;
  label: string;
  baseline: number;
  actual: number;
  delta: number;
  match: boolean;
  source: string;
}

export interface RealAuditBaselineComparison {
  name: string;
  project: string;
  metrics: BaselineMetricComparison[];
  matchesAll: boolean;
  differences: BaselineMetricComparison[];
}

export interface RealAuditStats {
  label: string;
  trustPolicy: CoverageTrustPolicy;
  metrics: CoverageAuditMetric[];
  conclusion: CoverageAuditConclusion;
  summary: {
    totalBaselineFeatures: number;
    consideredFeatures: number;
    covered: number;
    mapped: number;
    ambiguous: number;
    gaps: number;
    mappingCoverage: number;
    executionCoverage: number;
    featurePassCoverage: number;
    executedCasePassRate: number;
    caseExecutionCoverage: number;
    totals: CoverageReport["summary"]["totals"];
    formalStatsEligible: boolean;
  };
  mappingSummary: CoverageReport["mappingSummary"];
  executionDataSummary: CoverageReport["executionDataSummary"];
}

export interface LegacyReportComparison {
  path: string;
  summary: {
    totalBaselineFeatures?: number;
    consideredFeatures?: number;
    covered?: number;
    ambiguous?: number;
    gaps?: number;
  };
  comparison: {
    newRawCovered: number;
    newRawAmbiguous: number;
    coveredDelta: number | null;
    ambiguousDelta: number | null;
    note: string;
  };
}

export interface RealProjectAuditReport {
  schemaVersion: 1;
  engine: "autoqa";
  status: "completed";
  generatedAt: string;
  reportDir: string;
  project: string;
  dataVersion: string;
  inputs: {
    files: RealAuditFileInfo[];
    counts: {
      baselineFeatures: number;
      consideredFeatures: number;
      requirements: number;
      cases: number;
      legacyExecutedCases: number;
    };
  };
  baselineComparison: RealAuditBaselineComparison | null;
  trustedStats: RealAuditStats;
  rawStats: RealAuditStats;
  legacyReport: LegacyReportComparison | null;
  checks: {
    integrityValid: boolean;
    formalStatsEligible: boolean;
    orphanCaseIds: string[];
    missingRequirementIds: string[];
    requirementsWithoutCases: number;
    generalizedConfirmedMappings: number;
    generalizedFeatureCount: number;
    generalizedTrustedFeatures: number;
    legacyExecutedCases: number;
    legacyPassedCases: number;
    legacyFailedCases: number;
    legacyUnknownCases: number;
    confirmedScoreRange: { min: number; max: number } | null;
    previousTesterBakReport: LegacyReportComparison["summary"] | null;
    baselineMatchesAll: boolean | null;
    baselineDifferences: BaselineMetricComparison[];
  };
  generalizedFeatures: string[];
  sampleConfirmedMappings: Array<{
    featureId: string;
    caseId: string;
    mappingType: string;
    confidence: number;
    evidence: string[];
  }>;
  acceptance: {
    passed: boolean;
    failures: string[];
    warnings: string[];
  };
}

export interface RealProjectAuditResult {
  report: RealProjectAuditReport;
  trustedCoverage: CoverageReport;
  rawCoverage: CoverageReport;
}

export interface RealProjectAuditOptions {
  reportDir: string;
  featureMapFile?: string;
  matrixFile?: string;
  legacyReportFile?: string;
  baseline?: RealAuditBaseline | null;
  project?: string;
  now?: () => Date;
}

/**
 * Resolves the real-project report directory from an explicit argument, then
 * AUTOQA_TESTER_BAK_REPORT / AUTOQA_REAL_AUDIT_REPORT, then the local
 * `../tester-bak/reports/习思三期` default.
 */
export function resolveRealAuditReportDir(options: {
  reportDir?: string | undefined;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
} = {}): string {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const explicit =
    options.reportDir ?? env.AUTOQA_TESTER_BAK_REPORT ?? env.AUTOQA_REAL_AUDIT_REPORT;
  if (explicit !== undefined && explicit.trim().length > 0) {
    return path.resolve(cwd, explicit);
  }
  return path.resolve(cwd, "..", "tester-bak", "reports", "习思三期");
}

async function statFile(
  role: RealAuditFileInfo["role"],
  filePath: string
): Promise<RealAuditFileInfo> {
  const [buffer, info] = await Promise.all([readFile(filePath), stat(filePath)]);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  return {
    role,
    path: filePath,
    bytes: info.size,
    sha256,
    modifiedAt: info.mtime.toISOString()
  };
}

function summarizeStats(
  label: string,
  report: CoverageReport
): RealAuditStats {
  return {
    label,
    trustPolicy: report.trustPolicy,
    metrics: buildCoverageAuditMetrics(report),
    conclusion: report.audit.conclusion,
    summary: {
      totalBaselineFeatures: report.summary.totalBaselineFeatures,
      consideredFeatures: report.summary.consideredFeatures,
      covered: report.summary.covered,
      mapped: report.summary.mapped,
      ambiguous: report.summary.ambiguous,
      gaps: report.summary.gaps,
      mappingCoverage: report.summary.mappingCoverage,
      executionCoverage: report.summary.executionCoverage,
      featurePassCoverage: report.summary.featurePassCoverage,
      executedCasePassRate: report.summary.executedCasePassRate,
      caseExecutionCoverage: report.summary.caseExecutionCoverage,
      totals: report.summary.totals,
      formalStatsEligible: report.summary.formalStatsEligible
    },
    mappingSummary: report.mappingSummary,
    executionDataSummary: report.executionDataSummary
  };
}

function parseBaseline(raw: unknown): RealAuditBaseline {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Baseline must be a JSON object with a metrics object");
  }
  const source = raw as Record<string, unknown>;
  const metrics = source.metrics;
  if (metrics === null || typeof metrics !== "object" || Array.isArray(metrics)) {
    throw new Error("Baseline must contain a metrics object");
  }
  const metricsSource = metrics as Record<string, unknown>;
  const parsed: RealAuditBaselineMetrics = {
    featureCount: 0,
    requirementCount: 0,
    caseCount: 0,
    legacyExecutedCases: 0,
    legacyPassedCases: 0,
    legacyFailedCases: 0,
    legacyUnknownCases: 0,
    rawMappingCandidates: 0
  };
  for (const key of Object.keys(parsed) as BaselineMetricKey[]) {
    const value = metricsSource[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error(`Baseline metric "${key}" must be a non-negative number`);
    }
    parsed[key] = value;
  }
  const name = typeof source.name === "string" ? source.name : "custom baseline";
  const project = typeof source.project === "string" ? source.project : "";
  return { name, project, metrics: parsed };
}

export async function loadRealAuditBaselineFile(filePath: string): Promise<RealAuditBaseline> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    throw new Error(
      `Failed to read baseline ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  return parseBaseline(raw);
}

/**
 * Runs the real-project audit against an actual tester-bak style report
 * directory (`page-baseline.json`, `test-matrix.json`, optional
 * `coverage-gap.json`). Missing inputs throw `RealAuditDataMissingError`; the
 * function never synthesizes data or adjusts results to fit a baseline.
 */
export async function runRealProjectAudit(
  options: RealProjectAuditOptions
): Promise<RealProjectAuditResult> {
  const reportDir = path.resolve(options.reportDir);
  const featureMapPath = path.resolve(
    reportDir,
    options.featureMapFile ?? "page-baseline.json"
  );
  const matrixPath = path.resolve(reportDir, options.matrixFile ?? "test-matrix.json");
  const legacyReportPath = path.resolve(
    reportDir,
    options.legacyReportFile ?? "coverage-gap.json"
  );
  const missing: string[] = [];
  for (const required of [featureMapPath, matrixPath]) {
    try {
      const info = await stat(required);
      if (!info.isFile()) missing.push(path.basename(required));
    } catch {
      missing.push(path.basename(required));
    }
  }
  if (missing.length > 0) {
    throw new RealAuditDataMissingError(reportDir, missing);
  }

  const files: RealAuditFileInfo[] = [
    await statFile("featureMap", featureMapPath),
    await statFile("matrix", matrixPath)
  ];
  let legacyFileInfo: RealAuditFileInfo | null = null;
  try {
    const info = await stat(legacyReportPath);
    if (info.isFile()) {
      legacyFileInfo = await statFile("legacyReport", legacyReportPath);
      files.push(legacyFileInfo);
    }
  } catch {
    legacyFileInfo = null;
  }

  const featureMap = await loadFeatureMapFile(featureMapPath);
  const loaded = await loadRequirementsFile(matrixPath);
  const project = options.project ?? loaded.project ?? featureMap.project ?? "";
  const dataVersion = `sha256:${createHash("sha256")
    .update(files.map((file) => `${file.role}:${file.sha256}`).join("\n"))
    .digest("hex")
    .slice(0, 16)}`;
  const diagnostics: NonNullable<CoverageAuditContext["diagnostics"]> = [];
  if (loaded.warnings.length > 0) {
    for (const warning of loaded.warnings) {
      diagnostics.push({ code: "input-warning", message: warning });
    }
  }
  const dataSources: CoverageAuditDataSource[] = files.map((file) => ({
    role: file.role,
    path: file.path,
    sha256: file.sha256,
    bytes: file.bytes
  }));
  const auditContext: CoverageAuditContext = {
    dataVersion,
    dataSources,
    diagnostics
  };
  const baseInput = {
    featureMap,
    requirements: loaded.requirements,
    cases: loaded.cases
  };
  const trustedCoverage = analyzeCoverageGap({
    ...baseInput,
    options: {
      featureMapPath,
      requirementsPath: matrixPath,
      project,
      auditContext,
      ...(options.now !== undefined ? { now: options.now } : {})
    }
  });
  const rawCoverage = analyzeCoverageGap({
    ...baseInput,
    options: {
      featureMapPath,
      requirementsPath: matrixPath,
      project,
      auditContext,
      trustPolicy: { allowTextSimilarity: true, allowLegacyExecutions: true },
      ...(options.now !== undefined ? { now: options.now } : {})
    }
  });

  const legacyCases = trustedCoverage.caseExecutions.filter((item) => item.legacyExecuted);
  const legacyPassedCases = legacyCases.filter(
    (item) => item.legacyOutcome === "passed"
  ).length;
  const legacyFailedCases = legacyCases.filter(
    (item) => item.legacyOutcome === "failed"
  ).length;
  const legacyUnknownCases = legacyCases.filter(
    (item) => item.legacyOutcome === "unknown"
  ).length;

  const actualMetrics: RealAuditBaselineMetrics = {
    featureCount: trustedCoverage.summary.consideredFeatures,
    requirementCount: loaded.requirements.length,
    caseCount: loaded.cases.length,
    legacyExecutedCases: legacyCases.length,
    legacyPassedCases,
    legacyFailedCases,
    legacyUnknownCases,
    rawMappingCandidates: trustedCoverage.mappingSummary.total
  };
  const baseline =
    options.baseline === null
      ? null
      : options.baseline ??
        (project === P531_XISI_BASELINE.project ? P531_XISI_BASELINE : null);
  let baselineComparison: RealAuditBaselineComparison | null = null;
  if (baseline !== null) {
    const metrics: BaselineMetricComparison[] = (
      Object.keys(BASELINE_METRIC_LABELS) as BaselineMetricKey[]
    ).map((key) => {
      const expected = baseline.metrics[key];
      const actual = actualMetrics[key];
      return {
        key,
        label: BASELINE_METRIC_LABELS[key],
        baseline: expected,
        actual,
        delta: actual - expected,
        match: actual === expected,
        source:
          key === "featureCount"
            ? `${path.basename(featureMapPath)} 过滤噪声后的考虑功能数`
            : key === "requirementCount" || key === "caseCount"
              ? `${path.basename(matrixPath)} 去重后的计数`
              : key === "rawMappingCandidates"
                ? "确定性映射候选总数（所有类型，未过滤 reviewStatus）"
                : `${path.basename(matrixPath)} 历史 lastResult/executions 归一化结果`
      };
    });
    baselineComparison = {
      name: baseline.name,
      project: baseline.project,
      metrics,
      matchesAll: metrics.every((item) => item.match),
      differences: metrics.filter((item) => !item.match)
    };
  }

  const rawConfirmedMappings = rawCoverage.mappings.filter(
    (mapping) => mapping.reviewStatus === "confirmed"
  );
  const generalizedConfirmed = rawConfirmedMappings.filter((mapping) =>
    mapping.mappingEvidence.some((evidence) => evidence.type === "generalized-label")
  );
  const generalizedFeatures = rawCoverage.features.filter((feature) =>
    isGeneralizedLabel(feature.label)
  );
  const scoreValues = rawConfirmedMappings.map((mapping) => mapping.mappingConfidence);

  let legacyReport: LegacyReportComparison | null = null;
  if (legacyFileInfo !== null) {
    try {
      const oldRaw = JSON.parse(await readFile(legacyReportPath, "utf8")) as {
        summary?: LegacyReportComparison["summary"];
      };
      const summary = oldRaw.summary ?? {};
      legacyReport = {
        path: legacyReportPath,
        summary,
        comparison: {
          newRawCovered: rawCoverage.summary.covered,
          newRawAmbiguous: rawCoverage.summary.ambiguous,
          coveredDelta:
            typeof summary.covered === "number"
              ? rawCoverage.summary.covered - summary.covered
              : null,
          ambiguousDelta:
            typeof summary.ambiguous === "number"
              ? rawCoverage.summary.ambiguous - summary.ambiguous
              : null,
          note: "旧 tester-bak 覆盖率报告未应用 P5.3 可信映射与泛化标签保护，口径不同；差异仅用于解释，不会回写或调整新计算结果。"
        }
      };
    } catch (cause) {
      diagnostics.push({
        code: "legacy-report-unreadable",
        message: `${legacyReportPath}: ${cause instanceof Error ? cause.message : String(cause)}`
      });
    }
  }

  const failures: string[] = [];
  if (!rawCoverage.integrity.valid) {
    failures.push(`raw integrity invalid (${rawCoverage.integrity.issueCount} issue(s))`);
  }
  if (!rawCoverage.formalStats.eligible) {
    failures.push(
      `raw formal stats blocked (${rawCoverage.formalStats.blockingIssueCount} blocking issue(s))`
    );
  }
  if (!trustedCoverage.integrity.valid) {
    failures.push(
      `trusted integrity invalid (${trustedCoverage.integrity.issueCount} issue(s))`
    );
  }
  if (!trustedCoverage.formalStats.eligible) {
    failures.push(
      `trusted formal stats blocked (${trustedCoverage.formalStats.blockingIssueCount} blocking issue(s))`
    );
  }
  if (generalizedConfirmed.length > 0) {
    failures.push(
      `generalized labels produced ${generalizedConfirmed.length} confirmed mapping(s)`
    );
  }
  const generalizedTrustedFeatures = generalizedFeatures.filter(
    (feature) => feature.trust.mapped
  ).length;
  if (generalizedTrustedFeatures > 0) {
    failures.push(
      `${generalizedTrustedFeatures} generalized feature(s) were trusted as mapped`
    );
  }
  const warnings: string[] = [];
  if (baselineComparison !== null && !baselineComparison.matchesAll) {
    warnings.push(
      `baseline mismatch: ${baselineComparison.differences
        .map((item) => `${item.label} expected ${item.baseline}, actual ${item.actual} (Δ${item.delta >= 0 ? "+" : ""}${item.delta})`)
        .join("; ")}`
    );
  }
  if (legacyReport !== null && legacyReport.comparison.coveredDelta !== null) {
    warnings.push(
      `legacy tester-bak report differs (covered Δ${legacyReport.comparison.coveredDelta >= 0 ? "+" : ""}${legacyReport.comparison.coveredDelta}); different counting criteria`
    );
  }

  const generatedAt = (options.now ?? (() => new Date()))().toISOString();
  const report: RealProjectAuditReport = {
    schemaVersion: 1,
    engine: "autoqa",
    status: "completed",
    generatedAt,
    reportDir,
    project: trustedCoverage.project,
    dataVersion,
    inputs: {
      files,
      counts: {
        baselineFeatures: trustedCoverage.summary.totalBaselineFeatures,
        consideredFeatures: trustedCoverage.summary.consideredFeatures,
        requirements: loaded.requirements.length,
        cases: loaded.cases.length,
        legacyExecutedCases: legacyCases.length
      }
    },
    baselineComparison,
    trustedStats: summarizeStats("可信统计（P5.3.1 保守默认策略）", trustedCoverage),
    rawStats: summarizeStats(
      "原始统计（显式开启 text-similarity + legacy 信任）",
      rawCoverage
    ),
    legacyReport,
    checks: {
      integrityValid: rawCoverage.integrity.valid && trustedCoverage.integrity.valid,
      formalStatsEligible:
        rawCoverage.formalStats.eligible && trustedCoverage.formalStats.eligible,
      orphanCaseIds: rawCoverage.integrity.orphanCaseIds,
      missingRequirementIds: rawCoverage.integrity.missingRequirementIds,
      requirementsWithoutCases: rawCoverage.requirements.filter((item) => item.withoutCases)
        .length,
      generalizedConfirmedMappings: generalizedConfirmed.length,
      generalizedFeatureCount: generalizedFeatures.length,
      generalizedTrustedFeatures,
      legacyExecutedCases: legacyCases.length,
      legacyPassedCases,
      legacyFailedCases,
      legacyUnknownCases,
      confirmedScoreRange:
        scoreValues.length > 0
          ? { min: Math.min(...scoreValues), max: Math.max(...scoreValues) }
          : null,
      previousTesterBakReport: legacyReport?.summary ?? null,
      baselineMatchesAll:
        baselineComparison !== null ? baselineComparison.matchesAll : null,
      baselineDifferences: baselineComparison?.differences ?? []
    },
    generalizedFeatures: Array.from(
      new Set(
        generalizedFeatures.map(
          (feature) => `${feature.id} ${feature.label} (${feature.status})`
        )
      )
    ).slice(0, 40),
    sampleConfirmedMappings: rawConfirmedMappings
      .filter((mapping) => mapping.featureId === "PF-008" || mapping.featureId === "PF-006")
      .slice(0, 5)
      .map((mapping) => ({
        featureId: mapping.featureId,
        caseId: mapping.caseId,
        mappingType: mapping.mappingType,
        confidence: mapping.mappingConfidence,
        evidence: mapping.mappingEvidence.map((item) => item.description)
      })),
    acceptance: {
      passed: failures.length === 0,
      failures,
      warnings
    }
  };
  return { report, trustedCoverage, rawCoverage };
}

function renderMetricTable(metrics: CoverageAuditMetric[]): string[] {
  const lines = [
    "| 指标 | 分子 | 分母 | 覆盖率 | 计算口径 | 数据完整性状态 |",
    "|---|---:|---:|---:|---|---|"
  ];
  for (const metric of metrics) {
    lines.push(
      `| ${metric.label} | ${metric.numerator} | ${metric.denominator}（${metric.denominatorKey}） | ${metric.value}% | ${metric.formula} | ${metric.integrityStatus === "valid" ? "有效" : "阻塞"}：${metric.integrityNote} |`
    );
  }
  return lines;
}

export function renderRealProjectAuditMarkdown(report: RealProjectAuditReport): string {
  const lines: string[] = [];
  lines.push(`# 真实项目覆盖率审计报告（${report.project || report.reportDir}）`);
  lines.push("");
  lines.push(`- 审计状态：${report.status === "completed" ? "已完成（基于真实输入数据）" : report.status}`);
  lines.push(`- 审计时间：${report.generatedAt}`);
  lines.push(`- 数据目录：${report.reportDir}`);
  lines.push(`- 数据版本/校验摘要：${report.dataVersion}`);
  lines.push(
    `- 验收检查：${report.acceptance.passed ? "通过" : `未通过（${report.acceptance.failures.join("；")}）`}`
  );
  if (report.acceptance.warnings.length > 0) {
    lines.push(`- 提示：${report.acceptance.warnings.join("；")}`);
  }
  lines.push("");
  lines.push("## 一、输入文件与校验摘要");
  lines.push("");
  lines.push("| 角色 | 文件 | 字节数 | SHA-256 | 修改时间 |");
  lines.push("|---|---|---:|---|---|");
  for (const file of report.inputs.files) {
    lines.push(
      `| ${file.role} | ${file.path} | ${file.bytes} | ${file.sha256} | ${file.modifiedAt} |`
    );
  }
  lines.push("");
  lines.push(
    `- 数据计数：基线功能 ${report.inputs.counts.baselineFeatures} · 考虑功能 ${report.inputs.counts.consideredFeatures} · 需求 ${report.inputs.counts.requirements} · 用例 ${report.inputs.counts.cases} · 历史执行用例 ${report.inputs.counts.legacyExecutedCases}`
  );
  lines.push("");
  lines.push("## 二、基线对比（实际重算 vs 历史基线）");
  lines.push("");
  if (report.baselineComparison === null) {
    lines.push("未提供基线（新项目或未配置 --baseline），跳过基线对比。");
  } else {
    lines.push(`- 基线：${report.baselineComparison.name}（项目：${report.baselineComparison.project || "-"}）`);
    lines.push(`- 全部一致：${report.baselineComparison.matchesAll ? "是" : "否（见差异）"}`);
    lines.push("");
    lines.push("| 指标 | 基线 | 实际重算 | 差异 | 一致 | 数据来源/口径 |");
    lines.push("|---|---:|---:|---:|---|---|");
    for (const item of report.baselineComparison.metrics) {
      lines.push(
        `| ${item.label} | ${item.baseline} | ${item.actual} | ${item.delta >= 0 ? "+" : ""}${item.delta} | ${item.match ? "是" : "否"} | ${item.source} |`
      );
    }
    if (report.baselineComparison.differences.length > 0) {
      lines.push("");
      lines.push("### 差异定位");
      lines.push("");
      for (const difference of report.baselineComparison.differences) {
        lines.push(
          `- ${difference.label}：基线 ${difference.baseline}，实际 ${difference.actual}，差异 ${difference.delta >= 0 ? "+" : ""}${difference.delta}；来源：${difference.source}。未修改计算结果以匹配基线。`
        );
      }
    }
  }
  lines.push("");
  lines.push("## 三、可信统计（P5.3.1 保守默认策略）");
  lines.push("");
  lines.push(
    `- 信任策略：textSimilarity=${report.trustedStats.trustPolicy.allowTextSimilarity}/${report.trustedStats.trustPolicy.textSimilarityThreshold} · stepAssertion=${report.trustedStats.trustPolicy.allowStepAssertion}/${report.trustedStats.trustPolicy.stepAssertionThreshold} · legacyExecutions=${report.trustedStats.trustPolicy.allowLegacyExecutions}`
  );
  lines.push(
    `- 覆盖：considered ${report.trustedStats.summary.consideredFeatures} · covered ${report.trustedStats.summary.covered} · mapped ${report.trustedStats.summary.mapped} · ambiguous ${report.trustedStats.summary.ambiguous} · gaps ${report.trustedStats.summary.gaps}`
  );
  lines.push(
    `- 映射：total ${report.trustedStats.mappingSummary.total} · confirmed ${report.trustedStats.mappingSummary.confirmed} · pending ${report.trustedStats.mappingSummary.pending} · rejected ${report.trustedStats.mappingSummary.rejected}`
  );
  lines.push(
    `- 执行证据：records ${report.trustedStats.executionDataSummary.totalRecords}（trusted ${report.trustedStats.executionDataSummary.trustedRecords}）· legacy 用例 ${report.trustedStats.executionDataSummary.legacyCases}（信任 ${report.trustedStats.executionDataSummary.legacyTrustedCases}）`
  );
  lines.push(`- 审计结论：${report.trustedStats.conclusion.label}（${report.trustedStats.conclusion.status}）`);
  for (const reason of report.trustedStats.conclusion.reasons) {
    lines.push(`  - ${reason}`);
  }
  lines.push("");
  lines.push(...renderMetricTable(report.trustedStats.metrics));
  lines.push("");
  lines.push("## 四、原始统计（兼容旧口径：text-similarity + legacy 信任）");
  lines.push("");
  lines.push(
    `- 信任策略：textSimilarity=${report.rawStats.trustPolicy.allowTextSimilarity}/${report.rawStats.trustPolicy.textSimilarityThreshold} · stepAssertion=${report.rawStats.trustPolicy.allowStepAssertion}/${report.rawStats.trustPolicy.stepAssertionThreshold} · legacyExecutions=${report.rawStats.trustPolicy.allowLegacyExecutions}`
  );
  lines.push(
    `- 覆盖：considered ${report.rawStats.summary.consideredFeatures} · covered ${report.rawStats.summary.covered} · mapped ${report.rawStats.summary.mapped} · ambiguous ${report.rawStats.summary.ambiguous} · gaps ${report.rawStats.summary.gaps}`
  );
  lines.push(
    `- 映射：total ${report.rawStats.mappingSummary.total} · confirmed ${report.rawStats.mappingSummary.confirmed} · pending ${report.rawStats.mappingSummary.pending} · rejected ${report.rawStats.mappingSummary.rejected}`
  );
  lines.push(
    `- 执行证据：records ${report.rawStats.executionDataSummary.totalRecords}（trusted ${report.rawStats.executionDataSummary.trustedRecords}）· legacy 用例 ${report.rawStats.executionDataSummary.legacyCases}（信任 ${report.rawStats.executionDataSummary.legacyTrustedCases}）`
  );
  lines.push(`- 审计结论：${report.rawStats.conclusion.label}（${report.rawStats.conclusion.status}）`);
  for (const reason of report.rawStats.conclusion.reasons) {
    lines.push(`  - ${reason}`);
  }
  lines.push("");
  lines.push(...renderMetricTable(report.rawStats.metrics));
  lines.push("");
  lines.push("## 五、旧 tester-bak 报告对比");
  lines.push("");
  if (report.legacyReport === null) {
    lines.push("未发现旧 coverage-gap.json，跳过对比。");
  } else {
    lines.push(`- 旧报告：${report.legacyReport.path}`);
    lines.push(
      `- 旧报告 summary：covered ${report.legacyReport.summary.covered ?? "n/a"} · ambiguous ${report.legacyReport.summary.ambiguous ?? "n/a"} · gaps ${report.legacyReport.summary.gaps ?? "n/a"} · considered ${report.legacyReport.summary.consideredFeatures ?? "n/a"}`
    );
    lines.push(
      `- 新原始统计：covered ${report.legacyReport.comparison.newRawCovered} · ambiguous ${report.legacyReport.comparison.newRawAmbiguous}（covered Δ${report.legacyReport.comparison.coveredDelta ?? "n/a"}，ambiguous Δ${report.legacyReport.comparison.ambiguousDelta ?? "n/a"}）`
    );
    lines.push(`- 口径说明：${report.legacyReport.comparison.note}`);
  }
  lines.push("");
  lines.push("## 六、数据完整性 / 泛化标签 / 历史执行结果");
  lines.push("");
  lines.push(`- 数据完整性：${report.checks.integrityValid ? "通过" : "失败"}`);
  lines.push(`- 正式统计：${report.checks.formalStatsEligible ? "可用" : "不可用"}`);
  lines.push(
    `- 孤立用例：${report.checks.orphanCaseIds.length} · 缺失需求：${report.checks.missingRequirementIds.length} · 无用例需求：${report.checks.requirementsWithoutCases}`
  );
  lines.push(
    `- 泛化标签：泛化功能 ${report.checks.generalizedFeatureCount} 个 · 泛化标签确认映射 ${report.checks.generalizedConfirmedMappings} 条 · 泛化功能可信映射 ${report.checks.generalizedTrustedFeatures} 个`
  );
  lines.push(
    `- 历史执行结果：${report.checks.legacyExecutedCases} 条（passed ${report.checks.legacyPassedCases} / failed ${report.checks.legacyFailedCases} / unknown ${report.checks.legacyUnknownCases}）`
  );
  lines.push(
    `- 兼容模式确认映射置信度范围：${
      report.checks.confirmedScoreRange
        ? `${report.checks.confirmedScoreRange.min}–${report.checks.confirmedScoreRange.max}`
        : "n/a"
    }`
  );
  lines.push("");
  if (report.generalizedFeatures.length > 0) {
    lines.push("### 泛化标签功能（不因文本相似自动确认）");
    lines.push("");
    for (const item of report.generalizedFeatures) {
      lines.push(`- ${item}`);
    }
    lines.push("");
  }
  if (report.sampleConfirmedMappings.length > 0) {
    lines.push("### 样例确认映射（兼容模式）");
    lines.push("");
    for (const item of report.sampleConfirmedMappings) {
      lines.push(
        `- ${item.featureId} → ${item.caseId}（${item.mappingType}，${item.confidence}）：${item.evidence.join("；")}`
      );
    }
    lines.push("");
  }
  lines.push("## 七、审计结论");
  lines.push("");
  lines.push(
    `- 验收结果：${report.acceptance.passed ? "通过" : "不通过"}`
  );
  if (report.acceptance.failures.length > 0) {
    lines.push(`- 失败项：${report.acceptance.failures.join("；")}`);
  }
  if (report.acceptance.warnings.length > 0) {
    lines.push(`- 警告/差异：${report.acceptance.warnings.join("；")}`);
  }
  lines.push(
    `- 说明：本报告完全基于上述真实输入文件计算，文件校验摘要为 ${report.dataVersion}；未用模拟数据替代真实项目数据，也未调整计算结果以匹配历史基线。`
  );
  return lines.join("\n");
}
