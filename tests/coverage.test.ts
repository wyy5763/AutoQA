import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_COVERAGE_POLICY,
  analyzeCoverageGap,
  assessRisk,
  generateSupplementalCases,
  isNoiseFeature,
  loadAliasConfigFile,
  loadCasesFromPaths,
  loadCoverageGapFile,
  loadCoveragePolicyFile,
  loadFeatureMapFile,
  loadRequirementsFile,
  loadSemanticSuggestionsFile,
  normalizeExecutionResult,
  normalizeFeatures,
  normalizeLabel,
  normalizeSemanticSuggestion,
  parseCoverageCase,
  renderCoverageGapMarkdown,
  renderSemanticMatchingPrompt,
  renderSupplementalCasesMarkdown,
  resolveCoveragePolicy,
  similarity
} from "../src/coverage/index.js";
import type { CoverageCase, CoveragePolicy, FeatureMapInput } from "../src/coverage/index.js";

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
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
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

/**
 * P5.3.1 defaults are conservative (text similarity and legacy execution
 * fields are untrusted). Tests covering the historical P5/P5.2 behavior opt in
 * explicitly; tests for the conservative defaults live in coverage-p53.test.ts.
 */
const LEGACY_TRUST_POLICY = {
  allowTextSimilarity: true,
  allowStepAssertion: true,
  stepAssertionThreshold: 0.55,
  allowLegacyExecutions: true
};

function selftestFixture(): {
  requirements: Array<{ id: string; title: string; source: string; cases: string[] }>;
  cases: CoverageCase[];
  baseline: FeatureMapInput;
} {
  const requirements = [
    { id: "R1", title: "用户管理", source: "PRD §1", cases: ["TC-001"] },
    { id: "R2", title: "数据导出", source: "PRD §2", cases: [] as string[] },
    { id: "R3", title: "批量审批", source: "PRD §3", cases: ["TC-002"] }
  ];
  const cases = [
    {
      id: "TC-001",
      title: "用户管理列表查询",
      priority: "P0",
      req: "R1",
      executions: [{ round: "第1轮", date: "2026-12-02", result: "PASS", note: "搜索与列表一致" }],
      lastResult: "PASS"
    },
    {
      id: "TC-002",
      title: "批量审批提交",
      priority: "P0",
      req: "R3",
      executions: [{ round: "第1轮", date: "2026-12-02", result: "PASS", note: "提交异步完成" }],
      lastResult: "PASS"
    }
  ];
  const baseline: FeatureMapInput = {
    project: "自测项目",
    env: "https://example.test",
    features: [
      { id: "PF-001", label: "用户管理", type: "menu", route: "/admin/users" },
      { id: "PF-002", label: "批量审批", type: "button", route: "/admin/resource" },
      { id: "PF-003", label: "数据导出", type: "button", route: "/admin/report" },
      { id: "PF-004", label: "新增用户", type: "button", route: "/admin/users" },
      { id: "PF-005", label: "退出登录", type: "button", route: "/admin/users" }
    ]
  };
  return { requirements, cases, baseline };
}

