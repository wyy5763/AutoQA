import {
  DEFAULT_THRESHOLDS,
  TYPE_LABELS,
  maxSimilarityToParts,
  normalizeFeatures,
  normalizeLabel,
  similarity,
  isNoiseFeature
} from "./matching.js";
import { DEFAULT_SEMANTIC_THRESHOLD, normalizeSemanticSuggestion } from "./semantic.js";
import type {
  AnalyzeCoverageInput,
  CaseMatchSource,
  CoverageCase,
  CoverageCaseMatch,
  CoverageExecutionDenominator,
  CoverageExecutionOutcome,
  CoverageExecutionStrategy,
  CoverageFeatureResult,
  CoverageIntegrity,
  CoverageIntegrityIssue,
  CoverageMatchedFeature,
  CoverageOptions,
  CoveragePassDenominator,
  CoveragePassStrategy,
  CoveragePolicy,
  CoverageReport,
  CoverageRequirement,
  CoverageRequirementMatch,
  CoverageRisk,
  CoverageSemanticSummary,
  CoverageStatus,
  CoverageThresholds,
  FeatureExecutionStatus,
  NormalizedFeature,
  RequirementCoverageResult,
  RequirementLinkedCase,
  SemanticReviewItem,
  SuggestedDslRisk,
  SupplementOptions,
  SupplementalCase,
  SupplementalCasesReport
} from "./types.js";

interface CaseRecord {
  id: string;
  title: string;
  priority: string;
  req: string | null;
  lastResult: string | null;
  executedAt: string | null;
  runId: string | null;
  executed: boolean;
  outcome: CoverageExecutionOutcome | null;
  caseParts: string[];
  stepParts: string[];
  assertionParts: string[];
  reqParts: string[];
  executionParts: string[];
}

interface RequirementRecord {
  id: string;
  title: string;
  source: string;
  note: string;
  cases: string[];
  missingCaseIds: string[];
  parts: string[];
}

export const DEFAULT_COVERAGE_POLICY: CoveragePolicy = {
  executionStrategy: "any",
  passStrategy: "all",
  executionDenominator: "considered",
  passDenominator: "considered"
};

export const COVERAGE_EXECUTION_STRATEGIES: readonly CoverageExecutionStrategy[] = [
  "any",
  "all",
  "majority",
  "primary"
];

export const COVERAGE_PASS_STRATEGIES: readonly CoveragePassStrategy[] = [
  "any",
  "all",
  "all-executed",
  "majority",
  "primary"
];

export const COVERAGE_EXECUTION_DENOMINATORS: readonly CoverageExecutionDenominator[] = [
  "considered",
  "mapped"
];

export const COVERAGE_PASS_DENOMINATORS: readonly CoveragePassDenominator[] = [
  "considered",
  "mapped",
  "executed"
];

export function resolveCoveragePolicy(
  input?: Partial<CoveragePolicy> | null
): CoveragePolicy {
  const executionStrategy =
    input?.executionStrategy ?? DEFAULT_COVERAGE_POLICY.executionStrategy;
  if (!COVERAGE_EXECUTION_STRATEGIES.includes(executionStrategy)) {
    throw new Error(
      `Invalid coverage policy: executionStrategy must be one of ${COVERAGE_EXECUTION_STRATEGIES.join(", ")}`
    );
  }
  const passStrategy = input?.passStrategy ?? DEFAULT_COVERAGE_POLICY.passStrategy;
  if (!COVERAGE_PASS_STRATEGIES.includes(passStrategy)) {
    throw new Error(
      `Invalid coverage policy: passStrategy must be one of ${COVERAGE_PASS_STRATEGIES.join(", ")}`
    );
  }
  const executionDenominator =
    input?.executionDenominator ?? DEFAULT_COVERAGE_POLICY.executionDenominator;
  if (!COVERAGE_EXECUTION_DENOMINATORS.includes(executionDenominator)) {
    throw new Error(
      `Invalid coverage policy: executionDenominator must be one of ${COVERAGE_EXECUTION_DENOMINATORS.join(", ")}`
    );
  }
  const passDenominator = input?.passDenominator ?? DEFAULT_COVERAGE_POLICY.passDenominator;
  if (!COVERAGE_PASS_DENOMINATORS.includes(passDenominator)) {
    throw new Error(
      `Invalid coverage policy: passDenominator must be one of ${COVERAGE_PASS_DENOMINATORS.join(", ")}`
    );
  }
  return { executionStrategy, passStrategy, executionDenominator, passDenominator };
}

export interface RiskAssessment {
  risk: CoverageRisk;
  dslRisk: SuggestedDslRisk;
  autoExecutable: boolean;
  requiresApproval: boolean;
  reason: string;
}

function requirementList(
  input: AnalyzeCoverageInput["requirements"]
): CoverageRequirement[] {
  if (!input) return [];
  return Array.isArray(input) ? input : input.requirements ?? [];
}

function caseList(input: AnalyzeCoverageInput["cases"]): CoverageCase[] {
  if (!input) return [];
  return Array.isArray(input) ? input : input.cases ?? [];
}

function nonEmpty(parts: Array<string | undefined | null>): string[] {
  return parts.filter(
    (part): part is string => typeof part === "string" && part.trim().length > 0
  );
}

export function normalizeExecutionResult(
  value: string | null | undefined
): { raw: string | null; outcome: CoverageExecutionOutcome | null } {
  if (value === null || value === undefined) return { raw: null, outcome: null };
  const raw = String(value).trim();
  if (raw.length === 0) return { raw: null, outcome: null };
  if (/^(pass|passed|passes|success|succeeded|ok|通过|成功)$/i.test(raw)) {
    return { raw, outcome: "passed" };
  }
  if (/^(fail|failed|failure|error|blocked|broken|不通过|失败|阻塞)$/i.test(raw)) {
    return { raw, outcome: "failed" };
  }
  return { raw, outcome: "unknown" };
}

interface ExecutionCandidate {
  timeMs: number | null;
  runId: string | null;
  executedAt: string | null;
  rawResult: string | null;
  index: number;
}

function parseExecutionTimestamp(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(trimmed)) return null;
  const normalized = trimmed
    .replace(/\//g, "-")
    .replace(
      /^(\d{4})-(\d{1,2})-(\d{1,2})/,
      (_match, year: string, month: string, day: string) =>
        `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`
    )
    .replace(" ", "T");
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : parsed;
}

function naturalCompare(left: string, right: string): number {
  const leftParts = left.match(/\d+|\D+/g) ?? [];
  const rightParts = right.match(/\d+|\D+/g) ?? [];
  const length = Math.min(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index] ?? "";
    const b = rightParts[index] ?? "";
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      const diff = Number(a) - Number(b);
      if (diff !== 0) return diff < 0 ? -1 : 1;
      if (a.length !== b.length) return a.length < b.length ? -1 : 1;
    } else if (a !== b) {
      return a < b ? -1 : 1;
    }
  }
  return leftParts.length - rightParts.length;
}

