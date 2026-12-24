import { readJsonFile } from "../base/io.js";
import type { TestCase, TestResult } from "../../core/types.js";
import { loadKnowledge } from "../../knowledge/index.js";
import { buildDefectFromFailure, pageSignalDefect, severityForPriority } from "./defect-analyzer.js";
import type {
  AutomationIssue,
  DefectSeverity,
  QualityCoverageGap,
  QualityDefect,
  ReviewContext
} from "./types.js";
import type { ExecutionCaseResultRecord } from "../test-execution/types.js";

export interface ReviewedResult {
  record: ExecutionCaseResultRecord;
  caseId: string;
  testCase?: TestCase;
  scenarioId?: string;
  featureId?: string;
  verdict: "passed" | "failed" | "automation_fault" | "blocked" | "unexecuted" | "unverified";
  defect?: QualityDefect;
  automatedIssue?: AutomationIssue;
  gap?: Omit<QualityCoverageGap, "gapId">;
  blockers: string[];
  disclosures: string[];
}

export interface ReviewOutcome {
  reviews: ReviewedResult[];
  defects: QualityDefect[];
  automationIssues: AutomationIssue[];
  gaps: Array<Omit<QualityCoverageGap, "gapId">>;
  blockers: string[];
  disclosures: string[];
  passedWithoutAssertions: number;
  passedWithoutEvidence: number;
  highSeverityDefects: number;
}

function isHighSeverity(severity: DefectSeverity): boolean {
  return severity === "critical" || severity === "high";
}

export function loadResultForRecord(record: ExecutionCaseResultRecord): Promise<TestResult | undefined> {
  if (!record.resultPath) return Promise.resolve(undefined);
  return readJsonFile<{ result?: TestResult }>(record.resultPath)
    .then((persisted) => persisted?.result)
    .catch(() => undefined);
}

/**
 * Independent result review: never trusts the execution `passed` status alone.
 * Checks assertions, evidence, correlated network/page errors, and maps
 * failures to product defects only when deterministic rules allow it.
 */
