import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { QualityAssessmentAgent } from "../src/agents/quality-assessment/agent.js";
import { planRetest } from "../src/agents/quality-assessment/retest-planner.js";
import type { QualityAssessment, QualityCoverageGap } from "../src/agents/quality-assessment/types.js";
import { TestReportAgent } from "../src/agents/test-report/agent.js";
import type { TestReport, TestReportAgentInput } from "../src/agents/test-report/types.js";
import { createAgentContext } from "../src/agents/base/agent-context.js";
import { getSchemaValidator } from "../src/agents/base/schema-validator.js";
import type { ExecutionCaseResultRecord, ExecutionSummaryFile } from "../src/agents/test-execution/types.js";
import type { TestCasesFile } from "../src/agents/test-design/types.js";
import type { AssertionResult, AssertionSpec, TestCase, TestResult } from "../src/core/types.js";
import type { FailureCategory } from "../src/judgment/failure-classifier.js";
import type { TestEvent } from "../src/events/types.js";
import {
  BASE_URL,
  makeTempDir,
  prepareDesignPipeline,
  writeJson,
  type DesignPipelineArtifacts
} from "./p7-helpers.js";

const qualitySchema = getSchemaValidator<QualityAssessment>("quality-assessment.schema.json");
const retestSchema = getSchemaValidator<Record<string, unknown>>("retest-request.schema.json");
const reportSchema = getSchemaValidator<TestReport>("test-report.schema.json");

interface A5Run {
  assessment: QualityAssessment;
  retestRequest?: Record<string, unknown>;
  execution: ExecutionSummaryFile;
}

async function runA5(
  pipeline: DesignPipelineArtifacts,
  executionFile: string,
  artifactsDir: string,
  overrides: Record<string, unknown> = {}
): Promise<A5Run> {
  const agent = new QualityAssessmentAgent();
  const result = await agent.run(
    {
      requirementsFile: pipeline.requirementsFile,
      explorationFile: pipeline.explorationFile,
      scenariosFile: pipeline.scenariosFile,
      casesFile: pipeline.casesFile,
      coverageFile: pipeline.coverageFile,
      gapsFile: pipeline.gapsFile,
      executionFile,
      maxRounds: 3,
      ...overrides
    },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "quality_assessment",
      stage: "QUALITY_ASSESSMENT",
      round: 1,
      workspaceDir: pipeline.workspaceDir,
      artifactsDir
    })
  );
  assert.equal(result.status, "completed", result.warnings.join(" | "));
  const assessment = JSON.parse(await readFile(path.join(artifactsDir, "quality-assessment.json"), "utf8")) as QualityAssessment;
  assert.equal(qualitySchema(assessment).ok, true);
  let retestRequest: Record<string, unknown> | undefined;
  try {
    retestRequest = JSON.parse(await readFile(path.join(artifactsDir, "retest-request.json"), "utf8")) as Record<string, unknown>;
  } catch {
    retestRequest = undefined;
  }
  if (retestRequest) assert.equal(retestSchema(retestRequest).ok, true);
  const execution = JSON.parse(await readFile(executionFile, "utf8")) as ExecutionSummaryFile;
  return { assessment, ...(retestRequest ? { retestRequest } : {}), execution };
}

async function runA6(
  pipeline: DesignPipelineArtifacts,
  executionFile: string,
  qualityFile: string,
  outputDir: string
): Promise<TestReport> {
  const agent = new TestReportAgent();
  const input: TestReportAgentInput = {
    requirementsFile: pipeline.requirementsFile,
    explorationFile: pipeline.explorationFile,
    scenariosFile: pipeline.scenariosFile,
    casesFile: pipeline.casesFile,
    executionFile,
    qualityFile,
    coverageFile: pipeline.coverageFile,
    gapsFile: pipeline.gapsFile,
    feature: "任务管理",
    author: "tester",
    origin: "unit-test",
    env: "test",
    outputDir
  };
  const result = await agent.run(
    input,
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "test_report",
      stage: "TEST_REPORT",
      round: 1,
      workspaceDir: pipeline.workspaceDir,
      artifactsDir: outputDir
    })
  );
  assert.equal(result.status, "completed");
  const report = JSON.parse(await readFile(path.join(outputDir, "test-report.json"), "utf8")) as TestReport;
  assert.equal(reportSchema(report).ok, true);
  return report;
}

