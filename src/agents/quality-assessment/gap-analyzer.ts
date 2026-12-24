import type { TestCase } from "../../core/types.js";
import { loadKnowledge, requiredDimensions, type TestDimension } from "../../knowledge/index.js";
import { padNumber, uniqueStrings } from "../base/text.js";
import { findFeature, flattenFeatures, isWriteFeature } from "../test-design/rule-engine.js";
import type { ReviewedResult } from "./result-reviewer.js";
import type { QualityContextInput, QualityCoverageGap, TestScenario } from "./types.js";

export interface GapAnalysisResult {
  gaps: QualityCoverageGap[];
  blockers: string[];
  disclosures: string[];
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
        missingScenario: `缺少${dimensionLabel(dimension)}场景（维度 ${dimension}）`,
        category: dimension,
        severity,
        closable: true,
        suggestedAction: `补测请求：为功能「${feature.name}」补充${dimensionLabel(dimension)}场景`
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
          missingScenario: "写操作缺少 P-CYCLE/R-CYCLE/D-CYCLE 持久化验证场景",
          category: "data_consistency",
          severity: usageSeverity(requirement.priority),
          closable: true,
          suggestedAction: "补充写入后重新读取的数据持久化验证场景"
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
    disclosures.push(`安全场景共 ${unsupportedSecurity.length} 条未自动执行（DSL v0.4 能力限制），已明确披露，需要人工执行或扩展 DSL`);
  }
  const unsupportedException = context.scenarios.filter((scenario) => !scenario.automatable && scenario.dimension === "exception");
  if (unsupportedException.length > 0) {
    disclosures.push(`异常场景共 ${unsupportedException.length} 条未自动执行，需要人工执行或扩展 DSL`);
  }

  // Assign stable gap ids
  const normalized = gaps.map((gap, index) => ({ gapId: `GAP-${padNumber(index + 1)}`, ...gap }));
  return { gaps: normalized, blockers: uniqueStrings(blockers), disclosures: uniqueStrings(disclosures) };
}

export function gapDedupeKey(gap: { featureId: string; category: string; missingScenario: string }): string {
  return `${gap.featureId}|${gap.category}|${gap.missingScenario}`;
}

export type { TestCase };
