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
  assert.equal(unknown?.confidence, "low");
});

test("unrelated browser errors from earlier steps do not override locator failures", () => {
  const diagnosis = classifyFailure(
    signals({
      failedStepId: "S3",
      failedStepMessage: "Step S3: element not found: css=#missing",
      failedWindow: {
        startedAt: "2026-01-02T03:04:10.000Z",
        finishedAt: "2026-01-02T03:04:11.000Z"
      },
      failedPageLabel: "p1",
      events: [
        event("e1", "page.error", {
          stepId: "S1",
          message: "Error: unrelated",
          metadata: { pageLabel: "p1" }
        }),
        event("e2", "console.error", {
          stepId: "S1",
          message: "unrelated boom",
          metadata: { pageLabel: "p1" }
        })
      ]
    })
  );
  assert.equal(diagnosis?.category, "locator_failure");
  assert.match(diagnosis?.summary ?? "", /Element\/locator failure/);
  assert.equal(diagnosis?.confidence, "high");
  assert.deepEqual(diagnosis?.relatedEventIds, []);
  assert.deepEqual(diagnosis?.secondaryEventIds, ["e1", "e2"]);
  assert.ok((diagnosis?.secondaryIssues ?? []).some((issue) => /unrelated/.test(issue)));
});

test("events from other pages are not linked to the failed step", () => {
  const diagnosis = classifyFailure(
    signals({
      failedStepId: "S2",
      failedWindow: {
        startedAt: "2026-01-02T03:04:05.000Z",
        finishedAt: "2026-01-02T03:04:06.000Z"
      },
      failedPageLabel: "p1",
      events: [
        event("e1", "page.error", {
          stepId: "S2",
          message: "Error: other page",
          metadata: { pageLabel: "p2" }
        }),
        event("e2", "network.failed", {
          stepId: "S2",
          message: "net::ERR_CONNECTION_REFUSED",
          url: "http://fixture/api/refused",
          metadata: { pageLabel: "p1" }
        })
      ]
    })
  );
  assert.equal(diagnosis?.category, "network_failure");
  assert.equal(diagnosis?.primaryEventId, "e2");
  assert.equal(diagnosis?.confidence, "high");
  assert.deepEqual(diagnosis?.relatedEventIds, ["e2"]);
  assert.deepEqual(diagnosis?.secondaryEventIds, ["e1"]);
  assert.ok((diagnosis?.secondaryIssues ?? []).some((issue) => /other page/.test(issue)));
});

test("unassigned events are correlated to the failed step time window", () => {
  const diagnosis = classifyFailure(
    signals({
      failedStepId: "S2",
      failedWindow: {
        startedAt: "2026-01-02T03:04:05.000Z",
        finishedAt: "2026-01-02T03:04:06.000Z"
      },
      failedPageLabel: "p1",
      events: [
        event("e1", "page.error", {
          timestamp: "2026-01-02T03:04:05.500Z",
          message: "Error: during step",
          metadata: { pageLabel: "p1" }
        }),
        event("e2", "page.error", {
          timestamp: "2026-01-02T03:05:00.000Z",
          message: "Error: far away",
          metadata: { pageLabel: "p1" }
        })
      ]
    })
  );
  assert.equal(diagnosis?.category, "page_error");
  assert.match(diagnosis?.summary ?? "", /during step/);
  assert.equal(diagnosis?.confidence, "medium");
  assert.deepEqual(diagnosis?.relatedEventIds, ["e1"]);
  assert.deepEqual(diagnosis?.secondaryEventIds, ["e2"]);
});

test("assertion event diagnoses use case-level correlation and medium confidence", () => {
  const diagnosis = buildFailureContext({
    status: "failed",
    steps: [
      {
        stepId: "S1",
        status: "passed",
        startedAt: "2026-01-02T03:04:05.000Z",
        finishedAt: "2026-01-02T03:04:06.000Z",
        durationMs: 1000,
        pageLabel: "p1"
      }
    ],
    assertions: [
      { assertion: { type: "text", expected: "ok" }, status: "failed", message: "页面文本不符合预期" }
    ],
    events: [
      event("e1", "console.error", {
        stepId: "S1",
        message: "boom",
        metadata: { pageLabel: "p1" }
      })
    ],
    pageLabel: "p1"
  });
  assert.equal(diagnosis?.category, "console_error");
  assert.equal(diagnosis?.confidence, "medium");
  assert.deepEqual(diagnosis?.relatedEventIds, ["e1"]);
});

test("buildFailureContext passes failed step page label, window and step message to diagnosis", () => {
  const diagnosis = buildFailureContext({
    status: "failed",
    steps: [
      {
        stepId: "S1",
        status: "passed",
        startedAt: "2026-01-02T03:04:01.000Z",
        finishedAt: "2026-01-02T03:04:02.000Z",
        durationMs: 1000,
        pageLabel: "p1"
      },
      {
        stepId: "S2",
        status: "failed",
        startedAt: "2026-01-02T03:04:05.000Z",
        finishedAt: "2026-01-02T03:04:06.000Z",
        durationMs: 1000,
        pageLabel: "p1",
        message: "Step S2: locator matched 2 elements"
      }
    ],
    assertions: [],
    events: [
      event("e1", "page.error", {
        stepId: "S1",
        message: "Error: earlier step",
        metadata: { pageLabel: "p1" }
      }),
      event("e2", "console.error", {
        stepId: "S2",
        timestamp: "2026-01-02T03:04:05.500Z",
        message: "same step error",
        metadata: { pageLabel: "p1" }
      })
    ],
    pageLabel: "p1"
  });
  assert.equal(diagnosis?.category, "locator_failure");
  assert.equal(diagnosis?.failedStepId, "S2");
  assert.deepEqual(diagnosis?.relatedEventIds, []);
  assert.deepEqual(diagnosis?.secondaryEventIds, ["e2", "e1"]);
  assert.ok((diagnosis?.secondaryIssues ?? []).some((issue) => /same step error/.test(issue)));
  assert.ok((diagnosis?.secondaryIssues ?? []).some((issue) => /earlier step/.test(issue)));
});
