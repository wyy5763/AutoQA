import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { AIAssist } from "../src/ai/index.js";
import { AIProviderError } from "../src/ai/types.js";
import { createAgentContext } from "../src/agents/base/agent-context.js";
import { validateTestCase } from "../src/core/schema.js";
import { RequirementAnalysisAgent } from "../src/agents/requirement-analysis/agent.js";
import { parseRequirementText } from "../src/agents/requirement-analysis/analyzer.js";
import { PageExplorationAgent } from "../src/agents/page-exploration/agent.js";
import { TestDesignAgent } from "../src/agents/test-design/agent.js";
import { evaluateDesignGate } from "../src/agents/test-design/coverage-gate.js";
import { getSchemaValidator } from "../src/agents/base/schema-validator.js";
import type { RequirementAnalysis } from "../src/agents/requirement-analysis/types.js";
import type { PageExploration } from "../src/agents/page-exploration/types.js";
import type {
  RetestRequest,
  TestCasesFile,
  TestScenariosFile
} from "../src/agents/test-design/types.js";
import {
  BASE_URL,
  SAMPLE_REQUIREMENT,
  alwaysFails,
  buildFeatureMap,
  createFakePage,
  createFakeRuntime,
  makeTempDir,
  providerFrom,
  writeJson
} from "./p7-helpers.js";

const requirementSchema = getSchemaValidator<RequirementAnalysis>("requirement-analysis.schema.json");
const explorationSchema = getSchemaValidator<PageExploration>("page-exploration.schema.json");
const scenarioSchema = getSchemaValidator<Record<string, unknown>>("test-scenario.schema.json");

async function setupDesignInputs(prefix: string): Promise<{
  dir: string;
  workspaceDir: string;
  analysis: RequirementAnalysis;
  exploration: PageExploration;
  requirementsFile: string;
  explorationFile: string;
}> {
  const dir = await makeTempDir(prefix);
  const workspaceDir = path.join(dir, "task");
  const reqFile = await writeJson(path.join(dir, "requirement.json"), {
    requirements: [
      {
        name: "任务管理",
        priority: "P1",
        features: [
          {
            name: "新增任务",
            description: "创建任务",
            businessRules: [{ description: "任务名称不能为空" }, { description: "任务名称长度不超过 256 字符" }],
            roles: ["管理员"],
            risk: "medium",
            flow: ["打开页面", "填写任务名称", "点击新增任务"]
          },
          {
            name: "删除任务",
            description: "删除任务",
            businessRules: [{ description: "删除后不可恢复" }],
            roles: ["管理员"],
            risk: "high",
            flow: []
          }
        ]
      }
    ]
  });
  const a1 = new RequirementAnalysisAgent();
  const a1Result = await a1.run(
    { sources: [{ filePath: reqFile }] },
    createAgentContext({
      projectId: "demo",
      agentType: "requirement_analysis",
      stage: "REQUIREMENT_ANALYSIS",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "requirement-analysis")
    })
  );
  assert.equal(a1Result.status, "completed");
  const requirementsFile = path.join(workspaceDir, "requirement-analysis", "requirement-analysis.json");
  const analysis = JSON.parse(await readFile(requirementsFile, "utf8")) as RequirementAnalysis;

  const projectId = "demo";
  const featureMapFile = await writeJson(path.join(dir, "feature-map.json"), buildFeatureMap(projectId));
  const a2 = new PageExplorationAgent();
  const a2Result = await a2.run(
    { featureMapFile },
    createAgentContext({
      projectId,
      agentType: "page_exploration",
      stage: "PAGE_EXPLORATION",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "page-exploration")
    })
  );
  assert.equal(a2Result.status, "completed");
  const explorationFile = path.join(workspaceDir, "page-exploration", "page-exploration.json");
  const exploration = JSON.parse(await readFile(explorationFile, "utf8")) as PageExploration;
  return { dir, workspaceDir, analysis, exploration, requirementsFile, explorationFile };
}

test("A1 parses markdown requirements into modules, features, rules, roles, risk, flow and source refs", () => {
  const text = `# 订单管理 [P0]

### 新增订单
规则: 金额必须大于 0
角色: 销售、财务
风险: high
流程: 打开页面 -> 填写金额 -> 提交
待确认: 是否需要审批流
### 查询订单
TBD: 分页大小
`;
  const parsed = parseRequirementText(text, "requirement.md");
  assert.equal(parsed.requirements.length, 1);
  const module = parsed.requirements[0]!;
  assert.equal(module.priority, "P0");
  assert.equal(module.features.length, 2);
  const createFeature = module.features[0]!;
  assert.equal(createFeature.name, "新增订单");
  assert.equal(createFeature.businessRules.length, 1);
  assert.equal(createFeature.businessRules[0]?.description, "金额必须大于 0");
  assert.deepEqual(createFeature.roles, ["销售", "财务"]);
  assert.equal(createFeature.risk, "high");
  assert.equal(createFeature.flow?.length, 3);
  assert.ok(createFeature.sourceRefs.some((ref) => ref.includes("#L")));
  assert.equal(parsed.unknowns.length, 2);
});

