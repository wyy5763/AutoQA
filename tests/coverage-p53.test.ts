import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TestResult } from "../src/core/types.js";
import {
  DEFAULT_TRUST_POLICY,
  ExecutionRecordStore,
  analyzeCoverageGap,
  buildDeterministicMappings,
  isGeneralizedLabel,
  listExecutionRecords,
  loadExecutionRecordsFile,
  loadExecutionRecordsFromRunsDir,
  loadMappingsFile,
  normalizeExecutionRecord,
  normalizeExecutionSource,
  normalizeExecutionStatus,
  recordFromTestResult,
  renderCoverageGapHtml,
  renderCoverageGapMarkdown,
  resolveTrustPolicy,
  saveExecutionRecords
} from "../src/coverage/index.js";
import type {
  CoverageMappingInput,
  FeatureMapInput,
  TestExecutionRecord
} from "../src/coverage/index.js";

const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const CLI_PATH = path.join(PROJECT_ROOT, "dist", "src", "cli", "index.js");

interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], env: NodeJS.ProcessEnv): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: PROJECT_ROOT,
      env
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function baseEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    AUTOQA_EGO_PATH: path.join(os.tmpdir(), "autoqa-definitely-missing-ego.exe")
  };
}

const LEGACY_TRUST_POLICY = {
  allowTextSimilarity: true,
  stepAssertionThreshold: 0.55,
  allowLegacyExecutions: true
};

function makeResult(overrides: Partial<TestResult> = {}): TestResult {
  const startedAt = "2026-12-02T10:00:00.000Z";
  return {
    caseId: "TC-001",
    title: "用户管理列表",
    project: "proj",
    environment: "https://example.test",
    status: "passed",
    startedAt,
    finishedAt: "2026-12-02T10:00:05.000Z",
    durationMs: 5000,
    steps: [
      {
        stepId: "S1",
        status: "passed",
        startedAt,
        finishedAt: "2026-12-02T10:00:02.000Z",
        durationMs: 2000
      }
    ],
    assertions: [
      { assertion: { type: "url", expected: "/users" }, status: "passed", message: "ok" }
    ],
    evidence: [
      { id: "ev-1", kind: "screenshot", path: "shots/s1.png", capturedAt: startedAt }
    ],
    ...overrides
  };
}

