import test from "node:test";
import assert from "node:assert/strict";
import { classifyFailure, type FailureSignals } from "../src/judgment/failure-classifier.js";
import { buildFailureContext } from "../src/judgment/failure-context.js";
import type { TestEvent } from "../src/events/types.js";

function event(id: string, type: TestEvent["type"], fields: Partial<TestEvent> = {}): TestEvent {
  return {
    id,
    runId: "r1",
    caseId: "C1",
    type,
    timestamp: "2026-01-02T03:04:05.000Z",
    ...fields
  };
}

function signals(overrides: Partial<FailureSignals> = {}): FailureSignals {
  return { status: "failed", events: [], ...overrides };
}

test("passed cases have no diagnosis", () => {
  assert.equal(classifyFailure(signals({ status: "passed" })), undefined);
  assert.equal(
    buildFailureContext({
      status: "passed",
      steps: [],
      assertions: [],
      events: []
    }),
    undefined
  );
});

test("blocked cases are classified as policy, secret or cancellation failures", () => {
  const policy = buildFailureContext({
    status: "blocked",
    error: "Caution risk is blocked unless the project opts in with allowCaution (--allow-caution)",
    steps: [],
    assertions: [],
    events: [],
    riskDecision: { risk: "caution", allowed: false, reason: "blocked" }
  });
  assert.equal(policy?.category, "policy_blocked");

  const secret = classifyFailure(
    signals({ status: "blocked", error: "Missing environment variable(s) required by test case: QA_PASSWORD (step S2)" })
  );
  assert.equal(secret?.category, "missing_secret");

  const cancelled = classifyFailure(signals({ status: "blocked", error: "Run cancelled by signal" }));
  assert.equal(cancelled?.category, "cancelled");
});

test("browser error events take precedence and are linked as related events", () => {
  const events = [
    event("e1", "page.error", { message: "Error: p4-uncaught" }),
    event("e2", "network.response", { status: 500, method: "GET", url: "http://x/api/fail" }),
    event("e3", "console.error", { message: "p4-error" }),
    event("e4", "network.request", { url: "http://x/api/fail" })
  ];
  const diagnosis = classifyFailure(signals({ events, failedStepId: "S2" }));
  assert.equal(diagnosis?.category, "page_error");
  assert.match(diagnosis?.summary ?? "", /p4-uncaught/);
  assert.equal(diagnosis?.failedStepId, "S2");
  assert.deepEqual(diagnosis?.relatedEventIds, ["e1", "e2", "e3"]);
  assert.deepEqual(diagnosis?.indicators, ["page_error", "http_error", "console_error"]);
});

test("network failures ignore explicitly canceled requests", () => {
  const canceledOnly = classifyFailure(
    signals({
      events: [event("e1", "network.failed", { message: "net::ERR_ABORTED", metadata: { canceled: true } })]
    })
  );
  assert.notEqual(canceledOnly?.category, "network_failure");

  const refused = classifyFailure(
    signals({
      events: [
        event("e1", "network.failed", {
          message: "net::ERR_CONNECTION_REFUSED",
          url: "http://127.0.0.1:1/refused"
        }),
        event("e2", "network.failed", {
          message: "net::ERR_ABORTED",
          metadata: { canceled: true }
        })
      ]
    })
  );
  assert.equal(refused?.category, "network_failure");
  assert.match(refused?.summary ?? "", /ERR_CONNECTION_REFUSED/);
  assert.deepEqual(refused?.relatedEventIds, ["e1"]);
});

test("HTTP errors include method, status, URL and console context", () => {
  const diagnosis = classifyFailure(
    signals({
      events: [
        event("e1", "network.response", {
          status: 500,
          method: "POST",
          url: "http://fixture/api/fail"
        }),
        event("e2", "console.error", { message: "request failed" })
      ]
    })
  );
  assert.equal(diagnosis?.category, "http_error");
  assert.match(diagnosis?.summary ?? "", /HTTP 500 response from POST http:\/\/fixture\/api\/fail/);
  assert.match(diagnosis?.summary ?? "", /1 console error/);
  assert.deepEqual(diagnosis?.relatedEventIds, ["e1", "e2"]);
});

test("console errors, timeouts, locators, assertions and generic step failures are classified", () => {
  assert.equal(
    classifyFailure(signals({ events: [event("e1", "console.error", { message: "boom" })] }))?.category,
    "console_error"
  );
  assert.equal(classifyFailure(signals({ error: "Timed out waiting for text: ok" }))?.category, "timeout");
  assert.equal(
    classifyFailure(signals({ failedStepId: "S1", error: "Locator matched 3 elements" }))?.category,
    "locator_failure"
  );
  const assertion = buildFailureContext({
    status: "failed",
    steps: [
      {
        stepId: "S1",
        status: "passed",
        startedAt: "2026-01-02T03:04:05.000Z",
        finishedAt: "2026-01-02T03:04:06.000Z",
        durationMs: 1000
      }
    ],
    assertions: [
      {
        assertion: { type: "text", expected: "ok" },
        status: "failed",
        message: "页面文本不符合预期"
      }
    ],
    events: []
  });
  assert.equal(assertion?.category, "assertion_failure");
  assert.match(assertion?.summary ?? "", /Assertion failed/);

  const stepFailure = classifyFailure(signals({ failedStepId: "S3", error: "click failed" }));
  assert.equal(stepFailure?.category, "step_failure");
  assert.equal(stepFailure?.failedStepId, "S3");

  const unknown = classifyFailure(signals({}));
  assert.equal(unknown?.category, "unknown");
});
