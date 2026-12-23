import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCase } from "../src/core/runner.js";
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

function createRuntime(options: {
  page?: EgoPageAdapter;
  pages?: Record<string, EgoPageAdapter>;
  newPage?: () => Promise<EgoPageAdapter>;
} = {}): { runtime: EgoRuntimeAdapter; state: { created: number; finished: number } } {
  const pages: Record<string, EgoPageAdapter> = options.pages ?? { p1: options.page ?? createPage() };
  const state = { created: 0, finished: 0 };
  const task: EgoTaskSpaceAdapter = {
    id: "task-test",
    page(label = "p1") {
      const found = pages[label];
      if (!found) throw new Error(`No fake page for label ${label}`);
      return found;
    },
    ...(options.newPage ? { newPage: options.newPage } : {}),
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
    }
  };
  return { runtime, state };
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
  const { runtime, state } = createRuntime();
  const result = await runCase(baseCase, { runtime });
  assert.equal(result.status, "passed");
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0]?.attempts, 1);
  assert.equal(result.assertions[0]?.status, "passed");
  assert.equal(result.riskDecision?.allowed, true);
  assert.equal(state.finished, 1);
});

test("runner marks the case failed when an assertion fails", async () => {
  const { runtime, state } = createRuntime();
  const testCase: TestCase = {
    ...baseCase,
    assertions: [{ type: "text", expected: "missing" }]
  };
  const result = await runCase(testCase, { runtime });
  assert.equal(result.status, "failed");
  assert.equal(result.assertions[0]?.status, "failed");
  assert.equal(state.finished, 1);
});

test("runner blocks invalid cases before creating an Ego task space", async () => {
  const { runtime, state } = createRuntime();
  const invalid: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "goto", value: "/" },
      { id: "S1", action: "wait", target: "ok" }
    ]
  };
  await assert.rejects(
    () => runCase(invalid, { runtime }),
    (error: unknown) => error instanceof TestCaseValidationError
  );
  assert.equal(state.created, 0);
});

test("runner blocks caution and destructive cases unless opted in with approval", async () => {
  const { runtime, state } = createRuntime();

  const cautionBlocked = await runCase({ ...baseCase, risk: "caution" }, { runtime });
  assert.equal(cautionBlocked.status, "blocked");
  assert.equal(cautionBlocked.riskDecision?.allowed, false);
  assert.match(cautionBlocked.error ?? "", /allowCaution/);
  assert.equal(state.created, 0);

  const destructiveBlocked = await runCase(
    { ...baseCase, risk: "destructive" },
    { runtime, allowCaution: true, approval: { id: "CHG-1" } }
  );
  assert.equal(destructiveBlocked.status, "blocked");
  assert.equal(state.created, 0);

  const cautionAllowed = await runCase(
    { ...baseCase, risk: "caution" },
    { runtime, allowCaution: true, approval: { id: "CHG-2", approvedBy: "qa-lead" } }
  );
  assert.equal(cautionAllowed.status, "passed");
  assert.equal(cautionAllowed.riskDecision?.allowed, true);
  assert.equal(cautionAllowed.riskDecision?.approvalId, "CHG-2");
  assert.equal(cautionAllowed.riskDecision?.approvedBy, "qa-lead");
  assert.equal(state.created, 1);
});

test("runner blocks a case with missing secrets before opening the browser", async () => {
  const { runtime, state } = createRuntime();
  const testCase: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "goto", value: "/login" },
      { id: "S2", action: "fill", target: "css=#password", value: "${QA_PASSWORD}" }
    ]
  };
  const result = await runCase(testCase, { runtime, env: {} });
  assert.equal(result.status, "blocked");
  assert.match(result.error ?? "", /QA_PASSWORD \(step S2\)/);
  assert.equal(result.steps.length, 0);
  assert.equal(state.created, 0);
});

