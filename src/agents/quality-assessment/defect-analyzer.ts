import type { FailureDiagnosis, FailureCategory } from "../../judgment/failure-classifier.js";
import type { TestCase, TestResult } from "../../core/types.js";
import { loadKnowledge, type DefectCategory as KnowledgeDefectCategory } from "../../knowledge/index.js";
import type { ExecutionCaseResultRecord } from "../test-execution/types.js";
import type { DefectCategory, DefectSeverity, QualityDefect, TestScenario } from "./types.js";

const SEVERITY_ORDER: Record<DefectSeverity, number> = { critical: 4, high: 3, medium: 2, low: 1 };

export function severityForPriority(priority: string | undefined): DefectSeverity {
  const knowledge = loadKnowledge().quality;
  return knowledge.severityByPriority[priority ?? "P2"] ?? "medium";
}

export function clampSeverity(severity: DefectSeverity, maxSeverity?: DefectSeverity): DefectSeverity {
  if (!maxSeverity) return severity;
  return SEVERITY_ORDER[severity] > SEVERITY_ORDER[maxSeverity] ? maxSeverity : severity;
}

export function httpStatusesFromResult(result: TestResult | undefined): number[] {
  if (!result) return [];
  const events = result.events ?? [];
  const primaryId = result.diagnosis?.primaryEventId;
  const primary = primaryId ? events.find((event) => event.id === primaryId) : undefined;
  if (primary && typeof primary.status === "number") return [primary.status];
  return events
    .filter((event) => event.type === "network.response" && typeof event.status === "number" && event.status >= 400)
    .map((event) => event.status as number);
}

export function defectCategoryForScenario(
  base: KnowledgeDefectCategory,
  scenario: TestScenario | undefined,
  diagnosis: FailureDiagnosis | undefined,
  result?: TestResult
): DefectCategory {
  const matrix = loadKnowledge().quality.defectClassification;
  const dimension = scenario?.dimension;
  const statuses = httpStatusesFromResult(result);
  const primaryStatus = statuses[0];
  if (diagnosis?.category === "page_error" || diagnosis?.category === "console_error") {
    return dimension === "ux" ? matrix.uxConsoleCategory : "FUNC";
  }
  if (diagnosis?.category === "http_error") {
    if (primaryStatus !== undefined && matrix.httpStatusSecurity.includes(primaryStatus)) return "SECURITY";
    if (dimension === "data_consistency") return "DATA";
    if (primaryStatus !== undefined && primaryStatus >= matrix.serverErrorMin) return matrix.serverErrorCategory;
    if (primaryStatus === 404) return matrix.notFoundCategory;
    return "FUNC";
  }
  if (diagnosis?.category === "network_failure") {
    if (dimension === "data_consistency") return "DATA";
    return matrix.networkFailureCategory;
  }
  const mapped = dimension ? matrix.dimensionCategory[dimension] : undefined;
  return mapped ?? base;
}

export function failureTitle(
  diagnosisCategory: FailureCategory,
  testCase: TestCase,
  category: DefectCategory
): string {
  const prefix = `[${category}]`;
  switch (diagnosisCategory) {
    case "assertion_failure":
      return `${prefix} 用例「${testCase.title}」断言失败`;
    case "page_error":
      return `${prefix} 用例「${testCase.title}」执行期间页面脚本报错`;
    case "console_error":
      return `${prefix} 用例「${testCase.title}」执行期间出现 console 错误`;
    case "http_error":
      return `${prefix} 用例「${testCase.title}」关联接口返回 HTTP 错误`;
    case "network_failure":
      return `${prefix} 用例「${testCase.title}」执行期间网络请求失败`;
    default:
      return `${prefix} 用例「${testCase.title}」执行失败（${diagnosisCategory}）`;
  }
}

export interface BuildDefectInput {
  defectId: string;
  testCase: TestCase;
  record: ExecutionCaseResultRecord;
  scenario?: TestScenario;
  result?: TestResult;
  diagnosisCategory: FailureCategory;
  workspaceRel: (filePath: string) => string;
}

/**
 * Builds a product defect only from deterministic failure evidence. Automation
 * faults (locator/timeout/step/unknown) are filtered before reaching here.
 */