function isNewerCandidate(
  candidate: ExecutionCandidate,
  current: ExecutionCandidate
): boolean {
  const candidateHasTime = candidate.timeMs !== null;
  const currentHasTime = current.timeMs !== null;
  if (candidateHasTime !== currentHasTime) return candidateHasTime;
  if (
    candidateHasTime &&
    currentHasTime &&
    candidate.timeMs !== current.timeMs
  ) {
    return (candidate.timeMs ?? 0) > (current.timeMs ?? 0);
  }
  const candidateHasRun = candidate.runId !== null;
  const currentHasRun = current.runId !== null;
  if (candidateHasRun !== currentHasRun) return candidateHasRun;
  if (candidate.runId !== null && current.runId !== null) {
    const comparison = naturalCompare(candidate.runId, current.runId);
    if (comparison !== 0) return comparison > 0;
  }
  return candidate.index > current.index;
}

function selectLatestExecution(caseItem: CoverageCase): {
  raw: string | null;
  outcome: CoverageExecutionOutcome | null;
  executed: boolean;
  executedAt: string | null;
  runId: string | null;
} {
  const executions = caseItem.executions ?? [];
  const candidates: ExecutionCandidate[] = executions.map((execution, index) => ({
    timeMs:
      parseExecutionTimestamp(execution.executedAt) ??
      parseExecutionTimestamp(execution.date),
    runId:
      typeof execution.runId === "string" && execution.runId.trim().length > 0
        ? execution.runId.trim()
        : null,
    executedAt: execution.executedAt ?? execution.date ?? null,
    rawResult: execution.result ?? null,
    index
  }));
  const legacyResult = normalizeExecutionResult(caseItem.lastResult ?? null);
  if (legacyResult.raw !== null || caseItem.lastExecuted) {
    candidates.push({
      timeMs: parseExecutionTimestamp(caseItem.lastExecuted),
      runId: null,
      executedAt: caseItem.lastExecuted ?? null,
      rawResult: legacyResult.raw,
      index: -1
    });
  }
  if (candidates.length === 0) {
    return { raw: null, outcome: null, executed: false, executedAt: null, runId: null };
  }
  let selected = candidates[0] as ExecutionCandidate;
  for (const candidate of candidates.slice(1)) {
    if (isNewerCandidate(candidate, selected)) selected = candidate;
  }
  const selectedResult = normalizeExecutionResult(selected.rawResult);
  const normalized = normalizeExecutionResult(selectedResult.raw ?? legacyResult.raw);
  const executed =
    executions.length > 0 ||
    normalized.raw !== null ||
    (typeof caseItem.lastExecuted === "string" && caseItem.lastExecuted.trim().length > 0);
  return {
    raw: normalized.raw,
    outcome: executed ? normalized.outcome ?? "unknown" : null,
    executed,
    executedAt: selected.executedAt,
    runId: selected.runId
  };
}

function toCaseRecord(caseItem: CoverageCase, requirement?: RequirementRecord): CaseRecord {
  const executions = caseItem.executions ?? [];
  const latest = selectLatestExecution(caseItem);
  return {
    id: caseItem.id,
    title: caseItem.title,
    priority: caseItem.priority ?? "",
    req: caseItem.req ?? null,
    lastResult: latest.raw,
    executedAt: latest.executedAt,
    runId: latest.runId,
    executed: latest.executed,
    outcome: latest.outcome,
    caseParts: nonEmpty([caseItem.id, caseItem.title, caseItem.priority, ...(caseItem.tags ?? [])]),
    stepParts: nonEmpty(caseItem.stepTexts ?? []),
    assertionParts: nonEmpty(caseItem.assertionTexts ?? []),
    reqParts: requirement
      ? nonEmpty([requirement.id, requirement.title, requirement.source, requirement.note])
      : [],
    executionParts: executions.flatMap((execution) =>
      nonEmpty([execution.round, execution.date, execution.note, execution.result])
    )
  };
}

function makeRequirementRecord(
  requirement: CoverageRequirement,
  missingCaseIds: string[]
): RequirementRecord {
  return {
    id: requirement.id,
    title: requirement.title,
    source: requirement.source ?? "",
    note: requirement.note ?? "",
    cases: requirement.cases ?? [],
    missingCaseIds,
    parts: nonEmpty([requirement.id, requirement.title, requirement.source, requirement.note])
  };
}

function resolveThresholds(options: CoverageOptions): CoverageThresholds {
  return {
    covered: options.coveredThreshold ?? DEFAULT_THRESHOLDS.covered,
    mapped: options.mappedThreshold ?? DEFAULT_THRESHOLDS.mapped,
    ambiguous: options.ambiguousThreshold ?? DEFAULT_THRESHOLDS.ambiguous,
    requirement: options.requirementThreshold ?? DEFAULT_THRESHOLDS.requirement
  };
}

function percent(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Number(((numerator / denominator) * 100).toFixed(1));
}

function buildRecommendations(input: {
  gaps: CoverageFeatureResult[];
  ambiguities: CoverageFeatureResult[];
  requirementResults: RequirementCoverageResult[];
  allFeatures: NormalizedFeature[];
  featureMapPath: string | null;
  integrity: CoverageIntegrity;
  policy: CoveragePolicy;
  notExecutedFeatures: number;
  failedFeatures: number;
  executedFeatures: number;
  passedFeatures: number;
  executionDenominatorCount: number;
  passDenominatorCount: number;
  executionRate: number;
  passRate: number;
  semanticReviewCount: number;
}): string[] {
  const recommendations: string[] = [];
  const {
    gaps,
    ambiguities,
    requirementResults,
    allFeatures,
    featureMapPath,
    integrity,
    policy,
    notExecutedFeatures,
    failedFeatures,
    executedFeatures,
    passedFeatures,
    executionDenominatorCount,
    passDenominatorCount,
    executionRate,
    passRate,
    semanticReviewCount
  } = input;
  if (integrity.issueCount > 0) {
    recommendations.push(
      `数据完整性存在 ${integrity.issueCount} 个问题（重复 ID、孤立用例关联或缺失需求关联），请先修复后再评估覆盖率，避免覆盖率虚高。`
    );
  }
  if (allFeatures.length === 0) {
    recommendations.push(
      "功能地图为空：先运行 autoqa explore 生成 feature-map.json，或提供已登录采集的页面基线。"
    );
  }
  if (gaps.length > 0) {
    recommendations.push(
      `发现 ${gaps.length} 个页面功能缺少可靠用例映射，可运行 autoqa supplement 生成候选补测用例。`
    );
  }
  if (ambiguities.length > 0) {
    recommendations.push(
      `有 ${ambiguities.length} 个弱匹配项，建议人工确认是否合并现有用例或新增独立用例。`
    );
  }
  const withoutCases = requirementResults.filter((requirement) => requirement.withoutCases);
  if (withoutCases.length > 0) {
    recommendations.push(
      `需求 ${withoutCases.map((requirement) => requirement.id).join("、")} 无用例，应先补齐需求与用例映射。`
    );
  }
  const notObserved = requirementResults.filter((requirement) => requirement.notObserved);
  if (notObserved.length > 0) {
    recommendations.push(
      `需求 ${notObserved.map((requirement) => requirement.id).join("、")} 未在页面基线观测到：可能是入口折叠、权限不可见、路由未覆盖或需求为后端能力。`
    );
  }
  if (semanticReviewCount > 0) {
    recommendations.push(
      `有 ${semanticReviewCount} 条语义匹配建议待人工审核（未自动计入覆盖率），审核确认后才能标记 confirmed 重新分析。`
    );
  }
  if (notExecutedFeatures > 0) {
    recommendations.push(
      `有 ${notExecutedFeatures} 个已映射功能未满足执行策略（executionStrategy=${policy.executionStrategy}）或缺少执行记录：当前执行覆盖率 ${executionRate}%（${executedFeatures}/${executionDenominatorCount}），应补充实际执行。`
    );
  }
  if (failedFeatures > 0) {
    recommendations.push(
      `有 ${failedFeatures} 个已映射功能未满足通过策略（passStrategy=${policy.passStrategy}）或最近执行未通过：当前测试通过覆盖率 ${passRate}%（${passedFeatures}/${passDenominatorCount}），请优先处理失败用例。`
    );
  }
  if (featureMapPath && allFeatures.length === 0) {
    recommendations.push("建议扩大 --max-pages/--max-depth 或启用 --expand-menus 后重新采集功能地图。");
  }
  return recommendations;
}

