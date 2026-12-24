import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createAgentContext } from "../src/agents/base/agent-context.js";
import { RequirementAnalysisAgent } from "../src/agents/requirement-analysis/agent.js";
import { PageExplorationAgent } from "../src/agents/page-exploration/agent.js";
import { TestDesignAgent } from "../src/agents/test-design/agent.js";
import {
  matchInput,
  matchPrimaryButton,
  matchTextAnchor
} from "../src/agents/test-design/rule-engine.js";
import type { PageElement, ExploredPage } from "../src/agents/page-exploration/types.js";
import type { TestCasesFile, TestScenariosFile } from "../src/agents/test-design/types.js";
import { BASE_URL, makeTempDir, prepareDesignPipeline, writeJson } from "./p7-helpers.js";

type ElementInput = { type: string; label: string; selector?: string; risk?: PageElement["risk"]; disabled?: boolean };

function makePage(elements: ElementInput[]): ExploredPage {
  return {
    pageId: "PAGE-001",
    name: "测试页面",
    url: `${BASE_URL}/`,
    pageType: "FORM",
    features: [],
    elements: elements.map((element, index): PageElement => ({
      elementId: `EL-${index + 1}`,
      type: element.type,
      label: element.label,
      selector: element.selector ?? (element.type === "input" ? `input#el-${index + 1}` : `#el-${index + 1}`),
      ...(element.risk !== undefined ? { risk: element.risk } : {}),
      ...(element.disabled !== undefined ? { disabled: element.disabled } : {})
    })),
    businessFlows: [],
    apiObservations: [],
    explorationStatus: "completed"
  };
}

// ---------------------------------------------------------------------------
// Unit tests: control matching confidence
// ---------------------------------------------------------------------------

test("P7.1 matchInput scores exact/contains/token labels and never falls back to the first input", () => {
  // Exact match -> 1.0 high.
  const exact = matchInput(makePage([{ type: "input", label: "保存", selector: "input#save" }]), "保存");
  assert.equal(exact.confidence, "high");
  assert.equal(exact.score, 1);
  assert.equal(exact.code, "matched");
  assert.equal(exact.element?.selector, "input#save");

  // Contains match -> 0.85 high.
  const contains = matchInput(
    makePage([{ type: "input", label: "任务名称", selector: "input#task-name" }]),
    "新增任务 任务名称不能为空 填写任务名称 点击新增任务"
  );
  assert.equal(contains.confidence, "high");
  assert.equal(contains.score, 0.85);
  assert.equal(contains.element?.selector, "input#task-name");

  // Token overlap -> 0.6 medium (still selectable).
  const tokens = matchInput(
    makePage([{ type: "input", label: "关键词输入框", selector: "input#kw" }]),
    "搜索 关键词支持按状态筛选 输入关键词 点击搜索"
  );
  assert.equal(tokens.confidence, "medium");
  assert.equal(tokens.score, 0.6);
  assert.equal(tokens.element?.selector, "input#kw");

  // Single-character label is downgraded below the medium threshold.
  const shortLabel = matchInput(makePage([{ type: "input", label: "名" }]), "名 称填写");
  assert.equal(shortLabel.confidence, "low");
  assert.equal(shortLabel.code, "below_threshold");
  assert.equal(shortLabel.element, undefined);

  // Multiple inputs with no overlap -> low, no element, explicit reason (no first-input fallback).
  const noMatch = matchInput(
    makePage([
      { type: "input", label: "备注", selector: "textarea#note" },
      { type: "input", label: "说明", selector: "input#remark" }
    ]),
    "导出报表 导出Excel"
  );
  assert.equal(noMatch.confidence, "low");
  assert.equal(noMatch.code, "no_match");
  assert.equal(noMatch.element, undefined);
  assert.equal(noMatch.candidates, 2);
  assert.match(noMatch.reason, /无匹配|未自动选择/);

  // Ambiguous inputs (near-identical scores) -> low, no element.
  const ambiguous = matchInput(
    makePage([
      { type: "input", label: "任务名称", selector: "input#a" },
      { type: "input", label: "任务名称", selector: "input#b" }
    ]),
    "任务名称"
  );
  assert.equal(ambiguous.confidence, "low");
  assert.equal(ambiguous.code, "ambiguous");
  assert.equal(ambiguous.element, undefined);
  assert.match(ambiguous.reason, /匹配度接近/);

  // Page without inputs -> no_element (not a confidence problem).
  const noElement = matchInput(makePage([{ type: "button", label: "保存", risk: "safe" }]), "保存");
  assert.equal(noElement.confidence, "low");
  assert.equal(noElement.code, "no_element");
  assert.equal(noElement.element, undefined);
});

