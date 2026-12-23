import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  analyzeCoverageGap,
  isGeneralizedLabel,
  loadFeatureMapFile,
  loadRequirementsFile
} from "../src/coverage/index.js";

/**
 * P5.3.1 real-project acceptance audit against tester-bak historical data.
 * Usage:
 *   npm run audit:p531
 *   npm run audit:p531 -- <path/to/tester-bak/reports/习思三期>
 */
async function main(): Promise<void> {
  const reportDir = path.resolve(
    process.argv[2] ??
      process.env.AUTOQA_TESTER_BAK_REPORT ??
      path.join(process.cwd(), "..", "tester-bak", "reports", "习思三期")
  );
  const featureMapPath = path.join(reportDir, "page-baseline.json");
  const matrixPath = path.join(reportDir, "test-matrix.json");
  const legacyGapPath = path.join(reportDir, "coverage-gap.json");
  if (!existsSync(featureMapPath) || !existsSync(matrixPath)) {
    console.error(`Missing tester-bak report files under ${reportDir}`);
    process.exitCode = 1;
    return;
  }
  const featureMap = await loadFeatureMapFile(featureMapPath);
  const loaded = await loadRequirementsFile(matrixPath);
  const input = {
    featureMap,
    requirements: loaded.requirements,
    cases: loaded.cases
  };
  const conservative = analyzeCoverageGap(input);
  const compat = analyzeCoverageGap({
    ...input,
    options: { trustPolicy: { allowTextSimilarity: true, allowLegacyExecutions: true } }
  });
  const confirmedMappings = compat.mappings.filter(
    (mapping) => mapping.reviewStatus === "confirmed"
  );
  const generalizedConfirmed = confirmedMappings.filter((mapping) =>
    mapping.mappingEvidence.some((evidence) => evidence.type === "generalized-label")
  );
  const generalizedFeatures = compat.features.filter((feature) =>
    isGeneralizedLabel(feature.label)
  );
  const legacyCases = compat.caseExecutions.filter((item) => item.legacyExecuted);
  const oldReport = existsSync(legacyGapPath)
    ? (JSON.parse(await readFile(legacyGapPath, "utf8")) as {
        summary?: { covered?: number; ambiguous?: number; gaps?: number };
      })
    : null;
  const scoreValues = confirmedMappings.map((mapping) => mapping.mappingConfidence);
  const audit = {
    generatedAt: new Date().toISOString(),
    reportDir,
    inputs: {
      featureMap: featureMapPath,
      matrix: matrixPath,
      requirements: loaded.requirements.length,
      cases: loaded.cases.length,
      legacyReport: oldReport ? legacyGapPath : null
    },
    checks: {
      integrityValid: compat.integrity.valid,
      formalStatsEligible: compat.formalStats.eligible,
      orphanCaseIds: compat.integrity.orphanCaseIds,
      missingRequirementIds: compat.integrity.missingRequirementIds,
      requirementsWithoutCases: compat.requirements.filter((item) => item.withoutCases).length,
      generalizedConfirmedMappings: generalizedConfirmed.length,
      generalizedFeatureCount: generalizedFeatures.length,
      generalizedTrustedFeatures: generalizedFeatures.filter((feature) => feature.trust.mapped)
        .length,
      legacyExecutedCases: legacyCases.length,
      legacyPassedCases: legacyCases.filter((item) => item.legacyOutcome === "passed").length,
      legacyFailedCases: legacyCases.filter((item) => item.legacyOutcome === "failed").length,
      legacyUnknownCases: legacyCases.filter((item) => item.legacyOutcome === "unknown").length,
      confirmedScoreRange:
        scoreValues.length > 0
          ? { min: Math.min(...scoreValues), max: Math.max(...scoreValues) }
          : null,
      previousTesterBakReport: oldReport?.summary ?? null
    },
    conservative: {
      trustPolicy: conservative.trustPolicy,
      summary: {
        consideredFeatures: conservative.summary.consideredFeatures,
        covered: conservative.summary.covered,
        ambiguous: conservative.summary.ambiguous,
        gaps: conservative.summary.gaps,
        mappingCoverage: conservative.summary.mappingCoverage,
        executionCoverage: conservative.summary.executionCoverage,
        featurePassCoverage: conservative.summary.featurePassCoverage,
        caseExecutionCoverage: conservative.summary.caseExecutionCoverage,
        executedCasePassRate: conservative.summary.executedCasePassRate,
        formalStatsEligible: conservative.summary.formalStatsEligible
      },
      mappingSummary: conservative.mappingSummary,
      executionDataSummary: conservative.executionDataSummary
    },
    legacyOptIn: {
      trustPolicy: compat.trustPolicy,
      summary: {
        consideredFeatures: compat.summary.consideredFeatures,
        covered: compat.summary.covered,
        ambiguous: compat.summary.ambiguous,
        gaps: compat.summary.gaps,
        mappingCoverage: compat.summary.mappingCoverage,
        executionCoverage: compat.summary.executionCoverage,
        featurePassCoverage: compat.summary.featurePassCoverage,
        caseExecutionCoverage: compat.summary.caseExecutionCoverage,
        executedCasePassRate: compat.summary.executedCasePassRate,
        totals: compat.summary.totals,
        formalStatsEligible: compat.summary.formalStatsEligible
      },
      mappingSummary: compat.mappingSummary,
      executionDataSummary: compat.executionDataSummary
    },
    sampleConfirmedMappings: confirmedMappings
      .filter((mapping) => mapping.featureId === "PF-008" || mapping.featureId === "PF-006")
      .slice(0, 5)
      .map((mapping) => ({
        featureId: mapping.featureId,
        caseId: mapping.caseId,
        mappingType: mapping.mappingType,
        confidence: mapping.mappingConfidence,
        evidence: mapping.mappingEvidence.map((item) => item.description)
      })),
    generalizedFeatures: [
      ...new Set(
        generalizedFeatures.map(
          (feature) => `${feature.id} ${feature.label} (${feature.status})`
        )
      )
    ].slice(0, 40)
  };

  const outDir = path.resolve(process.cwd(), "artifacts", "p531-real");
  await mkdir(outDir, { recursive: true });
  const jsonPath = path.join(outDir, "audit.json");
  const mdPath = path.join(outDir, "audit.md");
  await writeFile(jsonPath, `${JSON.stringify(audit, null, 2)}\n`, "utf8");
  const lines = [
    "# P5.3.1 真实项目数据迁移验收（习思三期）",
    "",
    `- 输入：${loaded.requirements.length} 需求 / ${loaded.cases.length} 历史用例 / ${conservative.summary.consideredFeatures} 候选功能`,
    `- 保守默认：映射覆盖率 ${conservative.summary.mappingCoverage}% · 执行覆盖率 ${conservative.summary.executionCoverage}% · 确认映射 ${conservative.mappingSummary.confirmed} · 待审 ${conservative.mappingSummary.pending} · legacy 信任 ${conservative.executionDataSummary.legacyTrustedCases}/${conservative.executionDataSummary.legacyCases}`,
    `- 旧项目兼容（显式开启 text-similarity + legacy）：映射覆盖率 ${compat.summary.mappingCoverage}% · 执行覆盖率 ${compat.summary.executionCoverage}% · 功能通过覆盖率 ${compat.summary.featurePassCoverage}% · 用例执行覆盖率 ${compat.summary.caseExecutionCoverage}% · 已执行用例通过率 ${compat.summary.executedCasePassRate}%`,
    `- 映射：总 ${compat.mappingSummary.total} · confirmed ${compat.mappingSummary.confirmed} · pending ${compat.mappingSummary.pending} · rejected ${compat.mappingSummary.rejected}`,
    `- 数据完整性：${compat.integrity.valid ? "通过" : "失败"}（问题 ${compat.integrity.issueCount}，孤立用例 ${compat.integrity.orphanCaseIds.length}，缺失需求 ${compat.integrity.missingRequirementIds.length}）`,
    `- 泛化标签防护：泛化功能 ${generalizedFeatures.length} 个，其中可信映射 ${audit.checks.generalizedTrustedFeatures} 个，泛化标签确认映射 ${generalizedConfirmed.length} 条`,
    `- 历史执行结果：${audit.checks.legacyExecutedCases} 条（passed ${audit.checks.legacyPassedCases} / failed ${audit.checks.legacyFailedCases} / unknown ${audit.checks.legacyUnknownCases}）`,
    `- 旧 tester-bak 报告：covered ${oldReport?.summary?.covered ?? "n/a"} / ambiguous ${oldReport?.summary?.ambiguous ?? "n/a"}；P5.3.1 兼容模式 covered ${compat.summary.covered} / ambiguous ${compat.summary.ambiguous}`,
    "",
    "## 泛化标签功能（不因文本相似自动确认）",
    "",
    ...audit.generalizedFeatures.map((item) => `- ${item}`),
    "",
    "## 样例确认映射",
    "",
    ...audit.sampleConfirmedMappings.map(
      (item) => `- ${item.featureId} → ${item.caseId} (${item.confidence})`
    )
  ];
  await writeFile(mdPath, `${lines.join("\n")}\n`, "utf8");
  console.log(`Audit JSON: ${jsonPath}`);
  console.log(`Audit Markdown: ${mdPath}`);
  console.log(lines.slice(1, 8).join("\n"));
  if (
    !compat.integrity.valid ||
    !compat.formalStats.eligible ||
    generalizedConfirmed.length > 0 ||
    audit.checks.generalizedTrustedFeatures > 0
  ) {
    console.error("real-project audit failed accuracy checks");
    process.exitCode = 1;
  }
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.stack ?? cause.message : String(cause));
  process.exitCode = 1;
});
