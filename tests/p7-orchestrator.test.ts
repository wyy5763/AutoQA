import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AIProvider } from "../src/ai/types.js";
import type { TestCase } from "../src/core/types.js";
import { AgentOrchestrator, OrchestratorError, STAGE_SEQUENCE } from "../src/orchestrator/index.js";
import type { WorkflowBudgets, WorkflowState } from "../src/orchestrator/index.js";
import {
  BASE_URL,
  SAMPLE_REQUIREMENT,
  alwaysFails,
  buildFeatureMap,
  createFakePage,
  createFakeRuntime,
  makeTempDir,
  writeJson
} from "./p7-helpers.js";

const PROJECT = "demo";

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

interface Fixture {
  dir: string;
  workspaceRoot: string;
  reportsRoot: string;
  requirementFile: string;
  featureMapFile: string;
}

async function prepareFixture(prefix: string): Promise<Fixture> {
  const dir = await makeTempDir(prefix);
  const requirementFile = path.join(dir, "requirement.md");
  await writeFile(requirementFile, SAMPLE_REQUIREMENT, "utf8");
  const featureMapFile = await writeJson(path.join(dir, "feature-map.json"), buildFeatureMap(PROJECT));
  return {
    dir,
    workspaceRoot: path.join(dir, "workspace"),
    reportsRoot: path.join(dir, "reports"),
    requirementFile,
    featureMapFile
  };
}

async function readEvents(eventsFile: string): Promise<Array<{ type: string; stage?: string; detail?: Record<string, unknown> }>> {
  const raw = await readFile(eventsFile, "utf8");
  return raw
    .trim()
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as { type: string; stage?: string; detail?: Record<string, unknown> });
}

async function readAgentResults(agentResultsDir: string): Promise<Array<{ warnings?: string[]; status?: string }>> {
  const names = (await readdir(agentResultsDir)).filter((name) => name.endsWith(".json")).sort();
  const results: Array<{ warnings?: string[]; status?: string }> = [];
  for (const name of names) {
    results.push(await readJson(path.join(agentResultsDir, name)));
  }
  return results;
}

function stageState(state: WorkflowState, stage: string) {
  return state.stages.find((item) => item.stage === stage);
}

// ---------------------------------------------------------------------------
// Full workflow, approval loop, persistence, report workspace
// ---------------------------------------------------------------------------

