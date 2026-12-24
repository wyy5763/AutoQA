import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AIAssist } from "../src/ai/index.js";
import { createAgentContext } from "../src/agents/base/agent-context.js";
import { getSchemaValidator } from "../src/agents/base/schema-validator.js";
import { QualityAssessmentAgent } from "../src/agents/quality-assessment/agent.js";
import type { QualityAssessment } from "../src/agents/quality-assessment/types.js";
import { TestExecutionAgent } from "../src/agents/test-execution/agent.js";
import type { ExecutionSummaryFile } from "../src/agents/test-execution/types.js";
import { TestReportAgent } from "../src/agents/test-report/agent.js";
import type { TestReport, TestReportAgentInput } from "../src/agents/test-report/types.js";
import {
  BASE_URL,
  createFakePage,
  createFakeRuntime,
  makeTempDir,
  prepareDesignPipeline,
  providerFrom
} from "./p7-helpers.js";

function failureDetail(check: { ok: boolean }): string {
  return check.ok ? "" : JSON.stringify(check);
}

test("P7.2 report consistency: A5 -> A6 metrics match execution/quality artifacts and pass schemas", async () => {
  const dir = await makeTempDir("autoqa-p72-report-");
  const pipeline = await prepareDesignPipeline("demo", dir);

  const execDir = path.join(dir, "exec");
  const execResult = await new TestExecutionAgent().run(
    {
      casesFile: pipeline.casesFile,
      baseUrl: BASE_URL,
      environment: "test",
      allowCaution: true,
      approvals: pipeline.cases.cases.map((item) => ({
        caseId: item.id,
        approvalId: `APR-${item.id}`,
        approvedBy: "tester"
      })),
      runtime: createFakeRuntime(createFakePage()).runtime
    },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "test_execution",
      stage: "TEST_EXECUTION",
      round: 1,
      workspaceDir: dir,
      artifactsDir: execDir
    })
  );
  assert.equal(execResult.status, "completed", execResult.warnings.join(" | "));
  const executionFile = path.join(execDir, "execution-summary.json");
  const execution = JSON.parse(await readFile(executionFile, "utf8")) as ExecutionSummaryFile;
  const executionSchemaCheck = getSchemaValidator<ExecutionSummaryFile>("execution-summary.schema.json")(execution);
  assert.equal(executionSchemaCheck.ok, true, failureDetail(executionSchemaCheck));

  const qualityDir = path.join(dir, "quality");
  const a5 = await new QualityAssessmentAgent().run(
    {
      requirementsFile: pipeline.requirementsFile,
      explorationFile: pipeline.explorationFile,
      scenariosFile: pipeline.scenariosFile,
      casesFile: pipeline.casesFile,
      coverageFile: pipeline.coverageFile,
      gapsFile: pipeline.gapsFile,
      executionFile,
      maxRounds: 3
    },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "quality_assessment",
      stage: "QUALITY_ASSESSMENT",
      round: 1,
      workspaceDir: dir,
      artifactsDir: qualityDir
    })
  );
  assert.equal(a5.status, "completed", a5.warnings.join(" | "));
  const qualityFile = path.join(qualityDir, "quality-assessment.json");
  const quality = JSON.parse(await readFile(qualityFile, "utf8")) as QualityAssessment;

  const reportDir = path.join(dir, "report");
  const reportAgent = new TestReportAgent();
  const reportInput: TestReportAgentInput = {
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
    outputDir: reportDir
  };
  const reportContext = {
    projectId: "demo",
    taskId: "demo-local",
    agentType: "test_report" as const,
    stage: "TEST_REPORT" as const,
    round: 1,
    workspaceDir: dir,
    artifactsDir: reportDir
  };
  const a6 = await reportAgent.run(reportInput, createAgentContext(reportContext));
  assert.equal(a6.status, "completed", a6.warnings.join(" | "));
  const report = JSON.parse(await readFile(path.join(reportDir, "test-report.json"), "utf8")) as TestReport;
  const reportSchemaCheck = getSchemaValidator<TestReport>("test-report.schema.json")(report);
  assert.equal(reportSchemaCheck.ok, true, failureDetail(reportSchemaCheck));

  const coverageAnalysis = JSON.parse(await readFile(path.join(reportDir, "coverage-analysis.json"), "utf8")) as Record<string, unknown>;
  const coverageSchemaCheck = getSchemaValidator<Record<string, unknown>>("coverage-analysis.schema.json")(coverageAnalysis);
  assert.equal(coverageSchemaCheck.ok, true, failureDetail(coverageSchemaCheck));
  const unexecutedFile = JSON.parse(await readFile(path.join(reportDir, "unexecuted.json"), "utf8")) as Record<string, unknown>;
  const unexecutedSchemaCheck = getSchemaValidator<Record<string, unknown>>("unexecuted.schema.json")(unexecutedFile);
  assert.equal(unexecutedSchemaCheck.ok, true, failureDetail(unexecutedSchemaCheck));

  // Deterministic count consistency across A4 / A5 / A6.
  const counts = report.metrics.counts as Record<string, number>;
  assert.equal(counts.cases, pipeline.cases.cases.length);
  assert.equal(counts.executed, execution.counts.executed);
  assert.equal(counts.failed, execution.counts.failed);
  assert.equal(counts.blocked, execution.counts.blocked);
  assert.equal(counts.skipped, execution.counts.skipped);
  assert.equal(counts.defects, quality.defects.length);
  assert.equal(counts.coverageGaps, quality.coverageGaps.length);
  assert.equal((counts.scenarios as number) + (counts.exclusions as number) > 0, true);

  const overviewExecution = (report.overview as { execution: Record<string, number> }).execution;
  assert.equal(overviewExecution.total, execution.counts.total);
  assert.equal(overviewExecution.failed, execution.counts.failed);
  assert.equal(overviewExecution.blocked, execution.counts.blocked);
  assert.equal(overviewExecution.skipped, execution.counts.skipped);
  assert.equal(overviewExecution.unverifiedBusiness, execution.counts.passed - (counts.passed as number));
  assert.equal((counts.passed as number) + overviewExecution.unverifiedBusiness, execution.counts.passed);

  const testExecutionCoverage = report.metrics.testExecutionCoverage as Record<string, number>;
  assert.equal(testExecutionCoverage.totalCases, execution.counts.total);
  const testPassRate = report.metrics.testPassRate as { executed: number; passed: number; rate: number };
  assert.equal(testPassRate.passed, counts.passed);
  assert.equal(testPassRate.rate, testPassRate.executed === 0 ? 0 : Math.round((testPassRate.passed / testPassRate.executed) * 10000) / 10000);

  // Deterministic conclusion/recommendation come from A5/analysis, not AI narrative.
  assert.equal(report.qualityConclusion, quality.qualityConclusion ?? report.qualityConclusion);
  const gate = report.overview.qualityGate as { passed: boolean; blockers: string[] };
  assert.equal(gate.passed, quality.gate.passed);
  assert.deepEqual(gate.blockers, quality.gate.blockers);
  assert.deepEqual(report.defects.length, quality.defects.length);

  // AI narrative is advisory only: metrics, conclusion and recommendation stay identical.
  const aiDir = path.join(dir, "report-ai");
  const provider = providerFrom([
    JSON.stringify({
      executiveSummary: "AI 摘要：整体质量可控，但存在未验证项。",
      riskNotes: ["存在未自动执行的安全与权限场景"],
      warnings: ["AI 提示"]
    })
  ]);
  const aiRun = await reportAgent.run(
    { ...reportInput, outputDir: aiDir },
    createAgentContext({ ...reportContext, artifactsDir: aiDir, ai: new AIAssist({ provider }) })
  );
  assert.equal(aiRun.status, "completed");
  assert.equal(provider.calls.length, 1);
  const aiReport = JSON.parse(await readFile(path.join(aiDir, "test-report.json"), "utf8")) as TestReport;
  assert.deepEqual(aiReport.metrics, report.metrics);
  assert.equal(aiReport.qualityConclusion, report.qualityConclusion);
  assert.equal(aiReport.releaseRecommendation, report.releaseRecommendation);
  assert.deepEqual(aiReport.unexecuted, report.unexecuted);
  const aiNarrative = (aiReport.overview as { aiNarrative?: { executiveSummary: string } }).aiNarrative;
  assert.equal(aiNarrative?.executiveSummary, "AI 摘要：整体质量可控，但存在未验证项。");
  const aiTrace = aiRun.traceability.find((entry) => entry.artifact === "ai-suggestion");
  assert.equal(aiTrace?.aiUsed, true);
  assert.ok((aiTrace?.note ?? "").includes("promptVersion=p7.2-1"));
  assert.equal(aiReport.traceability.some((entry) => entry.artifact === "ai-suggestion"), false);
});

