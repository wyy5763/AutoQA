import test from "node:test";
import assert from "node:assert/strict";
import { runCase } from "../src/core/runner.js";
import type { EgoPageAdapter, EgoRuntimeAdapter } from "../src/ego/contracts.js";
import type { TestCase } from "../src/core/types.js";

function makeRuntime(onFinish: () => void): EgoRuntimeAdapter {
  const page: EgoPageAdapter = {
    async goto() {},
    async snapshot() { return "page"; },
    async getText() { return "dashboard"; },
    async click() {},
    async fill() {},
    async isVisible() { return true; },
    async count() { return 1; },
    async currentUrl() { return "https://example.test/dashboard"; },
    async screenshot() {}
  };
  return {
    runtimeName: "ego",
    runtimeVersion: "test-double",
    async createTaskSpace() {
      return { id: "task-test", page: () => page, async finish() { onFinish(); } };
    }
  };
}

const baseCase: TestCase = {
  id: "QA-001",
  title: "Dashboard opens",
  project: "demo",
  environment: "test",
  priority: "P1",
  risk: "safe",
  steps: [{ id: "S1", action: "goto", value: "https://example.test/dashboard" }],
  assertions: [{ type: "text", expected: "dashboard" }]
};

test("runner returns passed when steps and assertions pass", async () => {
  let finishCalls = 0;
  const result = await runCase(baseCase, { runtime: makeRuntime(() => { finishCalls += 1; }) });
  assert.equal(result.status, "passed");
  assert.equal(result.steps.length, 1);
  assert.equal(result.assertions[0]?.status, "passed");
  assert.equal(finishCalls, 1);
});

test("runner marks the case failed when an assertion fails", async () => {
  let finishCalls = 0;
  const testCase = { ...baseCase, assertions: [{ type: "text", expected: "missing" } as const] };
  const result = await runCase(testCase, { runtime: makeRuntime(() => { finishCalls += 1; }) });
  assert.equal(result.status, "failed");
  assert.equal(result.assertions[0]?.status, "failed");
  assert.equal(finishCalls, 1);
});