test("P7 orchestrator runs the six-agent workflow to completion with approval gating, persistence and report workspace", async () => {
  const fixture = await prepareFixture("autoqa-p7-full-");
  const page = createFakePage();
  const fake = createFakeRuntime(page);
  const orchestrator = new AgentOrchestrator({
    workspaceRoot: fixture.workspaceRoot,
    runtime: fake.runtime,
    env: { LOGIN_PASSWORD: "super-secret-value" }
  });
  assert.equal(orchestrator.listAgents().length, 6);
  assert.deepEqual([...orchestrator.listAgents()].sort(), [
    "page_exploration",
    "quality_assessment",
    "requirement_analysis",
    "test_design",
    "test_execution",
    "test_report"
  ]);

  const taskId = "task-full";
  const created = await orchestrator.createTask({
    projectId: PROJECT,
    taskId,
    requirementFile: fixture.requirementFile,
    featureMapFile: fixture.featureMapFile,
    projectUrl: `${BASE_URL}/index.html`,
    environment: "test",
    feature: "任务管理",
    author: "tester",
    origin: "tests/p7-orchestrator.test.ts",
    reportsRoot: fixture.reportsRoot,
    allowCaution: true
  });
  assert.equal(created.resumed, false);
  assert.equal(created.state.status, "CREATED");
  assert.equal(created.state.currentStage, "REQUIREMENT_ANALYSIS");
  assert.equal(created.state.stages.length, 7);
  assert.ok(created.state.stages.every((item) => item.status === "pending" && item.attempts === 0));

  const firstRun = await orchestrator.runTask(taskId, { projectId: PROJECT });
  assert.equal(firstRun.status, "WAITING_APPROVAL");
  assert.equal(firstRun.currentStage, "TEST_EXECUTION");
  for (const stage of ["REQUIREMENT_ANALYSIS", "PAGE_EXPLORATION", "TEST_DESIGN", "DESIGN_GATE"]) {
    const record = stageState(firstRun, stage);
    assert.equal(record?.status, "completed", `${stage} should be completed`);
    assert.equal(record?.attempts, 1, `${stage} attempts`);
    assert.ok((record?.artifacts ?? []).length > 0, `${stage} artifacts`);
  }
  // Every agent-backed stage persists its AgentResult reference; DESIGN_GATE is deterministic orchestration.
  for (const stage of ["REQUIREMENT_ANALYSIS", "PAGE_EXPLORATION", "TEST_DESIGN"]) {
    assert.ok(stageState(firstRun, stage)?.agentResultRef, `${stage} agentResultRef`);
  }
  assert.equal(stageState(firstRun, "DESIGN_GATE")?.agentResultRef, undefined);
  assert.equal(stageState(firstRun, "TEST_EXECUTION")?.status, "blocked");
  assert.equal(stageState(firstRun, "TEST_EXECUTION")?.attempts, 1);
  const required = firstRun.stats.requiresApproval as string[];
  assert.ok(Array.isArray(required) && required.length > 0);

  const taskDir = created.taskDir;
  const casesPath = path.join(taskDir, "round-1", "test-design", "test-cases.json");
  const casesFile = await readJson<{ cases: TestCase[] }>(casesPath);
  const cautionIds = casesFile.cases.filter((item) => item.risk === "caution").map((item) => item.id);
  assert.deepEqual([...required].sort(), [...cautionIds].sort());
  const firstExecution = await readJson<{ results: Array<{ caseId: string; status: string; runId: string }> }>(
    path.join(taskDir, "round-1", "test-execution", "execution-summary.json")
  );
  const safeExecuted = firstExecution.results
    .filter((record) => record.status === "passed" || record.status === "failed")
    .map((record) => record.caseId);
  assert.equal(safeExecuted.length, casesFile.cases.length - cautionIds.length);
  assert.equal(fake.state.created, safeExecuted.length);

  const approved = await orchestrator.approve(
    taskId,
    required.map((caseId) => ({ caseId, approvalId: `APR-${caseId}`, approvedBy: "tester" })),
    { projectId: PROJECT }
  );
  assert.equal(approved.status, "RUNNING");
  assert.equal(approved.approvals?.length, required.length);
  assert.equal(stageState(approved, "TEST_EXECUTION")?.status, "pending");
  assert.equal(stageState(approved, "TEST_EXECUTION")?.attempts, 0);

  const finalState = await orchestrator.runTask(taskId, { projectId: PROJECT });
  assert.equal(finalState.status, "COMPLETED");
  assert.equal(finalState.currentStage, "COMPLETED");
  assert.ok(finalState.finishedAt);
  assert.ok(finalState.stages.every((item) => item.status === "completed"));
  assert.equal(finalState.retestRounds, 0);
  // Already-executed safe cases were reused, not repeated.
  assert.equal(fake.state.created, casesFile.cases.length);
  // baseUrl derived from projectUrl lets relative DSL goto steps target the test environment.
  assert.ok(page.calls.some((call) => call.method === "goto" && String(call.url).startsWith(BASE_URL)));

  const finalExecution = await readJson<{
    counts: { executed: number; passed: number; reused: number };
    results: Array<{ caseId: string; status: string; reused?: boolean; runId: string }>;
  }>(path.join(taskDir, "round-1", "test-execution", "execution-summary.json"));
  assert.equal(finalExecution.counts.executed, casesFile.cases.length);
  assert.equal(finalExecution.counts.passed, casesFile.cases.length);
  assert.equal(finalExecution.counts.reused, safeExecuted.length);
  for (const id of safeExecuted) {
    const record = finalExecution.results.find((item) => item.caseId === id);
    assert.equal(record?.reused, true);
    assert.equal(record?.runId, `${taskId}-R1-${id}`);
  }
  for (const id of cautionIds) {
    const record = finalExecution.results.find((item) => item.caseId === id);
    assert.notEqual(record?.reused, true);
  }

  // Re-running a completed task is idempotent.
  const again = await orchestrator.runTask(taskId, { projectId: PROJECT });
  assert.equal(again.status, "COMPLETED");
  assert.equal(fake.state.created, casesFile.cases.length);

  // Persisted protocol artifacts.
  const paths = orchestrator.taskManager.paths(PROJECT, taskId);
  assert.ok(await exists(paths.stateFile));
  const events = await readEvents(paths.eventsFile);
  const eventTypes = events.map((event) => event.type);
  for (const expected of [
    "task:created",
    "task:started",
    "stage:started",
    "stage:finished",
    "stage:advanced",
    "task:waiting_approval",
    "task:approved",
    "task:completed"
  ]) {
    assert.ok(eventTypes.includes(expected), `event ${expected} should be persisted`);
  }
  for (const stage of ["REQUIREMENT_ANALYSIS", "PAGE_EXPLORATION", "TEST_DESIGN", "TEST_EXECUTION", "QUALITY_ASSESSMENT", "TEST_REPORT"]) {
    assert.ok(await exists(path.join(paths.agentTasksDir, `round-1-${stage}.json`)), `agent task ${stage}`);
    assert.ok(await exists(path.join(paths.agentResultsDir, `round-1-${stage}.json`)), `agent result ${stage}`);
  }

  // Secrets are never persisted to state, cases or reports.
  const stateText = await readFile(paths.stateFile, "utf8");
  assert.equal(stateText.includes("super-secret-value"), false);
  const casesText = await readFile(casesPath, "utf8");
  assert.equal(casesText.includes("super-secret-value"), false);

  // Report artifacts (per-round directory + tester-bak report workspace).
  const reportDir = path.join(taskDir, "round-1", "test-report");
  for (const name of ["test-report.json", "test-report.md", "test-report.html", "defects.md", "coverage-analysis.json", "unexecuted.json"]) {
    assert.ok(await exists(path.join(reportDir, name)), `report artifact ${name}`);
  }
  const report = await readJson<{
    projectId: string;
    metrics: { counts: Record<string, number> };
    traceability: Array<Record<string, unknown>>;
  }>(path.join(reportDir, "test-report.json"));
  assert.equal(report.projectId, PROJECT);
  assert.equal(report.metrics.counts.cases, casesFile.cases.length);
  assert.equal(report.metrics.counts.executed, casesFile.cases.length);
  assert.equal(report.metrics.counts.retestRounds, 0);
  assert.ok(report.traceability.length > 0);
  assert.equal(JSON.stringify(report).includes("super-secret-value"), false);

  const reportDirs = (await readdir(fixture.reportsRoot)).filter((name) => name.includes("任务管理"));
  assert.equal(reportDirs.length, 1);
  const roundDir = path.join(fixture.reportsRoot, reportDirs[0]!);
  for (const name of ["meta.json", "05-测试交付报告.md", "04-缺陷清单.md", "测试报告.html", "test-report.json"]) {
    assert.ok(await exists(path.join(roundDir, name)), `report workspace artifact ${name}`);
  }
});

