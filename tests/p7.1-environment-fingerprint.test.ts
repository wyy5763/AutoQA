import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createAgentContext } from "../src/agents/base/agent-context.js";
import { TestExecutionAgent } from "../src/agents/test-execution/agent.js";
import {
  buildEnvironmentFingerprint,
  buildEnvironmentMetadata,
  normalizeBaseUrl
} from "../src/agents/test-execution/environment-fingerprint.js";
import type { ExecutionSummaryFile, TestExecutionAgentInput } from "../src/agents/test-execution/types.js";
import type { TestCase } from "../src/core/types.js";
import { AgentOrchestrator } from "../src/orchestrator/index.js";
import type { WorkflowState } from "../src/orchestrator/index.js";
import {
  BASE_URL,
  SAMPLE_REQUIREMENT,
  buildFeatureMap,
  createFakeRuntime,
  makeTempDir,
  prepareDesignPipeline,
  writeJson,
  type DesignPipelineArtifacts
} from "./p7-helpers.js";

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
  contextOverrides: { artifactsDir?: string; round?: number; taskId?: string } = {}
): Promise<{ result: Awaited<ReturnType<TestExecutionAgent["run"]>>; artifactsDir: string; summary: ExecutionSummaryFile }> {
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
      artifactsDir
    })
  );
  const summary = JSON.parse(await readFile(path.join(artifactsDir, "execution-summary.json"), "utf8")) as ExecutionSummaryFile;
  return { result, artifactsDir, summary };
}

function approvalsFor(
  cases: TestCase[],
  options: { approvedAt?: string } = {}
): Array<{ caseId: string; approvalId: string; approvedBy?: string; approvedAt?: string }> {
  return cases.map((item) => ({
    caseId: item.id,
    approvalId: `APR-${item.id}`,
    approvedBy: "tester",
    ...(options.approvedAt !== undefined ? { approvedAt: options.approvedAt } : {})
  }));
}

// ---------------------------------------------------------------------------
// Environment fingerprint primitives
// ---------------------------------------------------------------------------

test("P7.1 environment fingerprint normalizes baseUrl and stays deterministic for the same environment", () => {
  assert.equal(normalizeBaseUrl("http://127.0.0.1:59999/index.html?x=1"), "http://127.0.0.1:59999");
  assert.equal(normalizeBaseUrl("http://Example.COM:80/path"), "http://example.com");
  assert.equal(normalizeBaseUrl("  "), null);
  assert.equal(normalizeBaseUrl(undefined), null);
  assert.equal(normalizeBaseUrl("not a url"), "not a url");

  const base = { projectId: "demo", environment: "test", baseUrl: `${BASE_URL}/index.html` };
  const fingerprint = buildEnvironmentFingerprint(base);
  assert.equal(fingerprint.length, 16);
  // Path/query differences normalize to the same origin -> same environment.
  assert.equal(buildEnvironmentFingerprint({ projectId: "demo", environment: "test", baseUrl: BASE_URL }), fingerprint);
  assert.equal(buildEnvironmentFingerprint({ ...base }), fingerprint);
  // Different project / environment / baseUrl -> different fingerprint.
  assert.notEqual(buildEnvironmentFingerprint({ ...base, projectId: "other" }), fingerprint);
  assert.notEqual(buildEnvironmentFingerprint({ ...base, environment: "staging" }), fingerprint);
  assert.notEqual(buildEnvironmentFingerprint({ ...base, baseUrl: "http://127.0.0.1:59998" }), fingerprint);
  assert.notEqual(buildEnvironmentFingerprint({ ...base, baseUrl: null }), fingerprint);

  const metadata = buildEnvironmentMetadata({
    environment: "test",
    baseUrl: `${BASE_URL}/path`,
    runtimeName: "ego",
    runtimeVersion: "0.6.5"
  });
  assert.deepEqual(metadata, { environment: "test", baseUrl: BASE_URL, runtimeName: "ego", runtimeVersion: "0.6.5" });
  const minimal = buildEnvironmentMetadata({ environment: "test" });
  assert.deepEqual(minimal, { environment: "test", baseUrl: null });
});

// ---------------------------------------------------------------------------
// A4 reuse across environments
// ---------------------------------------------------------------------------

