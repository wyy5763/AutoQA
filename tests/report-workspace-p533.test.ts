import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ARCHIVE_MANIFEST_FILE,
  FileLockTimeoutError,
  RunArchiveError,
  archiveRunToRound,
  computeTestMatrixStats,
  createEmptyTestMatrix,
  ingestRunsIntoMatrix,
  initReportRound,
  loadTestMatrixFile,
  mergeTestMatrices,
  renderTestOverviewHtml,
  updateTestMatrixFile
} from "../src/reporting/index.js";
import type { TestMatrix } from "../src/reporting/index.js";

const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const CLI_PATH = path.join(PROJECT_ROOT, "dist", "src", "cli", "index.js");
const REPORTING_URL = pathToFileURL(
  path.join(PROJECT_ROOT, "dist", "src", "reporting", "index.js")
).href;

interface CliOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): Promise<CliOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], { cwd: PROJECT_ROOT });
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

function runNodeFile(scriptPath: string, args: string[]): Promise<CliOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], { cwd: PROJECT_ROOT });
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

async function writeRunResult(
  runDir: string,
  options: {
    runId: string;
    caseId: string;
    project: string;
    status: string;
    startedAt: string;
    title?: string;
    evidence?: Array<{ id: string; kind: string; path: string }>;
  }
): Promise<string> {
  const resultPath = path.join(runDir, "result.json");
  const result: Record<string, unknown> = {
    runId: options.runId,
    caseId: options.caseId,
    title: options.title ?? options.caseId,
    project: options.project,
    environment: "test",
    priority: "P1",
    status: options.status,
    startedAt: options.startedAt,
    finishedAt: options.startedAt,
    durationMs: 10,
    steps: [],
    assertions: [],
    evidence: options.evidence ?? []
  };
  await writeJson(resultPath, {
    schemaVersion: "autoqa.run.v1",
    runId: options.runId,
    result
  });
  return resultPath;
}

async function initWorkspace(
  reportsRoot: string,
  project: string,
  feature: string,
  extra: string[] = []
): Promise<{ roundDir: string; metaPath: string }> {
  const result = await runCli([
    "workspace",
    "init",
    "--reports-root",
    reportsRoot,
    "--project",
    project,
    "--feature",
    feature,
    "--date",
    "2026-12-23",
    "--env",
    "https://p533.example.test",
    "--json",
    ...extra
  ]);
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout) as { roundDir: string; metaPath: string };
}