test("P7.1 matchPrimaryButton excludes destructive buttons and only allows a unique generic fallback", () => {
  // Destructive button is never selected; feature text with delete semantics blocks generic fallback too.
  const destructive = matchPrimaryButton(
    makePage([
      { type: "button", label: "删除任务", selector: "button#delete", risk: "destructive" },
      { type: "button", label: "提交", selector: "button#submit", risk: "safe" }
    ]),
    "删除任务 删除后不可恢复"
  );
  assert.equal(destructive.confidence, "low");
  assert.equal(destructive.element, undefined);

  const onlyDestructive = matchPrimaryButton(
    makePage([{ type: "button", label: "删除任务", selector: "button#delete", risk: "destructive" }]),
    "删除任务"
  );
  assert.equal(onlyDestructive.code, "no_element");
  assert.equal(onlyDestructive.element, undefined);

  // Unique generic submit button -> medium generic fallback.
  const generic = matchPrimaryButton(
    makePage([{ type: "button", label: "提交", selector: "button#submit", risk: "safe" }]),
    "完成订单"
  );
  assert.equal(generic.confidence, "medium");
  assert.equal(generic.code, "generic_fallback");
  assert.equal(generic.element?.selector, "button#submit");

  // Multiple generic buttons -> ambiguous, no element.
  const multipleGeneric = matchPrimaryButton(
    makePage([
      { type: "button", label: "提交", selector: "button#submit", risk: "safe" },
      { type: "button", label: "保存", selector: "button#save", risk: "safe" }
    ]),
    "完成订单"
  );
  assert.equal(multipleGeneric.confidence, "low");
  assert.equal(multipleGeneric.code, "ambiguous");
  assert.equal(multipleGeneric.element, undefined);

  // Ambiguous direct matches -> low, no element.
  const ambiguous = matchPrimaryButton(
    makePage([
      { type: "button", label: "批量任务", selector: "button#a", risk: "safe" },
      { type: "button", label: "批量任务", selector: "button#b", risk: "safe" }
    ]),
    "批量任务处理"
  );
  assert.equal(ambiguous.confidence, "low");
  assert.equal(ambiguous.code, "ambiguous");
  assert.equal(ambiguous.element, undefined);

  // Weak token overlap below medium threshold -> low, no element.
  const weak = matchPrimaryButton(
    makePage([{ type: "button", label: "任务报表", selector: "button#report", risk: "safe" }]),
    "任务列表页说明"
  );
  assert.equal(weak.confidence, "low");
  assert.equal(weak.code, "below_threshold");
  assert.equal(weak.element, undefined);

  // Direct matches win: high confidence, non-destructive.
  const matched = matchPrimaryButton(
    makePage([{ type: "button", label: "搜索", selector: "button#search", risk: "safe" }]),
    "搜索 关键词支持按状态筛选 输入关键词 点击搜索"
  );
  assert.equal(matched.confidence, "high");
  assert.equal(matched.code, "matched");
  assert.equal(matched.element?.selector, "button#search");
});

test("P7.1 matchTextAnchor prefers feature-matched safe anchors and marks generic anchors low confidence", () => {
  const matched = matchTextAnchor(
    makePage([
      { type: "menu", label: "退出登录", selector: "a#logout", risk: "destructive" },
      { type: "button", label: "搜索", selector: "button#search", risk: "safe" }
    ]),
    "搜索 关键词筛选"
  );
  assert.equal(matched.confidence, "high");
  assert.equal(matched.code, "matched");
  assert.equal(matched.element?.selector, "button#search");

  const generic = matchTextAnchor(
    makePage([
      { type: "menu", label: "首页", selector: "a#home", risk: "safe" },
      { type: "tab", label: "设置", selector: "a#settings", risk: "safe" }
    ]),
    "导出报表"
  );
  assert.equal(generic.confidence, "low");
  assert.equal(generic.code, "generic_fallback");
  assert.equal(generic.score, 0);
  assert.equal(generic.element?.selector, "a#home");
  assert.match(generic.reason, /通用锚点/);

  const none = matchTextAnchor(makePage([{ type: "button", label: "删除", risk: "destructive" }]), "导出报表");
  assert.equal(none.confidence, "low");
  assert.equal(none.code, "no_element");
  assert.equal(none.element, undefined);
});

// ---------------------------------------------------------------------------
// A3 integration
// ---------------------------------------------------------------------------