// ---------------------------------------------------------------------------
// Staged mode, order guards, maxStages
// ---------------------------------------------------------------------------

test("P7 orchestrator supports staged execution, enforces stage order, and bounds maxStages", async () => {
  const fixture = await prepareFixture("autoqa-p7-staged-");
  const orchestrator = new AgentOrchestrator({ workspaceRoot: fixture.workspaceRoot, runtime: createFakeRuntime().runtime });
  const created = await orchestrator.createTask({
    projectId: PROJECT,
    taskId: "staged",
    requirementFile: fixture.requirementFile,
    featureMapFile: fixture.featureMapFile,
    baseUrl: BASE_URL,
    environment: "test",
    dryRun: true
  });
  assert.equal(created.resumed, false);

  await assert.rejects(
    () => orchestrator.runStage("staged", "TEST_DESIGN", { projectId: PROJECT }),
    (error: unknown) => error instanceof OrchestratorError && error.code === "STAGE_ORDER"
  );
  await assert.rejects(
    () => orchestrator.runStage("staged", "NOT_A_STAGE", { projectId: PROJECT }),
    (error: unknown) => error instanceof OrchestratorError && error.code === "STAGE_INVALID"
  );
  await assert.rejects(
    () => orchestrator.approve("staged", [{ caseId: "x", approvalId: "y" }], { projectId: PROJECT }),
    (error: unknown) => error instanceof OrchestratorError && error.code === "APPROVAL_NOT_EXPECTED"
  );

  // maxStages limits how many stages complete in one invocation.
  const partial = await orchestrator.runTask("staged", { projectId: PROJECT, maxStages: 2 });
  assert.equal(partial.status, "RUNNING");
  assert.equal(partial.currentStage, "TEST_DESIGN");
  assert.equal(partial.stages.filter((item) => item.status === "completed").length, 2);
  assert.equal(stageState(partial, "TEST_DESIGN")?.status, "pending");

  let state = await orchestrator.runStage("staged", "TEST_DESIGN", { projectId: PROJECT });
  assert.equal(stageState(state, "TEST_DESIGN")?.status, "completed");
  assert.equal(state.currentStage, "DESIGN_GATE");
  state = await orchestrator.runStage("staged", "DESIGN_GATE", { projectId: PROJECT });
  assert.equal(state.currentStage, "TEST_EXECUTION");
  for (const stage of ["TEST_EXECUTION", "QUALITY_ASSESSMENT", "TEST_REPORT"]) {
    state = await orchestrator.runStage("staged", stage, { projectId: PROJECT });
  }
  assert.equal(state.status, "COMPLETED");
  assert.equal(state.currentStage, "COMPLETED");
  assert.ok(state.stages.every((item) => item.status === "completed"));
  assert.ok(state.stages.every((item) => item.attempts === 1));

  await assert.rejects(
    () => orchestrator.runStage("staged", "TEST_REPORT", { projectId: PROJECT }),
    (error: unknown) => error instanceof OrchestratorError && error.code === "STAGE_ORDER"
  );
});

// ---------------------------------------------------------------------------
// Design gate blocking + resume
// ---------------------------------------------------------------------------

test("P7 orchestrator re-evaluates the design gate, blocks before execution, and resumes precisely after fixing input", async () => {
  const fixture = await prepareFixture("autoqa-p7-gate-");
  const orchestrator = new AgentOrchestrator({ workspaceRoot: fixture.workspaceRoot, runtime: createFakeRuntime().runtime });
  const created = await orchestrator.createTask({
    projectId: PROJECT,
    taskId: "gate",
    requirementFile: fixture.requirementFile,
    featureMapFile: fixture.featureMapFile,
    baseUrl: BASE_URL,
    environment: "test",
    dryRun: true,
    budgets: { maxStageRetries: 1 }
  });
  const taskDir = created.taskDir;
  await orchestrator.runStage("gate", "REQUIREMENT_ANALYSIS", { projectId: PROJECT });
  await orchestrator.runStage("gate", "PAGE_EXPLORATION", { projectId: PROJECT });
  await orchestrator.runStage("gate", "TEST_DESIGN", { projectId: PROJECT });

  const scenariosPath = path.join(taskDir, "round-1", "test-design", "test-scenarios.json");
  const original = await readFile(scenariosPath, "utf8");
  const parsed = JSON.parse(original) as { scenarios: unknown[]; exclusions: unknown[] };
  await writeJson(scenariosPath, { ...parsed, scenarios: [], exclusions: [] });

  const blocked = await orchestrator.runStage("gate", "DESIGN_GATE", { projectId: PROJECT });
  assert.equal(blocked.status, "BLOCKED");
  assert.equal(stageState(blocked, "DESIGN_GATE")?.status, "blocked");
  assert.equal((blocked.stats.blockedAt as { stage: string }).stage, "DESIGN_GATE");
  assert.ok((blocked.stats.blockedAt as { unknowns: string[] }).unknowns.length > 0);
  assert.equal(stageState(blocked, "TEST_EXECUTION")?.status, "pending");
  assert.equal(await exists(path.join(taskDir, "round-1", "test-execution")), false);

  const gateResult = await readJson<{ passed: boolean; storedGatePassed: boolean; matchesStoredGate: boolean; blockers: string[] }>(
    path.join(taskDir, "round-1", "design-gate", "design-gate-result.json")
  );
  assert.equal(gateResult.passed, false);
  assert.equal(gateResult.storedGatePassed, true);
  assert.equal(gateResult.matchesStoredGate, false);
  assert.ok(gateResult.blockers.length > 0);
  const blockEvents = (await readEvents(path.join(taskDir, "events.jsonl"))).map((event) => event.type);
  assert.ok(blockEvents.includes("stage:blocked"));

  // Without resume a blocked task does not progress.
  const noop = await orchestrator.runTask("gate", { projectId: PROJECT });
  assert.equal(noop.status, "BLOCKED");

  await writeFile(scenariosPath, original, "utf8");
  const resumed = await orchestrator.resumeTask("gate", { projectId: PROJECT });
  assert.equal(resumed.status, "COMPLETED");
  // Completed stages are preserved; only DESIGN_GATE is re-run.
  assert.equal(stageState(resumed, "REQUIREMENT_ANALYSIS")?.attempts, 1);
  assert.equal(stageState(resumed, "PAGE_EXPLORATION")?.attempts, 1);
  assert.equal(stageState(resumed, "TEST_DESIGN")?.attempts, 1);
  assert.equal(stageState(resumed, "DESIGN_GATE")?.attempts, 1);
  assert.ok((await readEvents(path.join(taskDir, "events.jsonl"))).some((event) => event.type === "task:resumed"));
});

