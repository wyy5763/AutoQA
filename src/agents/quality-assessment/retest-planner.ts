import type { Priority } from "../base/types.js";
import type { RetestRequest, RetestRequestGap } from "../test-design/types.js";
import type { TestDimension } from "../../knowledge/index.js";
import { padNumber } from "../base/text.js";
import type { PlannedRetest, QualityCoverageGap } from "./types.js";

const SEVERITY_TO_PRIORITY: Record<string, Priority> = {
  critical: "P0",
  high: "P1",
  medium: "P2",
  low: "P3"
};

const DIMENSIONS = new Set([
  "functional",
  "exception",
  "boundary",
  "permission",
  "security",
  "business_logic",
  "data_consistency",
  "compatibility",
  "ux"
]);

export interface PlanRetestInput {
  round: number;
  maxRounds: number;
  gaps: QualityCoverageGap[];
  previousGapKeys: Set<string>;
}

/** Maps an execution gap back to the scenario dimension used by the retest request. */
function requestCategoryFor(gap: QualityCoverageGap): TestDimension {
  const sourceDimension = DIMENSIONS.has(gap.sourceDimension ?? "") ? (gap.sourceDimension as TestDimension) : undefined;
  const fallbackDimension = DIMENSIONS.has(gap.dimension) ? (gap.dimension as TestDimension) : undefined;
  if (gap.category === "execution") return sourceDimension ?? fallbackDimension ?? "functional";
  return DIMENSIONS.has(gap.category) ? (gap.category as TestDimension) : "functional";
}

/**
 * Dedupe key aligned with the gaps actually written to the previous retest
 * request (`category` is the mapped scenario dimension, not `execution`).
 */
export function retestGapKey(gap: QualityCoverageGap): string {
  return `${gap.featureId}|${requestCategoryFor(gap)}|${gap.missingScenario}`;
}

/**
 * Plans the retest loop. Only closable, not-yet-requested gaps trigger a new
 * round; maxRounds bounds the loop and remaining gaps are surfaced instead of
 * silently looping forever.
 */
export function planRetest(input: PlanRetestInput): PlannedRetest {
  const closable = input.gaps.filter((gap) => gap.closable !== false);
  const newGaps = closable.filter((gap) => !input.previousGapKeys.has(retestGapKey(gap)));
  if (closable.length === 0) {
    return { retestRequested: false, budgetExhausted: false };
  }
  const usedRetestRounds = Math.max(0, input.round - 1);
  if (usedRetestRounds >= input.maxRounds) {
    return {
      retestRequested: false,
      budgetExhausted: true,
      reason: `补测轮次已用尽（maxRounds=${input.maxRounds}），仍有 ${closable.length} 项可关闭覆盖缺口未关闭`
    };
  }
  if (newGaps.length === 0) {
    return {
      retestRequested: false,
      budgetExhausted: false,
      reason: `剩余的 ${closable.length} 项缺口已在之前的补测请求中提出，未发现新的可补测缺口`
    };
  }
  const gaps: RetestRequestGap[] = newGaps.map((gap) => {
    const sourceDimension = DIMENSIONS.has(gap.sourceDimension ?? "") ? (gap.sourceDimension as TestDimension) : undefined;
    const category = requestCategoryFor(gap);
    const item: RetestRequestGap = {
      featureId: gap.featureId,
      category,
      missingScenario: gap.missingScenario
    };
    const priority = SEVERITY_TO_PRIORITY[gap.severity];
    if (priority !== undefined) item.priority = priority;
    if (sourceDimension !== undefined) item.sourceDimension = sourceDimension;
    if (gap.suggestedAction) item.suggestedAction = gap.suggestedAction;
    if (gap.requiresBusinessAssertion === true) item.requiresBusinessAssertion = true;
    if (gap.riskNotes) item.riskNotes = gap.riskNotes;
    if (gap.dataCleanupPlan) item.dataCleanupPlan = gap.dataCleanupPlan;
    return item;
  });
  const priority = newGaps.reduce<Priority>((current, gap) => {
    const next = SEVERITY_TO_PRIORITY[gap.severity] ?? "P2";
    return priorityRank(next) < priorityRank(current) ? next : current;
  }, "P3");
  const nextRound = input.round + 1;
  const request: RetestRequest = {
    schemaVersion: 1,
    requestId: `RETEST-${padNumber(nextRound)}`,
    round: nextRound,
    reason: `质量判断发现 ${newGaps.length} 项可补测覆盖缺口：${newGaps
      .slice(0, 3)
      .map((gap) => gap.missingScenario)
      .join("；")}${newGaps.length > 3 ? " 等" : ""}`,
    gaps,
    requiredAction: "test_design",
    priority
  };
  return { retestRequested: true, request, budgetExhausted: false };
}

function priorityRank(priority: Priority): number {
  switch (priority) {
    case "P0":
      return 0;
    case "P1":
      return 1;
    case "P2":
      return 2;
    default:
      return 3;
  }
}