export function reviewResults(context: ReviewContext): ReviewOutcome {
  const knowledge = loadKnowledge().quality;
  const reviews: ReviewedResult[] = [];
  const defects: QualityDefect[] = [];
  const automationIssues: AutomationIssue[] = [];
  const gaps: Array<Omit<QualityCoverageGap, "gapId">> = [];
  const blockers: string[] = [];
  const disclosures: string[] = [];
  let passedWithoutAssertions = 0;
  let passedWithoutEvidence = 0;
  let defectSeq = 0;
  let issueSeq = 0;
  let highSeverityDefects = 0;
  const nextDefectId = (): string => {
    defectSeq += 1;
    return `DEF-${String(defectSeq).padStart(3, "0")}`;
  };
  const nextIssueId = (): string => {
    issueSeq += 1;
    return `AI-${String(issueSeq).padStart(3, "0")}`;
  };

  for (const record of context.execution.results) {
    const testCase = context.casesById.get(record.caseId);
    const scenarioId = record.scenarioId ?? context.caseScenarioMap[record.caseId];
    const scenario = scenarioId ? context.scenarios.find((item) => item.scenarioId === scenarioId) : undefined;
    const result = context.resultsByRunId.get(record.runId);
    const reviewed: ReviewedResult = {
      record,
      caseId: record.caseId,
      verdict: "unexecuted",
      blockers: [],
      disclosures: []
    };
    if (testCase) reviewed.testCase = testCase;
    if (scenarioId) reviewed.scenarioId = scenarioId;
    if (scenario) reviewed.featureId = scenario.featureId;
    const priority = testCase?.priority ?? record.priority ?? "P2";
    const severity = severityForPriority(priority);
    const isP0P1 = priority === "P0" || priority === "P1";

    if (record.status === "passed") {
      const assertionCount = result?.assertions.length ?? record.assertionCount;
      const failedAssertionCount =
        result?.assertions.filter((assertion) => assertion.status === "failed").length ?? record.failedAssertionCount;
      const evidenceCount = result?.evidence.length ?? record.evidenceCount;
      const assertionsOk = assertionCount > 0 && failedAssertionCount === 0;
      const evidenceOk = evidenceCount > 0;
      if (!assertionsOk) {
        passedWithoutAssertions += 1;
        reviewed.verdict = "unverified";
        const issue: AutomationIssue = {
          issueId: nextIssueId(),
          category: "assertion_missing",
          title: `用例「${record.title}」标记通过但缺少断言执行记录`,
          description: "执行结果状态为 passed，但没有断言执行记录或存在失败断言，不能判定为通过",
          caseId: record.caseId,
          runId: record.runId
        };
        reviewed.automatedIssue = issue;
        automationIssues.push(issue);
        reviewed.gap = {
          featureId: scenario?.featureId ?? "UNKNOWN",
          dimension: scenario?.dimension ?? "functional",
          missingScenario: `用例「${record.title}」缺少断言验证，不能判定通过`,
          category: "execution",
          severity: "high",
          closable: true,
          suggestedAction: "为可自动执行场景补充明确断言"
        };
        const blocker = `用例 ${record.caseId} 状态为通过但缺少断言执行记录，不能判定通过`;
        reviewed.blockers.push(blocker);
        blockers.push(blocker);
      } else if (!evidenceOk) {
        passedWithoutEvidence += 1;
        reviewed.verdict = "unverified";
        const issue: AutomationIssue = {
          issueId: nextIssueId(),
          category: "evidence_missing",
          title: `用例「${record.title}」通过但缺少证据（截图/Snapshot）`,
          description: "证据不足不能判定通过，请检查 evidenceDir 与 Ego 截图采集",
          caseId: record.caseId,
          runId: record.runId
        };
        reviewed.automatedIssue = issue;
        automationIssues.push(issue);
        reviewed.gap = {
          featureId: scenario?.featureId ?? "UNKNOWN",
          dimension: scenario?.dimension ?? "functional",
          missingScenario: `用例「${record.title}」通过但缺少证据，证据不足不能判定通过`,
          category: "execution",
          severity: "high",
          closable: false,
          suggestedAction: "检查证据采集配置并重新执行以采集截图/Snapshot"
        };
        const blocker = `用例 ${record.caseId} 通过但缺少证据，证据不足不能判定通过`;
        reviewed.blockers.push(blocker);
        blockers.push(blocker);
      } else {
        reviewed.verdict = "passed";
        if (result) {
          const signalDefect = pageSignalDefect({
            defectId: nextDefectId(),
            testCase: testCase ?? fallbackCase(record),
            record,
            ...(scenario !== undefined ? { scenario } : {}),
            result,
            workspaceRel: context.workspaceRel
          });
          if (signalDefect) {
            defects.push(signalDefect);
            reviewed.defect = signalDefect;
            if (isHighSeverity(signalDefect.severity)) highSeverityDefects += 1;
          }
        }
      }
    } else if (record.status === "failed") {
      const diagnosisCategory = result?.diagnosis?.category ?? record.diagnosisCategory ?? "unknown";
      const mapping = knowledge.failureMapping[diagnosisCategory] ?? { target: "automation", category: "AUTOMATION" };
      if (mapping.target === "defect") {
        const defect = buildDefectFromFailure({
          defectId: nextDefectId(),
          testCase: testCase ?? fallbackCase(record),
          record,
          ...(scenario !== undefined ? { scenario } : {}),
          ...(result !== undefined ? { result } : {}),
          diagnosisCategory,
          workspaceRel: context.workspaceRel
        });
        defects.push(defect);
        reviewed.defect = defect;
        reviewed.verdict = "failed";
        if (isHighSeverity(defect.severity)) highSeverityDefects += 1;
        if (defect.confirmed === false) {
          disclosures.push(`缺陷 ${defect.defectId} 缺少证据或断言记录，待人工确认`);
        }
      } else {
        reviewed.verdict = "automation_fault";
        const issue: AutomationIssue = {
          issueId: nextIssueId(),
          category: "AUTOMATION",
          title: `自动化故障（${diagnosisCategory}）：用例「${record.title}」`,
          description: [
            result?.diagnosis?.summary ?? record.error ?? "自动化脚本/定位/超时故障",
            "自动化脚本故障不计入产品缺陷，需修复用例或环境后重试"
          ].join("；"),
          caseId: record.caseId,
          runId: record.runId,
          diagnosisCategory,
          falsePositiveRisk: true
        };
        reviewed.automatedIssue = issue;
        automationIssues.push(issue);
        disclosures.push(`用例 ${record.caseId} 失败原因为自动化/环境故障（${diagnosisCategory}），未计入产品缺陷`);
        if (scenario) {
          reviewed.gap = {
            featureId: scenario.featureId,
            dimension: scenario.dimension,
            missingScenario: `场景「${scenario.title}」因自动化故障未取得有效验证结果`,
            category: "execution",
            severity: isP0P1 ? "high" : "medium",
            closable: false,
            suggestedAction: "修复定位器/超时或测试环境后重新执行该场景"
          };
        }
      }
    } else if (record.status === "blocked") {
      reviewed.verdict = "blocked";
      const blockedByApproval = record.blockedByApproval === true;
      const issue: AutomationIssue = {
        issueId: nextIssueId(),
        category: blockedByApproval ? "approval_required" : "blocked",
        title: blockedByApproval
          ? `用例「${record.title}」风险等级 ${record.risk} 缺少审批，已阻止执行`
          : `用例「${record.title}」前置检查未通过被阻塞`,
        description: record.error ?? "执行被阻止",
        caseId: record.caseId,
        runId: record.runId
      };
      if (blockedByApproval) {
        automationIssues.push(issue);
        reviewed.automatedIssue = issue;
        reviewed.gap = {
          featureId: scenario?.featureId ?? "UNKNOWN",
          dimension: scenario?.dimension ?? "functional",
          missingScenario: `用例「${record.title}」因缺少风险审批未执行`,
          category: "execution",
          severity,
          closable: false,
          suggestedAction: "由授权人提供审批 ID 后恢复执行"
        };
        const blocker = isP0P1
          ? `P0/P1 用例 ${record.caseId} 因缺少风险审批未执行`
          : `用例 ${record.caseId} 因缺少风险审批未执行（已披露）`;
        if (isP0P1) {
          blockers.push(blocker);
          reviewed.blockers.push(blocker);
        } else {
          reviewed.disclosures.push(blocker);
          disclosures.push(blocker);
        }
      } else {
        automationIssues.push(issue);
        reviewed.automatedIssue = issue;
        reviewed.gap = {
          featureId: scenario?.featureId ?? "UNKNOWN",
          dimension: scenario?.dimension ?? "functional",
          missingScenario: `用例「${record.title}」被阻塞未执行：${record.error ?? "未知原因"}`,
          category: "execution",
          severity: isP0P1 ? "high" : "medium",
          closable: false,
          suggestedAction: "修复 DSL/密钥/环境后重新执行"
        };
        if (isP0P1) {
          const blocker = `P0/P1 用例 ${record.caseId} 被阻塞未执行：${record.error ?? "未知原因"}`;
          blockers.push(blocker);
          reviewed.blockers.push(blocker);
        }
      }
      disclosures.push(`用例 ${record.caseId} 未执行：${record.error ?? "阻塞"}`);
    } else {
      // skipped
      reviewed.verdict = "unexecuted";
      reviewed.gap = {
        featureId: scenario?.featureId ?? "UNKNOWN",
        dimension: scenario?.dimension ?? "functional",
        missingScenario: `用例「${record.title}」被跳过未执行`,
        category: "execution",
        severity,
        closable: false,
        suggestedAction: "确认跳过原因并重新执行"
      };
      if (isP0P1) {
        const blocker = `P0/P1 用例 ${record.caseId} 被跳过未执行`;
        blockers.push(blocker);
        reviewed.blockers.push(blocker);
      }
    }
    if (reviewed.gap) gaps.push(reviewed.gap);
    reviews.push(reviewed);
  }

  // Cases present in test-cases.json but missing from the execution records.
  const recordedCaseIds = new Set(context.execution.results.map((record) => record.caseId));
  for (const testCase of context.casesById.values()) {
    if (recordedCaseIds.has(testCase.id)) continue;
    const scenarioId = context.caseScenarioMap[testCase.id];
    const scenario = scenarioId ? context.scenarios.find((item) => item.scenarioId === scenarioId) : undefined;
    const isP0P1 = testCase.priority === "P0" || testCase.priority === "P1";
    const gap: Omit<QualityCoverageGap, "gapId"> = {
      featureId: scenario?.featureId ?? "UNKNOWN",
      dimension: scenario?.dimension ?? "functional",
      missingScenario: `用例「${testCase.title}」没有任何执行记录（静默未执行）`,
      category: "execution",
      severity: isP0P1 ? "high" : "medium",
      closable: false,
      suggestedAction: "恢复执行阶段并运行该用例"
    };
    gaps.push(gap);
    const review: ReviewedResult = {
      record: {
        caseId: testCase.id,
        title: testCase.title,
        priority: testCase.priority,
        risk: testCase.risk,
        runId: "",
        status: "skipped",
        environment: context.execution.environment,
        evidenceCount: 0,
        assertionCount: 0,
        failedAssertionCount: 0,
        error: "无执行记录"
      },
      caseId: testCase.id,
      testCase,
      verdict: "unexecuted",
      gap,
      blockers: [],
      disclosures: []
    };
    if (scenarioId) review.scenarioId = scenarioId;
    if (scenario) review.featureId = scenario.featureId;
    if (isP0P1) {
      const blocker = `P0/P1 用例 ${testCase.id} 静默未执行（无执行记录）`;
      review.blockers.push(blocker);
      blockers.push(blocker);
    }
    reviews.push(review);
  }

  return {
    reviews,
    defects,
    automationIssues,
    gaps,
    blockers,
    disclosures,
    passedWithoutAssertions,
    passedWithoutEvidence,
    highSeverityDefects
  };
}

function fallbackCase(record: ExecutionCaseResultRecord): TestCase {
  return {
    id: record.caseId,
    title: record.title,
    project: "",
    environment: record.environment,
    priority: record.priority ?? "P2",
    risk: record.risk,
    steps: [],
    assertions: []
  };
}