export function buildDefectFromFailure(input: BuildDefectInput): QualityDefect {
  const knowledge = loadKnowledge().quality;
  const rule = knowledge.failureMapping[input.diagnosisCategory] ?? { target: "automation", category: "AUTOMATION" };
  const diagnosis = input.result?.diagnosis;
  const baseCategory = (rule.category === "AUTOMATION" ? "FUNC" : rule.category) as KnowledgeDefectCategory;
  const category = defectCategoryForScenario(baseCategory, input.scenario, diagnosis, input.result);
  const severity = clampSeverity(
    severityForPriority(input.testCase.priority),
    rule.maxSeverity as DefectSeverity | undefined
  );
  const failedAssertions = (input.result?.assertions ?? []).filter((assertion) => assertion.status === "failed");
  const failedMessages = failedAssertions.map((assertion) => assertion.message).filter((message) => message.length > 0);
  const indicators = diagnosis?.indicators ?? [];
  const descriptionParts: string[] = [];
  if (diagnosis?.summary) descriptionParts.push(diagnosis.summary);
  if (failedMessages.length > 0) descriptionParts.push(`失败断言：${failedMessages.join("；")}`);
  if (indicators.length > 0) descriptionParts.push(`判定指标：${indicators.join("；")}`);
  if (input.result?.error) descriptionParts.push(`执行错误：${input.result.error}`);
  if (input.record.error && !input.result?.error) descriptionParts.push(`执行错误：${input.record.error}`);
  const evidenceRefs = (input.result?.evidence ?? [])
    .map((item) => item.path)
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .map(input.workspaceRel);
  if (input.record.evidenceIndexPath) evidenceRefs.push(input.workspaceRel(input.record.evidenceIndexPath));
  const sourceRefs: string[] = [`case:${input.testCase.id}`];
  if (input.scenario) sourceRefs.push(`scenario:${input.scenario.scenarioId}`);
  if (input.record.runId) sourceRefs.push(`run:${input.record.runId}`);
  if (input.record.resultPath) sourceRefs.push(`result:${input.workspaceRel(input.record.resultPath)}`);
  const hasEvidence = (input.result?.evidence.length ?? input.record.evidenceCount) > 0;
  const assertionsExecuted =
    input.diagnosisCategory === "assertion_failure"
      ? failedAssertions.length > 0
      : (input.result?.assertions.length ?? input.record.assertionCount) >= 0;
  const defect: QualityDefect = {
    defectId: input.defectId,
    category,
    severity,
    title: failureTitle(input.diagnosisCategory, input.testCase, category),
    description: descriptionParts.length > 0 ? descriptionParts.join("\n") : `失败分类：${input.diagnosisCategory}`,
    caseId: input.testCase.id,
    runId: input.record.runId,
    evidenceRefs,
    sourceRefs,
    confirmed: hasEvidence && assertionsExecuted
  };
  if (input.scenario) defect.scenarioId = input.scenario.scenarioId;
  return defect;
}

export function pageSignalDefect(input: {
  defectId: string;
  testCase: TestCase;
  record: ExecutionCaseResultRecord;
  scenario?: TestScenario;
  result: TestResult;
  workspaceRel: (filePath: string) => string;
}): QualityDefect | undefined {
  const events = input.result.events ?? [];
  const errorEvents = events.filter((event) => {
    if (event.type === "page.error" || event.type === "console.error") return true;
    if (event.type === "network.failed" && event.metadata?.canceled !== true) return true;
    if (event.type === "network.response" && typeof event.status === "number" && event.status >= 500) return true;
    return false;
  });
  if (errorEvents.length === 0) return undefined;
  const matrix = loadKnowledge().quality.defectClassification;
  const hasPageOrConsole = errorEvents.some((event) => event.type === "page.error" || event.type === "console.error");
  const dimension = input.scenario?.dimension;
  let category: DefectCategory;
  if (hasPageOrConsole) {
    category = dimension === "ux" ? matrix.uxConsoleCategory : "FUNC";
  } else {
    category = dimension === "data_consistency" ? "DATA" : matrix.networkFailureCategory;
  }
  const evidenceRefs = (input.result.evidence ?? [])
    .map((item) => item.path)
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .map(input.workspaceRel);
  const sourceRefs = [
    `case:${input.testCase.id}`,
    `run:${input.record.runId}`,
    ...errorEvents.map((event) => `event:${event.id}`)
  ];
  const defect: QualityDefect = {
    defectId: input.defectId,
    category,
    severity: clampSeverity(severityForPriority(input.testCase.priority), "medium"),
    title: `[${category}] 用例「${input.testCase.title}」通过但执行期间出现页面/网络错误信号`,
    description: `用例断言通过，但独立复核发现 ${errorEvents.length} 条异常事件：${errorEvents
      .slice(0, 5)
      .map((event) => `${event.type}${event.status !== undefined ? `(${event.status})` : ""}`)
      .join("、")}`,
    caseId: input.testCase.id,
    runId: input.record.runId,
    evidenceRefs,
    sourceRefs,
    confirmed: evidenceRefs.length > 0
  };
  if (input.scenario) defect.scenarioId = input.scenario.scenarioId;
  return defect;
}