// ---------------------------------------------------------------------------
// Stage failure retry
// ---------------------------------------------------------------------------

test("P7 orchestrator retries failed stages up to maxStageRetries and recovers from FAILED", async () => {
  const fixture = await prepareFixture("autoqa-p7-retry-");
  const orchestrator = new AgentOrchestrator({ workspaceRoot: fixture.workspaceRoot, runtime: createFakeRuntime().runtime });
  const created = await orchestrator.createTask({
    projectId: PROJECT,
    taskId: "retry",
    requirementFile: fixture.requirementFile,
    featureMapFile: fixture.featureMapFile,
    baseUrl: BASE_URL,
    environment: "test",
    dryRun: true,
    budgets: { maxStageRetries: 1 }
  });
  const taskDir = created.taskDir;
  await orchestrator.runStage("retry", "REQUIREMENT_ANALYSIS", { projectId: PROJECT });
  await orchestrator.runStage("retry", "PAGE_EXPLORATION", { projectId: PROJECT });
  await orchestrator.runStage("retry", "TEST_DESIGN", { projectId: PROJECT });
  const scenariosPath = path.join(taskDir, "round-1", "test-design", "test-scenarios.json");
  const original = await readFile(scenariosPath, "utf8");

  await writeFile(scenariosPath, "{ not valid json", "utf8");
  const failed = await orchestrator.runStage("retry", "DESIGN_GATE", { projectId: PROJECT });
  assert.equal(failed.status, "FAILED");
  const gateRecord = stageState(failed, "DESIGN_GATE");
  assert.equal(gateRecord?.status, "failed");
  assert.equal(gateRecord?.attempts, 2);
  assert.match(gateRecord?.error ?? "", /设计门禁读取输入失败/);
  assert.equal((failed.stats.failedAt as { stage: string }).stage, "DESIGN_GATE");
  const failedEvents = (await readEvents(path.join(taskDir, "events.jsonl"))).map((event) => event.type);
  assert.ok(failedEvents.includes("stage:retry"));
  assert.ok(failedEvents.includes("stage:failed"));

  await writeFile(scenariosPath, original, "utf8");
  const resumed = await orchestrator.resumeTask("retry", { projectId: PROJECT });
  assert.equal(resumed.status, "COMPLETED");
  assert.equal(stageState(resumed, "DESIGN_GATE")?.attempts, 1);
  assert.equal(stageState(resumed, "TEST_DESIGN")?.attempts, 1);
  assert.equal(stageState(resumed, "TEST_REPORT")?.status, "completed");
});

// ---------------------------------------------------------------------------
// NEEDS_INPUT, duplicate createTask, resume
// ---------------------------------------------------------------------------

test("P7 orchestrator reports NEEDS_INPUT for missing requirement input, resumes after restore, and never duplicates a task", async () => {
  const fixture = await prepareFixture("autoqa-p7-needs-");
  const orchestrator = new AgentOrchestrator({ workspaceRoot: fixture.workspaceRoot, runtime: createFakeRuntime().runtime });
  const created = await orchestrator.createTask({
    projectId: PROJECT,
    taskId: "needs",
    requirementText: SAMPLE_REQUIREMENT,
    featureMapFile: fixture.featureMapFile,
    baseUrl: BASE_URL,
    environment: "test",
    dryRun: true
  });
  assert.equal(created.resumed, false);
  assert.ok(created.state.requirementFile);

  // Re-creating the same taskId loads the existing task instead of duplicating it.
  const again = await orchestrator.createTask({ projectId: PROJECT, taskId: "needs" });
  assert.equal(again.resumed, true);
  assert.equal(again.taskDir, created.taskDir);
  assert.equal(again.state.status, "CREATED");
  assert.equal(again.state.createdAt, created.state.createdAt);

  await unlink(created.state.requirementFile!);
  const needsInput = await orchestrator.runTask("needs", { projectId: PROJECT });
  assert.equal(needsInput.status, "NEEDS_INPUT");
  assert.equal((needsInput.stats.blockedAt as { stage: string }).stage, "REQUIREMENT_ANALYSIS");
  assert.equal(stageState(needsInput, "REQUIREMENT_ANALYSIS")?.status, "blocked");

  await writeFile(created.state.requirementFile!, SAMPLE_REQUIREMENT, "utf8");
  const resumed = await orchestrator.resumeTask("needs", { projectId: PROJECT });
  assert.equal(resumed.status, "COMPLETED");
  assert.equal(stageState(resumed, "REQUIREMENT_ANALYSIS")?.status, "completed");
  assert.equal(stageState(resumed, "REQUIREMENT_ANALYSIS")?.attempts, 1);
});

