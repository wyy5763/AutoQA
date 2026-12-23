import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ExecutionRecordStore,
  P531_XISI_BASELINE,
  RealAuditDataMissingError,
  analyzeCoverageGap,
  auditExecutionHistory,
  buildMappingAccuracyReport,
  collectMappingSamples,
  generateMappingSampleFile,
  listExecutionRecords,
  loadExecutionRecordsFromRunsDir,
  loadMappingAnnotationsFile,
  migrateExecutionHistory,
  parseMappingAnnotationLabel,
  recordSampleAnnotation,
  renderCoverageGapHtml,
  renderCoverageGapMarkdown,
  renderExecutionIntegrityMarkdown,
  renderExecutionMigrationMarkdown,
  renderMappingAccuracyMarkdown,
  renderMappingSampleChecklistMarkdown,
  renderRealProjectAuditMarkdown,
  resolveRealAuditReportDir,
  runRealProjectAudit,
  sampleMappingRelations,
  saveExecutionRecords,
  scanExecutionRecords,
  writeFileExclusiveAtomic
} from "../src/coverage/index.js";
import type {
  CoverageCase,
  CoverageMappingInput,
  CoverageRequirement,
  FeatureMapInput,
  TestExecutionRecord
} from "../src/coverage/index.js";

const COVERAGE_MODULE_URL = new URL("../src/coverage/index.js", import.meta.url).href;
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

