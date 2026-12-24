import path from "node:path";
import { runCase } from "../src/core/runner.js";
import type { TestCase } from "../src/core/types.js";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { FileResultStore } from "../src/storage/run-store.js";
import { createRunLayout, ensureRunLayout } from "../src/reporting/run-layout.js";
import { startP4FixtureServer } from "./p4-smoke/serve.js";

/**
 * P4 acceptance smoke:
 * collect real CDP network and console events during a real Ego run,
 * normalize them into TestEvent records and persist the run.
 */
async function main(): Promise<void> {
  const info = await inspectEgoRuntime();
  console.log(`Ego: ${info.installed ? `ego-browser ${info.version ?? "unknown"}` : "not installed"}`);
  const fixture = await startP4FixtureServer();
  const runtime = await EgoLiveRuntime.create({ runtimeVersion: info.version ?? "unknown" });
  const layout = createRunLayout({ name: "p4-smoke" });
  await ensureRunLayout(layout);
  const evidenceDir = layout.runRoot;

  const testCase: TestCase = {
    id: "P4-SMOKE-001",
    title: "P4 网络与控制台事件采集冒烟",
    project: "autoqa",
    environment: "local-fixture",
    priority: "P1",
    risk: "safe",
    steps: [
      { id: "S1", action: "goto", value: "/events.html" },
      { id: "S2", action: "click", target: "css=#load-btn" },
      { id: "S3", action: "wait", target: "加载完成", timeoutMs: 5_000 }
    ],
    assertions: [
      { type: "text", expected: "加载完成", mode: "contains" },
      { type: "text", expected: "status:500", mode: "contains" },
      { type: "text", expected: "refused", mode: "contains" },
      { type: "visible", target: "css=#load-btn" }
    ]
  };

  let exitCode = 0;
  try {
    const result = await runCase(testCase, { runtime, baseUrl: fixture.baseUrl, evidenceDir });
    const saved = await new FileResultStore(path.join(layout.runRoot, "runs")).save(result);
    const events = result.events ?? [];
    const counts: Record<string, number> = {};
    for (const event of events) counts[event.type] = (counts[event.type] ?? 0) + 1;

    console.log(`\nStatus: ${result.status} (${result.durationMs}ms)`);
    console.log("Steps:");
    for (const step of result.steps) {
      console.log(`  - [${step.status}] ${step.stepId}${step.message ? `: ${step.message}` : ""}`);
    }
    console.log("Assertions:");
    for (const assertion of result.assertions) {
      console.log(`  - [${assertion.status}] ${assertion.assertion.type}: ${assertion.message}`);
    }
    console.log(`Events (${events.length}):`);
    for (const [type, count] of Object.entries(counts)) {
      console.log(`  - ${type}: ${count}`);
    }
    for (const event of events) {
      const detail = [
        event.method,
        event.url,
        event.status !== undefined ? `status=${event.status}` : undefined,
        event.message
      ].filter(Boolean).join(" ");
      console.log(`    [${event.type}]${event.stepId ? ` (${event.stepId})` : ""} ${detail}`);
    }
    if (result.diagnosis) {
      console.log(`Diagnosis: [${result.diagnosis.category}] ${result.diagnosis.summary}`);
    }
    console.log(`Saved run: ${saved.resultPath}`);
    if (saved.eventsPath) console.log(`Events file: ${saved.eventsPath}`);

    const hasHttp500 = events.some(
      (event) => event.type === "network.response" && event.status === 500 && (event.url ?? "").includes("/api/fail")
    );
    const hasNetworkFailure = events.some(
      (event) => event.type === "network.failed" && event.metadata?.canceled !== true
    );
    const hasConsoleError = events.some((event) => event.type === "console.error" && (event.message ?? "").includes("p4-error"));
    const hasPageError = events.some((event) => event.type === "page.error" && (event.message ?? "").includes("p4-uncaught"));
    if (!hasHttp500) { console.error("Missing HTTP 500 network.response event"); exitCode = 1; }
    if (!hasNetworkFailure) { console.error("Missing network.failed event"); exitCode = 1; }
    if (!hasConsoleError) { console.error("Missing console.error event"); exitCode = 1; }
    if (!hasPageError) { console.error("Missing page.error event"); exitCode = 1; }
    if (result.status !== "passed") {
      if (result.error) console.error(`Error: ${result.error}`);
      exitCode = 1;
    }
  } finally {
    await runtime.close();
    await fixture.close();
  }
  process.exitCode = exitCode;
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.stack ?? cause.message : String(cause));
  process.exitCode = 1;
});