function buildIntegrity(
  rawRequirements: CoverageRequirement[],
  rawCases: CoverageCase[]
): {
  integrity: CoverageIntegrity;
  uniqueRequirements: CoverageRequirement[];
  uniqueCases: CoverageCase[];
  missingByRequirement: Map<string, string[]>;
} {
  const issues: CoverageIntegrityIssue[] = [];
  const duplicateRequirementIds: string[] = [];
  const duplicateCaseIds: string[] = [];
  const uniqueRequirements: CoverageRequirement[] = [];
  const requirementIndexById = new Map<string, number>();
  const seenRequirementIds = new Set<string>();
  rawRequirements.forEach((requirement, index) => {
    if (seenRequirementIds.has(requirement.id)) {
      if (!duplicateRequirementIds.includes(requirement.id)) {
        duplicateRequirementIds.push(requirement.id);
        issues.push({
          code: "DUPLICATE_REQUIREMENT_ID",
          severity: "warning",
          message: `需求 ID 重复：${requirement.id}（第 ${index + 1} 条已忽略）`,
          requirementId: requirement.id,
          path: `requirements[${index}].id`
        });
      }
      return;
    }
    seenRequirementIds.add(requirement.id);
    requirementIndexById.set(requirement.id, index);
    uniqueRequirements.push(requirement);
  });

  const uniqueCases: CoverageCase[] = [];
  const caseIndexById = new Map<string, number>();
  const seenCaseIds = new Set<string>();
  rawCases.forEach((caseItem, index) => {
    if (seenCaseIds.has(caseItem.id)) {
      if (!duplicateCaseIds.includes(caseItem.id)) {
        duplicateCaseIds.push(caseItem.id);
        issues.push({
          code: "DUPLICATE_CASE_ID",
          severity: "warning",
          message: `用例 ID 重复：${caseItem.id}（第 ${index + 1} 条已忽略）`,
          caseId: caseItem.id,
          path: `cases[${index}].id`
        });
      }
      return;
    }
    seenCaseIds.add(caseItem.id);
    caseIndexById.set(caseItem.id, index);
    uniqueCases.push(caseItem);
  });

  const caseIdSet = new Set(uniqueCases.map((caseItem) => caseItem.id));
  const requirementIdSet = new Set(uniqueRequirements.map((requirement) => requirement.id));
  const orphanCaseIds: string[] = [];
  const missingRequirementIds: string[] = [];
  const requirementsWithMissingCases: Array<{
    requirementId: string;
    missingCaseIds: string[];
  }> = [];
  const missingByRequirement = new Map<string, string[]>();

  for (const requirement of uniqueRequirements) {
    const missing: string[] = [];
    const index = requirementIndexById.get(requirement.id) ?? 0;
    for (const caseId of requirement.cases ?? []) {
      if (caseIdSet.has(caseId)) continue;
      missing.push(caseId);
      if (!orphanCaseIds.includes(caseId)) orphanCaseIds.push(caseId);
      issues.push({
        code: "ORPHAN_REQUIREMENT_CASE",
        severity: "error",
        message: `需求 ${requirement.id} 关联了不存在的用例 ${caseId}`,
        requirementId: requirement.id,
        caseId,
        path: `requirements[${index}].cases`
      });
    }
    if (missing.length > 0) {
      missingByRequirement.set(requirement.id, missing);
      requirementsWithMissingCases.push({
        requirementId: requirement.id,
        missingCaseIds: missing
      });
    }
  }

  for (const caseItem of uniqueCases) {
    if (typeof caseItem.req !== "string" || caseItem.req.length === 0) continue;
    if (requirementIdSet.has(caseItem.req)) continue;
    if (!missingRequirementIds.includes(caseItem.req)) {
      missingRequirementIds.push(caseItem.req);
    }
    const index = caseIndexById.get(caseItem.id) ?? 0;
    issues.push({
      code: "MISSING_REQUIREMENT",
      severity: "error",
      message: `用例 ${caseItem.id} 关联了不存在的需求 ${caseItem.req}`,
      requirementId: caseItem.req,
      caseId: caseItem.id,
      path: `cases[${index}].req`
    });
  }

  const integrity: CoverageIntegrity = {
    valid: issues.length === 0,
    issueCount: issues.length,
    issues,
    duplicateRequirementIds,
    duplicateCaseIds,
    missingRequirementIds,
    orphanCaseIds,
    requirementsWithMissingCases
  };
  return { integrity, uniqueRequirements, uniqueCases, missingByRequirement };
}

function toCaseMatch(
  record: CaseRecord,
  score: number,
  matchSource: CaseMatchSource
): CoverageCaseMatch {
  return {
    id: record.id,
    title: record.title,
    score: Number(score.toFixed(3)),
    lastResult: record.lastResult,
    req: record.req,
    matchSource,
    executed: record.executed,
    outcome: record.outcome,
    executedAt: record.executedAt,
    runId: record.runId
  };
}

