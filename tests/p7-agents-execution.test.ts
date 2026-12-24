import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { AIAssist } from "../src/ai/index.js";
import { createAgentContext } from "../src/agents/base/agent-context.js";
import { getSchemaValidator } from "../src/agents/base/schema-validator.js";
import { TestExecutionAgent } from "../src/agents/test-execution/agent.js";
import type {
  ExecutionCaseResultRecord,
  ExecutionSummaryFile,
  TestExecutionAgentInput
} from "../src/agents/test-execution/types.js";
import { QualityAssessmentAgent } from "../src/agents/quality-assessment/agent.js";
import type { QualityAssessment } from "../src/agents/quality-assessment/types.js";
import { TestReportAgent } from "../src/agents/test-report/agent.js";
import type { TestReport, TestReportAgentInput } from "../src/agents/test-report/types.js";
import type { TestCase } from "../src/core/types.js";
import {
  BASE_URL,
  alwaysFails,
  createFakePage,
  createFakeRuntime,
  makeTempDir,
  prepareDesignPipeline,
  providerFrom,
  writeJson,
  type DesignPipelineArtifacts
} from "./p7-helpers.js";

const qualitySchema = getSchemaValidator<QualityAssessment>("quality-assessment.schema.json");
const reportSchema = getSchemaValidator<TestReport>("test-report.schema.json");
const retestRequestSchema = getSchemaValidator<Record<string, unknown>>("retest-request.schema.json");

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function runA4(
  pipeline: DesignPipelineArtifacts,
  overrides: Partial<TestExecutionAgentInput> = {},
  contextOverrides: { artifactsDir?: string; round?: number; taskId?: string; signal?: AbortSignal; ai?: AIAssist } = {}
): Promise<{
  result: Awaited<ReturnType<TestExecutionAgent["run"]>>;
  artifactsDir: string;
  summary: ExecutionSummaryFile;
}> {
  const artifactsDir = contextOverrides.artifactsDir ?? path.join(pipeline.workspaceDir, "test-execution");
  const agent = new TestExecutionAgent();
  const input: TestExecutionAgentInput = {
    casesFile: pipeline.casesFile,
    baseUrl: BASE_URL,
    environment: "test",
    ...overrides
  };
  const result = await agent.run(
    input,
    createAgentContext({
      projectId: "demo",
      taskId: contextOverrides.taskId ?? "demo-local",
      agentType: "test_execution",
      stage: "TEST_EXECUTION",
      round: contextOverrides.round ?? 1,
      workspaceDir: pipeline.workspaceDir,
      artifactsDir,
      ...(contextOverrides.signal !== undefined ? { signal: contextOverrides.signal } : {}),
      ...(contextOverrides.ai !== undefined ? { ai: contextOverrides.ai } : {})
    })
  );
  const summary = JSON.parse(await readFile(path.join(artifactsDir, "execution-summary.json"), "utf8")) as ExecutionSummaryFile;
  return { result, artifactsDir, summary };
}

function cautionCaseIds(pipeline: DesignPipelineArtifacts): string[] {
  return pipeline.cases.cases.filter((item) => item.risk === "caution").map((item) => item.id);
}

function approvalsFor(cases: TestCase[]): Array<{ caseId: string; approvalId: string; approvedBy?: string }> {
  return cases.map((item) => ({ caseId: item.id, approvalId: `APR-${item.id}`, approvedBy: "tester" }));
}

async function runA5(
  pipeline: DesignPipelineArtifacts,
  executionFile: string,
  overrides: Record<string, unknown> = {},
  contextOverrides: { artifactsDir?: string; round?: number; taskId?: string; signal?: AbortSignal; ai?: AIAssist } = {}
): Promise<{
  result: Awaited<ReturnType<QualityAssessmentAgent["run"]>>;
  artifactsDir: string;
  assessment: QualityAssessment;
  retestRequestFile?: string;
}> {
  const artifactsDir = contextOverrides.artifactsDir ?? path.join(pipeline.workspaceDir, "quality-assessment");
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
      taskId: contextOverrides.taskId ?? "demo-local",
      agentType: "quality_assessment",
      stage: "QUALITY_ASSESSMENT",
      round: contextOverrides.round ?? 1,
      workspaceDir: pipeline.workspaceDir,
      artifactsDir,
      ...(contextOverrides.signal !== undefined ? { signal: contextOverrides.signal } : {}),
      ...(contextOverrides.ai !== undefined ? { ai: contextOverrides.ai } : {})
    })
  );
  const assessment = JSON.parse(await readFile(path.join(artifactsDir, "quality-assessment.json"), "utf8")) as QualityAssessment;
  const retestCandidate = path.join(artifactsDir, "retest-request.json");
  return {
    result,
    artifactsDir,
    assessment,
    ...((await exists(retestCandidate)) ? { retestRequestFile: retestCandidate } : {})
  };
}

async function runA6(
  pipeline: DesignPipelineArtifacts,
  executionFile: string,
  qualityFile: string,
  overrides: Partial<TestReportAgentInput> = {},
  contextOverrides: { artifactsDir?: string; round?: number; signal?: AbortSignal; ai?: AIAssist } = {}
): Promise<{
  result: Awaited<ReturnType<TestReportAgent["run"]>>;
  outputDir: string;
  report: TestReport;
}> {
  const outputDir = contextOverrides.artifactsDir ?? path.join(pipeline.workspaceDir, "test-report");
  const agent = new TestReportAgent();
  const result = await agent.run(
    {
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
      outputDir,
      ...overrides
    },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "test_report",
      stage: "TEST_REPORT",
      round: contextOverrides.round ?? 1,
      workspaceDir: pipeline.workspaceDir,
      artifactsDir: outputDir,
      ...(contextOverrides.signal !== undefined ? { signal: contextOverrides.signal } : {}),
      ...(contextOverrides.ai !== undefined ? { ai: contextOverrides.ai } : {})
    })
  );
  const report = JSON.parse(await readFile(path.join(outputDir, "test-report.json"), "utf8")) as TestReport;
  return { result, outputDir, report };
}

