import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  analyzeCoverageGap,
  generateSupplementalCases,
  isNoiseFeature,
  loadAliasConfigFile,
  loadCasesFromPaths,
  loadCoverageGapFile,
  loadFeatureMapFile,
  loadRequirementsFile,
  normalizeFeatures,
  normalizeLabel,
  parseCoverageCase,
  renderCoverageGapMarkdown,
  renderSupplementalCasesMarkdown,
  similarity
} from "../src/coverage/index.js";
import type { CoverageCase, FeatureMapInput } from "../src/coverage/index.js";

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