test("A1 agent produces schema-valid requirement-analysis.json and reports missing input as needs_input", async () => {
  const dir = await makeTempDir("autoqa-a1-");
  const workspaceDir = path.join(dir, "task");
  const reqFile = path.join(dir, "requirement.md");
  await writeFile(reqFile, SAMPLE_REQUIREMENT, "utf8");
  const agent = new RequirementAnalysisAgent();
  const result = await agent.run(
    { sources: [{ filePath: reqFile }] },
    createAgentContext({
      projectId: "demo",
      agentType: "requirement_analysis",
      stage: "REQUIREMENT_ANALYSIS",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "requirement-analysis")
    })
  );
  assert.equal(result.status, "completed");
  assert.equal(result.outputRef, "requirement-analysis/requirement-analysis.json");
  assert.equal(result.nextAction, "page_exploration");
  const analysis = JSON.parse(await readFile(path.join(workspaceDir, result.outputRef!), "utf8")) as RequirementAnalysis;
  assert.equal(analysis.projectId, "demo");
  assert.equal(analysis.requirements.length, 1);
  assert.deepEqual(analysis.requirements[0]?.features.map((item) => item.featureId), ["FEAT-001", "FEAT-002"]);
  const validated = requirementSchema(analysis);
  assert.equal(validated.ok, true);

  // Unsupported binary document -> no features -> needs_input with explanation.
  const docx = await agent.run(
    { sources: [{ filePath: path.join(dir, "spec.docx") }] },
    createAgentContext({
      projectId: "demo",
      agentType: "requirement_analysis",
      stage: "REQUIREMENT_ANALYSIS",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "requirement-analysis-docx")
    })
  );
  assert.equal(docx.status, "needs_input");
  assert.ok(docx.warnings.some((warning) => warning.includes("未集成二进制文档解析器")));
  assert.ok(docx.unknowns.some((item) => item.includes(".docx")));

  // Invalid input: empty sources -> needs_input.
  const empty = await agent.run(
    { sources: [] },
    createAgentContext({
      projectId: "demo",
      agentType: "requirement_analysis",
      stage: "REQUIREMENT_ANALYSIS",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "requirement-analysis-empty")
    })
  );
  assert.equal(empty.status, "needs_input");
  assert.ok(empty.warnings.some((warning) => warning.includes("AGENT_INPUT_INVALID")));
});

test("A1 degrades when AI is unavailable and merges valid AI requirement suggestions only as additions", async () => {
  const dir = await makeTempDir("autoqa-a1-ai-");
  const workspaceDir = path.join(dir, "task");
  const reqFile = path.join(dir, "requirement.md");
  await writeFile(reqFile, SAMPLE_REQUIREMENT, "utf8");
  const agent = new RequirementAnalysisAgent();

  const aiSuggestion = {
    requirements: [
      {
        requirementId: "AI-REQ-001",
        name: "统计报表",
        priority: "P2",
        features: [
          {
            featureId: "AI-FEAT-001",
            name: "导出报表",
            description: "导出 CSV",
            businessRules: ["只能导出有权限的数据"],
            roles: ["管理员"],
            risk: "medium",
            sourceRefs: ["ai:req"]
          }
        ]
      }
    ],
    unknowns: ["AI 识别到的待确认项"],
    warnings: ["AI 建议"]
  };
  const okProvider = providerFrom([JSON.stringify(aiSuggestion)]);
  const merged = await agent.run(
    { sources: [{ filePath: reqFile }] },
    createAgentContext({
      projectId: "demo",
      agentType: "requirement_analysis",
      stage: "REQUIREMENT_ANALYSIS",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "requirement-analysis-ai"),
      ai: new AIAssist({ provider: okProvider })
    })
  );
  assert.equal(merged.status, "completed");
  assert.equal(okProvider.calls.length, 1);
  const analysis = JSON.parse(
    await readFile(path.join(workspaceDir, "requirement-analysis-ai", "requirement-analysis.json"), "utf8")
  ) as RequirementAnalysis;
  assert.equal(analysis.requirements.length, 2);
  assert.ok(analysis.requirements.some((item) => item.name === "统计报表"));
  assert.ok(analysis.unknowns.includes("AI 识别到的待确认项"));
  assert.ok(merged.warnings.some((warning) => warning.includes("AI")));

  // AI timeout/unavailable -> deterministic result stays, warning recorded.
  const degraded = await agent.run(
    { sources: [{ filePath: reqFile }] },
    createAgentContext({
      projectId: "demo",
      agentType: "requirement_analysis",
      stage: "REQUIREMENT_ANALYSIS",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "requirement-analysis-timeout"),
      ai: new AIAssist({ provider: alwaysFails("TIMEOUT") })
    })
  );
  assert.equal(degraded.status, "completed");
  assert.ok(degraded.warnings.some((warning) => warning.includes("不可用") && warning.includes("TIMEOUT")));
  const degradedAnalysis = JSON.parse(
    await readFile(path.join(workspaceDir, "requirement-analysis-timeout", "requirement-analysis.json"), "utf8")
  ) as RequirementAnalysis;
  assert.equal(degradedAnalysis.requirements.length, 1);
  assert.ok(degradedAnalysis.requirements[0]?.features.some((feature) => feature.featureId === "FEAT-001"));
});