// ---------------------------------------------------------------------------
// Retest loop and retest budget
// ---------------------------------------------------------------------------

test("P7 orchestrator runs a retest loop back to TEST_DESIGN while preserving scenario/case ids", async () => {
  const fixture = await prepareFixture("autoqa-p7-retest-");
  const fake = createFakeRuntime();
  const orchestrator = new AgentOrchestrator({ workspaceRoot: fixture.workspaceRoot, runtime: fake.runtime });
  const created = await orchestrator.createTask({
    projectId: PROJECT,
    taskId: "retest",
    requirementFile: fixture.requirementFile,
    featureMapFile: fixture.featureMapFile,
    baseUrl: BASE_URL,
    environment: "test",
    budgets: { maxRetestRounds: 1 }
  });
  const taskDir = created.taskDir;
  assert.equal(created.state.budgets.maxRetestRounds, 1);
  await orchestrator.runStage("retest", "REQUIREMENT_ANALYSIS", { projectId: PROJECT });
  await orchestrator.runStage("retest", "PAGE_EXPLORATION", { projectId: PROJECT });
  await orchestrator.runStage("retest", "TEST_DESIGN", { projectId: PROJECT });

  // Simulate a round-1 omission of the business_logic dimension for FEAT-001.
  const scenariosPath = path.join(taskDir, "round-1", "test-design", "test-scenarios.json");
  const scenarios = await readJson<{ scenarios: Array<{ featureId: string; dimension: string }>; exclusions: Array<{ featureId: string; dimension: string }> }>(
    scenariosPath
  );
  await writeJson(scenariosPath, {
    ...scenarios,
    scenarios: scenarios.scenarios.filter((item) => !(item.featureId === "FEAT-001" && item.dimension === "business_logic")),
    exclusions: scenarios.exclusions.filter((item) => !(item.featureId === "FEAT-001" && item.dimension === "business_logic"))
  });
  await orchestrator.runStage("retest", "DESIGN_GATE", { projectId: PROJECT });

  const finalState = await orchestrator.runTask("retest", { projectId: PROJECT });
  assert.equal(finalState.status, "COMPLETED");
  assert.equal(finalState.retestRounds, 1);
  assert.equal(finalState.retestHistory.length, 1);
  const history = finalState.retestHistory[0] as {
    round: number;
    requestId: string;
    gaps: Array<{ featureId: string; category: string; missingScenario: string }>;
  };
  assert.equal(history.round, 2);
  assert.equal(history.requestId, "RETEST-002");
  assert.ok(history.gaps.some((gap) => gap.featureId === "FEAT-001" && gap.category === "business_logic"));
  assert.equal(stageState(finalState, "TEST_DESIGN")?.attempts, 2);
  assert.equal(stageState(finalState, "REQUIREMENT_ANALYSIS")?.attempts, 1);
  assert.equal(stageState(finalState, "PAGE_EXPLORATION")?.attempts, 1);

  // Round 2 artifacts: retest scenario generated, previous scenario/case ids preserved.
  const round2Scenarios = await readJson<{
    scenarios: Array<{ scenarioId: string; featureId: string; dimension: string; source?: string; sourceRefs?: string[] }>;
  }>(path.join(taskDir, "round-2", "test-design", "test-scenarios.json"));
  const retestScenario = round2Scenarios.scenarios.find(
    (item) => item.featureId === "FEAT-001" && item.dimension === "business_logic"
  );
  assert.ok(retestScenario);
  assert.equal(retestScenario?.source, "retest");
  assert.ok(retestScenario?.sourceRefs?.some((ref) => ref.includes("RETEST-002")));
  assert.ok(round2Scenarios.scenarios.some((item) => item.scenarioId === "SC-001"));
  assert.ok(round2Scenarios.scenarios.some((item) => item.scenarioId === "SC-018"));
  const round2Cases = await readJson<{ cases: TestCase[] }>(
    path.join(taskDir, "round-2", "test-design", "test-cases.json")
  );
  assert.ok(round2Cases.cases.some((item) => item.id === "TC-FEAT-001-01"));

  const events = (await readEvents(path.join(taskDir, "events.jsonl"))).map((event) => event.type);
  assert.ok(events.includes("retest:requested"));
  assert.ok(events.includes("retest:started"));

  const report = await readJson<{
    metrics: { counts: Record<string, number> };
    overview: { retestRounds: number };
    retestHistory?: Array<Record<string, unknown>>;
  }>(path.join(taskDir, "round-2", "test-report", "test-report.json"));
  assert.equal(report.metrics.counts.retestRounds, 1);
  assert.equal(report.overview.retestRounds, 1);
  assert.equal(report.retestHistory?.length, 1);
  assert.equal(await exists(path.join(taskDir, "round-3")), false);
});

