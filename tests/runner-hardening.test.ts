import test from "node:test";
import assert from "node:assert/strict";
import {
  createBlockedResult,
  evaluateCasePreconditions,
  runCase
} from "../src/core/runner.js";
import { TestCaseValidationError } from "../src/core/schema.js";
import type { EgoPageAdapter, EgoRuntimeAdapter, EgoTaskSpaceAdapter } from "../src/ego/contracts.js";
import type { TestCase } from "../src/core/types.js";

function createPage(overrides: Partial<EgoPageAdapter> = {}): EgoPageAdapter {
  return {
    async goto() {},
    async snapshot() { return "page"; },
    async getText() { return "dashboard"; },
    async click() {},
    async fill() {},
    async isVisible() { return true; },
    async count() { return 1; },
    async currentUrl() { return "https://example.test/dashboard"; },
    async screenshot() {},
    ...overrides
  };
}

function createRuntime(page: EgoPageAdapter): {
  runtime: EgoRuntimeAdapter;
  state: { created: number; finished: number; forceClosed: number };
} {
  const state = { created: 0, finished: 0, forceClosed: 0 };
  const task: EgoTaskSpaceAdapter = {
    id: "task-test",
    page: () => page,
    async finish() {
      state.finished += 1;
    }
  };
  const runtime: EgoRuntimeAdapter = {
    runtimeName: "ego",
    runtimeVersion: "test-double",
    async createTaskSpace() {
      state.created += 1;
      return task;
    },
    async forceClose() {
      state.forceClosed += 1;
    }
  };
  return { runtime, state };
}

const baseCase: TestCase = {
  id: "QA-HARD-001",
  title: "Hardening case",
  project: "demo",
  environment: "test",
  priority: "P1",
  risk: "safe",
  steps: [{ id: "S1", action: "goto", value: "https://example.test/dashboard" }],
  assertions: [{ type: "text", expected: "dashboard" }]
};

test("soft cancel lets the in-flight action finish and blocks remaining steps", async () => {
  const controller = new AbortController();
  const clicks: string[] = [];
  const page = createPage({
    async click(target) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      clicks.push(target);
    }
  });
  const { runtime, state } = createRuntime(page);
  const testCase: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "click", target: "css=#first" },
      { id: "S2", action: "click", target: "css=#never" }
    ]
  };
  const running = runCase(testCase, {
    runtime,
    signal: controller.signal,
    hardCancelGraceMs: 1000
  });
  setTimeout(() => controller.abort(), 5);
  const result = await running;
  assert.equal(result.status, "blocked");
  assert.equal(result.error, "Run cancelled by signal");
  assert.equal(result.diagnosis?.category, "cancelled");
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0]?.status, "passed");
  assert.deepEqual(clicks, ["css=#first"]);
  assert.equal(state.forceClosed, 0);
  assert.equal(state.finished, 1);
});

test("hard cancel force-closes the runtime when an action exceeds the grace period", async () => {
  const controller = new AbortController();
  const events: Array<{ type: string; detail?: unknown }> = [];
  const page = createPage({
    async click() {
      return new Promise<void>(() => {});
    }
  });
  const { runtime, state } = createRuntime(page);
  const testCase: TestCase = {
    ...baseCase,
    steps: [{ id: "S1", action: "click", target: "css=#hang" }],
    assertions: [{ type: "text", expected: "dashboard" }]
  };
  const running = runCase(testCase, {
    runtime,
    signal: controller.signal,
    hardCancelGraceMs: 25,
    onEvent: (event) => events.push({ type: event.type, detail: event.detail })
  });
  setTimeout(() => controller.abort(), 5);
  const result = await running;
  assert.equal(result.status, "blocked");
  assert.equal(result.error, "Run hard-cancelled after 25ms grace period");
  assert.equal(result.diagnosis?.category, "cancelled");
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0]?.status, "blocked");
  assert.match(result.steps[0]?.message ?? "", /hard-cancelled/);
  assert.equal(state.forceClosed, 1);
  assert.equal(state.finished, 1);
  assert.ok(events.some((event) => event.type === "step:cancelled"));
  assert.ok(events.some((event) => event.type === "case:hard-cancelled"));
  assert.ok(!events.some((event) => event.type === "case:cancelled"));
});

