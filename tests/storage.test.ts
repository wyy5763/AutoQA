import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { TestResult } from "../src/core/types.js";
import {
  FileResultStore,
  RUN_SCHEMA_VERSION,
  type PersistedEvidenceIndex,
  type PersistedRun
} from "../src/storage/run-store.js";

function sampleResult(project = "demo", caseId = "QA-001"): TestResult {
  return {
    caseId,
    title: "Stored case",
    project,
    environment: "test",
    status: "failed",
    startedAt: "2026-01-02T03:04:05.000Z",
    finishedAt: "2026-01-02T03:04:06.000Z",
    durationMs: 1000,
    riskDecision: { risk: "safe", allowed: true, reason: "Safe risk is allowed by default" },
    steps: [
      {
        stepId: "S1",
        status: "failed",
        startedAt: "2026-01-02T03:04:05.000Z",
        finishedAt: "2026-01-02T03:04:06.000Z",
        durationMs: 1000,
        attempts: 2,
        message: "password *** rejected"
      }
    ],
    assertions: [],
    evidence: [
      {
        id: "snap.txt",
        kind: "snapshot",
        path: "/tmp/snap.txt",
        capturedAt: "2026-01-02T03:04:06.000Z",
        description: "failure"
      }
    ],
    error: "password *** rejected"
  };
}

test("result store persists redacted result and evidence index with schema version", async () => {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-store-"));
  try {
    const store = new FileResultStore(baseDir, () => new Date("2026-01-02T03:04:05.000Z"));
    const saved = await store.save(sampleResult(), { runId: "run-001" });
    assert.equal(saved.runId, "run-001");
    assert.equal(saved.directory, path.join(baseDir, "demo", "run-001"));

    const persisted = JSON.parse(await readFile(saved.resultPath, "utf8")) as PersistedRun;
    assert.equal(persisted.schemaVersion, RUN_SCHEMA_VERSION);
    assert.equal(persisted.runId, "run-001");
    assert.equal(persisted.savedAt, "2026-01-02T03:04:05.000Z");
    assert.deepEqual(persisted.result, sampleResult());

    const evidenceIndex = JSON.parse(
      await readFile(saved.evidenceIndexPath, "utf8")
    ) as PersistedEvidenceIndex;
    assert.equal(evidenceIndex.schemaVersion, RUN_SCHEMA_VERSION);
    assert.equal(evidenceIndex.caseId, "QA-001");
    assert.equal(evidenceIndex.evidence.length, 1);
    assert.equal(evidenceIndex.evidence[0]?.kind, "snapshot");
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("result store generates safe run ids and blocks path traversal segments", async () => {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-store-"));
  try {
    const fixedNow = () => new Date("2026-03-04T05:06:07.000Z");
    const store = new FileResultStore(baseDir, fixedNow);
    const saved = await store.save(sampleResult("../escape:project", "case/with\\slashes"));
    assert.match(saved.runId, /^20260304050607-case_with_slashes-[0-9a-f]{6}$/);

    const resolvedBase = path.resolve(baseDir);
    assert.ok(saved.directory.startsWith(`${resolvedBase}${path.sep}`));
    const relative = path.relative(resolvedBase, saved.directory);
    assert.equal(relative.split(path.sep).length, 2);
    assert.equal(relative.split(path.sep)[0], ".._escape_project");
    await readFile(saved.resultPath, "utf8");
    await readFile(saved.evidenceIndexPath, "utf8");
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