function assertion(type: string, status: "passed" | "failed" = "passed"): AssertionResult {
  return { assertion: { type } as AssertionSpec, status, message: status === "passed" ? "ok" : "failed" };
}

function explainAssertion(type: string, message: string): AssertionResult {
  return { assertion: { type } as AssertionSpec, status: "failed", message };
}

async function makeEvidenceFiles(
  dir: string,
  caseId: string,
  kinds: Array<"screenshot" | "snapshot">
): Promise<TestResult["evidence"]> {
  const evidenceDir = path.join(dir, "evidence", caseId);
  await mkdir(evidenceDir, { recursive: true });
  const records: TestResult["evidence"] = [];
  for (const kind of kinds) {
    const filePath = path.join(evidenceDir, kind === "screenshot" ? "shot.png" : "snap.txt");
    await writeFile(filePath, kind === "screenshot" ? "png-bytes" : "snapshot", "utf8");
    records.push({ id: `${caseId}-${kind}`, kind, path: filePath, capturedAt: "2026-12-24T00:00:00.000Z" });
  }
  return records;
}

interface PersistOptions {
  assertTypes?: string[];
  status?: "passed" | "failed";
  events?: TestEvent[];
  diagnosisCategory?: FailureCategory;
  evidenceKinds?: Array<"screenshot" | "snapshot">;
  evidencePath?: string;
  omitSnapshot?: boolean;
}

async function persistRecord(
  pipeline: DesignPipelineArtifacts,
  dir: string,
  testCase: TestCase,
  options: PersistOptions = {}
): Promise<ExecutionCaseResultRecord> {
  const scenarioId = pipeline.cases.caseScenarioMap[testCase.id];
  const status = options.status ?? "passed";
  const assertTypes = options.assertTypes ?? (status === "failed" ? [] : ["form-value"]);
  const assertions = status === "failed" ? assertTypes.map((type) => explainAssertion(type, "断言失败")) : assertTypes.map((type) => assertion(type));
  let evidence: TestResult["evidence"] = [];
  if (options.evidenceKinds !== undefined) {
    evidence = await makeEvidenceFiles(dir, testCase.id, options.evidenceKinds).catch(() => []);
  } else if (status === "passed") {
    evidence = await makeEvidenceFiles(dir, testCase.id, ["screenshot", "snapshot"]);
  } else {
    evidence = [{ id: `${testCase.id}-snapshot`, kind: "snapshot", capturedAt: "2026-12-24T00:00:00.000Z" }];
  }
  if (options.evidencePath !== undefined) {
    const overridePath = options.evidencePath;
    evidence = evidence.map((item) => ({ ...item, path: overridePath }));
  }
  if (options.omitSnapshot) {
    evidence = evidence.filter((item) => item.kind !== "snapshot");
  }
  const runId = `demo-local-R1-${testCase.id}`;
  const result: TestResult = {
    runId,
    caseId: testCase.id,
    title: testCase.title,
    project: "demo",
    environment: "test",
    priority: testCase.priority,
    status,
    startedAt: "2026-12-24T00:00:00.000Z",
    finishedAt: "2026-12-24T00:00:01.000Z",
    durationMs: 1000,
    steps: [],
    assertions,
    evidence,
    ...(options.events !== undefined ? { events: options.events } : {}),
    ...(options.diagnosisCategory !== undefined
      ? {
          diagnosis: {
            category: options.diagnosisCategory,
            summary: `分类测试：${options.diagnosisCategory}`,
            relatedEventIds: [],
            indicators: [options.diagnosisCategory],
            confidence: "high" as const
          }
        }
      : {})
  };
  const resultDir = path.join(dir, "runs", testCase.id);
  await mkdir(resultDir, { recursive: true });
  const resultPath = path.join(resultDir, "result.json");
  await writeFile(resultPath, `${JSON.stringify({ schemaVersion: 1, runId, savedAt: result.startedAt, result }, null, 2)}\n`, "utf8");
  const failedAssertionCount = assertions.filter((item) => item.status === "failed").length;
  return {
    caseId: testCase.id,
    title: testCase.title,
    priority: testCase.priority,
    risk: testCase.risk,
    ...(scenarioId !== undefined ? { scenarioId } : {}),
    runId,
    status,
    environment: "test",
    evidenceCount: evidence.length,
    assertionCount: assertions.length,
    failedAssertionCount,
    resultPath,
    evidencePaths: evidence.map((item) => item.path).filter((item): item is string => typeof item === "string")
  };
}