test("runner rejects non-idempotent retries before creating an Ego task space", async () => {
  const { runtime, state } = createRuntime(createPage());
  const invalid: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "click", target: "css=#submit", retry: { maxAttempts: 2, delayMs: 0 } }
    ]
  };
  await assert.rejects(
    () => runCase(invalid, { runtime }),
    (error: unknown) => {
      assert.ok(error instanceof TestCaseValidationError);
      assert.match(error.message, /retry\.idempotent=true/);
      return true;
    }
  );
  assert.equal(state.created, 0);
});

test("preflight checks risk and secrets without a runtime and builds blocked results", () => {
  const secretCase: TestCase = {
    ...baseCase,
    risk: "caution",
    steps: [
      { id: "S1", action: "goto", value: "/login" },
      { id: "S2", action: "fill", target: "css=#password", value: "${QA_PASSWORD}" }
    ]
  };
  const blockedRisk = evaluateCasePreconditions(secretCase, { env: { QA_PASSWORD: "pw" } });
  assert.equal(blockedRisk.allowed, false);
  if (!blockedRisk.allowed) assert.equal(blockedRisk.stage, "risk");

  const blockedSecret = evaluateCasePreconditions(secretCase, {
    allowCaution: true,
    approval: { id: "CHG-1" },
    env: {}
  });
  assert.equal(blockedSecret.allowed, false);
  if (!blockedSecret.allowed) {
    assert.equal(blockedSecret.stage, "secrets");
    assert.equal(blockedSecret.riskDecision.allowed, true);
  }

  const allowed = evaluateCasePreconditions(secretCase, {
    allowCaution: true,
    approval: { id: "CHG-1" },
    env: { QA_PASSWORD: "pw" }
  });
  assert.equal(allowed.allowed, true);
  if (allowed.allowed) {
    assert.equal(allowed.redact("value pw here"), "value *** here");
    assert.equal(allowed.testCase.steps[1]?.value, "pw");
  }

  const blocked = createBlockedResult(secretCase, blockedRisk.riskDecision, blockedRisk.reason, undefined, undefined, {
    runId: "run-blocked-1"
  });
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.runId, "run-blocked-1");
  assert.equal(blocked.priority, "P1");
  assert.ok(blocked.caseVersion && blocked.caseVersion.length === 16);
  assert.equal(blocked.diagnosis?.category, "policy_blocked");
  assert.deepEqual(blocked.events, []);
});