test("P7 orchestrator stops retesting when the retest budget is exhausted and keeps remaining gaps in the report", async () => {
  const fixture = await prepareFixture("autoqa-p7-retest-budget-");
  const orchestrator = new AgentOrchestrator({ workspaceRoot: fixture.workspaceRoot, runtime: createFakeRuntime().runtime });
  const created = await orchestrator.createTask({
    projectId: PROJECT,
    taskId: "retest-budget",
    requirementFile: fixture.requirementFile,
    featureMapFile: fixture.featureMapFile,
    baseUrl: BASE_URL,
    environment: "test",
    budgets: { maxRetestRounds: 0 }
  });
  const taskDir = created.taskDir;
  await orchestrator.runStage("retest-budget", "REQUIREMENT_ANALYSIS", { projectId: PROJECT });
  await orchestrator.runStage("retest-budget", "PAGE_EXPLORATION", { projectId: PROJECT });
  await orchestrator.runStage("retest-budget", "TEST_DESIGN", { projectId: PROJECT });
  const scenariosPath = path.join(taskDir, "round-1", "test-design", "test-scenarios.json");
  const scenarios = await readJson<{ scenarios: Array<{ featureId: string; dimension: string }>; exclusions: Array<{ featureId: string; dimension: string }> }>(
    scenariosPath
  );
  await writeJson(scenariosPath, {
    ...scenarios,
    scenarios: scenarios.scenarios.filter((item) => !(item.featureId === "FEAT-001" && item.dimension === "business_logic")),
    exclusions: scenarios.exclusions.filter((item) => !(item.featureId === "FEAT-001" && item.dimension === "business_logic"))
  });
  await orchestrator.runStage("retest-budget", "DESIGN_GATE", { projectId: PROJECT });

  const finalState = await orchestrator.runTask("retest-budget", { projectId: PROJECT });
  assert.equal(finalState.status, "COMPLETED");
  assert.equal(finalState.retestRounds, 0);
  assert.equal(finalState.retestHistory.length, 0);
  assert.equal(await exists(path.join(taskDir, "round-2")), false);

  const quality = await readJson<{
    retestRequested: boolean;
    gate: { passed: boolean; blockers: string[] };
    coverageGaps: Array<{ featureId: string; dimension: string; closable?: boolean }>;
  }>(path.join(taskDir, "round-1", "quality-assessment", "quality-assessment.json"));
  assert.equal(quality.retestRequested, false);
  assert.equal(quality.gate.passed, false);
  assert.ok(quality.gate.blockers.some((item) => item.includes("补测轮次已用尽") || item.includes("maxRounds=0")));
  assert.ok(quality.coverageGaps.some((gap) => gap.featureId === "FEAT-001" && gap.dimension === "business_logic" && gap.closable === true));

  const report = await readJson<{
    metrics: { counts: Record<string, number> };
    riskAnalysis: Array<{ risk: string }>;
  }>(path.join(taskDir, "round-1", "test-report", "test-report.json"));
  assert.equal(report.metrics.counts.retestRounds, 0);
  assert.equal(report.metrics.counts.coverageGaps, quality.coverageGaps.length);
  assert.ok(report.riskAnalysis.some((item) => item.risk.includes("可补测覆盖缺口")));
});

// ---------------------------------------------------------------------------
// Budgets: maxCasesPerTask, maxTotalRunMs
// ---------------------------------------------------------------------------

test("P7 orchestrator enforces maxCasesPerTask and maxTotalRunMs budgets", async () => {
  const fixture = await prepareFixture("autoqa-p7-budgets-");
  const orchestrator = new AgentOrchestrator({ workspaceRoot: fixture.workspaceRoot, runtime: createFakeRuntime().runtime });

  const capped = await orchestrator.createTask({
    projectId: PROJECT,
    taskId: "budget-cases",
    requirementFile: fixture.requirementFile,
    featureMapFile: fixture.featureMapFile,
    baseUrl: BASE_URL,
    environment: "test",
    dryRun: true,
    budgets: { maxCasesPerTask: 2 }
  });
  assert.equal(capped.state.budgets.maxCasesPerTask, 2);
  const cappedState = await orchestrator.runTask("budget-cases", { projectId: PROJECT });
  assert.equal(cappedState.status, "COMPLETED");
  const cases = await readJson<{ cases: TestCase[] }>(
    path.join(capped.taskDir, "round-1", "test-design", "test-cases.json")
  );
  assert.ok(cases.cases.length <= 2);
  assert.ok(cases.cases.length > 0);
  const designResult = await readJson<{ warnings: string[] }>(
    path.join(capped.taskDir, "agent-results", "round-1-TEST_DESIGN.json")
  );
  assert.ok(designResult.warnings.some((item) => item.includes("截断")));
  const scenarios = await readJson<{ scenarios: Array<{ automatable: boolean; unsupportedReason?: string }> }>(
    path.join(capped.taskDir, "round-1", "test-design", "test-scenarios.json")
  );
  assert.ok(
    scenarios.scenarios.some((item) => !item.automatable && String(item.unsupportedReason ?? "").includes("maxCases=2"))
  );

  const timed = await orchestrator.createTask({
    projectId: PROJECT,
    taskId: "budget-time",
    requirementFile: fixture.requirementFile,
    featureMapFile: fixture.featureMapFile,
    baseUrl: BASE_URL,
    environment: "test",
    dryRun: true,
    budgets: { maxTotalRunMs: 0 }
  });
  const timedState = await orchestrator.runTask("budget-time", { projectId: PROJECT });
  assert.equal(timedState.status, "FAILED");
  assert.match(timedState.error ?? "", /全流程运行时间超出预算/);
  assert.match(timedState.error ?? "", /maxTotalRunMs=0/);
  assert.deepEqual(timedState.stats.remainingStages, [...STAGE_SEQUENCE]);
  assert.ok(timedState.stages.every((item) => item.status === "pending"));
  const events = await readEvents(path.join(timed.taskDir, "events.jsonl"));
  const budgetEvent = events.find((event) => event.type === "budget:exceeded");
  assert.ok(budgetEvent);
  assert.equal(budgetEvent?.detail?.kind, "maxTotalRunMs");
});

