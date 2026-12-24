import test from "node:test";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_TEST_AI_WORKSPACE,
  createRunLayout,
  ensureRunLayout
} from "../src/reporting/run-layout.js";
import { makeTempDir } from "./p7-helpers.js";

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

test("run layout allocates isolated per-run directories under reports/_runs with deterministic ids", async () => {
  const reportsRoot = await makeTempDir("autoqa-run-layout-");
  const now = new Date(2026, 11, 24, 9, 5, 7);
  const first = createRunLayout({ name: "p7.1-e2e", reportsRoot, now });
  assert.equal(first.runId, "2026-12-24_090507_p7.1-e2e");
  assert.equal(first.reportsRoot, path.resolve(reportsRoot));
  assert.equal(first.runsRoot, path.join(path.resolve(reportsRoot), "_runs"));
  assert.equal(first.runRoot, path.join(first.runsRoot, first.runId));
  assert.equal(first.workspaceRoot, path.join(first.runRoot, "workspace"));
  assert.equal(first.inputsDir, path.join(first.runRoot, "inputs"));
  assert.equal(first.probesDir, path.join(first.runRoot, "probes"));
  assert.equal(first.logsDir, path.join(first.runRoot, "logs"));

  await ensureRunLayout(first, ["workspace", "inputs", "probes", "logs"]);
  for (const dir of [first.runRoot, first.workspaceRoot, first.inputsDir, first.probesDir, first.logsDir]) {
    assert.equal(await exists(dir), true, `${dir} should exist`);
  }

  const second = createRunLayout({ name: "p7.1-e2e", reportsRoot, now });
  assert.equal(second.runId, "2026-12-24_090507_p7.1-e2e-2");
  const third = createRunLayout({ name: "p7.1-e2e", reportsRoot, now });
  assert.equal(third.runId, "2026-12-24_090507_p7.1-e2e-3");
  assert.notEqual(second.runRoot, first.runRoot);
  assert.notEqual(third.runRoot, second.runRoot);
});

test("run layout supports custom run ids and the CLI default workspace stays under reports/_runs", async () => {
  const reportsRoot = await makeTempDir("autoqa-run-layout-custom-");
  const layout = createRunLayout({ name: "demo", reportsRoot, runId: "manual/run 1" });
  assert.equal(layout.runId, "manual-run 1");
  assert.equal(layout.runRoot, path.join(path.resolve(reportsRoot), "_runs", "manual-run 1"));
  assert.equal(await exists(layout.runRoot), false);
  await ensureRunLayout(layout);
  assert.equal(await exists(layout.runRoot), true);
  assert.equal(DEFAULT_TEST_AI_WORKSPACE, path.join("reports", "_runs", "test-ai"));
});