function evaluateCaseMatch(
  feature: NormalizedFeature,
  record: CaseRecord,
  aliases: Record<string, string[] | string>
): { score: number; matchSource: CaseMatchSource } {
  let score = maxSimilarityToParts(feature.label, record.caseParts, aliases);
  let matchSource: CaseMatchSource = "case";
  const consider = (value: number, source: CaseMatchSource): void => {
    if (value > score + 1e-9) {
      score = value;
      matchSource = source;
    }
  };
  consider(maxSimilarityToParts(feature.label, record.stepParts, aliases) * 0.95, "steps");
  consider(maxSimilarityToParts(feature.label, record.assertionParts, aliases) * 0.9, "assertions");
  consider(maxSimilarityToParts(feature.label, record.reqParts, aliases) * 0.82, "requirement");
  consider(maxSimilarityToParts(feature.label, record.executionParts, aliases) * 0.78, "execution");
  return { score, matchSource };
}

function matchSourceLabel(source: CaseMatchSource): string {
  switch (source) {
    case "steps":
      return "用例步骤";
    case "assertions":
      return "用例断言";
    case "requirement":
      return "关联需求文本";
    case "execution":
      return "执行备注";
    case "semantic":
      return "语义映射";
    default:
      return "用例文本";
  }
}

function applySemanticPass(input: {
  suggestions: CoverageOptions["semanticSuggestions"];
  semanticThreshold: number;
  featureResults: CoverageFeatureResult[];
  cases: CaseRecord[];
}): CoverageSemanticSummary {
  const suggestions = input.suggestions ?? [];
  const semantic: CoverageSemanticSummary = {
    suggestionCount: suggestions.length,
    acceptedCount: 0,
    reviewCount: 0,
    rejectedCount: 0,
    accepted: [],
    reviewQueue: [],
    rejected: []
  };
  const featureResultById = new Map(input.featureResults.map((feature) => [feature.id, feature]));
  const caseRecordById = new Map(input.cases.map((record) => [record.id, record]));

  for (const rawSuggestion of suggestions) {
    const suggestion = normalizeSemanticSuggestion(rawSuggestion);
    if (!suggestion) {
      const fallback = rawSuggestion as unknown as Record<string, unknown> | null;
      semantic.rejectedCount += 1;
      semantic.rejected.push({
        featureId: typeof fallback?.featureId === "string" ? fallback.featureId : "",
        featureLabel: "",
        featureStatus: null,
        caseId: typeof fallback?.caseId === "string" ? fallback.caseId : "",
        caseTitle: null,
        confidence: 0,
        reason: "语义匹配建议格式无效或置信度不在 0-1 范围内",
        decision: "rejected",
        priority: "low"
      });
      continue;
    }
    const feature = featureResultById.get(suggestion.featureId);
    const caseRecord = caseRecordById.get(suggestion.caseId);
    if (!feature) {
      semantic.rejectedCount += 1;
      semantic.rejected.push({
        featureId: suggestion.featureId,
        featureLabel: "(未找到功能)",
        featureStatus: null,
        caseId: suggestion.caseId,
        caseTitle: caseRecord?.title ?? null,
        confidence: suggestion.confidence,
        reason: `功能 ${suggestion.featureId} 不在当前考虑的基线功能中`,
        decision: "rejected",
        priority: "low"
      });
      continue;
    }
    if (!caseRecord) {
      semantic.rejectedCount += 1;
      semantic.rejected.push({
        featureId: suggestion.featureId,
        featureLabel: feature.label,
        featureStatus: feature.status,
        caseId: suggestion.caseId,
        caseTitle: null,
        confidence: suggestion.confidence,
        reason: `用例 ${suggestion.caseId} 不存在，无法建立映射`,
        decision: "rejected",
        priority: "low"
      });
      continue;
    }

    if (suggestion.confirmed === true) {
      semantic.acceptedCount += 1;
      semantic.accepted.push({
        featureId: feature.id,
        featureLabel: feature.label,
        caseId: caseRecord.id,
        caseTitle: caseRecord.title,
        confidence: suggestion.confidence,
        reason: suggestion.reason ?? "人工确认语义映射",
        source: suggestion.source ?? "semantic"
      });
      const semanticMatch = toCaseMatch(caseRecord, suggestion.confidence, "semantic");
      if (feature.status !== "COVERED") {
        feature.status = "MAPPED";
        feature.reason = `人工确认语义映射到用例 ${caseRecord.id}（置信度 ${suggestion.confidence.toFixed(2)}）`;
        feature.bestCase = semanticMatch;
      }
      feature.caseMatches = [
        semanticMatch,
        ...feature.caseMatches.filter((match) => match.id !== caseRecord.id)
      ].slice(0, 5);
      continue;
    }

    const reviewItem: SemanticReviewItem = {
      featureId: feature.id,
      featureLabel: feature.label,
      featureStatus: feature.status,
      caseId: caseRecord.id,
      caseTitle: caseRecord.title,
      confidence: suggestion.confidence,
      reason: suggestion.reason ?? "语义匹配建议待人工确认",
      decision: "review",
      priority: suggestion.confidence >= input.semanticThreshold ? "high" : "low"
    };
    semantic.reviewCount += 1;
    semantic.reviewQueue.push(reviewItem);
  }
  return semantic;
}