// ---------------------------------------------------------------------------
// Project isolation, task lookup and concurrency guards
// ---------------------------------------------------------------------------

test("P7 orchestrator isolates projects, handles ambiguous/missing tasks, and rejects concurrent runs of the same task", async () => {
  const fixture = await prepareFixture("autoqa-p7-isolation-");
  const orchestrator = new AgentOrchestrator({ workspaceRoot: fixture.workspaceRoot, runtime: createFakeRuntime().runtime });

  const a = await orchestrator.createTask({
    projectId: "proj-a",
    taskId: "shared",
    requirementText: SAMPLE_REQUIREMENT,
    featureMapFile: await writeJson(path.join(fixture.dir, "fm-a.json"), buildFeatureMap("proj-a")),
    baseUrl: BASE_URL,
    dryRun: true
  });
  const b = await orchestrator.createTask({
    projectId: "proj-b",
    taskId: "shared",
    requirementText: SAMPLE_REQUIREMENT,
    featureMapFile: await writeJson(path.join(fixture.dir, "fm-b.json"), buildFeatureMap("proj-b")),
    baseUrl: BASE_URL,
    dryRun: true
  });
  assert.notEqual(a.taskDir, b.taskDir);
  assert.equal(a.state.projectId, "proj-a");
  assert.equal(b.state.projectId, "proj-b");

  await assert.rejects(
    () => orchestrator.getStatus("shared"),
    (error: unknown) => error instanceof OrchestratorError && error.code === "TASK_AMBIGUOUS"
  );
  await assert.rejects(
    () => orchestrator.getStatus("no-such-task", "proj-a"),
    (error: unknown) => error instanceof OrchestratorError && error.code === "TASK_NOT_FOUND"
  );
  const statusA = await orchestrator.getStatus("shared", "proj-a");
  assert.equal(statusA.projectId, "proj-a");

  // Running under one projectId never mutates the other project's state.
  const runningB = orchestrator.runTask("shared", { projectId: "proj-b" });
  await assert.rejects(
    () => orchestrator.runTask("shared", { projectId: "proj-b" }),
    (error: unknown) => error instanceof OrchestratorError && error.code === "TASK_BUSY"
  );
  const stateB = await runningB;
  assert.equal(stateB.status, "COMPLETED");
  const untouchedA = await orchestrator.getStatus("shared", "proj-a");
  assert.equal(untouchedA.status, "CREATED");
  assert.ok(untouchedA.stages.every((item) => item.status === "pending"));

  // Cancellation before/without running.
  const cancelTarget = await orchestrator.createTask({
    projectId: "proj-a",
    taskId: "cancel-me",
    requirementText: SAMPLE_REQUIREMENT,
    featureMapFile: a.state.featureMapFile!,
    baseUrl: BASE_URL,
    dryRun: true
  });
  const cancelled = await orchestrator.cancelTask("cancel-me", { projectId: "proj-a", reason: "tester cancelled" });
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(cancelled.error, "tester cancelled");
  assert.ok(cancelled.finishedAt);
  const afterCancel = await orchestrator.runTask("cancel-me", { projectId: "proj-a" });
  assert.equal(afterCancel.status, "CANCELLED");
  assert.equal(stageState(afterCancel, "REQUIREMENT_ANALYSIS")?.status, "pending");
  assert.equal(await exists(path.join(cancelTarget.taskDir, "round-1")), false);

  // AbortSignal cancellation.
  const signalTarget = await orchestrator.createTask({
    projectId: "proj-a",
    taskId: "abort-me",
    requirementText: SAMPLE_REQUIREMENT,
    featureMapFile: a.state.featureMapFile!,
    baseUrl: BASE_URL,
    dryRun: true
  });
  const controller = new AbortController();
  controller.abort();
  const aborted = await orchestrator.runTask("abort-me", { projectId: "proj-a", signal: controller.signal });
  assert.equal(aborted.status, "CANCELLED");
  assert.ok((await readEvents(path.join(signalTarget.taskDir, "events.jsonl"))).some((event) => event.type === "task:cancelled"));
});

// ---------------------------------------------------------------------------
// AI provider integration: advisory only, degradation, budget
// ---------------------------------------------------------------------------

function stageAwareProvider(counter: { calls: number }): AIProvider {
  const responses: Record<string, unknown> = {
    requirement_analysis: { requirements: [], unknowns: [], warnings: [] },
    page_exploration: { pageTypes: [], warnings: [] },
    test_design: { scenarios: [], exclusions: [], warnings: [] },
    quality_assessment: {
      qualityConclusion: "AI 叙述：质量结论保持不变",
      defectSuggestions: [],
      warnings: ["AI 建议需人工确认"]
    },
    test_report: {
      executiveSummary: "AI 摘要：仅供参考",
      riskNotes: ["安全场景需人工执行"],
      warnings: ["AI 摘要为建议内容"]
    }
  };
  return {
    name: "stage-aware-test-provider",
    async generate(input) {
      counter.calls += 1;
      const payload = responses[input.agentType ?? ""] ?? {};
      return { content: JSON.stringify(payload), model: "stage-aware-model" };
    }
  };
}

