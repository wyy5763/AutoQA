import type { TestCase } from "../../core/types.js";
import { loadKnowledge, requiredDimensions, type TestDimension } from "../../knowledge/index.js";
import { CURRENT_DSL_LABEL } from "../../knowledge/dsl-capabilities.js";
import { padNumber, uniqueStrings } from "../base/text.js";
import { findFeature, flattenFeatures, isWriteFeature } from "../test-design/rule-engine.js";
import type { ReviewedResult } from "./result-reviewer.js";
import type { QualityContextInput, QualityCoverageGap, TestScenario } from "./types.js";

export interface GapAnalysisResult {
  gaps: QualityCoverageGap[];
  blockers: string[];
  disclosures: string[];
  unsupportedCapabilities: string[];
}

function writeGapMetadata(): { riskNotes?: string; dataCleanupPlan?: string } {
  const quality = loadKnowledge().quality;
  const metadata: { riskNotes?: string; dataCleanupPlan?: string } = {};
  if (quality.writeRiskNotes) metadata.riskNotes = quality.writeRiskNotes;
  if (quality.dataCleanupPlan) metadata.dataCleanupPlan = quality.dataCleanupPlan;
  return metadata;
}

function severityForPriority(priority: string): "critical" | "high" | "medium" | "low" {
  return usageSeverity(priority);
}

function usageSeverity(priority: string): "critical" | "high" | "medium" | "low" {
  switch (priority) {
    case "P0":
      return "critical";
    case "P1":
      return "high";
    case "P2":
      return "medium";
    default:
      return "low";
  }
}

function dimensionLabel(dimension: TestDimension): string {
  return loadKnowledge().dimensions.dimensions.find((item) => item.dimension === dimension)?.label ?? dimension;
}

/**
 * Gap analysis: checks designed scenario coverage against knowledge-required
 * dimensions, and execution completeness for automatable scenarios/cases.
 * Gaps that are design-fixable stay closable so the quality agent can request
 * a retest round routed back to the Test Design Agent.
 */
