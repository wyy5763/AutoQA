import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AIAssist } from "../src/ai/index.js";
import { BaseAgent } from "../src/agents/base/agent.js";
import { createAgentContext } from "../src/agents/base/agent-context.js";
import { AgentBlockedError, AgentInputError } from "../src/agents/base/agent-errors.js";
import { buildAgentResult, type AgentExecutionOutcome } from "../src/agents/base/agent-result.js";
import { getSchemaValidator } from "../src/agents/base/schema-validator.js";
import type { TraceabilityEntry } from "../src/agents/base/types.js";
import {
  PAGE_EXPLORATION_SYSTEM_PROMPT,
  QUALITY_ASSESSMENT_PROMPT_VERSION,
  QUALITY_ASSESSMENT_SYSTEM_PROMPT,
  REQUIREMENT_ANALYSIS_SYSTEM_PROMPT,
  TEST_DESIGN_SYSTEM_PROMPT,
  TEST_EXECUTION_SYSTEM_PROMPT,
  TEST_REPORT_PROMPT_VERSION,
  TEST_REPORT_SYSTEM_PROMPT
} from "../src/agents/index.js";
import { buildPageTypeSuggestionPrompt } from "../src/agents/page-exploration/prompt.js";
import { QualityAssessmentAgent } from "../src/agents/quality-assessment/agent.js";
import { classifyRetestRoute, retestGapKey } from "../src/agents/quality-assessment/retest-planner.js";
import type { QualityAssessment, QualityCoverageGap } from "../src/agents/quality-assessment/types.js";
import { TestDesignAgent } from "../src/agents/test-design/agent.js";
import type { RetestRequest, TestScenariosFile } from "../src/agents/test-design/types.js";
import { TestExecutionAgent } from "../src/agents/test-execution/agent.js";
import type { ExecutionSummaryFile } from "../src/agents/test-execution/types.js";
import { TestReportAgent } from "../src/agents/test-report/agent.js";
import type { TestReportAgentInput } from "../src/agents/test-report/types.js";
import { CURRENT_DSL_LABEL, CURRENT_DSL_VERSION } from "../src/knowledge/dsl-capabilities.js";
import {
  BASE_URL,
  createFakePage,
  createFakeRuntime,
  makeTempDir,
  prepareDesignPipeline,
  providerFrom,
  writeJson
} from "./p7-helpers.js";

function failureDetail(check: { ok: boolean }): string {
  return check.ok ? "" : JSON.stringify(check);
}

function promptBlock(doc: string, heading: string): string {
  const start = doc.indexOf(`## ${heading}`);
  assert.notEqual(start, -1, `docs/p7-agent-prompts.md should contain section "## ${heading}"`);
  const rest = doc.slice(start);
  const match = /```text\r?\n([\s\S]*?)\r?\n```/.exec(rest);
  assert.ok(match, `section "## ${heading}" should contain a fenced text block`);
  return match[1]!.replace(/\r\n/g, "\n");
}

class InputFailingAgent extends BaseAgent<Record<string, never>> {
  readonly agentType = "test_design" as const;
  readonly description = "test double that raises an input error";
  protected async execute(
    _input: Record<string, never>,
    _context: ReturnType<typeof createAgentContext>,
    _trace: TraceabilityEntry[]
  ): Promise<AgentExecutionOutcome> {
    throw new AgentInputError("缺少测试输入", { missingInputs: ["casesFile", "executionFile"] });
  }
}

class BlockedAgent extends BaseAgent<Record<string, never>> {
  readonly agentType = "test_execution" as const;
  readonly description = "test double that raises a blocked error";
  protected async execute(): Promise<AgentExecutionOutcome> {
    throw new AgentBlockedError("缺少 Ego runtime");
  }
}

