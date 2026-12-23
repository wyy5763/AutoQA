import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUG_STATUS_LABELS,
  OVERVIEW_QUESTION,
  ReportRoundExistsError,
  TestMatrixProjectMismatchError,
  UNMAPPED_REQUIREMENT_ID,
  askOverviewQuestion,
  computeTestMatrixStats,
  createEmptyTestMatrix,
  formatLocalDate,
  formatLocalTime,
  ingestCasesIntoMatrix,
  ingestRunsIntoMatrix,
  initReportRound,
  listRoundDirectories,
  loadRoundMeta,
  loadTestMatrixFile,
  mergeTestMatrices,
  nextRoundNumber,
  normalizeMatrixResult,
  normalizeTestMatrix,
  parseOverviewChoice,
  parseRoundDirectoryName,
  renderProjectOverview,
  renderTestOverviewHtml,
  saveTestMatrixFile
} from "../src/reporting/index.js";
import type { TestMatrix } from "../src/reporting/index.js";

const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const CLI_PATH = path.join(PROJECT_ROOT, "dist", "src", "cli", "index.js");
const REAL_REPORT_DIR =
  process.env.AUTOQA_TESTER_BAK_REPORT ??
  path.resolve(PROJECT_ROOT, "..", "tester-bak", "reports", "习思三期");
const REAL_AUDIT_MISSING =
  !existsSync(path.join(REAL_REPORT_DIR, "page-baseline.json")) ||
  !existsSync(path.join(REAL_REPORT_DIR, "test-matrix.json"))
    ? `tester-bak 习思三期 report data not found under ${REAL_REPORT_DIR}`
    : false;

function runCli(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<CliOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: PROJECT_ROOT,
      env
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

interface CliOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function countOccurrences(text: string, pattern: string): number {
  let count = 0;
  let index = 0;
  for (;;) {
    const hit = text.indexOf(pattern, index);
    if (hit < 0) break;
    count += 1;
    index = hit + pattern.length;
  }
  return count;
}

function sampleMatrixRaw(project: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    project,
    env: "https://env.example.test",
    generatedAt: "2026-12-01 10:00:00",
    rounds: [{ key: "第1轮", date: "2026-12-01", feature: "登录" }],
    requirements: [
      { id: "R-1", title: "账号登录", module: "认证", source: "PRD", cases: ["TC-1", "TC-2"] }
    ],
    cases: [
      {
        id: "TC-1",
        title: "正确账号密码登录",
        priority: "P0",
        req: "R-1",
        executions: [
          { round: "第1轮", date: "2026-12-01", time: "09:30", result: "PASS", note: "登录成功" }
        ]
      },
      {
        id: "TC-2",
        title: "错误密码提示",
        priority: "P1",
        req: "R-1",
        executions: []
      }
    ],
    bugs: [
      {
        id: "BUG-1",
        zentaoId: 30847,
        severity: 2,
        type: "LOGIC",
        title: "登录按钮点击无效",
        foundRound: "第1轮",
        cases: ["TC-1"],
        status: "SUBMITTED",
        verify: "待复测"
      }
    ]
  };
}