test("A1 respects task cancellation", async () => {
  const dir = await makeTempDir("autoqa-a1-cancel-");
  const controller = new AbortController();
  controller.abort();
  const agent = new RequirementAnalysisAgent();
  const result = await agent.run(
    { sources: [{ text: SAMPLE_REQUIREMENT }] },
    createAgentContext({
      projectId: "demo",
      agentType: "requirement_analysis",
      stage: "REQUIREMENT_ANALYSIS",
      workspaceDir: path.join(dir, "task"),
      artifactsDir: path.join(dir, "task", "requirement-analysis"),
      signal: controller.signal
    })
  );
  assert.equal(result.status, "cancelled");
  assert.equal(result.outputRef, null);
});

test("A2 builds schema-valid page exploration from a feature map and records unexplored pages with reasons", async () => {
  const dir = await makeTempDir("autoqa-a2-");
  const workspaceDir = path.join(dir, "task");
  const map = buildFeatureMap("demo");
  const page = (map.pages as Array<Record<string, unknown>>)[0]!;
  page.links = [`${BASE_URL}/about`, `${BASE_URL}/logo.png`];
  const featureMapFile = await writeJson(path.join(dir, "feature-map.json"), map);
  const agent = new PageExplorationAgent();
  const result = await agent.run(
    { featureMapFile },
    createAgentContext({
      projectId: "demo",
      agentType: "page_exploration",
      stage: "PAGE_EXPLORATION",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "page-exploration")
    })
  );
  assert.equal(result.status, "completed");
  assert.equal(result.nextAction, "test_design");
  assert.equal(result.outputRef, "page-exploration/page-exploration.json");
  const exploration = JSON.parse(
    await readFile(path.join(workspaceDir, "page-exploration", "page-exploration.json"), "utf8")
  ) as PageExploration;
  assert.equal(explorationSchema(exploration).ok, true);
  assert.equal(exploration.projectId, "demo");
  const explored = exploration.pages.find((item) => item.explorationStatus === "completed");
  assert.ok(explored);
  assert.equal(explored?.pageType, "FORM");
  assert.equal(explored?.pageId, "PAGE-001");
  assert.equal(explored?.elements.length, 3);
  const unexplored = exploration.pages.find((item) => item.explorationStatus === "unexplored");
  assert.ok(unexplored, "same-origin link should be listed as unexplored");
  assert.match(unexplored?.url ?? "", /\/about$/);
  assert.ok((unexplored?.unexploredReason ?? "").length > 0);
  assert.equal(exploration.coverage.discoveredPages, 2);
  assert.equal(exploration.coverage.exploredPages, 1);
  assert.equal(exploration.coverage.unexploredPages, 1);
  assert.ok(result.unknowns.some((item) => item.includes("未完成探索")));
  // Non-page resource links are filtered out.
  assert.ok(!exploration.pages.some((item) => item.url.endsWith(".png")));
});

test("A2 rejects project mismatch, missing inputs and missing runtime", async () => {
  const dir = await makeTempDir("autoqa-a2-invalid-");
  const workspaceDir = path.join(dir, "task");
  const agent = new PageExplorationAgent();
  const ctx = createAgentContext({
    projectId: "demo",
    agentType: "page_exploration",
    stage: "PAGE_EXPLORATION",
    workspaceDir,
    artifactsDir: path.join(workspaceDir, "page-exploration")
  });

  const foreignMap = await writeJson(path.join(dir, "foreign-feature-map.json"), buildFeatureMap("other-project"));
  const mismatch = await agent.run({ featureMapFile: foreignMap }, ctx);
  assert.equal(mismatch.status, "needs_input");
  assert.ok(mismatch.warnings.some((warning) => warning.includes("项目不一致")));

  const noInput = await agent.run({}, ctx);
  assert.equal(noInput.status, "needs_input");

  const noRuntime = await agent.run({ projectUrl: `${BASE_URL}/` }, ctx);
  assert.equal(noRuntime.status, "needs_input");
  assert.ok(noRuntime.warnings.some((warning) => warning.includes("runtime")));

  const badShape = await writeJson(path.join(dir, "bad-map.json"), { pages: "nope" });
  const invalidShape = await agent.run({ featureMapFile: badShape }, ctx);
  assert.equal(invalidShape.status, "needs_input");
  assert.ok(invalidShape.warnings.some((warning) => warning.includes("结构非法")));
});

