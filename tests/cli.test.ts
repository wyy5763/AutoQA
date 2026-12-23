import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AUTOQA_EGO_PATH: path.join(os.tmpdir(), "autoqa-definitely-missing-ego.exe")
  };
  delete env.AUTOQA_MISSING_SECRET_XYZ;
  return env;
}

test("CLI blocks caution cases before launching the Ego runtime and persists the blocked run", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-cli-risk-"));
  try {
    const casePath = path.join(workDir, "caution.json");
    await writeFile(
      casePath,
      JSON.stringify({
        id: "CLI-CAUTION",
        title: "Caution case blocked",
        project: "cli-demo",
        environment: "test",
        priority: "P1",
        risk: "caution",
        steps: [{ id: "S1", action: "goto", value: "https://example.test/" }],
        assertions: [{ type: "url", expected: "example.test" }]
      }),
      "utf8"
    );
    const resultsDir = path.join(workDir, "runs");
    const result = await runCli(
      ["run", casePath, "--results-dir", resultsDir, "--run-id", "run-risk-1", "--batch-id", "batch-A"],
      baseEnv()
    );
    assert.equal(result.code, 1);
    assert.match(result.stdout, /Status: blocked/);
    assert.match(result.stdout, /Risk: caution \(blocked\)/);
    assert.match(result.stdout, /Diagnosis: \[policy_blocked\]/);
    assert.match(result.stdout, /Saved run:/);
    assert.doesNotMatch(result.stderr, /Failed to launch Ego|Ego bridge|Timed out waiting for the Ego bridge/i);

    const resultPath = path.join(resultsDir, "cli-demo", "run-risk-1", "result.json");
    const persisted = JSON.parse(await readFile(resultPath, "utf8")) as {
      schemaVersion: string;
      runId: string;
      batchId?: string;
      summary: { status: string; batchId?: string; diagnosisCategory?: string };
      result: { status: string; runId?: string; events?: unknown[] };
    };
    assert.equal(persisted.schemaVersion, "autoqa.run.v1");
    assert.equal(persisted.runId, "run-risk-1");
    assert.equal(persisted.batchId, "batch-A");
    assert.equal(persisted.summary.status, "blocked");
    assert.equal(persisted.summary.batchId, "batch-A");
    assert.equal(persisted.summary.diagnosisCategory, "policy_blocked");
    assert.equal(persisted.result.status, "blocked");
    assert.equal(persisted.result.runId, "run-risk-1");
    assert.deepEqual(persisted.result.events, []);

    const history = await readFile(path.join(resultsDir, "cli-demo", "history.jsonl"), "utf8");
    const lines = history.trim().split(/\r?\n/);
    assert.equal(lines.length, 1);
    assert.equal((JSON.parse(lines[0] ?? "{}") as { runId?: string }).runId, "run-risk-1");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("CLI blocks missing secrets before launching the Ego runtime", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-cli-secret-"));
  try {
    const casePath = path.join(workDir, "missing-secret.json");
    await writeFile(
      casePath,
      JSON.stringify({
        id: "CLI-SECRET",
        title: "Missing secret blocked",
        project: "cli-demo",
        environment: "test",
        priority: "P1",
        risk: "safe",
        steps: [
          { id: "S1", action: "goto", value: "https://example.test/" },
          { id: "S2", action: "fill", target: "css=#password", value: "${AUTOQA_MISSING_SECRET_XYZ}" }
        ],
        assertions: [{ type: "url", expected: "example.test" }]
      }),
      "utf8"
    );
    const resultsDir = path.join(workDir, "runs");
    const result = await runCli(
      ["run", casePath, "--results-dir", resultsDir, "--run-id", "run-secret-1"],
      baseEnv()
    );
    assert.equal(result.code, 1);
    assert.match(result.stdout, /Status: blocked/);
    assert.match(result.stdout, /Missing environment variable/);
    assert.match(result.stdout, /Diagnosis: \[missing_secret\]/);
    assert.doesNotMatch(result.stderr, /Failed to launch Ego|Ego bridge|Timed out waiting for the Ego bridge/i);
    const resultPath = path.join(resultsDir, "cli-demo", "run-secret-1", "result.json");
    const persisted = JSON.parse(await readFile(resultPath, "utf8")) as {
      summary: { status: string; diagnosisCategory?: string };
    };
    assert.equal(persisted.summary.status, "blocked");
    assert.equal(persisted.summary.diagnosisCategory, "missing_secret");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("CLI validate rejects non-idempotent retries and accepts valid cases", async () => {  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-cli-validate-"));
  try {
    const invalidPath = path.join(workDir, "retry-click.json");
    await writeFile(
      invalidPath,
      JSON.stringify({
        id: "CLI-RETRY",
        title: "Unsafe retry",
        project: "cli-demo",
        environment: "test",
        priority: "P1",
        risk: "safe",
        steps: [
          { id: "S1", action: "goto", value: "/" },
          { id: "S2", action: "click", target: "css=#submit", retry: { maxAttempts: 2, delayMs: 10 } }
        ],
        assertions: [{ type: "url", expected: "/" }]
      }),
      "utf8"
    );
    const invalid = await runCli(["validate", invalidPath, "--json"], baseEnv());
    assert.equal(invalid.code, 1);
    const parsedInvalid = JSON.parse(invalid.stdout) as { valid: boolean; errors: string[] };
    assert.equal(parsedInvalid.valid, false);
    assert.ok(parsedInvalid.errors.some((message) => message.includes("retry.idempotent=true")));

    const valid = await runCli(
      ["validate", path.join(PROJECT_ROOT, "examples", "p1-smoke", "case.json"), "--json"],
      baseEnv()
    );
    assert.equal(valid.code, 0);
    const parsedValid = JSON.parse(valid.stdout) as { valid: boolean; id: string };
    assert.equal(parsedValid.valid, true);
    assert.equal(parsedValid.id, "P1-SMOKE-001");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("CLI report renders an HTML report from a persisted run and events.json", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-cli-report-"));
  try {
    const runDir = path.join(workDir, "run-report-1");
    await mkdir(runDir, { recursive: true });
    const result = {
      runId: "run-report-1",
      caseId: "CLI-REPORT",
      title: "报告生成测试",
      project: "cli-demo",
      environment: "test",
      status: "failed",
      startedAt: "2026-01-02T03:04:00.000Z",
      finishedAt: "2026-01-02T03:04:01.000Z",
      durationMs: 1000,
      steps: [
        {
          stepId: "S1",
          status: "failed",
          startedAt: "2026-01-02T03:04:00.000Z",
          finishedAt: "2026-01-02T03:04:01.000Z",
          durationMs: 1000,
          pageLabel: "p1",
          message: "boom"
        }
      ],
      assertions: [],
      evidence: [],
      diagnosis: {
        category: "page_error",
        summary: "JavaScript page error: boom",
        failedStepId: "S1",
        primaryEventId: "evt-1",
        relatedEventIds: ["evt-1"],
        indicators: ["page_error"],
        confidence: "high"
      }
    };
    await writeFile(
      path.join(runDir, "result.json"),
      JSON.stringify({
        schemaVersion: "autoqa.run.v1",
        runId: "run-report-1",
        batchId: "batch-R",
        savedAt: "2026-01-02T03:04:02.000Z",
        summary: { runId: "run-report-1", status: "failed" },
        result
      }),
      "utf8"
    );
    await writeFile(
      path.join(runDir, "events.json"),
      JSON.stringify({
        schemaVersion: "autoqa.run.v1",
        runId: "run-report-1",
        caseId: "CLI-REPORT",
        savedAt: "2026-01-02T03:04:02.000Z",
        events: [
          {
            id: "evt-1",
            runId: "run-report-1",
            caseId: "CLI-REPORT",
            stepId: "S1",
            type: "page.error",
            timestamp: "2026-01-02T03:04:00.500Z",
            message: "Error: boom",
            metadata: { pageLabel: "p1" }
          }
        ]
      }),
      "utf8"
    );

    const generated = await runCli(["report", runDir], baseEnv());
    assert.equal(generated.code, 0, generated.stderr);
    assert.match(generated.stdout, /Report: .*report\.html/);
    assert.match(generated.stdout, /Case: CLI-REPORT/);
    assert.match(generated.stdout, /Status: failed/);
    assert.match(generated.stdout, /Diagnosis: \[page_error\]/);

    const html = await readFile(path.join(runDir, "report.html"), "utf8");
    assert.ok(html.includes("CLI-REPORT"));
    assert.ok(html.includes("batch-R"));
    assert.ok(html.includes("失败诊断"));
    assert.ok(html.includes("page_error"));
    assert.ok(html.includes("evt-1"));
    assert.ok(html.includes("Error: boom"));

    const customOut = path.join(workDir, "custom", "index.html");
    const custom = await runCli(["report", path.join(runDir, "result.json"), "--out", customOut], baseEnv());
    assert.equal(custom.code, 0, custom.stderr);
    assert.ok((await readFile(customOut, "utf8")).includes("CLI-REPORT"));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