test("trusted mappings classify confirmed, pending and rejected evidence by rules", () => {
  assert.deepEqual(resolveTrustPolicy(), DEFAULT_TRUST_POLICY);
  assert.throws(
    () => resolveTrustPolicy({ textSimilarityThreshold: 2 }),
    /textSimilarityThreshold must be a number between 0 and 1/
  );
  assert.throws(
    () => resolveTrustPolicy({ allowStepAssertion: "yes" as unknown as boolean }),
    /allowStepAssertion must be a boolean/
  );
  assert.equal(isGeneralizedLabel("查看"), true);
  assert.equal(isGeneralizedLabel("查看按钮"), true);
  assert.equal(isGeneralizedLabel("1"), true);
  assert.equal(isGeneralizedLabel("查看日志"), false);
  assert.equal(isGeneralizedLabel("用户管理"), false);

  const featureMap: FeatureMapInput = {
    features: [
      { id: "PF-001", label: "用户管理", type: "menu", route: "/users", requirementId: "R1" },
      { id: "PF-002", label: "查看", type: "button", route: "/users" },
      { id: "PF-003", label: "订单审批", type: "button", route: "/orders" },
      { id: "PF-004", label: "系统设置", type: "button", route: "/settings" }
    ]
  };
  const mappings: CoverageMappingInput[] = [
    {
      featureId: "PF-004",
      caseId: "TC-004",
      mappingType: "manual",
      source: "user",
      reason: "人工确认"
    },
    {
      featureId: "PF-003",
      caseId: "TC-003",
      mappingType: "manual",
      source: "ai",
      reason: "AI 建议未确认"
    },
    {
      featureId: "PF-003",
      caseId: "TC-004",
      mappingType: "manual",
      reviewStatus: "rejected",
      reason: "人工拒绝"
    }
  ];
  const report = analyzeCoverageGap({
    featureMap,
    requirements: [
      { id: "R1", title: "用户管理", cases: ["TC-001"] },
      { id: "R2", title: "订单审批流程", cases: ["TC-002"] }
    ],
    cases: [
      { id: "TC-001", title: "用户管理列表查询", req: "R1", lastResult: "PASS" },
      {
        id: "TC-002",
        title: "订单审批提交",
        req: "R2",
        lastResult: "FAIL",
        lastExecuted: "2026-12-01"
      },
      { id: "TC-003", title: "查看用户列表" },
      { id: "TC-004", title: "系统设置页面保存" }
    ],
    options: { mappings, trustPolicy: LEGACY_TRUST_POLICY }
  });
  const byId = new Map(report.features.map((feature) => [feature.id, feature]));

  const pf1 = byId.get("PF-001");
  assert.equal(pf1?.status, "COVERED");
  assert.deepEqual(
    pf1?.mappings.map((item) => [item.caseId, item.mappingType, item.reviewStatus, item.source]),
    [["TC-001", "requirement-id", "confirmed", "system"]]
  );
  assert.equal(pf1?.mappings[0]?.mappingConfidence, 1);
  assert.equal(pf1?.mappings[0]?.mappingEvidence[0]?.type, "requirement-link");
  assert.deepEqual(pf1?.trust.confirmedCaseIds, ["TC-001"]);
  assert.equal(pf1?.trust.mapped, true);
  assert.equal(pf1?.trust.executed, true);
  assert.equal(pf1?.trust.passed, true);
  assert.equal(pf1?.trust.executionStatus, "passed");

  const pf2 = byId.get("PF-002");
  assert.equal(pf2?.status, "AMBIGUOUS", "generic label must not be trusted by text similarity");
  assert.match(pf2?.reason ?? "", /泛化标签/);
  assert.deepEqual(
    pf2?.mappings.map((item) => [item.caseId, item.mappingType, item.reviewStatus]),
    [["TC-003", "text-similarity", "pending"]]
  );
  assert.equal(pf2?.mappings[0]?.mappingEvidence[0]?.type, "generalized-label");
  assert.equal(pf2?.trust.mapped, false);
  assert.equal(pf2?.trust.pendingReview, true);
  assert.deepEqual(pf2?.trust.pendingCaseIds, ["TC-003"]);
  assert.equal(pf2?.trust.executionStatus, "not-mapped");

  const pf3 = byId.get("PF-003");
  assert.equal(pf3?.status, "COVERED");
  assert.deepEqual(
    pf3?.mappings.map((item) => [item.caseId, item.mappingType, item.reviewStatus, item.source]),
    [
      ["TC-002", "text-similarity", "confirmed", "system"],
      ["TC-003", "manual", "pending", "ai"],
      ["TC-004", "manual", "rejected", "user"]
    ]
  );
  assert.deepEqual(pf3?.trust.confirmedCaseIds, ["TC-002"]);
  assert.deepEqual(pf3?.trust.pendingCaseIds, ["TC-003"]);
  assert.deepEqual(pf3?.trust.rejectedCaseIds, ["TC-004"]);
  assert.equal(pf3?.trust.executionStatus, "failed");
  assert.deepEqual(pf3?.trust.failingCaseIds, ["TC-002"]);

  const pf4 = byId.get("PF-004");
  assert.equal(pf4?.status, "COVERED");
  assert.equal(pf4?.mappings.length, 1, "manual confirmed mapping wins over text mapping for same case");
  assert.equal(pf4?.mappings[0]?.mappingType, "manual");
  assert.equal(pf4?.mappings[0]?.source, "user");
  assert.equal(pf4?.trust.mapped, true);
  assert.equal(pf4?.trust.executionStatus, "not-executed");

  assert.equal(report.mappingSummary.total, 6);
  assert.equal(report.mappingSummary.confirmed, 3);
  assert.equal(report.mappingSummary.pending, 2);
  assert.equal(report.mappingSummary.rejected, 1);
  assert.equal(report.mappingSummary.confirmedFeatures, 3);
  assert.equal(report.mappingSummary.pendingFeatures, 2);
  assert.deepEqual(report.mappingSummary.byType, {
    "requirement-id": 1,
    "text-similarity": 2,
    manual: 3
  });
  assert.deepEqual(report.mappingSummary.bySource, { system: 3, user: 2, ai: 1 });
  assert.equal(report.mappings.length, 6);
  assert.equal(report.integrity.valid, true);
  assert.equal(report.formalStats.eligible, true);

  const summary = report.summary;
  assert.equal(summary.consideredFeatures, 4);
  assert.equal(summary.mappingCoverage, 75);
  assert.equal(summary.executionCoverage, 50);
  assert.equal(summary.featurePassCoverage, 25);
  assert.equal(summary.caseExecutionCoverage, 50);
  assert.equal(summary.executedCasePassRate, 50);
  assert.equal(summary.pendingMappingCount, 2);
  assert.equal(summary.formalStatsEligible, true);
  assert.deepEqual(summary.metricDenominators, {
    mappingCoverage: "consideredFeatures",
    executionCoverage: "consideredFeatures",
    featurePassCoverage: "consideredFeatures",
    executedCasePassRate: "executedCases",
    caseExecutionCoverage: "totalCases"
  });
  assert.deepEqual(summary.totals, {
    totalFeatures: 4,
    mappedFeatures: 3,
    mappedCases: 3,
    unmappedFeatures: 1,
    executedFeatures: 2,
    passedFeatures: 1,
    failedFeatures: 1,
    errorFeatures: 0,
    notExecutedFeatures: 1,
    pendingMappingFeatures: 2,
    totalCases: 4,
    executedCases: 2,
    passedCases: 1,
    failedCases: 1,
    errorCases: 0,
    skippedCases: 0,
    unknownCases: 0,
    notExecutedCases: 2
  });
  assert.ok(report.recommendations.some((item) => item.includes("映射待人工确认")));
  assert.ok(report.recommendations.some((item) => item.includes("已执行用例通过率 50%")));

  assert.deepEqual(
    report.caseExecutions.map((item) => [item.id, item.status, item.trusted, item.linkedFeatureIds]),
    [
      ["TC-001", "passed", true, ["PF-001"]],
      ["TC-002", "failed", true, ["PF-003"]],
      ["TC-003", "not-executed", false, []],
      ["TC-004", "not-executed", false, ["PF-004"]]
    ]
  );

  const md = renderCoverageGapMarkdown(report);
  assert.match(md, /五项可信指标：映射覆盖率 75%/);
  assert.match(md, /映射审核：总 6 · confirmed 3 · pending 2 · rejected 1/);
  assert.match(md, /正式统计：可用/);
  assert.match(md, /## 映射审核队列/);
  assert.match(md, /泛化标签/);
  assert.match(md, /## 执行证据链/);
  const html = renderCoverageGapHtml(report);
  assert.match(html, /<!doctype html>/);
  assert.match(html, /映射覆盖率/);
  assert.match(html, /75%/);
  assert.match(html, /映射审核队列/);
  assert.match(html, /执行证据链/);
});

test("mapping and execution integrity validation blocks formal stats on errors", () => {
  const featureMap: FeatureMapInput = {
    features: [
      { id: "PF-001", label: "用户管理", type: "menu", route: "/users" },
      { id: "PF-001", label: "重复用户管理", type: "menu", route: "/users" },
      { id: "PF-002", label: "订单查询", type: "button", route: "/orders" }
    ]
  };
  const mappings: CoverageMappingInput[] = [
    { featureId: "PF-001", caseId: "TC-001", reason: "人工映射" },
    { featureId: "PF-001", caseId: "TC-001", reason: "重复映射" },
    { featureId: "PF-002", caseId: "TC-002", mappingType: "manual", source: "user" },
    {
      featureId: "PF-002",
      caseId: "TC-002",
      mappingType: "text-similarity",
      reviewStatus: "pending",
      source: "user"
    },
    { featureId: "PF-404", caseId: "TC-001" },
    { featureId: "PF-001", caseId: "TC-404" }
  ];
  const records: TestExecutionRecord[] = [
    {
      runId: "run-1",
      caseId: "TC-001",
      featureIds: [],
      status: "passed",
      startedAt: "2026-12-02T10:00:00Z",
      finishedAt: "2026-12-02T10:01:00Z",
      engine: "ego",
      source: "autoqa",
      evidence: []
    },
    {
      runId: "run-1",
      caseId: "TC-002",
      featureIds: [],
      status: "failed",
      startedAt: "2026-12-02T10:00:00Z",
      engine: "ego",
      source: "autoqa",
      evidence: []
    },
    {
      runId: "run-bad",
      caseId: "TC-001",
      featureIds: [],
      status: "failed",
      startedAt: "not-a-date",
      engine: "ego",
      source: "autoqa",
      evidence: []
    },
    {
      runId: "run-order",
      caseId: "TC-002",
      featureIds: [],
      status: "passed",
      startedAt: "2026-12-02T11:00:00Z",
      finishedAt: "2026-12-02T10:00:00Z",
      engine: "ego",
      source: "autoqa",
      evidence: []
    },
    {
      runId: "run-orphan",
      caseId: "TC-404",
      featureIds: [],
      status: "passed",
      startedAt: "2026-12-02T10:00:00Z",
      engine: "ego",
      source: "autoqa",
      evidence: []
    },
    {
      runId: "run-untrusted",
      caseId: "TC-001",
      featureIds: [],
      status: "failed",
      startedAt: "2026-12-02T10:00:00Z",
      engine: "ego",
      source: "unknown",
      evidence: []
    }
  ];
  const report = analyzeCoverageGap({
    featureMap,
    cases: [
      { id: "TC-001", title: "用户管理列表查询" },
      { id: "TC-002", title: "订单查询筛选" }
    ],
    options: { mappings, executionRecords: records }
  });

  assert.equal(report.integrity.valid, false);
  assert.equal(report.integrity.issueCount, 10);
  assert.equal(report.integrity.blockingIssueCount, 5);
  assert.equal(report.formalStats.eligible, false);
  assert.equal(report.formalStats.blockingIssueCount, 5);
  assert.equal(report.summary.formalStatsEligible, false);
  assert.deepEqual(report.integrity.duplicateFeatureIds, ["PF-001"]);
  assert.deepEqual(report.integrity.orphanExecutionRunIds, ["run-orphan"]);
  assert.deepEqual(report.integrity.untrustedExecutionRunIds, ["run-untrusted"]);
  assert.deepEqual(report.integrity.executionTimeAnomalyRunIds, ["run-bad", "run-order"]);
  assert.equal(report.integrity.duplicateMappingCount, 1);
  assert.equal(report.integrity.conflictingMappingCount, 1);
  const codes = report.integrity.issues.map((issue) => issue.code);
  for (const expected of [
    "DUPLICATE_FEATURE_ID",
    "DUPLICATE_MAPPING",
    "CONFLICTING_MAPPING",
    "MAPPING_UNKNOWN_FEATURE",
    "MAPPING_UNKNOWN_CASE",
    "DUPLICATE_EXECUTION_RUN_ID",
    "EXECUTION_TIME_ANOMALY",
    "EXECUTION_UNKNOWN_CASE",
    "UNTRUSTED_EXECUTION_SOURCE"
  ]) {
    assert.ok(codes.includes(expected as (typeof codes)[number]), expected);
  }
  assert.equal(
    report.integrity.issues.filter((issue) => issue.severity === "error").length,
    5
  );
  assert.equal(report.executionRecords.length, 5);
  assert.deepEqual(report.executionDataSummary, {
    totalRecords: 5,
    trustedRecords: 2,
    untrustedRecords: 3,
    bySource: { autoqa: 4, unknown: 1 },
    legacyCases: 0,
    legacyTrustedCases: 0,
    orphanRecords: 1,
    timeAnomalyRecords: 2
  });

  const byId = new Map(report.features.map((feature) => [feature.id, feature]));
  assert.equal(byId.get("PF-001")?.mappings.length, 1);
  assert.equal(byId.get("PF-001")?.mappings[0]?.mappingType, "manual");
  assert.equal(byId.get("PF-002")?.mappings.length, 1);
  assert.equal(byId.get("PF-002")?.mappings[0]?.mappingType, "manual");
  assert.equal(byId.get("PF-002")?.mappings[0]?.reviewStatus, "confirmed");

  const pf1Detail = report.caseExecutions.find((item) => item.id === "TC-001");
  assert.equal(pf1Detail?.status, "passed");
  assert.equal(pf1Detail?.trusted, true);
  assert.equal(pf1Detail?.source, "autoqa");
  assert.equal(pf1Detail?.runId, "run-1");
  assert.equal(pf1Detail?.recordCount, 3);
  const pf2Detail = report.caseExecutions.find((item) => item.id === "TC-002");
  assert.equal(pf2Detail?.status, "not-executed");
  assert.equal(pf2Detail?.trusted, false);

  assert.ok(report.recommendations.some((item) => item.includes("正式统计不可用")));
  assert.ok(report.recommendations.some((item) => item.includes("来源不受信任或时间异常")));
  const md = renderCoverageGapMarkdown(report);
  assert.match(md, /正式统计：不可用（阻塞问题 5）/);
  assert.match(md, /CONFLICTING_MAPPING/);
  const html = renderCoverageGapHtml(report);
  assert.match(html, /阻塞 5/);
});

test("execution records override legacy results and honor allowLegacyExecutions", () => {
  assert.equal(normalizeExecutionStatus("PASSED"), "passed");
  assert.equal(normalizeExecutionStatus("error"), "error");
  assert.equal(normalizeExecutionStatus("skip"), "skipped");
  assert.equal(normalizeExecutionStatus("weird"), "unknown");
  assert.equal(normalizeExecutionSource("Imported"), "import");
  assert.equal(normalizeExecutionSource("human"), "unknown");

  const featureMap: FeatureMapInput = {
    features: [{ id: "PF-001", label: "用户管理", type: "menu", route: "/users" }]
  };
  const cases = [
    {
      id: "TC-001",
      title: "用户管理列表查询",
      lastResult: "PASS",
      lastExecuted: "2026-11-01"
    }
  ];
  const records: TestExecutionRecord[] = [
    {
      runId: "run-legacy",
      caseId: "TC-001",
      featureIds: ["PF-001"],
      status: "failed",
      startedAt: "2026-12-05T09:00:00Z",
      finishedAt: "2026-12-05T09:01:00Z",
      engine: "ego",
      source: "legacy",
      evidence: []
    },
    {
      runId: "run-2",
      caseId: "TC-001",
      featureIds: ["PF-001"],
      status: "failed",
      startedAt: "2026-12-03T09:00:00Z",
      finishedAt: "2026-12-03T09:01:00Z",
      engine: "ego",
      source: "autoqa",
      evidence: [{ type: "screenshot", uri: "s.png" }],
      failureReason: "assertion failed"
    },
    {
      runId: "run-10",
      caseId: "TC-001",
      featureIds: ["PF-001"],
      status: "passed",
      startedAt: "2026-12-04T09:00:00Z",
      finishedAt: "2026-12-04T09:02:00Z",
      engine: "ego",
      source: "import",
      evidence: []
    }
  ];

  const withLegacy = analyzeCoverageGap({
    featureMap,
    cases,
    options: {
      executionRecords: records,
      trustPolicy: { allowLegacyExecutions: true, allowTextSimilarity: true }
    }
  });
  assert.equal(withLegacy.features[0]?.executionStatus, "failed");
  assert.equal(withLegacy.features[0]?.executionResult, "failed");
  assert.equal(withLegacy.features[0]?.executionAt, "2026-12-05T09:01:00Z");
  assert.equal(withLegacy.features[0]?.bestCase?.runId, "run-legacy");
  assert.equal(withLegacy.features[0]?.trust.executionStatus, "failed");
  const withLegacyDetail = withLegacy.caseExecutions[0];
  assert.equal(withLegacyDetail?.status, "failed");
  assert.equal(withLegacyDetail?.source, "legacy");
  assert.equal(withLegacyDetail?.runId, "run-legacy");
  assert.equal(withLegacyDetail?.recordCount, 3);
  assert.equal(withLegacyDetail?.trusted, true);
  assert.equal(withLegacyDetail?.legacyExecuted, true);
  assert.equal(withLegacyDetail?.legacyOutcome, "passed");
  assert.equal(withLegacyDetail?.legacyLastResult, "PASS");
  assert.equal(withLegacyDetail?.legacyExecutedAt, "2026-11-01");
  assert.deepEqual(withLegacy.executionDataSummary, {
    totalRecords: 3,
    trustedRecords: 3,
    untrustedRecords: 0,
    bySource: { legacy: 1, autoqa: 1, import: 1 },
    legacyCases: 1,
    legacyTrustedCases: 1,
    orphanRecords: 0,
    timeAnomalyRecords: 0
  });

  const withoutLegacy = analyzeCoverageGap({
    featureMap,
    cases,
    options: {
      executionRecords: records,
      trustPolicy: { allowLegacyExecutions: false, allowTextSimilarity: true }
    }
  });
  assert.equal(withoutLegacy.features[0]?.executionStatus, "passed");
  assert.equal(withoutLegacy.features[0]?.executionResult, "passed");
  assert.equal(withoutLegacy.features[0]?.bestCase?.runId, "run-10");
  assert.equal(withoutLegacy.features[0]?.trust.executionStatus, "passed");
  assert.equal(withoutLegacy.caseExecutions[0]?.runId, "run-10");
  assert.equal(withoutLegacy.caseExecutions[0]?.source, "import");
  assert.equal(withoutLegacy.caseExecutions[0]?.status, "passed");
  assert.equal(withoutLegacy.executionDataSummary.trustedRecords, 2);
  assert.equal(withoutLegacy.executionDataSummary.untrustedRecords, 1);
  assert.deepEqual(withoutLegacy.integrity.untrustedExecutionRunIds, ["run-legacy"]);
  assert.equal(withoutLegacy.integrity.blockingIssueCount, 0);
  assert.equal(withoutLegacy.formalStats.eligible, true);

  const legacyOnly = analyzeCoverageGap({
    featureMap,
    cases,
    options: { trustPolicy: { allowLegacyExecutions: false } }
  });
  assert.equal(legacyOnly.features[0]?.executed, false);
  assert.equal(legacyOnly.features[0]?.executionStatus, "not-executed");
  assert.equal(legacyOnly.features[0]?.trust.executed, false);
  assert.equal(legacyOnly.executionDataSummary.legacyCases, 1);
  assert.equal(legacyOnly.executionDataSummary.legacyTrustedCases, 0);
  assert.equal(legacyOnly.summary.executionCoverage, 0);
  assert.equal(legacyOnly.summary.executedFeatures, 0);

  const converted = recordFromTestResult(
    makeResult({
      runId: "run-converted",
      status: "failed",
      assertions: [
        { assertion: { type: "url", expected: "/users" }, status: "failed", message: "URL mismatch" }
      ],
      events: [
        {
          id: "e1",
          runId: "run-converted",
          caseId: "TC-001",
          type: "network.response",
          timestamp: "2026-12-02T10:00:03.000Z",
          url: "https://example.test/api/users",
          method: "GET",
          status: 500
        },
        {
          id: "e2",
          runId: "run-converted",
          caseId: "TC-001",
          type: "console.error",
          timestamp: "2026-12-02T10:00:04.000Z",
          message: "boom"
        }
      ]
    }),
    { batchId: "B1", eventsUri: "events.json" }
  );
  assert.equal(converted.runId, "run-converted");
  assert.equal(converted.status, "failed");
  assert.equal(converted.source, "autoqa");
  assert.equal(converted.batchId, "B1");
  assert.equal(converted.failureReason, "URL mismatch");
  assert.ok(converted.evidence.some((item) => item.type === "screenshot"));
  assert.ok(converted.evidence.some((item) => item.type === "network" && item.description?.includes("HTTP 500")));
  assert.ok(converted.evidence.some((item) => item.type === "console" && item.description?.includes("boom")));
  assert.ok(converted.evidence.some((item) => item.type === "log" && item.uri === "events.json"));
  assert.equal(normalizeExecutionRecord({ runId: "r", caseId: "c" }), null);
});

test("trust policy gates pending mappings and metrics; record run store queries", async () => {
  const featureMap: FeatureMapInput = {
    features: [
      { id: "PF-001", label: "用户管理", type: "menu", route: "/users" },
      { id: "PF-002", label: "系统设置", type: "button", route: "/settings" }
    ]
  };
  const cases = [
    { id: "TC-001", title: "用户管理列表查询", lastResult: "PASS", lastExecuted: "2026-12-01" },
    { id: "TC-002", title: "系统设置页面查看", lastResult: "PASS", lastExecuted: "2026-12-01" }
  ];
  const disabledPolicy = {
    allowTextSimilarity: false,
    allowStepAssertion: false,
    allowLegacyExecutions: false
  };
  const pendingReport = analyzeCoverageGap({
    featureMap,
    cases,
    options: { trustPolicy: disabledPolicy }
  });
  assert.equal(pendingReport.summary.mappingRate, 100);
  assert.equal(pendingReport.summary.mappingCoverage, 0);
  assert.equal(pendingReport.summary.executionCoverage, 0);
  assert.equal(pendingReport.summary.featurePassCoverage, 0);
  assert.equal(pendingReport.summary.executedCasePassRate, 0);
  assert.equal(pendingReport.summary.caseExecutionCoverage, 0);
  assert.equal(pendingReport.summary.pendingMappingCount, 2);
  assert.equal(pendingReport.summary.totals.pendingMappingFeatures, 2);
  assert.equal(pendingReport.summary.totals.mappedFeatures, 0);
  assert.equal(pendingReport.summary.totals.unmappedFeatures, 2);
  assert.equal(pendingReport.summary.totals.notExecutedCases, 2);
  assert.equal(pendingReport.mappingSummary.pending, 2);
  assert.equal(pendingReport.formalStats.eligible, true);
  assert.equal(pendingReport.features.every((item) => item.trust.pendingReview), true);
  assert.equal(pendingReport.features.every((item) => item.trust.mapped === false), true);

  const confirmedReport = analyzeCoverageGap({
    featureMap,
    cases,
    options: {
      trustPolicy: disabledPolicy,
      mappings: [
        {
          featureId: "PF-001",
          caseId: "TC-001",
          mappingType: "manual",
          source: "user",
          reviewStatus: "confirmed",
          reason: "人工确认"
        }
      ],
      executionRecords: [
        {
          runId: "run-1",
          caseId: "TC-001",
          featureIds: ["PF-001"],
          status: "passed",
          startedAt: "2026-12-02T10:00:00Z",
          finishedAt: "2026-12-02T10:01:00Z",
          engine: "ego",
          source: "autoqa",
          evidence: []
        }
      ]
    }
  });
  assert.equal(confirmedReport.summary.mappingCoverage, 50);
  assert.equal(confirmedReport.summary.executionCoverage, 50);
  assert.equal(confirmedReport.summary.featurePassCoverage, 50);
  assert.equal(confirmedReport.summary.executedCasePassRate, 100);
  assert.equal(confirmedReport.summary.caseExecutionCoverage, 50);
  assert.equal(confirmedReport.summary.pendingMappingCount, 1);
  assert.equal(confirmedReport.summary.totals.mappedFeatures, 1);
  assert.equal(confirmedReport.summary.totals.unmappedFeatures, 1);
  assert.equal(confirmedReport.summary.totals.mappedCases, 1);
  assert.equal(confirmedReport.summary.totals.executedCases, 1);
  assert.equal(confirmedReport.summary.totals.passedCases, 1);
  assert.equal(confirmedReport.summary.totals.notExecutedCases, 1);
  assert.equal(confirmedReport.summary.totals.pendingMappingFeatures, 1);
  assert.equal(confirmedReport.executionDataSummary.totalRecords, 1);
  assert.equal(confirmedReport.executionDataSummary.legacyCases, 2);
  assert.equal(confirmedReport.executionDataSummary.legacyTrustedCases, 0);
  const pf1 = confirmedReport.features.find((item) => item.id === "PF-001");
  assert.equal(pf1?.mappings[0]?.mappingType, "manual");
  assert.equal(pf1?.mappings[0]?.reviewStatus, "confirmed");
  assert.equal(pf1?.trust.executionStatus, "passed");

  assert.equal(
    buildDeterministicMappings({
      feature: {
        id: "PF-X",
        label: "批量审批",
        type: "button",
        route: "/x",
        selector: "",
        href: "",
        method: null,
        source: "page-baseline",
        featureKey: "x",
        requirementIds: []
      },
      caseMatches: [
        {
          id: "TC-X",
          title: "流程",
          score: 0.6,
          lastResult: null,
          req: null,
          matchSource: "case",
          executed: false,
          outcome: null,
          executedAt: null,
          runId: null
        }
      ],
      caseTitles: new Map([["TC-X", { title: "流程", req: null }]]),
      requirements: [],
      trustPolicy: resolveTrustPolicy({ allowTextSimilarity: true, textSimilarityThreshold: 0.8 }),
      thresholds: { covered: 0.72, mapped: 0.55, ambiguous: 0.45, requirement: 0.6 }
    })[0]?.reviewStatus,
    "pending"
  );

  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p53-store-"));
  try {
    const storeDir = path.join(workDir, "records");
    const r1: TestExecutionRecord = {
      runId: "20261202-TC-001-aaa",
      caseId: "TC-001",
      featureIds: ["PF-001"],
      status: "passed",
      startedAt: "2026-12-02T10:00:00Z",
      finishedAt: "2026-12-02T10:00:05Z",
      durationMs: 5000,
      engine: "ego",
      source: "autoqa",
      evidence: [{ type: "screenshot", uri: "s.png" }],
      batchId: "B2",
      project: "proj"
    };
    const r2: TestExecutionRecord = {
      runId: "20261203-TC-002-bbb",
      caseId: "TC-002",
      featureIds: ["PF-002"],
      status: "failed",
      startedAt: "2026-12-03T10:00:00Z",
      engine: "ego",
      source: "import",
      evidence: []
    };
    const saved = await saveExecutionRecords([r1, r2], storeDir);
    assert.equal(saved.saved.length, 2);
    assert.ok(saved.saved[0]?.recordPath.endsWith(path.join("proj", r1.runId, "execution-record.json")));
    const storedJson = JSON.parse(await readFile(saved.saved[0]!.recordPath, "utf8")) as {
      schemaVersion: string;
      record: TestExecutionRecord;
    };
    assert.equal(storedJson.schemaVersion, "autoqa.execution-record.v1");
    assert.equal(storedJson.record.runId, r1.runId);

    const all = await listExecutionRecords(storeDir);
    assert.deepEqual(all.map((item) => item.runId), [r1.runId, r2.runId]);
    const filtered = await listExecutionRecords(storeDir, {
      project: "proj",
      batchId: "B2",
      caseId: "TC-001",
      featureId: "PF-001",
      status: "passed",
      source: "autoqa",
      since: "2026-12-02T00:00:00Z",
      until: "2026-12-02T23:59:59Z"
    });
    assert.deepEqual(filtered.map((item) => item.runId), [r1.runId]);
    assert.deepEqual(await listExecutionRecords(storeDir, { caseId: "TC-404" }), []);
    await assert.rejects(
      () => listExecutionRecords(storeDir, { since: "not-a-date" }),
      /Invalid execution record filter: since/
    );
    const store = new ExecutionRecordStore(storeDir);
    await assert.rejects(() => store.save({ ...r1, runId: "", startedAt: "" }), /Invalid execution record/);
    const firstRecordPath = saved.saved[0]!.recordPath;
    const originalRecordText = await readFile(firstRecordPath, "utf8");
    const idempotent = await store.save({ ...r1 });
    assert.equal(idempotent.recordPath, firstRecordPath);
    assert.equal(await readFile(firstRecordPath, "utf8"), originalRecordText);
    await assert.rejects(
      () => store.save({ ...r1, status: "failed" }),
      /Duplicate execution runId "20261202-TC-001-aaa"/
    );
    await assert.rejects(
      () => store.save({ ...r1, caseId: "TC-999" }),
      /Duplicate execution runId/
    );
    assert.equal(await readFile(firstRecordPath, "utf8"), originalRecordText);
    assert.equal((await listExecutionRecords(storeDir)).length, 2);

    const runsDir = path.join(workDir, "runs");
    const runDir = path.join(runsDir, "proj", "20261202-TC-001-persist");
    await mkdir(runDir, { recursive: true });
    const failedResult = makeResult({
      status: "failed",
      assertions: [
        {
          assertion: { type: "url", expected: "/users" },
          status: "failed",
          message: "URL mismatch"
        }
      ],
      events: [
        {
          id: "e1",
          runId: "20261202-TC-001-persist",
          caseId: "TC-001",
          type: "network.response",
          timestamp: "2026-12-02T10:00:03.000Z",
          url: "https://example.test/api/users",
          method: "GET",
          status: 500
        },
        {
          id: "e2",
          runId: "20261202-TC-001-persist",
          caseId: "TC-001",
          type: "console.error",
          timestamp: "2026-12-02T10:00:04.000Z",
          message: "boom"
        }
      ]
    });
    await writeFile(
      path.join(runDir, "result.json"),
      JSON.stringify({
        schemaVersion: "autoqa.run.v1",
        runId: "20261202-TC-001-persist",
        batchId: "B3",
        savedAt: "2026-12-02T10:01:00.000Z",
        summary: { batchId: "B3" },
        result: failedResult
      }),
      "utf8"
    );
    await writeFile(path.join(runDir, "events.json"), JSON.stringify({ events: [] }), "utf8");
    const bareDir = path.join(runsDir, "proj", "20261203-TC-002-bare");
    await mkdir(bareDir, { recursive: true });
    await writeFile(
      path.join(bareDir, "result.json"),
      JSON.stringify(
        makeResult({
          caseId: "TC-002",
          title: "订单查询",
          startedAt: "2026-12-03T10:00:00.000Z",
          finishedAt: "2026-12-03T10:00:02.000Z"
        })
      ),
      "utf8"
    );
    const brokenDir = path.join(runsDir, "proj", "broken");
    await mkdir(brokenDir, { recursive: true });
    await writeFile(path.join(brokenDir, "result.json"), "{ invalid json", "utf8");

    const loaded = await loadExecutionRecordsFromRunsDir(runsDir);
    assert.equal(loaded.records.length, 2);
    assert.ok(loaded.warnings.some((item) => item.includes("skipped invalid JSON")));
    assert.equal(loaded.files.length, 3);
    const persistedRecord = loaded.records.find((item) => item.batchId === "B3");
    assert.equal(persistedRecord?.runId, "20261202-TC-001-persist");
    assert.equal(persistedRecord?.caseId, "TC-001");
    assert.equal(persistedRecord?.status, "failed");
    assert.equal(persistedRecord?.source, "autoqa");
    assert.equal(persistedRecord?.failureReason, "URL mismatch");
    assert.ok(persistedRecord?.evidence.some((item) => item.type === "network"));
    assert.ok(persistedRecord?.evidence.some((item) => item.type === "console"));
    assert.ok(persistedRecord?.evidence.some((item) => item.type === "log"));
    const bareRecord = loaded.records.find((item) => item.caseId === "TC-002");
    assert.equal(bareRecord?.runId, "20261203-TC-002-bare");
    assert.equal(bareRecord?.status, "passed");
    assert.equal(bareRecord?.project, "proj");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("P5.3 loaders parse mappings and execution records with warnings", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p53-io-"));
  try {
    const arrayPath = path.join(workDir, "mappings-array.json");
    await writeFile(
      arrayPath,
      JSON.stringify([
        { featureId: "PF-001", caseId: "TC-001", mappingType: "manual", reason: "ok" },
        { featureId: "PF-001", caseId: "TC-001", mappingType: "bogus" },
        { featureId: "" }
      ]),
      "utf8"
    );
    const loadedArray = await loadMappingsFile(arrayPath);
    assert.equal(loadedArray.mappings.length, 1);
    assert.equal(loadedArray.mappings[0]?.featureId, "PF-001");
    assert.equal(loadedArray.warnings.length, 2);
    assert.ok(loadedArray.warnings[0]?.includes("skipped invalid mapping at index 1"));

    const objectPath = path.join(workDir, "mappings-object.json");
    await writeFile(
      objectPath,
      JSON.stringify({
        mappings: [
          {
            featureId: "PF-002",
            caseId: "TC-002",
            mappingType: "semantic-suggestion",
            source: "ai",
            confidence: 0.9
          }
        ]
      }),
      "utf8"
    );
    const loadedObject = await loadMappingsFile(objectPath);
    assert.equal(loadedObject.mappings.length, 1);
    assert.equal(loadedObject.mappings[0]?.source, "ai");
    assert.equal(loadedObject.mappings[0]?.reviewStatus, undefined);

    const badMappingsPath = path.join(workDir, "bad-mappings.json");
    await writeFile(badMappingsPath, JSON.stringify({ items: [] }), "utf8");
    await assert.rejects(() => loadMappingsFile(badMappingsPath), /mappings array/);

    const recordsPath = path.join(workDir, "records.json");
    await writeFile(
      recordsPath,
      JSON.stringify({
        records: [
          {
            runId: "run-1",
            caseId: "TC-001",
            status: "PASS",
            startedAt: "2026-12-02T10:00:00Z",
            source: "autoqa"
          },
          { runId: "run-2", caseId: "TC-002", status: "bogus-status" },
          "not-a-record"
        ]
      }),
      "utf8"
    );
    const loadedRecords = await loadExecutionRecordsFile(recordsPath);
    assert.equal(loadedRecords.records.length, 1);
    assert.equal(loadedRecords.records[0]?.status, "passed");
    assert.equal(loadedRecords.records[0]?.engine, "ego");
    assert.equal(loadedRecords.warnings.length, 2);
    assert.ok(loadedRecords.warnings[0]?.includes("skipped invalid execution record at index 1"));

    const executionsPath = path.join(workDir, "executions.json");
    await writeFile(
      executionsPath,
      JSON.stringify([
        {
          runId: "run-3",
          caseId: "TC-003",
          status: "failed",
          startedAt: "2026-12-02T10:00:00Z",
          finishedAt: "2026-12-02T10:01:00Z",
          source: "import",
          evidence: [{ type: "screenshot", uri: "a.png" }]
        }
      ]),
      "utf8"
    );
    const loadedExecutions = await loadExecutionRecordsFile(executionsPath);
    assert.equal(loadedExecutions.records.length, 1);
    assert.equal(loadedExecutions.records[0]?.source, "import");
    assert.deepEqual(loadedExecutions.records[0]?.evidence, [
      { type: "screenshot", uri: "a.png" }
    ]);

    const badRecordsPath = path.join(workDir, "bad-records.json");
    await writeFile(badRecordsPath, JSON.stringify({ items: [] }), "utf8");
    await assert.rejects(() => loadExecutionRecordsFile(badRecordsPath), /records array/);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("CLI loads mappings, executions and runs-dir, writes HTML and prints trusted metrics", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p53-cli-"));
  try {
    const featureMapPath = path.join(workDir, "feature-map.json");
    const matrixPath = path.join(workDir, "matrix.json");
    const mappingsPath = path.join(workDir, "mappings.json");
    const executionsPath = path.join(workDir, "executions.json");
    const runsDir = path.join(workDir, "runs");
    const outPath = path.join(workDir, "out", "coverage.json");
    const mdPath = path.join(workDir, "out", "coverage.md");
    const htmlPath = path.join(workDir, "out", "coverage.html");
    await writeFile(
      featureMapPath,
      JSON.stringify({
        project: "p53-demo",
        features: [
          { id: "PF-001", label: "用户管理", type: "menu", route: "/users" },
          { id: "PF-002", label: "神秘控件", type: "button", route: "/mystery" }
        ]
      }),
      "utf8"
    );
    await writeFile(
      matrixPath,
      JSON.stringify({
        project: "p53-demo",
        requirements: [{ id: "R1", title: "用户管理", cases: ["TC-001"] }],
        cases: [
          {
            id: "TC-001",
            title: "用户管理列表查询",
            req: "R1",
            lastResult: "PASS",
            lastExecuted: "2026-11-01"
          },
          { id: "TC-002", title: "神秘流程验证" }
        ]
      }),
      "utf8"
    );
    await writeFile(
      mappingsPath,
      JSON.stringify([
        {
          featureId: "PF-002",
          caseId: "TC-002",
          mappingType: "manual",
          source: "user",
          reviewStatus: "confirmed",
          reason: "人工确认神秘控件"
        },
        { bad: true }
      ]),
      "utf8"
    );
    await writeFile(
      executionsPath,
      JSON.stringify({
        records: [
          {
            runId: "run-1",
            caseId: "TC-001",
            featureIds: ["PF-001"],
            status: "failed",
            startedAt: "2026-12-02T10:00:00Z",
            finishedAt: "2026-12-02T10:01:00Z",
            engine: "ego",
            source: "autoqa",
            evidence: [{ type: "screenshot", uri: "shot.png" }]
          }
        ]
      }),
      "utf8"
    );
    const runDir = path.join(runsDir, "p53-demo", "20261203-TC-001-rd");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      path.join(runDir, "result.json"),
      JSON.stringify({
        schemaVersion: "autoqa.run.v1",
        runId: "20261203-TC-001-rd",
        batchId: "P53",
        savedAt: "2026-12-03T10:01:00.000Z",
        summary: { batchId: "P53" },
        result: makeResult({
          caseId: "TC-001",
          title: "用户管理列表查询",
          project: "p53-demo",
          startedAt: "2026-12-03T10:00:00.000Z",
          finishedAt: "2026-12-03T10:00:05.000Z"
        })
      }),
      "utf8"
    );

    const result = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--mappings",
        mappingsPath,
        "--executions",
        executionsPath,
        "--runs-dir",
        runsDir,
        "--allow-legacy-executions",
        "false",
        "--allow-text-similarity",
        "true",
        "--out",
        outPath,
        "--md",
        mdPath,
        "--html",
        htmlPath,
        "--json"
      ],
      baseEnv()
    );
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stderr, /warn:.*skipped invalid mapping/);
    const report = JSON.parse(result.stdout) as {
      trustPolicy: { allowLegacyExecutions: boolean; allowTextSimilarity: boolean };
      lineage: {
        mappingPath: string | null;
        executionRecordPaths: string[];
        runsDir: string | null;
      };
      summary: {
        mappingCoverage: number;
        executionCoverage: number;
        featurePassCoverage: number;
        caseExecutionCoverage: number;
        executedCasePassRate: number;
        pendingMappingCount: number;
        formalStatsEligible: boolean;
      };
      mappings: Array<{ featureId: string; caseId: string; mappingType: string; reviewStatus: string }>;
      mappingSummary: { total: number; confirmed: number; pending: number };
      executionRecords: Array<{ runId: string; caseId: string; status: string }>;
      executionDataSummary: { totalRecords: number; trustedRecords: number; legacyCases: number };
      caseExecutions: Array<{ id: string; status: string; runId: string | null; batchId: string | null }>;
      features: Array<{
        id: string;
        status: string;
        trust: { mapped: boolean; executed: boolean; passed: boolean; executionStatus: string };
      }>;
      formalStats: { eligible: boolean; blockingIssueCount: number };
    };
    assert.equal(report.trustPolicy.allowLegacyExecutions, false);
    assert.equal(report.trustPolicy.allowTextSimilarity, true);
    assert.equal(report.lineage.mappingPath, mappingsPath);
    assert.deepEqual(report.lineage.executionRecordPaths, [executionsPath]);
    assert.equal(report.lineage.runsDir, runsDir);
    assert.equal(report.summary.mappingCoverage, 100);
    assert.equal(report.summary.executionCoverage, 50);
    assert.equal(report.summary.featurePassCoverage, 50);
    assert.equal(report.summary.caseExecutionCoverage, 50);
    assert.equal(report.summary.executedCasePassRate, 100);
    assert.equal(report.summary.pendingMappingCount, 0);
    assert.equal(report.summary.formalStatsEligible, true);
    assert.equal(report.mappingSummary.confirmed, 2);
    assert.equal(report.mappings.every((item) => item.reviewStatus === "confirmed"), true);
    assert.deepEqual(report.executionRecords.map((item) => item.runId).sort(), [
      "20261203-TC-001-rd",
      "run-1"
    ]);
    assert.equal(report.executionDataSummary.totalRecords, 2);
    assert.equal(report.executionDataSummary.trustedRecords, 2);
    assert.equal(report.executionDataSummary.legacyCases, 1);
    const tc1 = report.caseExecutions.find((item) => item.id === "TC-001");
    assert.equal(tc1?.status, "passed");
    assert.equal(tc1?.runId, "20261203-TC-001-rd");
    assert.equal(tc1?.batchId, "P53");
    const pf1 = report.features.find((item) => item.id === "PF-001");
    assert.equal(pf1?.trust.mapped, true);
    assert.equal(pf1?.trust.executed, true);
    assert.equal(pf1?.trust.passed, true);
    assert.equal(pf1?.trust.executionStatus, "passed");
    const pf2 = report.features.find((item) => item.id === "PF-002");
    assert.equal(pf2?.status, "MAPPED");
    assert.equal(pf2?.trust.mapped, true);
    assert.equal(pf2?.trust.executionStatus, "not-executed");
    assert.equal(report.formalStats.eligible, true);
    assert.equal(report.formalStats.blockingIssueCount, 0);

    assert.match(await readFile(outPath, "utf8"), /"mappingCoverage": 100/);
    const md = await readFile(mdPath, "utf8");
    assert.match(md, /五项可信指标/);
    assert.match(md, /## 执行证据链/);
    const html = await readFile(htmlPath, "utf8");
    assert.match(html, /<!doctype html>/);
    assert.match(html, /映射覆盖率/);
    assert.match(html, /100%/);
    assert.match(html, /20261203-TC-001-rd/);

    const badTrust = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--allow-legacy-executions",
        "maybe"
      ],
      baseEnv()
    );
    assert.equal(badTrust.code, 1);
    assert.match(badTrust.stderr, /--allow-legacy-executions must be true or false/);

    const badThreshold = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--text-similarity-threshold",
        "2"
      ],
      baseEnv()
    );
    assert.equal(badThreshold.code, 1);
    assert.match(badThreshold.stderr, /--text-similarity-threshold must be a number between 0 and 1/);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("P5.3.1 conservative defaults keep text similarity and legacy execution untrusted", () => {
  assert.deepEqual(DEFAULT_TRUST_POLICY, {
    allowTextSimilarity: false,
    textSimilarityThreshold: 0.72,
    allowStepAssertion: true,
    stepAssertionThreshold: 0.65,
    allowLegacyExecutions: false
  });

  const featureMap: FeatureMapInput = {
    features: [{ id: "PF-001", label: "用户管理", type: "menu", route: "/users" }]
  };
  const cases = [
    { id: "TC-001", title: "用户管理列表查询", lastResult: "PASS", lastExecuted: "2026-12-01" }
  ];
  const conservative = analyzeCoverageGap({ featureMap, cases });
  assert.equal(conservative.summary.covered, 1, "deterministic status remains compatible");
  assert.equal(conservative.summary.mappingCoverage, 0);
  assert.equal(conservative.summary.executionCoverage, 0);
  assert.equal(conservative.summary.featurePassCoverage, 0);
  assert.equal(conservative.summary.caseExecutionCoverage, 0);
  assert.equal(conservative.summary.executedCasePassRate, 0);
  assert.equal(conservative.summary.pendingMappingCount, 1);
  assert.equal(conservative.mappingSummary.confirmed, 0);
  assert.equal(conservative.mappingSummary.pending, 1);
  const conservativeFeature = conservative.features[0];
  assert.equal(conservativeFeature?.trust.mapped, false);
  assert.equal(conservativeFeature?.trust.executed, false);
  assert.equal(conservativeFeature?.trust.pendingReview, true);
  assert.deepEqual(conservativeFeature?.trust.pendingCaseIds, ["TC-001"]);
  assert.equal(conservativeFeature?.executionStatus, "not-executed");
  assert.equal(conservative.executionDataSummary.legacyCases, 1);
  assert.equal(conservative.executionDataSummary.legacyTrustedCases, 0);
  assert.equal(conservative.formalStats.eligible, true);
  assert.ok(conservative.recommendations.some((item) => item.includes("映射待人工确认")));

  const compat = analyzeCoverageGap({
    featureMap,
    cases,
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(compat.summary.mappingCoverage, 100);
  assert.equal(compat.summary.executionCoverage, 100);
  assert.equal(compat.summary.featurePassCoverage, 100);
  assert.equal(compat.summary.caseExecutionCoverage, 100);
  assert.equal(compat.summary.executedCasePassRate, 100);
  assert.equal(compat.summary.pendingMappingCount, 0);
  assert.equal(compat.features[0]?.trust.mapped, true);
  assert.equal(compat.features[0]?.trust.executed, true);
  assert.equal(compat.features[0]?.trust.passed, true);
  assert.equal(compat.executionDataSummary.legacyTrustedCases, 1);

  const buildMapping = (
    matchSource: "case" | "steps",
    score: number,
    trustPolicy: ReturnType<typeof resolveTrustPolicy>
  ) =>
    buildDeterministicMappings({
      feature: {
        id: "PF-X",
        label: "批量审批",
        type: "button",
        route: "/x",
        selector: "",
        href: "",
        method: null,
        source: "page-baseline",
        featureKey: "x",
        requirementIds: []
      },
      caseMatches: [
        {
          id: "TC-X",
          title: "批量审批流程",
          score,
          lastResult: null,
          req: null,
          matchSource,
          executed: false,
          outcome: null,
          executedAt: null,
          runId: null
        }
      ],
      caseTitles: new Map([["TC-X", { title: "批量审批流程", req: null }]]),
      requirements: [],
      trustPolicy,
      thresholds: { covered: 0.72, mapped: 0.55, ambiguous: 0.45, requirement: 0.6 }
    })[0];

  const textDefault = buildMapping("case", 0.9, resolveTrustPolicy());
  assert.equal(textDefault?.reviewStatus, "pending");
  const textEnabled = buildMapping("case", 0.9, resolveTrustPolicy({ allowTextSimilarity: true }));
  assert.equal(textEnabled?.reviewStatus, "confirmed");
  const stepBelowDefault = buildMapping("steps", 0.6, resolveTrustPolicy());
  assert.equal(stepBelowDefault?.reviewStatus, "pending");
  assert.match(stepBelowDefault?.mappingEvidence[0]?.description ?? "", /低于可信阈值/);
  const stepAboveDefault = buildMapping("steps", 0.66, resolveTrustPolicy());
  assert.equal(stepAboveDefault?.reviewStatus, "confirmed");
  const stepLegacyThreshold = buildMapping(
    "steps",
    0.6,
    resolveTrustPolicy({ stepAssertionThreshold: 0.55 })
  );
  assert.equal(stepLegacyThreshold?.reviewStatus, "confirmed");
});

test("P5.3.1 run store refuses to overwrite execution history with a duplicate runId", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p531-store-"));
  try {
    const storeDir = path.join(workDir, "records");
    const store = new ExecutionRecordStore(storeDir, () => new Date("2026-12-10T00:00:00.000Z"));
    const record: TestExecutionRecord = {
      runId: "run-history-1",
      caseId: "TC-001",
      featureIds: ["PF-001"],
      status: "passed",
      startedAt: "2026-12-10T10:00:00Z",
      finishedAt: "2026-12-10T10:00:05Z",
      durationMs: 5000,
      engine: "ego",
      source: "autoqa",
      evidence: [{ type: "screenshot", uri: "s.png" }],
      project: "proj"
    };
    const saved = await store.save(record);
    const originalText = await readFile(saved.recordPath, "utf8");
    const persisted = JSON.parse(originalText) as { savedAt: string; record: TestExecutionRecord };
    assert.equal(persisted.savedAt, "2026-12-10T00:00:00.000Z");

    const identical = await store.save({ ...record });
    assert.equal(identical.recordPath, saved.recordPath);
    assert.equal(await readFile(saved.recordPath, "utf8"), originalText, "idempotent save must not rewrite history");

    await assert.rejects(
      () => store.save({ ...record, status: "failed", failureReason: "overwrite attempt" }),
      /Duplicate execution runId "run-history-1": refusing to overwrite/
    );
    assert.equal(await readFile(saved.recordPath, "utf8"), originalText);
    const listed = await listExecutionRecords(storeDir);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.status, "passed");

    const sameRunOtherProject = await store.save({ ...record, project: "other" });
    assert.notEqual(sameRunOtherProject.recordPath, saved.recordPath);
    const allProjects = await listExecutionRecords(storeDir);
    assert.equal(allProjects.length, 2, "duplicate runIds across projects stay visible for integrity checks");
    assert.ok(allProjects.every((item) => item.runId === "run-history-1"));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("P5.3.1 CLI defaults to conservative trust policy and exposes opt-in flags", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p531-cli-"));
  try {
    const featureMapPath = path.join(workDir, "feature-map.json");
    const matrixPath = path.join(workDir, "matrix.json");
    await writeFile(
      featureMapPath,
      JSON.stringify({
        project: "p531-demo",
        features: [{ id: "PF-001", label: "用户管理", type: "menu", route: "/users" }]
      }),
      "utf8"
    );
    await writeFile(
      matrixPath,
      JSON.stringify({
        project: "p531-demo",
        requirements: [{ id: "R1", title: "用户管理", cases: ["TC-001"] }],
        cases: [
          {
            id: "TC-001",
            title: "用户管理列表查询",
            req: "R1",
            lastResult: "PASS",
            lastExecuted: "2026-12-01"
          }
        ]
      }),
      "utf8"
    );
    const defaultRun = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--out",
        path.join(workDir, "default.json"),
        "--json"
      ],
      baseEnv()
    );
    assert.equal(defaultRun.code, 0, defaultRun.stderr);
    const defaultReport = JSON.parse(defaultRun.stdout) as {
      trustPolicy: {
        allowTextSimilarity: boolean;
        textSimilarityThreshold: number;
        allowStepAssertion: boolean;
        stepAssertionThreshold: number;
        allowLegacyExecutions: boolean;
      };
      summary: { mappingCoverage: number; pendingMappingCount: number };
      executionDataSummary: { legacyTrustedCases: number };
    };
    assert.deepEqual(defaultReport.trustPolicy, {
      allowTextSimilarity: false,
      textSimilarityThreshold: 0.72,
      allowStepAssertion: true,
      stepAssertionThreshold: 0.65,
      allowLegacyExecutions: false
    });
    assert.equal(defaultReport.summary.mappingCoverage, 0);
    assert.equal(defaultReport.summary.pendingMappingCount, 1);
    assert.equal(defaultReport.executionDataSummary.legacyTrustedCases, 0);

    const optInRun = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--allow-text-similarity",
        "true",
        "--allow-legacy-executions",
        "true",
        "--out",
        path.join(workDir, "opt-in.json"),
        "--json"
      ],
      baseEnv()
    );
    assert.equal(optInRun.code, 0, optInRun.stderr);
    const optInReport = JSON.parse(optInRun.stdout) as {
      summary: {
        mappingCoverage: number;
        executionCoverage: number;
        pendingMappingCount: number;
      };
      executionDataSummary: { legacyTrustedCases: number };
    };
    assert.equal(optInReport.summary.mappingCoverage, 100);
    assert.equal(optInReport.summary.executionCoverage, 100);
    assert.equal(optInReport.summary.pendingMappingCount, 0);
    assert.equal(optInReport.executionDataSummary.legacyTrustedCases, 1);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