test("P7.2 protocol: agent result/task schemas accept blockers, evidenceRefs and artifactRefs", () => {
  const resultValidator = getSchemaValidator<Record<string, unknown>>("agent-result.schema.json");
  const withRefs = buildAgentResult(
    "test_execution",
    {
      summary: "ok",
      outputRef: "execution-summary.json",
      blockers: [{ code: "AGENT_INPUT_INVALID", message: "缺少 casesFile", missingInputs: ["casesFile"] }],
      evidenceRefs: ["execution-summary.json", "runs/R1/TC-001/result.json"]
    },
    new Date().toISOString()
  );
  assert.equal(resultValidator(withRefs).ok, true);
  assert.deepEqual(withRefs.blockers?.[0]?.missingInputs, ["casesFile"]);
  assert.deepEqual(withRefs.evidenceRefs, ["execution-summary.json", "runs/R1/TC-001/result.json"]);

  const withoutOptional = buildAgentResult(
    "test_execution",
    { summary: "ok", outputRef: null, blockers: [], evidenceRefs: [] },
    new Date().toISOString()
  );
  assert.equal(withoutOptional.blockers, undefined);
  assert.equal(withoutOptional.evidenceRefs, undefined);
  assert.equal(resultValidator(withoutOptional).ok, true);

  const taskValidator = getSchemaValidator<Record<string, unknown>>("agent-task.schema.json");
  const task = {
    schemaVersion: 1,
    taskId: "demo-local",
    projectId: "demo",
    agentType: "test_design",
    stage: "TEST_DESIGN",
    inputRefs: ["requirement-analysis/requirement-analysis.json"],
    artifactRefs: [
      { name: "requirements", ref: "requirement-analysis/requirement-analysis.json", schema: "requirement-analysis.schema.json" }
    ],
    outputRef: null,
    status: "running",
    priority: "P2",
    createdAt: "2026-12-24T00:00:00.000Z",
    updatedAt: "2026-12-24T00:00:00.000Z"
  };
  assert.equal(taskValidator(task).ok, true);
});

test("P7.2 protocol: BaseAgent maps input/blocked errors to structured blockers with missingInputs", async () => {
  const dir = await makeTempDir("autoqa-p72-protocol-");
  const context = createAgentContext({
    projectId: "demo",
    taskId: "demo-local",
    agentType: "test_design",
    stage: "TEST_DESIGN",
    workspaceDir: dir,
    artifactsDir: path.join(dir, "artifacts")
  });
  const inputError = await new InputFailingAgent().run({}, context);
  assert.equal(inputError.status, "needs_input");
  assert.equal(inputError.blockers?.length, 1);
  assert.equal(inputError.blockers?.[0]?.code, "AGENT_INPUT_INVALID");
  assert.deepEqual(inputError.blockers?.[0]?.missingInputs, ["casesFile", "executionFile"]);

  const blocked = await new BlockedAgent().run({}, {
    ...context,
    agentType: "test_execution",
    stage: "TEST_EXECUTION"
  });
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.blockers?.[0]?.code, "AGENT_BLOCKED");
});

