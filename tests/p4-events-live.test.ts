import test from "node:test";
import assert from "node:assert/strict";
import { runCase } from "../src/core/runner.js";
import type { TestCase } from "../src/core/types.js";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { startP4FixtureServer } from "../examples/p4-smoke/serve.js";

const runtimeInfo = await inspectEgoRuntime();
const liveTestOptions = runtimeInfo.installed
  ? {}
  : { skip: "ego-browser is not installed in PATH; live P4 tests skipped" };

test(
  "live runner collects and normalizes network and console events",
  liveTestOptions,
  async () => {
    const fixture = await startP4FixtureServer();
    const runtime = await EgoLiveRuntime.create({ runtimeVersion: runtimeInfo.version ?? "unknown" });
    try {
      const runId = `run-live-p4-${Date.now()}`;
      const testCase: TestCase = {
        id: `LIVE-P4-${Date.now()}`,
        title: "Live P4 event collection",
        project: "autoqa",
        environment: "local-fixture",
        priority: "P1",
        risk: "safe",
        steps: [
          { id: "S1", action: "goto", value: "/events.html" },
          { id: "S2", action: "click", target: "css=#load-btn" },
          { id: "S3", action: "wait", target: "加载完成", timeoutMs: 8_000 }
        ],
        assertions: [
          { type: "text", expected: "加载完成", mode: "contains" },
          { type: "text", expected: "status:500", mode: "contains" },
          { type: "text", expected: "refused", mode: "contains" },
          { type: "visible", target: "css=#load-btn" }
        ]
      };
      const result = await runCase(testCase, { runtime, baseUrl: fixture.baseUrl, runId });
      assert.equal(
        result.status,
        "passed",
        result.error ?? result.assertions.map((item) => `${item.status}:${item.message}`).join("; ")
      );
      assert.equal(result.diagnosis, undefined);
      const events = result.events ?? [];
      assert.ok(events.length > 0, "expected normalized browser events");
      assert.ok(events.every((event) => event.runId === runId));
      assert.ok(events.every((event) => event.caseId === testCase.id));

      const requests = events.filter((event) => event.type === "network.request");
      assert.ok(requests.some((event) => (event.url ?? "").includes("/api/ok") && event.method === "GET"));
      assert.ok(requests.some((event) => (event.url ?? "").includes("/api/fail")));
      assert.ok(requests.some((event) => (event.url ?? "").includes("/refused")));

      const responses = events.filter((event) => event.type === "network.response");
      assert.ok(responses.some((event) => (event.url ?? "").includes("/api/ok") && event.status === 200));
      const failResponse = responses.find((event) => (event.url ?? "").includes("/api/fail"));
      assert.equal(failResponse?.status, 500);
      assert.equal(typeof failResponse?.durationMs, "number");

      const networkFailure = events.find(
        (event) => event.type === "network.failed" && event.metadata?.canceled !== true
      );
      assert.ok(networkFailure, "expected a non-canceled network.failed event");
      assert.match(networkFailure.message ?? "", /ERR_/);

      const consoleError = events.find(
        (event) => event.type === "console.error" && (event.message ?? "").includes("p4-error")
      );
      assert.ok(consoleError, "expected console.error event");
      assert.ok(events.some((event) => event.type === "console.warning" && (event.message ?? "").includes("p4-warn")));
      assert.ok(events.some((event) => event.type === "console.log" && (event.message ?? "").includes("p4-log")));

      const pageError = events.find(
        (event) => event.type === "page.error" && (event.message ?? "").includes("p4-uncaught")
      );
      assert.ok(pageError, "expected page.error event for uncaught exception");
      assert.ok(consoleError.stepId === "S2" || consoleError.stepId === "S3");
      assert.ok(pageError.stepId === "S2" || pageError.stepId === "S3");

      const quietCase: TestCase = {
        id: `LIVE-P4-QUIET-${Date.now()}`,
        title: "Live P4 monitoring disabled",
        project: "autoqa",
        environment: "local-fixture",
        priority: "P1",
        risk: "safe",
        steps: [{ id: "S1", action: "goto", value: "/events.html" }],
        assertions: [{ type: "text", expected: "加载数据", mode: "contains" }]
      };
      const quiet = await runCase(quietCase, { runtime, baseUrl: fixture.baseUrl, monitor: false });
      assert.equal(quiet.status, "passed", quiet.error);
      assert.deepEqual(quiet.events, []);
    } finally {
      await runtime.close();
      await fixture.close();
    }
  }
);

test(
  "live runner diagnoses a failed case with collected page errors",
  liveTestOptions,
  async () => {
    const fixture = await startP4FixtureServer();
    const runtime = await EgoLiveRuntime.create({ runtimeVersion: runtimeInfo.version ?? "unknown" });
    try {
      const testCase: TestCase = {
        id: `LIVE-P4-FAIL-${Date.now()}`,
        title: "Live P4 failure diagnosis",
        project: "autoqa",
        environment: "local-fixture",
        priority: "P1",
        risk: "safe",
        steps: [
          { id: "S1", action: "goto", value: "/events.html" },
          { id: "S2", action: "click", target: "css=#load-btn" },
          { id: "S3", action: "wait", target: "加载完成", timeoutMs: 8_000 }
        ],
        assertions: [{ type: "text", expected: "这段文本不存在", mode: "contains" }]
      };
      const result = await runCase(testCase, { runtime, baseUrl: fixture.baseUrl });
      assert.equal(result.status, "failed");
      assert.equal(result.assertions[0]?.status, "failed");
      assert.equal(result.diagnosis?.category, "page_error");
      assert.match(result.diagnosis?.summary ?? "", /p4-uncaught/);
      assert.ok((result.diagnosis?.relatedEventIds.length ?? 0) > 0);
      const eventIds = new Set((result.events ?? []).map((event) => event.id));
      for (const id of result.diagnosis?.relatedEventIds ?? []) {
        assert.ok(eventIds.has(id), `related event ${id} should exist in result.events`);
      }
    } finally {
      await runtime.close();
      await fixture.close();
    }
  }
);
