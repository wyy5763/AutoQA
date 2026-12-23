import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCase } from "../src/core/runner.js";
import type { TestCase } from "../src/core/types.js";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";

const runtimeInfo = await inspectEgoRuntime();
const liveTestOptions = runtimeInfo.installed
  ? {}
  : { skip: "ego-browser is not installed in PATH; live Ego tests skipped" };

const fixtureUrl = new URL("../../examples/p1-smoke/login.html", import.meta.url);

async function withFixtureServer<T>(fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const html = await readFile(fixtureUrl, "utf8");
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture server did not bind");
  try {
    return await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test(
  "live ego runtime runs a real form flow with deterministic assertions",
  liveTestOptions,
  async () => {
    const evidenceDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-live-evidence-"));
    const runtime = await EgoLiveRuntime.create({ runtimeVersion: runtimeInfo.version ?? "unknown" });
    try {
      await withFixtureServer(async (baseUrl) => {
        const testCase: TestCase = {
          id: `LIVE-FLOW-${Date.now()}`,
          title: "Live Ego login flow",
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

        const result = await runCase(testCase, { runtime, baseUrl, evidenceDir });
        assert.equal(result.status, "passed", result.error ?? JSON.stringify(result.assertions));
        assert.equal(result.steps.length, 5);
        assert.ok(result.steps.every((step) => step.status === "passed"));
        assert.equal(result.assertions.length, 4);
        assert.ok(result.assertions.every((assertion) => assertion.status === "passed"));

        const screenshot = result.evidence.find((item) => item.kind === "screenshot");
        const snapshot = result.evidence.find((item) => item.kind === "snapshot");
        assert.ok(screenshot?.path, "screenshot evidence was not recorded");
        assert.ok(snapshot?.path, "snapshot evidence was not recorded");
        await access(screenshot.path);
        await access(snapshot.path);
        const snapshotText = await readFile(snapshot.path, "utf8");
        assert.match(snapshotText, /登录成功/);
        assert.match(snapshotText, /role:button/);
      });
    } finally {
      await runtime.close();
      await rm(evidenceDir, { recursive: true, force: true });
    }
  }
);

test(
  "live ego adapter verifies snapshot, title, visibility, count and finish lifecycle",
  liveTestOptions,
  async () => {
    const runtime = await EgoLiveRuntime.create({ runtimeVersion: runtimeInfo.version ?? "unknown" });
    const task = await runtime.createTaskSpace(`autoqa-live-adapter-${Date.now()}`);
    try {
      await withFixtureServer(async (baseUrl) => {
        const page = task.page("p1");
        await page.goto(`${baseUrl}/login.html`);
        assert.equal(await page.title?.(), "AutoQA P1 登录");
        await page.fill("css=#username", "qa-user");
        await page.fill("css=#password", "qa-pass");
        assert.equal(await page.isVisible("css=#welcome"), false);
        await page.click('role:button[name="登录"]');
        assert.equal(await page.isVisible("css=#welcome"), true);
        assert.equal(await page.count("role:button"), 2);
        assert.equal(await page.count('role:button[name="登录"]'), 1);
        assert.equal(await page.count("css=#welcome"), 1);
        assert.match(await page.currentUrl(), /#dashboard$/);
        assert.match(await page.snapshot({ scope: "full_page" }), /欢迎进入 AutoQA 控制台/);
        await page.close?.();
      });
    } finally {
      await task.finish({ keep: [] });
      await runtime.close();
    }
  }
);