test("runner collects redacted browser events per step and diagnoses failed assertions", async () => {
  const fixedNow = () => new Date("2026-01-02T03:04:10.000Z");
  const baseWallTime = fixedNow().getTime() / 1000;
  let drainCalls = 0;
  const page = createPage({
    async getText() {
      return "dashboard token=s3cr3t-value";
    },
    async startMonitoring() {},
    async events() {
      // Call #1 is the pre-step leftover drain; return events after S1.
      drainCalls += 1;
      if (drainCalls !== 2) return [];
      return [
        {
          method: "Network.requestWillBeSent",
          params: {
            requestId: "r1",
            type: "Fetch",
            timestamp: 10,
            wallTime: baseWallTime,
            request: { url: "http://fixture/api/fail?token=s3cr3t-value", method: "GET" }
          }
        },
        {
          method: "Network.responseReceived",
          params: {
            requestId: "r1",
            type: "Fetch",
            timestamp: 10.08,
            response: { url: "http://fixture/api/fail?token=s3cr3t-value", status: 500 }
          }
        },
        {
          method: "Runtime.consoleAPICalled",
          params: { type: "error", args: [{ type: "string", value: "bad token s3cr3t-value" }] }
        }
      ];
    }
  });
  const { runtime } = createRuntime(page);
  const runnerEvents: Array<{ type: string; detail?: unknown }> = [];
  const testCase: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "goto", value: "/" },
      { id: "S2", action: "fill", target: "css=#password", value: "${QA_PASSWORD}" }
    ],
    assertions: [{ type: "text", expected: "missing" }]
  };
  const result = await runCase(testCase, {
    runtime,
    runId: "run-events-1",
    env: { QA_PASSWORD: "s3cr3t-value" },
    now: fixedNow,
    onEvent: (event) => runnerEvents.push({ type: event.type, detail: event.detail })
  });
  assert.equal(result.status, "failed");
  assert.equal(result.runId, "run-events-1");
  assert.ok(result.caseVersion);
  assert.equal(result.events?.length, 3);
  assert.ok(result.events?.every((event) => event.runId === "run-events-1"));
  assert.ok(result.events?.every((event) => event.caseId === "QA-HARD-001"));
  assert.ok(result.events?.every((event) => event.stepId === "S1" || event.stepId === "S2"));
  assert.ok(!JSON.stringify(result).includes("s3cr3t-value"));
  assert.ok(!JSON.stringify(runnerEvents).includes("s3cr3t-value"));
  const consoleError = result.events?.find((event) => event.type === "console.error");
  assert.equal(consoleError?.message, "bad token ***");
  const response = result.events?.find((event) => event.type === "network.response");
  assert.equal(response?.status, 500);
  assert.match(response?.url ?? "", /token=\*\*\*/);
  assert.equal(result.diagnosis?.category, "http_error");
  assert.ok((result.diagnosis?.relatedEventIds.length ?? 0) >= 2);
  assert.ok(runnerEvents.some((event) => event.type === "test:event"));
});

test("runner records step page labels and keeps unrelated step errors secondary", async () => {
  let drainCount = 0;
  const page = createPage({
    async click() {
      throw new Error("element not found: css=#missing");
    },
    async startMonitoring() {},
    async events() {
      drainCount += 1;
      if (drainCount !== 1) return [];
      return [
        {
          method: "Runtime.exceptionThrown",
          params: {
            timestamp: 1797993181208.435,
            exceptionDetails: {
              exceptionId: 1,
              text: "Uncaught",
              url: "http://fixture/dashboard.html",
              exception: { type: "object", subtype: "error", description: "Error: earlier noise" }
            }
          }
        }
      ];
    }
  });
  const { runtime } = createRuntime(page);
  const testCase: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "goto", value: "/" },
      { id: "S2", action: "click", target: "css=#missing" }
    ],
    assertions: [{ type: "text", expected: "dashboard" }]
  };
  const result = await runCase(testCase, { runtime });
  assert.equal(result.status, "failed");
  assert.equal(result.steps[0]?.pageLabel, "p1");
  assert.equal(result.steps[1]?.pageLabel, "p1");
  assert.equal(result.diagnosis?.category, "locator_failure");
  assert.equal(result.diagnosis?.confidence, "high");
  assert.deepEqual(result.diagnosis?.relatedEventIds, []);
  const pageError = result.events?.find((event) => event.type === "page.error");
  assert.ok(pageError, "expected page.error event");
  assert.deepEqual(result.diagnosis?.secondaryEventIds, [pageError.id]);
  assert.ok((result.diagnosis?.secondaryIssues ?? []).some((issue) => /earlier noise/.test(issue)));
});

