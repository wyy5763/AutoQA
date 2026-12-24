import path from "node:path";
import { runCase } from "../src/core/runner.js";
import type { TestCase } from "../src/core/types.js";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { FileResultStore } from "../src/storage/run-store.js";
import { createRunLayout, ensureRunLayout } from "../src/reporting/run-layout.js";
import { startP3FixtureServer } from "./p3-smoke/serve.js";

/**
 * P3 acceptance smoke:
 * exercise the expanded DSL actions (select/check/upload/waitSelector/scroll/
 * dialogs/newPage/switchPage) against a real Ego browser, then persist the
 * result and evidence index through the run store.
 */
async function main(): Promise<void> {
  const info = await inspectEgoRuntime();
  console.log(`Ego: ${info.installed ? `ego-browser ${info.version ?? "unknown"}` : "not installed"}`);
  const fixture = await startP3FixtureServer();
  const runtime = await EgoLiveRuntime.create({ runtimeVersion: info.version ?? "unknown" });
  const uploadPath = path.resolve(process.cwd(), "examples", "p3-smoke", "sample-upload.txt");
  const layout = createRunLayout({ name: "p3-smoke" });
  await ensureRunLayout(layout);
  const evidenceDir = layout.runRoot;

  const testCase: TestCase = {
    id: "P3-SMOKE-001",
    title: "P3 扩展动作与安全底座冒烟",
    project: "autoqa",
    environment: "local-fixture",
    priority: "P1",
    risk: "safe",
    steps: [
      { id: "S1", action: "goto", value: "/form.html" },
      { id: "S2", action: "select", target: "css=#color", value: { label: "蓝色" }, timeoutMs: 3_000 },
      { id: "S3", action: "wait", target: "已选择:blue", timeoutMs: 5_000 },
      { id: "S4", action: "check", target: "css=#agree" },
      { id: "S5", action: "wait", target: "已同意", timeoutMs: 5_000 },
      { id: "S6", action: "upload", target: "css=#file", value: [uploadPath] },
      { id: "S7", action: "wait", target: "已上传:sample-upload.txt", timeoutMs: 5_000 },
      { id: "S8", action: "click", target: "css=#delayed-btn" },
      { id: "S9", action: "waitSelector", target: "css=#delayed", state: "visible", timeoutMs: 5_000 },
      { id: "S10", action: "wait", target: "延迟内容已加载", timeoutMs: 5_000 },
      { id: "S11", action: "scroll", value: { direction: "bottom" } },
      { id: "S12", action: "wait", target: "已滚动", timeoutMs: 5_000 },
      { id: "S13", action: "click", target: "css=#alert-btn" },
      { id: "S14", action: "acceptDialog" },
      { id: "S15", action: "wait", target: "accepted", timeoutMs: 5_000 },
      { id: "S16", action: "click", target: "css=#alert-btn" },
      { id: "S17", action: "dismissDialog" },
      { id: "S18", action: "wait", target: "dismissed", timeoutMs: 5_000 },
      { id: "S19", action: "newPage" },
      { id: "S20", action: "goto", value: "/page2.html" },
      { id: "S21", action: "waitUrl", value: "page2.html", timeoutMs: 5_000 },
      { id: "S22", action: "wait", target: "第二页内容", timeoutMs: 5_000 },
      { id: "S23", action: "switchPage", value: "p1" },
      { id: "S24", action: "wait", target: "AutoQA P3 动作夹具", timeoutMs: 5_000 }
    ],
    assertions: [
      { type: "text", expected: "dismissed", mode: "contains" },
      { type: "text", expected: "已滚动", mode: "contains" },
      { type: "visible", target: "css=#delayed" },
      { type: "count", target: "css=#color", expected: 1 }
    ]
  };

  let exitCode = 0;
  try {
    const result = await runCase(testCase, { runtime, baseUrl: fixture.baseUrl, evidenceDir });
    const saved = await new FileResultStore(path.join(layout.runRoot, "runs")).save(result);
    console.log(`\nStatus: ${result.status} (${result.durationMs}ms)`);
    console.log(`Risk: ${result.riskDecision?.risk} allowed=${result.riskDecision?.allowed}`);
    console.log("Steps:");
    for (const step of result.steps) {
      console.log(`  - [${step.status}] ${step.stepId}${step.message ? `: ${step.message}` : ""}`);
    }
    console.log("Assertions:");
    for (const assertion of result.assertions) {
      console.log(`  - [${assertion.status}] ${assertion.assertion.type}: ${assertion.message}`);
    }
    console.log("Evidence:");
    for (const item of result.evidence) {
      console.log(`  - [${item.kind}] ${item.path ?? item.id}`);
    }
    console.log(`Saved run: ${saved.resultPath}`);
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