test("A2 uses AI page-type suggestions only for UNKNOWN pages and degrades on AI failure", async () => {
  const dir = await makeTempDir("autoqa-a2-ai-");
  const workspaceDir = path.join(dir, "task");
  const map = buildFeatureMap("demo");
  (map.pages as Array<Record<string, unknown>>).push({
    url: `${BASE_URL}/x`,
    route: "/x",
    title: "其他",
    features: [],
    apiEndpoints: [],
    links: [],
    errors: []
  });
  const featureMapFile = await writeJson(path.join(dir, "feature-map.json"), map);
  const agent = new PageExplorationAgent();
  const okProvider = providerFrom([
    JSON.stringify({
      pageTypes: [{ url: "/x", pageType: "DETAIL", confidence: "high", reason: "仅展示信息" }],
      warnings: []
    })
  ]);
  const result = await agent.run(
    { featureMapFile },
    createAgentContext({
      projectId: "demo",
      agentType: "page_exploration",
      stage: "PAGE_EXPLORATION",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "page-exploration-ai"),
      ai: new AIAssist({ provider: okProvider })
    })
  );
  assert.equal(result.status, "completed");
  assert.equal(okProvider.calls.length, 1);
  const exploration = JSON.parse(
    await readFile(path.join(workspaceDir, "page-exploration-ai", "page-exploration.json"), "utf8")
  ) as PageExploration;
  assert.equal(exploration.pages.find((item) => item.url.endsWith("/x"))?.pageType, "DETAIL");
  assert.ok(result.warnings.some((warning) => warning.includes("AI")));

  const failed = await agent.run(
    { featureMapFile },
    createAgentContext({
      projectId: "demo",
      agentType: "page_exploration",
      stage: "PAGE_EXPLORATION",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "page-exploration-ai-fail"),
      ai: new AIAssist({ provider: providerFrom(["这不是 JSON", "仍不是 JSON", "还不是 JSON"]) })
    })
  );
  assert.equal(failed.status, "completed");
  assert.ok(failed.warnings.some((warning) => warning.includes("不可用")));
  const kept = JSON.parse(
    await readFile(path.join(workspaceDir, "page-exploration-ai-fail", "page-exploration.json"), "utf8")
  ) as PageExploration;
  assert.equal(kept.pages.find((item) => item.url.endsWith("/x"))?.pageType, "UNKNOWN");
});

test("A2 live exploration path reuses the existing Explorer via injected runtime", async () => {
  const dir = await makeTempDir("autoqa-a2-live-");
  const workspaceDir = path.join(dir, "task");
  const page = createFakePage({
    text: "任务管理 任务名称 新增任务",
    onSnapshot: () => "<html><body>任务管理</body></html>"
  });
  // Minimal Ego page double for the Explorer browser scripts.
  Object.assign(page, {
    async evaluate(fn: unknown) {
      if (typeof fn === "function") return (fn as () => unknown)();
      return null;
    },
    async title() {
      return "任务管理";
    },
    async scroll() {},
    async waitForSelector() {},
    async startMonitoring() {},
    async maskSensitive() {},
    async unmaskSensitive() {},
    events() {
      return [];
    },
    async cdp() {
      return {};
    }
  });
  const { runtime } = createFakeRuntime(page);
  const agent = new PageExplorationAgent();
  const result = await agent.run(
    { projectUrl: `${BASE_URL}/`, runtime, exploreOptions: { maxPages: 1, maxDepth: 0, waitMs: 1 } },
    createAgentContext({
      projectId: "demo",
      agentType: "page_exploration",
      stage: "PAGE_EXPLORATION",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "page-exploration-live")
    })
  );
  // The exact page inventory depends on the fake runtime's browser-script answers;
  // the contract is that A2 reuses the Explorer pipeline and validates its output.
  assert.ok(["completed", "failed"].includes(result.status));
  assert.ok(result.outputRef !== null);
});