test("late-arriving async error from S1 is not attributed to S2 or its diagnosis", async () => {
  const fixedNow = () => new Date("2026-01-02T03:04:10.000Z");
  let drainCalls = 0;
  const page = createPage({
    async click() {
      throw new Error("locator not found: css=#gone");
    },
    async startMonitoring() {},
    async events() {
      drainCalls += 1;
      // Calls: #1 pre-S1, #2 post-S1, #3 pre-S2, #4 post-S2, #5 finally.
      // The async exception from S1 only becomes readable in the post-S2 drain.
      if (drainCalls !== 4) return [];
      return [
        {
          method: "Runtime.exceptionThrown",
          params: {
            timestamp: Date.parse("2026-01-02T03:04:05.000Z"),
            exceptionDetails: {
              text: "Uncaught",
              url: "http://fixture/dashboard.html",
              exception: { type: "object", subtype: "error", description: "Error: async from S1" }
            }
          }
        }
      ];
    }
  });
  const { runtime } = createRuntime(page);
  const testCase: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "goto", value: "/" },
      { id: "S2", action: "click", target: "css=#gone" }
    ],
    assertions: [{ type: "text", expected: "dashboard" }]
  };
  const result = await runCase(testCase, { runtime, now: fixedNow });
  assert.equal(result.status, "failed");
  const pageError = result.events?.find((event) => event.type === "page.error");
  assert.ok(pageError, "expected late async page.error to be collected");
  assert.equal(pageError.stepId, undefined, "late S1 event must not be tagged as S2");
  assert.equal(result.steps[1]?.status, "failed");
  assert.equal(result.steps[1]?.pageLabel, "p1");
  assert.equal(result.diagnosis?.category, "locator_failure");
  assert.equal(result.diagnosis?.confidence, "high");
  assert.deepEqual(result.diagnosis?.relatedEventIds, []);
  assert.deepEqual(result.diagnosis?.secondaryEventIds, [pageError.id]);
  assert.ok((result.diagnosis?.secondaryIssues ?? []).some((issue) => /async from S1/.test(issue)));
});

test("S1 async error 500ms before S2 starts is not attributed to S2", async () => {
  let current = new Date("2026-01-02T03:04:04.000Z");
  const clock = () => current;
  let drainCalls = 0;
  const page = createPage({
    async goto() {
      // S1 finishes at 03:04:05.500.
      current = new Date("2026-01-02T03:04:05.500Z");
    },
    async click() {
      throw new Error("locator not found: css=#gone");
    },
    async startMonitoring() {},
    async events() {
      drainCalls += 1;
      // Call #3 is the pre-S2 drain: advance the clock so S2 starts 500ms
      // after S1 finished, inside the old 1s lookback tolerance.
      if (drainCalls === 3) {
        current = new Date("2026-01-02T03:04:06.000Z");
        return [];
      }
      // The S1 exception is only readable in the post-S2 drain, stamped at
      // 03:04:05.500 (during S1, 500ms before S2 started).
      if (drainCalls === 4) {
        return [
          {
            method: "Runtime.exceptionThrown",
            params: {
              timestamp: Date.parse("2026-01-02T03:04:05.500Z"),
              exceptionDetails: {
                text: "Uncaught",
                url: "http://fixture/dashboard.html",
                exception: { type: "object", subtype: "error", description: "Error: S1 near-boundary" }
              }
            }
          }
        ];
      }
      return [];
    }
  });
  const { runtime } = createRuntime(page);
  const testCase: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "goto", value: "/" },
      { id: "S2", action: "click", target: "css=#gone" }
    ],
    assertions: [{ type: "text", expected: "dashboard" }]
  };
  const result = await runCase(testCase, { runtime, now: clock });
  assert.equal(result.status, "failed");
  const pageError = result.events?.find((event) => event.type === "page.error");
  assert.ok(pageError, "expected near-boundary page.error to be collected");
  assert.equal(pageError.stepId, undefined, "500ms lookback must not attribute S1 error to S2");
  assert.equal(result.diagnosis?.category, "locator_failure");
  assert.equal(result.diagnosis?.confidence, "high");
  assert.deepEqual(result.diagnosis?.relatedEventIds, []);
  assert.deepEqual(result.diagnosis?.secondaryEventIds, [pageError.id]);
  assert.ok((result.diagnosis?.secondaryIssues ?? []).some((issue) => /S1 near-boundary/.test(issue)));
});