test("runner resolves secrets and redacts step errors, events, results and snapshot evidence", async () => {
  const secret = "s3cr3t-value";
  const events: Array<{ type: string; caseId: string; detail?: unknown }> = [];
  let filledValue = "";
  let capturedSnapshot = "";
  const page = createPage({
    async fill(_target, value) {
      filledValue = value;
    },
    async click() {
      throw new Error(`login failed for ${secret}`);
    },
    async snapshot() {
      capturedSnapshot = `snapshot token=${secret}`;
      return capturedSnapshot;
    }
  });
  const { runtime } = createRuntime({ page });
  const evidenceDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-runner-evidence-"));
  try {
    const testCase: TestCase = {
      ...baseCase,
      steps: [
        { id: "S1", action: "goto", value: "https://example.test/login" },
        { id: "S2", action: "fill", target: "css=#password", value: "${QA_PASSWORD}" },
        { id: "S3", action: "click", target: "css=#submit" }
      ],
      assertions: [{ type: "text", expected: "ok" }]
    };
    const result = await runCase(testCase, {
      runtime,
      evidenceDir,
      env: { QA_PASSWORD: secret },
      onEvent: (event) => events.push(event)
    });

    assert.equal(filledValue, secret);
    assert.equal(result.status, "failed");
    assert.match(result.steps[2]?.message ?? "", /login failed for \*\*\*/);
    assert.match(result.error ?? "", /login failed for \*\*\*/);
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.ok(!JSON.stringify(events).includes(secret));
    assert.ok(events.some((event) => event.type === "step:start" && JSON.stringify(event.detail).includes("***")));

    const snapshot = result.evidence.find((item) => item.kind === "snapshot");
    assert.ok(snapshot?.path);
    const snapshotText = await readFile(snapshot.path, "utf8");
    assert.equal(snapshotText, "snapshot token=***");
    assert.ok(!snapshotText.includes(secret));
  } finally {
    await rm(evidenceDir, { recursive: true, force: true });
  }
});

test("runner retries a failing step until it passes and records attempts", async () => {
  let clicks = 0;
  const events: Array<{ type: string }> = [];
  const page = createPage({
    async click() {
      clicks += 1;
      if (clicks < 3) throw new Error(`temporary failure ${clicks}`);
    }
  });
  const { runtime, state } = createRuntime({ page });
  const testCase: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "goto", value: "https://example.test/dashboard" },
      {
        id: "S2",
        action: "click",
        target: "css=#retry",
        retry: { maxAttempts: 3, delayMs: 0, idempotent: true }
      }
    ]
  };
  const result = await runCase(testCase, { runtime, onEvent: (event) => events.push(event) });
  assert.equal(result.status, "passed");
  assert.equal(clicks, 3);
  assert.equal(result.steps[1]?.attempts, 3);
  assert.equal(events.filter((event) => event.type === "step:retry").length, 2);
  assert.equal(state.finished, 1);
});

test("runner reports the final failed attempt after retries are exhausted", async () => {
  let clicks = 0;
  const page = createPage({
    async click() {
      clicks += 1;
      throw new Error(`permanent failure ${clicks}`);
    }
  });
  const { runtime, state } = createRuntime({ page });
  const testCase: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "click", target: "css=#retry", retry: { maxAttempts: 2, delayMs: 0, idempotent: true } }
    ]
  };
  const result = await runCase(testCase, { runtime });
  assert.equal(result.status, "failed");
  assert.equal(clicks, 2);
  assert.equal(result.steps[0]?.attempts, 2);
  assert.match(result.steps[0]?.message ?? "", /permanent failure 2/);
  assert.equal(state.finished, 1);
});