test("P7.2 prompts stay in sync with docs/p7-agent-prompts.md and declare truncation/version rules", async () => {
  const doc = await readFile(path.join(process.cwd(), "docs", "p7-agent-prompts.md"), "utf8");
  assert.equal(promptBlock(doc, "A1 需求分析"), REQUIREMENT_ANALYSIS_SYSTEM_PROMPT);
  assert.equal(promptBlock(doc, "A2 页面探索"), PAGE_EXPLORATION_SYSTEM_PROMPT);
  assert.equal(promptBlock(doc, "A3 测试设计"), TEST_DESIGN_SYSTEM_PROMPT);
  assert.equal(promptBlock(doc, "A4 测试执行"), TEST_EXECUTION_SYSTEM_PROMPT);
  assert.equal(promptBlock(doc, "A5 质量判断"), QUALITY_ASSESSMENT_SYSTEM_PROMPT);
  assert.equal(promptBlock(doc, "A6 测试报告"), TEST_REPORT_SYSTEM_PROMPT);

  // Every AI prompt that receives truncated summaries must tell the model how to treat the marker.
  for (const prompt of [
    REQUIREMENT_ANALYSIS_SYSTEM_PROMPT,
    TEST_DESIGN_SYSTEM_PROMPT,
    QUALITY_ASSESSMENT_SYSTEM_PROMPT,
    TEST_REPORT_SYSTEM_PROMPT
  ]) {
    assert.ok(prompt.includes("[truncated ... chars]"));
  }
  assert.equal(QUALITY_ASSESSMENT_PROMPT_VERSION, "p7.2-1");
  assert.equal(TEST_REPORT_PROMPT_VERSION, "p7.2-1");
  assert.ok(doc.includes("promptVersion=..."));
  assert.ok(doc.includes("promptVersion"));

  // A4 references the single DSL capability source instead of hard-coded copies.
  assert.equal(CURRENT_DSL_VERSION, "0.4");
  assert.ok(TEST_EXECUTION_SYSTEM_PROMPT.includes(CURRENT_DSL_LABEL));

  // A2 prompt builder truncates oversized page summaries with the visible marker.
  const pages = Array.from({ length: 120 }, (_, index) => ({
    url: `/page-${index}`,
    name: `页面 ${index}`,
    labels: Array.from({ length: 20 }, (__, labelIndex) => `字段-${index}-${labelIndex}-${"说明".repeat(6)}`)
  }));
  const built = buildPageTypeSuggestionPrompt(pages);
  assert.ok(built.userPrompt.includes("[truncated"));
});

test("P7.2 agents report structured missingInputs when required inputs are absent", async () => {
  const dir = await makeTempDir("autoqa-p72-missing-");
  const base = {
    projectId: "demo",
    taskId: "demo-local",
    workspaceDir: dir
  };
  const a3 = await new TestDesignAgent().run(
    { requirementsFile: "", explorationFile: "" },
    createAgentContext({ ...base, agentType: "test_design", stage: "TEST_DESIGN", artifactsDir: path.join(dir, "a3") })
  );
  assert.equal(a3.status, "needs_input");
  assert.deepEqual(a3.blockers?.[0]?.missingInputs, ["requirementsFile", "explorationFile"]);

  const a4 = await new TestExecutionAgent().run(
    { casesFile: "", environment: "test" },
    createAgentContext({ ...base, agentType: "test_execution", stage: "TEST_EXECUTION", artifactsDir: path.join(dir, "a4") })
  );
  assert.equal(a4.status, "needs_input");
  assert.deepEqual(a4.blockers?.[0]?.missingInputs, ["casesFile"]);

  const a5 = await new QualityAssessmentAgent().run(
    { requirementsFile: "", explorationFile: "", scenariosFile: "", casesFile: "", executionFile: "" },
    createAgentContext({ ...base, agentType: "quality_assessment", stage: "QUALITY_ASSESSMENT", artifactsDir: path.join(dir, "a5") })
  );
  assert.equal(a5.status, "needs_input");
  assert.deepEqual(a5.blockers?.[0]?.missingInputs, ["executionFile", "scenariosFile", "casesFile"]);

  const a6 = await new TestReportAgent().run(
    {} as unknown as TestReportAgentInput,
    createAgentContext({ ...base, agentType: "test_report", stage: "TEST_REPORT", artifactsDir: path.join(dir, "a6") })
  );
  assert.equal(a6.status, "needs_input");
  assert.deepEqual(a6.blockers?.[0]?.missingInputs, [
    "requirementsFile",
    "explorationFile",
    "scenariosFile",
    "casesFile",
    "executionFile",
    "qualityFile"
  ]);
});