function applyExecutionEvaluation(input: {
  featureResults: CoverageFeatureResult[];
  cases: CaseRecord[];
  thresholds: CoverageThresholds;
  policy: CoveragePolicy;
  requirementOrder: string[];
  requirementScoresByFeature: Map<string, Map<string, number>>;
}): void {
  const {
    featureResults,
    cases,
    thresholds,
    policy,
    requirementOrder,
    requirementScoresByFeature
  } = input;
  const caseRecordById = new Map(cases.map((record) => [record.id, record]));
  for (const feature of featureResults) {
    const mapped = feature.status === "COVERED" || feature.status === "MAPPED";
    const matchedIds: string[] = [];
    if (mapped) {
      const matchedSet = new Set<string>();
      const addCaseId = (caseId: string): void => {
        if (matchedSet.has(caseId) || !caseRecordById.has(caseId)) return;
        matchedSet.add(caseId);
        matchedIds.push(caseId);
      };
      if (feature.bestCase) addCaseId(feature.bestCase.id);
      for (const match of feature.caseMatches) {
        if (match.score >= thresholds.mapped || match.matchSource === "semantic") {
          addCaseId(match.id);
        }
      }
    }
    feature.matchedCaseIds = matchedIds;

    const directRequirementScores = requirementScoresByFeature.get(feature.id);
    feature.matchedRequirementIds = requirementOrder.filter((requirementId) => {
      const score = directRequirementScores?.get(requirementId) ?? 0;
      if (score >= thresholds.requirement) return true;
      return matchedIds.some((caseId) => caseRecordById.get(caseId)?.req === requirementId);
    });

    feature.executionSummary = {
      linkedCases: 0,
      executedCases: 0,
      passedCases: 0,
      failedCases: 0,
      unknownCases: 0,
      notExecutedCases: 0,
      executionStrategy: policy.executionStrategy,
      passStrategy: policy.passStrategy
    };
    const resetNotMapped = (): void => {
      feature.executed = false;
      feature.passed = false;
      feature.executionStatus = "not-mapped";
      feature.executionResult = null;
      feature.executionAt = null;
    };
    if (!mapped || matchedIds.length === 0) {
      resetNotMapped();
      continue;
    }

    const records: CaseRecord[] = [];
    for (const caseId of matchedIds) {
      const record = caseRecordById.get(caseId);
      if (record) records.push(record);
    }
    const primary =
      records.find((record) => record.id === feature.bestCase?.id) ?? records[0];
    if (!primary) {
      resetNotMapped();
      continue;
    }

    const linkedCases = records.length;
    const executedRecords = records.filter((record) => record.executed);
    const passedCases = executedRecords.filter((record) => record.outcome === "passed").length;
    const failedCases = executedRecords.filter((record) => record.outcome === "failed").length;
    const unknownCases = executedRecords.filter((record) => record.outcome === "unknown").length;
    const executedCases = executedRecords.length;
    const notExecutedCases = linkedCases - executedCases;

    let executed: boolean;
    switch (policy.executionStrategy) {
      case "all":
        executed = executedCases === linkedCases;
        break;
      case "majority":
        executed = executedCases * 2 > linkedCases;
        break;
      case "primary":
        executed = primary.executed;
        break;
      case "any":
      default:
        executed = executedCases > 0;
        break;
    }

    let passSatisfied: boolean;
    switch (policy.passStrategy) {
      case "any":
        passSatisfied = passedCases > 0;
        break;
      case "all-executed":
        passSatisfied = executedCases > 0 && failedCases === 0 && unknownCases === 0;
        break;
      case "majority":
        passSatisfied = passedCases * 2 > linkedCases;
        break;
      case "primary":
        passSatisfied = primary.executed && primary.outcome === "passed";
        break;
      case "all":
      default:
        passSatisfied = executedCases === linkedCases && passedCases === linkedCases;
        break;
    }
    const passed = executed && passSatisfied;

    let executionStatus: FeatureExecutionStatus;
    if (!executed) {
      executionStatus = executedCases > 0 ? "partial" : "not-executed";
    } else if (passed) {
      executionStatus = "passed";
    } else if (failedCases > 0) {
      executionStatus = "failed";
    } else if (unknownCases > 0) {
      executionStatus = "unknown";
    } else if (notExecutedCases > 0) {
      executionStatus = "partial";
    } else {
      executionStatus = "failed";
    }

    const executedAtValues = records
      .map((record) => record.executedAt)
      .filter((value): value is string => typeof value === "string" && value.length > 0);
    const timedValues = executedAtValues
      .map((value) => ({
        value,
        time: parseExecutionTimestamp(value) ?? Number.NEGATIVE_INFINITY
      }))
      .filter((item) => Number.isFinite(item.time))
      .sort((a, b) => b.time - a.time);
    const executionAt =
      timedValues[0]?.value ?? primary.executedAt ?? executedAtValues[0] ?? null;
    const resultRecord =
      primary.lastResult !== null
        ? primary
        : records.find((record) => record.lastResult !== null) ?? primary;

    feature.executed = executed;
    feature.passed = passed;
    feature.executionStatus = executionStatus;
    feature.executionResult = resultRecord.lastResult;
    feature.executionAt = executionAt;
    feature.executionSummary = {
      linkedCases,
      executedCases,
      passedCases,
      failedCases,
      unknownCases,
      notExecutedCases,
      executionStrategy: policy.executionStrategy,
      passStrategy: policy.passStrategy
    };
  }
}