test("runner dispatches P3 actions across pages and closes every opened page", async () => {
  const calls: string[] = [];
  let checked = false;
  const page1 = createPage({
    async goto(url) {
      calls.push(`p1.goto:${url}`);
    },
    async getText() {
      return "第一页 dashboard";
    },
    async currentUrl() {
      return "http://fixture/form.html";
    },
    async select(target, value, options) {
      calls.push(`p1.select:${target}:${JSON.stringify(value)}:${options?.timeoutMs}`);
    },
    async isChecked(target) {
      calls.push(`p1.isChecked:${target}`);
      return checked;
    },
    async click(target) {
      calls.push(`p1.click:${target}`);
      if (target === "css=#agree") checked = !checked;
    },
    async setInputFiles(target, paths) {
      calls.push(`p1.upload:${target}:${paths.join("|")}`);
    },
    async waitForSelector(target, options) {
      calls.push(`p1.waitSelector:${target}:${options?.state}:${options?.timeoutMs}`);
    },
    async scroll(options) {
      calls.push(`p1.scroll:${JSON.stringify(options)}`);
    },
    async acceptDialog(text) {
      calls.push(`p1.accept:${text}`);
      return true;
    },
    async dismissDialog() {
      calls.push("p1.dismiss");
      return true;
    },
    async close() {
      calls.push("p1.close");
    }
  });
  const page2 = createPage({
    async goto(url) {
      calls.push(`p2.goto:${url}`);
    },
    async getText() {
      return "第二页内容";
    },
    async currentUrl() {
      return "http://fixture/page2.html";
    },
    async close() {
      calls.push("p2.close");
    }
  });
  const { runtime, state } = createRuntime({
    pages: { p1: page1 },
    newPage: async () => page2
  });
  const testCase: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "goto", value: "/form.html" },
      {
        id: "S2",
        action: "select",
        target: "css=#color",
        value: { label: "蓝色" },
        timeoutMs: 1234
      },
      { id: "S3", action: "check", target: "css=#agree" },
      { id: "S4", action: "check", target: "css=#agree" },
      { id: "S5", action: "uncheck", target: "css=#agree" },
      {
        id: "S6",
        action: "upload",
        target: "css=#file",
        value: ["examples/p3-smoke/sample-upload.txt"]
      },
      {
        id: "S7",
        action: "waitSelector",
        target: "css=#delayed",
        state: "visible",
        timeoutMs: 500
      },
      { id: "S8", action: "scroll", value: { direction: "bottom", amount: 200 } },
      { id: "S9", action: "acceptDialog", value: "ok" },
      { id: "S10", action: "dismissDialog" },
      { id: "S11", action: "newPage" },
      { id: "S12", action: "goto", value: "/page2.html" },
      { id: "S13", action: "waitUrl", value: "page2.html", timeoutMs: 1000 },
      { id: "S14", action: "switchPage", value: "p1" },
      { id: "S15", action: "wait", target: "dashboard", timeoutMs: 1000 }
    ],
    assertions: [{ type: "text", expected: "dashboard" }]
  };

  const result = await runCase(testCase, { runtime, baseUrl: "http://fixture" });
  assert.equal(result.status, "passed", result.error ?? result.steps.map((step) => step.message).join("; "));
  assert.equal(result.steps.length, 15);

  assert.ok(calls.includes('p1.select:css=#color:{"label":"蓝色"}:1234'));
  assert.equal(calls.filter((call) => call === "p1.isChecked:css=#agree").length, 3);
  assert.equal(calls.filter((call) => call === "p1.click:css=#agree").length, 2);
  const uploadCall = calls.find((call) => call.startsWith("p1.upload:css=#file:"));
  assert.ok(uploadCall);
  assert.ok(uploadCall.endsWith(path.join("examples", "p3-smoke", "sample-upload.txt")));
  assert.ok(path.isAbsolute(uploadCall.split(":css=#file:")[1] ?? ""));
  assert.ok(calls.includes("p1.waitSelector:css=#delayed:visible:500"));
  assert.ok(calls.includes('p1.scroll:{"direction":"bottom","amount":200}'));
  assert.ok(calls.includes("p1.accept:ok"));
  assert.ok(calls.includes("p1.dismiss"));
  assert.ok(calls.includes("p2.goto:http://fixture/page2.html"));
  assert.ok(calls.includes("p2.close"));
  assert.ok(calls.includes("p1.close"));
  assert.equal(state.finished, 1);
});

test("runner fails dialog steps when no dialog is pending", async () => {
  const page = createPage({
    async acceptDialog() {
      return false;
    }
  });
  const { runtime } = createRuntime({ page });
  const result = await runCase(
    {
      ...baseCase,
      steps: [{ id: "S1", action: "acceptDialog" }]
    },
    { runtime }
  );
  assert.equal(result.status, "failed");
  assert.match(result.steps[0]?.message ?? "", /no pending dialog/);
});

test("runner reports unsupported adapter actions clearly", async () => {
  const { runtime } = createRuntime();
  const result = await runCase(
    {
      ...baseCase,
      steps: [{ id: "S1", action: "newPage" }]
    },
    { runtime }
  );
  assert.equal(result.status, "failed");
  assert.match(result.steps[0]?.message ?? "", /adapter does not support newPage/);
});

test("runner cancels before start and between steps while still finishing the task space", async () => {
  const preAborted = new AbortController();
  preAborted.abort();
  const first = createRuntime();
  const blocked = await runCase(baseCase, { runtime: first.runtime, signal: preAborted.signal });
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.error, "Run cancelled by signal");
  assert.equal(first.state.created, 0);

  const controller = new AbortController();
  let clicked = false;
  const page = createPage({
    async click() {
      clicked = true;
    }
  });
  const second = createRuntime({ page });
  const testCase: TestCase = {
    ...baseCase,
    steps: [
      { id: "S1", action: "goto", value: "https://example.test/dashboard" },
      { id: "S2", action: "click", target: "css=#never" }
    ]
  };
  const result = await runCase(testCase, {
    runtime: second.runtime,
    signal: controller.signal,
    onEvent: (event) => {
      if (event.type === "step:passed" && (event.detail as { stepId?: string })?.stepId === "S1") {
        controller.abort();
      }
    }
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.error, "Run cancelled by signal");
  assert.equal(result.steps.length, 1);
  assert.equal(clicked, false);
  assert.equal(second.state.finished, 1);
});