function runCli(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<ChildOutcome> {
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

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

function makeRecord(overrides: Partial<TestExecutionRecord> = {}): TestExecutionRecord {
  return {
    runId: "20261220-TC-001-aaa",
    caseId: "TC-001",
    featureIds: ["PF-001"],
    status: "passed",
    startedAt: "2026-12-20T10:00:00Z",
    finishedAt: "2026-12-20T10:00:05Z",
    durationMs: 5000,
    engine: "ego",
    source: "autoqa",
    evidence: [],
    project: "proj",
    ...overrides
  };
}

interface ChildOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runSaveChild(payload: {
  storeDir: string;
  record: TestExecutionRecord;
}): Promise<ChildOutcome> {
  return new Promise((resolve, reject) => {
    const script = `
const payload = JSON.parse(process.env.AUTOQA_SAVE_PAYLOAD ?? "{}");
const { ExecutionRecordStore } = await import(payload.moduleUrl);
const store = new ExecutionRecordStore(payload.storeDir);
try {
  const saved = await store.save(payload.record);
  console.log(JSON.stringify({ ok: true, recordPath: saved.recordPath }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 3;
}
`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: {
        ...process.env,
        AUTOQA_SAVE_PAYLOAD: JSON.stringify({
          moduleUrl: COVERAGE_MODULE_URL,
          storeDir: payload.storeDir,
          record: payload.record
        })
      }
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

function parseChildResult(outcome: ChildOutcome): { ok: boolean; recordPath?: string; message?: string } {
  const line = outcome.stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
  try {
    return JSON.parse(line) as { ok: boolean; recordPath?: string; message?: string };
  } catch {
    return { ok: false, message: `unparseable child output: ${outcome.stdout} ${outcome.stderr}` };
  }
}

async function listFilesRecursive(directory: string): Promise<string[]> {
  const result: string[] = [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...(await listFilesRecursive(fullPath)));
    else result.push(fullPath);
  }
  return result;
}

test("P5.3.2-01 run store saves atomically and keeps idempotent/conflict semantics", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-store-"));
  try {
    const storeDir = path.join(workDir, "records");
    const record = makeRecord();
    const store = new ExecutionRecordStore(storeDir, () => new Date("2026-12-20T00:00:00.000Z"));
    const saved = await store.save(record);
    assert.ok(
      saved.recordPath.endsWith(
        path.join("proj", record.runId, "execution-record.json")
      )
    );
    const originalText = await readFile(saved.recordPath, "utf8");
    const persisted = JSON.parse(originalText) as {
      schemaVersion: string;
      savedAt: string;
      record: TestExecutionRecord;
    };
    assert.equal(persisted.schemaVersion, "autoqa.execution-record.v1");
    assert.equal(persisted.savedAt, "2026-12-20T00:00:00.000Z");
    assert.equal(persisted.record.runId, record.runId);

    // Idempotent re-save returns existing file without rewriting savedAt.
    const identical = await store.save({ ...record });
    assert.equal(identical.recordPath, saved.recordPath);
    assert.equal(await readFile(saved.recordPath, "utf8"), originalText);

    // Different content for the same runId must be rejected.
    await assert.rejects(
      () => store.save({ ...record, status: "failed", failureReason: "changed" }),
      /Duplicate execution runId "20261220-TC-001-aaa": refusing to overwrite/
    );
    assert.equal(await readFile(saved.recordPath, "utf8"), originalText);

    // Other runIds save independently and can be filtered.
    const second = makeRecord({
      runId: "20261221-TC-002-bbb",
      caseId: "TC-002",
      status: "failed"
    });
    const batch = await saveExecutionRecords([second], storeDir);
    assert.equal(batch.saved.length, 1);
    assert.deepEqual(
      (await listExecutionRecords(storeDir)).map((item) => item.runId),
      [record.runId, second.runId]
    );
    // Atomic writes must not leave temp files behind.
    const files = await listFilesRecursive(storeDir);
    assert.equal(
      files.some((file) => file.endsWith(".tmp")),
      false,
      `unexpected temp files: ${files.join(", ")}`
    );
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("P5.3.2-01 concurrent processes saving the same runId never overwrite history", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-concurrent-"));
  try {
    const storeDir = path.join(workDir, "records");
    const record = makeRecord({ runId: "concurrent-same-1" });

    // Same runId, identical content: every process succeeds, one record on disk.
    const sameOutcomes = await Promise.all(
      Array.from({ length: 6 }, () => runSaveChild({ storeDir, record: { ...record } }))
    );
    assert.equal(
      sameOutcomes.every((outcome) => outcome.code === 0 && parseChildResult(outcome).ok),
      true,
      JSON.stringify(sameOutcomes, null, 2)
    );
    const sameFiles = (await listFilesRecursive(storeDir)).filter((file) =>
      file.endsWith("execution-record.json")
    );
    assert.equal(sameFiles.length, 1);
    const samePersisted = JSON.parse(await readFile(sameFiles[0]!, "utf8")) as {
      schemaVersion: string;
      record: TestExecutionRecord;
    };
    assert.equal(samePersisted.schemaVersion, "autoqa.execution-record.v1");
    assert.equal(samePersisted.record.runId, record.runId);
    assert.equal(samePersisted.record.status, "passed");

    // Same runId, different content: exactly one wins, all others are rejected.
    const raceStoreDir = path.join(workDir, "race");
    const statuses = ["passed", "failed", "error", "skipped", "failed", "passed"] as const;
    const raceOutcomes = await Promise.all(
      statuses.map((status, index) =>
        runSaveChild({
          storeDir: raceStoreDir,
          record: makeRecord({
            runId: "concurrent-race-1",
            status,
            caseId: `TC-${index}`,
            failureReason: `writer-${index}`
          })
        })
      )
    );
    const raceResults = raceOutcomes.map((outcome) => ({
      outcome,
      parsed: parseChildResult(outcome)
    }));
    const winners = raceResults.filter((item) => item.parsed.ok);
    const losers = raceResults.filter((item) => !item.parsed.ok);
    assert.equal(winners.length, 1, JSON.stringify(raceResults, null, 2));
    assert.equal(losers.length, statuses.length - 1);
    for (const loser of losers) {
      assert.equal(loser.outcome.code, 3);
      assert.match(
        loser.parsed.message ?? "",
        /Duplicate execution runId "concurrent-race-1": refusing to overwrite/
      );
    }
    const raceFiles = (await listFilesRecursive(raceStoreDir)).filter((file) =>
      file.endsWith("execution-record.json")
    );
    assert.equal(raceFiles.length, 1);
    assert.equal(raceFiles.some((file) => file.endsWith(".tmp")), false);
    const winnerRecord = JSON.parse(await readFile(raceFiles[0]!, "utf8")) as {
      record: TestExecutionRecord;
    };
    assert.equal(winnerRecord.record.runId, "concurrent-race-1");
    const winnerIndex = statuses.indexOf(winnerRecord.record.status as (typeof statuses)[number]);
    assert.ok(winnerIndex >= 0);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("P5.3.2-01 concurrent processes saving different runIds never cross-contaminate", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-distinct-"));
  try {
    const storeDir = path.join(workDir, "records");
    const count = 6;
    const outcomes = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        runSaveChild({
          storeDir,
          record: makeRecord({
            runId: `distinct-run-${index}`,
            caseId: `TC-${index}`,
            status: index % 2 === 0 ? "passed" : "failed",
            ...(index % 2 === 0 ? {} : { failureReason: `failure-${index}` })
          })
        })
      )
    );
    assert.equal(
      outcomes.every((outcome) => outcome.code === 0 && parseChildResult(outcome).ok),
      true,
      JSON.stringify(outcomes, null, 2)
    );
    const files = (await listFilesRecursive(storeDir)).filter((file) =>
      file.endsWith("execution-record.json")
    );
    assert.equal(files.length, count);
    const records = await listExecutionRecords(storeDir);
    assert.equal(records.length, count);
    for (let index = 0; index < count; index += 1) {
      const found = records.find((item) => item.runId === `distinct-run-${index}`);
      assert.ok(found, `missing run distinct-run-${index}`);
      assert.equal(found?.caseId, `TC-${index}`);
      assert.equal(found?.status, index % 2 === 0 ? "passed" : "failed");
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("P5.3.2-01 interrupted atomic write leaves no partial record and recovers cleanly", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-interrupt-"));
  try {
    const directory = path.join(workDir, "atomic");
    await mkdir(directory, { recursive: true });
    const recordPath = path.join(directory, "execution-record.json");

    // Simulated interruption during temp-file write: partial temp is cleaned up,
    // the final record path is never created.
    await assert.rejects(
      () =>
        writeFileExclusiveAtomic(recordPath, "{\"partial\":", {
          writeTemp: async (tempPath) => {
            await writeFile(tempPath, "{\"partial\":", "utf8");
            throw new Error("simulated disk interruption");
          }
        }),
      /simulated disk interruption/
    );
    assert.equal(await pathExists(recordPath), false);
    assert.deepEqual(await readdir(directory), []);

    // Simulated publish failure: temp is cleaned up, no destination file.
    await assert.rejects(
      () =>
        writeFileExclusiveAtomic(recordPath, "{\"complete\":true}", {
          link: async () => {
            const error = new Error("simulated link failure") as NodeJS.ErrnoException;
            error.code = "ENOSPC";
            throw error;
          }
        }),
      /simulated link failure/
    );
    assert.equal(await pathExists(recordPath), false);
    assert.deepEqual(await readdir(directory), []);

    // Existing destination is reported as "exists" without being overwritten.
    await writeFile(recordPath, "{\"existing\":true}", "utf8");
    const outcome = await writeFileExclusiveAtomic(recordPath, "{\"replacement\":true}");
    assert.equal(outcome, "exists");
    assert.equal(await readFile(recordPath, "utf8"), "{\"existing\":true}");

    // Store-level recovery: a failed save (run directory path blocked by a file)
    // leaves no record, and the same save succeeds after the obstacle is removed.
    const storeDir = path.join(workDir, "store");
    const store = new ExecutionRecordStore(storeDir);
    const record = makeRecord({ runId: "recover-run-1" });
    await mkdir(path.join(storeDir, "proj"), { recursive: true });
    const blockedDirectory = path.join(storeDir, "proj", "recover-run-1");
    await writeFile(blockedDirectory, "blocking file", "utf8");
    await assert.rejects(() => store.save(record));
    assert.deepEqual(await scanExecutionRecords(storeDir).then((scan) => scan.records), []);
    await rm(blockedDirectory);
    const saved = await store.save(record);
    assert.equal(saved.runId, "recover-run-1");
    assert.equal((await listExecutionRecords(storeDir)).length, 1);
    assert.equal((await readdir(directory)).some((name) => name.endsWith(".tmp")), false);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("P5.3.2-01 corrupt and unsupported existing records fail with explicit diagnostics", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-corrupt-"));
  try {
    const storeDir = path.join(workDir, "records");
    const store = new ExecutionRecordStore(storeDir);
    const record = makeRecord({ runId: "corrupt-run-1" });
    const recordPath = path.join(storeDir, "proj", record.runId, "execution-record.json");
    await mkdir(path.dirname(recordPath), { recursive: true });

    // Corrupt JSON: save rejects explicitly, file stays untouched, scan reports it.
    await writeFile(recordPath, "{ invalid json", "utf8");
    await assert.rejects(
      () => store.save(record),
      /Existing execution record at .*corrupt-run-1.* is corrupt: invalid JSON/
    );
    assert.equal(await readFile(recordPath, "utf8"), "{ invalid json");
    const corruptScan = await scanExecutionRecords(storeDir);
    assert.equal(corruptScan.records.length, 0);
    assert.equal(corruptScan.issues.some((issue) => issue.code === "invalid-json"), true);
    await assert.rejects(
      () => listExecutionRecords(storeDir),
      /contains 1 corrupt or unsupported record/
    );

    // Unsupported schema version is reported as such, not silently overwritten.
    await writeFile(
      recordPath,
      JSON.stringify({
        schemaVersion: "autoqa.execution-record.v0",
        savedAt: "2026-12-20T00:00:00.000Z",
        record
      }),
      "utf8"
    );
    await assert.rejects(
      () => store.save(record),
      /unsupported schemaVersion "autoqa.execution-record.v0"/
    );
    const schemaScan = await scanExecutionRecords(storeDir);
    assert.equal(schemaScan.issues.some((issue) => issue.code === "unsupported-schema"), true);

    // Invalid record payload is reported explicitly.
    await writeFile(
      recordPath,
      JSON.stringify({
        schemaVersion: "autoqa.execution-record.v1",
        savedAt: "2026-12-20T00:00:00.000Z",
        record: { runId: "corrupt-run-1", caseId: "" }
      }),
      "utf8"
    );
    await assert.rejects(
      () => store.save(record),
      /is corrupt: invalid execution record payload/
    );
    const payloadScan = await scanExecutionRecords(storeDir);
    assert.equal(payloadScan.issues.some((issue) => issue.code === "invalid-record"), true);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("P5.3.2-01 duplicate runId history loading keeps both records with diagnostics", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-dup-"));
  try {
    const runsDir = path.join(workDir, "runs");
    const makeResult = (caseId: string, startedAt: string) => ({
      caseId,
      title: "重复历史用例",
      project: "proj",
      status: "passed",
      startedAt,
      finishedAt: startedAt,
      durationMs: 0,
      steps: [],
      assertions: [],
      evidence: []
    });
    for (const [project, caseId, startedAt, runId] of [
      ["proj", "TC-001", "2026-12-20T10:00:00.000Z", "dup-run-1"],
      ["other", "TC-002", "2026-12-20T11:00:00.000Z", "dup-run-1"]
    ] as const) {
      const runDir = path.join(runsDir, project, runId);
      await mkdir(runDir, { recursive: true });
      await writeFile(
        path.join(runDir, "result.json"),
        JSON.stringify({ runId, result: makeResult(caseId, startedAt) }),
        "utf8"
      );
    }
    const loaded = await loadExecutionRecordsFromRunsDir(runsDir);
    assert.equal(loaded.records.length, 2, "duplicate runIds must not be dropped");
    assert.equal(loaded.records.every((item) => item.runId === "dup-run-1"), true);
    assert.equal(
      loaded.warnings.some((item) => item.includes("duplicate runId dup-run-1")),
      true
    );
    assert.equal(
      loaded.diagnostics.filter((item) => item.code === "duplicate-run-id").length,
      2,
      "both colliding files are surfaced as structured diagnostics"
    );

    // The same duplicates scanned from a store are preserved and reported.
    const storeDir = path.join(workDir, "store");
    const store = new ExecutionRecordStore(storeDir);
    await store.save(makeRecord({ runId: "dup-run-1", caseId: "TC-001", project: "proj" }));
    await store.save(makeRecord({ runId: "dup-run-1", caseId: "TC-002", project: "other" }));
    const scan = await scanExecutionRecords(storeDir);
    assert.equal(scan.records.length, 2);
    assert.deepEqual(scan.duplicateRunIds, ["dup-run-1"]);
    assert.equal(
      scan.issues.filter((issue) => issue.code === "duplicate-run-id").length,
      2
    );
    // Duplicates stay visible through list() as well (not silently deduplicated).
    assert.equal((await listExecutionRecords(storeDir)).length, 2);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

function auditInputs(options: {
  extraUnmapped?: boolean;
  confirmedMapping?: boolean;
  execution?: boolean;
} = {}): {
  project: string;
  featureMap: FeatureMapInput;
  requirements: CoverageRequirement[];
  cases: CoverageCase[];
  mappings: CoverageMappingInput[];
  executionRecords: TestExecutionRecord[];
} {
  const project = "审计项目";
  const features = [{ id: "F1", label: "用户登录", type: "menu", route: "/login" }];
  const requirements: CoverageRequirement[] = [
    { id: "R1", title: "用户登录", source: "PRD §1", cases: ["TC-1"] }
  ];
  const cases: CoverageCase[] = [
    { id: "TC-1", title: "用户登录用例", priority: "P0", req: "R1" }
  ];
  if (options.extraUnmapped) {
    features.push({ id: "F2", label: "数据导出", type: "button", route: "/report" });
    requirements.push({ id: "R2", title: "数据导出", source: "PRD §2", cases: ["TC-2"] });
    cases.push({ id: "TC-2", title: "数据导出用例", priority: "P1", req: "R2" });
  }
  const mappings: CoverageMappingInput[] = [];
  if (options.confirmedMapping !== false) {
    mappings.push({
      featureId: "F1",
      caseId: "TC-1",
      mappingType: "manual",
      mappingConfidence: 1,
      source: "user",
      reviewStatus: "confirmed",
      confirmedBy: "qa",
      confirmedAt: "2026-12-20T00:00:00Z",
      mappingEvidence: [{ type: "manual", description: "人工确认 F1 与 TC-1" }]
    });
  }
  const executionRecords: TestExecutionRecord[] = [];
  if (options.execution !== false) {
    executionRecords.push(
      makeRecord({
        runId: "audit-run-1",
        caseId: "TC-1",
        featureIds: ["F1"],
        status: "passed",
        startedAt: "2025-06-01T10:00:00Z",
        finishedAt: "2025-06-01T10:00:05Z",
        durationMs: 5000,
        project
      })
    );
  }
  return {
    project,
    featureMap: { project, env: "test", features },
    requirements,
    cases,
    mappings,
    executionRecords
  };
}

function samplingCoverage(): {
  project: string;
  featureMap: FeatureMapInput;
  requirements: CoverageRequirement[];
  cases: CoverageCase[];
  mappings: CoverageMappingInput[];
  executionRecords: TestExecutionRecord[];
} {
  const project = "抽样项目";
  const featureMap: FeatureMapInput = {
    project,
    env: "test",
    features: [
      { id: "F1", label: "用户管理", type: "menu", route: "/admin/users" },
      { id: "F2", label: "数据导出", type: "button", route: "/admin/report" },
      { id: "F3", label: "批量审批", type: "button", route: "/admin/batch" }
    ]
  };
  const requirements: CoverageRequirement[] = [
    { id: "R1", title: "用户管理", source: "PRD §1", cases: ["TC-1", "TC-3"] },
    { id: "R2", title: "数据导出", source: "PRD §2", cases: ["TC-2"] },
    { id: "R3", title: "批量审批", source: "PRD §3", cases: [] }
  ];
  const cases: CoverageCase[] = [
    {
      id: "TC-1",
      title: "用户管理列表查询",
      priority: "P0",
      req: "R1",
      lastResult: "PASS",
      lastExecuted: "2026-11-01T10:00:00Z",
      executions: [{ round: "第1轮", date: "2026-11-01T10:00:00Z", result: "PASS", note: "ok" }]
    },
    {
      id: "TC-2",
      title: "数据导出确认",
      priority: "P1",
      req: "R2",
      lastResult: "PASS",
      lastExecuted: "2026-11-02T10:00:00Z"
    },
    {
      id: "TC-3",
      title: "批量审批提交",
      priority: "P1",
      req: "R1",
      lastResult: "FAIL",
      lastExecuted: "2026-11-03T10:00:00Z",
      executions: [{ round: "第1轮", date: "2026-11-03T10:00:00Z", result: "FAIL", note: "提交失败" }]
    }
  ];
  const mappings: CoverageMappingInput[] = [
    {
      featureId: "F1",
      caseId: "TC-1",
      mappingType: "manual",
      mappingConfidence: 1,
      source: "user",
      reviewStatus: "confirmed",
      confirmedBy: "qa",
      confirmedAt: "2026-12-01T00:00:00Z",
      mappingEvidence: [{ type: "manual", description: "人工确认 F1→TC-1" }]
    },
    {
      featureId: "F3",
      caseId: "TC-3",
      mappingType: "text-similarity",
      mappingConfidence: 0.8,
      source: "system",
      reviewStatus: "pending",
      mappingEvidence: [{ type: "text-similarity", description: "相似度 0.8" }]
    }
  ];
  const executionRecords: TestExecutionRecord[] = [
    makeRecord({
      runId: "sample-run-1",
      caseId: "TC-1",
      featureIds: ["F1"],
      status: "passed",
      startedAt: "2026-11-05T10:00:00Z",
      finishedAt: "2026-11-05T10:00:03Z",
      durationMs: 3000,
      project
    })
  ];
  return { project, featureMap, requirements, cases, mappings, executionRecords };
}

test("P5.3.2-04 audit report exposes metrics, details, evidence, anomalies and four-state conclusion", () => {
  const fixedNow = (): Date => new Date("2026-12-23T00:00:00Z");
  const input = auditInputs();
  const report = analyzeCoverageGap({
    featureMap: input.featureMap,
    requirements: input.requirements,
    cases: input.cases,
    options: {
      project: input.project,
      featureMapPath: "page-baseline.json",
      requirementsPath: "test-matrix.json",
      casePaths: ["cases.json"],
      mappings: input.mappings,
      executionRecords: input.executionRecords,
      now: fixedNow
    }
  });
  const audit = report.audit;
  assert.equal(audit.overview.project, "审计项目");
  assert.equal(audit.overview.featureCount, 1);
  assert.equal(audit.overview.requirementCount, 1);
  assert.equal(audit.overview.caseCount, 1);
  assert.match(audit.overview.dataVersion, /^sha256:[0-9a-f]{16}$/);
  assert.equal(
    audit.overview.dataSources.some(
      (source) => source.role === "featureMap" && source.path === "page-baseline.json"
    ),
    true
  );
  assert.equal(audit.metrics.length, 5);
  assert.deepEqual(
    audit.metrics.map((metric) => metric.key),
    [
      "mappingCoverage",
      "executionCoverage",
      "featurePassCoverage",
      "executedCasePassRate",
      "caseExecutionCoverage"
    ]
  );
  for (const metric of audit.metrics) {
    assert.equal(metric.integrityStatus, "valid");
    assert.ok(metric.formula.length > 0);
    assert.ok(metric.denominatorKey.length > 0);
  }
  const mappingMetric = audit.metrics[0];
  assert.ok(mappingMetric);
  assert.equal(mappingMetric.numerator, report.summary.totals.mappedFeatures);
  assert.equal(mappingMetric.denominator, report.summary.totals.totalFeatures);
  assert.equal(mappingMetric.value, report.summary.mappingCoverage);
  assert.equal(audit.integrityStatus.valid, true);
  assert.equal(audit.integrityStatus.formalStatsEligible, true);
  assert.equal(audit.details.coveredFeatures.some((feature) => feature.id === "F1"), true);
  assert.equal(audit.details.uncoveredFeatures.length, 0);
  assert.equal(audit.details.coveredRequirements.some((item) => item.id === "R1"), true);
  assert.equal(audit.details.executedCases.some((item) => item.id === "TC-1"), true);
  const evidence = audit.mappingEvidence.find(
    (item) => item.sourceObjectId === "F1" && item.targetObjectId === "TC-1"
  );
  assert.ok(evidence);
  assert.equal(evidence.trustStatus, "trusted");
  assert.equal(evidence.manuallyConfirmed, true);
  assert.equal(evidence.method, "user");
  assert.equal(evidence.evidence.includes("人工确认 F1 与 TC-1"), true);
  assert.equal(audit.conclusion.status, "pass", audit.conclusion.reasons.join("; "));
  assert.equal(audit.conclusion.label, "通过");
  assert.equal(audit.conclusion.criteria.integrityValid, true);
  assert.equal(audit.conclusion.criteria.formalStatsEligible, true);
  assert.equal(audit.conclusion.criteria.confirmedMappings, 1);

  const markdown = renderCoverageGapMarkdown(report);
  for (const heading of [
    "## 审计结论",
    "## 项目概览",
    "## 覆盖率指标（审计口径）",
    "## 覆盖明细",
    "## 映射证据",
    "## 异常清单"
  ]) {
    assert.equal(markdown.includes(heading), true, `markdown missing ${heading}`);
  }
  const html = renderCoverageGapHtml(report);
  for (const heading of ["项目概览", "覆盖率指标（审计口径）", "覆盖明细", "映射证据", "异常清单"]) {
    assert.equal(html.includes(heading), true, `html missing ${heading}`);
  }

  const riskInput = auditInputs({ extraUnmapped: true });
  const riskReport = analyzeCoverageGap({
    featureMap: riskInput.featureMap,
    requirements: riskInput.requirements,
    cases: riskInput.cases,
    options: {
      project: riskInput.project,
      mappings: riskInput.mappings,
      executionRecords: riskInput.executionRecords,
      now: fixedNow
    }
  });
  assert.equal(riskReport.audit.conclusion.status, "risk");
  assert.equal(riskReport.audit.conclusion.label, "有风险");
  assert.ok(riskReport.audit.conclusion.reasons.length > 0);
  assert.equal(
    riskReport.audit.details.uncoveredFeatures.some((feature) => feature.id === "F2"),
    true
  );
  assert.equal(
    riskReport.audit.details.notExecutedCases.some((item) => item.id === "TC-2"),
    true
  );

  const insufficientInput = auditInputs({ confirmedMapping: false, execution: false });
  const insufficientReport = analyzeCoverageGap({
    featureMap: insufficientInput.featureMap,
    requirements: insufficientInput.requirements,
    cases: insufficientInput.cases,
    options: { project: insufficientInput.project, now: fixedNow }
  });
  assert.equal(insufficientReport.audit.conclusion.status, "insufficient");
  assert.equal(insufficientReport.audit.conclusion.label, "数据不足，无法判断");
  assert.ok(
    insufficientReport.audit.conclusion.reasons.some((reason) => reason.includes("无法判断")),
    insufficientReport.audit.conclusion.reasons.join("; ")
  );

  const failInput = auditInputs();
  const duplicateRecord = makeRecord({
    runId: "audit-duplicate-run",
    caseId: "TC-1",
    featureIds: ["F1"],
    status: "passed",
    startedAt: "2025-06-01T10:00:00Z",
    finishedAt: "2025-06-01T10:00:05Z",
    durationMs: 5000,
    project: failInput.project
  });
  const failReport = analyzeCoverageGap({
    featureMap: failInput.featureMap,
    requirements: failInput.requirements,
    cases: failInput.cases,
    options: {
      project: failInput.project,
      mappings: failInput.mappings,
      executionRecords: [duplicateRecord, { ...duplicateRecord, status: "failed" }],
      now: fixedNow
    }
  });
  assert.equal(failReport.audit.conclusion.status, "fail");
  assert.equal(failReport.audit.conclusion.label, "不通过");
  assert.ok(failReport.audit.conclusion.criteria.blockingIssueCount > 0);
  assert.equal(
    failReport.audit.anomalies.some(
      (anomaly) => anomaly.category === "duplicate-execution" && anomaly.code === "DUPLICATE_EXECUTION_RUN_ID"
    ),
    true
  );
});

test("P5.3.2-02 real audit resolves report dirs and refuses missing real data without fabricating results", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-realaudit-missing-"));
  try {
    assert.equal(
      resolveRealAuditReportDir({
        reportDir: "custom/reports",
        env: { AUTOQA_TESTER_BAK_REPORT: "env/reports" },
        cwd: workDir
      }),
      path.resolve(workDir, "custom/reports")
    );
    assert.equal(
      resolveRealAuditReportDir({
        env: { AUTOQA_TESTER_BAK_REPORT: "env-reports" },
        cwd: workDir
      }),
      path.resolve(workDir, "env-reports")
    );
    assert.equal(
      resolveRealAuditReportDir({
        env: { AUTOQA_REAL_AUDIT_REPORT: "env2-reports" },
        cwd: workDir
      }),
      path.resolve(workDir, "env2-reports")
    );
    assert.equal(
      resolveRealAuditReportDir({ env: {}, cwd: workDir }),
      path.resolve(workDir, "..", "tester-bak", "reports", "习思三期")
    );

    const emptyDir = path.join(workDir, "empty");
    await mkdir(emptyDir, { recursive: true });
    await assert.rejects(
      () => runRealProjectAudit({ reportDir: emptyDir }),
      (cause: unknown) => {
        assert.ok(cause instanceof RealAuditDataMissingError);
        assert.deepEqual([...cause.missing].sort(), ["page-baseline.json", "test-matrix.json"]);
        assert.match(cause.message, /Audit was NOT executed/);
        return true;
      }
    );
    const outPath = path.join(workDir, "audit.json");
    const cli = await runCli([
      "audit",
      "--report-dir",
      emptyDir,
      "--out",
      outPath,
      "--md",
      path.join(workDir, "audit.md"),
      "--coverage-out",
      path.join(workDir, "coverage")
    ]);
    assert.equal(cli.code, 2, cli.stderr);
    assert.match(cli.stderr, /NOT executed/);
    assert.equal(await pathExists(outPath), false);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("P5.3.2-02 real audit hashes real inputs, compares baseline without altering results and CLI writes reports", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-realaudit-"));
  try {
    const reportDir = path.join(workDir, "report");
    await mkdir(reportDir, { recursive: true });
    await writeFile(
      path.join(reportDir, "page-baseline.json"),
      JSON.stringify(
        {
          project: "临时真实项目",
          env: "test",
          features: [
            { id: "F-001", label: "用户管理", type: "menu", route: "/admin/users" },
            { id: "F-002", label: "数据导出", type: "button", route: "/admin/report" }
          ]
        },
        null,
        2
      ),
      "utf8"
    );
    await writeFile(
      path.join(reportDir, "test-matrix.json"),
      JSON.stringify(
        {
          project: "临时真实项目",
          env: "test",
          schemaVersion: 2,
          requirements: [
            { id: "R-001", title: "用户管理", source: "PRD", cases: ["TC-001"] },
            { id: "R-002", title: "数据导出", source: "PRD", cases: ["TC-002"] }
          ],
          cases: [
            {
              id: "TC-001",
              title: "用户管理列表查询",
              priority: "P0",
              req: "R-001",
              lastResult: "PASS",
              lastExecuted: "2026-11-01T10:00:00Z",
              executions: [
                { round: "第1轮", date: "2026-11-01T10:00:00Z", result: "PASS", note: "ok" }
              ]
            },
            {
              id: "TC-002",
              title: "数据导出下载",
              priority: "P1",
              req: "R-002",
              lastResult: "FAIL",
              lastExecuted: "2026-11-02T10:00:00Z",
              executions: [
                { round: "第1轮", date: "2026-11-02T10:00:00Z", result: "FAIL", note: "导出失败" }
              ]
            }
          ]
        },
        null,
        2
      ),
      "utf8"
    );
    await writeFile(
      path.join(reportDir, "coverage-gap.json"),
      JSON.stringify({ project: "临时真实项目", summary: { covered: 0, ambiguous: 0, gaps: 99 } }),
      "utf8"
    );
    const fixedNow = (): Date => new Date("2026-12-23T00:00:00Z");
    const withoutBaseline = await runRealProjectAudit({
      reportDir,
      baseline: null,
      now: fixedNow
    });
    const baseline = {
      name: "故意不一致基线",
      project: "临时真实项目",
      metrics: {
        featureCount: 99,
        requirementCount: 2,
        caseCount: 2,
        legacyExecutedCases: 2,
        legacyPassedCases: 1,
        legacyFailedCases: 1,
        legacyUnknownCases: 0,
        rawMappingCandidates: 0
      }
    };
    const withBaseline = await runRealProjectAudit({ reportDir, baseline, now: fixedNow });
    assert.equal(withBaseline.report.status, "completed");
    assert.equal(withBaseline.report.inputs.files.length, 3);
    for (const file of withBaseline.report.inputs.files) {
      assert.equal(file.sha256.length, 64);
      assert.ok(file.bytes > 0);
      assert.ok(file.modifiedAt.length > 0);
    }
    assert.match(withBaseline.report.dataVersion, /^sha256:/);
    assert.deepEqual(withBaseline.report.rawStats.metrics, withoutBaseline.report.rawStats.metrics);
    assert.deepEqual(
      withBaseline.report.trustedStats.metrics,
      withoutBaseline.report.trustedStats.metrics
    );
    assert.equal(withBaseline.report.inputs.counts.consideredFeatures, 2);
    assert.equal(withBaseline.report.inputs.counts.requirements, 2);
    assert.equal(withBaseline.report.inputs.counts.cases, 2);
    assert.equal(withBaseline.report.trustedStats.mappingSummary.confirmed, 0);
    assert.equal(withBaseline.report.trustedStats.summary.mappingCoverage, 0);
    assert.equal(withBaseline.report.trustedStats.conclusion.status, "insufficient");
    assert.ok(withBaseline.report.rawStats.mappingSummary.total > 0);
    const featureDiff = withBaseline.report.baselineComparison?.differences.find(
      (item) => item.key === "featureCount"
    );
    assert.ok(featureDiff);
    assert.equal(featureDiff.baseline, 99);
    assert.equal(featureDiff.actual, 2);
    assert.equal(featureDiff.delta, -97);
    assert.equal(withBaseline.report.baselineComparison?.matchesAll, false);
    assert.equal(withBaseline.report.acceptance.passed, true);
    assert.ok(
      withBaseline.report.acceptance.warnings.some((warning) => warning.includes("baseline mismatch"))
    );
    assert.ok(withBaseline.report.legacyReport);
    assert.equal(
      withBaseline.report.legacyReport.comparison.note.includes("不会回写"),
      true
    );
    assert.equal(
      withBaseline.report.legacyReport.comparison.newRawCovered,
      withBaseline.report.rawStats.summary.covered
    );
    assert.equal(
      withBaseline.report.legacyReport.comparison.coveredDelta,
      withBaseline.report.rawStats.summary.covered
    );
    if (withBaseline.report.rawStats.summary.covered !== 0) {
      assert.ok(
        withBaseline.report.acceptance.warnings.some((warning) =>
          warning.includes("legacy tester-bak report differs")
        )
      );
    }
    const auditMarkdown = renderRealProjectAuditMarkdown(withBaseline.report);
    assert.ok(auditMarkdown.includes("## 二、基线对比"));
    assert.ok(auditMarkdown.includes("临时真实项目"));
    assert.ok(auditMarkdown.includes("## 七、审计结论"));

    const baselinePath = path.join(workDir, "baseline.json");
    await writeFile(baselinePath, JSON.stringify(baseline, null, 2), "utf8");
    const outPath = path.join(workDir, "out", "audit.json");
    const mdPath = path.join(workDir, "out", "audit.md");
    const coverageOut = path.join(workDir, "out", "coverage");
    const cli = await runCli([
      "audit",
      "--report-dir",
      reportDir,
      "--baseline",
      baselinePath,
      "--out",
      outPath,
      "--md",
      mdPath,
      "--coverage-out",
      coverageOut,
      "--json"
    ]);
    assert.equal(cli.code, 0, cli.stderr);
    const parsed = JSON.parse(cli.stdout) as {
      status: string;
      baselineComparison: { matchesAll: boolean } | null;
      acceptance: { passed: boolean };
    };
    assert.equal(parsed.status, "completed");
    assert.equal(parsed.baselineComparison?.matchesAll, false);
    assert.equal(parsed.acceptance.passed, true);
    for (const file of [
      outPath,
      mdPath,
      path.join(coverageOut, "trusted-coverage-gap.json"),
      path.join(coverageOut, "trusted-coverage-gap.md"),
      path.join(coverageOut, "trusted-coverage-gap.html"),
      path.join(coverageOut, "raw-coverage-gap.json"),
      path.join(coverageOut, "raw-coverage-gap.md"),
      path.join(coverageOut, "raw-coverage-gap.html")
    ]) {
      assert.equal(await pathExists(file), true, `missing ${file}`);
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test(
  "P5.3.2-02 real 习思三期 audit reproduces the P5.3.1 baseline and flags legacy-report counting differences",
  { skip: REAL_AUDIT_MISSING },
  async () => {
    const result = await runRealProjectAudit({
      reportDir: REAL_REPORT_DIR,
      baseline: P531_XISI_BASELINE,
      now: () => new Date("2026-12-23T00:00:00Z")
    });
    assert.equal(result.report.status, "completed");
    assert.equal(result.report.baselineComparison?.matchesAll, true);
    assert.equal(result.report.baselineComparison?.differences.length, 0);
    assert.equal(result.report.inputs.counts.baselineFeatures, 142);
    assert.equal(result.report.inputs.counts.consideredFeatures, 140);
    assert.equal(result.report.inputs.counts.requirements, 34);
    assert.equal(result.report.inputs.counts.cases, 287);
    assert.equal(result.report.inputs.counts.legacyExecutedCases, 217);
    assert.equal(result.report.checks.legacyPassedCases, 206);
    assert.equal(result.report.checks.legacyFailedCases, 9);
    assert.equal(result.report.checks.legacyUnknownCases, 2);
    assert.equal(result.report.trustedStats.mappingSummary.confirmed, 0);
    assert.equal(result.report.trustedStats.mappingSummary.total, 1715);
    assert.equal(result.report.trustedStats.summary.mappingCoverage, 0);
    assert.equal(result.report.trustedStats.conclusion.status, "insufficient");
    const rawMetrics = new Map(
      result.report.rawStats.metrics.map((metric) => [metric.key, metric.value])
    );
    assert.equal(rawMetrics.get("mappingCoverage"), 61.4);
    assert.equal(rawMetrics.get("executionCoverage"), 61.4);
    assert.equal(rawMetrics.get("featurePassCoverage"), 21.4);
    assert.equal(rawMetrics.get("executedCasePassRate"), 94.9);
    assert.equal(rawMetrics.get("caseExecutionCoverage"), 75.6);
    assert.equal(result.report.rawStats.conclusion.status, "risk");
    assert.equal(result.report.acceptance.passed, true);
    assert.equal(result.report.checks.generalizedConfirmedMappings, 0);
    assert.equal(result.report.checks.generalizedTrustedFeatures, 0);
    assert.ok(
      result.report.inputs.files.every((file) => file.sha256.length === 64 && file.bytes > 0)
    );
    assert.ok(
      result.report.acceptance.warnings.some((warning) =>
        warning.includes("legacy tester-bak report differs")
      )
    );
  }
);

test("P5.3.2-03 mapping sampling is stratified, seeded, filterable and keeps untrusted mappings untrusted", () => {
  const fixture = samplingCoverage();
  const fixedNow = (): Date => new Date("2026-12-23T00:00:00Z");
  const report = analyzeCoverageGap({
    featureMap: fixture.featureMap,
    requirements: fixture.requirements,
    cases: fixture.cases,
    options: {
      project: fixture.project,
      mappings: fixture.mappings,
      executionRecords: fixture.executionRecords,
      now: fixedNow
    }
  });
  const population = collectMappingSamples({ report, featureMap: fixture.featureMap });
  assert.ok(population.length > 0);
  assert.equal(
    population.every((sample) => sample.sampleId.length > 0 && sample.sourceObjectId.length > 0),
    true
  );
  assert.ok(population.some((sample) => sample.category === "manual-confirmed" && sample.manuallyConfirmed));
  assert.ok(population.some((sample) => sample.category === "auto-confirmed"));
  assert.ok(population.some((sample) => sample.category === "pending"));
  assert.ok(
    population.some(
      (sample) =>
        sample.relationType === "execution-case" &&
        sample.source === "autoqa" &&
        sample.reviewStatus === "confirmed"
    )
  );
  const manual = population.find((sample) => sample.category === "manual-confirmed");
  assert.equal(manual?.sourceObjectId, "F1");
  assert.equal(manual?.targetObjectId, "TC-1");
  const pendingFeature = population.find(
    (sample) => sample.sourceObjectId === "F3" && sample.targetObjectId === "TC-3"
  );
  assert.equal(pendingFeature?.reviewStatus, "pending");
  assert.equal(pendingFeature?.category !== "auto-confirmed", true);

  const first = generateMappingSampleFile(
    { report, featureMap: fixture.featureMap },
    { sampleSize: 6, seed: "固定种子-2026", now: fixedNow }
  );
  const second = generateMappingSampleFile(
    { report, featureMap: fixture.featureMap },
    { sampleSize: 6, seed: "固定种子-2026", now: fixedNow }
  );
  assert.equal(first.samples.length, Math.min(6, first.totalPopulation));
  assert.deepEqual(first, second);
  assert.ok((first.populationByRelationType["execution-case"] ?? 0) > 0);
  const groups = new Set(
    population.map((sample) => `${sample.relationType}|${sample.confidenceBucket}|${sample.category}`)
  );
  const selectedGroups = new Set(
    first.samples.map((sample) => `${sample.relationType}|${sample.confidenceBucket}|${sample.category}`)
  );
  assert.ok(
    selectedGroups.size >= Math.min(first.samples.length, groups.size),
    "stratified sample should cover distinct relation/bucket/category groups first"
  );

  const all = sampleMappingRelations(population, { sampleSize: 0, seed: "固定种子-2026", now: fixedNow });
  assert.equal(all.samples.length, population.length);
  const filtered = sampleMappingRelations(population, {
    sampleSize: 0,
    seed: "固定种子-2026",
    categories: ["pending"],
    relationTypes: ["execution-case"],
    now: fixedNow
  });
  assert.ok(filtered.samples.length > 0);
  assert.equal(
    filtered.samples.every(
      (sample) => sample.category === "pending" && sample.relationType === "execution-case"
    ),
    true
  );
  const confident = sampleMappingRelations(population, {
    sampleSize: 0,
    minConfidence: 0.9,
    seed: "s",
    now: fixedNow
  });
  assert.equal(confident.samples.length > 0, true);
  assert.equal(
    confident.samples.every((sample) => sample.confidence !== null && sample.confidence >= 0.9),
    true
  );
  assert.throws(() => sampleMappingRelations(population, { sampleSize: -1 }), /sampleSize/);
  assert.throws(() => sampleMappingRelations(population, { minConfidence: 1.5 }), /minConfidence/);
  assert.throws(
    () => sampleMappingRelations(population, { minConfidence: 0.9, maxConfidence: 0.5 }),
    /minConfidence must be <= maxConfidence/
  );
  const checklistMarkdown = renderMappingSampleChecklistMarkdown(first);
  assert.ok(checklistMarkdown.includes(first.samples[0]?.sampleId ?? "no-sample"));
});

test("P5.3.2-03 mapping annotations persist and produce honest accuracy without promoting mappings", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-sampling-"));
  try {
    const fixture = samplingCoverage();
    const fixedNow = (): Date => new Date("2026-12-23T00:00:00Z");
    const report = analyzeCoverageGap({
      featureMap: fixture.featureMap,
      requirements: fixture.requirements,
      cases: fixture.cases,
      options: {
        project: fixture.project,
        mappings: fixture.mappings,
        executionRecords: fixture.executionRecords,
        now: fixedNow
      }
    });
    const sampleFile = generateMappingSampleFile(
      { report, featureMap: fixture.featureMap },
      { sampleSize: 0, seed: "annotate-seed", now: fixedNow }
    );
    const annotationsPath = path.join(workDir, "annotations.json");
    const manual = sampleFile.samples.find((sample) => sample.category === "manual-confirmed");
    const auto = sampleFile.samples.find((sample) => sample.category === "auto-confirmed");
    const pending = sampleFile.samples.find((sample) => sample.category === "pending");
    assert.ok(manual);
    assert.ok(auto);
    assert.ok(pending);
    assert.equal(parseMappingAnnotationLabel("正确"), "correct");
    assert.equal(parseMappingAnnotationLabel("错误"), "incorrect");
    assert.equal(parseMappingAnnotationLabel("无法判断"), "unsure");
    assert.equal(parseMappingAnnotationLabel("bogus"), null);
    await assert.rejects(
      () =>
        recordSampleAnnotation({
          sampleFile,
          annotationsPath,
          sampleId: "missing-id",
          label: "correct"
        }),
      /Unknown sampleId/
    );
    await assert.rejects(
      () =>
        recordSampleAnnotation({
          sampleFile,
          annotationsPath,
          sampleId: manual.sampleId,
          label: "bogus"
        }),
      /Invalid annotation label/
    );

    const emptyAccuracy = buildMappingAccuracyReport(sampleFile, null, { now: fixedNow });
    assert.equal(emptyAccuracy.accuracy, null);
    assert.equal(emptyAccuracy.strictAccuracy, null);
    assert.equal(emptyAccuracy.annotatedCount, 0);
    assert.equal(emptyAccuracy.unannotatedCount, sampleFile.samples.length);
    assert.equal(emptyAccuracy.annotationRate, 0);
    assert.equal(emptyAccuracy.automatic.accuracy, null);
    assert.equal(emptyAccuracy.manual.accuracy, null);

    await recordSampleAnnotation({
      sampleFile,
      annotationsPath,
      sampleId: manual.sampleId,
      label: "正确",
      note: "人工确认正确",
      annotator: "qa",
      now: fixedNow
    });
    await recordSampleAnnotation({
      sampleFile,
      annotationsPath,
      sampleId: auto.sampleId,
      label: "错误",
      annotator: "qa",
      now: fixedNow
    });
    await recordSampleAnnotation({
      sampleFile,
      annotationsPath,
      sampleId: pending.sampleId,
      label: "无法判断",
      now: fixedNow
    });
    const annotations = await loadMappingAnnotationsFile(annotationsPath);
    assert.equal(annotations.annotations[manual.sampleId]?.label, "correct");
    assert.equal(annotations.annotations[manual.sampleId]?.note, "人工确认正确");
    assert.equal(annotations.annotations[manual.sampleId]?.annotator, "qa");
    assert.equal(annotations.annotations[auto.sampleId]?.label, "incorrect");
    assert.equal(annotations.annotations[pending.sampleId]?.label, "unsure");

    const accuracy = buildMappingAccuracyReport(sampleFile, annotations, { now: fixedNow });
    assert.equal(accuracy.sampleCount, sampleFile.samples.length);
    assert.equal(accuracy.annotatedCount, 3);
    assert.equal(accuracy.unannotatedCount, sampleFile.samples.length - 3);
    assert.equal(accuracy.correctCount, 1);
    assert.equal(accuracy.incorrectCount, 1);
    assert.equal(accuracy.unsureCount, 1);
    assert.equal(accuracy.decidedCount, 2);
    assert.equal(accuracy.accuracy, 50);
    assert.equal(accuracy.strictAccuracy, 33.3);
    assert.equal(
      accuracy.annotationRate,
      Number(((3 / sampleFile.samples.length) * 100).toFixed(1))
    );
    assert.equal(accuracy.automatic.incorrect, 1);
    assert.equal(accuracy.automatic.correct, 0);
    assert.equal(accuracy.automatic.accuracy, 0);
    assert.equal(accuracy.manual.correct, 1);
    assert.equal(accuracy.manual.incorrect, 0);
    assert.equal(accuracy.manual.accuracy, 100);
    assert.equal(accuracy.byMappingType["manual"]?.sampled, 1);
    assert.ok((accuracy.byCategory["pending"]?.annotated ?? 0) >= 1);
    assert.ok((accuracy.byRelationType["execution-case"]?.sampled ?? 0) > 0);
    assert.ok(accuracy.byConfidenceBucket.high.sampled > 0 || accuracy.byConfidenceBucket.none.sampled > 0);
    const accuracyMarkdown = renderMappingAccuracyMarkdown(accuracy);
    assert.ok(accuracyMarkdown.includes("# 映射准确率抽样报告"));

    // Annotation must not mutate the report or promote a pending mapping.
    const afterReport = analyzeCoverageGap({
      featureMap: fixture.featureMap,
      requirements: fixture.requirements,
      cases: fixture.cases,
      options: {
        project: fixture.project,
        mappings: fixture.mappings,
        executionRecords: fixture.executionRecords,
        now: fixedNow
      }
    });
    assert.equal(afterReport.mappingSummary.confirmed, report.mappingSummary.confirmed);
    assert.equal(afterReport.mappingSummary.pending, report.mappingSummary.pending);
    assert.equal(afterReport.summary.mappingCoverage, report.summary.mappingCoverage);
    const stillPending = sampleFile.samples.find((sample) => sample.sampleId === pending.sampleId);
    assert.equal(stillPending?.reviewStatus, "pending");
    assert.equal(stillPending?.category, "pending");
    assert.equal(
      report.mappings.some(
        (mapping) => mapping.caseId === "TC-3" && mapping.reviewStatus === "confirmed"
      ),
      false
    );

    const extra = buildMappingAccuracyReport(sampleFile, {
      schemaVersion: 1,
      updatedAt: "2026-12-23T00:00:00Z",
      annotations: {
        ...annotations.annotations,
        "ghost-sample": {
          sampleId: "ghost-sample",
          label: "correct",
          annotatedAt: "2026-12-23T00:00:00Z"
        }
      }
    });
    assert.ok(extra.warnings.some((warning) => warning.includes("ghost-sample")));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

async function writeLegacyMigrationMatrix(filePath: string): Promise<void> {
  await writeFile(
    filePath,
    JSON.stringify(
      {
        project: "历史项目",
        env: "test",
        requirements: [{ id: "R1", title: "登录", source: "PRD", cases: ["TC-1", "TC-2", "TC-3"] }],
        cases: [
          {
            id: "TC-1",
            title: "登录成功",
            req: "R1",
            lastResult: "PASS",
            lastExecuted: "2026-12-01T10:00:00Z",
            executions: [
              { round: "第1轮", date: "2026-12-01T10:00:00Z", result: "PASS", note: "ok" }
            ]
          },
          {
            id: "TC-2",
            title: "登录失败",
            req: "R1",
            lastResult: "FAIL",
            lastExecuted: "2026-12-02T10:00:00Z"
          },
          {
            id: "TC-3",
            title: "缺少时间戳",
            req: "R1",
            lastResult: "PASS"
          }
        ]
      },
      null,
      2
    ),
    "utf8"
  );
}

test("P5.3.2-05 execution integrity detects legacy/store/record anomalies and quarantines without deleting", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-integrity-"));
  try {
    const matrixPath = path.join(workDir, "matrix-legacy.json");
    await writeFile(
      matrixPath,
      JSON.stringify(
        {
          project: "历史项目",
          requirements: [
            { id: "R1", title: "登录", cases: ["TC-1", "TC-MISSING"] },
            { id: "R2", title: "重复需求一", cases: [] },
            { id: "R2", title: "重复需求二", cases: [] }
          ],
          cases: [
            {
              id: "TC-1",
              title: "登录成功",
              req: "R1",
              lastResult: "PASS",
              lastExecuted: "2026-12-01T10:00:00Z",
              executions: [
                { round: "第1轮", date: "2026-12-01T10:00:00Z", result: "PASS", note: "ok" }
              ]
            },
            {
              id: "TC-1",
              title: "重复用例",
              req: "R1",
              lastResult: "PASS",
              lastExecuted: "2026-12-01T11:00:00Z"
            },
            {
              id: "TC-2",
              title: "结果不一致",
              req: "R1",
              lastResult: "PARTIAL",
              lastExecuted: "2026-12-02T10:00:00Z",
              executions: [
                { round: "第1轮", date: "2026-12-02T10:00:00Z", result: "BLOCKED", note: "blocked" }
              ]
            },
            {
              id: "TC-3",
              title: "缺失需求与未知结果",
              req: "R-MISSING",
              lastResult: "WEIRD",
              lastExecuted: "2026-12-03T10:00:00Z"
            }
          ]
        },
        null,
        2
      ),
      "utf8"
    );
    const matrixReport = await auditExecutionHistory({
      matrixPath,
      now: () => new Date("2026-12-23T00:00:00Z")
    });
    const matrixCodes = new Set(matrixReport.issues.map((issue) => issue.code));
    for (const code of [
      "legacy-duplicate-requirement-id",
      "legacy-duplicate-case-id",
      "legacy-case-missing-requirement",
      "legacy-requirement-missing-case",
      "legacy-unknown-result",
      "legacy-last-result-mismatch"
    ]) {
      assert.equal(matrixCodes.has(code), true, `matrix integrity missing ${code}`);
    }
    assert.equal(matrixReport.summary.valid, false);
    assert.ok(matrixReport.summary.errorCount >= 2);
    assert.ok(matrixReport.summary.invalidLegacyResults >= 1);
    const integrityMarkdown = renderExecutionIntegrityMarkdown(matrixReport);
    assert.ok(integrityMarkdown.includes("# 历史执行数据完整性检查报告"));
    assert.ok(integrityMarkdown.includes("legacy-unknown-result"));

    const corruptStore = path.join(workDir, "corruptStore");
    const corruptFile = path.join(corruptStore, "run-x", "execution-record.json");
    await mkdir(path.dirname(corruptFile), { recursive: true });
    await writeFile(corruptFile, "{ not valid json", "utf8");
    const corruptReport = await auditExecutionHistory({
      storeDir: corruptStore,
      now: () => new Date("2026-12-23T00:00:00Z")
    });
    assert.equal(corruptReport.summary.valid, false);
    assert.equal(
      corruptReport.issues.some((issue) => issue.code === "store-invalid-json" && issue.severity === "error"),
      true
    );
    assert.equal(corruptReport.quarantined.some((item) => item.sourcePath === corruptFile), true);
    assert.equal(await pathExists(corruptFile), true, "quarantined source file must not be deleted");

    const mismatchStore = path.join(workDir, "mismatchStore");
    const mismatchFile = path.join(mismatchStore, "other", "run-x", "execution-record.json");
    await mkdir(path.dirname(mismatchFile), { recursive: true });
    await writeFile(
      mismatchFile,
      JSON.stringify(
        {
          schemaVersion: "autoqa.execution-record.v1",
          savedAt: "2026-12-20T00:00:00.000Z",
          unknownPersistedField: true,
          record: { ...makeRecord({ runId: "run-x", project: "proj" }), extraField: "x" }
        },
        null,
        2
      ),
      "utf8"
    );
    const mismatchReport = await auditExecutionHistory({
      storeDir: mismatchStore,
      now: () => new Date("2026-12-23T00:00:00Z")
    });
    assert.equal(
      mismatchReport.issues.some((issue) => issue.code === "unknown-field" && issue.severity === "warning"),
      true
    );
    assert.equal(
      mismatchReport.issues.some(
        (issue) => issue.code === "project-path-mismatch" && issue.severity === "error"
      ),
      true
    );
    assert.equal(mismatchReport.summary.valid, false);

    const dupStore = path.join(workDir, "dupStore");
    const dupStoreApi = new ExecutionRecordStore(dupStore);
    await dupStoreApi.save(makeRecord({ runId: "dup-run", caseId: "TC-1", project: "proj" }));
    await dupStoreApi.save(makeRecord({ runId: "dup-run", caseId: "TC-2", project: "other" }));
    const dupReport = await auditExecutionHistory({
      storeDir: dupStore,
      now: () => new Date("2026-12-23T00:00:00Z")
    });
    assert.ok(dupReport.summary.duplicateRunIds.includes("dup-run"));
    assert.equal(
      dupReport.issues.some((issue) => issue.code === "duplicate-execution-run-id"),
      true
    );
    assert.equal(
      dupReport.issues.some((issue) => issue.code === "execution-project-cross-talk"),
      true
    );
    assert.equal(dupReport.summary.valid, false);

    const recordsReport = await auditExecutionHistory({
      records: [
        makeRecord({ runId: "bad-time", startedAt: "not-a-date", finishedAt: "2026-12-20T10:00:00Z" }),
        makeRecord({
          runId: "finish-before-start",
          startedAt: "2026-12-20T10:00:00Z",
          finishedAt: "2026-12-20T09:00:00Z"
        }),
        makeRecord({ runId: "unknown-case", caseId: "TC-UNKNOWN" }),
        makeRecord({ runId: "unknown-result", status: "unknown", source: "unknown" }),
        makeRecord({ runId: "wrong-project", project: "other-project" })
      ],
      knownCaseIds: ["TC-001"],
      knownFeatureIds: ["PF-001"],
      project: "proj",
      now: () => new Date("2026-12-23T00:00:00Z")
    });
    const recordCodes = new Set(recordsReport.issues.map((issue) => issue.code));
    for (const code of [
      "execution-invalid-timestamp",
      "execution-time-anomaly",
      "execution-unknown-case",
      "execution-unknown-result",
      "execution-unknown-source",
      "execution-project-mismatch"
    ]) {
      assert.equal(recordCodes.has(code), true, `record integrity missing ${code}`);
    }
    assert.equal(recordsReport.summary.valid, false);

    // CLI wiring: integrity exits 0 when no blocking errors and 1 when errors exist.
    const okMatrix = path.join(workDir, "matrix-ok.json");
    await writeLegacyMigrationMatrix(okMatrix);
    const cliOk = await runCli([
      "integrity",
      "--matrix",
      okMatrix,
      "--out",
      path.join(workDir, "out", "integrity.json"),
      "--md",
      path.join(workDir, "out", "integrity.md"),
      "--json"
    ]);
    assert.equal(cliOk.code, 0, cliOk.stderr);
    const parsedOk = JSON.parse(cliOk.stdout) as { summary: { valid: boolean; legacyCases: number } };
    assert.equal(parsedOk.summary.valid, true);
    assert.equal(parsedOk.summary.legacyCases, 3);
    const cliBad = await runCli([
      "integrity",
      "--matrix",
      matrixPath,
      "--out",
      path.join(workDir, "out", "integrity-bad.json"),
      "--md",
      path.join(workDir, "out", "integrity-bad.md")
    ]);
    assert.equal(cliBad.code, 1, cliBad.stderr);
    assert.match(cliBad.stdout, /valid=false/);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("P5.3.2-05 migration supports dry-run, backup, quarantine, idempotency, conflicts and post-integrity", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p532-migration-"));
  try {
    const matrixPath = path.join(workDir, "matrix-legacy.json");
    await writeLegacyMigrationMatrix(matrixPath);
    const matrixBefore = await readFile(matrixPath, "utf8");
    const corruptSource = path.join(workDir, "corruptSource");
    const corruptSourceFile = path.join(corruptSource, "bad", "execution-record.json");
    await mkdir(path.dirname(corruptSourceFile), { recursive: true });
    await writeFile(corruptSourceFile, "{ broken", "utf8");
    const fixedNow = (): Date => new Date("2026-12-23T00:00:00Z");
    const outDir = path.join(workDir, "migrated");

    const dryRun = await migrateExecutionHistory({
      matrixPath,
      sourceStoreDir: corruptSource,
      outDir,
      dryRun: true,
      now: fixedNow
    });
    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.stats.candidates, 2);
    assert.equal(dryRun.stats.plannedCreated, 2);
    assert.equal(dryRun.stats.created, 0);
    assert.equal(dryRun.stats.failed, 0);
    assert.equal(dryRun.stats.conflicts, 0);
    assert.equal(dryRun.stats.skippedInvalid, 1);
    assert.equal(dryRun.stats.skippedUnexecuted, 0);
    assert.equal(
      dryRun.failures.some((failure) => failure.caseId === "TC-3" && /timestamp/.test(failure.reason)),
      true
    );
    assert.equal(dryRun.backup.performed, false);
    assert.equal(dryRun.quarantine.manifestPath, null);
    assert.equal(dryRun.postIntegrity, null);
    assert.equal(dryRun.acceptance.passed, true);
    assert.equal(await pathExists(outDir), false, "dry-run must not create the destination store");

    const firstRun = await migrateExecutionHistory({
      matrixPath,
      sourceStoreDir: corruptSource,
      outDir,
      now: fixedNow
    });
    assert.equal(firstRun.dryRun, false);
    assert.equal(firstRun.stats.candidates, 2);
    assert.equal(firstRun.stats.created, 2);
    assert.equal(firstRun.stats.unchanged, 0);
    assert.equal(firstRun.stats.failed, 0);
    assert.equal(firstRun.stats.conflicts, 0);
    assert.equal(firstRun.stats.skippedInvalid, 1);
    assert.deepEqual(firstRun.stats.byProject, { 历史项目: 2 });
    assert.deepEqual(firstRun.stats.byStatus, { failed: 1, passed: 1 });
    assert.equal(firstRun.backup.performed, false);
    assert.equal(firstRun.quarantine.items.length, 1);
    assert.ok(firstRun.quarantine.dir);
    assert.ok(firstRun.quarantine.manifestPath);
    assert.equal(await pathExists(firstRun.quarantine.manifestPath), true);
    const quarantinedCopy = firstRun.quarantine.items[0]?.quarantinePath;
    assert.ok(quarantinedCopy);
    assert.equal(await pathExists(quarantinedCopy), true);
    assert.equal(await readFile(quarantinedCopy, "utf8"), "{ broken");
    assert.equal(await pathExists(corruptSourceFile), true, "source data must not be deleted");
    assert.equal(firstRun.outcomes.every((outcome) => outcome.action === "created"), true);
    assert.equal(
      firstRun.outcomes.some(
        (outcome) => outcome.caseId === "TC-1" && outcome.runId === "legacy-历史项目-TC-1-20261201-e1"
      ),
      true
    );
    assert.ok(firstRun.postIntegrity);
    assert.equal(firstRun.postIntegrity.summary.valid, true);
    assert.equal(firstRun.postIntegrity.summary.totalRecords, 2);
    assert.equal(firstRun.postIntegrity.summary.duplicateRunIds.length, 0);
    assert.equal(firstRun.acceptance.passed, true);
    assert.equal(await readFile(matrixPath, "utf8"), matrixBefore, "source matrix must stay unchanged");
    const migrationMarkdown = renderExecutionMigrationMarkdown(firstRun);
    assert.ok(migrationMarkdown.includes("# 历史执行数据迁移报告"));
    assert.ok(migrationMarkdown.includes("迁移后完整性检查"));

    const secondRun = await migrateExecutionHistory({
      matrixPath,
      sourceStoreDir: corruptSource,
      outDir,
      now: fixedNow
    });
    assert.equal(secondRun.stats.created, 0);
    assert.equal(secondRun.stats.unchanged, 2);
    assert.equal(secondRun.stats.conflicts, 0);
    assert.equal(secondRun.stats.failed, 0);
    assert.equal(secondRun.backup.performed, true);
    assert.equal(secondRun.backup.fileCount, 2);
    assert.ok(secondRun.backup.dir);
    assert.equal(secondRun.postIntegrity?.summary.totalRecords, 2);
    assert.equal(secondRun.acceptance.passed, true);

    // Conflict: existing destination record with the same runId but different content is kept untouched.
    const conflictDir = path.join(workDir, "conflict");
    const conflictStore = new ExecutionRecordStore(conflictDir, fixedNow);
    const existing = await conflictStore.save(
      makeRecord({
        runId: "legacy-历史项目-TC-1-20261201-e1",
        caseId: "TC-1",
        featureIds: [],
        status: "failed",
        startedAt: "2026-12-01T09:00:00Z",
        project: "历史项目",
        title: "已存在的不同记录"
      })
    );
    const existingBefore = await readFile(existing.recordPath, "utf8");
    const conflictRun = await migrateExecutionHistory({
      matrixPath,
      outDir: conflictDir,
      now: fixedNow
    });
    assert.equal(conflictRun.stats.created, 1);
    assert.equal(conflictRun.stats.conflicts, 1);
    assert.equal(conflictRun.stats.failed, 0);
    assert.equal(
      conflictRun.outcomes.some((outcome) => outcome.caseId === "TC-1" && outcome.action === "conflict"),
      true
    );
    assert.equal(
      conflictRun.failures.some(
        (failure) => failure.caseId === "TC-1" && /refusing to overwrite/.test(failure.reason)
      ),
      true
    );
    assert.equal(await readFile(existing.recordPath, "utf8"), existingBefore);
    assert.equal(conflictRun.acceptance.passed, false);
    assert.ok(conflictRun.acceptance.reasons.some((reason) => reason.includes("conflict")));
    assert.equal(conflictRun.backup.performed, true);
    assert.equal(conflictRun.backup.fileCount, 1);

    const cliOut = path.join(workDir, "cli-out");
    const cliReportPath = path.join(workDir, "cli-migration.json");
    const cli = await runCli([
      "migrate-executions",
      "--matrix",
      matrixPath,
      "--out-dir",
      cliOut,
      "--dry-run",
      "--report-out",
      cliReportPath,
      "--json"
    ]);
    assert.equal(cli.code, 0, cli.stderr);
    const cliReport = JSON.parse(cli.stdout) as { dryRun: boolean; stats: { plannedCreated: number } };
    assert.equal(cliReport.dryRun, true);
    assert.equal(cliReport.stats.plannedCreated, 2);
    assert.equal(await pathExists(cliOut), false);
    assert.equal(await pathExists(cliReportPath), true);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