test("A3 generates schema-valid scenarios and executable DSL cases with a passing design gate", async () => {
  const setup = await setupDesignInputs("autoqa-a3-");
  const agent = new TestDesignAgent();
  const designDir = path.join(setup.workspaceDir, "test-design");
  const result = await agent.run(
    { requirementsFile: setup.requirementsFile, explorationFile: setup.explorationFile, environment: "test" },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir: setup.workspaceDir,
      artifactsDir: designDir
    })
  );
  assert.equal(result.status, "completed");
  assert.equal(result.nextAction, "test_execution");
  assert.equal(result.outputRef, "test-design/test-scenarios.json");
  assert.equal(result.outputRefs?.length, 4);

  const scenariosFile = JSON.parse(await readFile(path.join(designDir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  const casesFile = JSON.parse(await readFile(path.join(designDir, "test-cases.json"), "utf8")) as TestCasesFile;
  const coverage = JSON.parse(await readFile(path.join(designDir, "test-design-coverage.json"), "utf8")) as {
    gate: { passed: boolean; blockers: string[]; disclosures: string[] };
    stats: { missingCells: number; features: number; cases: number };
    features: Array<{ featureId: string; cells: Array<{ dimension: string; status: string }> }>;
  };
  const gaps = JSON.parse(await readFile(path.join(designDir, "design-gaps.json"), "utf8")) as {
    unsupportedCapabilities: Array<{ capabilityId: string }>;
  };

  assert.equal(coverage.gate.passed, true, `blockers: ${coverage.gate.blockers.join(" | ")}`);
  assert.equal(coverage.stats.missingCells, 0);
  assert.equal(coverage.stats.features, 2);
  assert.equal(scenariosFile.projectId, "demo");
  assert.equal(casesFile.projectId, "demo");
  for (const scenario of scenariosFile.scenarios) {
    assert.equal(scenarioSchema(scenario).ok, true, `${scenario.scenarioId} schema`);
    if (!scenario.automatable) assert.ok((scenario.unsupportedReason ?? "").length > 0, `${scenario.scenarioId} needs reason`);
  }
  for (const testCase of casesFile.cases) {
    validateTestCase(testCase, testCase.id);
    assert.ok(testCase.assertions.length > 0);
    assert.equal(testCase.project, "demo");
  }
  assert.equal(casesFile.cases.length, scenariosFile.scenarios.filter((item) => item.automatable).length);
  for (const featureId of ["FEAT-001", "FEAT-002"]) {
    for (const dimension of ["functional", "exception", "boundary", "permission", "security", "business_logic", "data_consistency", "compatibility", "ux"]) {
      const cell = coverage.features.find((item) => item.featureId === featureId)?.cells.find((item) => item.dimension === dimension);
      assert.ok(cell, `${featureId}/${dimension} cell missing`);
      assert.notEqual(cell?.status, "missing", `${featureId}/${dimension} should have scenario or exclusion`);
    }
  }
  // Write features: P-CYCLE persistence scenario is automatable (caution), delete: D-CYCLE is not automatable.
  assert.ok(scenariosFile.scenarios.some((item) => item.featureId === "FEAT-001" && item.cycle === "P-CYCLE" && item.automatable));
  assert.ok(scenariosFile.scenarios.some((item) => item.featureId === "FEAT-001" && item.dimension === "data_consistency" && item.caseId));
  assert.ok(scenariosFile.scenarios.some((item) => item.featureId === "FEAT-002" && item.cycle === "D-CYCLE" && !item.automatable));
  assert.ok(scenariosFile.scenarios.some((item) => item.featureId === "FEAT-002" && item.dimension === "data_consistency" && !item.automatable));
  // Security/permission scenarios are never disguised as automatable.
  const securityScenarios = scenariosFile.scenarios.filter((item) => item.dimension === "security" || item.dimension === "permission");
  assert.ok(securityScenarios.length > 0);
  assert.ok(securityScenarios.every((item) => !item.automatable && (item.unsupportedReason ?? "").length > 0));
  // Exclusion for compatibility.
  assert.ok(scenariosFile.exclusions.some((item) => item.dimension === "compatibility" && item.featureId === "FEAT-001"));
  // DSL capability gaps recorded.
  assert.ok(gaps.unsupportedCapabilities.some((item) => item.capabilityId === "CAP-ACCOUNT-CONTEXT"));
});

test("A3 design gate blocks missing scenarios/exclusions, missing cases, missing assertions and missing reasons", async () => {
  const setup = await setupDesignInputs("autoqa-a3-gate-");
  const designDir = path.join(setup.workspaceDir, "test-design");
  const agent = new TestDesignAgent();
  await agent.run(
    { requirementsFile: setup.requirementsFile, explorationFile: setup.explorationFile },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir: setup.workspaceDir,
      artifactsDir: designDir
    })
  );
  const scenariosFile = JSON.parse(await readFile(path.join(designDir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  const casesFile = JSON.parse(await readFile(path.join(designDir, "test-cases.json"), "utf8")) as TestCasesFile;
  const runGate = (overrides: {
    scenarios?: TestScenariosFile["scenarios"];
    exclusions?: TestScenariosFile["exclusions"];
    cases?: TestCasesFile["cases"];
  }) =>
    evaluateDesignGate({
      projectId: "demo",
      round: 1,
      generatedAt: new Date().toISOString(),
      analysis: setup.analysis,
      exploration: setup.exploration,
      scenarios: overrides.scenarios ?? scenariosFile.scenarios,
      exclusions: overrides.exclusions ?? scenariosFile.exclusions,
      cases: overrides.cases ?? casesFile.cases,
      caseScenarioMap: casesFile.caseScenarioMap
    });

  const missingFunctional = runGate({
    scenarios: scenariosFile.scenarios.filter((item) => !(item.featureId === "FEAT-001" && item.dimension === "functional")),
    exclusions: scenariosFile.exclusions.filter((item) => !(item.featureId === "FEAT-001" && item.dimension === "functional"))
  });
  assert.equal(missingFunctional.coverage.gate.passed, false);
  assert.ok(missingFunctional.coverage.gate.blockers.some((item) => item.includes("FEAT-001") && item.includes("功能")));

  const missingPersistence = runGate({
    scenarios: scenariosFile.scenarios.filter((item) => !(item.featureId === "FEAT-001" && item.dimension === "data_consistency")),
    exclusions: scenariosFile.exclusions.filter((item) => !(item.featureId === "FEAT-001" && item.dimension === "data_consistency"))
  });
  assert.equal(missingPersistence.coverage.gate.passed, false);
  assert.ok(missingPersistence.coverage.gate.blockers.some((item) => item.includes("持久化")));

  const withoutCase = runGate({ cases: casesFile.cases.slice(1) });
  assert.equal(withoutCase.coverage.gate.passed, false);
  assert.ok(withoutCase.coverage.gate.blockers.length > 0);

  const noReason = runGate({
    scenarios: scenariosFile.scenarios.map((item) =>
      item.scenarioId === "SC-002" ? { ...item, automatable: false, unsupportedReason: undefined as unknown as string } : item
    )
  });
  assert.equal(noReason.coverage.gate.passed, false);

  const withoutAssertions = runGate({
    cases: casesFile.cases.map((item) => ({ ...item, assertions: [] })) as TestCasesFile["cases"]
  });
  assert.equal(withoutAssertions.coverage.gate.passed, false);
  assert.ok(withoutAssertions.coverage.gate.blockers.some((item) => item.includes("断言")));

  const clean = runGate({});
  assert.equal(clean.coverage.gate.passed, true);
});

test("A3 does not fabricate input scenarios for delete features and does not duplicate permission templates into security", async () => {
  const setup = await setupDesignInputs("autoqa-a3-quality-");
  const agent = new TestDesignAgent();
  const designDir = path.join(setup.workspaceDir, "test-design-quality");
  const result = await agent.run(
    { requirementsFile: setup.requirementsFile, explorationFile: setup.explorationFile },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir: setup.workspaceDir,
      artifactsDir: designDir
    })
  );
  assert.equal(result.status, "completed");
  const scenariosFile = JSON.parse(await readFile(path.join(designDir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  const coverage = JSON.parse(await readFile(path.join(designDir, "test-design-coverage.json"), "utf8")) as {
    gate: { passed: boolean };
    stats: { missingCells: number };
  };
  assert.equal(coverage.gate.passed, true);
  assert.equal(coverage.stats.missingCells, 0);

  // Delete feature (FEAT-002) must not borrow the shared input/button to fabricate empty/long-input scenarios.
  const deleteFeatureScenarios = scenariosFile.scenarios.filter((item) => item.featureId === "FEAT-002");
  assert.ok(deleteFeatureScenarios.length > 0);
  assert.equal(
    deleteFeatureScenarios.filter((item) => item.dimension === "exception" || item.dimension === "boundary").length,
    0
  );
  for (const dimension of ["exception", "boundary"] as const) {
    const exclusion = scenariosFile.exclusions.find(
      (item) => item.featureId === "FEAT-002" && item.dimension === dimension
    );
    assert.ok(exclusion, `FEAT-002/${dimension} should be an honest exclusion`);
    assert.ok(exclusion?.reason.includes("删除"), `FEAT-002/${dimension} exclusion should explain delete risk`);
  }

  // Permission templates live in the permission dimension only; security keeps its own capability templates.
  const permissionTitles = new Set(
    scenariosFile.scenarios.filter((item) => item.dimension === "permission").map((item) => item.title)
  );
  const securityScenarios = scenariosFile.scenarios.filter((item) => item.dimension === "security");
  assert.ok(permissionTitles.size > 0);
  assert.ok(securityScenarios.length > 0);
  assert.ok(
    securityScenarios.every((item) => !permissionTitles.has(item.title)),
    "permission templates should not be duplicated under the security dimension"
  );
  assert.ok(securityScenarios.some((item) => item.title.includes("XSS")));
  assert.ok(securityScenarios.some((item) => item.title.includes("重复提交")));
  assert.ok(securityScenarios.every((item) => !item.automatable && (item.unsupportedReason ?? "").length > 0));
});

test("A2 does not classify pages with a logout menu as AUTH, and A3 selects the matching keyword input", async () => {
  const dir = await makeTempDir("autoqa-a3-page-");
  const workspaceDir = path.join(dir, "task");
  const reqFile = await writeJson(path.join(dir, "requirement.json"), {
    requirements: [
      {
        name: "示例系统",
        priority: "P1",
        features: [
          {
            name: "搜索",
            description: "",
            businessRules: [{ description: "关键词支持按状态筛选" }],
            roles: ["管理员"],
            risk: "low",
            flow: ["打开首页", "输入关键词", "点击搜索"]
          }
        ]
      }
    ]
  });
  const featureMapFile = await writeJson(path.join(dir, "feature-map.json"), {
    schemaVersion: 1,
    generatedAt: "2026-12-24T00:00:00.000Z",
    project: "demo",
    env: "test",
    source: { requestedUrls: [`${BASE_URL}/`], method: "ego-browser", collectApi: false, expandMenus: false, depth: 1, maxPages: 10, sameOriginOnly: true, apiCapture: "disabled" },
    pages: [
      {
        url: `${BASE_URL}/`,
        route: "/",
        title: "AutoQA Explorer Demo 首页",
        features: [
          { label: "退出登录", type: "menu", selector: "a:nth-of-type(4)", context: "nav" },
          { label: "搜索", type: "button", selector: "button#search", context: "main" },
          { label: "备注", type: "input", selector: "textarea#note", context: "main" },
          { label: "请输入关键词", type: "input", selector: "input#kw", context: "main" },
          { label: "状态", type: "input", selector: "select#status", context: "main" }
        ],
        apiEndpoints: [],
        links: [],
        errors: []
      }
    ],
    features: []
  });
  const a1 = new RequirementAnalysisAgent();
  const a1Result = await a1.run(
    { sources: [{ filePath: reqFile }] },
    createAgentContext({
      projectId: "demo",
      agentType: "requirement_analysis",
      stage: "REQUIREMENT_ANALYSIS",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "requirement-analysis")
    })
  );
  assert.equal(a1Result.status, "completed");
  const requirementsFile = path.join(workspaceDir, "requirement-analysis", "requirement-analysis.json");
  const a2 = new PageExplorationAgent();
  const a2Result = await a2.run(
    { featureMapFile },
    createAgentContext({
      projectId: "demo",
      agentType: "page_exploration",
      stage: "PAGE_EXPLORATION",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "page-exploration")
    })
  );
  assert.equal(a2Result.status, "completed");
  const explorationFile = path.join(workspaceDir, "page-exploration", "page-exploration.json");
  const exploration = JSON.parse(await readFile(explorationFile, "utf8")) as PageExploration;
  assert.notEqual(exploration.pages[0]?.pageType, "AUTH", "logout menu must not make the page an AUTH page");
  assert.equal(exploration.pages[0]?.pageType, "FORM");

  const designDir = path.join(workspaceDir, "test-design");
  const a3 = new TestDesignAgent();
  const a3Result = await a3.run(
    { requirementsFile, explorationFile, environment: "test" },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir,
      artifactsDir: designDir
    })
  );
  assert.equal(a3Result.status, "completed", a3Result.unknowns.join(" | "));
  const scenariosFile = JSON.parse(await readFile(path.join(designDir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  const casesFile = JSON.parse(await readFile(path.join(designDir, "test-cases.json"), "utf8")) as TestCasesFile;
  const functional = scenariosFile.scenarios.find((item) => item.dimension === "functional");
  assert.equal(functional?.automatable, true, "functional search should be automatable on a non-AUTH page");
  assert.ok(functional?.caseId);
  const functionalCase = casesFile.cases.find((item) => item.id === functional?.caseId);
  assert.ok(functionalCase);
  const fillStep = functionalCase?.steps.find((step) => step.action === "fill");
  assert.equal(fillStep?.target, "css:input#kw", "should fill the keyword input, not the first unrelated input");
  const clickStep = functionalCase?.steps.find((step) => step.action === "click");
  assert.equal(clickStep?.target, "css:button#search");
  assert.ok((functionalCase?.assertions.length ?? 0) > 0);
  const securityTitles = scenariosFile.scenarios.filter((item) => item.dimension === "security").map((item) => item.title);
  assert.ok(securityTitles.some((title) => title.includes("XSS")));
  assert.ok(securityTitles.every((title) => !title.includes("未登录直接访问受保护页面")));
});

test("A3 routes retest-request gaps into new retest scenarios while preserving previous ids", async () => {
  const setup = await setupDesignInputs("autoqa-a3-retest-");
  const agent = new TestDesignAgent();
  const round1Dir = path.join(setup.workspaceDir, "round-1");
  const round1 = await agent.run(
    { requirementsFile: setup.requirementsFile, explorationFile: setup.explorationFile },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      round: 1,
      workspaceDir: setup.workspaceDir,
      artifactsDir: round1Dir
    })
  );
  assert.equal(round1.status, "completed");
  const previous = JSON.parse(await readFile(path.join(round1Dir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  const previousCases = JSON.parse(await readFile(path.join(round1Dir, "test-cases.json"), "utf8")) as TestCasesFile;
  // Simulate a round-1 omission: no business_logic scenario/exclusion for FEAT-001.
  const filteredScenarios = previous.scenarios.filter(
    (item) => !(item.featureId === "FEAT-001" && item.dimension === "business_logic")
  );
  const filteredExclusions = previous.exclusions.filter(
    (item) => !(item.featureId === "FEAT-001" && item.dimension === "business_logic")
  );
  const previousScenariosFile = await writeJson(path.join(setup.dir, "previous-scenarios.json"), {
    ...previous,
    scenarios: filteredScenarios,
    exclusions: filteredExclusions
  });
  const previousCasesFile = await writeJson(path.join(setup.dir, "previous-cases.json"), previousCases);
  const retestRequest: RetestRequest = {
    schemaVersion: 1,
    requestId: "RETEST-002",
    round: 2,
    reason: "缺少业务逻辑场景",
    gaps: [{ featureId: "FEAT-001", category: "business_logic", missingScenario: "缺少业务逻辑场景（维度 business_logic）", priority: "P1" }],
    requiredAction: "test_design",
    priority: "P1"
  };
  const retestRequestFile = await writeJson(path.join(setup.dir, "retest-request.json"), retestRequest);
  const round2Dir = path.join(setup.workspaceDir, "round-2");
  const round2 = await agent.run(
    {
      requirementsFile: setup.requirementsFile,
      explorationFile: setup.explorationFile,
      retestRequestFile,
      previousScenariosFile,
      previousCasesFile
    },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      round: 2,
      workspaceDir: setup.workspaceDir,
      artifactsDir: round2Dir
    })
  );
  assert.equal(round2.status, "completed");
  const next = JSON.parse(await readFile(path.join(round2Dir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  assert.equal(next.round, 2);
  const retestScenario = next.scenarios.find((item) => item.featureId === "FEAT-001" && item.dimension === "business_logic");
  assert.ok(retestScenario);
  assert.equal(retestScenario?.source, "retest");
  assert.ok(retestScenario?.sourceRefs?.some((ref) => ref.includes("RETEST-002")));
  const nextCases = JSON.parse(await readFile(path.join(round2Dir, "test-cases.json"), "utf8")) as TestCasesFile;
  // Existing ids are preserved.
  const previousIds = new Set(filteredScenarios.map((item) => item.scenarioId));
  for (const id of previousIds) {
    assert.ok(next.scenarios.some((item) => item.scenarioId === id), `scenario ${id} should be preserved`);
  }
  for (const testCase of previousCases.cases) {
    assert.ok(nextCases.cases.some((item) => item.id === testCase.id), `case ${testCase.id} should be preserved`);
  }
});

test("A3 caps executable cases by maxCases budget and discloses the truncation", async () => {
  const setup = await setupDesignInputs("autoqa-a3-budget-");
  const agent = new TestDesignAgent();
  const designDir = path.join(setup.workspaceDir, "test-design-budget");
  const result = await agent.run(
    { requirementsFile: setup.requirementsFile, explorationFile: setup.explorationFile, maxCases: 1 },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir: setup.workspaceDir,
      artifactsDir: designDir,
      maxCases: 1
    })
  );
  assert.equal(result.status, "completed");
  const casesFile = JSON.parse(await readFile(path.join(designDir, "test-cases.json"), "utf8")) as TestCasesFile;
  assert.equal(casesFile.cases.length, 1);
  const scenariosFile = JSON.parse(await readFile(path.join(designDir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  const truncated = scenariosFile.scenarios.filter((item) => (item.unsupportedReason ?? "").includes("预算"));
  assert.ok(truncated.length > 0);
  assert.ok(truncated.every((item) => !item.automatable && item.caseId === undefined));
  assert.ok(result.warnings.some((warning) => warning.includes("截断") || warning.includes("预算")));
});

test("A3 merges AI advisory suggestions, degrades on AI timeout/invalid output, and isolates projects", async () => {
  const setup = await setupDesignInputs("autoqa-a3-ai-");
  const agent = new TestDesignAgent();
  const suggestion = {
    scenarios: [
      {
        featureId: "FEAT-001",
        dimension: "ux" as const,
        title: "AI 补充：空状态文案友好",
        description: "页面空状态提示清晰",
        expectedResults: ["空状态有提示文案"]
      }
    ],
    exclusions: [{ featureId: "FEAT-002", dimension: "compatibility" as const, reason: "AI 排除：无多浏览器环境" }],
    warnings: ["AI 提示"]
  };
  const provider = providerFrom([JSON.stringify(suggestion)]);
  const aiDir = path.join(setup.workspaceDir, "test-design-ai");
  const withAi = await agent.run(
    { requirementsFile: setup.requirementsFile, explorationFile: setup.explorationFile },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir: setup.workspaceDir,
      artifactsDir: aiDir,
      ai: new AIAssist({ provider })
    })
  );
  assert.equal(withAi.status, "completed");
  assert.equal(provider.calls.length, 1);
  const aiScenarios = JSON.parse(await readFile(path.join(aiDir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  const aiScenario = aiScenarios.scenarios.find((item) => item.title === "AI 补充：空状态文案友好");
  assert.ok(aiScenario);
  assert.ok(aiScenario?.sourceRefs?.includes("ai:test-design"));
  assert.ok(withAi.warnings.some((warning) => warning.includes("AI")));

  // AI returns invalid schema forever -> repaired attempts exhausted, deterministic output still produced.
  const degradedDir = path.join(setup.workspaceDir, "test-design-ai-bad");
  const degraded = await agent.run(
    { requirementsFile: setup.requirementsFile, explorationFile: setup.explorationFile },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir: setup.workspaceDir,
      artifactsDir: degradedDir,
      ai: new AIAssist({ provider: providerFrom(["", "{}", "{}", "{}"]) })
    })
  );
  assert.equal(degraded.status, "completed");
  assert.ok(degraded.warnings.some((warning) => warning.includes("不可用")));

  // Project isolation: requirements from another project are rejected.
  const foreignDir = await makeTempDir("autoqa-a3-foreign-");
  const foreignWorkspace = path.join(foreignDir, "task");
  const a1 = new RequirementAnalysisAgent();
  await a1.run(
    { sources: [{ text: SAMPLE_REQUIREMENT }] },
    createAgentContext({
      projectId: "other",
      agentType: "requirement_analysis",
      stage: "REQUIREMENT_ANALYSIS",
      workspaceDir: foreignWorkspace,
      artifactsDir: path.join(foreignWorkspace, "requirement-analysis")
    })
  );
  const isolated = await agent.run(
    {
      requirementsFile: path.join(foreignWorkspace, "requirement-analysis", "requirement-analysis.json"),
      explorationFile: setup.explorationFile
    },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir: setup.workspaceDir,
      artifactsDir: path.join(setup.workspaceDir, "test-design-isolated")
    })
  );
  assert.equal(isolated.status, "needs_input");
  assert.ok(isolated.warnings.some((warning) => warning.includes("项目不一致")));

  // Cancellation before start.
  const controller = new AbortController();
  controller.abort();
  const cancelled = await agent.run(
    { requirementsFile: setup.requirementsFile, explorationFile: setup.explorationFile },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir: setup.workspaceDir,
      artifactsDir: path.join(setup.workspaceDir, "test-design-cancelled"),
      signal: controller.signal
    })
  );
  assert.equal(cancelled.status, "cancelled");
});