test("report workspace: init round directory with meta defaults, templates and auto-increment", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-report-ws-"));
  try {
    const reportsRoot = path.join(root, "reports");
    const ws1 = await initReportRound({
      reportsRoot,
      project: "习思三期",
      feature: "个人空间",
      env: "https://example.test",
      author: "测试员",
      origin: "QA_TEST",
      now: new Date(2026, 11, 23, 9, 5, 0)
    });
    assert.equal(ws1.roundDirName, "2026-12-23-个人空间-第1轮");
    assert.equal(ws1.roundDir, path.join(reportsRoot, "2026-12-23-个人空间-第1轮"));
    assert.equal(ws1.projectDir, path.join(reportsRoot, "习思三期"));
    assert.equal(ws1.meta.project, "习思三期");
    assert.equal(ws1.meta.feature, "个人空间");
    assert.equal(ws1.meta.round, 1);
    assert.equal(ws1.meta.date, "2026-12-23");
    assert.equal(ws1.meta.author, "测试员");
    assert.equal(ws1.meta.origin, "QA_TEST");
    assert.equal(ws1.meta.createdAt, "2026-12-23 09:05");
    assert.equal(ws1.meta.commit, null);
    assert.equal(ws1.meta.env, "https://example.test");
    assert.equal(ws1.meta.artifactVersion, 1);
    assert.equal(ws1.templateFiles.length, 6);
    for (const fileName of [
      "01-快速评估.md",
      "02-测试点与用例清单.md",
      "03-执行日志.md",
      "04-缺陷清单.md",
      "05-测试交付报告.md",
      "06-会话工作记忆.md"
    ]) {
      assert.equal(await pathExists(path.join(ws1.roundDir, fileName)), true, fileName);
    }
    assert.equal((await stat(path.join(ws1.roundDir, "证据"))).isDirectory(), true);
    assert.equal((await stat(path.join(ws1.roundDir, "自动化脚本"))).isDirectory(), true);
    assert.equal((await stat(ws1.projectDir)).isDirectory(), true);
    const metaRaw = JSON.parse(await readFile(ws1.metaPath, "utf8")) as Record<string, unknown>;
    assert.equal(metaRaw.project, "习思三期");
    assert.equal(metaRaw.round, 1);
    assert.equal(metaRaw.author, "测试员");

    const ws2 = await initReportRound({
      reportsRoot,
      project: "习思三期",
      feature: "个人空间",
      now: new Date(2026, 11, 24, 10, 0, 0)
    });
    assert.equal(ws2.roundDirName, "2026-12-24-个人空间-第2轮");
    assert.equal(ws2.meta.round, 2);
    assert.equal(ws2.meta.author, "未登记");
    assert.equal(ws2.meta.origin, "QA_TEST");
    assert.equal(ws2.meta.env, "未登记");

    await assert.rejects(
      initReportRound({
        reportsRoot,
        project: "习思三期",
        feature: "个人空间",
        round: 1,
        date: "2026-12-23"
      }),
      (error: unknown) => error instanceof ReportRoundExistsError
    );

    const otherFeature = await initReportRound({
      reportsRoot,
      project: "习思三期",
      feature: "登录",
      date: "2026-12-23"
    });
    assert.equal(otherFeature.roundDirName, "2026-12-23-登录-第1轮");

    const noTemplates = await initReportRound({
      reportsRoot,
      project: "习思三期",
      feature: "登录",
      date: "2026-12-23",
      createTemplates: false
    });
    assert.equal(noTemplates.roundDirName, "2026-12-23-登录-第2轮");
    assert.equal(noTemplates.templateFiles.length, 0);
    assert.equal(await pathExists(path.join(noTemplates.roundDir, "01-快速评估.md")), false);

    const loadedMeta = await loadRoundMeta(ws1.roundDir);
    assert.deepEqual(loadedMeta, ws1.meta);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("report workspace: round dir parsing, listing and next round number across dates", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-report-parse-"));
  try {
    assert.deepEqual(parseRoundDirectoryName("2026-12-03-活动中心-第1轮"), {
      date: "2026-12-03",
      feature: "活动中心",
      round: 1
    });
    assert.deepEqual(parseRoundDirectoryName("2026-12-03-个人空间-菜单-第12轮"), {
      date: "2026-12-03",
      feature: "个人空间-菜单",
      round: 12
    });
    assert.equal(parseRoundDirectoryName("习思三期"), null);
    assert.equal(parseRoundDirectoryName("2026-13-40-活动中心-第1轮"), null);
    assert.equal(parseRoundDirectoryName("2026-12-03-活动中心-第0轮"), null);

    await mkdir(path.join(root, "2026-12-01-功能A-第1轮"), { recursive: true });
    await mkdir(path.join(root, "2026-12-02-功能A-第3轮"), { recursive: true });
    await mkdir(path.join(root, "2026-12-01-功能B-第2轮"), { recursive: true });
    await mkdir(path.join(root, "功能A"), { recursive: true });
    await mkdir(path.join(root, "_trash"), { recursive: true });
    await writeFile(path.join(root, "2026-12-01-功能A-第1轮", "meta.json"), "{}", "utf8");

    const dirs = await listRoundDirectories(root);
    assert.deepEqual(
      dirs.map((item) => item.name),
      ["2026-12-01-功能A-第1轮", "2026-12-01-功能B-第2轮", "2026-12-02-功能A-第3轮"]
    );
    assert.equal(await nextRoundNumber(root, "功能A"), 4);
    assert.equal(await nextRoundNumber(root, "功能B"), 3);
    assert.equal(await nextRoundNumber(root, "新功能"), 1);
    assert.deepEqual(await listRoundDirectories(path.join(root, "missing")), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("test matrix: normalization keeps unexecuted cases visible and derives last result/time", () => {
  assert.equal(normalizeMatrixResult("passed"), "PASS");
  assert.equal(normalizeMatrixResult("failed"), "FAIL");
  assert.equal(normalizeMatrixResult("blocked"), "BLOCKED");
  assert.equal(normalizeMatrixResult("✅"), "PASS");
  assert.equal(normalizeMatrixResult("❌"), "FAIL");
  assert.equal(normalizeMatrixResult("not_executed"), "NOT_EXECUTED");
  assert.equal(normalizeMatrixResult("something"), "UNKNOWN");

  const raw = {
    project: "项目A",
    env: "https://env.example.test",
    requirements: [{ id: "R-1", title: "登录", cases: ["TC-1"] }],
    cases: [
      {
        id: "TC-1",
        title: "登录成功",
        priority: "P0",
        req: "R-1",
        executions: [
          { round: "第1轮", date: "2026-12-01", result: "PASS" },
          { round: "第2轮", date: "2026-12-02", time: "8:05", result: "FAIL" }
        ]
      },
      { id: "TC-2", title: "未执行用例", priority: "P1", req: "R-1", executions: [] },
      { id: "TC-3", title: "无需求用例", exec: "keep-extra", executions: [] }
    ]
  };
  const matrix = normalizeTestMatrix(raw);
  assert.equal(matrix.requirements.length, 2);
  assert.deepEqual(matrix.requirements[0]?.cases, ["TC-1", "TC-2"]);
  const unmapped = matrix.requirements.find((item) => item.id === UNMAPPED_REQUIREMENT_ID);
  assert.ok(unmapped);
  assert.deepEqual(unmapped.cases, ["TC-3"]);
  const tc1 = matrix.cases.find((item) => item.id === "TC-1");
  assert.ok(tc1);
  assert.equal(tc1.lastExecuted, "2026-12-02 08:05");
  assert.equal(tc1.lastResult, "FAIL");
  assert.equal(tc1.executions[1]?.time, "08:05");
  const tc2 = matrix.cases.find((item) => item.id === "TC-2");
  assert.ok(tc2);
  assert.equal(tc2.lastExecuted, null);
  assert.equal(tc2.lastResult, "NOT_EXECUTED");
  const tc3 = matrix.cases.find((item) => item.id === "TC-3");
  assert.ok(tc3);
  assert.equal(tc3.req, UNMAPPED_REQUIREMENT_ID);
  assert.equal(tc3.lastResult, "NOT_EXECUTED");
  assert.equal(tc3.extra === undefined, true);
  assert.equal((tc3 as unknown as Record<string, unknown>).exec, "keep-extra");

  const stats = computeTestMatrixStats(matrix);
  assert.equal(stats.totalCases, 3);
  assert.equal(stats.executedCases, 1);
  assert.equal(stats.notExecutedCases, 2);
  assert.equal(stats.executionRateLabel, "33.3");
  assert.equal(stats.lastPass, 0);
  assert.equal(stats.requirements, 2);
  assert.equal(stats.coveredRequirements, 2);

  assert.throws(() => normalizeTestMatrix({ cases: [] }), /requires a non-empty project/);
  assert.equal(BUG_STATUS_LABELS.FIXED_VERIFIED, "已解决·复测通过");
});

test("test matrix: incremental merge appends rounds, dedupes executions, updates bugs and enriches time", () => {
  const base = createEmptyTestMatrix("项目A", "https://env.example.test", new Date(2026, 11, 1));
  const round1 = normalizeTestMatrix({
    ...sampleMatrixRaw("项目A"),
    bugs: [
      {
        id: "BUG-1",
        zentaoId: 30847,
        severity: 2,
        type: "LOGIC",
        title: "登录按钮点击无效",
        foundRound: "第1轮",
        cases: ["TC-1"],
        status: "SUBMITTED",
        verify: "待复测"
      }
    ]
  });
  const merged1 = mergeTestMatrices(base, round1, { now: new Date(2026, 11, 1, 12, 0) });
  assert.equal(merged1.cases.length, 2);
  assert.equal(merged1.cases.find((item) => item.id === "TC-1")?.executions.length, 1);
  assert.equal(merged1.cases.find((item) => item.id === "TC-2")?.lastResult, "NOT_EXECUTED");
  assert.equal(merged1.bugs[0]?.statusLabel, "已提交禅道");
  assert.equal(merged1.generatedAt, "2026-12-01 12:00:00");

  const round2 = normalizeTestMatrix({
    project: "项目A",
    requirements: [
      { id: "R-1", title: "账号登录", cases: ["TC-2"] },
      { id: "R-2", title: "退出登录", cases: ["TC-3"] }
    ],
    cases: [
      {
        id: "TC-1",
        title: "正确账号密码登录",
        priority: "P0",
        req: "R-1",
        executions: [
          { round: "第1轮", date: "2026-12-01", time: "09:30", result: "PASS" },
          { round: "第2轮", date: "2026-12-02", time: "11:00", result: "FAIL", note: "回归失败" }
        ]
      },
      { id: "TC-2", title: "错误密码提示", priority: "P1", req: "R-1", executions: [] },
      {
        id: "TC-3",
        title: "退出登录",
        priority: "P1",
        req: "R-2",
        executions: [{ round: "第2轮", date: "2026-12-02", time: "11:10", result: "PASS" }]
      }
    ],
    rounds: [{ key: "第2轮", date: "2026-12-02", feature: "登录" }],
    bugs: [
      {
        id: "BUG-1",
        zentaoId: 30847,
        title: "登录按钮点击无效",
        cases: ["TC-1", "TC-3"],
        status: "FIXED_VERIFIED",
        verify: "已复测"
      }
    ]
  });
  const merged2 = mergeTestMatrices(merged1, round2, { now: new Date(2026, 11, 2, 12, 0) });
  const tc1 = merged2.cases.find((item) => item.id === "TC-1");
  assert.ok(tc1);
  assert.equal(tc1.executions.length, 2);
  assert.equal(tc1.lastResult, "FAIL");
  assert.equal(tc1.lastExecuted, "2026-12-02 11:00");
  assert.equal(tc1.executions[1]?.note, "回归失败");
  assert.equal(merged2.cases.find((item) => item.id === "TC-2")?.lastResult, "NOT_EXECUTED");
  assert.equal(merged2.cases.find((item) => item.id === "TC-3")?.lastResult, "PASS");
  const bug = merged2.bugs[0];
  assert.ok(bug);
  assert.equal(bug.status, "FIXED_VERIFIED");
  assert.equal(bug.statusLabel, "已解决·复测通过");
  assert.deepEqual(bug.cases, ["TC-1", "TC-3"]);
  assert.equal(merged2.rounds.length, 2);
  assert.deepEqual(
    merged2.requirements.find((item) => item.id === "R-1")?.cases,
    ["TC-1", "TC-2"]
  );
  assert.equal(merged2.requirements.find((item) => item.id === "R-2")?.title, "退出登录");

  // Re-importing the same round is idempotent.
  const merged3 = mergeTestMatrices(merged2, round2, { now: new Date(2026, 11, 3) });
  assert.equal(merged3.cases.find((item) => item.id === "TC-1")?.executions.length, 2);
  assert.equal(merged3.rounds.length, 2);

  // Incoming confirmed time enriches an existing untimed execution instead of duplicating it.
  const untimed = normalizeTestMatrix({
    project: "项目A",
    requirements: [{ id: "R-1", title: "登录", cases: ["TC-9"] }],
    cases: [
      {
        id: "TC-9",
        title: "无时间记录",
        req: "R-1",
        executions: [{ round: "第1轮", date: "2026-12-03", result: "PASS" }]
      }
    ]
  });
  const timed = normalizeTestMatrix({
    project: "项目A",
    requirements: [{ id: "R-1", title: "登录", cases: ["TC-9"] }],
    cases: [
      {
        id: "TC-9",
        title: "无时间记录",
        req: "R-1",
        executions: [{ round: "第1轮", date: "2026-12-03", time: "12:30", result: "PASS" }]
      }
    ]
  });
  const enriched = mergeTestMatrices(untimed, timed);
  const tc9 = enriched.cases.find((item) => item.id === "TC-9");
  assert.ok(tc9);
  assert.equal(tc9.executions.length, 1);
  assert.equal(tc9.executions[0]?.time, "12:30");
  assert.equal(tc9.lastExecuted, "2026-12-03 12:30");

  // Inferred requirement placeholders from a source without requirement titles never overwrite real ones.
  const inferredMerge = mergeTestMatrices(
    merged2,
    normalizeTestMatrix({
      project: "项目A",
      cases: [
        {
          id: "TC-10",
          title: "新增用例",
          req: "R-1",
          executions: [{ round: "第3轮", date: "2026-12-04", result: "PASS" }]
        }
      ]
    })
  );
  assert.equal(inferredMerge.requirements.find((item) => item.id === "R-1")?.title, "账号登录");

  assert.throws(
    () => mergeTestMatrices(merged2, normalizeTestMatrix({ project: "别的项目", cases: [] })),
    (error: unknown) => error instanceof TestMatrixProjectMismatchError
  );
});

test("test matrix: ingest Test DSL case files and persisted runs with minute-level timestamps", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-report-ingest-"));
  try {
    const casesDir = path.join(root, "cases");
    await writeJson(path.join(casesDir, "tc-case-01.json"), {
      id: "TC-CASE-01",
      title: "带需求标签的未执行用例",
      project: "项目P",
      environment: "test",
      priority: "P0",
      risk: "safe",
      tags: ["req:R-1"],
      steps: [{ id: "S1", action: "goto", value: "https://example.test/" }],
      assertions: [{ type: "url", expected: "example.test" }]
    });
    await writeJson(path.join(casesDir, "tc-case-02.json"), {
      id: "TC-CASE-02",
      title: "通过默认需求归类的未执行用例",
      project: "项目P",
      environment: "test",
      priority: "P1",
      risk: "safe",
      steps: [{ id: "S1", action: "goto", value: "https://example.test/" }],
      assertions: [{ type: "url", expected: "example.test" }]
    });

    const now = new Date(2026, 11, 23, 12, 0);
    const caseIngest = await ingestCasesIntoMatrix(createEmptyTestMatrix("项目P", "env", now), {
      casePaths: [casesDir],
      requirementId: "R-2",
      now
    });
    assert.equal(caseIngest.addedCases, 2);
    assert.equal(caseIngest.addedExecutions, 0);
    const matrix = caseIngest.matrix;
    assert.equal(matrix.cases.length, 2);
    assert.ok(matrix.cases.every((item) => item.lastResult === "NOT_EXECUTED"));
    assert.ok(matrix.cases.every((item) => item.executions.length === 0));
    assert.equal(matrix.cases.find((item) => item.id === "TC-CASE-01")?.req, "R-1");
    assert.equal(matrix.cases.find((item) => item.id === "TC-CASE-02")?.req, "R-2");
    assert.equal(matrix.requirements.length, 2);
    const caseStats = computeTestMatrixStats(matrix);
    assert.equal(caseStats.notExecutedCases, 2);
    assert.equal(caseStats.executionRateLabel, "0.0");

    const runsDir = path.join(root, "runs");
    const started1 = "2026-12-23T02:03:00.000Z";
    const started2 = "2026-12-23T03:04:00.000Z";
    const started3 = "2026-12-23T04:05:00.000Z";
    const makeRun = (
      runId: string,
      caseId: string,
      status: string,
      startedAt: string,
      extra: { title?: string; tags?: string[]; project?: string } = {}
    ): Record<string, unknown> => {
      const project = extra.project ?? "项目P";
      const title = extra.title ?? `${caseId} 标题`;
      const result: Record<string, unknown> = {
        runId,
        caseId,
        title,
        project,
        environment: "test",
        priority: "P0",
        status,
        startedAt,
        finishedAt: startedAt,
        durationMs: 125,
        steps: [],
        assertions: [],
        evidence: []
      };
      if (extra.tags !== undefined) result.tags = extra.tags;
      return { schemaVersion: "autoqa.run.v1", runId, savedAt: startedAt, result };
    };
    await writeJson(
      path.join(runsDir, "项目P", "run-1", "result.json"),
      makeRun("run-1", "TC-RUN-01", "passed", started1)
    );
    await writeJson(
      path.join(runsDir, "项目P", "run-2", "result.json"),
      makeRun("run-2", "TC-RUN-02", "failed", started2, { tags: ["req=REQ-9"] })
    );
    await writeJson(
      path.join(runsDir, "项目P", "run-3", "result.json"),
      makeRun("run-3", "TC-RUN-03", "blocked", started3)
    );
    await writeJson(
      path.join(runsDir, "项目P", "run-4", "result.json"),
      makeRun("run-4", "TC-RUN-04", "skipped", "not-a-date")
    );

    const runIngest = await ingestRunsIntoMatrix(matrix, {
      runsDir,
      roundLabel: "第1轮",
      roundDate: "2026-12-23",
      feature: "登录",
      roundDir: "reports/2026-12-23-登录-第1轮",
      requirementId: "R-2",
      now
    });
    assert.equal(runIngest.totalRuns, 4);
    assert.equal(runIngest.skippedRuns, 0);
    assert.equal(runIngest.addedCases, 4);
    assert.equal(runIngest.addedExecutions, 4);
    const runMatrix = runIngest.matrix;
    assert.equal(runMatrix.cases.length, 6);
    const tcRun1 = runMatrix.cases.find((item) => item.id === "TC-RUN-01");
    assert.ok(tcRun1);
    const local1 = new Date(started1);
    assert.equal(tcRun1.executions[0]?.result, "PASS");
    assert.equal(tcRun1.executions[0]?.date, formatLocalDate(local1));
    assert.equal(tcRun1.executions[0]?.time, formatLocalTime(local1));
    assert.match(tcRun1.executions[0]?.time ?? "", /^\d{2}:\d{2}$/);
    assert.equal(tcRun1.lastExecuted, `${formatLocalDate(local1)} ${formatLocalTime(local1)}`);
    assert.equal(tcRun1.req, "R-2");
    assert.equal(runMatrix.cases.find((item) => item.id === "TC-RUN-02")?.executions[0]?.result, "FAIL");
    assert.equal(runMatrix.cases.find((item) => item.id === "TC-RUN-02")?.req, "REQ-9");
    assert.equal(runMatrix.cases.find((item) => item.id === "TC-RUN-03")?.executions[0]?.result, "BLOCKED");
    const tcRun4 = runMatrix.cases.find((item) => item.id === "TC-RUN-04");
    assert.ok(tcRun4);
    assert.equal(tcRun4.executions[0]?.result, "SKIP");
    assert.equal(tcRun4.executions[0]?.date, "2026-12-23");
    assert.equal(tcRun4.executions[0]?.time, undefined);
    assert.equal(tcRun4.lastExecuted, "2026-12-23");
    const roundEntry = runMatrix.rounds.find((item) => item.key === "第1轮");
    assert.ok(roundEntry);
    assert.equal(roundEntry.feature, "登录");
    assert.equal(roundEntry.dir, "reports/2026-12-23-登录-第1轮");
    assert.equal(roundEntry.date, "2026-12-23");

    const stats = computeTestMatrixStats(runMatrix);
    assert.equal(stats.executedCases, 4);
    assert.equal(stats.notExecutedCases, 2);
    assert.equal(stats.executionRateLabel, "66.7");

    // Re-ingesting the same runs dir is idempotent.
    const rerun = await ingestRunsIntoMatrix(runMatrix, {
      runsDir,
      roundLabel: "第1轮",
      roundDate: "2026-12-23",
      now
    });
    assert.equal(rerun.addedCases, 0);
    assert.equal(rerun.addedExecutions, 0);
    assert.equal(rerun.matrix.cases.find((item) => item.id === "TC-RUN-01")?.executions.length, 1);

    // Missing/invalid timestamps without roundDate are skipped with a warning (no fabricated time).
    const invalidRunsDir = path.join(root, "invalid-runs");
    await writeJson(
      path.join(invalidRunsDir, "run-x", "result.json"),
      makeRun("run-x", "TC-X", "passed", "not-a-date")
    );
    const invalid = await ingestRunsIntoMatrix(createEmptyTestMatrix("项目P"), {
      runsDir: invalidRunsDir,
      roundLabel: "第1轮"
    });
    assert.equal(invalid.addedExecutions, 0);
    assert.equal(invalid.skippedRuns, 1);
    assert.match(invalid.warnings.join("\n"), /missing\/invalid timestamps/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("test overview renderer: stats, unexecuted comparison, chips, bug badges, escaping and filters", () => {
  const matrix = normalizeTestMatrix({
    project: "渲染项目",
    env: "https://render.example.test",
    generatedAt: "2026-12-23 10:00:00",
    requirements: [
      {
        id: "R-1",
        title: "登录<主流程>",
        module: "认证",
        note: "覆盖说明：仅验证主链路",
        cases: ["TC-1", "TC-2", "TC-3"]
      },
      { id: "R-2", title: "订单列表", module: "订单", cases: [] },
      { id: "R-3", title: "无缺陷需求", cases: ["TC-4"] }
    ],
    cases: [
      {
        id: "TC-1",
        title: "登录成功<script>alert(1)</script>",
        priority: "P0",
        req: "R-1",
        executions: [{ round: "第1轮", date: "2026-12-01", time: "09:30", result: "PASS" }]
      },
      {
        id: "TC-2",
        title: "口令错误提示",
        priority: "P1",
        req: "R-1",
        executions: []
      },
      {
        id: "TC-3",
        title: "登录锁定期",
        priority: "P2",
        req: "R-1",
        executions: [
          { round: "4.1.2修复验证", date: "2026-12-02", time: "11:05", result: "WARN" }
        ]
      },
      {
        id: "TC-4",
        title: "订单列表加载",
        priority: "P1",
        req: "R-3",
        executions: [{ round: "第1轮", date: "2026-12-01", time: "10:00", result: "PASS" }]
      }
    ],
    bugs: [
      {
        id: "BUG-1",
        zentaoId: 30847,
        severity: 2,
        type: "LOGIC",
        title: "登录按钮点击无效",
        foundRound: "第1轮",
        cases: ["TC-1"],
        status: "SUBMITTED",
        verify: "已提交待修"
      },
      {
        id: "BUG-2",
        zentaoId: null,
        severity: 4,
        type: "UX",
        title: "错误提示文案错位",
        foundRound: "第1轮",
        cases: ["TC-2"],
        status: "OPEN_CANDIDATE",
        verify: "待评审"
      },
      {
        id: "BUG-3",
        zentaoId: 30849,
        severity: 2,
        type: "LOGIC",
        title: "锁定状态未刷新",
        foundRound: "第2轮",
        cases: ["TC-3"],
        status: "FIXED_VERIFIED",
        verify: "复测通过"
      }
    ]
  });

  const html = renderTestOverviewHtml(matrix, {
    dataSourceLabel: "reports/渲染项目/test-matrix.json",
    renderCommand: "autoqa overview --project=渲染项目"
  });
  assert.match(html, /<title>测试总览 · 渲染项目<\/title>/);
  assert.match(html, /<h1>测试总览 · 渲染项目<\/h1>/);
  assert.match(html, /环境 https:\/\/render\.example\.test/);
  assert.match(html, /生成时间 2026-12-23 10:00:00/);
  assert.match(html, /数据源 reports\/渲染项目\/test-matrix\.json/);
  assert.match(html, /需求覆盖<\/div><div class="v">2 \/ 3<\/div>/);
  assert.match(html, /用例总数<\/div><div class="v">4<\/div>/);
  assert.match(html, /已执行<\/div><div class="v" style="color:#3b6d11">3<\/div>/);
  assert.match(html, /未执行<\/div><div class="v" style="color:#a32d2d">1<\/div>/);
  assert.match(html, /执行率<\/div><div class="v" style="color:#854f0b">75\.0%<\/div>/);
  assert.match(html, /末轮通过<\/div><div class="v" style="color:#3b6d11">2<\/div>/);
  assert.match(html, /缺陷 3（待评审 1）<\/div><div class="v" style="color:#a32d2d">1 已闭环<\/div>/);

  // Unexecuted comparison is mandatory.
  assert.match(html, /<option value="NOT_EXECUTED">仅未执行<\/option>/);
  assert.equal(countOccurrences(html, '<li class="case" data-res="NOT_EXECUTED">'), 1);
  assert.equal(countOccurrences(html, '<li class="case"'), 4);
  assert.match(html, /⬜ 未执行/);
  assert.match(html, /用例 3 · 已执行 2 · 未执行 1 · 缺陷 3/);
  assert.match(html, /用例 0 · 已执行 0 · 未执行 0 · 缺陷 0 · 未覆盖/);
  assert.match(html, /（本轮无用例挂载）/);
  assert.match(html, /req-none/);
  assert.match(html, /req-bad/);
  assert.match(html, /req-ok/);

  // Chips and last execution time.
  assert.match(html, /第1轮 12-01 09:30/);
  assert.match(html, /末次 2026-12-01 09:30/);
  assert.match(html, /复测 12-02 11:05/);

  // Bugs with zentao link, unsubmitted badge, status labels and classes.
  assert.match(html, /href="http:\/\/10\.10\.30\.122:81\/bug-view-30847\.html"/);
  assert.match(html, /禅道 30847 ↗/);
  assert.match(html, /禅道 30849 ↗/);
  assert.match(html, /<span class="nozen">未提交<\/span>/);
  assert.match(html, /已提交禅道/);
  assert.match(html, /待评审·未提交/);
  assert.match(html, /已解决·复测通过/);
  assert.match(html, /st-open/);
  assert.match(html, /st-ok/);
  assert.match(html, /login 按钮|登录按钮点击无效/);

  // Requirement note/module and escaping.
  assert.match(html, /覆盖说明：仅验证主链路/);
  assert.match(html, /class="rmod">认证</);
  assert.match(html, /登录&lt;主流程&gt;/);
  assert.match(html, /登录成功&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);

  // Filter controls and JS hooks.
  assert.match(html, /id="fRes"/);
  assert.match(html, /id="fReq"/);
  assert.match(html, /id="fMod"/);
  assert.match(html, /id="expAll"/);
  assert.match(html, /id="colAll"/);
  assert.match(html, /li\.dataset\.res===res/);
  assert.match(html, /class="req req-bad" data-module="认证" open/);
  assert.match(html, /class="req req-ok" data-module=""/);
  assert.match(html, /autoqa overview --project=渲染项目/);

  const customZentao = renderTestOverviewHtml(matrix, { zentaoBaseUrl: "https://zentao.example.test/" });
  assert.match(customZentao, /href="https:\/\/zentao\.example\.test\/bug-view-30847\.html"/);

  const overviewChoices: Array<["yes" | "no", string]> = [
    ["yes", "YES"],
    ["no", "否"]
  ];
  for (const [expected, input] of overviewChoices) {
    assert.equal(parseOverviewChoice(input), expected);
  }
  assert.throws(() => parseOverviewChoice("maybe"), /--overview must be yes or no/);
});

test("test overview project flow: renderProjectOverview writes project html and round snapshot", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-report-overview-"));
  try {
    const projectDir = path.join(root, "reports", "项目B");
    const roundDir = path.join(root, "reports", "2026-12-23-登录-第1轮");
    await mkdir(roundDir, { recursive: true });
    const matrix = normalizeTestMatrix(sampleMatrixRaw("项目B"), {
      now: new Date(2026, 11, 23)
    });
    const matrixPath = await saveTestMatrixFile(path.join(projectDir, "test-matrix.json"), matrix);
    assert.equal(await pathExists(matrixPath), true);

    const result = await renderProjectOverview({
      project: "项目B",
      projectDir,
      roundDir,
      renderCommand: "autoqa overview --project=项目B"
    });
    assert.equal(result.htmlPath, path.join(projectDir, "test-overview.html"));
    assert.equal(result.snapshotPath, path.join(roundDir, "测试总览.html"));
    assert.equal(result.warnings.length, 0);
    assert.equal(result.stats.totalCases, 2);
    assert.equal(result.stats.executedCases, 1);
    assert.equal(result.stats.notExecutedCases, 1);
    const projectHtml = await readFile(result.htmlPath, "utf8");
    const snapshotHtml = await readFile(result.snapshotPath as string, "utf8");
    assert.equal(projectHtml, snapshotHtml);
    assert.match(projectHtml, /<option value="NOT_EXECUTED">仅未执行<\/option>/);
    assert.match(projectHtml, /data-res="NOT_EXECUTED"/);
    assert.match(projectHtml, /禅道 30847 ↗/);

    const missingRound = path.join(root, "reports", "missing-round");
    const withWarning = await renderProjectOverview({
      project: "项目B",
      projectDir,
      roundDir: missingRound
    });
    assert.equal(withWarning.snapshotPath, undefined);
    assert.equal(withWarning.warnings.length, 1);
    assert.match(withWarning.warnings[0] ?? "", /--round directory not found/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI workspace init and overview: merge, idempotency, ask/no-render and missing inputs", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-cli-report-"));
  try {
    const reportsRoot = path.join(root, "reports");
    const init = await runCli([
      "workspace",
      "init",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目X",
      "--feature",
      "登录",
      "--date",
      "2026-12-23",
      "--author",
      "张三",
      "--origin",
      "QA_TEST",
      "--env",
      "https://env.example.test",
      "--json"
    ]);
    assert.equal(init.code, 0, init.stderr);
    const workspace = JSON.parse(init.stdout) as {
      roundDir: string;
      roundDirName: string;
      projectDir: string;
      metaPath: string;
      meta: { project: string; feature: string; round: number; author: string; createdAt: string };
      templateFiles: string[];
    };
    assert.equal(workspace.roundDirName, "2026-12-23-登录-第1轮");
    assert.equal(workspace.roundDir, path.join(reportsRoot, "2026-12-23-登录-第1轮"));
    assert.equal(workspace.meta.author, "张三");
    assert.match(workspace.meta.createdAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.equal(workspace.templateFiles.length, 6);
    assert.equal(await pathExists(path.join(workspace.roundDir, "证据")), true);
    assert.equal(await pathExists(path.join(workspace.roundDir, "自动化脚本")), true);

    const duplicate = await runCli([
      "workspace",
      "init",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目X",
      "--feature",
      "登录",
      "--date",
      "2026-12-23",
      "--round",
      "1"
    ]);
    assert.equal(duplicate.code, 1);
    assert.match(duplicate.stderr, /already exists/);

    const humanInit = await runCli([
      "workspace",
      "init",
      "--reports-root",
      path.join(root, "reports-human"),
      "--project",
      "项目X",
      "--feature",
      "登录",
      "--date",
      "2026-12-23"
    ]);
    assert.equal(humanInit.code, 0, humanInit.stderr);
    assert.match(humanInit.stdout, /Round workspace: /);
    assert.match(humanInit.stdout, /Templates: 6 file\(s\)/);
    assert.match(humanInit.stdout, /autoqa run <case\.json> --round-dir/);

    const sourceMatrix = path.join(root, "source-matrix.json");
    await writeJson(sourceMatrix, sampleMatrixRaw("项目X"));

    const overview = await runCli([
      "overview",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目X",
      "--matrix",
      sourceMatrix,
      "--round",
      workspace.roundDir,
      "--json"
    ]);
    assert.equal(overview.code, 0, overview.stderr);
    const summary = JSON.parse(overview.stdout) as {
      project: string;
      matrixPath: string;
      htmlPath?: string;
      snapshotPath?: string;
      rendered: boolean;
      matrixWritten: boolean;
      addedCases: number;
      addedExecutions: number;
      stats: { totalCases: number; executedCases: number; notExecutedCases: number; executionRateLabel: string; lastPass: number; bugs: number };
    };
    assert.equal(summary.project, "项目X");
    assert.equal(summary.rendered, true);
    assert.equal(summary.matrixWritten, true);
    assert.equal(summary.addedCases, 2);
    assert.equal(summary.addedExecutions, 1);
    assert.equal(summary.stats.totalCases, 2);
    assert.equal(summary.stats.executedCases, 1);
    assert.equal(summary.stats.notExecutedCases, 1);
    assert.equal(summary.stats.executionRateLabel, "50.0");
    assert.equal(summary.stats.lastPass, 1);
    assert.equal(summary.stats.bugs, 1);
    const projectHtmlPath = path.join(reportsRoot, "项目X", "test-overview.html");
    assert.equal(summary.htmlPath, projectHtmlPath);
    assert.equal(summary.snapshotPath, path.join(workspace.roundDir, "测试总览.html"));
    assert.equal(await pathExists(projectHtmlPath), true);
    const snapshot = await readFile(path.join(workspace.roundDir, "测试总览.html"), "utf8");
    assert.match(snapshot, /测试总览 · 项目X/);
    assert.match(snapshot, /仅未执行/);
    assert.match(snapshot, /data-res="NOT_EXECUTED"/);

    // Second import of the same source is idempotent.
    const second = await runCli([
      "overview",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目X",
      "--matrix",
      sourceMatrix,
      "--json"
    ]);
    assert.equal(second.code, 0, second.stderr);
    const secondSummary = JSON.parse(second.stdout) as {
      addedCases: number;
      addedExecutions: number;
      stats: { totalCases: number; executedCases: number };
    };
    assert.equal(secondSummary.addedCases, 0);
    assert.equal(secondSummary.addedExecutions, 0);
    assert.equal(secondSummary.stats.totalCases, 2);
    assert.equal(secondSummary.stats.executedCases, 1);

    // --ask on a non-interactive terminal prints the question and defaults to no; JSON is still maintained.
    const sourceMatrixY = path.join(root, "source-matrix-y.json");
    await writeJson(sourceMatrixY, sampleMatrixRaw("项目Y"));
    const ask = await runCli([
      "overview",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目Y",
      "--matrix",
      sourceMatrixY,
      "--ask"
    ]);
    assert.equal(ask.code, 0, ask.stderr);
    assert.match(ask.stdout, new RegExp(OVERVIEW_QUESTION));
    assert.match(ask.stdout, /Test overview: not rendered/);
    assert.equal(await pathExists(path.join(reportsRoot, "项目Y", "test-matrix.json")), true);
    assert.equal(await pathExists(path.join(reportsRoot, "项目Y", "test-overview.html")), false);

    // --no-render updates JSON only.
    const sourceMatrixZ = path.join(root, "source-matrix-z.json");
    await writeJson(sourceMatrixZ, sampleMatrixRaw("项目Z"));
    const noRender = await runCli([
      "overview",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目Z",
      "--matrix",
      sourceMatrixZ,
      "--no-render"
    ]);
    assert.equal(noRender.code, 0, noRender.stderr);
    assert.match(noRender.stdout, /Test overview: not rendered/);
    assert.equal(await pathExists(path.join(reportsRoot, "项目Z", "test-matrix.json")), true);
    assert.equal(await pathExists(path.join(reportsRoot, "项目Z", "test-overview.html")), false);

    // Merging a matrix belonging to another project is rejected.
    const mismatch = await runCli([
      "overview",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目W",
      "--matrix",
      sourceMatrix,
      "--json"
    ]);
    assert.equal(mismatch.code, 1);
    assert.match(mismatch.stderr, /project mismatch/);

    // Missing matrix and no inputs is an error.
    const missing = await runCli([
      "overview",
      "--reports-root",
      reportsRoot,
      "--project",
      "不存在的项目"
    ]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Test matrix not found/);

    // Missing --round dir renders project html and reports a warning without failing.
    const missingRound = await runCli([
      "overview",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目X",
      "--round",
      path.join(reportsRoot, "missing-round")
    ]);
    assert.equal(missingRound.code, 0, missingRound.stderr);
    assert.match(missingRound.stdout, /Warning: --round directory not found/);
    assert.match(missingRound.stdout, /Test overview: /);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI overview ingests runs and unexecuted case files into an existing project matrix", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-cli-overview-ingest-"));
  try {
    const reportsRoot = path.join(root, "reports");
    const init = await runCli([
      "workspace",
      "init",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目R",
      "--feature",
      "订单",
      "--date",
      "2026-12-23",
      "--json"
    ]);
    assert.equal(init.code, 0, init.stderr);
    const workspace = JSON.parse(init.stdout) as { roundDir: string };

    const runsDir = path.join(root, "runs", "项目R", "run-1");
    const startedAt = "2026-12-23T06:30:00.000Z";
    await writeJson(path.join(runsDir, "result.json"), {
      schemaVersion: "autoqa.run.v1",
      runId: "run-1",
      result: {
        runId: "run-1",
        caseId: "TC-ORDER-01",
        title: "创建订单",
        project: "项目R",
        environment: "test",
        priority: "P0",
        status: "passed",
        startedAt,
        finishedAt: startedAt,
        durationMs: 10,
        steps: [],
        assertions: [],
        evidence: []
      }
    });
    const casesDir = path.join(root, "cases");
    await writeJson(path.join(casesDir, "tc-order-02.json"), {
      id: "TC-ORDER-02",
      title: "取消订单",
      project: "项目R",
      environment: "test",
      priority: "P1",
      risk: "safe",
      steps: [{ id: "S1", action: "goto", value: "https://example.test/" }],
      assertions: [{ type: "url", expected: "example.test" }]
    });
    const sourceMatrix = path.join(root, "source.json");
    await writeJson(sourceMatrix, {
      project: "项目R",
      requirements: [{ id: "REQ-ORDER", title: "订单管理", cases: [] }],
      cases: [],
      bugs: []
    });

    const result = await runCli([
      "overview",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目R",
      "--matrix",
      sourceMatrix,
      "--runs-dir",
      path.join(root, "runs"),
      "--cases",
      casesDir,
      "--round",
      workspace.roundDir,
      "--round-label",
      "第2轮",
      "--requirement",
      "REQ-ORDER",
      "--json"
    ]);
    assert.equal(result.code, 0, result.stderr);
    const summary = JSON.parse(result.stdout) as {
      stats: { totalCases: number; executedCases: number; notExecutedCases: number; executionRateLabel: string };
      addedCases: number;
      addedExecutions: number;
    };
    assert.equal(summary.addedCases, 2);
    assert.equal(summary.addedExecutions, 1);
    assert.equal(summary.stats.totalCases, 2);
    assert.equal(summary.stats.executedCases, 1);
    assert.equal(summary.stats.notExecutedCases, 1);
    assert.equal(summary.stats.executionRateLabel, "50.0");

    const matrix = JSON.parse(
      await readFile(path.join(reportsRoot, "项目R", "test-matrix.json"), "utf8")
    ) as TestMatrix;
    const executed = matrix.cases.find((item) => item.id === "TC-ORDER-01");
    assert.ok(executed);
    const localStart = new Date(startedAt);
    assert.equal(executed.executions[0]?.round, "第2轮");
    assert.equal(executed.executions[0]?.result, "PASS");
    assert.equal(executed.lastExecuted, `${formatLocalDate(localStart)} ${formatLocalTime(localStart)}`);
    assert.equal(executed.req, "REQ-ORDER");
    const unexecuted = matrix.cases.find((item) => item.id === "TC-ORDER-02");
    assert.ok(unexecuted);
    assert.equal(unexecuted.executions.length, 0);
    assert.equal(unexecuted.lastResult, "NOT_EXECUTED");
    assert.equal(unexecuted.req, "REQ-ORDER");
    assert.equal(matrix.requirements.find((item) => item.id === "REQ-ORDER")?.title, "订单管理");
    const html = await readFile(path.join(reportsRoot, "项目R", "test-overview.html"), "utf8");
    assert.match(html, /TC-ORDER-01/);
    assert.match(html, /TC-ORDER-02/);
    assert.match(html, /第2轮/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI run with --round-dir archives artifacts, updates matrix and asks whether to generate overview", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-cli-run-delivery-"));
  try {
    const reportsRoot = path.join(root, "reports");
    const init = await runCli([
      "workspace",
      "init",
      "--reports-root",
      reportsRoot,
      "--project",
      "交付项目",
      "--feature",
      "登录",
      "--date",
      "2026-12-23",
      "--env",
      "https://delivery.example.test",
      "--json"
    ]);
    assert.equal(init.code, 0, init.stderr);
    const workspace = JSON.parse(init.stdout) as { roundDir: string };
    const casePath = path.join(root, "blocked-case.json");
    await writeJson(casePath, {
      id: "TC-BLOCKED-01",
      title: "Caution case blocked",
      project: "用例侧项目名",
      environment: "test",
      priority: "P1",
      risk: "caution",
      tags: ["req:REQ-1"],
      steps: [{ id: "S1", action: "goto", value: "https://example.test/" }],
      assertions: [{ type: "url", expected: "example.test" }]
    });
    const resultsDir = path.join(root, "runs");

    // No --overview flag on a non-interactive terminal: ask printed, defaults to no, JSON updated only.
    const first = await runCli([
      "run",
      casePath,
      "--results-dir",
      resultsDir,
      "--round-dir",
      workspace.roundDir,
      "--run-id",
      "run-1"
    ]);
    assert.equal(first.code, 1);
    assert.match(first.stdout, /Status: blocked/);
    assert.match(first.stdout, /Saved run: /);
    assert.match(first.stdout, /Round archive: /);
    assert.match(first.stdout, /Test matrix: /);
    assert.match(first.stdout, new RegExp(OVERVIEW_QUESTION));
    assert.match(first.stdout, /Test overview: not rendered/);
    const archiveDir = path.join(workspace.roundDir, "证据", "run-1");
    assert.equal(await pathExists(path.join(archiveDir, "result.json")), true);
    assert.equal(await pathExists(path.join(archiveDir, "evidence-index.json")), true);
    const projectDir = path.join(reportsRoot, "交付项目");
    assert.equal(await pathExists(path.join(projectDir, "test-matrix.json")), true);
    assert.equal(await pathExists(path.join(reportsRoot, "用例侧项目名")), false);
    assert.equal(await pathExists(path.join(projectDir, "test-overview.html")), false);
    const matrix1 = JSON.parse(
      await readFile(path.join(projectDir, "test-matrix.json"), "utf8")
    ) as TestMatrix;
    assert.equal(matrix1.project, "交付项目");
    assert.equal(matrix1.env, "https://delivery.example.test");
    const case1 = matrix1.cases.find((item) => item.id === "TC-BLOCKED-01");
    assert.ok(case1);
    assert.equal(case1.req, "REQ-1");
    assert.equal(case1.executions.length, 1);
    assert.equal(case1.executions[0]?.round, "第1轮");
    assert.match(case1.executions[0]?.date ?? "", /^\d{4}-\d{2}-\d{2}$/);
    assert.match(case1.executions[0]?.time ?? "", /^\d{2}:\d{2}$/);
    assert.equal(case1.lastResult, "BLOCKED");
    assert.match(case1.executions[0]?.note ?? "", /AutoQA run run-1/);
    assert.equal(matrix1.rounds[0]?.feature, "登录");
    assert.equal(matrix1.rounds[0]?.date, "2026-12-23");

    // --overview yes renders project html and round snapshot.
    const second = await runCli([
      "run",
      casePath,
      "--results-dir",
      resultsDir,
      "--round-dir",
      workspace.roundDir,
      "--run-id",
      "run-2",
      "--round-label",
      "第2轮",
      "--overview",
      "yes"
    ]);
    assert.equal(second.code, 1);
    assert.match(second.stdout, /Test overview: /);
    assert.match(second.stdout, /Round snapshot: /);
    const projectHtmlPath = path.join(projectDir, "test-overview.html");
    const snapshotPath = path.join(workspace.roundDir, "测试总览.html");
    assert.equal(await pathExists(projectHtmlPath), true);
    assert.equal(await pathExists(snapshotPath), true);
    const html = await readFile(snapshotPath, "utf8");
    assert.match(html, /测试总览 · 交付项目/);
    assert.match(html, /TC-BLOCKED-01/);
    assert.match(html, /data-res="BLOCKED"/);
    assert.match(html, /第1轮/);
    assert.match(html, /第2轮/);
    assert.match(html, /仅未执行/);
    const matrix2 = JSON.parse(
      await readFile(path.join(projectDir, "test-matrix.json"), "utf8")
    ) as TestMatrix;
    assert.equal(matrix2.cases.find((item) => item.id === "TC-BLOCKED-01")?.executions.length, 2);

    // --json keeps stdout pure JSON (no prompt lines), still archives and updates matrix.
    const third = await runCli([
      "run",
      casePath,
      "--results-dir",
      resultsDir,
      "--round-dir",
      workspace.roundDir,
      "--run-id",
      "run-3",
      "--round-label",
      "第3轮",
      "--json"
    ]);
    assert.equal(third.code, 1);
    const parsed = JSON.parse(third.stdout) as { caseId: string; status: string };
    assert.equal(parsed.caseId, "TC-BLOCKED-01");
    assert.equal(parsed.status, "blocked");
    assert.doesNotMatch(third.stdout, /是否生成测试总览/);
    assert.equal(await pathExists(path.join(workspace.roundDir, "证据", "run-3", "result.json")), true);
    const matrix3 = JSON.parse(
      await readFile(path.join(projectDir, "test-matrix.json"), "utf8")
    ) as TestMatrix;
    assert.equal(matrix3.cases.find((item) => item.id === "TC-BLOCKED-01")?.executions.length, 3);

    // Missing round directory fails before launching Ego.
    const missingRound = await runCli([
      "run",
      casePath,
      "--results-dir",
      resultsDir,
      "--round-dir",
      path.join(root, "no-such-round"),
      "--run-id",
      "run-4"
    ]);
    assert.equal(missingRound.code, 1);
    assert.match(missingRound.stderr, /Round directory not found/);

    // askOverviewQuestion on a non-interactive IO prints the question and returns no.
    let printed = "";
    const decision = await askOverviewQuestion({
      isTTY: false,
      output: {
        write(chunk: string) {
          printed += chunk;
          return true;
        }
      } as unknown as NodeJS.WritableStream
    });
    assert.equal(decision, "no");
    assert.match(printed, new RegExp(OVERVIEW_QUESTION));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test(
  "real tester-bak 习思三期 matrix: all 287 cases visible with 70 unexecuted and 75.6% execution rate",
  { skip: REAL_AUDIT_MISSING },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-real-overview-"));
    try {
      const matrixFile = path.join(REAL_REPORT_DIR, "test-matrix.json");
      const matrix = await loadTestMatrixFile(matrixFile);
      assert.equal(matrix.project, "习思三期");
      const stats = computeTestMatrixStats(matrix);
      assert.equal(stats.totalCases, 287);
      assert.equal(stats.executedCases, 217);
      assert.equal(stats.notExecutedCases, 70);
      assert.equal(stats.executionRateLabel, "75.6");
      assert.equal(stats.lastPass, 206);
      assert.equal(stats.bugs, 6);
      assert.equal(stats.requirements, 35);
      assert.equal(stats.coveredRequirements, 35);

      const reportsRoot = path.join(root, "reports");
      const init = await runCli([
        "workspace",
        "init",
        "--reports-root",
        reportsRoot,
        "--project",
        "习思三期",
        "--feature",
        "回归验证",
        "--date",
        "2026-12-23",
        "--json"
      ]);
      assert.equal(init.code, 0, init.stderr);
      const workspace = JSON.parse(init.stdout) as { roundDir: string };
      const overview = await runCli([
        "overview",
        "--reports-root",
        reportsRoot,
        "--project",
        "习思三期",
        "--matrix",
        matrixFile,
        "--round",
        workspace.roundDir,
        "--json"
      ]);
      assert.equal(overview.code, 0, overview.stderr);
      const summary = JSON.parse(overview.stdout) as {
        stats: { totalCases: number; executedCases: number; notExecutedCases: number; executionRateLabel: string; lastPass: number };
        htmlPath: string;
        snapshotPath?: string;
      };
      assert.equal(summary.stats.totalCases, 287);
      assert.equal(summary.stats.executedCases, 217);
      assert.equal(summary.stats.notExecutedCases, 70);
      assert.equal(summary.stats.executionRateLabel, "75.6");
      assert.equal(summary.stats.lastPass, 206);
      const html = await readFile(summary.htmlPath, "utf8");
      assert.equal(countOccurrences(html, '<li class="case"'), 287);
      assert.equal(countOccurrences(html, 'data-res="NOT_EXECUTED"'), 70);
      assert.match(html, /测试总览 · 习思三期/);
      assert.match(html, /<option value="NOT_EXECUTED">仅未执行<\/option>/);
      assert.equal(summary.snapshotPath, path.join(workspace.roundDir, "测试总览.html"));
      assert.equal(await readFile(summary.snapshotPath as string, "utf8"), html);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
);
