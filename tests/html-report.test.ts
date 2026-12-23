import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { renderHtmlReport } from "../src/reporting/html-report.js";
import type { TestResult } from "../src/core/types.js";
import type { TestEvent } from "../src/events/types.js";

function makeEvent(id: string, overrides: Partial<TestEvent>): TestEvent {
  return {
    id,
    runId: "run-report-1",
    caseId: "CASE-REPORT",
    type: "network.request",
    timestamp: "2026-01-02T03:04:05.000Z",
    ...overrides
  };
}

function failedResult(): TestResult {
  return {
    runId: "run-report-1",
    caseId: "CASE-REPORT",
    caseVersion: "abcdef1234567890",
    title: "登录失败 <script>alert(1)</script>",
    project: "demo",
    environment: "test",
    priority: "P1",
    tags: ["smoke", "<tag>"],
    status: "failed",
    startedAt: "2026-01-02T03:04:00.000Z",
    finishedAt: "2026-01-02T03:04:02.500Z",
    durationMs: 2500,
    steps: [
      {
        stepId: "S1",
        status: "passed",
        startedAt: "2026-01-02T03:04:00.000Z",
        finishedAt: "2026-01-02T03:04:01.000Z",
        durationMs: 1000,
        pageLabel: "p1",
        attempts: 1
      },
      {
        stepId: "S2",
        status: "failed",
        startedAt: "2026-01-02T03:04:01.000Z",
        finishedAt: "2026-01-02T03:04:02.000Z",
        durationMs: 1000,
        pageLabel: "p1",
        attempts: 2,
        message: "element <b>not found</b>: css=#submit"
      }
    ],
    assertions: [
      {
        assertion: { type: "text", expected: "仪表盘" },
        status: "failed",
        message: "页面文本不符合预期 <script>bad()</script>"
      }
    ],
    evidence: [
      {
        id: "shot-1",
        kind: "screenshot",
        path: path.join(process.cwd(), "out", "evidence", "shot.png"),
        capturedAt: "2026-01-02T03:04:02.000Z",
        description: "failure screenshot"
      },
      {
        id: "snap-1",
        kind: "snapshot",
        path: path.join(process.cwd(), "out", "evidence", "snap.txt"),
        capturedAt: "2026-01-02T03:04:02.100Z",
        description: "failure snapshot"
      }
    ],
    events: [
      makeEvent("evt-1", {
        type: "page.error",
        stepId: "S1",
        message: "Error: earlier <script>x</script>",
        metadata: { pageLabel: "p1" }
      }),
      makeEvent("evt-2", {
        type: "network.response",
        stepId: "S2",
        method: "POST",
        url: "http://fixture/api/login?token=***",
        status: 500,
        durationMs: 120,
        metadata: { pageLabel: "p1" }
      }),
      makeEvent("evt-3", {
        type: "network.failed",
        stepId: "S2",
        method: "GET",
        url: "http://127.0.0.1:1/refused",
        message: "net::ERR_UNSAFE_PORT",
        metadata: { pageLabel: "p1" }
      }),
      makeEvent("evt-4", {
        type: "network.failed",
        stepId: "S2",
        message: "net::ERR_ABORTED",
        metadata: { pageLabel: "p1", canceled: true }
      }),
      makeEvent("evt-5", {
        type: "console.error",
        stepId: "S2",
        message: "p4-error",
        metadata: { pageLabel: "p1" }
      }),
      makeEvent("evt-6", {
        type: "console.warning",
        stepId: "S2",
        message: "p4-warn",
        metadata: { pageLabel: "p2" }
      }),
      makeEvent("evt-7", {
        type: "network.request",
        stepId: "S1",
        method: "GET",
        url: "http://fixture/login",
        metadata: { pageLabel: "p1" }
      })
    ],
    diagnosis: {
      category: "locator_failure",
      summary: "Element/locator failure: <b>not found</b>",
      failedStepId: "S2",
      relatedEventIds: ["evt-2"],
      secondaryEventIds: ["evt-1"],
      secondaryIssues: ["page.error: Error: earlier <script>x</script> (step S1, page p1)"],
      indicators: ["locator_failure"],
      confidence: "high"
    },
    error: "Step S2 failed: element <b>not found</b>",
    riskDecision: { risk: "safe", allowed: true, reason: "Safe risk is allowed by default" }
  };
}

test("HTML report renders a failed run with diagnosis, evidence and events safely", () => {
  const outputDir = path.join(process.cwd(), "out", "reports");
  const html = renderHtmlReport(failedResult(), {
    outputDir,
    batchId: "batch-A",
    generatedAt: new Date("2026-01-02T04:00:00.000Z")
  });
  assert.match(html, /<!doctype html>/i);
  assert.ok(html.includes("CASE-REPORT"));
  assert.ok(html.includes("batch-A"));
  assert.ok(html.includes("失败诊断"));
  assert.ok(html.includes("locator_failure"));
  assert.ok(html.includes("置信度: high"));
  assert.ok(html.includes("evt-2"));
  assert.ok(html.includes("次要问题 / 相关异常"));
  assert.ok(html.includes("步骤"));
  assert.ok(html.includes("尝试次数"));
  assert.ok(html.includes("断言结果"));
  assert.ok(html.includes("测试证据"));
  assert.ok(html.includes("网络与控制台事件"));
  assert.ok(html.includes("网络失败 1"));
  assert.ok(html.includes("HTTP 错误 1"));
  assert.ok(html.includes("控制台错误 1"));
  assert.ok(html.includes("页面异常 1"));
  assert.ok(html.includes("status=500"));
  assert.ok(html.includes("net::ERR_UNSAFE_PORT"));
  assert.ok(html.includes("p4-warn"));
  assert.ok(html.includes("http://fixture/login"));
  assert.ok(html.includes("../../../evidence/shot.png") || html.includes("../evidence/shot.png"));
  assert.ok(html.includes("<img src=\"../evidence/shot.png\""));

  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!html.includes("<b>not found</b>"));
  assert.ok(html.includes("&lt;b&gt;not found&lt;/b&gt;"));
  assert.ok(!html.includes("Error: earlier <script>x</script>"));
  assert.ok(html.includes("Error: earlier &lt;script&gt;x&lt;/script&gt;"));
  assert.ok(!html.includes("<tag>"));
  assert.ok(html.includes("&lt;tag&gt;"));
});

test("HTML report handles passed runs without diagnosis, events or evidence", () => {
  const passed: TestResult = {
    caseId: "CASE-PASS",
    title: "简单通过用例",
    project: "demo",
    environment: "test",
    status: "passed",
    startedAt: "2026-01-02T03:04:00.000Z",
    finishedAt: "2026-01-02T03:04:00.300Z",
    durationMs: 300,
    steps: [
      {
        stepId: "S1",
        status: "passed",
        startedAt: "2026-01-02T03:04:00.000Z",
        finishedAt: "2026-01-02T03:04:00.200Z",
        durationMs: 200,
        pageLabel: "p1"
      }
    ],
    assertions: [
      {
        assertion: { type: "text", expected: "ok" },
        status: "passed",
        message: "页面文本符合预期"
      }
    ],
    evidence: []
  };
  const html = renderHtmlReport(passed);
  assert.ok(html.includes("status-passed"));
  assert.ok(html.includes("所有步骤与断言均已通过，无失败诊断。"));
  assert.ok(!html.includes('id="diagnosis"'));
  assert.ok(html.includes("无证据文件"));
  assert.ok(html.includes("无事件记录"));
  assert.ok(html.includes("页面文本符合预期"));
});