function buildSummary(records: ExecutionCaseResultRecord[], extra: Partial<ExecutionSummaryFile> = {}): ExecutionSummaryFile {
  return {
    schemaVersion: 1,
    projectId: "demo",
    taskId: "demo-local",
    round: 1,
    generatedAt: "2026-12-24T00:00:00.000Z",
    environment: "test",
    baseUrl: BASE_URL,
    counts: {
      total: records.length,
      passed: records.filter((item) => item.status === "passed").length,
      failed: records.filter((item) => item.status === "failed").length,
      blocked: records.filter((item) => item.status === "blocked").length,
      skipped: records.filter((item) => item.status === "skipped").length,
      executed: records.filter((item) => item.status === "passed" || item.status === "failed").length,
      reused: records.filter((item) => item.reused === true).length
    },
    requiresApproval: [],
    results: records,
    warnings: [],
    unknowns: [],
    ...extra
  };
}

function event(id: string, type: TestEvent["type"], status?: number): TestEvent {
  return {
    id,
    runId: "run",
    caseId: "CASE",
    type,
    timestamp: "2026-12-24T00:00:00.000Z",
    ...(type === "network.response" && status !== undefined ? { status, url: `${BASE_URL}/api/x`, method: "POST" } : {})
  };
}

// ---------------------------------------------------------------------------
// Assertion strength: unverified_business
// ---------------------------------------------------------------------------