export function analyzeCoverageGap(input: AnalyzeCoverageInput): CoverageReport {
  const options = input.options ?? {};
  const thresholds = resolveThresholds(options);
  const policy = resolveCoveragePolicy(options.policy);
  const aliases = options.aliases ?? {};
  const excludePatterns = options.excludePatterns ?? [];
  const includeNoise = options.includeNoise ?? false;

  const allFeatures = normalizeFeatures(input.featureMap);
  const considered = includeNoise
    ? allFeatures
    : allFeatures.filter((feature) => !isNoiseFeature(feature, { excludePatterns }));

  const rawRequirements = requirementList(input.requirements);
  const rawCases = caseList(input.cases);
  const { integrity, uniqueRequirements, uniqueCases, missingByRequirement } = buildIntegrity(
    rawRequirements,
    rawCases
  );
  const caseIdSet = new Set(uniqueCases.map((caseItem) => caseItem.id));

  // Merge requirement links from both sides: requirement.cases and case.req.
  // Only case ids that actually exist in the case library count as linked cases.
  const caseIdsByRequirement = new Map<string, string[]>();
  for (const caseItem of uniqueCases) {
    if (!caseItem.req) continue;
    const list = caseIdsByRequirement.get(caseItem.req) ?? [];
    list.push(caseItem.id);
    caseIdsByRequirement.set(caseItem.req, list);
  }
  const mergedRequirements: CoverageRequirement[] = uniqueRequirements.map((requirement) => {
    const declaredExisting = (requirement.cases ?? []).filter((caseId) => caseIdSet.has(caseId));
    const linked = new Set([
      ...declaredExisting,
      ...(caseIdsByRequirement.get(requirement.id) ?? [])
    ]);
    return { ...requirement, cases: Array.from(linked) };
  });

  const requirementRecords: RequirementRecord[] = mergedRequirements.map((requirement) =>
    makeRequirementRecord(requirement, missingByRequirement.get(requirement.id) ?? [])
  );
  const requirementById = new Map(requirementRecords.map((record) => [record.id, record]));
  const cases: CaseRecord[] = uniqueCases.map((caseItem) =>
    toCaseRecord(caseItem, caseItem.req ? requirementById.get(caseItem.req) : undefined)
  );
  const requirements = requirementRecords;

  const requirementScoresByFeature = new Map<string, Map<string, number>>();
  const requirementBestScores = new Map<string, number>();
  const requirementOrder = requirements.map((requirement) => requirement.id);
  const featureResults: CoverageFeatureResult[] = [];

  for (const feature of considered) {
    const caseMatches: CoverageCaseMatch[] = cases
      .map((caseRecord) => {
        const { score, matchSource } = evaluateCaseMatch(feature, caseRecord, aliases);
        return toCaseMatch(caseRecord, score, matchSource);
      })
      .filter((match) => match.score >= thresholds.ambiguous)
      .sort((a, b) => b.score - a.score);

    const allRequirementMatches: CoverageRequirementMatch[] = requirements.map((requirement) => {
      let score = maxSimilarityToParts(feature.label, requirement.parts, aliases);
      const boosted = caseMatches.some(
        (match) =>
          (requirement.cases ?? []).includes(match.id) && match.score >= thresholds.mapped
      );
      if (boosted) score = Math.min(1, score + 0.14);
      return {
        id: requirement.id,
        title: requirement.title,
        score: Number(score.toFixed(3)),
        caseCount: (requirement.cases ?? []).length
      };
    });
    requirementScoresByFeature.set(
      feature.id,
      new Map(allRequirementMatches.map((match) => [match.id, match.score]))
    );
    for (const match of allRequirementMatches) {
      requirementBestScores.set(
        match.id,
        Math.max(requirementBestScores.get(match.id) ?? 0, match.score)
      );
    }
    const reqMatches = allRequirementMatches
      .filter((match) => match.score >= thresholds.ambiguous)
      .sort((a, b) => b.score - a.score);

    const bestCase = caseMatches[0] ?? null;
    const bestRequirement = reqMatches[0] ?? null;
    let status: CoverageStatus;
    let reason: string;
    if (bestCase && bestCase.score >= thresholds.covered) {
      status = "COVERED";
      reason = `${matchSourceLabel(bestCase.matchSource)}相似度 ${bestCase.score.toFixed(2)}`;
    } else if (
      bestRequirement &&
      bestRequirement.score >= thresholds.covered &&
      bestRequirement.caseCount > 0 &&
      bestCase &&
      bestCase.score >= thresholds.mapped
    ) {
      status = "COVERED";
      reason = `关联需求 ${bestRequirement.id}，用例弱匹配 ${bestCase.score.toFixed(2)}`;
    } else if (
      bestRequirement &&
      bestRequirement.score >= thresholds.covered &&
      bestRequirement.caseCount === 0
    ) {
      status = "REQUIREMENT_WITHOUT_CASE";
      reason = `页面功能命中需求 ${bestRequirement.id}，但该需求暂无用例`;
    } else if (bestCase && bestCase.score >= thresholds.mapped) {
      status = "MAPPED";
      reason = `候选用例 ${bestCase.id}，相似度 ${bestCase.score.toFixed(2)}，需人工确认`;
    } else if (bestCase || bestRequirement) {
      status = "AMBIGUOUS";
      reason = bestCase
        ? `最接近用例 ${bestCase.id}，但相似度 ${bestCase.score.toFixed(2)} 低于门禁`
        : `最接近需求 ${bestRequirement?.id ?? "-"}，但相似度 ${(bestRequirement?.score ?? 0).toFixed(2)} 低于门禁`;
    } else {
      status = "GAP";
      reason = "未找到可匹配的已有需求或用例";
    }

    featureResults.push({
      id: feature.id,
      label: feature.label,
      type: feature.type,
      route: feature.route,
      selector: feature.selector,
      href: feature.href,
      method: feature.method,
      status,
      reason,
      bestCase,
      bestRequirement,
      caseMatches: caseMatches.slice(0, 5),
      requirementMatches: reqMatches.slice(0, 5),
      source: feature.source,
      matchedCaseIds: [],
      matchedRequirementIds: [],
      executed: false,
      passed: false,
      executionStatus: "not-mapped",
      executionResult: null,
      executionAt: null,
      executionSummary: {
        linkedCases: 0,
        executedCases: 0,
        passedCases: 0,
        failedCases: 0,
        unknownCases: 0,
        notExecutedCases: 0,
        executionStrategy: policy.executionStrategy,
        passStrategy: policy.passStrategy
      }
    });
  }

  const semantic = applySemanticPass({
    suggestions: options.semanticSuggestions,
    semanticThreshold: options.semanticThreshold ?? DEFAULT_SEMANTIC_THRESHOLD,
    featureResults,
    cases
  });
  applyExecutionEvaluation({
    featureResults,
    cases,
    thresholds,
    policy,
    requirementOrder,
    requirementScoresByFeature
  });

  const gapStatuses = new Set<CoverageStatus>(["GAP", "REQUIREMENT_WITHOUT_CASE"]);
  const gaps = featureResults.filter((feature) => gapStatuses.has(feature.status));
  const ambiguities = featureResults.filter(
    (feature) => feature.status === "AMBIGUOUS" || feature.status === "MAPPED"
  );

  const caseRecordById = new Map(cases.map((record) => [record.id, record]));
  const requirementResults: RequirementCoverageResult[] = requirements.map((requirement) => {
    const linkedCaseIds = requirement.cases ?? [];
    const linkedCases: RequirementLinkedCase[] = [];
    for (const caseId of linkedCaseIds) {
      const record = caseRecordById.get(caseId);
      if (!record) continue;
      linkedCases.push({
        id: record.id,
        title: record.title,
        executed: record.executed,
        outcome: record.outcome,
        passed: record.executed && record.outcome === "passed",
        lastResult: record.lastResult,
        executedAt: record.executedAt
      });
    }
    const matchedFeatures: CoverageMatchedFeature[] = [];
    for (const feature of featureResults) {
      if (!feature.matchedRequirementIds.includes(requirement.id)) continue;
      const score = requirementScoresByFeature.get(feature.id)?.get(requirement.id) ?? 0;
      matchedFeatures.push({
        id: feature.id,
        label: feature.label,
        score: Number(score.toFixed(3))
      });
    }
    matchedFeatures.sort((a, b) => b.score - a.score);
    const caseCount = linkedCaseIds.length;
    const withoutCases = caseCount === 0;
    const observedInBaseline = matchedFeatures.length > 0;
    const notObserved = !withoutCases && !observedInBaseline;
    return {
      id: requirement.id,
      title: requirement.title,
      source: requirement.source ?? "",
      caseCount,
      missingCaseIds: requirement.missingCaseIds,
      withoutCases,
      observedInBaseline,
      notObserved,
      bestPageFeatureScore: Number((requirementBestScores.get(requirement.id) ?? 0).toFixed(3)),
      matchedFeatures: matchedFeatures.slice(0, 5),
      linkedCases
    };
  });

  const covered = featureResults.filter((feature) => feature.status === "COVERED").length;
  const mapped = featureResults.filter((feature) => feature.status === "MAPPED").length;
  const ambiguous = featureResults.filter((feature) => feature.status === "AMBIGUOUS").length;
  const requirementWithoutCase = featureResults.filter(
    (feature) => feature.status === "REQUIREMENT_WITHOUT_CASE"
  ).length;
  const gap = featureResults.filter((feature) => feature.status === "GAP").length;
  const mappedFeatures = covered + mapped;
  const executedFeatures = featureResults.filter((feature) => feature.executed).length;
  const passedFeatures = featureResults.filter((feature) => feature.passed).length;
  const failedFeatures = featureResults.filter(
    (feature) => feature.executionStatus === "failed"
  ).length;
  const notExecutedFeatures = featureResults.filter(
    (feature) => feature.executionStatus !== "not-mapped" && !feature.executed
  ).length;
  const mappingRate = percent(covered + mapped, considered.length);
  const strictMappingRate = percent(covered, considered.length);
  const executionDenominatorCount =
    policy.executionDenominator === "mapped" ? mappedFeatures : considered.length;
  const passDenominatorCount =
    policy.passDenominator === "executed"
      ? executedFeatures
      : policy.passDenominator === "mapped"
        ? mappedFeatures
        : considered.length;
  const executionRate = percent(executedFeatures, executionDenominatorCount);
  const passRate = percent(passedFeatures, passDenominatorCount);

  const generatedAt = (options.now ?? (() => new Date()))().toISOString();
  return {
    schemaVersion: 1,
    engine: "autoqa",
    generatedAt,
    project: options.project ?? input.featureMap.project ?? "",
    env: options.env ?? input.featureMap.env ?? "",
    sources: {
      featureMap: options.featureMapPath ?? null,
      requirements: options.requirementsPath ?? null,
      cases: options.casePaths ?? []
    },
    thresholds,
    policy,
    summary: {
      totalBaselineFeatures: allFeatures.length,
      consideredFeatures: considered.length,
      covered,
      mapped,
      ambiguous,
      requirementWithoutCase,
      gaps: gaps.length,
      coverageRate: mappingRate,
      strictCoverageRate: strictMappingRate,
      mappingRate,
      strictMappingRate,
      executedFeatures,
      notExecutedFeatures,
      failedFeatures,
      passedFeatures,
      executionRate,
      passRate,
      requirementCount: requirements.length,
      requirementsWithoutCases: requirementResults.filter((item) => item.withoutCases).length,
      requirementsNotObserved: requirementResults.filter((item) => item.notObserved).length,
      integrityIssues: integrity.issueCount,
      semanticReviewCount: semantic.reviewQueue.length,
      semanticAcceptedCount: semantic.accepted.length
    },
    features: featureResults,
    gaps,
    ambiguities,
    requirements: requirementResults,
    integrity,
    semantic,
    recommendations: buildRecommendations({
      gaps,
      ambiguities,
      requirementResults,
      allFeatures,
      featureMapPath: options.featureMapPath ?? null,
      integrity,
      policy,
      notExecutedFeatures,
      failedFeatures,
      executedFeatures,
      passedFeatures,
      executionDenominatorCount,
      passDenominatorCount,
      executionRate,
      passRate,
      semanticReviewCount: semantic.reviewQueue.length
    }),
    existingCaseIds: cases.map((caseRecord) => caseRecord.id)
  };
}