test("P7.2 report workspace: existing round directory is not overwritten and surfaces a warning", async () => {
  const dir = await makeTempDir("autoqa-p72-report-ws-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const execDir = path.join(dir, "exec");
  const execResult = await new TestExecutionAgent().run(
    {
      casesFile: pipeline.casesFile,
      baseUrl: BASE_URL,
      environment: "test",
      allowCaution: true,
      approvals: pipeline.cases.cases.map((item) => ({
        caseId: item.id,
        approvalId: `APR-${item.id}`,
        approvedBy: "tester"
      })),
      runtime: createFakeRuntime(createFakePage()).runtime
    },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "test_execution",
      stage: "TEST_EXECUTION",
      round: 1,
      workspaceDir: dir,
      artifactsDir: execDir
    })
  );
  assert.equal(execResult.status, "completed", execResult.warnings.join(" | "));
  const executionFile = path.join(execDir, "execution-summary.json");
  const qualityDir = path.join(dir, "quality");
  const a5 = await new QualityAssessmentAgent().run(
    {
      requirementsFile: pipeline.requirementsFile,
      explorationFile: pipeline.explorationFile,
      scenariosFile: pipeline.scenariosFile,
      casesFile: pipeline.casesFile,
      executionFile,
      maxRounds: 3
    },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "quality_assessment",
      stage: "QUALITY_ASSESSMENT",
      round: 1,
      workspaceDir: dir,
      artifactsDir: qualityDir
    })
  );
  assert.equal(a5.status, "completed", a5.warnings.join(" | "));

  const reportsRoot = path.join(dir, "reports");
  const reportAgent = new TestReportAgent();
  const baseInput: TestReportAgentInput = {
    requirementsFile: pipeline.requirementsFile,
    explorationFile: pipeline.explorationFile,
    scenariosFile: pipeline.scenariosFile,
    casesFile: pipeline.casesFile,
    executionFile,
    qualityFile: path.join(qualityDir, "quality-assessment.json"),
    feature: "任务管理",
    author: "tester",
    origin: "unit-test",
    env: "test",
    reportsRoot
  };
  const contextArgs = {
    projectId: "demo",
    taskId: "demo-local",
    agentType: "test_report" as const,
    stage: "TEST_REPORT" as const,
    round: 1,
    workspaceDir: dir
  };
  const firstDir = path.join(dir, "report-first");
  const first = await reportAgent.run(baseInput, createAgentContext({ ...contextArgs, artifactsDir: firstDir }));
  assert.equal(first.status, "completed", first.warnings.join(" | "));
  assert.equal(first.warnings.some((warning) => warning.includes("报告工作区轮次目录已存在")), false);
  const secondDir = path.join(dir, "report-second");
  const second = await reportAgent.run(baseInput, createAgentContext({ ...contextArgs, artifactsDir: secondDir }));
  assert.equal(second.status, "completed", second.warnings.join(" | "));
  assert.ok(second.warnings.some((warning) => warning.includes("报告工作区轮次目录已存在")));
  // The current round artifacts are still written to the agent output directory.
  const secondReport = JSON.parse(await readFile(path.join(secondDir, "test-report.json"), "utf8")) as TestReport;
  assert.equal(secondReport.projectId, "demo");
});
