import type { RetestRequest, TestDesignAgentInput } from "../agents/test-design/types.js";
import type { QualityAssessment } from "../agents/quality-assessment/types.js";
import type { StageState, WorkflowState } from "./types.js";
import { resetStagesForRetest } from "./workflow.js";

export interface RetestDecision {
  retest: boolean;
  nextRound: number;
  reason: string;
  budgetExhausted: boolean;
}

/**
 * Decides whether QUALITY_ASSESSMENT's retest request should route back to
 * TEST_DESIGN. The round budget is enforced both by the quality agent
 * (maxRounds) and here defensively.
 */
export function decideRetest(input: {
  round: number;
  retestRounds: number;
  maxRetestRounds: number;
  retestRequested: boolean;
  retestRequestRef?: string;
}): RetestDecision {
  const nextRound = input.round + 1;
  if (!input.retestRequested || !input.retestRequestRef) {
    return { retest: false, nextRound, reason: "质量判断未请求补测", budgetExhausted: false };
  }
  if (input.retestRounds >= input.maxRetestRounds) {
    return {
      retest: false,
      nextRound,
      reason: `补测轮次预算已用尽（maxRetestRounds=${input.maxRetestRounds}），停止补测并输出剩余缺口`,
      budgetExhausted: true
    };
  }
  return {
    retest: true,
    nextRound,
    reason: `质量判断发现可补测的覆盖缺口，路由回测试设计（第 ${nextRound} 轮）`,
    budgetExhausted: false
  };
}

export function applyRetestTransition(
  state: WorkflowState,
  input: {
    round: number;
    request: RetestRequest | undefined;
    requestRef: string | undefined;
    assessment: QualityAssessment | undefined;
    nowIso: string;
    reason: string;
  }
): void {
  const previousRound = input.round;
  state.retestRounds = input.round;
  state.retestHistory.push({
    round: previousRound + 1,
    fromRound: previousRound,
    requestId: input.request?.requestId ?? `RETEST-${String(previousRound + 1).padStart(3, "0")}`,
    reason: input.request?.reason ?? input.reason,
    priority: input.request?.priority ?? null,
    gaps: (input.request?.gaps ?? []).map((gap) => ({
      featureId: gap.featureId,
      category: gap.category,
      missingScenario: gap.missingScenario,
      priority: gap.priority ?? null
    })),
    requestRef: input.requestRef ?? null,
    qualityRef: state.stages.find((stage) => stage.stage === "QUALITY_ASSESSMENT")?.artifacts[0] ?? null,
    defects: input.assessment?.defects.length ?? null,
    createdAt: input.nowIso,
    decision: input.reason
  });
  state.stages = resetStagesForRetest(state.stages);
  state.currentStage = "TEST_DESIGN";
}

export function buildRetestDesignInput(input: {
  requirementsFile: string;
  explorationFile: string;
  retestRequestFile?: string;
  previousScenariosFile?: string;
  previousCasesFile?: string;
  maxCases: number;
  environment?: string;
  uploadFixturePaths?: string[];
}): TestDesignAgentInput {
  const result: TestDesignAgentInput = {
    requirementsFile: input.requirementsFile,
    explorationFile: input.explorationFile,
    maxCases: input.maxCases
  };
  if (input.retestRequestFile !== undefined) result.retestRequestFile = input.retestRequestFile;
  if (input.previousScenariosFile !== undefined) result.previousScenariosFile = input.previousScenariosFile;
  if (input.previousCasesFile !== undefined) result.previousCasesFile = input.previousCasesFile;
  if (input.environment !== undefined) result.environment = input.environment;
  if (input.uploadFixturePaths !== undefined && input.uploadFixturePaths.length > 0) {
    result.uploadFixturePaths = input.uploadFixturePaths;
  }
  return result;
}

export function activeRound(state: WorkflowState): number {
  return state.retestRounds + 1;
}

export function roundStageSummary(stage: StageState): Record<string, unknown> {
  return {
    stage: stage.stage,
    status: stage.status,
    attempts: stage.attempts,
    ...(stage.summary !== undefined ? { summary: stage.summary } : {}),
    ...(stage.startedAt !== undefined ? { startedAt: stage.startedAt } : {}),
    ...(stage.finishedAt !== undefined ? { finishedAt: stage.finishedAt } : {}),
    artifacts: [...stage.artifacts]
  };
}