test("P7.2 A3 consumes retest routes and validates its file-level artifacts", async () => {
  const dir = await makeTempDir("autoqa-p72-a3-routes-");
  const pipeline = await prepareDesignPipeline("demo", dir);

  // Round 1 omitted FEAT-001 business_logic so the design route can add it.
  const previousScenariosFile = await writeJson(path.join(dir, "previous-scenarios.json"), {
    ...pipeline.scenarios,
    scenarios: pipeline.scenarios.scenarios.filter(
      (item) => !(item.featureId === "FEAT-001" && item.dimension === "business_logic")
    ),
    exclusions: pipeline.scenarios.exclusions.filter(
      (item) => !(item.featureId === "FEAT-001" && item.dimension === "business_logic")
    )
  });
  const previousCasesFile = await writeJson(path.join(dir, "previous-cases.json"), pipeline.cases);
  const retest: RetestRequest = {
    schemaVersion: 1,
    requestId: "RETEST-002",
    round: 2,
    reason: "补测路由测试",
    gaps: [
      {
        featureId: "FEAT-001",
        category: "execution",
        sourceDimension: "functional",
        missingScenario: "用例仅含结构断言，需补充业务结果断言",
        priority: "P1",
        route: "assertion_upgrade",
        requiresBusinessAssertion: true
      },
      {
        featureId: "FEAT-001",
        category: "business_logic",
        missingScenario: "缺少业务逻辑场景（维度 business_logic）",
        priority: "P1",
        route: "design"
      },
      {
        featureId: "FEAT-001",
        category: "execution",
        sourceDimension: "exception",
        missingScenario: "用例未执行（执行环境变化）",
        priority: "P2",
        route: "reexecute"
      },
      {
        featureId: "FEAT-002",
        category: "functional",
        missingScenario: "删除权限需人工复核",
        priority: "P2",
        route: "manual"
      }
    ],
    requiredAction: "test_design",
    priority: "P1"
  };
  const retestRequestFile = await writeJson(path.join(dir, "retest-request.json"), retest);
  const round2Dir = path.join(dir, "round-2");
  const result = await new TestDesignAgent().run(
    {
      requirementsFile: pipeline.requirementsFile,
      explorationFile: pipeline.explorationFile,
      retestRequestFile,
      previousScenariosFile,
      previousCasesFile
    },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      round: 2,
      workspaceDir: dir,
      artifactsDir: round2Dir
    })
  );
  assert.equal(result.status, "completed", result.warnings.join(" | "));
  const next = JSON.parse(await readFile(path.join(round2Dir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  const upgrade = next.scenarios.find((item) => item.title === "用例仅含结构断言，需补充业务结果断言");
  assert.ok(upgrade, "assertion_upgrade gap should create a retest scenario");
  assert.equal(upgrade.source, "retest");
  assert.equal(upgrade.requiresBusinessAssertion, true);
  assert.equal(upgrade.dimension, "functional");
  assert.ok(upgrade.caseId);
  const nextCases = JSON.parse(await readFile(path.join(round2Dir, "test-cases.json"), "utf8")) as {
    cases: Array<{ id: string; assertions: Array<{ type: string }> }>;
  };
  const upgradeCase = nextCases.cases.find((item) => item.id === upgrade.caseId);
  assert.ok(upgradeCase);
  assert.ok(upgradeCase?.assertions.some((assertion) => assertion.type === "form-value"));
  const design = next.scenarios.find((item) => item.title === "缺少业务逻辑场景（维度 business_logic）");
  assert.ok(design);
  assert.equal(design.dimension, "business_logic");
  assert.equal(next.scenarios.some((item) => item.title.includes("未执行")), false);
  assert.equal(next.scenarios.some((item) => item.title.includes("权限需人工复核")), false);
  assert.ok(result.warnings.some((warning) => warning.includes("reexecute")));
  assert.ok(result.warnings.some((warning) => warning.includes("manual")));

  for (const [file, schema] of [
    ["test-scenarios.json", "test-scenarios.schema.json"],
    ["test-cases.json", "test-cases.schema.json"],
    ["test-design-coverage.json", "test-design-coverage.schema.json"],
    ["design-gaps.json", "design-gaps.schema.json"]
  ] as const) {
    const data = JSON.parse(await readFile(path.join(round2Dir, file), "utf8")) as Record<string, unknown>;
    const check = getSchemaValidator<Record<string, unknown>>(schema)(data);
    assert.equal(check.ok, true, `${file} should validate against ${schema}: ${failureDetail(check)}`);
  }
});

test("P7.2 A3 marks AI-suggested scenarios with source \"ai\"", async () => {
  const dir = await makeTempDir("autoqa-p72-a3-ai-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const provider = providerFrom([
    JSON.stringify({
      scenarios: [
        {
          featureId: "FEAT-001",
          dimension: "ux",
          title: "AI 补充：空状态文案友好",
          description: "页面空状态提示清晰",
          expectedResults: ["空状态有提示文案"]
        }
      ],
      exclusions: [],
      warnings: []
    })
  ]);
  const designDir = path.join(dir, "test-design-ai");
  const result = await new TestDesignAgent().run(
    { requirementsFile: pipeline.requirementsFile, explorationFile: pipeline.explorationFile },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir: dir,
      artifactsDir: designDir,
      ai: new AIAssist({ provider })
    })
  );
  assert.equal(result.status, "completed");
  assert.equal(provider.calls.length, 1);
  const scenarios = JSON.parse(await readFile(path.join(designDir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  const aiScenario = scenarios.scenarios.find((item) => item.title === "AI 补充：空状态文案友好");
  assert.ok(aiScenario);
  assert.equal(aiScenario?.source, "ai");
  assert.ok(aiScenario?.sourceRefs?.includes("ai:test-design"));
});

test("P7.2 A4 emits structured approvalRequests and evidenceRefs without leaking step values", async () => {
  const dir = await makeTempDir("autoqa-p72-a4-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const cautionIds = pipeline.cases.cases.filter((item) => item.risk === "caution").map((item) => item.id);
  assert.ok(cautionIds.length > 0, "sample pipeline should contain caution cases");
  const artifactsDir = path.join(dir, "exec-awaiting");
  const agent = new TestExecutionAgent();
  const contextArgs = {
    projectId: "demo",
    taskId: "demo-local",
    agentType: "test_execution" as const,
    stage: "TEST_EXECUTION" as const,
    round: 1,
    workspaceDir: dir
  };
  const awaiting = await agent.run(
    {
      casesFile: pipeline.casesFile,
      baseUrl: BASE_URL,
      environment: "test",
      allowCaution: true,
      runtime: createFakeRuntime(createFakePage()).runtime
    },
    createAgentContext({ ...contextArgs, artifactsDir })
  );
  assert.equal(awaiting.status, "blocked");
  const summary = JSON.parse(await readFile(path.join(artifactsDir, "execution-summary.json"), "utf8")) as ExecutionSummaryFile;
  const validator = getSchemaValidator<ExecutionSummaryFile>("execution-summary.schema.json");
  const check = validator(summary);
  assert.equal(check.ok, true, failureDetail(check));
  assert.ok(summary.approvalRequests && summary.approvalRequests.length === cautionIds.length);
  for (const request of summary.approvalRequests ?? []) {
    assert.ok(cautionIds.includes(request.caseId));
    assert.equal(request.risk, "caution");
    assert.ok(request.title.length > 0);
    assert.ok(request.stepsSummary.length > 0);
    assert.equal(request.approvalId, `${request.caseId}-${(summary.environmentFingerprint ?? "").slice(0, 8)}`);
    assert.equal(request.stepsSummary.includes("value="), false);
  }

  // Approved run completes and fills evidenceRefs on the agent result.
  const approvedDir = path.join(dir, "exec-approved");
  const approved = await agent.run(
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
    createAgentContext({ ...contextArgs, artifactsDir: approvedDir })
  );
  assert.equal(approved.status, "completed", approved.warnings.join(" | "));
  assert.ok((approved.evidenceRefs ?? []).length > 0);
  assert.equal(approved.blockers, undefined);
});

test("P7.2 A5 classifies retest routes, dedupes gap keys, fills evidenceRefs and reads legacy artifacts tolerantly", async () => {
  const gap = (overrides: Partial<QualityCoverageGap> = {}): QualityCoverageGap => ({
    gapId: "GAP-001",
    featureId: "FEAT-001",
    dimension: "functional",
    category: "functional",
    missingScenario: "缺少功能场景",
    severity: "medium",
    closable: true,
    ...overrides
  });
  assert.equal(classifyRetestRoute(gap({ closable: false })), "manual");
  assert.equal(classifyRetestRoute(gap({ requiresBusinessAssertion: true })), "assertion_upgrade");
  assert.equal(
    classifyRetestRoute(gap({ category: "execution", sourceDimension: "functional", missingScenario: "用例 TC-001 未执行" })),
    "reexecute"
  );
  assert.equal(
    classifyRetestRoute(gap({ category: "execution", sourceDimension: "functional", missingScenario: "执行环境变化" })),
    "reexecute"
  );
  assert.equal(
    classifyRetestRoute(gap({ category: "execution", sourceDimension: "functional", missingScenario: "执行结果与预期不一致" })),
    "design"
  );
  assert.equal(classifyRetestRoute(gap({ dimension: "boundary", category: "boundary", missingScenario: "缺少边界场景" })), "design");
  assert.equal(
    retestGapKey({ featureId: "FEAT-001", category: "execution", missingScenario: "x", sourceDimension: "data_consistency" }),
    retestGapKey({ featureId: "FEAT-001", category: "data_consistency", missingScenario: "x" })
  );

  const dir = await makeTempDir("autoqa-p72-a5-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const approvals = pipeline.cases.cases.map((item) => ({
    caseId: item.id,
    approvalId: `APR-${item.id}`,
    approvedBy: "tester"
  }));
  const execDir = path.join(dir, "exec");
  const execResult = await new TestExecutionAgent().run(
    {
      casesFile: pipeline.casesFile,
      baseUrl: BASE_URL,
      environment: "test",
      allowCaution: true,
      approvals,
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

  // Legacy scenarios file has an unexpected extra root field: A5 must warn and continue.
  const legacyScenarios = JSON.parse(await readFile(pipeline.scenariosFile, "utf8")) as Record<string, unknown>;
  const legacyScenariosFile = await writeJson(path.join(dir, "legacy-scenarios.json"), {
    ...legacyScenarios,
    legacyRootField: { from: "p7.1" }
  });
  const a5Dir = path.join(dir, "quality");
  const result = await new QualityAssessmentAgent().run(
    {
      requirementsFile: pipeline.requirementsFile,
      explorationFile: pipeline.explorationFile,
      scenariosFile: legacyScenariosFile,
      casesFile: pipeline.casesFile,
      coverageFile: pipeline.coverageFile,
      gapsFile: pipeline.gapsFile,
      executionFile: path.join(execDir, "execution-summary.json"),
      maxRounds: 3
    },
    createAgentContext({
      projectId: "demo",
      taskId: "demo-local",
      agentType: "quality_assessment",
      stage: "QUALITY_ASSESSMENT",
      round: 1,
      workspaceDir: dir,
      artifactsDir: a5Dir
    })
  );
  assert.equal(result.status, "completed", result.warnings.join(" | "));
  assert.ok(result.warnings.some((warning) => warning.includes("历史产物") && warning.includes("兼容模式")));
  assert.ok((result.evidenceRefs ?? []).length > 0);
  const assessment = JSON.parse(await readFile(path.join(a5Dir, "quality-assessment.json"), "utf8")) as QualityAssessment;
  const validator = getSchemaValidator<QualityAssessment>("quality-assessment.schema.json");
  const check = validator(assessment);
  assert.equal(check.ok, true, failureDetail(check));
  for (const item of assessment.coverageGaps) {
    assert.ok(
      item.route === "design" || item.route === "assertion_upgrade" || item.route === "reexecute" || item.route === "manual",
      `gap ${item.gapId} should carry a route`
    );
  }
  // When retestRequested is false no retest-request.json is written.
  const retestExists = await readFile(path.join(a5Dir, "retest-request.json"), "utf8").then(
    () => true,
    () => false
  );
  assert.equal(retestExists, assessment.retestRequested === true);
});