function padNumber(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function nextIdGenerator(prefix: string, existingIds: string[]): () => string {
  const used = new Set(existingIds);
  let counter = 1;
  return () => {
    let id: string;
    do {
      id = `${prefix}-${padNumber(counter, 3)}`;
      counter += 1;
    } while (used.has(id));
    used.add(id);
    return id;
  };
}

function inferPriority(feature: CoverageFeatureResult): "P0" | "P1" | "P2" | "P3" {
  if (["upload", "download", "api"].includes(feature.type)) return "P1";
  if (["menu", "tab", "button"].includes(feature.type)) return "P1";
  if (feature.type === "input") return "P2";
  return "P2";
}

const HIGH_WRITE_PATTERN =
  /(删除|移除|清空|下架|取消|注销|作废|撤销|delete|destroy|drop|purge|remove|reset)/i;
const WRITE_PATTERN =
  /(提交|审批|审核|发布|保存|新增|新建|添加|编辑|修改|更新|导入|上传|创建|启用|禁用|停用|绑定|解绑|授权|收回|submit|approve|review|publish|save|create|update|add|edit|import|upload|enable|disable|bind|unbind)/i;
const UNKNOWN_ACTION_PATTERN =
  /(确认|执行|同步|发送|处理|操作|运行|开始|完成|confirm|execute|sync|send|process|run|start)/i;
const READ_ONLY_PATTERN =
  /(查询|搜索|检索|筛选|过滤|查看|详情|预览|导出|下载|刷新|加载|展开|折叠|切换|进入|跳转|返回|打开|search|query|filter|view|detail|preview|export|download|refresh|reload|expand|collapse|switch|open|goto)/i;

function toDslRisk(risk: CoverageRisk): SuggestedDslRisk {
  if (risk === "read-only") return "safe";
  if (risk === "high-write") return "destructive";
  return "caution";
}

function extractHttpMethod(feature: {
  label?: string;
  type?: string;
  method?: string | null;
}): string | null {
  if (typeof feature.method === "string" && feature.method.trim().length > 0) {
    return feature.method.trim().toUpperCase();
  }
  const label = feature.label ?? "";
  const match = /^\s*(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i.exec(label);
  if (match?.[1]) return match[1].toUpperCase();
  return null;
}

/**
 * Conservative risk policy for supplemental candidates:
 * - unknown operations / buttons default to `unknown` (DSL risk caution)
 * - only explicitly verified read-only operations may be auto-executable
 * - every write/high-write/unknown candidate requires human approval
 */
export function assessRisk(
  feature: Pick<CoverageFeatureResult, "label" | "type" | "route" | "href" | "method" | "selector">
): RiskAssessment {
  const make = (risk: CoverageRisk, reason: string): RiskAssessment => ({
    risk,
    dslRisk: toDslRisk(risk),
    autoExecutable: risk === "read-only",
    requiresApproval: risk !== "read-only",
    reason
  });
  const label = feature.label ?? "";
  const contextText = `${label} ${feature.route ?? ""} ${feature.href ?? ""} ${feature.selector ?? ""}`;
  if (HIGH_WRITE_PATTERN.test(contextText)) {
    return make("high-write", "匹配高危写操作关键词，可能删除/清空/取消业务数据");
  }
  if (WRITE_PATTERN.test(contextText)) {
    return make("write", "匹配写操作关键词，会变更业务数据或状态");
  }
  const method = extractHttpMethod(feature);
  if (method) {
    if (method === "DELETE") return make("high-write", "接口方法 DELETE 会删除数据");
    if (["POST", "PUT", "PATCH"].includes(method)) {
      return make("write", `接口方法 ${method} 会写入或更新数据`);
    }
    if (["GET", "HEAD", "OPTIONS"].includes(method)) {
      return make("read-only", `接口方法 ${method} 为只读查询`);
    }
    return make("unknown", `接口方法 ${method} 未识别，默认按需人工确认处理`);
  }
  if (UNKNOWN_ACTION_PATTERN.test(label)) {
    return make("unknown", "操作语义不明确（如确认/执行/同步/发送/处理），默认按需人工确认处理");
  }
  if (READ_ONLY_PATTERN.test(label)) {
    return make("read-only", "匹配明确的只读操作关键词");
  }
  switch (feature.type) {
    case "upload":
      return make("write", "上传操作会写入文件或业务数据");
    case "download":
      return make("read-only", "下载操作不会改变业务状态");
    case "menu":
    case "tab":
    case "link":
      return make("read-only", "导航/切换类控件，不直接写入业务数据");
    case "api":
      return make("unknown", "接口方法未知，默认按需人工确认处理");
    case "input":
      return make("unknown", "输入/筛选控件可能触发查询或写入，操作后果需确认");
    case "button":
      return make("unknown", "按钮语义未识别，默认按 caution 处理，不自动执行");
    default:
      return make("unknown", "控件类型与语义未识别，默认按需人工确认处理");
  }
}

function buildSupplementSteps(feature: CoverageFeatureResult, assessment: RiskAssessment): string[] {
  const route = feature.route || feature.href || "目标页面";
  const label = feature.label || "未命名控件";
  const type = feature.type;
  const steps: string[] = [];
  if (type === "menu" || type === "link") {
    steps.push(`打开 ${route}，定位菜单或链接「${label}」。预期：控件可见且未禁用。`);
    steps.push(`点击「${label}」。预期：进入对应页面/锚点，或触发预期导航；无 404、白屏和控制台错误。`);
    steps.push("检查目标页标题、列表或内容区。预期：关键业务内容已渲染。");
    steps.push("刷新页面或返回后重新进入。预期：导航状态和页面数据保持一致。");
  } else if (type === "tab") {
    steps.push(`打开 ${route}，定位页签「${label}」。预期：页签可见且当前状态明确。`);
    steps.push(`切换到「${label}」。预期：内容区随页签更新，请求或局部渲染发生，无重复报错。`);
    steps.push(`切换到其他页签后再次切回。预期：「${label}」数据恢复且筛选/选中状态符合产品规则。`);
    steps.push("刷新后重新进入。预期：页签或内容持久化状态正确。");
  } else if (type === "button") {
    steps.push(`打开 ${route}，定位按钮「${label}」。预期：按钮可见；若禁用，先确认禁用原因符合需求。`);
    if (assessment.risk === "read-only") {
      steps.push(`点击「${label}」。预期：打开面板/弹窗或刷新数据，无接口 4xx/5xx 和控制台错误。`);
    } else {
      steps.push(
        `风险判定为 ${assessment.risk}（${assessment.reason}）。执行前需人工批准：在可回退环境点击「${label}」；如出现二次确认，先执行「取消」。预期：不产生非预期写入。`
      );
      steps.push("使用可清理的独立测试数据完成一次正向操作；如产生缺陷证据则保留。预期：提交反馈、状态变化与权限规则一致。");
    }
    steps.push("刷新或重新进入页面。预期：界面状态与后台数据一致。");
    steps.push("检查操作日志/消息中心（如适用）。预期：操作留痕与通知符合需求。");
  } else if (type === "upload") {
    steps.push(`打开 ${route}，定位上传入口「${label}」。预期：入口可见且支持文件选择。`);
    steps.push("选择符合业务类型的有效文件。预期：文件进入待提交状态并有成功/进度反馈。");
    steps.push("分别尝试 .exe、.php、.jsp、.sh、.war 和 payload.php.pdf 双扩展名探针。预期：按上传安全规则拦截并给出可理解提示。");
    steps.push("提交后刷新页面/重新打开抽屉。预期：有效文件持久化，非法文件未入库。");
  } else if (type === "download") {
    steps.push(`打开 ${route}，定位下载入口「${label}」。预期：控件对当前角色可见或按权限隐藏。`);
    steps.push("登录态点击下载。预期：触发 download 事件并落盘，文件内容与列表记录一致。");
    steps.push("未登录或低权限账号访问同一下载 URL（若环境允许）。预期：鉴权拦截，不得越权下载。");
  } else if (type === "api") {
    const method = extractHttpMethod(feature) ?? "GET";
    const apiText = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i.test(label)
      ? label
      : `${method} ${label}`;
    steps.push(`使用当前合法登录态调用 ${apiText}。预期：HTTP 状态与业务状态均成功。`);
    steps.push("检查响应结构和关键字段。预期：字段、分页/统计口径与页面一致。");
    steps.push("使用无权限/其他租户账号重复调用（若测试数据允许）。预期：后端鉴权拦截，不返回越权数据。");
  } else {
    steps.push(`打开 ${route}，定位控件「${label}」。预期：控件可见。`);
    steps.push("输入边界值：空值、普通值、特殊字符、超长值（按业务选择至少 2 项）。预期：校验提示准确。");
    steps.push("触发关联查询/保存。预期：结果或持久化状态正确。");
    steps.push("刷新后复核。预期：页面与后端数据一致。");
  }
  return steps.map((step, index) => `${index + 1}. ${step.replace(/^\s*\d+[.、]\s*/, "")}`);
}

export function generateSupplementalCases(
  gapReport: CoverageReport,
  options: SupplementOptions = {}
): SupplementalCasesReport {
  const prefix = options.prefix ?? "TC-SUP";
  const threshold =
    options.requirementThreshold ??
    gapReport.thresholds?.requirement ??
    DEFAULT_THRESHOLDS.requirement;
  const sourceFeatures = [
    ...(gapReport.gaps ?? []),
    ...(options.includeAmbiguous ? gapReport.ambiguities ?? [] : [])
  ];
  const seen = new Set<string>();
  const selected: CoverageFeatureResult[] = [];
  for (const feature of sourceFeatures) {
    const key = normalizeLabel(`${feature.route}|${feature.type}|${feature.label}`);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(feature);
    if ((options.maxCases ?? 0) > 0 && selected.length >= (options.maxCases as number)) break;
  }

  const existingIds = [
    ...(gapReport.existingCaseIds ?? []),
    ...(options.existingCaseIds ?? [])
  ];
  const nextId = nextIdGenerator(prefix, existingIds);
  const cases: SupplementalCase[] = selected.map((feature) => {
    const requirementId =
      feature.bestRequirement && feature.bestRequirement.score >= threshold
        ? feature.bestRequirement.id
        : null;
    const typeLabel = TYPE_LABELS[feature.type] ?? feature.type;
    const assessment = assessRisk(feature);
    return {
      id: nextId(),
      title: `补测：${feature.label || "未命名控件"}（${typeLabel}）`,
      priority: inferPriority(feature),
      requirementId,
      status: "CANDIDATE",
      source: "feature-map-gap",
      sourceFeature: feature.id,
      sourceRoute: feature.route,
      sourceType: feature.type,
      risk: assessment.risk,
      dslRisk: assessment.dslRisk,
      autoExecutable: assessment.autoExecutable,
      requiresApproval: assessment.requiresApproval,
      riskReason: assessment.reason,
      steps: buildSupplementSteps(feature, assessment),
      lastResult: "PENDING"
    };
  });

  return {
    schemaVersion: 1,
    engine: "autoqa",
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    project: options.project ?? gapReport.project ?? "",
    sourceCoverage: options.sourceCoverage ?? null,
    cases
  };
}

export { DEFAULT_THRESHOLDS, TYPE_LABELS, normalizeLabel, similarity, isNoiseFeature };