test("P7 orchestrator keeps AI advisory, degrades when AI is unavailable, and enforces maxAICalls", async () => {
  const fixture = await prepareFixture("autoqa-p7-ai-");

  const createOptions = (taskId: string, budgets?: Partial<WorkflowBudgets>) => ({
    projectId: PROJECT,
    taskId,
    requirementFile: fixture.requirementFile,
    featureMapFile: fixture.featureMapFile,
    baseUrl: BASE_URL,
    environment: "test",
    dryRun: true,
    ...(budgets !== undefined ? { budgets } : {})
  });

  // Baseline: deterministic run without any AI provider.
  const baselineOrchestrator = new AgentOrchestrator({
    workspaceRoot: fixture.workspaceRoot,
    runtime: createFakeRuntime().runtime
  });
  await baselineOrchestrator.createTask(createOptions("ai-baseline"));
  const baseline = await baselineOrchestrator.runTask("ai-baseline", { projectId: PROJECT });
  assert.equal(baseline.status, "COMPLETED");
  assert.equal(baseline.stats.aiCalls, 0);
  const baselineTaskDir = baselineOrchestrator.taskManager.paths(PROJECT, "ai-baseline").taskDir;
  const baselineReport = await readJson<{ metrics: { counts: Record<string, number> } }>(
    path.join(baselineTaskDir, "round-1", "test-report", "test-report.json")
  );
  const baselineQuality = await readJson<{ gate: unknown; defects: unknown[]; retestRequested: boolean }>(
    path.join(baselineTaskDir, "round-1", "quality-assessment", "quality-assessment.json")
  );

  // With AI enabled: advisory narrative is recorded, deterministic numbers/gate stay identical.
  const counter = { calls: 0 };
  const provider = stageAwareProvider(counter);
  const aiOrchestrator = new AgentOrchestrator({
    workspaceRoot: fixture.workspaceRoot,
    runtime: createFakeRuntime().runtime,
    aiProvider: provider
  });
  await aiOrchestrator.createTask(createOptions("ai-enabled"));
  const withAi = await aiOrchestrator.runTask("ai-enabled", { projectId: PROJECT });
  assert.equal(withAi.status, "COMPLETED");
  const aiCalls = Number(withAi.stats.aiCalls);
  assert.ok(aiCalls >= 3);
  assert.equal(counter.calls, aiCalls);
  const aiTaskDir = aiOrchestrator.taskManager.paths(PROJECT, "ai-enabled").taskDir;
  const aiReport = await readJson<{
    metrics: { counts: Record<string, number> };
    overview: { aiNarrative?: { executiveSummary?: string; model?: string } };
  }>(path.join(aiTaskDir, "round-1", "test-report", "test-report.json"));
  const aiQuality = await readJson<{ gate: unknown; defects: unknown[]; retestRequested: boolean; summary: { aiNarrative?: { qualityConclusion?: string; model?: string } } }>(
    path.join(aiTaskDir, "round-1", "quality-assessment", "quality-assessment.json")
  );
  assert.deepEqual(aiReport.metrics.counts, baselineReport.metrics.counts);
  assert.deepEqual(aiQuality.gate, baselineQuality.gate);
  assert.deepEqual(aiQuality.defects, baselineQuality.defects);
  assert.equal(aiQuality.retestRequested, baselineQuality.retestRequested);
  assert.equal(aiReport.overview.aiNarrative?.executiveSummary, "AI 摘要：仅供参考");
  assert.equal(aiReport.overview.aiNarrative?.model, "stage-aware-model");
  assert.equal(aiQuality.summary.aiNarrative?.qualityConclusion, "AI 叙述：质量结论保持不变");

  // maxAICalls budget: only one suggestion is attempted; the deterministic flow still completes.
  const beforeBudgetCalls = counter.calls;
  await aiOrchestrator.createTask(createOptions("ai-budget", { maxAICalls: 1 }));
  const budgetState = await aiOrchestrator.runTask("ai-budget", { projectId: PROJECT });
  assert.equal(budgetState.status, "COMPLETED");
  assert.equal(budgetState.stats.aiCalls, 1);
  assert.equal(counter.calls - beforeBudgetCalls, 1);
  const budgetTaskDir = aiOrchestrator.taskManager.paths(PROJECT, "ai-budget").taskDir;
  const budgetAgentResults = await readAgentResults(path.join(budgetTaskDir, "agent-results"));
  assert.ok(
    budgetAgentResults.some((item) => (item.warnings ?? []).some((warning) => warning.includes("BUDGET_EXCEEDED") || warning.includes("预算")))
  );

  // Unavailable AI provider: all stages still complete deterministically with degradation warnings.
  const failingProvider = alwaysFails("UNAVAILABLE");
  const degradedOrchestrator = new AgentOrchestrator({
    workspaceRoot: fixture.workspaceRoot,
    runtime: createFakeRuntime().runtime,
    aiProvider: failingProvider
  });
  await degradedOrchestrator.createTask(createOptions("ai-unavailable"));
  const degraded = await degradedOrchestrator.runTask("ai-unavailable", { projectId: PROJECT });
  assert.equal(degraded.status, "COMPLETED");
  assert.ok(degraded.stages.every((item) => item.status === "completed"));
  assert.ok(failingProvider.calls.length >= 3);
  assert.equal(degraded.stats.aiCalls, failingProvider.calls.length);
  const degradedTaskDir = degradedOrchestrator.taskManager.paths(PROJECT, "ai-unavailable").taskDir;
  const degradedResults = await readAgentResults(path.join(degradedTaskDir, "agent-results"));
  assert.ok(
    degradedResults.some((item) => (item.warnings ?? []).some((warning) => warning.includes("不可用")))
  );
  const degradedReport = await readJson<{ metrics: { counts: Record<string, number> }; overview: { aiNarrative?: unknown } }>(
    path.join(degradedTaskDir, "round-1", "test-report", "test-report.json")
  );
  assert.deepEqual(degradedReport.metrics.counts, baselineReport.metrics.counts);
  assert.equal(degradedReport.overview.aiNarrative, undefined);
});