test("P7.1 A3 does not auto-select low-confidence controls and discloses the exclusion reason", async () => {
  const dir = await makeTempDir("autoqa-p71-control-");
  const workspaceDir = path.join(dir, "task");
  const requirementFile = path.join(dir, "requirement.md");
  await writeFile(
    requirementFile,
    `# 订单管理

### 新增订单
规则: 订单号不能为空
角色: 管理员
流程: 打开页面 -> 输入订单号 -> 点击保存
`,
    "utf8"
  );
  const featureMapFile = await writeJson(path.join(dir, "feature-map.json"), {
    schemaVersion: 1,
    generatedAt: "2026-12-24T00:00:00.000Z",
    project: "demo",
    env: "test",
    source: {
      requestedUrls: [`${BASE_URL}/`],
      method: "ego-browser",
      collectApi: false,
      expandMenus: false,
      depth: 1,
      maxPages: 10,
      sameOriginOnly: true,
      apiCapture: "disabled"
    },
    pages: [
      {
        url: `${BASE_URL}/`,
        route: "/",
        title: "订单管理 - 新增订单",
        features: [
          { label: "备注", type: "input", selector: "input#note", context: "main" },
          { label: "说明", type: "input", selector: "input#remark", context: "main" },
          { label: "提交申请", type: "button", selector: "button#submit", context: "main" }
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
    { sources: [{ filePath: requirementFile }] },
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
  const coverage = JSON.parse(await readFile(path.join(designDir, "test-design-coverage.json"), "utf8")) as {
    gate: { passed: boolean; blockers: string[]; disclosures: string[] };
    stats: { missingCells: number };
  };

  // Functional scenario exists but is not automatable because the input could not be matched confidently.
  const functional = scenariosFile.scenarios.find((item) => item.dimension === "functional");
  assert.ok(functional);
  assert.equal(functional?.automatable, false);
  assert.match(functional?.unsupportedReason ?? "", /置信度/);
  assert.match(functional?.unsupportedReason ?? "", /输入框/);

  // Persistence scenario is also not automatable for the same reason.
  const persistence = scenariosFile.scenarios.find((item) => item.dimension === "data_consistency");
  assert.ok(persistence);
  assert.equal(persistence?.automatable, false);
  assert.match(persistence?.unsupportedReason ?? "", /置信度|输入框/);

  // Exception/boundary dimensions carry an explicit low-confidence exclusion reason.
  for (const dimension of ["exception", "boundary"] as const) {
    const exclusion = scenariosFile.exclusions.find((item) => item.dimension === dimension);
    assert.ok(exclusion, `${dimension} should be excluded with a reason`);
    assert.match(exclusion?.reason ?? "", /控件匹配置信度不足|未自动选择/);
  }

  // No generated case may fill the first unmatched input (or any unmatched input).
  for (const testCase of casesFile.cases) {
    assert.ok(
      testCase.steps.every((step) => !(step.action === "fill" && String(step.target).includes("input#note"))),
      `${testCase.id} must not fill the first unmatched input`
    );
    assert.ok(testCase.steps.every((step) => step.action !== "fill"), `${testCase.id} should not fill an unmatched input`);
  }

  // Low-confidence information is surfaced in A3 warnings and design gate disclosures.
  assert.ok(a3Result.warnings.some((item) => item.includes("控件匹配置信度不足")));
  assert.ok(coverage.gate.disclosures.some((item) => item.includes("控件匹配置信度不足")));
  assert.equal(coverage.gate.passed, true, coverage.gate.blockers.join(" | "));
  assert.equal(coverage.stats.missingCells, 0);
});

test("P7.1 A3 keeps selecting matched controls for the standard fixture (no regression)", async () => {
  const dir = await makeTempDir("autoqa-p71-control-regression-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const agent = new TestDesignAgent();
  const designDir = path.join(pipeline.workspaceDir, "test-design-again");
  const result = await agent.run(
    {
      requirementsFile: pipeline.requirementsFile,
      explorationFile: pipeline.explorationFile,
      environment: "test"
    },
    createAgentContext({
      projectId: "demo",
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir: pipeline.workspaceDir,
      artifactsDir: designDir
    })
  );
  assert.equal(result.status, "completed", result.unknowns.join(" | "));
  assert.ok(!result.warnings.some((item) => item.includes("控件匹配置信度不足")));
  const scenariosFile = JSON.parse(await readFile(path.join(designDir, "test-scenarios.json"), "utf8")) as TestScenariosFile;
  const casesFile = JSON.parse(await readFile(path.join(designDir, "test-cases.json"), "utf8")) as TestCasesFile;

  const functional = casesFile.cases.find((item) => item.id === "TC-FEAT-001-01");
  assert.ok(functional);
  assert.ok(functional?.steps.some((step) => step.action === "fill" && step.target === "css:input#task-name"));
  assert.ok(functional?.steps.some((step) => step.action === "click" && step.target === "css:button#add-task"));

  // New-task exception/boundary scenarios are still automatable with matched controls.
  for (const dimension of ["exception", "boundary"] as const) {
    const scenario = scenariosFile.scenarios.find(
      (item) => item.featureId === "FEAT-001" && item.dimension === dimension
    );
    assert.ok(scenario, `FEAT-001/${dimension} scenario should exist`);
    assert.equal(scenario?.automatable, true, `${dimension} should remain automatable`);
  }
});