export function analyzeQualityGaps(
  context: QualityContextInput,
  reviews: ReviewedResult[]
): GapAnalysisResult {
  const knowledge = loadKnowledge();
  const required = requiredDimensions().map((item) => item.dimension);
  const gaps: Array<Omit<QualityCoverageGap, "gapId">> = [];
  const blockers: string[] = [];
  const disclosures: string[] = [];
  const unsupportedCapabilities = uniqueStrings(
    (context.designGaps?.unsupportedCapabilities ?? []).map((capability) => capability.capabilityId)
  );
  const casesById = new Map(context.cases.map((item) => [item.id, item]));
  const scenariosByFeature = new Map<string, TestScenario[]>();
  for (const scenario of context.scenarios) {
    const list = scenariosByFeature.get(scenario.featureId) ?? [];
    list.push(scenario);
    scenariosByFeature.set(scenario.featureId, list);
  }

  const addGap = (gap: Omit<QualityCoverageGap, "gapId">): void => {
    if (
      gaps.some(
        (item) =>
          item.featureId === gap.featureId &&
          item.category === gap.category &&
          item.missingScenario === gap.missingScenario
      )
    ) {
      return;
    }
    gaps.push(gap);
  };

  // 1. Missing dimensions (neither scenario nor explicit exclusion).
  for (const { requirement, feature } of flattenFeatures(context.analysis)) {
    const featureScenarios = scenariosByFeature.get(feature.featureId) ?? [];
    const writeMeta = isWriteFeature(feature) ? writeGapMetadata() : {};
    for (const dimension of required) {
      const hasScenario = featureScenarios.some((scenario) => scenario.dimension === dimension);
      const hasExclusion = context.exclusions.some(
        (item) => item.featureId === feature.featureId && item.dimension === dimension
      );
      if (hasScenario || hasExclusion) continue;
      const severity = usageSeverity(requirement.priority);
      const isKey = requirement.priority === "P0" || requirement.priority === "P1";
      addGap({
        featureId: feature.featureId,
        dimension,
        sourceDimension: dimension,
        missingScenario: `缺少${dimensionLabel(dimension)}场景（维度 ${dimension}）`,
        category: dimension,
        severity,
        closable: true,
        suggestedAction: `补测请求：为功能「${feature.name}」补充${dimensionLabel(dimension)}场景`,
        ...writeMeta
      });
      const message = `功能 FEATURE ${feature.featureId}「${feature.name}」缺少${dimensionLabel(dimension)}场景或排除原因`;
      if (isKey) blockers.push(message);
      else disclosures.push(message);
    }

    if (knowledge.workflow.designGate.requireDataPersistenceForWrite && isWriteFeature(feature)) {
      const dataScenarios = featureScenarios.filter((scenario) => scenario.dimension === "data_consistency");
      const hasCycle = dataScenarios.some(
        (scenario) => scenario.cycle === "P-CYCLE" || scenario.cycle === "R-CYCLE" || scenario.cycle === "D-CYCLE"
      );
      const uploadExcluded = context.exclusions.some(
        (item) =>
          item.featureId === feature.featureId &&
          item.dimension === "data_consistency" &&
          item.reason.includes("上传")
      );
      if (hasCycle || uploadExcluded || dataScenarios.length > 0) {
        // Covered (scenario present or upload exclusion).
      } else if (!context.exclusions.some((item) => item.featureId === feature.featureId && item.dimension === "data_consistency")) {
        addGap({
          featureId: feature.featureId,
          dimension: "data_consistency",
          sourceDimension: "data_consistency",
          missingScenario: "写操作缺少 P-CYCLE/R-CYCLE/D-CYCLE 持久化验证场景",
          category: "data_consistency",
          severity: usageSeverity(requirement.priority),
          closable: true,
          suggestedAction: "补充写入后重新读取的数据持久化验证场景",
          ...writeMeta
        });
      }
    }
  }

  // 2. Automatable scenarios without executable cases / cases not executed.
  for (const scenario of context.scenarios) {
    if (!scenario.automatable) continue;
    const flat = findFeature(context.analysis, scenario.featureId);
    const isKey = (flat?.requirement.priority ?? "P2") === "P0" || (flat?.requirement.priority ?? "P2") === "P1";
    const linkedCase = scenario.caseId ? casesById.get(scenario.caseId) : undefined;
    if (!linkedCase) {
      addGap({
        featureId: scenario.featureId,
        dimension: scenario.dimension,
        sourceDimension: scenario.dimension,
        missingScenario: `场景「${scenario.title}」标记为可自动执行但没有生成可执行用例`,
        category: "execution",
        severity: isKey ? "high" : "medium",
        closable: true,
        suggestedAction: "补充该场景的可执行 Test DSL 用例"
      });
      const message = `场景 ${scenario.scenarioId} 标记可自动执行但没有可执行用例`;
      if (isKey) blockers.push(message);
      else disclosures.push(message);
    }
  }

  // 3. Execution-derived gaps from reviewed records.
  for (const review of reviews) {
    if (!review.gap) continue;
    addGap(review.gap);
    // Blockers are already raised by the reviewer for high-impact gaps.
  }

  // 4. Non-automatable scenarios for P0/P1 are disclosed (checked but not auto-executed).
  const unsupportedSecurity = context.scenarios.filter((scenario) => !scenario.automatable && scenario.dimension === "security");
  if (unsupportedSecurity.length > 0) {
    disclosures.push(`安全场景共 ${unsupportedSecurity.length} 条未自动执行（${CURRENT_DSL_LABEL} 能力限制），已明确披露，需要人工执行或扩展 DSL`);
  }
  const unsupportedException = context.scenarios.filter((scenario) => !scenario.automatable && scenario.dimension === "exception");
  if (unsupportedException.length > 0) {
    disclosures.push(`异常场景共 ${unsupportedException.length} 条未自动执行，需要人工执行或扩展 DSL`);
  }

  // 5. Design capability gaps (design-gaps.json) are disclosed and never treated as closable design gaps.
  if (unsupportedCapabilities.length > 0) {
    disclosures.push(
      `设计能力缺口 ${unsupportedCapabilities.length} 类（${unsupportedCapabilities.join(", ")}）因 DSL 能力限制需人工执行或扩展 DSL，不计为可补测设计缺口`
    );
  }

  // 6. Design coverage matrix gate (test-design-coverage.json) is reported without contradicting local gap analysis.
  if (context.designCoverage) {
    const designGate = context.designCoverage.gate;
    const missingCells = context.designCoverage.stats?.missingCells ?? 0;
    if (designGate?.passed === false || missingCells > 0) {
      disclosures.push(
        `测试设计覆盖矩阵存在 ${missingCells} 个缺口单元格（设计门禁${designGate?.passed ? "通过" : "未通过"}），已与覆盖缺口分析一并披露`
      );
    }
  }

  // 7. Execution environment fingerprint mismatches that prevented reuse/execution are disclosed.
  const environmentWarnings = (context.execution.warnings ?? []).filter(
    (warning) => warning.includes("环境指纹") || warning.includes("执行环境")
  );
  for (const warning of environmentWarnings.slice(0, 5)) {
    disclosures.push(`执行环境校验：${warning}`);
  }
  const summaryFingerprint = context.execution.environmentFingerprint;
  if (typeof summaryFingerprint === "string" && summaryFingerprint.length > 0) {
    const mismatched = (context.execution.results ?? [])
      .filter(
        (record) =>
          typeof record.environmentFingerprint === "string" &&
          record.environmentFingerprint.length > 0 &&
          record.environmentFingerprint !== summaryFingerprint
      )
      .map((record) => record.caseId);
    if (mismatched.length > 0) {
      disclosures.push(
        `执行环境指纹不一致（摘要 ${summaryFingerprint}，用例 ${mismatched.join(", ")}），相关历史结果未复用或需重新执行`
      );
    }
  }

  // Assign stable gap ids
  const normalized = gaps.map((gap, index) => ({ gapId: `GAP-${padNumber(index + 1)}`, ...gap }));
  return {
    gaps: normalized,
    blockers: uniqueStrings(blockers),
    disclosures: uniqueStrings(disclosures),
    unsupportedCapabilities
  };
}

export function gapDedupeKey(gap: { featureId: string; category: string; missingScenario: string }): string {
  return `${gap.featureId}|${gap.category}|${gap.missingScenario}`;
}

export type { TestCase };