test("P7.1 A4 reuses results only within the same environment and re-executes safe cases when environment or baseUrl changes", async () => {
  const dir = await makeTempDir("autoqa-p71-env-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const allCases = pipeline.cases.cases;
  const safeCases = allCases.filter((item) => item.risk === "safe");
  assert.ok(safeCases.length > 0, "sample requirement should generate safe cases");
  const safeCasesFile = await writeJson(path.join(dir, "safe-cases.json"), { ...pipeline.cases, cases: safeCases });

  const round1 = await runA4(
    pipeline,
    { casesFile: safeCasesFile, runtime: createFakeRuntime().runtime },
    { artifactsDir: path.join(pipeline.workspaceDir, "round1") }
  );
  assert.equal(round1.result.status, "completed");
  const fingerprint = buildEnvironmentFingerprint({ projectId: "demo", environment: "test", baseUrl: BASE_URL });
  assert.equal(round1.summary.environmentFingerprint, fingerprint);
  assert.deepEqual(round1.summary.environmentMetadata, {
    environment: "test",
    baseUrl: BASE_URL,
    runtimeName: "ego",
    runtimeVersion: "p7-test-double"
  });
  assert.ok(round1.summary.results.every((item) => item.environmentFingerprint === fingerprint));
  const round1File = path.join(round1.artifactsDir, "execution-summary.json");

  // 1) Same environment: everything still reused.
  const sameRuntime = createFakeRuntime();
  const round2Same = await runA4(
    pipeline,
    { casesFile: safeCasesFile, previousExecutionFile: round1File, runtime: sameRuntime.runtime },
    { artifactsDir: path.join(pipeline.workspaceDir, "round2-same"), round: 2 }
  );
  assert.equal(round2Same.summary.counts.reused, safeCases.length);
  assert.equal(sameRuntime.state.created, 0);

  // 2) Different environment: no reuse, all safe cases re-executed with the new fingerprint.
  const envRuntime = createFakeRuntime();
  const changedEnv = await runA4(
    pipeline,
    { casesFile: safeCasesFile, previousExecutionFile: round1File, runtime: envRuntime.runtime, environment: "staging" },
    { artifactsDir: path.join(pipeline.workspaceDir, "round2-env"), round: 2 }
  );
  const stagingFingerprint = buildEnvironmentFingerprint({ projectId: "demo", environment: "staging", baseUrl: BASE_URL });
  assert.equal(changedEnv.result.status, "completed");
  assert.equal(changedEnv.summary.counts.reused, 0);
  assert.equal(changedEnv.summary.counts.executed, safeCases.length);
  assert.equal(envRuntime.state.created, safeCases.length);
  assert.equal(changedEnv.summary.environment, "staging");
  assert.equal(changedEnv.summary.environmentFingerprint, stagingFingerprint);
  assert.ok(changedEnv.summary.results.every((item) => item.reused === undefined));
  assert.ok(changedEnv.summary.results.every((item) => item.environmentFingerprint === stagingFingerprint));
  assert.ok(changedEnv.summary.warnings.some((item) => item.includes("环境指纹不一致") && item.includes(fingerprint)));

  // 3) Different baseUrl (different origin): no reuse either.
  const urlRuntime = createFakeRuntime();
  const changedUrl = await runA4(
    pipeline,
    {
      casesFile: safeCasesFile,
      previousExecutionFile: round1File,
      runtime: urlRuntime.runtime,
      baseUrl: "http://127.0.0.1:59998"
    },
    { artifactsDir: path.join(pipeline.workspaceDir, "round2-url"), round: 2 }
  );
  assert.equal(changedUrl.summary.counts.reused, 0);
  assert.equal(urlRuntime.state.created, safeCases.length);
  assert.notEqual(changedUrl.summary.environmentFingerprint, fingerprint);
  assert.ok(changedUrl.summary.warnings.some((item) => item.includes("环境指纹不一致")));

  // 4) Cross-environment risky cases must be re-approved instead of reusing a stale approval/result.
  const approveRound1 = await runA4(
    pipeline,
    { runtime: createFakeRuntime().runtime, allowCaution: true, approvals: approvalsFor(allCases) },
    { artifactsDir: path.join(pipeline.workspaceDir, "risky-round1") }
  );
  assert.equal(approveRound1.result.status, "completed");
  const cautionCases = allCases.filter((item) => item.risk === "caution");
  assert.ok(cautionCases.length > 0);
  const riskyRound1File = path.join(approveRound1.artifactsDir, "execution-summary.json");
  const riskyRuntime = createFakeRuntime();
  const crossEnv = await runA4(
    pipeline,
    {
      previousExecutionFile: riskyRound1File,
      runtime: riskyRuntime.runtime,
      environment: "staging",
      allowCaution: true,
      approvals: approvalsFor(allCases)
    },
    { artifactsDir: path.join(pipeline.workspaceDir, "risky-round2-env"), round: 2 }
  );
  assert.equal(crossEnv.result.status, "blocked");
  assert.equal(crossEnv.result.nextAction, "approval_required");
  assert.deepEqual([...crossEnv.summary.requiresApproval].sort(), cautionCases.map((item) => item.id).sort());
  // Safe cases were re-executed (not reused); risky cases were blocked and never executed with the stale approval.
  assert.equal(riskyRuntime.state.created, allCases.length - cautionCases.length);
  assert.equal(crossEnv.summary.counts.reused, 0);
  for (const id of cautionCases.map((item) => item.id)) {
    const record = crossEnv.summary.results.find((item) => item.caseId === id);
    assert.equal(record?.blockedByApproval, true);
    assert.equal(record?.reused, undefined);
    assert.equal(record?.environmentFingerprint, stagingFingerprint);
  }
  assert.ok(crossEnv.summary.warnings.some((item) => item.includes("执行环境已变化") && item.includes("重新审批")));

  // Fresh approval (after the blocked record) allows the risky cases to execute in the new environment.
  const cautionRecord = crossEnv.summary.results.find((item) => item.risk === "caution");
  const approvedAt = new Date(Date.parse(cautionRecord?.finishedAt ?? new Date().toISOString()) + 1000).toISOString();
  const reapproved = await runA4(
    pipeline,
    {
      previousExecutionFile: riskyRound1File,
      runtime: createFakeRuntime().runtime,
      environment: "staging",
      allowCaution: true,
      approvals: approvalsFor(allCases, { approvedAt })
    },
    { artifactsDir: crossEnv.artifactsDir, round: 2 }
  );
  assert.equal(reapproved.result.status, "completed");
  assert.deepEqual(reapproved.summary.requiresApproval, []);
  // Safe cases already executed in this round/environment are reused; risky cases executed now.
  assert.equal(reapproved.summary.counts.reused, allCases.length - cautionCases.length);
  assert.equal(reapproved.summary.counts.passed, allCases.length);
  assert.ok(reapproved.summary.results.every((item) => item.environmentFingerprint === stagingFingerprint));
});

test("P7.1 A4 never reuses summaries or records that lack the environment fingerprint", async () => {
  const dir = await makeTempDir("autoqa-p71-env-legacy-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const safeCases = pipeline.cases.cases.filter((item) => item.risk === "safe");
  const safeCasesFile = await writeJson(path.join(dir, "safe-cases.json"), { ...pipeline.cases, cases: safeCases });
  const round1 = await runA4(
    pipeline,
    { casesFile: safeCasesFile, runtime: createFakeRuntime().runtime },
    { artifactsDir: path.join(pipeline.workspaceDir, "legacy-round1") }
  );

  // Summary-level fingerprint missing (legacy summary): nothing is reused.
  const legacySummary: ExecutionSummaryFile = { ...round1.summary };
  delete legacySummary.environmentFingerprint;
  delete legacySummary.environmentMetadata;
  legacySummary.results = legacySummary.results.map(({ environmentFingerprint: _omit, ...rest }) => rest);
  const legacyFile = await writeJson(path.join(pipeline.workspaceDir, "legacy-summary.json"), legacySummary);
  const legacyRuntime = createFakeRuntime();
  const round2 = await runA4(
    pipeline,
    { casesFile: safeCasesFile, previousExecutionFile: legacyFile, runtime: legacyRuntime.runtime },
    { artifactsDir: path.join(pipeline.workspaceDir, "legacy-round2"), round: 2 }
  );
  assert.equal(round2.result.status, "completed");
  assert.equal(round2.summary.counts.reused, 0);
  assert.equal(legacyRuntime.state.created, safeCases.length);
  assert.ok(round2.summary.warnings.some((item) => item.includes("缺少执行环境指纹")));
  assert.ok(round2.summary.results.every((item) => item.reused === undefined));

  // Summary fingerprint present but individual records lack it: records still are not reused.
  const recordLegacy: ExecutionSummaryFile = {
    ...round1.summary,
    results: round1.summary.results.map(({ environmentFingerprint: _omit, ...rest }) => rest)
  };
  const recordLegacyFile = await writeJson(path.join(pipeline.workspaceDir, "record-legacy-summary.json"), recordLegacy);
  const recordRuntime = createFakeRuntime();
  const round3 = await runA4(
    pipeline,
    { casesFile: safeCasesFile, previousExecutionFile: recordLegacyFile, runtime: recordRuntime.runtime },
    { artifactsDir: path.join(pipeline.workspaceDir, "record-legacy-round2"), round: 2 }
  );
  assert.equal(round3.summary.counts.reused, 0);
  assert.equal(recordRuntime.state.created, safeCases.length);
  assert.ok(round3.summary.warnings.some((item) => item.includes("缺少环境指纹")));

  // Resume of a current-round summary without fingerprint also refuses reuse.
  const resumeLegacy = { ...round1.summary };
  delete resumeLegacy.environmentFingerprint;
  const resumeDir = path.join(pipeline.workspaceDir, "resume-legacy");
  await mkdir(resumeDir, { recursive: true });
  await writeJson(path.join(resumeDir, "execution-summary.json"), resumeLegacy);
  const resumeRuntime = createFakeRuntime();
  const resumed = await runA4(
    pipeline,
    { casesFile: safeCasesFile, runtime: resumeRuntime.runtime },
    { artifactsDir: resumeDir }
  );
  assert.equal(resumed.summary.counts.reused, 0);
  assert.equal(resumeRuntime.state.created, safeCases.length);
  assert.ok(resumed.summary.warnings.some((item) => item.includes("当前轮已有执行摘要缺少执行环境指纹")));
});

// ---------------------------------------------------------------------------
// Orchestrator integration
// ---------------------------------------------------------------------------

test("P7.1 Orchestrator warns on environment input mismatch without overwriting persisted inputs and blocks stale reuse", async () => {
  const dir = await makeTempDir("autoqa-p71-env-orch-");
  const requirementFile = path.join(dir, "requirement.md");
  await writeFile(requirementFile, SAMPLE_REQUIREMENT, "utf8");
  const featureMapFile = await writeJson(path.join(dir, "feature-map.json"), buildFeatureMap("demo"));
  const fake = createFakeRuntime();
  const orchestrator = new AgentOrchestrator({ workspaceRoot: path.join(dir, "workspace"), runtime: fake.runtime });
  const taskId = "env-task";
  const created = await orchestrator.createTask({
    projectId: "demo",
    taskId,
    requirementFile,
    featureMapFile,
    baseUrl: BASE_URL,
    environment: "test",
    allowCaution: true
  });
  assert.equal(created.resumed, false);

  const firstRun = await orchestrator.runTask(taskId, { projectId: "demo" });
  assert.equal(firstRun.status, "WAITING_APPROVAL");
  const required = (firstRun.stats.requiresApproval as string[]) ?? [];
  assert.ok(required.length > 0);
  const cases = JSON.parse(
    await readFile(path.join(created.taskDir, "round-1", "test-design", "test-cases.json"), "utf8")
  ) as { cases: TestCase[] };
  const safeCount = cases.cases.length - required.length;
  assert.equal(fake.state.created, safeCount);

  // Re-opening the same task with a different environment/baseUrl: warning only, persisted inputs stay untouched.
  const mismatch = await orchestrator.createTask({
    projectId: "demo",
    taskId,
    environment: "staging",
    baseUrl: "http://127.0.0.1:59998"
  });
  assert.equal(mismatch.resumed, true);
  assert.ok((mismatch.warnings ?? []).length >= 2);
  assert.ok(mismatch.warnings?.some((item) => item.includes("持久化执行环境为 test") && item.includes("staging")));
  assert.ok(mismatch.warnings?.some((item) => item.includes("持久化 baseUrl")));
  assert.equal(mismatch.state.inputs.environment, "test");
  assert.equal(mismatch.state.inputs.baseUrl, BASE_URL);
  const mismatchStat = mismatch.state.stats.environmentMismatch as { requested?: { environment?: string } } | undefined;
  assert.equal(mismatchStat?.requested?.environment, "staging");
  const eventsText = await readFile(path.join(created.taskDir, "events.jsonl"), "utf8");
  const warningEvents = eventsText
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; detail?: Record<string, unknown> })
    .filter((event) => event.type === "task:warning");
  assert.equal(warningEvents.length, 1);
  assert.equal(warningEvents[0]?.detail?.kind, "environment_input_mismatch");

  // Approve and resume: because of the environment mismatch, historical results are not reused.
  await orchestrator.approve(
    taskId,
    required.map((caseId) => ({ caseId, approvalId: `APR-${caseId}`, approvedBy: "tester" })),
    { projectId: "demo" }
  );
  const finalState: WorkflowState = await orchestrator.runTask(taskId, { projectId: "demo" });
  assert.equal(finalState.status, "COMPLETED");
  assert.equal(fake.state.created, safeCount + cases.cases.length);

  const execution = JSON.parse(
    await readFile(path.join(created.taskDir, "round-1", "test-execution", "execution-summary.json"), "utf8")
  ) as ExecutionSummaryFile;
  const fingerprint = buildEnvironmentFingerprint({ projectId: "demo", environment: "test", baseUrl: BASE_URL });
  assert.equal(execution.environment, "test");
  assert.equal(execution.environmentFingerprint, fingerprint);
  assert.equal(execution.counts.reused, 0);
  assert.equal(execution.counts.executed, cases.cases.length);
  assert.equal(execution.counts.passed, cases.cases.length);
  assert.ok(execution.results.every((item) => item.reused === undefined && item.environmentFingerprint === fingerprint));
  assert.ok(execution.warnings.some((item) => item.includes("禁止复用历史执行结果")));
  assert.ok(await exists(path.join(created.taskDir, "round-1", "test-report", "test-report.json")));
});