test("P5.3.3 cross-project mixed runs-dir: only current project runs enter the target matrix with a clear warning", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-p533-mixed-"));
  try {
    const reportsRoot = path.join(root, "reports");
    const runsDir = path.join(root, "mixed-runs");
    await writeRunResult(path.join(runsDir, "run-a1"), {
      runId: "run-a1",
      caseId: "TC-PROJ-A-1",
      title: "项目A用例1",
      project: "项目A",
      status: "passed",
      startedAt: "2026-12-23T02:00:00.000Z"
    });
    await writeRunResult(path.join(runsDir, "run-a2"), {
      runId: "run-a2",
      caseId: "TC-PROJ-A-2",
      title: "项目A用例2",
      project: "项目A",
      status: "failed",
      startedAt: "2026-12-23T02:01:00.000Z"
    });
    await writeRunResult(path.join(runsDir, "run-b1"), {
      runId: "run-b1",
      caseId: "TC-PROJ-B-1",
      title: "项目B用例1",
      project: "项目B",
      status: "passed",
      startedAt: "2026-12-23T02:00:00.000Z"
    });

    const result = await runCli([
      "overview",
      "--reports-root",
      reportsRoot,
      "--project",
      "项目A",
      "--runs-dir",
      runsDir,
      "--no-render",
      "--json"
    ]);
    assert.equal(result.code, 0, result.stderr);
    const summary = JSON.parse(result.stdout) as {
      project: string;
      matrixPath: string;
      addedCases: number;
      addedExecutions: number;
      warnings: string[];
      stats: { totalCases: number; executedCases: number };
    };
    assert.equal(summary.project, "项目A");
    assert.equal(summary.addedCases, 2);
    assert.equal(summary.addedExecutions, 2);
    assert.equal(summary.stats.totalCases, 2);
    assert.equal(summary.stats.executedCases, 2);
    assert.ok(
      summary.warnings.some(
        (warning) =>
          /Skipped 1 run\(s\) from other project\(s\)/.test(warning) &&
          /run-b1 \(项目B\)/.test(warning)
      ),
      `expected cross-project skip warning, got: ${summary.warnings.join(" | ")}`
    );

    const matrixText = await readFile(summary.matrixPath, "utf8");
    assert.doesNotMatch(matrixText, /TC-PROJ-B-1/);
    assert.doesNotMatch(matrixText, /run-b1/);
    const matrix = JSON.parse(matrixText) as TestMatrix;
    assert.equal(matrix.project, "项目A");
    assert.deepEqual(
      matrix.cases.map((item) => item.id).sort(),
      ["TC-PROJ-A-1", "TC-PROJ-A-2"]
    );
    for (const caseItem of matrix.cases) {
      assert.equal(caseItem.executions.length, 1);
      assert.match(caseItem.executions[0]?.runId ?? "", /^run-a\d$/);
    }
    assert.equal(await pathExists(path.join(reportsRoot, "项目B")), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P5.3.3 runId dedupe: same-minute identical executions with different runIds are both retained and same runId is idempotent", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-p533-runid-"));
  try {
    const runsDir = path.join(root, "runs");
    const sameStartedAt = "2026-12-23T02:15:00.000Z";
    await writeRunResult(path.join(runsDir, "run-1"), {
      runId: "run-1",
      caseId: "TC-SAME-MINUTE",
      title: "同分钟重复执行",
      project: "同分钟项目",
      status: "passed",
      startedAt: sameStartedAt
    });
    await writeRunResult(path.join(runsDir, "run-2"), {
      runId: "run-2",
      caseId: "TC-SAME-MINUTE",
      title: "同分钟重复执行",
      project: "同分钟项目",
      status: "passed",
      startedAt: sameStartedAt
    });

    const matrix = createEmptyTestMatrix("同分钟项目", "test");
    const first = await ingestRunsIntoMatrix(matrix, {
      runsDir,
      project: "同分钟项目",
      roundLabel: "第1轮"
    });
    assert.equal(first.addedCases, 1);
    assert.equal(first.addedExecutions, 2);
    const caseAfterFirst = first.matrix.cases.find((item) => item.id === "TC-SAME-MINUTE");
    assert.ok(caseAfterFirst);
    assert.equal(caseAfterFirst.executions.length, 2);
    const runIds = caseAfterFirst.executions.map((item) => item.runId).sort();
    assert.deepEqual(runIds, ["run-1", "run-2"]);
    const times = new Set(caseAfterFirst.executions.map((item) => `${item.date} ${item.time ?? ""} ${item.result}`));
    assert.equal(times.size, 1, "both executions must share the same minute/round/result");

    // Re-importing the exact same runs is idempotent.
    const second = await ingestRunsIntoMatrix(first.matrix, {
      runsDir,
      project: "同分钟项目",
      roundLabel: "第1轮"
    });
    assert.equal(second.addedCases, 0);
    assert.equal(second.addedExecutions, 0);
    assert.equal(
      second.matrix.cases.find((item) => item.id === "TC-SAME-MINUTE")?.executions.length,
      2
    );

    // Duplicate runId in a second file must not create a third execution.
    const duplicateDir = path.join(root, "dup-runs");
    await writeRunResult(path.join(duplicateDir, "run-1-copy"), {
      runId: "run-1",
      caseId: "TC-SAME-MINUTE",
      title: "同分钟重复执行",
      project: "同分钟项目",
      status: "passed",
      startedAt: sameStartedAt
    });
    const third = await ingestRunsIntoMatrix(second.matrix, {
      runsDir: duplicateDir,
      project: "同分钟项目",
      roundLabel: "第1轮"
    });
    assert.equal(third.addedExecutions, 0);
    assert.equal(
      third.matrix.cases.find((item) => item.id === "TC-SAME-MINUTE")?.executions.length,
      2
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P5.3.3 legacy test-matrix compatibility: executions without runId survive merge and new runs append idempotently", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-p533-legacy-"));
  try {
    const legacyPath = path.join(root, "legacy-matrix.json");
    await writeJson(legacyPath, {
      project: "旧项目",
      env: "legacy-env",
      rounds: [{ key: "第1轮", date: "2026-11-01", feature: "旧功能" }],
      requirements: [{ id: "R-LEGACY", title: "旧需求", cases: ["TC-LEGACY"] }],
      cases: [
        {
          id: "TC-LEGACY",
          title: "旧用例",
          priority: "P2",
          req: "R-LEGACY",
          executions: [
            {
              round: "第1轮",
              date: "2026-11-01",
              time: "09:00",
              result: "PASS",
              note: "历史记录",
              customField: "keep-me"
            }
          ],
          lastExecuted: "2026-11-01 09:00",
          lastResult: "PASS"
        }
      ],
      bugs: []
    });
    const legacyMatrix = await loadTestMatrixFile(legacyPath);
    assert.equal(legacyMatrix.project, "旧项目");
    assert.equal(legacyMatrix.schemaVersion, 1);
    const legacyCase = legacyMatrix.cases[0];
    assert.ok(legacyCase);
    assert.equal(legacyCase.executions.length, 1);
    assert.equal(legacyCase.executions[0]?.runId, undefined);
    assert.equal(legacyCase.executions[0]?.customField, "keep-me");

    // Merging a legacy matrix with itself must stay idempotent without runIds.
    const mergedLegacy = mergeTestMatrices(legacyMatrix, legacyMatrix);
    assert.equal(mergedLegacy.cases[0]?.executions.length, 1);

    const runsDir = path.join(root, "runs");
    await writeRunResult(path.join(runsDir, "run-new"), {
      runId: "run-new",
      caseId: "TC-LEGACY",
      title: "旧用例",
      project: "旧项目",
      status: "passed",
      startedAt: "2026-12-23T03:00:00.000Z"
    });
    const ingested = await ingestRunsIntoMatrix(legacyMatrix, {
      runsDir,
      project: "旧项目",
      roundLabel: "第2轮"
    });
    assert.equal(ingested.addedExecutions, 1);
    const updatedCase = ingested.matrix.cases.find((item) => item.id === "TC-LEGACY");
    assert.ok(updatedCase);
    assert.equal(updatedCase.executions.length, 2);
    assert.equal(updatedCase.executions[0]?.runId, undefined);
    assert.equal(updatedCase.executions[0]?.customField, "keep-me");
    assert.equal(updatedCase.executions[1]?.runId, "run-new");
    assert.equal(updatedCase.executions[1]?.round, "第2轮");

    const reingested = await ingestRunsIntoMatrix(ingested.matrix, {
      runsDir,
      project: "旧项目",
      roundLabel: "第2轮"
    });
    assert.equal(reingested.addedExecutions, 0);
    assert.equal(
      reingested.matrix.cases.find((item) => item.id === "TC-LEGACY")?.executions.length,
      2
    );

    const stats = computeTestMatrixStats(reingested.matrix);
    assert.equal(stats.totalCases, 1);
    assert.equal(stats.executedCases, 1);
    const html = renderTestOverviewHtml(reingested.matrix, {
      dataSourceLabel: "legacy-matrix.json",
      renderCommand: "autoqa overview --project=旧项目"
    });
    assert.match(html, /TC-LEGACY/);
    assert.match(html, /第1轮/);
    assert.match(html, /第2轮/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P5.3.3 multi-process matrix updates are serialized by the project file lock and keep every execution", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-p533-lock-"));
  try {
    const matrixPath = path.join(root, "reports", "并发项目", "test-matrix.json");
    const scriptPath = path.join(root, "concurrent-update.mjs");
    await writeFile(
      scriptPath,
      [
        "const reportingUrl = process.argv[2];",
        "const matrixPath = process.argv[3];",
        "const workerId = process.argv[4];",
        "const { updateTestMatrixFile, createEmptyTestMatrix } = await import(reportingUrl);",
        "await updateTestMatrixFile(matrixPath, async (current) => {",
        "  const matrix = current ?? createEmptyTestMatrix(\"并发项目\", \"https://env.example.test\");",
        "  await new Promise((resolve) => setTimeout(resolve, 80));",
        "  matrix.cases.push({",
        "    id: \"TC-CONCURRENT-\" + workerId,",
        "    title: \"并发用例 \" + workerId,",
        "    priority: \"P1\",",
        "    req: \"R-1\",",
        "    executions: [{ round: \"第1轮\", date: \"2026-12-23\", time: \"10:00\", result: \"PASS\", note: \"worker \" + workerId, runId: \"run-\" + workerId }],",
        "    lastExecuted: \"2026-12-23 10:00\",",
        "    lastResult: \"PASS\"",
        "  });",
        "  return { matrix };",
        "}, { project: \"并发项目\", timeoutMs: 15000 });"
      ].join("\n"),
      "utf8"
    );
    const workers = [1, 2, 3, 4];
    const results = await Promise.all(
      workers.map((workerId) =>
        runNodeFile(scriptPath, [REPORTING_URL, matrixPath, String(workerId)])
      )
    );
    for (const outcome of results) {
      assert.equal(outcome.code, 0, outcome.stderr);
    }
    const matrix = await loadTestMatrixFile(matrixPath);
    assert.equal(matrix.project, "并发项目");
    assert.equal(matrix.cases.length, 4);
    const totalExecutions = matrix.cases.reduce((sum, item) => sum + item.executions.length, 0);
    assert.equal(totalExecutions, 4);
    const runIds = matrix.cases
      .flatMap((item) => item.executions.map((execution) => execution.runId))
      .sort();
    assert.deepEqual(runIds, ["run-1", "run-2", "run-3", "run-4"]);
    assert.equal(await pathExists(`${matrixPath}.lock`), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P5.3.3 file lock recovers stale locks, recovers malformed locks and times out on live holders", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-p533-stale-"));
  try {
    const matrixPath = path.join(root, "test-matrix.json");
    const lockPath = `${matrixPath}.lock`;

    // Simulate a crashed process: dead pid in the lock owner.
    const deadChild = spawn(process.execPath, ["-e", ""], { cwd: PROJECT_ROOT });
    const deadPid = await new Promise<number>((resolve, reject) => {
      deadChild.on("error", reject);
      deadChild.on("close", () => {
        if (deadChild.pid === undefined) reject(new Error("child pid unavailable"));
        else resolve(deadChild.pid);
      });
    });
    await writeJson(lockPath, {
      pid: deadPid,
      token: "dead-token",
      createdAt: new Date().toISOString()
    });
    const recovered = await updateTestMatrixFile(
      matrixPath,
      () => ({ matrix: createEmptyTestMatrix("锁项目", "test") }),
      { timeoutMs: 3000, retryDelayMs: 10 }
    );
    assert.equal(recovered.written, true);
    assert.equal(await pathExists(lockPath), false);
    assert.equal((await loadTestMatrixFile(matrixPath)).project, "锁项目");

    // A live holder causes a traceable timeout error and its lock is left intact.
    await writeJson(lockPath, {
      pid: process.pid,
      token: "live-token",
      createdAt: new Date().toISOString()
    });
    await assert.rejects(
      updateTestMatrixFile(
        matrixPath,
        () => ({ matrix: createEmptyTestMatrix("锁项目", "test") }),
        { timeoutMs: 80, retryDelayMs: 10 }
      ),
      (error: unknown) => {
        assert.ok(error instanceof FileLockTimeoutError);
        assert.match(error.message, /Timed out/);
        assert.equal(error.holder?.pid, process.pid);
        assert.equal(error.lockPath, lockPath);
        return true;
      }
    );
    assert.equal(await pathExists(lockPath), true);
    await rm(lockPath, { force: true });

    // Ownerless/malformed locks are recovered once older than staleMs.
    await writeFile(lockPath, "{broken lock", "utf8");
    await new Promise((resolve) => setTimeout(resolve, 30));
    const recoveredMalformed = await updateTestMatrixFile(
      matrixPath,
      (current) => ({ matrix: current ?? createEmptyTestMatrix("锁项目", "test") }),
      { timeoutMs: 3000, retryDelayMs: 10, staleMs: 5 }
    );
    assert.equal(recoveredMalformed.written, true);
    assert.equal(await pathExists(lockPath), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P5.3.3 concurrent workspace init for the same round: exactly one process creates it and losers never touch meta or templates", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-p533-init-race-"));
  try {
    const reportsRoot = path.join(root, "reports");
    const workers = [0, 1, 2, 3];
    const results = await Promise.all(
      workers.map((index) =>
        runCli([
          "workspace",
          "init",
          "--reports-root",
          reportsRoot,
          "--project",
          "并发初始化",
          "--feature",
          "登录",
          "--date",
          "2026-12-23",
          "--round",
          "1",
          "--author",
          `作者${index}`,
          "--env",
          `env-${index}`,
          "--json"
        ])
      )
    );
    const winners = results.filter((outcome) => outcome.code === 0);
    const losers = results.filter((outcome) => outcome.code !== 0);
    assert.equal(winners.length, 1, "exactly one process must win the round directory creation");
    assert.equal(losers.length, workers.length - 1);
    for (const loser of losers) {
      assert.match(loser.stderr, /Round directory already exists/);
    }
    const winner = JSON.parse(winners[0]!.stdout) as {
      roundDir: string;
      meta: { author: string; env: string; createdAt: string };
      templateFiles: string[];
    };
    const meta = JSON.parse(
      await readFile(path.join(winner.roundDir, "meta.json"), "utf8")
    ) as { author: string; env: string; createdAt: string; project: string; feature: string; round: number };
    assert.equal(meta.project, "并发初始化");
    assert.equal(meta.feature, "登录");
    assert.equal(meta.round, 1);
    assert.equal(meta.author, winner.meta.author);
    assert.equal(meta.env, winner.meta.env);
    assert.equal(meta.createdAt, winner.meta.createdAt);
    const entries = await readdir(winner.roundDir);
    assert.equal(entries.filter((name) => name.endsWith(".md")).length, 6);
    assert.equal(await pathExists(path.join(winner.roundDir, "证据")), true);
    assert.equal(await pathExists(path.join(winner.roundDir, "自动化脚本")), true);

    // The same guarantee holds at the library level for in-process promises.
    const directRoot = path.join(root, "direct-reports");
    const directOutcomes = await Promise.allSettled(
      workers.map((index) =>
        initReportRound({
          reportsRoot: directRoot,
          project: "并发初始化",
          feature: "登录",
          date: "2026-12-23",
          round: 1,
          author: `直连作者${index}`,
          env: `direct-${index}`
        })
      )
    );
    const fulfilled = directOutcomes.filter((item) => item.status === "fulfilled");
    const rejected = directOutcomes.filter((item) => item.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, workers.length - 1);
    for (const item of rejected) {
      if (item.status === "rejected") {
        assert.match(String(item.reason), /Round directory already exists/);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P5.3.3 CLI concurrent run deliveries to one round preserve every execution record", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-p533-concurrent-run-"));
  try {
    const reportsRoot = path.join(root, "reports");
    const workspace = await initWorkspace(reportsRoot, "并发交付", "登录");
    const casePath = path.join(root, "blocked-case.json");
    await writeJson(casePath, {
      id: "TC-CONCURRENT-RUN",
      title: "Concurrent blocked run",
      project: "并发交付",
      environment: "test",
      priority: "P1",
      risk: "caution",
      tags: ["req:REQ-CONCURRENT"],
      steps: [{ id: "S1", action: "goto", value: "https://example.test/" }],
      assertions: [{ type: "url", expected: "example.test" }]
    });
    const resultsDir = path.join(root, "runs");
    const runs = ["run-a", "run-b"].map((runId) =>
      runCli([
        "run",
        casePath,
        "--results-dir",
        resultsDir,
        "--round-dir",
        workspace.roundDir,
        "--run-id",
        runId,
        "--overview",
        "no"
      ])
    );
    const outcomes = await Promise.all(runs);
    for (const outcome of outcomes) {
      assert.equal(outcome.code, 1);
      assert.match(outcome.stdout, /Round archive: /);
      assert.match(outcome.stdout, /Test matrix: /);
      assert.equal(outcome.stderr.trim(), "");
    }
    const matrixPath = path.join(reportsRoot, "并发交付", "test-matrix.json");
    const matrix = await loadTestMatrixFile(matrixPath);
    const caseItem = matrix.cases.find((item) => item.id === "TC-CONCURRENT-RUN");
    assert.ok(caseItem);
    assert.equal(caseItem.executions.length, 2);
    const runIds = caseItem.executions.map((execution) => execution.runId).sort();
    assert.deepEqual(runIds, ["run-a", "run-b"]);
    assert.equal(await pathExists(`${matrixPath}.lock`), false);
    for (const runId of ["run-a", "run-b"]) {
      const archiveDir = path.join(workspace.roundDir, "证据", runId);
      assert.equal(await pathExists(path.join(archiveDir, "result.json")), true);
      assert.equal(await pathExists(path.join(archiveDir, ARCHIVE_MANIFEST_FILE)), true);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P5.3.3 archiveRunToRound rejects missing sources with RunArchiveError and writes a verifiable manifest on retry", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-p533-archive-"));
  try {
    const reportsRoot = path.join(root, "reports");
    const workspace = await initReportRound({
      reportsRoot,
      project: "归档单元",
      feature: "导出",
      date: "2026-12-23",
      round: 1
    });
    const sourceDir = path.join(root, "source-run");
    const resultPath = await writeRunResult(sourceDir, {
      runId: "run-archive-unit",
      caseId: "TC-ARCHIVE-UNIT",
      title: "归档单元用例",
      project: "归档单元",
      status: "passed",
      startedAt: "2026-12-23T04:00:00.000Z"
    });
    const evidenceIndexPath = path.join(sourceDir, "evidence-index.json");
    await writeJson(evidenceIndexPath, { schemaVersion: "autoqa.run.v1", evidence: [] });
    const eventsPath = path.join(sourceDir, "events.json");
    await writeJson(eventsPath, { schemaVersion: "autoqa.run.v1", events: [] });
    const screenshotPath = path.join(sourceDir, "shot.png");
    await writeFile(screenshotPath, "fake-png-bytes", "utf8");
    const missingPath = path.join(sourceDir, "missing.txt");

    await assert.rejects(
      archiveRunToRound(workspace.roundDir, "run-archive-unit", [resultPath, missingPath]),
      (error: unknown) => {
        assert.ok(error instanceof RunArchiveError);
        assert.equal(error.runId, "run-archive-unit");
        assert.equal(error.roundDir, path.resolve(workspace.roundDir));
        assert.equal(error.missingFiles.includes(path.resolve(missingPath)), true);
        assert.match(error.message, /Run archive failed/);
        assert.match(error.message, /Missing file/);
        return true;
      }
    );
    assert.equal(await pathExists(path.join(workspace.roundDir, "证据", "run-archive-unit")), false);

    const archived = await archiveRunToRound(
      workspace.roundDir,
      "run-archive-unit",
      [resultPath, evidenceIndexPath, eventsPath],
      { sourceDirectory: sourceDir, evidenceFiles: [screenshotPath] }
    );
    assert.equal(archived.files.length, 4);
    assert.equal(await pathExists(archived.manifestPath), true);
    const manifest = JSON.parse(await readFile(archived.manifestPath, "utf8")) as {
      schemaVersion: number;
      runId: string;
      files: Array<{ name: string; bytes: number; sha256: string }>;
    };
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.runId, "run-archive-unit");
    assert.deepEqual(
      manifest.files.map((file) => file.name).sort(),
      ["events.json", "evidence-index.json", "result.json", "shot.png"]
    );
    const resultContent = await readFile(resultPath);
    const expectedHash = createHash("sha256").update(resultContent).digest("hex");
    const resultEntry = manifest.files.find((file) => file.name === "result.json");
    assert.ok(resultEntry);
    assert.equal(resultEntry.sha256, expectedHash);
    assert.equal(resultEntry.bytes, resultContent.byteLength);
    const archiveEntries = await readdir(archived.archiveDir);
    assert.equal(archiveEntries.length, 5);

    // Re-running the archive (repair retry) is idempotent and refreshes the manifest.
    const retried = await archiveRunToRound(
      workspace.roundDir,
      "run-archive-unit",
      [resultPath, evidenceIndexPath, eventsPath],
      { sourceDirectory: sourceDir, evidenceFiles: [screenshotPath] }
    );
    assert.equal(retried.files.length, 4);
    assert.equal((await readdir(retried.archiveDir)).length, 5);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P5.3.3 CLI archive failure leaves matrix untouched and workspace repair-archive recovers idempotently", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-p533-repair-"));
  try {
    const reportsRoot = path.join(root, "reports");
    const workspace = await initWorkspace(reportsRoot, "归档修复", "登录");
    const evidenceBlocker = path.join(workspace.roundDir, "证据");
    await rm(evidenceBlocker, { recursive: true, force: true });
    await writeFile(evidenceBlocker, "not a directory", "utf8");

    const casePath = path.join(root, "blocked-case.json");
    await writeJson(casePath, {
      id: "TC-ARCH-REPAIR",
      title: "Archive repair blocked case",
      project: "归档修复",
      environment: "test",
      priority: "P1",
      risk: "caution",
      tags: ["req:REQ-ARCH"],
      steps: [{ id: "S1", action: "goto", value: "https://example.test/" }],
      assertions: [{ type: "url", expected: "example.test" }]
    });
    const resultsDir = path.join(root, "runs");
    const failedRun = await runCli([
      "run",
      casePath,
      "--results-dir",
      resultsDir,
      "--round-dir",
      workspace.roundDir,
      "--run-id",
      "run-fail",
      "--overview",
      "no"
    ]);
    assert.equal(failedRun.code, 1);
    assert.match(failedRun.stdout, /Status: blocked/);
    assert.match(failedRun.stdout, /Saved run: /);
    assert.match(failedRun.stderr, /Archive error: Run archive failed/);
    assert.match(failedRun.stderr, /Test matrix: not updated/);
    assert.match(
      failedRun.stderr,
      /Retry: autoqa workspace repair-archive --round-dir .* --run-dir /
    );
    const projectDir = path.join(reportsRoot, "归档修复");
    const matrixPath = path.join(projectDir, "test-matrix.json");
    assert.equal(await pathExists(matrixPath), false, "matrix must not claim an unarchived run");
    const runDir = path.join(resultsDir, "归档修复", "run-fail");
    assert.equal(await pathExists(path.join(runDir, "result.json")), true);

    // Fix the archive target and retry through the dedicated repair command.
    await rm(evidenceBlocker, { recursive: true, force: true });
    await mkdir(evidenceBlocker, { recursive: true });
    const repaired = await runCli([
      "workspace",
      "repair-archive",
      "--round-dir",
      workspace.roundDir,
      "--run-dir",
      runDir,
      "--json"
    ]);
    assert.equal(repaired.code, 0, repaired.stderr);
    const summary = JSON.parse(repaired.stdout) as {
      ok: boolean;
      runId: string;
      archiveDir: string;
      manifestPath: string;
      matrixPath: string;
      addedCases: number;
      addedExecutions: number;
      archivedFiles: string[];
    };
    assert.equal(summary.ok, true);
    assert.equal(summary.runId, "run-fail");
    assert.equal(summary.addedCases, 1);
    assert.equal(summary.addedExecutions, 1);
    assert.equal(summary.archiveDir, path.join(workspace.roundDir, "证据", "run-fail"));
    assert.equal(await pathExists(summary.manifestPath), true);
    assert.equal(await pathExists(path.join(summary.archiveDir, "result.json")), true);
    assert.equal(
      await pathExists(path.join(summary.archiveDir, "evidence-index.json")),
      true
    );
    assert.ok(summary.archivedFiles.includes(path.join(summary.archiveDir, "result.json")));
    const matrix = await loadTestMatrixFile(matrixPath);
    assert.equal(matrix.project, "归档修复");
    const caseItem = matrix.cases.find((item) => item.id === "TC-ARCH-REPAIR");
    assert.ok(caseItem);
    assert.equal(caseItem.req, "REQ-ARCH");
    assert.equal(caseItem.executions.length, 1);
    assert.equal(caseItem.executions[0]?.runId, "run-fail");
    assert.equal(caseItem.executions[0]?.round, "第1轮");
    assert.equal(caseItem.executions[0]?.result, "BLOCKED");

    // Repair is idempotent when retried after success.
    const repairedAgain = await runCli([
      "workspace",
      "repair-archive",
      "--round-dir",
      workspace.roundDir,
      "--run-dir",
      runDir,
      "--json"
    ]);
    assert.equal(repairedAgain.code, 0, repairedAgain.stderr);
    const secondSummary = JSON.parse(repairedAgain.stdout) as {
      ok: boolean;
      addedCases: number;
      addedExecutions: number;
    };
    assert.equal(secondSummary.ok, true);
    assert.equal(secondSummary.addedCases, 0);
    assert.equal(secondSummary.addedExecutions, 0);
    const matrixAfter = await loadTestMatrixFile(matrixPath);
    assert.equal(
      matrixAfter.cases.find((item) => item.id === "TC-ARCH-REPAIR")?.executions.length,
      1
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("P5.3.3 workspace repair-archive reports missing evidence files and recovers once restored", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "autoqa-p533-repair-evidence-"));
  try {
    const reportsRoot = path.join(root, "reports");
    const workspace = await initWorkspace(reportsRoot, "证据补齐", "导出");
    const runDir = path.join(root, "runs", "证据补齐", "run-evidence");
    const evidencePath = path.join(root, "evidence", "shot.png");
    await writeRunResult(runDir, {
      runId: "run-evidence",
      caseId: "TC-EVIDENCE",
      title: "缺失证据用例",
      project: "证据补齐",
      status: "passed",
      startedAt: "2026-12-23T05:00:00.000Z",
      evidence: [{ id: "shot.png", kind: "screenshot", path: evidencePath }]
    });

    const failed = await runCli([
      "workspace",
      "repair-archive",
      "--round-dir",
      workspace.roundDir,
      "--run-dir",
      runDir,
      "--json"
    ]);
    assert.equal(failed.code, 1);
    const failure = JSON.parse(failed.stdout) as {
      ok: boolean;
      runId: string;
      error: string;
      missingFiles: string[];
      retryHint: string;
    };
    assert.equal(failure.ok, false);
    assert.equal(failure.runId, "run-evidence");
    assert.equal(failure.missingFiles.includes(path.resolve(evidencePath)), true);
    assert.match(failure.error, /Run archive failed/);
    assert.match(failure.retryHint, /autoqa workspace repair-archive/);
    const matrixPath = path.join(reportsRoot, "证据补齐", "test-matrix.json");
    assert.equal(await pathExists(matrixPath), false);

    await mkdir(path.dirname(evidencePath), { recursive: true });
    await writeFile(evidencePath, "restored-png-bytes", "utf8");
    const recovered = await runCli([
      "workspace",
      "repair-archive",
      "--round-dir",
      workspace.roundDir,
      "--run-dir",
      runDir,
      "--json"
    ]);
    assert.equal(recovered.code, 0, recovered.stderr);
    const summary = JSON.parse(recovered.stdout) as {
      ok: boolean;
      archiveDir: string;
      manifestPath: string;
      addedExecutions: number;
    };
    assert.equal(summary.ok, true);
    assert.equal(summary.addedExecutions, 1);
    assert.equal(
      await pathExists(path.join(summary.archiveDir, "shot.png")),
      true,
      "evidence file must be archived into 证据/<runId>/"
    );
    const manifest = JSON.parse(await readFile(summary.manifestPath, "utf8")) as {
      files: Array<{ name: string; bytes: number; sha256: string }>;
    };
    const shot = manifest.files.find((file) => file.name === "shot.png");
    assert.ok(shot);
    assert.equal(shot.bytes, Buffer.byteLength("restored-png-bytes"));
    assert.equal(
      shot.sha256,
      createHash("sha256").update("restored-png-bytes").digest("hex")
    );
    const matrix = await loadTestMatrixFile(matrixPath);
    const caseItem = matrix.cases.find((item) => item.id === "TC-EVIDENCE");
    assert.ok(caseItem);
    assert.equal(caseItem.executions.length, 1);
    assert.equal(caseItem.executions[0]?.runId, "run-evidence");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