function makeRecord(pipeline: DesignPipelineArtifacts, testCase: TestCase, overrides: Partial<ExecutionCaseResultRecord> = {}): ExecutionCaseResultRecord {
  const scenarioId = pipeline.cases.caseScenarioMap[testCase.id];
  return {
    caseId: testCase.id,
    title: testCase.title,
    priority: testCase.priority,
    risk: testCase.risk,
    ...(scenarioId !== undefined ? { scenarioId } : {}),
    runId: `demo-local-R1-${testCase.id}`,
    status: "passed",
    environment: "test",
    evidenceCount: 1,
    assertionCount: 1,
    failedAssertionCount: 0,
    ...overrides
  };
}

function buildSummary(pipeline: DesignPipelineArtifacts, records: ExecutionCaseResultRecord[], round = 1): ExecutionSummaryFile {
  const warnings: string[] = [];
  return {
    schemaVersion: 1,
    projectId: "demo",
    taskId: "demo-local",
    round,
    generatedAt: new Date().toISOString(),
    environment: "test",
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
    warnings,
    unknowns: []
  };
}

// ---------------------------------------------------------------------------
// A4 Test Execution Agent
// ---------------------------------------------------------------------------

test("A4 executes validated DSL cases through the existing runner, saves evidence, and returns a summary", async () => {
  const dir = await makeTempDir("autoqa-a4-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const page = createFakePage();
  const { runtime, state } = createFakeRuntime(page);
  const { result, summary, artifactsDir } = await runA4(pipeline, {
    runtime,
    allowCaution: true,
    approvals: approvalsFor(pipeline.cases.cases)
  });
  assert.equal(result.status, "completed");
  assert.equal(result.nextAction, "quality_assessment");
  assert.equal(summary.projectId, "demo");
  assert.equal(summary.counts.total, pipeline.cases.cases.length);
  assert.equal(summary.counts.passed, pipeline.cases.cases.length);
  assert.equal(summary.counts.failed, 0);
  assert.equal(summary.counts.blocked, 0);
  assert.equal(summary.counts.executed, pipeline.cases.cases.length);
  assert.equal(summary.counts.reused, 0);
  assert.deepEqual(summary.requiresApproval, []);
  assert.equal(state.created, pipeline.cases.cases.length);
  assert.equal(state.finished, pipeline.cases.cases.length);
  for (const record of summary.results) {
    assert.ok(record.evidenceCount > 0, `${record.caseId} should capture evidence`);
    assert.ok(record.assertionCount > 0);
    assert.ok(record.resultPath && (await exists(record.resultPath)));
    assert.ok(record.evidencePaths && record.evidencePaths.length > 0);
  }
  assert.ok(await exists(path.join(artifactsDir, "execution-summary.json")));
  // Fake page received real DSL actions.
  assert.ok(page.calls.some((call) => call.method === "goto"));
  assert.ok(page.calls.some((call) => call.method === "fill"));
  assert.ok(page.calls.some((call) => call.method === "click"));
});

test("A4 blocks caution cases without opt-in, and waits for approval when opted in but not approved", async () => {
  const dir = await makeTempDir("autoqa-a4-policy-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const cautionIds = cautionCaseIds(pipeline);
  assert.ok(cautionIds.length > 0, "sample requirement should generate caution (write) cases");

  // 1) No allowCaution: policy blocks caution cases, no approval pending.
  const noOptIn = await runA4(
    pipeline,
    { runtime: createFakeRuntime().runtime },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-no-optin") }
  );
  assert.equal(noOptIn.result.status, "completed");
  assert.deepEqual(noOptIn.summary.requiresApproval, []);
  assert.equal(noOptIn.summary.counts.blocked, cautionIds.length);
  assert.equal(noOptIn.summary.counts.executed, pipeline.cases.cases.length - cautionIds.length);
  for (const id of cautionIds) {
    const record = noOptIn.summary.results.find((item) => item.caseId === id);
    assert.equal(record?.status, "blocked");
    assert.equal(record?.blockedStage, "risk");
    assert.notEqual(record?.blockedByApproval, true);
  }

  // 2) allowCaution but no approval id: blocked and WAITING_APPROVAL candidates reported.
  const awaiting = await runA4(
    pipeline,
    { runtime: createFakeRuntime().runtime, allowCaution: true },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-awaiting") }
  );
  assert.equal(awaiting.result.status, "blocked");
  assert.equal(awaiting.result.nextAction, "approval_required");
  assert.deepEqual([...awaiting.summary.requiresApproval].sort(), [...cautionIds].sort());
  assert.equal(awaiting.summary.counts.executed, pipeline.cases.cases.length - cautionIds.length);
  for (const id of cautionIds) {
    const record = awaiting.summary.results.find((item) => item.caseId === id);
    assert.equal(record?.blockedByApproval, true);
    assert.equal(record?.blockedStage, "risk");
  }

  // 3) allowCaution + approvals: all cases execute.
  const approved = await runA4(
    pipeline,
    {
      runtime: createFakeRuntime().runtime,
      allowCaution: true,
      approvals: approvalsFor(pipeline.cases.cases)
    },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-approved") }
  );
  assert.equal(approved.result.status, "completed");
  assert.equal(approved.summary.counts.executed, pipeline.cases.cases.length);
  assert.equal(approved.summary.counts.blocked, 0);
});

test("A4 dryRun validates without browser, blocks invalid DSL/project cases, and isolates projects", async () => {
  const dir = await makeTempDir("autoqa-a4-dsl-");
  const pipeline = await prepareDesignPipeline("demo", dir);

  // dry-run: no runtime required; every preflight-passed case is blocked without launching Ego.
  const dryRun = await runA4(
    pipeline,
    { dryRun: true, allowCaution: true, approvals: approvalsFor(pipeline.cases.cases) },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-dry") }
  );
  assert.equal(dryRun.result.status, "completed");
  assert.equal(dryRun.summary.counts.executed, 0);
  assert.equal(dryRun.summary.counts.blocked, pipeline.cases.cases.length);
  assert.ok(dryRun.summary.results.every((item) => item.blockedStage === "dsl"));

  // Invalid case (no assertions) and foreign-project case are blocked at DSL stage; valid cases still run.
  const first = pipeline.cases.cases[0]!;
  const invalidCases = {
    ...pipeline.cases,
    cases: [
      first,
      { ...first, id: "TC-BAD-001", assertions: [] },
      { ...first, id: "TC-BAD-002", project: "other-project" }
    ]
  };
  const invalidCasesFile = await writeJson(path.join(dir, "invalid-cases.json"), invalidCases);
  const mixed = await runA4(
    pipeline,
    {
      casesFile: invalidCasesFile,
      runtime: createFakeRuntime().runtime,
      dryRun: true
    },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-mixed") }
  );
  assert.equal(mixed.result.status, "completed");
  const bad1 = mixed.summary.results.find((item) => item.caseId === "TC-BAD-001");
  const bad2 = mixed.summary.results.find((item) => item.caseId === "TC-BAD-002");
  assert.equal(bad1?.status, "blocked");
  assert.equal(bad1?.blockedStage, "dsl");
  assert.equal(bad2?.status, "blocked");
  assert.equal(bad2?.blockedStage, "dsl");
  assert.ok(mixed.summary.warnings.some((item) => item.includes("DSL") || item.includes("项目")));

  // Missing case file and project mismatch in cases file -> needs_input.
  const missingFile = await runA4(
    pipeline,
    { casesFile: path.join(dir, "missing-cases.json"), dryRun: true },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-missing") }
  ).catch(() => undefined);
  // Missing file still writes a summary; inspect result instead.
  if (missingFile) {
    assert.equal(missingFile.result.status, "needs_input");
  }
  const foreignCasesFile = await writeJson(path.join(dir, "foreign-cases.json"), { ...pipeline.cases, projectId: "other" });
  const agent = new TestExecutionAgent();
  const foreign = await agent.run(
    { casesFile: foreignCasesFile, dryRun: true },
    createAgentContext({
      projectId: "demo",
      agentType: "test_execution",
      stage: "TEST_EXECUTION",
      workspaceDir: pipeline.workspaceDir,
      artifactsDir: path.join(pipeline.workspaceDir, "exec-foreign")
    })
  );
  assert.equal(foreign.status, "needs_input");
  assert.ok(foreign.warnings.some((item) => item.includes("项目不一致")));

  // Cancellation before start.
  const controller = new AbortController();
  controller.abort();
  const cancelled = await runA4(
    pipeline,
    { dryRun: true },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-cancelled"), signal: controller.signal }
  ).catch(() => undefined);
  if (cancelled) assert.equal(cancelled.result.status, "cancelled");
});

test("A4 reports failed assertions as failed records with diagnosis categories", async () => {
  const dir = await makeTempDir("autoqa-a4-fail-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const page = createFakePage({ text: "dashboard nothing" });
  const { result, summary } = await runA4(
    pipeline,
    { runtime: createFakeRuntime(page).runtime, allowCaution: true, approvals: approvalsFor(pipeline.cases.cases) },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-fail") }
  );
  assert.equal(result.status, "completed");
  assert.ok(summary.counts.failed > 0);
  const failedRecords = summary.results.filter((item) => item.status === "failed");
  assert.ok(failedRecords.every((item) => item.diagnosisCategory === "assertion_failure"));
  assert.equal(summary.counts.executed, summary.counts.passed + summary.counts.failed);
});

test("A4 reuses only unchanged case content (caseVersion) and requires re-approval for changed risky cases", async () => {
  const dir = await makeTempDir("autoqa-a4-reuse-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const allCases = pipeline.cases.cases;
  const round1 = await runA4(
    pipeline,
    { runtime: createFakeRuntime().runtime, allowCaution: true, approvals: approvalsFor(allCases) },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-round1") }
  );
  assert.equal(round1.result.status, "completed");
  assert.equal(round1.summary.counts.passed, allCases.length);
  const round1File = path.join(round1.artifactsDir, "execution-summary.json");
  const versions = new Map(round1.summary.results.map((item) => [item.caseId, item.caseVersion]));
  assert.ok(round1.summary.results.every((item) => typeof item.caseVersion === "string" && item.caseVersion.length > 0));

  // 1) Same content across rounds: everything reused, no browser execution.
  const sameRuntime = createFakeRuntime();
  const round2Same = await runA4(
    pipeline,
    {
      previousExecutionFile: round1File,
      runtime: sameRuntime.runtime,
      allowCaution: true,
      approvals: approvalsFor(allCases)
    },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-round2-same"), round: 2 }
  );
  assert.equal(round2Same.result.status, "completed");
  assert.equal(round2Same.summary.counts.reused, allCases.length);
  assert.equal(round2Same.summary.counts.executed, allCases.length);
  assert.equal(sameRuntime.state.created, 0);
  assert.ok(round2Same.summary.results.every((item) => item.reused === true && item.reusedFromRound === 1));
  assert.ok(round2Same.summary.warnings.some((item) => item.includes("caseVersion")));

  // 2) Changed safe case step + changed caution case step: the safe case re-executes,
  //    the changed caution case must not reuse the old result nor auto-execute with a stale approval.
  const changedSafe = allCases.find(
    (item) => item.risk === "safe" && item.steps.some((step) => step.action === "fill")
  );
  assert.ok(changedSafe, "expected a safe case with a fill step");
  const changedCaution = allCases.find(
    (item) => item.risk === "caution" && item.steps.some((step) => step.action === "fill")
  );
  assert.ok(changedCaution, "expected a caution case with a fill step");
  const mutateFill = (item: TestCase, value: string): TestCase => ({
    ...item,
    steps: item.steps.map((step) => (step.action === "fill" ? { ...step, value } : step)),
    // Keep generated business assertions consistent with the mutated input value.
    assertions: item.assertions.map((assertion) =>
      assertion.type === "form-value" ? { ...assertion, expected: value } : assertion
    )
  });
  const changedCases = allCases.map((item) => {
    if (item.id === changedSafe.id) return mutateFill(item, "autoqa_changed_safe");
    if (item.id === changedCaution.id) return mutateFill(item, "autoqa_changed_caution");
    return item;
  });
  const changedCasesFile = await writeJson(path.join(dir, "changed-cases.json"), {
    ...pipeline.cases,
    cases: changedCases
  });
  const changedRuntime = createFakeRuntime();
  const changedRun = await runA4(
    pipeline,
    {
      casesFile: changedCasesFile,
      previousExecutionFile: round1File,
      runtime: changedRuntime.runtime,
      allowCaution: true,
      approvals: approvalsFor(allCases)
    },
    { artifactsDir: path.join(pipeline.workspaceDir, "exec-round2-changed"), round: 2 }
  );
  assert.equal(changedRun.result.status, "blocked");
  assert.equal(changedRun.result.nextAction, "approval_required");
  assert.deepEqual(changedRun.summary.requiresApproval, [changedCaution.id]);
  assert.equal(changedRuntime.state.created, 1, "only the changed safe case should be executed");
  const safeRecord = changedRun.summary.results.find((item) => item.caseId === changedSafe.id);
  assert.equal(safeRecord?.reused, undefined);
  assert.notEqual(safeRecord?.caseVersion, versions.get(changedSafe.id));
  const cautionRecord = changedRun.summary.results.find((item) => item.caseId === changedCaution.id);
  assert.equal(cautionRecord?.blockedByApproval, true);
  assert.equal(cautionRecord?.reused, undefined);
  assert.ok(changedRun.summary.warnings.some((item) => item.includes(`用例 ${changedSafe.id} 内容已变化`)));
  assert.ok(changedRun.summary.warnings.some((item) => item.includes(`用例 ${changedCaution.id} 内容已变化`)));
  assert.ok(changedRun.summary.warnings.some((item) => item.includes("重新审批")));
  assert.ok(
    changedRun.summary.results
      .filter((item) => item.caseId !== changedSafe.id && item.caseId !== changedCaution.id)
      .every((item) => item.reused === true)
  );

  // 3) Fresh approval recorded after the re-approval request lets the changed risky case run.
  const approvedAt = new Date(Date.parse(cautionRecord?.finishedAt ?? new Date().toISOString()) + 1000).toISOString();
  const reapproved = await runA4(
    pipeline,
    {
      casesFile: changedCasesFile,
      previousExecutionFile: round1File,
      runtime: createFakeRuntime().runtime,
      allowCaution: true,
      approvals: approvalsFor(allCases).map((item) => ({ ...item, approvedAt }))
    },
    { artifactsDir: changedRun.artifactsDir, round: 2 }
  );
  assert.equal(reapproved.result.status, "completed");
  assert.deepEqual(reapproved.summary.requiresApproval, []);
  assert.equal(reapproved.summary.counts.reused, allCases.length - 1);
  const executedCaution = reapproved.summary.results.find((item) => item.caseId === changedCaution.id);
  assert.equal(executedCaution?.reused, undefined);
  assert.equal(executedCaution?.status, "passed");
  assert.notEqual(executedCaution?.caseVersion, versions.get(changedCaution.id));
});

test("A4 never reuses legacy summaries whose records have no caseVersion", async () => {
  const dir = await makeTempDir("autoqa-a4-legacy-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const safeCases = pipeline.cases.cases.filter((item) => item.risk === "safe");
  assert.ok(safeCases.length > 0);
  const safeCasesFile = await writeJson(path.join(dir, "safe-cases.json"), { ...pipeline.cases, cases: safeCases });
  const round1 = await runA4(
    pipeline,
    { casesFile: safeCasesFile, runtime: createFakeRuntime().runtime },
    { artifactsDir: path.join(pipeline.workspaceDir, "legacy-round1") }
  );
  const legacySummary = {
    ...round1.summary,
    results: round1.summary.results.map(({ caseVersion: _omit, ...rest }) => rest)
  };
  const legacyFile = await writeJson(path.join(pipeline.workspaceDir, "legacy-summary.json"), legacySummary);
  const runtime = createFakeRuntime();
  const round2 = await runA4(
    pipeline,
    { casesFile: safeCasesFile, previousExecutionFile: legacyFile, runtime: runtime.runtime },
    { artifactsDir: path.join(pipeline.workspaceDir, "legacy-round2"), round: 2 }
  );
  assert.equal(round2.result.status, "completed");
  assert.equal(round2.summary.counts.reused, 0);
  assert.equal(runtime.state.created, safeCases.length);
  assert.ok(round2.summary.results.every((item) => item.reused === undefined));
  assert.ok(round2.summary.warnings.some((item) => item.includes("内容已变化") && item.includes("缺失")));
});

// ---------------------------------------------------------------------------
// A5 Quality Assessment Agent
// ---------------------------------------------------------------------------

test("A5 independently reviews real execution results and passes the quality gate when all pass with evidence", async () => {
  const dir = await makeTempDir("autoqa-a5-happy-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const execution = await runA4(
    pipeline,
    { runtime: createFakeRuntime().runtime, allowCaution: true, approvals: approvalsFor(pipeline.cases.cases) },
    { artifactsDir: path.join(pipeline.workspaceDir, "execution") }
  );
  const quality = await runA5(pipeline, path.join(execution.artifactsDir, "execution-summary.json"));
  assert.equal(quality.result.status, "completed");
  assert.equal(quality.result.nextAction, "test_report");
  assert.equal(quality.result.outputRef, "quality-assessment/quality-assessment.json");
  assert.equal(qualitySchema(quality.assessment).ok, true);
  assert.equal(quality.assessment.defects.length, 0);
  assert.equal(quality.assessment.gate.passed, true, quality.assessment.gate.blockers.join(" | "));
  assert.equal(quality.assessment.retestRequested, false);
  assert.equal(quality.retestRequestFile, undefined);
  assert.ok((quality.assessment.qualityConclusion ?? "").length > 0);
  assert.equal(quality.assessment.taskId, "demo-local");
});

test("A5 turns assertion failures into confirmed product defects, fails the gate and references evidence", async () => {
  const dir = await makeTempDir("autoqa-a5-defect-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const failingPage = createFakePage({ text: "dashboard nothing" });
  const execution = await runA4(
    pipeline,
    {
      runtime: createFakeRuntime(failingPage).runtime,
      allowCaution: true,
      approvals: approvalsFor(pipeline.cases.cases)
    },
    { artifactsDir: path.join(pipeline.workspaceDir, "execution") }
  );
  assert.ok(execution.summary.counts.failed > 0);
  const quality = await runA5(pipeline, path.join(execution.artifactsDir, "execution-summary.json"));
  assert.equal(quality.result.status, "completed");
  assert.equal(quality.assessment.defects.length, execution.summary.counts.failed);
  const expectedCategory = (scenarioId: string | undefined): string => {
    const dimension = pipeline.scenarios.scenarios.find((item) => item.scenarioId === scenarioId)?.dimension;
    switch (dimension) {
      case "business_logic":
        return "LOGIC";
      case "data_consistency":
        return "DATA";
      case "security":
      case "permission":
        return "SECURITY";
      case "ux":
        return "UX";
      case "compatibility":
        return "COMPATIBILITY";
      default:
        return "FUNC";
    }
  };
  assert.ok(quality.assessment.defects.some((defect) => defect.category === "FUNC" || defect.category === "DATA"));
  for (const defect of quality.assessment.defects) {
    assert.equal(defect.category, expectedCategory(defect.scenarioId));
    assert.equal(defect.severity, "high"); // P1 cases -> high
    assert.equal(defect.confirmed, true);
    assert.ok(defect.evidenceRefs.length > 0);
    assert.ok(defect.sourceRefs.some((ref) => ref.startsWith("case:")));
    assert.ok(defect.sourceRefs.some((ref) => ref.startsWith("run:")));
  }
  assert.equal(quality.assessment.gate.passed, false);
  assert.ok(quality.assessment.gate.blockers.some((item) => item.includes("缺陷")));
  assert.equal(quality.assessment.retestRequested, false);
});

test("A5 does not trust passed blindly: passed without assertions is blocked and triggers a retest request", async () => {
  const dir = await makeTempDir("autoqa-a5-unverified-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const target = pipeline.cases.cases[0]!;
  const record = makeRecord(pipeline, target, { assertionCount: 0, evidenceCount: 1 });
  const summaryFile = await writeJson(path.join(dir, "execution-summary.json"), buildSummary(pipeline, [record]));
  const quality = await runA5(pipeline, summaryFile);
  assert.equal(quality.result.status, "completed");
  assert.equal(quality.assessment.gate.passed, false);
  assert.ok(quality.assessment.automationIssues.some((item) => item.category === "assertion_missing"));
  assert.ok(quality.assessment.gate.blockers.some((item) => item.includes("缺少断言")));
  const gap = quality.assessment.coverageGaps.find((item) => item.missingScenario.includes("缺少断言"));
  assert.ok(gap);
  assert.equal(gap?.closable, true);
  assert.equal(quality.assessment.retestRequested, true);
  assert.equal(quality.assessment.retestRequestRef, "quality-assessment/retest-request.json");
  assert.equal(quality.result.nextAction, "test_design");
  assert.ok(quality.retestRequestFile);
  const request = JSON.parse(await readFile(quality.retestRequestFile!, "utf8")) as {
    requestId: string;
    reason: string;
    requiredAction: string;
    gaps: Array<{ featureId: string; category: string; missingScenario: string }>;
    priority: string;
  };
  assert.equal(retestRequestSchema(request).ok, true);
  assert.equal(request.requiredAction, "test_design");
  assert.equal(request.requestId, "RETEST-002");
  assert.ok(request.gaps.some((item) => item.featureId === gap?.featureId));
  assert.ok(request.reason.length > 0);

  // Budget exhausted (maxRounds=0, no retest rounds allowed): retest is not requested, remaining gaps are disclosed as blockers.
  const budgetDir = path.join(pipeline.workspaceDir, "quality-budget");
  const budget = await runA5(pipeline, summaryFile, { maxRounds: 0 }, { artifactsDir: budgetDir });
  assert.equal(budget.assessment.retestRequested, false);
  assert.equal(budget.retestRequestFile, undefined);
  assert.equal(budget.result.nextAction, "test_report");
  assert.ok(budget.assessment.gate.blockers.some((item) => item.includes("补测轮次已用尽") || item.includes("maxRounds")));
  assert.ok(String(budget.assessment.summary.retestReason ?? "").includes("maxRounds=0"));
});

test("A5 classifies automation failures as automation issues, not product defects, and blocks missing evidence", async () => {
  const dir = await makeTempDir("autoqa-a5-automation-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const cases = pipeline.cases.cases;

  // All cases have records; one failed with locator_failure (automation fault).
  const records = cases.map((testCase, index) =>
    makeRecord(
      pipeline,
      testCase,
      index === 0
        ? { status: "failed", diagnosisCategory: "locator_failure", error: "locator not found", assertionCount: 1, failedAssertionCount: 0 }
        : {}
    )
  );
  const automationFile = await writeJson(path.join(dir, "execution-automation.json"), buildSummary(pipeline, records));
  const automation = await runA5(pipeline, automationFile, {}, { artifactsDir: path.join(pipeline.workspaceDir, "quality-automation") });
  assert.equal(automation.assessment.defects.length, 0);
  assert.ok(automation.assessment.automationIssues.some((item) => item.category === "AUTOMATION" && item.falsePositiveRisk === true));
  assert.ok(automation.assessment.gate.disclosures.some((item) => item.includes("自动化/环境故障")));
  assert.equal(automation.assessment.retestRequested, false);

  // Passed but without evidence -> unverified, evidence_missing issue, gate fails, no retest (not design-closable).
  const noEvidenceRecords = cases.map((testCase, index) =>
    makeRecord(pipeline, testCase, index === 0 ? { evidenceCount: 0 } : {})
  );
  const noEvidenceFile = await writeJson(path.join(dir, "execution-no-evidence.json"), buildSummary(pipeline, noEvidenceRecords));
  const noEvidence = await runA5(pipeline, noEvidenceFile, {}, { artifactsDir: path.join(pipeline.workspaceDir, "quality-no-evidence") });
  assert.equal(noEvidence.assessment.defects.length, 0);
  assert.ok(noEvidence.assessment.automationIssues.some((item) => item.category === "evidence_missing"));
  assert.equal(noEvidence.assessment.gate.passed, false);
  assert.ok(noEvidence.assessment.gate.blockers.some((item) => item.includes("缺少证据")));
  const noEvidenceGap = noEvidence.assessment.coverageGaps.find((item) => item.missingScenario.includes("缺少证据"));
  assert.equal(noEvidenceGap?.closable, false);
  assert.equal(noEvidence.assessment.retestRequested, false);

  // Blocked by approval on P0/P1 -> gate blocker and not retestable.
  const blockedRecords = cases.map((testCase, index) =>
    makeRecord(pipeline, testCase, index === 0 ? { status: "blocked", blockedByApproval: true, blockedStage: "risk", evidenceCount: 0, assertionCount: 0, error: "缺少审批" } : {})
  );
  const blockedFile = await writeJson(path.join(dir, "execution-blocked.json"), buildSummary(pipeline, blockedRecords));
  const blocked = await runA5(pipeline, blockedFile, {}, { artifactsDir: path.join(pipeline.workspaceDir, "quality-blocked") });
  assert.ok(blocked.assessment.automationIssues.some((item) => item.category === "approval_required"));
  assert.equal(blocked.assessment.defects.length, 0);
  assert.equal(blocked.assessment.gate.passed, false);
  assert.ok(blocked.assessment.gate.blockers.some((item) => item.includes("缺少风险审批")));
  assert.equal(blocked.assessment.retestRequested, false);
});

test("A5 detects silently unexecuted cases, keeps AI narrative advisory, and enforces project isolation/cancellation", async () => {
  const dir = await makeTempDir("autoqa-a5-misc-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const executed = pipeline.cases.cases.slice(0, 1);
  const partialFile = await writeJson(
    path.join(dir, "execution-partial.json"),
    buildSummary(pipeline, executed.map((testCase) => makeRecord(pipeline, testCase)))
  );
  const partial = await runA5(pipeline, partialFile, {}, { artifactsDir: path.join(pipeline.workspaceDir, "quality-partial") });
  assert.ok(partial.assessment.coverageGaps.some((item) => item.missingScenario.includes("静默未执行")));
  assert.equal(partial.assessment.gate.passed, false);
  assert.ok(partial.assessment.gate.blockers.some((item) => item.includes("静默未执行")));

  // AI narrative: advisory only; deterministic conclusion/gate/counts unchanged.
  const allRecords = pipeline.cases.cases.map((testCase) => makeRecord(pipeline, testCase));
  const allFile = await writeJson(path.join(dir, "execution-all.json"), buildSummary(pipeline, allRecords));
  const baseline = await runA5(pipeline, allFile, {}, { artifactsDir: path.join(pipeline.workspaceDir, "quality-baseline") });
  const provider = providerFrom([
    JSON.stringify({
      qualityConclusion: "AI 叙述：整体质量良好",
      defectSuggestions: [{ defectId: "DEF-999", suggestion: "genuine suggestion" }],
      warnings: ["AI 注意：模型建议需人工确认"]
    })
  ]);
  const withAi = await runA5(
    pipeline,
    allFile,
    {},
    { artifactsDir: path.join(pipeline.workspaceDir, "quality-ai"), ai: new AIAssist({ provider }) }
  );
  assert.equal(provider.calls.length, 1);
  assert.equal(withAi.assessment.qualityConclusion, baseline.assessment.qualityConclusion);
  assert.equal(withAi.assessment.gate.passed, baseline.assessment.gate.passed);
  assert.deepEqual(withAi.assessment.summary.aiNarrative, {
    qualityConclusion: "AI 叙述：整体质量良好",
    defectSuggestionsApplied: [],
    model: "scripted-model"
  });
  assert.ok(withAi.result.warnings.some((item) => item.includes("AI")));

  // AI unavailable -> deterministic result still produced.
  const degraded = await runA5(
    pipeline,
    allFile,
    {},
    { artifactsDir: path.join(pipeline.workspaceDir, "quality-ai-fail"), ai: new AIAssist({ provider: alwaysFails("UNAVAILABLE") }) }
  );
  assert.equal(degraded.result.status, "completed");
  assert.equal(degraded.assessment.gate.passed, baseline.assessment.gate.passed);
  assert.ok(degraded.result.warnings.some((item) => item.includes("不可用")));

  // Project isolation on execution file.
  const foreign = JSON.parse(await readFile(allFile, "utf8")) as ExecutionSummaryFile;
  foreign.projectId = "other";
  const foreignFile = await writeJson(path.join(dir, "execution-foreign.json"), foreign);
  const qualityAgent = new QualityAssessmentAgent();
  const qualityInput = {
    requirementsFile: pipeline.requirementsFile,
    explorationFile: pipeline.explorationFile,
    scenariosFile: pipeline.scenariosFile,
    casesFile: pipeline.casesFile,
    coverageFile: pipeline.coverageFile,
    gapsFile: pipeline.gapsFile,
    executionFile: foreignFile,
    maxRounds: 3
  };
  const isolated = await qualityAgent.run(
    qualityInput,
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "quality_assessment",
      stage: "QUALITY_ASSESSMENT",
      round: 1,
      workspaceDir: pipeline.workspaceDir,
      artifactsDir: path.join(pipeline.workspaceDir, "quality-isolated")
    })
  );
  assert.equal(isolated.status, "needs_input");
  assert.ok(isolated.warnings.some((item) => item.includes("项目不一致")));

  // Cancellation.
  const controller = new AbortController();
  controller.abort();
  const cancelled = await qualityAgent.run(
    { ...qualityInput, executionFile: allFile },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "quality_assessment",
      stage: "QUALITY_ASSESSMENT",
      round: 1,
      workspaceDir: pipeline.workspaceDir,
      artifactsDir: path.join(pipeline.workspaceDir, "quality-cancelled"),
      signal: controller.signal
    })
  );
  assert.equal(cancelled.status, "cancelled");
});

// ---------------------------------------------------------------------------
// A6 Test Report Agent
// ---------------------------------------------------------------------------

test("A6 produces traceable JSON/Markdown/HTML reports distinguishing coverage metrics and writing the report workspace", async () => {
  const dir = await makeTempDir("autoqa-a6-happy-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const execution = await runA4(
    pipeline,
    { runtime: createFakeRuntime().runtime, allowCaution: true, approvals: approvalsFor(pipeline.cases.cases) },
    { artifactsDir: path.join(pipeline.workspaceDir, "execution") }
  );
  const executionFile = path.join(execution.artifactsDir, "execution-summary.json");
  const quality = await runA5(pipeline, executionFile, {}, { artifactsDir: path.join(pipeline.workspaceDir, "quality-assessment") });
  const qualityFile = path.join(quality.artifactsDir, "quality-assessment.json");
  const reportsRoot = path.join(dir, "reports");
  const reportDir = path.join(pipeline.workspaceDir, "report");
  const { result, report } = await runA6(
    pipeline,
    executionFile,
    qualityFile,
    {
      reportsRoot,
      rounds: [
        {
          round: 1,
          scenariosFile: pipeline.scenariosFile,
          casesFile: pipeline.casesFile,
          coverageFile: pipeline.coverageFile,
          gapsFile: pipeline.gapsFile,
          executionFile,
          qualityFile
        }
      ],
      retestHistory: [],
      agentProcess: [{ stage: "REQUIREMENT_ANALYSIS", status: "completed", attempts: 1 }]
    },
    { artifactsDir: reportDir }
  );
  assert.equal(result.status, "completed");
  assert.equal(result.nextAction, null);
  assert.equal(result.outputRef, "report/test-report.json");
  assert.equal(result.outputRefs?.length, 6);
  assert.equal(reportSchema(report).ok, true);
  assert.equal(report.projectId, "demo");
  for (const name of ["test-report.json", "test-report.md", "test-report.html", "defects.md", "coverage-analysis.json", "unexecuted.json"]) {
    assert.ok(await exists(path.join(reportDir, name)), `${name} should exist`);
  }
  const counts = report.metrics.counts as Record<string, number>;
  const cases = pipeline.cases.cases.length;
  assert.equal(counts.cases, cases);
  assert.equal(counts.executed, execution.summary.counts.executed);
  assert.equal(counts.passed, execution.summary.counts.passed);
  const testExecution = report.metrics.testExecutionCoverage as { totalCases: number; executedCases: number; rate: number };
  assert.equal(testExecution.totalCases, cases);
  assert.equal(testExecution.executedCases, execution.summary.counts.executed);
  assert.equal(testExecution.rate, execution.summary.counts.executed / cases);
  const definitions = (report.coverage.metrics as Record<string, unknown>).definitions as Record<string, string>;
  for (const key of ["featureIdentificationCoverage", "testDesignCoverage", "testExecutionCoverage", "testPassRate", "exceptionScenarioCoverage", "securityScenarioCoverage"]) {
    assert.ok(definitions[key], `metric definition ${key}`);
  }
  assert.ok(report.traceability.length > 0);
  assert.ok(report.traceability.some((entry) => String(entry.artifact).includes("requirement-analysis.json")));
  const markdown = await readFile(path.join(reportDir, "test-report.md"), "utf8");
  assert.match(markdown, /质量结论/);
  assert.match(markdown, /核心指标/);
  assert.match(markdown, /缺陷/);
  assert.match(markdown, /未执行/);
  const html = await readFile(path.join(reportDir, "test-report.html"), "utf8");
  assert.match(html, /<html/i);
  assert.match(html, /<style/i);
  // tester-bak compatible report workspace round directory.
  const { readdir } = await import("node:fs/promises");
  const reportDirs = (await readdir(reportsRoot)).filter((name) => name.includes("任务管理"));
  assert.equal(reportDirs.length, 1);
  const roundDir = path.join(reportsRoot, reportDirs[0]!);
  for (const name of ["meta.json", "05-测试交付报告.md", "04-缺陷清单.md", "测试报告.html", "test-report.json"]) {
    assert.ok(await exists(path.join(roundDir, name)), `report round artifact ${name}`);
  }
  assert.ok((report.releaseRecommendation ?? "").length > 0);
});

test("A6 reports never count unexecuted cases as passed, and high-severity defects block release", async () => {
  const dir = await makeTempDir("autoqa-a6-unexecuted-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const cases = pipeline.cases.cases;

  // 1) All cases blocked (not executed): execution coverage 0, pass rate 0, unexecuted list populated.
  const records = cases.map((testCase) =>
    makeRecord(pipeline, testCase, {
      status: "blocked",
      blockedByApproval: true,
      blockedStage: "risk",
      evidenceCount: 0,
      assertionCount: 0,
      error: "缺少审批"
    })
  );
  const blockedSummary = buildSummary(pipeline, records);
  const executionFile = await writeJson(path.join(pipeline.workspaceDir, "execution-summary.json"), blockedSummary);
  const quality = await runA5(pipeline, executionFile, {}, { artifactsDir: path.join(pipeline.workspaceDir, "quality-assessment") });
  const qualityFile = path.join(quality.artifactsDir, "quality-assessment.json");
  const report = await runA6(pipeline, executionFile, qualityFile, {}, { artifactsDir: path.join(pipeline.workspaceDir, "report-unexecuted") });
  assert.equal(report.result.status, "completed");
  const counts = report.report.metrics.counts as Record<string, number>;
  assert.equal(counts.cases, cases.length);
  assert.equal(counts.executed, 0);
  assert.equal(counts.passed, 0);
  const testExecution = report.report.metrics.testExecutionCoverage as { totalCases: number; executedCases: number; rate: number };
  assert.equal(testExecution.executedCases, 0);
  assert.equal(testExecution.rate, 0);
  const testPassRate = report.report.metrics.testPassRate as { executed: number; passed: number; rate: number };
  assert.equal(testPassRate.passed, 0);
  assert.ok(report.report.unexecuted.some((item) => item.type === "case"));
  assert.notEqual(report.report.releaseRecommendation, "建议发布");

  // 2) Failing page -> confirmed high defect -> release recommendation is negative.
  const failingPipeline = await prepareDesignPipeline("demo", path.join(dir, "failing"));
  const failingExecution = await runA4(
    failingPipeline,
    {
      runtime: createFakeRuntime(createFakePage({ text: "dashboard nothing" })).runtime,
      allowCaution: true,
      approvals: approvalsFor(failingPipeline.cases.cases)
    },
    { artifactsDir: path.join(failingPipeline.workspaceDir, "execution") }
  );
  const failingExecutionFile = path.join(failingExecution.artifactsDir, "execution-summary.json");
  const failingQuality = await runA5(failingPipeline, failingExecutionFile, {}, { artifactsDir: path.join(failingPipeline.workspaceDir, "quality-assessment") });
  const failingQualityFile = path.join(failingQuality.artifactsDir, "quality-assessment.json");
  const failingReport = await runA6(
    failingPipeline,
    failingExecutionFile,
    failingQualityFile,
    {},
    { artifactsDir: path.join(failingPipeline.workspaceDir, "report") }
  );
  assert.ok(failingReport.report.defects.length > 0);
  assert.match(failingReport.report.releaseRecommendation, /不建议发布/);
  const defectsMarkdown = await readFile(path.join(failingPipeline.workspaceDir, "report", "defects.md"), "utf8");
  assert.match(defectsMarkdown, /DEF-/);
});

test("A6 keeps AI narrative advisory, isolates projects and respects cancellation", async () => {
  const dir = await makeTempDir("autoqa-a6-misc-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const records = pipeline.cases.cases.map((testCase) => makeRecord(pipeline, testCase));
  const executionFile = await writeJson(path.join(pipeline.workspaceDir, "execution-summary.json"), buildSummary(pipeline, records));
  const quality = await runA5(pipeline, executionFile, {}, { artifactsDir: path.join(pipeline.workspaceDir, "quality-assessment") });
  const qualityFile = path.join(quality.artifactsDir, "quality-assessment.json");
  const baseline = await runA6(pipeline, executionFile, qualityFile, {}, { artifactsDir: path.join(pipeline.workspaceDir, "report-baseline") });
  const baselineCounts = JSON.stringify(baseline.report.metrics.counts);

  const provider = providerFrom([
    JSON.stringify({
      executiveSummary: "AI 摘要：自动化通过率较好，但仍有未自动执行场景",
      riskNotes: ["安全场景需人工执行"],
      warnings: ["AI 摘要为建议内容"]
    })
  ]);
  const withAi = await runA6(
    pipeline,
    executionFile,
    qualityFile,
    {},
    { artifactsDir: path.join(pipeline.workspaceDir, "report-ai"), ai: new AIAssist({ provider }) }
  );
  assert.equal(provider.calls.length, 1);
  assert.equal(JSON.stringify(withAi.report.metrics.counts), baselineCounts);
  const narrative = withAi.report.overview.aiNarrative as { executiveSummary?: string; model?: string; note?: string };
  assert.equal(narrative.executiveSummary, "AI 摘要：自动化通过率较好，但仍有未自动执行场景");
  assert.equal(narrative.model, "scripted-model");
  assert.ok(withAi.result.warnings.some((item) => item.includes("AI")));

  // AI unavailable -> completed with deterministic report.
  const degraded = await runA6(
    pipeline,
    executionFile,
    qualityFile,
    {},
    { artifactsDir: path.join(pipeline.workspaceDir, "report-ai-fail"), ai: new AIAssist({ provider: alwaysFails("TIMEOUT") }) }
  );
  assert.equal(degraded.result.status, "completed");
  assert.ok(degraded.result.warnings.some((item) => item.includes("不可用")));

  // Project isolation: quality file from another project is rejected.
  const foreignQuality = JSON.parse(await readFile(qualityFile, "utf8")) as QualityAssessment;
  foreignQuality.projectId = "other";
  const foreignQualityFile = await writeJson(path.join(dir, "foreign-quality.json"), foreignQuality);
  const reportAgent = new TestReportAgent();
  const reportInput = {
    requirementsFile: pipeline.requirementsFile,
    explorationFile: pipeline.explorationFile,
    scenariosFile: pipeline.scenariosFile,
    casesFile: pipeline.casesFile,
    executionFile,
    qualityFile: foreignQualityFile,
    coverageFile: pipeline.coverageFile,
    gapsFile: pipeline.gapsFile,
    feature: "任务管理",
    author: "tester",
    origin: "unit-test",
    env: "test",
    outputDir: path.join(pipeline.workspaceDir, "report-isolated")
  };
  const isolated = await reportAgent.run(
    reportInput,
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "test_report",
      stage: "TEST_REPORT",
      round: 1,
      workspaceDir: pipeline.workspaceDir,
      artifactsDir: path.join(pipeline.workspaceDir, "report-isolated")
    })
  );
  assert.equal(isolated.status, "needs_input");
  assert.ok(isolated.warnings.some((item) => item.includes("项目不一致")));

  // Missing required input -> needs_input.
  const missing = await reportAgent.run(
    { ...reportInput, executionFile: path.join(dir, "missing-execution.json"), qualityFile },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "test_report",
      stage: "TEST_REPORT",
      round: 1,
      workspaceDir: pipeline.workspaceDir,
      artifactsDir: path.join(pipeline.workspaceDir, "report-missing")
    })
  );
  assert.equal(missing.status, "needs_input");

  // Cancellation.
  const controller = new AbortController();
  controller.abort();
  const cancelled = await reportAgent.run(
    { ...reportInput, qualityFile },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "test_report",
      stage: "TEST_REPORT",
      round: 1,
      workspaceDir: pipeline.workspaceDir,
      artifactsDir: path.join(pipeline.workspaceDir, "report-cancelled"),
      signal: controller.signal
    })
  );
  assert.equal(cancelled.status, "cancelled");
});