test("P7.1 A5 marks structural-only passes as unverified_business, routes business assertions and keeps UX structural passes", async () => {
  const dir = await makeTempDir("autoqa-p71-a5-weak-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const cases = pipeline.cases.cases;
  const byId = new Map(cases.map((item) => [item.id, item]));
  const functionalCase = byId.get("TC-FEAT-001-01");
  const dataCase = byId.get("TC-FEAT-001-04");
  const uxCase = byId.get("TC-FEAT-001-05");
  assert.ok(functionalCase && dataCase && uxCase);

  // TC-FEAT-001-01 (functional, P1) and TC-FEAT-001-04 (data_consistency, P1) only pass structural assertions.
  const runDir = path.join(dir, "execution-weak");
  const records: ExecutionCaseResultRecord[] = [];
  for (const testCase of cases) {
    if (testCase.id === functionalCase.id || testCase.id === dataCase.id) {
      records.push(await persistRecord(pipeline, runDir, testCase, { assertTypes: ["visible"] }));
    } else if (testCase.id === uxCase.id) {
      records.push(await persistRecord(pipeline, runDir, testCase, { assertTypes: ["visible"] }));
    } else {
      records.push(await persistRecord(pipeline, runDir, testCase, { assertTypes: ["form-value", "text"] }));
    }
  }
  const executionFile = await writeJson(path.join(dir, "execution-weak.json"), buildSummary(records));
  const weak = await runA5(pipeline, executionFile, path.join(pipeline.workspaceDir, "quality-weak"));

  assert.equal(weak.assessment.summary.unverifiedBusiness, 2);
  assert.equal(weak.assessment.summary.weakAssertionPasses, 2);
  assert.deepEqual(
    [...((weak.assessment.summary.unverifiedBusinessCaseIds as string[]) ?? [])].sort(),
    [dataCase.id, functionalCase.id].sort()
  );
  const weakIssue = weak.assessment.automationIssues.find((issue) => issue.category === "weak_assertion_pass");
  assert.ok(weakIssue);
  assert.equal(weakIssue?.falsePositiveRisk, true);
  assert.ok(weakIssue?.caseId === functionalCase.id || weakIssue?.caseId === dataCase.id);
  // UX structural pass is allowed and is not flagged.
  assert.equal(weak.assessment.automationIssues.some((issue) => issue.category === "weak_assertion_pass" && issue.caseId === uxCase.id), false);
  // P0/P1 weak passes block the gate.
  assert.equal(weak.assessment.gate.passed, false);
  assert.ok(weak.assessment.gate.blockers.some((item) => item.includes(functionalCase.id) && item.includes("业务结果未验证")));
  assert.ok(weak.assessment.gate.blockers.some((item) => item.includes(dataCase.id) && item.includes("业务结果未验证")));
  assert.ok((weak.assessment.qualityConclusion ?? "").includes("业务结果未验证"));
  // Closable gaps with original dimensions and write risk/cleanup metadata.
  const functionalGap = weak.assessment.coverageGaps.find(
    (gap) =>
      gap.featureId === "FEAT-001" &&
      gap.requiresBusinessAssertion === true &&
      gap.dimension === "functional" &&
      gap.missingScenario.includes(functionalCase.title)
  );
  assert.ok(functionalGap);
  assert.equal(functionalGap?.closable, true);
  assert.equal(functionalGap?.dimension, "functional");
  assert.equal(functionalGap?.sourceDimension, "functional");
  assert.ok(functionalGap?.riskNotes && functionalGap?.dataCleanupPlan);
  assert.equal(weak.assessment.retestRequested, true);
  const requestGaps = (weak.retestRequest?.gaps ?? []) as Array<Record<string, unknown>>;
  const retestFunctional = requestGaps.find((gap) => gap.missingScenario === functionalGap?.missingScenario);
  assert.ok(retestFunctional);
  assert.equal(retestFunctional?.category, "functional");
  assert.equal(retestFunctional?.sourceDimension, "functional");
  assert.equal(retestFunctional?.requiresBusinessAssertion, true);
  assert.ok(typeof retestFunctional?.suggestedAction === "string" && String(retestFunctional.suggestedAction).includes("业务结果断言"));
  assert.ok(retestFunctional?.riskNotes && retestFunctional?.dataCleanupPlan);
  // data_consistency gap keeps its original dimension instead of falling back to functional.
  const retestData = requestGaps.find(
    (gap) => String(gap.missingScenario).includes(dataCase.title) && gap.requiresBusinessAssertion === true
  );
  assert.ok(retestData);
  assert.equal(retestData?.category, "data_consistency");
  assert.equal(retestData?.sourceDimension, "data_consistency");

  // A6 report linkage: unverified_business is not counted as passed.
  const report = await runA6(pipeline, executionFile, path.join(pipeline.workspaceDir, "quality-weak", "quality-assessment.json"), path.join(pipeline.workspaceDir, "report-weak"));
  const counts = report.metrics.counts as Record<string, number>;
  assert.equal(counts.passed, cases.length - 2);
  const passRate = report.metrics.testPassRate as { executed: number; passed: number; rate: number };
  assert.equal(passRate.passed, cases.length - 2);
  assert.equal(passRate.rate, Math.round(((cases.length - 2) / cases.length) * 10000) / 10000);
  const overviewExecution = (report.overview as { execution: { passed: number; unverifiedBusiness: number } }).execution;
  assert.equal(overviewExecution.passed, cases.length - 2);
  assert.equal(overviewExecution.unverifiedBusiness, 2);

  // P2 weak pass only discloses (no blocker) and still requests a retest with business assertion.
  const casesCopy = JSON.parse(await readFile(pipeline.casesFile, "utf8")) as TestCasesFile;
  const p2Cases: TestCasesFile = {
    ...casesCopy,
    cases: casesCopy.cases.map((item) => (item.id === functionalCase.id ? { ...item, priority: "P2" } : item))
  };
  const p2CasesFile = await writeJson(path.join(dir, "cases-p2.json"), p2Cases);
  const p2RunDir = path.join(dir, "execution-p2");
  const p2Records: ExecutionCaseResultRecord[] = [];
  for (const testCase of cases) {
    const record = await persistRecord(pipeline, p2RunDir, testCase, {
      assertTypes: testCase.id === functionalCase.id ? ["visible"] : ["form-value", "text"]
    });
    p2Records.push(testCase.id === functionalCase.id ? { ...record, priority: "P2" } : record);
  }
  const p2ExecutionFile = await writeJson(path.join(dir, "execution-p2.json"), buildSummary(p2Records));
  const p2 = await runA5(pipeline, p2ExecutionFile, path.join(pipeline.workspaceDir, "quality-p2"), { casesFile: p2CasesFile });
  assert.equal(p2.assessment.summary.unverifiedBusiness, 1);
  assert.equal(p2.assessment.gate.passed, true, p2.assessment.gate.blockers.join(" | "));
  assert.ok(p2.assessment.gate.disclosures.some((item) => item.includes(functionalCase.id) && item.includes("业务结果未验证")));
  assert.equal(p2.assessment.retestRequested, true);
});

test("P7.1 A5 accepts business assertions (form-value/attribute/network-status/response-field/text) as verified passes", async () => {
  const dir = await makeTempDir("autoqa-p71-a5-business-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const cases = pipeline.cases.cases;
  const businessAssertions: Record<string, string[]> = {
    "TC-FEAT-001-01": ["form-value", "attribute", "network-status", "response-field", "text"],
    "TC-FEAT-001-02": ["form-value", "text"],
    "TC-FEAT-001-03": ["form-value", "attribute"],
    "TC-FEAT-001-04": ["text", "network-status"],
    "TC-FEAT-001-05": ["visible"]
  };
  const runDir = path.join(dir, "execution-business");
  const records: ExecutionCaseResultRecord[] = [];
  for (const testCase of cases) {
    records.push(
      await persistRecord(pipeline, runDir, testCase, { assertTypes: businessAssertions[testCase.id] ?? ["text"] })
    );
  }
  const executionFile = await writeJson(path.join(dir, "execution-business.json"), buildSummary(records));
  const quality = await runA5(pipeline, executionFile, path.join(pipeline.workspaceDir, "quality-business"));
  assert.equal(quality.assessment.summary.unverifiedBusiness, 0);
  assert.equal(quality.assessment.summary.weakAssertionPasses, 0);
  assert.equal(quality.assessment.automationIssues.some((issue) => issue.category === "weak_assertion_pass"), false);
  assert.equal(quality.assessment.defects.length, 0);
  assert.equal(quality.assessment.gate.passed, true, quality.assessment.gate.blockers.join(" | "));
  assert.equal(quality.assessment.retestRequested, false);
});

// ---------------------------------------------------------------------------
// Evidence integrity and consistency
// ---------------------------------------------------------------------------

test("P7.1 A5 evidence review detects missing evidence files/kinds and result/summary inconsistencies", async () => {
  const dir = await makeTempDir("autoqa-p71-a5-evidence-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const cases = pipeline.cases.cases;

  // 1) Missing snapshot kind -> evidence_missing issue with details, non-closable gap.
  const missingKindDir = path.join(dir, "execution-missing-kind");
  const missingKindRecords: ExecutionCaseResultRecord[] = [];
  for (const testCase of cases) {
    missingKindRecords.push(
      await persistRecord(pipeline, missingKindDir, testCase, {
        assertTypes: ["form-value"],
        omitSnapshot: testCase.id === cases[0]!.id
      })
    );
  }
  const missingKindFile = await writeJson(path.join(dir, "execution-missing-kind.json"), buildSummary(missingKindRecords));
  const missingKind = await runA5(pipeline, missingKindFile, path.join(pipeline.workspaceDir, "quality-missing-kind"));
  const kindIssue = missingKind.assessment.automationIssues.find((issue) => issue.category === "evidence_missing");
  assert.ok(kindIssue);
  assert.ok(kindIssue?.description?.includes("snapshot"));
  assert.equal(missingKind.assessment.gate.passed, false);
  const kindGap = missingKind.assessment.coverageGaps.find((gap) => gap.missingScenario.includes("缺少证据") && gap.featureId === "FEAT-001");
  assert.equal(kindGap?.closable, false);
  assert.equal(missingKind.assessment.retestRequested, false);

  // 2) Screenshot path does not exist -> evidence_missing mentions missing file.
  const badPathDir = path.join(dir, "execution-bad-path");
  const badPathRecords: ExecutionCaseResultRecord[] = [];
  for (const testCase of cases) {
    badPathRecords.push(
      await persistRecord(pipeline, badPathDir, testCase, {
        assertTypes: ["form-value"],
        ...(testCase.id === cases[0]!.id ? { evidencePath: path.join(dir, "does-not-exist.png") } : {})
      })
    );
  }
  const badPathFile = await writeJson(path.join(dir, "execution-bad-path.json"), buildSummary(badPathRecords));
  const badPath = await runA5(pipeline, badPathFile, path.join(pipeline.workspaceDir, "quality-bad-path"));
  const pathIssue = badPath.assessment.automationIssues.find((issue) => issue.category === "evidence_missing");
  assert.ok(pathIssue);
  assert.ok(pathIssue?.description?.includes("does-not-exist.png"));
  assert.equal(badPath.assessment.gate.passed, false);

  // 3) Summary evidenceCount disagrees with result.json -> result_inconsistency issue + blocker.
  const mismatchDir = path.join(dir, "execution-mismatch");
  const mismatchRecords: ExecutionCaseResultRecord[] = [];
  for (const testCase of cases) {
    const record = await persistRecord(pipeline, mismatchDir, testCase, { assertTypes: ["form-value"] });
    mismatchRecords.push(testCase.id === cases[0]!.id ? { ...record, evidenceCount: 5 } : record);
  }
  const mismatchFile = await writeJson(path.join(dir, "execution-mismatch.json"), buildSummary(mismatchRecords));
  const mismatch = await runA5(pipeline, mismatchFile, path.join(pipeline.workspaceDir, "quality-mismatch"));
  const inconsistency = mismatch.assessment.automationIssues.find((issue) => issue.category === "result_inconsistency");
  assert.ok(inconsistency);
  assert.equal(inconsistency?.falsePositiveRisk, true);
  assert.ok(inconsistency?.description?.includes("evidenceCount"));
  assert.equal(mismatch.assessment.summary.resultInconsistencies, 1);
  assert.equal(mismatch.assessment.summary.evidenceIssues, 1);
  assert.equal(mismatch.assessment.gate.passed, false);
  assert.ok(mismatch.assessment.gate.blockers.some((item) => item.includes("不一致")));
  const inconsistencyGap = mismatch.assessment.coverageGaps.find((gap) => gap.missingScenario.includes("不一致"));
  assert.equal(inconsistencyGap?.closable, false);
  assert.equal(mismatch.assessment.retestRequested, false);
});

// ---------------------------------------------------------------------------
// Defect classification matrix
// ---------------------------------------------------------------------------

test("P7.1 A5 classifies defects with the knowledge matrix (401/403, 404, 5xx, network failure, console/page error)", async () => {
  const dir = await makeTempDir("autoqa-p71-a5-matrix-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const cases = pipeline.cases.cases;
  const byId = new Map(cases.map((item) => [item.id, item]));
  const functional = byId.get("TC-FEAT-001-01");
  const exception = byId.get("TC-FEAT-001-02");
  const boundary = byId.get("TC-FEAT-001-03");
  const data = byId.get("TC-FEAT-001-04");
  const ux = byId.get("TC-FEAT-001-05");
  assert.ok(functional && exception && boundary && data && ux);

  const matrixDir = path.join(dir, "execution-matrix");
  const records: ExecutionCaseResultRecord[] = [];
  // 401 on functional -> SECURITY
  records.push(
    await persistRecord(pipeline, matrixDir, functional, {
      status: "failed",
      diagnosisCategory: "http_error",
      events: [event("evt-401", "network.response", 401)]
    })
  );
  // 404 on exception -> FUNC
  records.push(
    await persistRecord(pipeline, matrixDir, exception, {
      status: "failed",
      diagnosisCategory: "http_error",
      events: [event("evt-404", "network.response", 404)]
    })
  );
  // 500 on boundary -> ENVIRONMENT
  records.push(
    await persistRecord(pipeline, matrixDir, boundary, {
      status: "failed",
      diagnosisCategory: "http_error",
      events: [event("evt-500", "network.response", 500)]
    })
  );
  // 500 on data_consistency -> DATA
  records.push(
    await persistRecord(pipeline, matrixDir, data, {
      status: "failed",
      diagnosisCategory: "http_error",
      events: [event("evt-data-500", "network.response", 500)]
    })
  );
  // console error on ux -> UX
  records.push(
    await persistRecord(pipeline, matrixDir, ux, {
      status: "failed",
      diagnosisCategory: "console_error",
      events: [event("evt-console", "console.error")]
    })
  );
  // network failure on an extra functional case -> ENVIRONMENT
  records.push(
    await persistRecord(
      pipeline,
      matrixDir,
      {
        id: "TC-EXTRA-01",
        title: "网络失败分类",
        project: "demo",
        environment: "test",
        priority: "P2",
        risk: "safe",
        steps: [],
        assertions: []
      },
      {
        status: "failed",
        diagnosisCategory: "network_failure",
        events: [event("evt-netfail", "network.failed")]
      }
    )
  );
  const executionFile = await writeJson(path.join(dir, "execution-matrix.json"), buildSummary(records));
  const quality = await runA5(pipeline, executionFile, path.join(pipeline.workspaceDir, "quality-matrix"));
  const categoryOf = (caseId: string): string | undefined =>
    quality.assessment.defects.find((defect) => defect.caseId === caseId)?.category;
  assert.equal(categoryOf(functional.id), "SECURITY");
  assert.equal(categoryOf(exception.id), "FUNC");
  assert.equal(categoryOf(boundary.id), "ENVIRONMENT");
  assert.equal(categoryOf(data.id), "DATA");
  assert.equal(categoryOf(ux.id), "UX");
  assert.equal(categoryOf("TC-EXTRA-01"), "ENVIRONMENT");
  assert.equal(quality.assessment.defects.length, 6);
  // 403 also maps to SECURITY.
  const forbiddenDir = path.join(dir, "execution-forbidden");
  const forbiddenRecord = await persistRecord(pipeline, forbiddenDir, functional, {
    status: "failed",
    diagnosisCategory: "http_error",
    events: [event("evt-403", "network.response", 403)]
  });
  const forbiddenFile = await writeJson(path.join(dir, "execution-forbidden.json"), buildSummary([forbiddenRecord]));
  const forbidden = await runA5(pipeline, forbiddenFile, path.join(pipeline.workspaceDir, "quality-forbidden"));
  assert.equal(forbidden.assessment.defects[0]?.category, "SECURITY");
  // Passed case with a 5xx signal event -> ENVIRONMENT signal defect.
  const signalDir = path.join(dir, "execution-signal");
  const signalRecord = await persistRecord(pipeline, signalDir, data, {
    assertTypes: ["text"],
    events: [event("evt-signal-500", "network.response", 500)]
  });
  const signalFile = await writeJson(path.join(dir, "execution-signal.json"), buildSummary([signalRecord]));
  const signal = await runA5(pipeline, signalFile, path.join(pipeline.workspaceDir, "quality-signal"));
  assert.equal(signal.assessment.defects[0]?.category, "DATA");
  assert.ok(signal.assessment.defects[0]?.title.includes("[DATA]"));
});

// ---------------------------------------------------------------------------
// Gap analysis inputs, retest metadata and environment disclosure
// ---------------------------------------------------------------------------

test("P7.1 A5 loads design gaps/coverage matrix, discloses capability gaps and environment fingerprint mismatches", async () => {
  const dir = await makeTempDir("autoqa-p71-a5-gaps-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const cases = pipeline.cases.cases;
  const runDir = path.join(dir, "execution-gaps");
  const records: ExecutionCaseResultRecord[] = [];
  for (const testCase of cases) {
    records.push(await persistRecord(pipeline, runDir, testCase, { assertTypes: ["form-value"] }));
  }
  // Simulate a design coverage matrix with missing cells and a failing design gate.
  const coverage = JSON.parse(await readFile(pipeline.coverageFile, "utf8")) as Record<string, unknown>;
  const stats = coverage.stats as Record<string, unknown>;
  const gate = coverage.gate as Record<string, unknown>;
  const modifiedCoverageFile = await writeJson(path.join(dir, "coverage-missing.json"), {
    ...coverage,
    stats: { ...stats, missingCells: 2 },
    gate: { ...gate, passed: false }
  });
  // Environment fingerprint mismatch between summary and one record.
  const summary = buildSummary(records, {
    environmentFingerprint: "summary-fp",
    warnings: ["上一轮执行摘要执行环境指纹不一致（old → new），不复用上一轮执行结果"]
  });
  summary.results = summary.results.map((record, index) =>
    index === 0 ? { ...record, environmentFingerprint: "record-fp" } : { ...record, environmentFingerprint: "summary-fp" }
  );
  const executionFile = await writeJson(path.join(dir, "execution-gaps.json"), summary);
  const quality = await runA5(pipeline, executionFile, path.join(pipeline.workspaceDir, "quality-gaps"), {
    coverageFile: modifiedCoverageFile
  });

  const capabilities = quality.assessment.summary.unsupportedCapabilities as string[];
  assert.ok(Array.isArray(capabilities) && capabilities.includes("CAP-ACCOUNT-CONTEXT"));
  assert.ok(quality.assessment.gate.disclosures.some((item) => item.includes("设计能力缺口") && item.includes("CAP-ACCOUNT-CONTEXT")));
  assert.ok(quality.assessment.gate.disclosures.some((item) => item.includes("测试设计覆盖矩阵存在 2 个缺口单元格") && item.includes("未通过")));
  assert.ok(quality.assessment.gate.disclosures.some((item) => item.includes("执行环境校验") && item.includes("环境指纹")));
  assert.ok(quality.assessment.gate.disclosures.some((item) => item.includes("执行环境指纹不一致") && item.includes(cases[0]!.id)));
  // Missing business_logic scenario gap (design) still routes with original dimension and write metadata.
  const businessLogicGap = quality.assessment.coverageGaps.find((gap) => gap.category === "business_logic" && gap.closable === true);
  if (businessLogicGap) {
    assert.equal(businessLogicGap.dimension, "business_logic");
    assert.equal(businessLogicGap.sourceDimension, "business_logic");
  }
  assert.equal(quality.assessment.gate.passed, true, quality.assessment.gate.blockers.join(" | "));
});

test("P7.1 A5 retest planner does not re-request an execution gap already mapped and requested in the previous round", () => {
  const gap: QualityCoverageGap = {
    gapId: "GAP-001",
    featureId: "FEAT-004",
    dimension: "functional",
    sourceDimension: "functional",
    missingScenario: "用例「意见反馈 - 正常流程」仅通过页面结构断言（visible/count 等），业务结果未验证",
    category: "execution",
    severity: "high",
    closable: true,
    requiresBusinessAssertion: true,
    suggestedAction: "为用例补充 DSL v0.4 业务结果断言或人工验证业务结果"
  };
  const first = planRetest({ round: 1, maxRounds: 3, gaps: [gap], previousGapKeys: new Set() });
  assert.equal(first.retestRequested, true);
  const request = first.request;
  assert.ok(request);
  assert.equal(request.gaps.length, 1);
  // The retest request stores the mapped scenario dimension, while the review gap keeps category "execution".
  assert.equal(request.gaps[0]?.category, "functional");
  assert.equal(request.gaps[0]?.requiresBusinessAssertion, true);
  const previousKeys = new Set(
    request.gaps.map((item) => `${item.featureId}|${item.category}|${item.missingScenario}`)
  );
  const second = planRetest({ round: 2, maxRounds: 3, gaps: [gap], previousGapKeys: previousKeys });
  assert.equal(second.retestRequested, false);
  assert.equal(second.budgetExhausted, false);
  assert.equal(second.request, undefined);
  assert.equal(second.reason, "剩余的 1 项缺口已在之前的补测请求中提出，未发现新的可补测缺口");
});
