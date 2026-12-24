import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { runCase } from "../src/core/runner.js";
import type { TestCase } from "../src/core/types.js";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { createRunLayout, ensureRunLayout } from "../src/reporting/run-layout.js";

/**
 * P1 acceptance smoke:
 * open a real web page in Ego, read its structure, fill a form, click, and
 * decide pass/fail with AutoQA's deterministic assertion engine.
 */
async function main(): Promise<void> {
  const fixtureUrl = new URL("../../examples/p1-smoke/login.html", import.meta.url);
  const html = await readFile(fixtureUrl, "utf8");
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to bind the local P1 fixture server");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const layout = createRunLayout({ name: "p1-smoke" });
  await ensureRunLayout(layout);
  const evidenceDir = layout.runRoot;

  const testCase: TestCase = {
    id: "P1-SMOKE-001",
    title: "真实浏览器登录流程冒烟",
    project: "autoqa",
    environment: "local-fixture",
    priority: "P1",
    risk: "safe",
    steps: [
      { id: "S1", action: "goto", value: "/login.html" },
      { id: "S2", action: "fill", target: "css=#username", value: "qa-user" },
      { id: "S3", action: "fill", target: "css=#password", value: "qa-pass" },
      { id: "S4", action: "click", target: 'role:button[name="登录"]' },
      { id: "S5", action: "wait", target: "登录成功", timeoutMs: 5_000 }
    ],
    assertions: [
      { type: "url", expected: "#dashboard", mode: "contains" },
      { type: "text", expected: "登录成功", mode: "contains" },
      { type: "visible", target: "css=#welcome" },
      { type: "count", target: "role:button", expected: 2 }
    ]
  };

  const info = await inspectEgoRuntime();
  console.log(`Ego: ${info.installed ? `ego-browser ${info.version ?? "unknown"}` : "not installed"}`);
  const runtime = await EgoLiveRuntime.create({ runtimeVersion: info.version ?? "unknown" });
  try {
    const result = await runCase(testCase, { runtime, baseUrl, evidenceDir });
    console.log(`\nStatus: ${result.status} (${result.durationMs}ms)`);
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
    const snapshotEvidence = result.evidence.find((item) => item.kind === "snapshot");
    if (snapshotEvidence?.path) {
      const snapshot = await readFile(snapshotEvidence.path, "utf8");
      console.log("\nSnapshot preview:");
      console.log(snapshot.split(/\r?\n/).slice(0, 16).join("\n"));
    }
    if (result.status !== "passed") {
      if (result.error) console.error(`Error: ${result.error}`);
      process.exitCode = 1;
    }
  } finally {
    await runtime.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.stack ?? cause.message : String(cause));
  process.exitCode = 1;
});
