import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { computeCaseVersion } from "../src/core/case-version.js";
import type { TestCase, TestResult } from "../src/core/types.js";
import { FileResultStore, type PersistedEvents, type PersistedRun } from "../src/storage/run-store.js";

const testCaseA: TestCase = {
  id: "CASE-H-1",
  title: "History case",
  project: "demo",
  environment: "test",
  priority: "P1",
  risk: "safe",
  steps: [{ id: "S1", action: "goto", value: "/" }],
  assertions: [{ type: "text", expected: "ok" }]
};

function richResult(runId: string): TestResult {
  return {
    runId,
    caseId: "CASE-H-1",
    caseVersion: "abcdef1234567890",
    title: "History case",
    project: "demo",
    environment: "test",
    priority: "P1",
    tags: ["smoke", "p4"],
    status: "failed",
    startedAt: "2026-01-02T03:04:05.000Z",
    finishedAt: "2026-01-02T03:04:06.000Z",
    durationMs: 1000,
    steps: [
      {
        stepId: "S1",
        status: "passed",
        startedAt: "2026-01-02T03:04:05.000Z",
        finishedAt: "2026-01-02T03:04:05.000Z",
        durationMs: 0
      }
    ],
    assertions: [],
    evidence: [],
    events: [
      {
        id: "evt-1",
        runId,
        caseId: "CASE-H-1",
        type: "network.response",
        timestamp: "2026-01-02T03:04:05.100Z",
        status: 500,
        url: "http://fixture/api/fail",
        method: "GET"
      },
      {
        id: "evt-2",
        runId,
        caseId: "CASE-H-1",
        type: "network.failed",
        timestamp: "2026-01-02T03:04:05.200Z",
        message: "net::ERR_CONNECTION_REFUSED"
      },
      {
        id: "evt-3",
        runId,
        caseId: "CASE-H-1",
        type: "console.error",
        timestamp: "2026-01-02T03:04:05.300Z",
        message: "p4-error"
      },
      {
        id: "evt-4",
        runId,
        caseId: "CASE-H-1",
        type: "page.error",
        timestamp: "2026-01-02T03:04:05.400Z",
        message: "Error: p4-uncaught"
      }
    ],
    diagnosis: {
      category: "http_error",
      summary: "HTTP 500 response from GET http://fixture/api/fail",
      relatedEventIds: ["evt-1"],
      indicators: ["http_error", "network_failure", "console_error", "page_error"],
      confidence: "medium"
    },
    riskDecision: { risk: "safe", allowed: true, reason: "Safe risk is allowed by default" }
  };
}

test("case version is stable across key order and changes with case content", () => {
  const reordered = {
    assertions: testCaseA.assertions,
    steps: testCaseA.steps,
    risk: testCaseA.risk,
    priority: testCaseA.priority,
    environment: testCaseA.environment,
    project: testCaseA.project,
    title: testCaseA.title,
    id: testCaseA.id
  } as TestCase;
  const versionA = computeCaseVersion(testCaseA);
  assert.equal(versionA.length, 16);
  assert.equal(computeCaseVersion(reordered), versionA);
  const changed: TestCase = {
    ...testCaseA,
    steps: [{ id: "S1", action: "goto", value: "/changed" }]
  };
  assert.notEqual(computeCaseVersion(changed), versionA);
});

test("result store writes events, batch metadata and append-only history", async () => {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-history-"));
  try {
    const store = new FileResultStore(baseDir, () => new Date("2026-01-02T03:04:05.000Z"));
    const saved = await store.save(richResult("run-h1"), { batchId: "batch-1" });
    assert.equal(saved.runId, "run-h1");
    assert.ok(saved.eventsPath);
    assert.equal(saved.historyPath, path.join(baseDir, "demo", "history.jsonl"));

    const persisted = JSON.parse(await readFile(saved.resultPath, "utf8")) as PersistedRun;
    assert.equal(persisted.batchId, "batch-1");
    assert.equal(persisted.caseVersion, "abcdef1234567890");
    assert.equal(persisted.summary.runId, "run-h1");
    assert.equal(persisted.summary.batchId, "batch-1");
    assert.equal(persisted.summary.status, "failed");
    assert.equal(persisted.summary.priority, "P1");
    assert.deepEqual(persisted.summary.tags, ["smoke", "p4"]);
    assert.equal(persisted.summary.stepCount, 1);
    assert.equal(persisted.summary.eventCount, 4);
    assert.equal(persisted.summary.networkErrorCount, 1);
    assert.equal(persisted.summary.consoleErrorCount, 1);
    assert.equal(persisted.summary.pageErrorCount, 1);
    assert.equal(persisted.summary.diagnosisCategory, "http_error");
    assert.equal(persisted.summary.caseVersion, "abcdef1234567890");

    const eventsFile = JSON.parse(await readFile(saved.eventsPath as string, "utf8")) as PersistedEvents;
    assert.equal(eventsFile.schemaVersion, "autoqa.run.v1");
    assert.equal(eventsFile.runId, "run-h1");
    assert.equal(eventsFile.events.length, 4);

    const { diagnosis: _diagnosis, ...passedBase } = richResult("run-h2");
    const passed: TestResult = {
      ...passedBase,
      status: "passed",
      events: []
    };
    const savedPassed = await store.save(passed);
    assert.equal(savedPassed.eventsPath, undefined);
    assert.equal(savedPassed.summary.eventCount, 0);
    assert.equal(savedPassed.summary.status, "passed");
    assert.equal(savedPassed.summary.diagnosisCategory, undefined);

    const history = await readFile(saved.historyPath, "utf8");
    const lines = history.trim().split(/\r?\n/);
    assert.equal(lines.length, 2);
    assert.equal((JSON.parse(lines[0] ?? "{}") as { runId?: string }).runId, "run-h1");

    const entries = await store.readHistory("demo");
    assert.deepEqual(entries.map((entry) => entry.runId), ["run-h1", "run-h2"]);
    assert.equal(entries[0]?.batchId, "batch-1");
    assert.deepEqual(await store.readHistory("unknown-project"), []);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