test("coverage gap analysis matches the tester-bak self-test scenario", () => {
  const { requirements, cases, baseline } = selftestFixture();
  const report = analyzeCoverageGap({
    featureMap: baseline,
    requirements,
    cases,
    options: { featureMapPath: "baseline.json", requirementsPath: "matrix.json" }
  });
  const byId = new Map(report.features.map((feature) => [feature.id, feature]));

  assert.equal(byId.get("PF-001")?.status, "COVERED");
  assert.equal(byId.get("PF-002")?.status, "COVERED");
  assert.ok(
    ["GAP", "REQUIREMENT_WITHOUT_CASE"].includes(byId.get("PF-003")?.status ?? ""),
    "PF-003 should be reported as a gap"
  );
  assert.ok(
    ["GAP", "AMBIGUOUS", "REQUIREMENT_WITHOUT_CASE"].includes(byId.get("PF-004")?.status ?? ""),
    "PF-004 should be flagged as a potential gap"
  );
  assert.equal(byId.get("PF-005"), undefined, "logout should be filtered as noise");

  assert.ok(report.summary.requirementsWithoutCases >= 1);
  assert.ok(report.summary.gaps >= 2);
  assert.ok(report.recommendations.some((item) => item.includes("补测")));
  assert.deepEqual(report.sources, {
    featureMap: "baseline.json",
    requirements: "matrix.json",
    cases: []
  });
  assert.ok(report.existingCaseIds.includes("TC-001"));

  const generated = generateSupplementalCases(report, { prefix: "TC-SUP" });
  assert.ok(generated.cases.length >= 2);
  const exportCase = generated.cases.find((item) => item.title.includes("数据导出"));
  assert.ok(exportCase, "expected candidate for 数据导出");
  assert.equal(exportCase?.requirementId, "R2");
  assert.equal(exportCase?.status, "CANDIDATE");
  assert.equal(exportCase?.lastResult, "PENDING");
  assert.equal(exportCase?.risk, "read-only");
  assert.equal(exportCase?.dslRisk, "safe");
  assert.equal(exportCase?.autoExecutable, true);
  assert.ok((exportCase?.steps.length ?? 0) >= 3);
  assert.ok(exportCase?.steps.every((step) => /^\d+\./.test(step)));

  const createCase = generated.cases.find((item) => item.title.includes("新增用户"));
  assert.ok(createCase);
  assert.equal(createCase?.risk, "write");
  assert.equal(createCase?.dslRisk, "caution");
  assert.equal(createCase?.autoExecutable, false);

  const gapMd = renderCoverageGapMarkdown(report);
  assert.match(gapMd, /# 覆盖缺口报告/);
  assert.match(gapMd, /## 建议/);
  assert.match(gapMd, /数据导出/);
  assert.match(gapMd, /无用例/);

  const supplementMd = renderSupplementalCasesMarkdown(generated);
  assert.match(supplementMd, /# 补充回归测试用例/);
  assert.match(supplementMd, /CANDIDATE/);
  assert.match(supplementMd, /PENDING/);
  assert.match(supplementMd, /TC-SUP-001/);
  assert.match(supplementMd, /编号步骤/);
});

test("coverage links requirements and cases bidirectionally", () => {
  const report = analyzeCoverageGap({
    featureMap: {
      features: [
        { id: "PF-001", label: "用户管理", type: "menu", route: "/admin/users" },
        { id: "PF-002", label: "数据导出", type: "button", route: "/admin/report" }
      ]
    },
    requirements: [
      { id: "R1", title: "用户管理" },
      { id: "R2", title: "数据导出", cases: ["TC-009"] }
    ],
    cases: [
      { id: "TC-001", title: "用户管理列表查询", req: "R1" },
      { id: "TC-009", title: "数据导出按钮检查" }
    ]
  });
  const byId = new Map(report.features.map((feature) => [feature.id, feature]));
  assert.equal(byId.get("PF-001")?.status, "COVERED");
  assert.equal(byId.get("PF-002")?.status, "COVERED");
  const r1 = report.requirements.find((item) => item.id === "R1");
  const r2 = report.requirements.find((item) => item.id === "R2");
  assert.equal(r1?.caseCount, 1);
  assert.equal(r1?.withoutCases, false);
  assert.equal(r2?.caseCount, 1);
  assert.equal(r2?.withoutCases, false);
  assert.equal(report.summary.requirementsWithoutCases, 0);
});

test("matching helpers normalize labels, score similarity, filter noise and support aliases", () => {
  assert.equal(normalizeLabel("  批量，审批！ABC_Def "), "批量审批abcdef");
  assert.equal(normalizeLabel(null), "");
  assert.equal(similarity("用户管理", "用户管理"), 1);
  assert.ok(similarity("用户管理", "用户管理列表查询") >= 0.93);
  assert.equal(similarity("数据导出", ""), 0);
  assert.ok(
    similarity("批量审批", "提交审核", { 批量审批: ["提交审核"] }) >
      similarity("批量审批", "提交审核")
  );

  assert.equal(
    isNoiseFeature({ label: "退出登录", type: "button", route: "/", selector: "", href: "" }),
    true
  );
  assert.equal(
    isNoiseFeature({ label: "导出", type: "link", route: "/", selector: "", href: "/api/export" }),
    true
  );
  assert.equal(
    isNoiseFeature(
      { label: "批量审批", type: "button", route: "/admin", selector: "", href: "" },
      { excludePatterns: ["批量"] }
    ),
    true
  );
  assert.equal(
    isNoiseFeature({ label: "批量审批", type: "button", route: "/admin", selector: "", href: "" }),
    false
  );

  const features = normalizeFeatures({
    pages: [
      {
        route: "/admin",
        features: [
          { label: "新增用户", type: "button" },
          { id: "PF-001", label: "用户管理", type: "menu" },
          { id: "PF-001", label: "重复 ID", type: "button" }
        ]
      }
    ]
  });
  assert.equal(features.length, 2);
  const generated = features.find((item) => item.label === "新增用户");
  assert.match(generated?.id ?? "", /^u-[0-9a-f]{8}$/);
  assert.equal(generated?.route, "/admin");
  assert.equal(generated?.source, "page-baseline");
  assert.ok((generated?.featureKey ?? "").length === 8);
  assert.equal(features.find((item) => item.id === "PF-001")?.route, "/admin");
});

test("coverage respects aliases, exclusions, include-noise and threshold options", () => {
  const baseInput = {
    featureMap: {
      project: "aliases",
      features: [
        { id: "PF-001", label: "批量审批", type: "button", route: "/admin" },
        { id: "PF-002", label: "导出", type: "link", href: "/api/export", route: "/admin" },
        { id: "PF-003", label: "忽略控件", type: "button", route: "/admin" }
      ]
    },
    requirements: [{ id: "R1", title: "审计流" }],
    cases: [{ id: "TC-001", title: "提交审核", req: "R1" }]
  } satisfies Parameters<typeof analyzeCoverageGap>[0];

  const withoutAlias = analyzeCoverageGap(baseInput);
  const feature = withoutAlias.features.find((item) => item.id === "PF-001");
  assert.notEqual(feature?.status, "COVERED");

  const withAlias = analyzeCoverageGap({
    ...baseInput,
    options: {
      aliases: { 批量审批: ["提交审核"] },
      excludePatterns: ["忽略控件"]
    }
  });
  assert.equal(withAlias.features.find((item) => item.id === "PF-001")?.status, "COVERED");
  assert.equal(withAlias.features.find((item) => item.id === "PF-003"), undefined);
  assert.ok(!withAlias.features.some((item) => item.id === "PF-002"));

  const inclusive = analyzeCoverageGap({ ...baseInput, options: { includeNoise: true } });
  assert.ok(inclusive.features.some((item) => item.id === "PF-002"));

  const strict = analyzeCoverageGap({ featureMap: baseInput.featureMap, options: { coveredThreshold: 1.1 } });
  assert.ok(strict.features.every((item) => item.status !== "COVERED"));
});

test("supplement generation honors prefix, existing ids, max and include-ambiguous", () => {
  const { requirements, cases, baseline } = selftestFixture();
  const report = analyzeCoverageGap({ featureMap: baseline, requirements, cases });

  const limited = generateSupplementalCases(report, {
    prefix: "CAND",
    existingCaseIds: ["CAND-001"],
    maxCases: 1
  });
  assert.equal(limited.cases.length, 1);
  assert.equal(limited.cases[0]?.id, "CAND-002");

  const ambiguousReport = analyzeCoverageGap({
    featureMap: baseline,
    requirements,
    cases,
    options: { coveredThreshold: 0.99, mappedThreshold: 0.95, ambiguousThreshold: 0.3 }
  });
  const ambiguous = ambiguousReport.features.filter((item) => item.status === "AMBIGUOUS");
  assert.ok(ambiguous.length >= 2);
  const withoutAmbiguous = generateSupplementalCases(ambiguousReport);
  const withAmbiguous = generateSupplementalCases(ambiguousReport, { includeAmbiguous: true });
  assert.ok(withAmbiguous.cases.length > withoutAmbiguous.cases.length);
});

test("coverage io loaders support AutoQA feature maps, matrices and case directories", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-coverage-io-"));
  try {
    const featureMapPath = path.join(workDir, "feature-map.json");
    await writeFile(
      featureMapPath,
      JSON.stringify({
        project: "io-demo",
        env: "test",
        pages: [
          {
            route: "/a",
            features: [{ label: "保存", type: "button" }]
          }
        ]
      }),
      "utf8"
    );
    const featureMap = await loadFeatureMapFile(featureMapPath);
    assert.equal(featureMap.project, "io-demo");
    assert.equal(featureMap.pages?.length, 1);

    const invalidMapPath = path.join(workDir, "bad-map.json");
    await writeFile(invalidMapPath, JSON.stringify({ project: "no features" }), "utf8");
    await assert.rejects(() => loadFeatureMapFile(invalidMapPath), /features or pages/);

    const matrixPath = path.join(workDir, "matrix.json");
    await writeFile(
      matrixPath,
      JSON.stringify({
        project: "io-demo",
        env: "https://example.test",
        requirements: [
          { id: "R1", title: "用户管理", cases: ["TC-001"] },
          { id: "R2", title: "数据导出", cases: [] }
        ],
        cases: [
          { id: "TC-001", title: "用户管理列表查询", priority: "P0", req: "R1", lastResult: "PASS" },
          { id: "TC-002", title: "数据导出", priority: "P1", req: "R2" },
          "not-a-case"
        ]
      }),
      "utf8"
    );
    const loadedMatrix = await loadRequirementsFile(matrixPath);
    assert.equal(loadedMatrix.project, "io-demo");
    assert.equal(loadedMatrix.requirements.length, 2);
    assert.equal(loadedMatrix.cases.length, 2);
    assert.ok(loadedMatrix.warnings.some((item) => item.includes("skipped non-case entry")));

    const casesDir = path.join(workDir, "cases");
    await mkdir(path.join(casesDir, "nested"), { recursive: true });
    await writeFile(
      path.join(casesDir, "tc1.json"),
      JSON.stringify({
        id: "TC-100",
        title: "AutoQA DSL 用例",
        project: "io-demo",
        environment: "test",
        priority: "P1",
        risk: "safe",
        steps: [{ id: "S1", action: "goto", value: "/" }],
        assertions: [{ type: "url", expected: "/" }]
      }),
      "utf8"
    );
    await writeFile(
      path.join(casesDir, "nested", "tc2.json"),
      JSON.stringify({ cases: [{ id: "TC-101", title: "矩阵用例", req: "R2", tags: ["smoke"] }] }),
      "utf8"
    );
    await writeFile(
      path.join(casesDir, "z-duplicate.json"),
      JSON.stringify([{ id: "TC-100", title: "重复用例" }]),
      "utf8"
    );
    await writeFile(path.join(casesDir, "broken.json"), "{ not json", "utf8");

    const loadedCases = await loadCasesFromPaths([casesDir, matrixPath]);
    assert.equal(loadedCases.cases.length, 4);
    const dslCase = loadedCases.cases.find((item) => item.id === "TC-100");
    assert.equal(dslCase?.title, "AutoQA DSL 用例");
    assert.ok(loadedCases.warnings.some((item) => item.includes("duplicate case id")));
    assert.ok(loadedCases.warnings.some((item) => item.includes("skipped invalid JSON")));

    const parsed = parseCoverageCase({ id: "TC-1", title: "t", executions: [{ result: "PASS", bad: 1 }] });
    assert.deepEqual(parsed?.executions, [{ result: "PASS" }]);
    assert.equal(parseCoverageCase({ id: "TC-1" }), null);

    const aliasPath = path.join(workDir, "aliases.json");
    await writeFile(
      aliasPath,
      JSON.stringify({ aliases: { 批量审批: ["提交审核"] }, excludePatterns: ["^忽略"] }),
      "utf8"
    );
    const aliases = await loadAliasConfigFile(aliasPath);
    assert.deepEqual(aliases.aliases, { 批量审批: ["提交审核"] });
    assert.deepEqual(aliases.excludePatterns, ["^忽略"]);

    const gapPath = path.join(workDir, "gap.json");
    await writeFile(gapPath, JSON.stringify({ schemaVersion: 1, gaps: [] }), "utf8");
    const gap = await loadCoverageGapFile(gapPath);
    assert.deepEqual(gap.gaps, []);
    const badGapPath = path.join(workDir, "bad-gap.json");
    await writeFile(badGapPath, JSON.stringify({ schemaVersion: 1 }), "utf8");
    await assert.rejects(() => loadCoverageGapFile(badGapPath), /gaps array/);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("CLI coverage and supplement commands write reports and never mutate case files", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-cli-coverage-"));
  try {
    const { requirements, cases, baseline } = selftestFixture();
    const featureMapPath = path.join(workDir, "feature-map.json");
    const matrixPath = path.join(workDir, "test-matrix.json");
    const matrixText = JSON.stringify(
      { project: "自测项目", env: "test", requirements, cases },
      null,
      2
    );
    await writeFile(featureMapPath, JSON.stringify(baseline, null, 2), "utf8");
    await writeFile(matrixPath, matrixText, "utf8");

    const coverageOut = path.join(workDir, "out", "coverage-gap.json");
    const coverageMd = path.join(workDir, "out", "coverage-gap.md");
    const coverageResult = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--out",
        coverageOut,
        "--md",
        coverageMd,
        "--json"
      ],
      baseEnv()
    );
    assert.equal(coverageResult.code, 0, coverageResult.stderr);
    const parsedReport = JSON.parse(coverageResult.stdout) as {
      schemaVersion: number;
      engine: string;
      project: string;
      summary: { gaps: number; requirementsWithoutCases: number };
      gaps: Array<{ id: string }>;
      existingCaseIds: string[];
    };
    assert.equal(parsedReport.schemaVersion, 1);
    assert.equal(parsedReport.engine, "autoqa");
    assert.equal(parsedReport.project, "自测项目");
    assert.ok(parsedReport.summary.gaps >= 2);
    assert.ok(parsedReport.summary.requirementsWithoutCases >= 1);
    assert.ok(parsedReport.existingCaseIds.includes("TC-001"));
    assert.equal(
      JSON.parse(await readFile(coverageOut, "utf8")).summary.gaps,
      parsedReport.summary.gaps
    );
    assert.match(await readFile(coverageMd, "utf8"), /# 覆盖缺口报告/);

    const supplementOut = path.join(workDir, "out", "supplemental-cases.json");
    const supplementMd = path.join(workDir, "out", "supplemental-cases.md");
    const supplementResult = await runCli(
      [
        "supplement",
        "--gap",
        coverageOut,
        "--out",
        supplementOut,
        "--md",
        supplementMd,
        "--json"
      ],
      baseEnv()
    );
    assert.equal(supplementResult.code, 0, supplementResult.stderr);
    const candidates = JSON.parse(supplementResult.stdout) as {
      schemaVersion: number;
      sourceCoverage: string | null;
      cases: Array<{ id: string; status: string; lastResult: string }>;
    };
    assert.equal(candidates.schemaVersion, 1);
    assert.ok(candidates.cases.length >= 2);
    assert.ok(candidates.cases.every((item) => item.status === "CANDIDATE"));
    assert.ok(candidates.cases.every((item) => item.lastResult === "PENDING"));
    assert.match(await readFile(supplementMd, "utf8"), /补充回归测试用例/);
    assert.equal(await readFile(matrixPath, "utf8"), matrixText, "matrix must stay unchanged");

    const dedupeGapPath = path.join(workDir, "out", "gap-with-existing.json");
    const dedupeGap = JSON.parse(await readFile(coverageOut, "utf8")) as Record<string, unknown>;
    dedupeGap.existingCaseIds = ["TC-SUP-001"];
    await writeFile(dedupeGapPath, JSON.stringify(dedupeGap), "utf8");
    const dedupeResult = await runCli(
      [
        "supplement",
        "--gap",
        dedupeGapPath,
        "--prefix",
        "TC-SUP",
        "--max",
        "1",
        "--out",
        path.join(workDir, "out", "dedupe.json"),
        "--json"
      ],
      baseEnv()
    );
    assert.equal(dedupeResult.code, 0, dedupeResult.stderr);
    const dedupeCases = JSON.parse(dedupeResult.stdout) as { cases: Array<{ id: string }> };
    assert.equal(dedupeCases.cases.length, 1);
    assert.equal(dedupeCases.cases[0]?.id, "TC-SUP-002");

    const directResult = await runCli(
      [
        "supplement",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--out",
        path.join(workDir, "out", "direct.json"),
        "--json"
      ],
      baseEnv()
    );
    assert.equal(directResult.code, 0, directResult.stderr);
    const directCases = JSON.parse(directResult.stdout) as {
      sourceCoverage: string | null;
      cases: unknown[];
    };
    assert.equal(directCases.sourceCoverage, null);
    assert.ok(directCases.cases.length >= 2);
    assert.equal(await readFile(matrixPath, "utf8"), matrixText);

    const missingArgs = await runCli(["coverage"], baseEnv());
    assert.equal(missingArgs.code, 1);
    assert.match(missingArgs.stderr, /coverage requires/);

    const badThreshold = await runCli(
      ["coverage", "--feature-map", featureMapPath, "--covered-threshold", "2"],
      baseEnv()
    );
    assert.equal(badThreshold.code, 1);
    assert.match(badThreshold.stderr, /--covered-threshold must be a number between 0 and 1/);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("coverage reports mapping, execution and pass dimensions separately", () => {
  const report = analyzeCoverageGap({
    featureMap: {
      features: [
        { id: "PF-001", label: "用户管理", type: "menu", route: "/users" },
        { id: "PF-002", label: "订单查询", type: "button", route: "/orders" },
        { id: "PF-003", label: "新增订单", type: "button", route: "/orders" },
        { id: "PF-004", label: "数据导出", type: "button", route: "/report" }
      ]
    },
    requirements: [
      { id: "R1", title: "账号权限管理", cases: ["TC-001"] },
      { id: "R2", title: "订单列表筛查", cases: ["TC-002"] },
      { id: "R3", title: "订单创建流程", cases: ["TC-003"] }
    ],
    cases: [
      { id: "TC-001", title: "用户管理列表查询", req: "R1", lastResult: "PASS" },
      { id: "TC-002", title: "订单查询筛选", req: "R2", lastResult: "FAIL" },
      { id: "TC-003", title: "新增订单表单", req: "R3" }
    ],
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  const byId = new Map(report.features.map((feature) => [feature.id, feature]));
  assert.equal(byId.get("PF-001")?.status, "COVERED");
  assert.equal(byId.get("PF-001")?.executionStatus, "passed");
  assert.equal(byId.get("PF-001")?.executed, true);
  assert.equal(byId.get("PF-001")?.passed, true);
  assert.equal(byId.get("PF-001")?.executionResult, "PASS");
  assert.deepEqual(byId.get("PF-001")?.matchedCaseIds, ["TC-001"]);

  assert.equal(byId.get("PF-002")?.status, "COVERED");
  assert.equal(byId.get("PF-002")?.executionStatus, "failed");
  assert.equal(byId.get("PF-002")?.passed, false);

  assert.equal(byId.get("PF-003")?.status, "COVERED");
  assert.equal(byId.get("PF-003")?.executionStatus, "not-executed");
  assert.equal(byId.get("PF-003")?.executed, false);

  assert.equal(byId.get("PF-004")?.status, "GAP");
  assert.equal(byId.get("PF-004")?.executionStatus, "not-mapped");
  assert.equal(byId.get("PF-004")?.executed, false);

  assert.equal(report.summary.consideredFeatures, 4);
  assert.equal(report.summary.covered, 3);
  assert.equal(report.summary.mappingRate, 75);
  assert.equal(report.summary.strictMappingRate, 75);
  assert.equal(report.summary.coverageRate, 75);
  assert.equal(report.summary.executedFeatures, 2);
  assert.equal(report.summary.notExecutedFeatures, 1);
  assert.equal(report.summary.failedFeatures, 1);
  assert.equal(report.summary.passedFeatures, 1);
  assert.equal(report.summary.executionRate, 50);
  assert.equal(report.summary.passRate, 25);
  assert.equal(report.integrity.valid, true);
  assert.ok(report.recommendations.some((item) => item.includes("执行覆盖率")));
  assert.ok(report.recommendations.some((item) => item.includes("测试通过覆盖率")));

  const md = renderCoverageGapMarkdown(report);
  assert.match(md, /功能映射覆盖率/);
  assert.match(md, /测试执行覆盖率：50%/);
  assert.match(md, /测试通过覆盖率：25%/);
  assert.match(md, /not-mapped/);

  assert.deepEqual(normalizeExecutionResult("PASSED"), { raw: "PASSED", outcome: "passed" });
  assert.deepEqual(normalizeExecutionResult("通过"), { raw: "通过", outcome: "passed" });
  assert.deepEqual(normalizeExecutionResult("blocked"), { raw: "blocked", outcome: "failed" });
  assert.deepEqual(normalizeExecutionResult("  "), { raw: null, outcome: null });
  assert.deepEqual(normalizeExecutionResult("SKIP"), { raw: "SKIP", outcome: "unknown" });

  const unknownOutcome = analyzeCoverageGap({
    featureMap: { features: [{ id: "PF-001", label: "用户管理", type: "menu", route: "/users" }] },
    cases: [
      {
        id: "TC-001",
        title: "用户管理列表",
        executions: [{ round: "第1轮", date: "2026-12-02", note: "仅记录未标注结果" }]
      }
    ],
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(unknownOutcome.features[0]?.executionStatus, "unknown");
  assert.equal(unknownOutcome.features[0]?.executed, true);
  assert.equal(unknownOutcome.features[0]?.passed, false);
});

test("case steps and assertions participate in matching", () => {
  const report = analyzeCoverageGap({
    featureMap: {
      features: [
        { id: "PF-001", label: "批量审批", type: "button", route: "/admin" },
        { id: "PF-002", label: "导出完成提示", type: "button", route: "/report" }
      ]
    },
    cases: [
      {
        id: "TC-001",
        title: "列表操作流程",
        stepTexts: ["选择多条记录", "点击 批量审批 按钮"],
        lastResult: "PASS"
      },
      {
        id: "TC-002",
        title: "报表流程验证",
        assertionTexts: ["text 导出完成提示 已显示"],
        lastResult: "FAIL"
      }
    ],
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  const byId = new Map(report.features.map((feature) => [feature.id, feature]));
  const stepMatch = byId.get("PF-001");
  assert.equal(stepMatch?.status, "COVERED");
  assert.equal(stepMatch?.bestCase?.id, "TC-001");
  assert.equal(stepMatch?.bestCase?.matchSource, "steps");
  assert.match(stepMatch?.reason ?? "", /用例步骤/);
  assert.equal(stepMatch?.executionStatus, "passed");

  const assertionMatch = byId.get("PF-002");
  assert.equal(assertionMatch?.status, "COVERED");
  assert.equal(assertionMatch?.bestCase?.id, "TC-002");
  assert.equal(assertionMatch?.bestCase?.matchSource, "assertions");
  assert.match(assertionMatch?.reason ?? "", /用例断言/);
  assert.equal(assertionMatch?.executionStatus, "failed");

  const parsed = parseCoverageCase({
    id: "TC-JSON",
    title: "表单操作",
    steps: [{ id: "S1", action: "click", target: "css=#approve", value: "批量审批" }],
    assertions: [{ type: "text", expected: "审批成功", mode: "contains" }]
  });
  assert.equal(parsed?.stepTexts?.length, 1);
  assert.match(parsed?.stepTexts?.[0] ?? "", /click/);
  assert.match(parsed?.stepTexts?.[0] ?? "", /批量审批/);
  assert.doesNotMatch(parsed?.stepTexts?.[0] ?? "", /S1/);
  assert.equal(parsed?.assertionTexts?.[0], "text 审批成功 contains");
});

test("integrity validation detects orphan links, missing requirements and duplicates", () => {
  const report = analyzeCoverageGap({
    featureMap: {
      features: [{ id: "PF-001", label: "无效需求功能", type: "button", route: "/r" }]
    },
    requirements: [
      { id: "R1", title: "用户管理", cases: ["TC-001", "TC-404"] },
      { id: "R1", title: "重复需求", cases: [] },
      { id: "R404", title: "无效需求功能", cases: ["TC-999"] }
    ],
    cases: [
      { id: "TC-001", title: "用户管理列表", req: "R1", lastResult: "PASS" },
      { id: "TC-001", title: "重复用例", req: "R1" },
      { id: "TC-003", title: "其他流程", req: "R-UNKNOWN" }
    ]
  });

  assert.equal(report.integrity.valid, false);
  assert.equal(report.integrity.issueCount, 5);
  assert.deepEqual(report.integrity.duplicateRequirementIds, ["R1"]);
  assert.deepEqual(report.integrity.duplicateCaseIds, ["TC-001"]);
  assert.deepEqual(report.integrity.missingRequirementIds, ["R-UNKNOWN"]);
  assert.deepEqual(report.integrity.orphanCaseIds, ["TC-404", "TC-999"]);
  assert.deepEqual(report.integrity.requirementsWithMissingCases, [
    { requirementId: "R1", missingCaseIds: ["TC-404"] },
    { requirementId: "R404", missingCaseIds: ["TC-999"] }
  ]);
  const codes = report.integrity.issues.map((issue) => issue.code);
  assert.ok(codes.includes("DUPLICATE_REQUIREMENT_ID"));
  assert.ok(codes.includes("DUPLICATE_CASE_ID"));
  assert.ok(codes.includes("ORPHAN_REQUIREMENT_CASE"));
  assert.ok(codes.includes("MISSING_REQUIREMENT"));
  const orphan = report.integrity.issues.find((issue) => issue.code === "ORPHAN_REQUIREMENT_CASE");
  assert.equal(orphan?.requirementId, "R1");
  assert.equal(orphan?.caseId, "TC-404");
  assert.equal(orphan?.path, "requirements[0].cases");
  const missing = report.integrity.issues.find((issue) => issue.code === "MISSING_REQUIREMENT");
  assert.equal(missing?.caseId, "TC-003");
  assert.equal(missing?.path, "cases[2].req");

  assert.equal(report.summary.requirementCount, 2);
  assert.equal(report.summary.integrityIssues, 5);
  assert.deepEqual(report.existingCaseIds, ["TC-001", "TC-003"]);
  const r1 = report.requirements.find((item) => item.id === "R1");
  assert.equal(r1?.title, "用户管理");
  assert.equal(r1?.caseCount, 1);
  assert.deepEqual(r1?.missingCaseIds, ["TC-404"]);
  assert.equal(r1?.withoutCases, false);

  const r404 = report.requirements.find((item) => item.id === "R404");
  assert.equal(r404?.caseCount, 0);
  assert.equal(r404?.withoutCases, true);
  assert.deepEqual(r404?.missingCaseIds, ["TC-999"]);

  const feature = report.features.find((item) => item.id === "PF-001");
  assert.equal(feature?.status, "REQUIREMENT_WITHOUT_CASE");
  assert.ok(report.recommendations.some((item) => item.includes("数据完整性")));
  const md = renderCoverageGapMarkdown(report);
  assert.match(md, /## 数据完整性问题/);
  assert.match(md, /ORPHAN_REQUIREMENT_CASE/);
  assert.match(md, /孤立用例/);
});

test("semantic suggestions are advisory until human-confirmed", () => {
  const base = {
    featureMap: {
      features: [
        { id: "PF-001", label: "批量审批", type: "button", route: "/admin" },
        { id: "PF-002", label: "查看日志", type: "button", route: "/logs" }
      ]
    },
    requirements: [{ id: "R1", title: "审批流", cases: ["TC-001"] }],
    cases: [{ id: "TC-001", title: "选择多条记录并提交审核", req: "R1", lastResult: "PASS" }]
  } satisfies Parameters<typeof analyzeCoverageGap>[0];

  const unconfirmed = analyzeCoverageGap({
    ...base,
    options: {
      semanticSuggestions: [
        {
          featureId: "PF-001",
          caseId: "TC-001",
          confidence: 0.86,
          reason: "用例步骤包含选择多条记录并提交审核"
        },
        { featureId: "PF-001", caseId: "TC-001", confidence: 0.5, reason: "低置信度补充" },
        { featureId: "PF-404", caseId: "TC-001", confidence: 0.9 },
        { featureId: "PF-002", caseId: "TC-404", confidence: 0.9 },
        { featureId: "PF-002", caseId: "TC-001", confidence: 2 }
      ]
    }
  });
  const feature = unconfirmed.features.find((item) => item.id === "PF-001");
  assert.equal(feature?.status, "GAP", "unconfirmed suggestion must not change coverage status");
  assert.ok(unconfirmed.gaps.some((item) => item.id === "PF-001"));
  assert.equal(unconfirmed.semantic.suggestionCount, 5);
  assert.equal(unconfirmed.semantic.reviewCount, 2);
  assert.equal(unconfirmed.semantic.rejectedCount, 3);
  assert.equal(unconfirmed.semantic.acceptedCount, 0);
  assert.equal(unconfirmed.semantic.reviewQueue[0]?.priority, "high");
  assert.equal(unconfirmed.semantic.reviewQueue[1]?.priority, "low");
  assert.ok(unconfirmed.semantic.rejected.some((item) => item.featureId === "PF-404"));
  assert.ok(unconfirmed.semantic.rejected.some((item) => item.caseId === "TC-404"));
  assert.ok(unconfirmed.semantic.rejected.some((item) => item.reason.includes("格式无效")));
  assert.equal(unconfirmed.summary.semanticReviewCount, 2);
  assert.equal(unconfirmed.summary.semanticAcceptedCount, 0);
  assert.ok(unconfirmed.recommendations.some((item) => item.includes("语义匹配建议待人工审核")));
  const md = renderCoverageGapMarkdown(unconfirmed);
  assert.match(md, /语义匹配待审核/);
  assert.match(md, /用例步骤包含选择多条记录并提交审核/);

  const confirmed = analyzeCoverageGap({
    ...base,
    options: {
      trustPolicy: { allowLegacyExecutions: true },
      semanticSuggestions: [
        {
          featureId: "PF-001",
          caseId: "TC-001",
          confidence: 0.86,
          reason: "人工确认：步骤对应提交审核",
          source: "human-review",
          confirmed: true
        }
      ]
    }
  });
  const confirmedFeature = confirmed.features.find((item) => item.id === "PF-001");
  assert.equal(confirmedFeature?.status, "MAPPED");
  assert.equal(confirmedFeature?.bestCase?.id, "TC-001");
  assert.equal(confirmedFeature?.bestCase?.matchSource, "semantic");
  assert.equal(confirmedFeature?.executed, true);
  assert.equal(confirmedFeature?.passed, true);
  assert.equal(confirmedFeature?.executionStatus, "passed");
  assert.equal(confirmed.semantic.acceptedCount, 1);
  assert.equal(confirmed.semantic.accepted[0]?.source, "human-review");
  assert.equal(confirmed.summary.semanticAcceptedCount, 1);
  assert.ok(!confirmed.gaps.some((item) => item.id === "PF-001"));
  assert.ok(confirmed.ambiguities.some((item) => item.id === "PF-001"));

  const normalized = normalizeSemanticSuggestion({
    featureId: "PF-1",
    caseId: "TC-1",
    confidence: "0.7",
    confirmed: true,
    reason: " ok "
  });
  assert.deepEqual(normalized, {
    featureId: "PF-1",
    caseId: "TC-1",
    confidence: 0.7,
    reason: "ok",
    confirmed: true
  });
  assert.equal(normalizeSemanticSuggestion({ featureId: "PF-1", caseId: "TC-1", confidence: 2 }), null);
  assert.equal(normalizeSemanticSuggestion({ featureId: "", caseId: "TC-1", confidence: 0.5 }), null);

  const prompt = renderSemanticMatchingPrompt({
    project: "p",
    env: "e",
    features: [
      {
        id: "PF-001",
        label: "批量审批",
        type: "button",
        route: "/admin",
        selector: "",
        href: "",
        method: null,
        deterministicStatus: "GAP",
        bestCaseId: null
      }
    ],
    requirements: [{ id: "R1", title: "审批流", source: "", note: "", cases: ["TC-001"] }],
    cases: [
      {
        id: "TC-001",
        title: "选择多条记录并提交审核",
        req: "R1",
        priority: "P0",
        tags: [],
        stepTexts: ["点击批量审批"],
        assertionTexts: ["text 审批成功"],
        lastResult: "PASS"
      }
    ]
  });
  assert.match(prompt, /"suggestions"/);
  assert.match(prompt, /不要输出 confirmed/);
  assert.match(prompt, /PF-001/);
  assert.match(prompt, /点击批量审批/);
});

test("risk assessment defaults unknown operations to caution and gates auto execution", () => {
  const make = (label: string, type: string, method: string | null = null) => ({
    label,
    type,
    route: "/admin",
    href: "",
    method,
    selector: ""
  });

  for (const label of ["确认", "执行", "同步", "发送", "处理", "神秘按钮"]) {
    const assessment = assessRisk(make(label, "button"));
    assert.equal(assessment.risk, "unknown", label);
    assert.equal(assessment.dslRisk, "caution", label);
    assert.equal(assessment.autoExecutable, false, label);
    assert.equal(assessment.requiresApproval, true, label);
  }
  const unknownButton = assessRisk(make("神秘按钮", "button"));
  assert.match(unknownButton.reason, /默认/);

  const exportRisk = assessRisk(make("数据导出", "button"));
  assert.equal(exportRisk.risk, "read-only");
  assert.equal(exportRisk.dslRisk, "safe");
  assert.equal(exportRisk.autoExecutable, true);
  assert.equal(exportRisk.requiresApproval, false);

  const viewRisk = assessRisk(make("查看详情", "button"));
  assert.equal(viewRisk.risk, "read-only");
  assert.equal(viewRisk.autoExecutable, true);

  const menuRisk = assessRisk(make("首页", "menu"));
  assert.equal(menuRisk.risk, "read-only");
  assert.equal(menuRisk.autoExecutable, true);

  const createRisk = assessRisk(make("新增用户", "button"));
  assert.equal(createRisk.risk, "write");
  assert.equal(createRisk.dslRisk, "caution");
  assert.equal(createRisk.autoExecutable, false);
  assert.equal(createRisk.requiresApproval, true);

  const deleteRisk = assessRisk(make("删除用户", "button"));
  assert.equal(deleteRisk.risk, "high-write");
  assert.equal(deleteRisk.dslRisk, "destructive");
  assert.equal(deleteRisk.autoExecutable, false);
  assert.equal(deleteRisk.requiresApproval, true);

  const uploadRisk = assessRisk(make("附件", "upload"));
  assert.equal(uploadRisk.risk, "write");

  const getRisk = assessRisk(make("GET /api/features", "api", "GET"));
  assert.equal(getRisk.risk, "read-only");
  assert.equal(getRisk.autoExecutable, true);

  const postRisk = assessRisk(make("POST /api/orders", "api", "POST"));
  assert.equal(postRisk.risk, "write");
  assert.equal(postRisk.autoExecutable, false);

  const deleteApiRisk = assessRisk(make("DELETE /api/orders/1", "api", "DELETE"));
  assert.equal(deleteApiRisk.risk, "high-write");
  assert.equal(deleteApiRisk.dslRisk, "destructive");

  const unknownApi = assessRisk(make("接口", "api"));
  assert.equal(unknownApi.risk, "unknown");

  const unknownInput = assessRisk(make("备注", "input"));
  assert.equal(unknownInput.risk, "unknown");
  const searchInput = assessRisk(make("搜索关键词", "input"));
  assert.equal(searchInput.risk, "read-only");

  const report = analyzeCoverageGap({
    featureMap: {
      features: [
        { id: "PF-001", label: "确认", type: "button", route: "/admin" },
        { id: "PF-002", label: "数据导出", type: "button", route: "/report" }
      ]
    }
  });
  const supplement = generateSupplementalCases(report);
  const unknownCandidate = supplement.cases.find((item) => item.title.includes("确认"));
  assert.equal(unknownCandidate?.risk, "unknown");
  assert.equal(unknownCandidate?.dslRisk, "caution");
  assert.equal(unknownCandidate?.autoExecutable, false);
  assert.equal(unknownCandidate?.requiresApproval, true);
  assert.match(unknownCandidate?.riskReason ?? "", /不明确|默认/);
  assert.ok(unknownCandidate?.steps.some((step) => step.includes("需人工批准")));

  const exportCandidate = supplement.cases.find((item) => item.title.includes("数据导出"));
  assert.equal(exportCandidate?.risk, "read-only");
  assert.equal(exportCandidate?.autoExecutable, true);
  assert.equal(exportCandidate?.requiresApproval, false);

  const supplementMd = renderSupplementalCasesMarkdown(supplement);
  assert.match(supplementMd, /需人工批准/);
  assert.match(supplementMd, /风险理由/);
});

test("CLI applies semantic suggestions only after explicit confirmation", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-cli-semantic-"));
  try {
    const featureMapPath = path.join(workDir, "feature-map.json");
    const matrixPath = path.join(workDir, "matrix.json");
    await writeFile(
      featureMapPath,
      JSON.stringify({
        project: "semantic-demo",
        features: [{ id: "PF-001", label: "批量审批", type: "button", route: "/admin" }]
      }),
      "utf8"
    );
    await writeFile(
      matrixPath,
      JSON.stringify({
        project: "semantic-demo",
        requirements: [{ id: "R1", title: "审批流", cases: ["TC-001"] }],
        cases: [
          {
            id: "TC-001",
            title: "选择多条记录并提交审核",
            req: "R1",
            lastResult: "PASS"
          }
        ]
      }),
      "utf8"
    );
    const suggestionsPath = path.join(workDir, "suggestions.json");
    await writeFile(
      suggestionsPath,
      JSON.stringify({
        suggestions: [
          {
            featureId: "PF-001",
            caseId: "TC-001",
            confidence: 0.86,
            reason: "语义接近：提交审核"
          },
          { bad: true }
        ]
      }),
      "utf8"
    );
    const loaded = await loadSemanticSuggestionsFile(suggestionsPath);
    assert.equal(loaded.suggestions.length, 1);
    assert.equal(loaded.warnings.length, 1);

    const reviewRun = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--semantic-suggestions",
        suggestionsPath,
        "--out",
        path.join(workDir, "review.json"),
        "--json"
      ],
      baseEnv()
    );
    assert.equal(reviewRun.code, 0, reviewRun.stderr);
    assert.match(reviewRun.stderr, /warn:.*skipped invalid semantic suggestion/);
    const reviewed = JSON.parse(reviewRun.stdout) as {
      summary: { semanticReviewCount: number; semanticAcceptedCount: number; gaps: number };
      semantic: {
        reviewQueue: Array<{ featureId: string; caseId: string; priority: string }>;
        accepted: unknown[];
      };
      features: Array<{ id: string; status: string }>;
      gaps: Array<{ id: string }>;
    };
    assert.equal(reviewed.summary.semanticReviewCount, 1);
    assert.equal(reviewed.summary.semanticAcceptedCount, 0);
    assert.equal(reviewed.semantic.reviewQueue[0]?.featureId, "PF-001");
    assert.equal(reviewed.semantic.reviewQueue[0]?.caseId, "TC-001");
    assert.equal(reviewed.semantic.reviewQueue[0]?.priority, "high");
    assert.equal(reviewed.features[0]?.status, "GAP");
    assert.equal(reviewed.gaps.length, 1);

    const confirmedPath = path.join(workDir, "confirmed.json");
    await writeFile(
      confirmedPath,
      JSON.stringify([
        {
          featureId: "PF-001",
          caseId: "TC-001",
          confidence: 0.86,
          reason: "人工确认",
          confirmed: true
        }
      ]),
      "utf8"
    );
    const confirmedRun = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--semantic-suggestions",
        confirmedPath,
        "--allow-legacy-executions",
        "true",
        "--out",
        path.join(workDir, "confirmed-report.json"),
        "--json"
      ],
      baseEnv()
    );
    assert.equal(confirmedRun.code, 0, confirmedRun.stderr);
    const confirmed = JSON.parse(confirmedRun.stdout) as {
      summary: {
        semanticAcceptedCount: number;
        semanticReviewCount: number;
        executedFeatures: number;
        passedFeatures: number;
        passRate: number;
      };
      features: Array<{ id: string; status: string; executionStatus: string }>;
      gaps: unknown[];
      semantic: { accepted: Array<{ caseId: string; source: string }> };
    };
    assert.equal(confirmed.summary.semanticAcceptedCount, 1);
    assert.equal(confirmed.summary.semanticReviewCount, 0);
    assert.equal(confirmed.summary.executedFeatures, 1);
    assert.equal(confirmed.summary.passedFeatures, 1);
    assert.equal(confirmed.summary.passRate, 100);
    assert.equal(confirmed.features[0]?.status, "MAPPED");
    assert.equal(confirmed.features[0]?.executionStatus, "passed");
    assert.equal(confirmed.gaps.length, 0);
    assert.equal(confirmed.semantic.accepted[0]?.caseId, "TC-001");
    assert.equal(confirmed.semantic.accepted[0]?.source, "semantic");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("multi-case aggregation follows configurable execution and pass strategies", () => {
  const featureMap: FeatureMapInput = {
    features: [{ id: "PF-001", label: "用户查询", type: "menu", route: "/users" }]
  };
  const cases: CoverageCase[] = [
    { id: "TC-001", title: "用户查询正常场景" },
    { id: "TC-002", title: "用户查询条件筛选", lastResult: "PASS", lastExecuted: "2026-12-02" },
    { id: "TC-003", title: "用户查询异常参数", lastResult: "PASS", lastExecuted: "2026-12-03" }
  ];
  const run = (policy: Partial<CoveragePolicy> = {}) =>
    analyzeCoverageGap({
      featureMap,
      cases,
      options: { policy, trustPolicy: LEGACY_TRUST_POLICY }
    });
  const featureOf = (report: ReturnType<typeof analyzeCoverageGap>) =>
    report.features.find((item) => item.id === "PF-001");

  const strictDefault = run();
  const strictFeature = featureOf(strictDefault);
  assert.deepEqual(strictDefault.policy, DEFAULT_COVERAGE_POLICY);
  assert.equal(strictFeature?.status, "COVERED");
  assert.deepEqual(strictFeature?.matchedCaseIds, ["TC-001", "TC-002", "TC-003"]);
  assert.deepEqual(strictFeature?.executionSummary, {
    linkedCases: 3,
    executedCases: 2,
    passedCases: 2,
    failedCases: 0,
    unknownCases: 0,
    notExecutedCases: 1,
    executionStrategy: "any",
    passStrategy: "all"
  });
  assert.equal(strictFeature?.executed, true);
  assert.equal(strictFeature?.passed, false);
  assert.equal(strictFeature?.executionStatus, "partial");
  assert.equal(strictFeature?.executionResult, "PASS");
  assert.equal(strictFeature?.executionAt, "2026-12-03");

  const requireAllExecution = featureOf(run({ executionStrategy: "all" }));
  assert.equal(requireAllExecution?.executed, false);
  assert.equal(requireAllExecution?.executionStatus, "partial");
  assert.equal(requireAllExecution?.executionSummary.executionStrategy, "all");

  const requireMajority = featureOf(run({ executionStrategy: "majority" }));
  assert.equal(requireMajority?.executed, true);

  const requirePrimary = featureOf(run({ executionStrategy: "primary" }));
  assert.equal(requirePrimary?.executed, false, "primary case TC-001 has no execution");

  for (const strategy of ["any", "all-executed", "majority"] as const) {
    const report = run({ passStrategy: strategy });
    assert.equal(featureOf(report)?.executed, true, strategy);
    assert.equal(featureOf(report)?.passed, true, strategy);
    assert.equal(featureOf(report)?.executionStatus, "passed", strategy);
    assert.equal(featureOf(report)?.executionSummary.passStrategy, strategy);
  }
  const primaryPass = featureOf(run({ passStrategy: "primary" }));
  assert.equal(primaryPass?.executed, true);
  assert.equal(primaryPass?.passed, false);
  assert.equal(primaryPass?.executionStatus, "partial");

  const allExecuted = analyzeCoverageGap({
    featureMap,
    cases: cases.map((caseItem) =>
      caseItem.lastResult ? caseItem : { ...caseItem, lastResult: "PASS" }
    ),
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(featureOf(allExecuted)?.passed, true);
  assert.equal(featureOf(allExecuted)?.executionStatus, "passed");
  assert.equal(featureOf(allExecuted)?.executionSummary.executedCases, 3);

  const mixedCases: CoverageCase[] = [
    { id: "TC-001", title: "用户查询正常场景", lastResult: "PASS" },
    { id: "TC-002", title: "用户查询条件筛选", lastResult: "FAIL" },
    { id: "TC-003", title: "用户查询异常参数" }
  ];
  const mixedDefault = analyzeCoverageGap({
    featureMap,
    cases: mixedCases,
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(mixedDefault.features[0]?.executed, true);
  assert.equal(mixedDefault.features[0]?.passed, false);
  assert.equal(mixedDefault.features[0]?.executionStatus, "failed");
  assert.equal(mixedDefault.features[0]?.executionSummary.failedCases, 1);
  const mixedAny = analyzeCoverageGap({
    featureMap,
    cases: mixedCases,
    options: { policy: { passStrategy: "any" }, trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(mixedAny.features[0]?.passed, true);
  assert.equal(mixedAny.features[0]?.executionStatus, "passed");
});

test("coverage policy denominators control executionRate and passRate", () => {
  const baseInput = {
    featureMap: {
      features: [
        { id: "PF-001", label: "用户管理", type: "menu", route: "/users" },
        { id: "PF-002", label: "订单查询", type: "button", route: "/orders" },
        { id: "PF-003", label: "系统设置", type: "button", route: "/settings" }
      ]
    },
    cases: [
      { id: "TC-001", title: "用户管理列表查询", lastResult: "PASS" },
      { id: "TC-002", title: "系统设置页面查看" }
    ]
  } satisfies Parameters<typeof analyzeCoverageGap>[0];

  assert.deepEqual(resolveCoveragePolicy(), DEFAULT_COVERAGE_POLICY);
  assert.deepEqual(resolveCoveragePolicy({ passStrategy: "any" }), {
    ...DEFAULT_COVERAGE_POLICY,
    passStrategy: "any"
  });
  assert.throws(
    () => resolveCoveragePolicy({ passDenominator: "bogus" as CoveragePolicy["passDenominator"] }),
    /passDenominator must be one of considered, mapped, executed/
  );

  const base = analyzeCoverageGap({
    ...baseInput,
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.deepEqual(base.policy, DEFAULT_COVERAGE_POLICY);
  assert.equal(base.summary.consideredFeatures, 3);
  assert.equal(base.summary.covered, 2);
  assert.equal(base.summary.executedFeatures, 1);
  assert.equal(base.summary.notExecutedFeatures, 1);
  assert.equal(base.summary.passedFeatures, 1);
  assert.equal(base.summary.executionRate, 33.3);
  assert.equal(base.summary.passRate, 33.3);

  const mappedDenominator = analyzeCoverageGap({
    ...baseInput,
    options: {
      policy: { executionDenominator: "mapped", passDenominator: "mapped" },
      trustPolicy: LEGACY_TRUST_POLICY
    }
  });
  assert.equal(mappedDenominator.summary.executionRate, 50);
  assert.equal(mappedDenominator.summary.passRate, 50);

  const executedDenominator = analyzeCoverageGap({
    ...baseInput,
    options: {
      policy: { passDenominator: "executed" },
      trustPolicy: LEGACY_TRUST_POLICY
    }
  });
  assert.equal(executedDenominator.summary.passRate, 100);
  assert.equal(executedDenominator.summary.executionRate, 33.3);
});

test("latest execution record prefers explicit time and execution id over legacy lastResult", () => {
  const featureMap: FeatureMapInput = {
    features: [{ id: "PF-001", label: "用户管理", type: "menu", route: "/users" }]
  };

  const timed = analyzeCoverageGap({
    featureMap,
    cases: [
      {
        id: "TC-001",
        title: "用户管理列表查询",
        lastResult: "PASS",
        lastExecuted: "2026-11-20",
        executions: [
          { round: "第1轮", date: "2026-12-01", result: "PASS", runId: "run-20261201-001" },
          {
            round: "第2轮",
            executedAt: "2026-12-03T10:00:00Z",
            result: "FAIL",
            runId: "run-20261203-001"
          }
        ]
      }
    ],
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(timed.features[0]?.bestCase?.lastResult, "FAIL");
  assert.equal(timed.features[0]?.bestCase?.outcome, "failed");
  assert.equal(timed.features[0]?.bestCase?.executedAt, "2026-12-03T10:00:00Z");
  assert.equal(timed.features[0]?.bestCase?.runId, "run-20261203-001");
  assert.equal(timed.features[0]?.executionResult, "FAIL");
  assert.equal(timed.features[0]?.executionAt, "2026-12-03T10:00:00Z");
  assert.equal(timed.features[0]?.executionStatus, "failed");

  const legacyNewer = analyzeCoverageGap({
    featureMap,
    cases: [
      {
        id: "TC-001",
        title: "用户管理列表查询",
        lastResult: "PASS",
        executions: [{ executedAt: "2026-12-23T00:00:00Z", result: "FAIL" }]
      }
    ],
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(legacyNewer.features[0]?.executionResult, "FAIL");
  assert.equal(legacyNewer.features[0]?.executionStatus, "failed");
  assert.equal(legacyNewer.features[0]?.executed, true);

  const tie = analyzeCoverageGap({
    featureMap,
    cases: [
      {
        id: "TC-001",
        title: "用户管理列表查询",
        executions: [
          { executedAt: "2026-12-03T10:00:00Z", result: "PASS", runId: "run-2" },
          { executedAt: "2026-12-03T10:00:00Z", result: "FAIL", runId: "run-10" },
          { executedAt: "2026-12-03T10:00:00Z", result: "PASS", runId: "run-9" }
        ]
      }
    ],
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(tie.features[0]?.bestCase?.runId, "run-10");
  assert.equal(tie.features[0]?.executionResult, "FAIL");

  const runIdOnly = analyzeCoverageGap({
    featureMap,
    cases: [
      {
        id: "TC-001",
        title: "用户管理列表查询",
        lastResult: "PASS",
        executions: [
          { result: "PASS", runId: "run-2" },
          { result: "FAIL", runId: "run-10" }
        ]
      }
    ],
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(runIdOnly.features[0]?.bestCase?.runId, "run-10");
  assert.equal(runIdOnly.features[0]?.executionResult, "FAIL");

  const legacyOnly = analyzeCoverageGap({
    featureMap,
    cases: [
      {
        id: "TC-001",
        title: "用户管理列表查询",
        lastResult: "PASS",
        lastExecuted: "2026-12-20"
      }
    ],
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(legacyOnly.features[0]?.bestCase?.executedAt, "2026-12-20");
  assert.equal(legacyOnly.features[0]?.bestCase?.runId, null);
  assert.equal(legacyOnly.features[0]?.executionStatus, "passed");

  const fallback = analyzeCoverageGap({
    featureMap,
    cases: [
      {
        id: "TC-001",
        title: "用户管理列表查询",
        lastResult: "PASS",
        executions: [{ executedAt: "2026-12-23T00:00:00Z", note: "仅记录备注" }]
      }
    ],
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(fallback.features[0]?.executionResult, "PASS");
  assert.equal(fallback.features[0]?.executionAt, "2026-12-23T00:00:00Z");
  assert.equal(fallback.features[0]?.executionStatus, "passed");

  const parsed = parseCoverageCase({
    id: "TC-X",
    title: "解析用例",
    lastExecuted: "2026-12-20",
    lastResult: "PASS",
    executions: [
      {
        round: "r1",
        executedAt: "2026-12-03T10:00:00Z",
        runId: "run-1",
        result: "PASS",
        unknown: 1
      }
    ]
  });
  assert.equal(parsed?.lastExecuted, "2026-12-20");
  assert.deepEqual(parsed?.executions, [
    {
      round: "r1",
      executedAt: "2026-12-03T10:00:00Z",
      runId: "run-1",
      result: "PASS"
    }
  ]);
});

test("requirement-feature-case links expose matchedRequirementIds and linkedCases", () => {
  const input = {
    featureMap: {
      features: [{ id: "PF-001", label: "用户管理", type: "menu", route: "/users" }]
    },
    requirements: [
      { id: "R1", title: "账号权限管理", cases: ["TC-001", "TC-404"] },
      { id: "R2", title: "用户管理", cases: ["TC-002"] },
      { id: "R3", title: "数据导出", cases: [] }
    ],
    cases: [
      {
        id: "TC-001",
        title: "用户管理列表查询",
        req: "R1",
        lastResult: "PASS",
        lastExecuted: "2026-12-02"
      },
      { id: "TC-002", title: "用户管理导出", req: "R2" }
    ]
  } satisfies Parameters<typeof analyzeCoverageGap>[0];
  const report = analyzeCoverageGap({
    ...input,
    options: { trustPolicy: LEGACY_TRUST_POLICY }
  });
  const feature = report.features.find((item) => item.id === "PF-001");
  assert.equal(feature?.status, "COVERED");
  assert.deepEqual(feature?.matchedCaseIds, ["TC-001", "TC-002"]);
  assert.ok(feature?.matchedRequirementIds.includes("R1"));
  assert.ok(feature?.matchedRequirementIds.includes("R2"));
  assert.ok(!feature?.matchedRequirementIds.includes("R3"));

  const r1 = report.requirements.find((item) => item.id === "R1");
  assert.equal(r1?.caseCount, 1);
  assert.deepEqual(r1?.missingCaseIds, ["TC-404"]);
  assert.equal(r1?.observedInBaseline, true);
  assert.equal(r1?.notObserved, false);
  assert.deepEqual(r1?.linkedCases, [
    {
      id: "TC-001",
      title: "用户管理列表查询",
      executed: true,
      outcome: "passed",
      passed: true,
      lastResult: "PASS",
      executedAt: "2026-12-02"
    }
  ]);
  assert.ok(r1?.matchedFeatures.some((item) => item.id === "PF-001"));

  const r2 = report.requirements.find((item) => item.id === "R2");
  assert.equal(r2?.linkedCases[0]?.id, "TC-002");
  assert.equal(r2?.linkedCases[0]?.executed, false);
  assert.equal(r2?.linkedCases[0]?.outcome, null);
  assert.equal(r2?.linkedCases[0]?.passed, false);
  assert.equal(r2?.linkedCases[0]?.lastResult, null);
  assert.equal(r2?.linkedCases[0]?.executedAt, null);

  const r3 = report.requirements.find((item) => item.id === "R3");
  assert.equal(r3?.linkedCases.length, 0);
  assert.equal(r3?.withoutCases, true);

  const md = renderCoverageGapMarkdown(report);
  assert.match(md, /覆盖率策略：executionStrategy=any/);
  assert.match(md, /TC-001:passed/);

  const mappedReport = analyzeCoverageGap({
    ...input,
    options: { coveredThreshold: 1.1, trustPolicy: LEGACY_TRUST_POLICY }
  });
  assert.equal(mappedReport.features.find((item) => item.id === "PF-001")?.status, "MAPPED");
  const mappedMd = renderCoverageGapMarkdown(mappedReport);
  assert.match(mappedMd, /linked=2, executed=1, passed=1, failed=0, unknown=0, notExecuted=1/);
  assert.match(mappedMd, /需求关联/);
});

test("CLI loads coverage policy files and allows flag overrides", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-cli-policy-"));
  try {
    const featureMapPath = path.join(workDir, "feature-map.json");
    const matrixPath = path.join(workDir, "matrix.json");
    await writeFile(
      featureMapPath,
      JSON.stringify({
        project: "policy-demo",
        features: [
          { id: "PF-001", label: "用户管理", type: "menu", route: "/users" },
          { id: "PF-002", label: "系统设置", type: "button", route: "/settings" }
        ]
      }),
      "utf8"
    );
    await writeFile(
      matrixPath,
      JSON.stringify({
        project: "policy-demo",
        requirements: [{ id: "R1", title: "用户管理", cases: ["TC-001", "TC-002"] }],
        cases: [
          { id: "TC-001", title: "用户管理列表查询", req: "R1", lastResult: "PASS" },
          { id: "TC-002", title: "用户管理详情查看", req: "R1" }
        ]
      }),
      "utf8"
    );

    const policyPath = path.join(workDir, "coverage-policy.json");
    await writeFile(
      policyPath,
      JSON.stringify({
        policy: {
          executionStrategy: "all",
          passStrategy: "all-executed",
          executionDenominator: "mapped",
          passDenominator: "executed"
        },
        extraKey: 1
      }),
      "utf8"
    );
    const loaded = await loadCoveragePolicyFile(policyPath);
    assert.deepEqual(loaded.policy, {
      executionStrategy: "all",
      passStrategy: "all-executed",
      executionDenominator: "mapped",
      passDenominator: "executed"
    });
    assert.ok(loaded.warnings.some((item) => item.includes("unknown coverage policy key")));

    const badPolicyPath = path.join(workDir, "bad-policy.json");
    await writeFile(
      badPolicyPath,
      JSON.stringify({ policy: { passStrategy: "sometimes" } }),
      "utf8"
    );
    await assert.rejects(
      () => loadCoveragePolicyFile(badPolicyPath),
      /passStrategy must be one of/
    );

    const policyRun = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--policy",
        policyPath,
        "--allow-text-similarity",
        "true",
        "--allow-legacy-executions",
        "true",
        "--out",
        path.join(workDir, "out", "policy.json"),
        "--json"
      ],
      baseEnv()
    );
    assert.equal(policyRun.code, 0, policyRun.stderr);
    assert.match(policyRun.stderr, /unknown coverage policy key/);
    const policyReport = JSON.parse(policyRun.stdout) as {
      policy: CoveragePolicy;
      summary: {
        consideredFeatures: number;
        covered: number;
        executedFeatures: number;
        passedFeatures: number;
        executionRate: number;
        passRate: number;
      };
      features: Array<{
        id: string;
        status: string;
        executed: boolean;
        passed: boolean;
        executionStatus: string;
        matchedRequirementIds: string[];
        executionSummary: { linkedCases: number; executedCases: number };
      }>;
    };
    assert.deepEqual(policyReport.policy, {
      executionStrategy: "all",
      passStrategy: "all-executed",
      executionDenominator: "mapped",
      passDenominator: "executed"
    });
    assert.equal(policyReport.summary.consideredFeatures, 2);
    assert.equal(policyReport.summary.covered, 1);
    assert.equal(policyReport.summary.executedFeatures, 0);
    assert.equal(policyReport.summary.passedFeatures, 0);
    assert.equal(policyReport.summary.executionRate, 0);
    assert.equal(policyReport.summary.passRate, 0);
    const policyFeature = policyReport.features.find((item) => item.id === "PF-001");
    assert.equal(policyFeature?.executed, false);
    assert.equal(policyFeature?.executionStatus, "partial");
    assert.equal(policyFeature?.executionSummary.linkedCases, 2);
    assert.equal(policyFeature?.executionSummary.executedCases, 1);
    assert.ok(policyFeature?.matchedRequirementIds.includes("R1"));

    const overrideRun = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--policy",
        policyPath,
        "--execution-strategy",
        "any",
        "--pass-strategy",
        "any",
        "--execution-denominator",
        "considered",
        "--pass-denominator",
        "mapped",
        "--allow-text-similarity",
        "true",
        "--allow-legacy-executions",
        "true",
        "--out",
        path.join(workDir, "out", "override.json"),
        "--json"
      ],
      baseEnv()
    );
    assert.equal(overrideRun.code, 0, overrideRun.stderr);
    const overrideReport = JSON.parse(overrideRun.stdout) as {
      policy: CoveragePolicy;
      summary: {
        executedFeatures: number;
        passedFeatures: number;
        executionRate: number;
        passRate: number;
      };
    };
    assert.deepEqual(overrideReport.policy, {
      executionStrategy: "any",
      passStrategy: "any",
      executionDenominator: "considered",
      passDenominator: "mapped"
    });
    assert.equal(overrideReport.summary.executedFeatures, 1);
    assert.equal(overrideReport.summary.passedFeatures, 1);
    assert.equal(overrideReport.summary.executionRate, 50);
    assert.equal(overrideReport.summary.passRate, 100);

    const defaultRun = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--out",
        path.join(workDir, "out", "default.json"),
        "--json"
      ],
      baseEnv()
    );
    assert.equal(defaultRun.code, 0, defaultRun.stderr);
    const defaultReport = JSON.parse(defaultRun.stdout) as { policy: CoveragePolicy };
    assert.deepEqual(defaultReport.policy, DEFAULT_COVERAGE_POLICY);

    const invalidFlag = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--execution-strategy",
        "bogus"
      ],
      baseEnv()
    );
    assert.equal(invalidFlag.code, 1);
    assert.match(
      invalidFlag.stderr,
      /--execution-strategy must be one of any, all, majority, primary/
    );

    const invalidFile = await runCli(
      [
        "coverage",
        "--feature-map",
        featureMapPath,
        "--requirements",
        matrixPath,
        "--policy",
        badPolicyPath
      ],
      baseEnv()
    );
    assert.equal(invalidFile.code, 1);
    assert.match(invalidFile.stderr, /passStrategy must be one of/);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
