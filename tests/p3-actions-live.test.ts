import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCase } from "../src/core/runner.js";
import type { TestCase } from "../src/core/types.js";
import type { EgoPageAdapter } from "../src/ego/contracts.js";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { startP3FixtureServer } from "../examples/p3-smoke/serve.js";

const runtimeInfo = await inspectEgoRuntime();
const liveTestOptions = runtimeInfo.installed
  ? {}
  : { skip: "ego-browser is not installed in PATH; live P3 tests skipped" };

const uploadPath = fileURLToPath(new URL("../../examples/p3-smoke/sample-upload.txt", import.meta.url));

async function waitForText(page: EgoPageAdapter, expected: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastText = "";
  while (Date.now() < deadline) {
    lastText = await page.getText();
    if (lastText.includes(expected)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Page text did not include "${expected}". Actual: ${lastText.slice(0, 400)}`);
}

test(
  "live ego adapter executes select, check, upload, waitSelector, scroll, dialogs and newPage",
  liveTestOptions,
  async () => {
    const fixture = await startP3FixtureServer();
    const runtime = await EgoLiveRuntime.create({ runtimeVersion: runtimeInfo.version ?? "unknown" });
    let task: Awaited<ReturnType<EgoLiveRuntime["createTaskSpace"]>> | undefined;
    try {
      task = await runtime.createTaskSpace(`autoqa-p3-adapter-${Date.now()}`);
      const page = task.page("p1");
      await page.goto(`${fixture.baseUrl}/form.html`);

      const maskedCount = await page.maskSensitive?.(['input[type="password"]']);
      assert.equal(maskedCount, 1);
      if (!page.evaluate) throw new Error("live adapter does not expose evaluate");
      assert.equal(
        await page.evaluate<boolean>(() => Boolean(document.getElementById("__autoqa_redaction_layer__"))),
        true
      );
      await page.unmaskSensitive?.();
      assert.equal(
        await page.evaluate<boolean>(() => Boolean(document.getElementById("__autoqa_redaction_layer__"))),
        false
      );

      await page.select?.("css=#color", { label: "蓝色" });
      await waitForText(page, "已选择:blue");

      assert.equal(await page.isChecked?.("css=#agree"), false);
      await page.click("css=#agree");
      await waitForText(page, "已同意");
      assert.equal(await page.isChecked?.("css=#agree"), true);

      await page.setInputFiles?.("css=#file", [uploadPath]);
      await waitForText(page, "已上传:sample-upload.txt");

      await page.click("css=#delayed-btn");
      await page.waitForSelector?.("css=#delayed", { state: "visible", timeoutMs: 3_000 });
      await waitForText(page, "延迟内容已加载");

      await page.scroll?.({ direction: "bottom" });
      await waitForText(page, "已滚动");
      if (!page.evaluate) throw new Error("live adapter does not expose evaluate");
      const scrollY = await page.evaluate<number>(() => window.scrollY);
      assert.ok(scrollY > 100, `expected page to scroll, got scrollY=${scrollY}`);

      await page.click("css=#alert-btn");
      assert.equal(await page.acceptDialog?.(), true);
      await waitForText(page, "accepted");

      await page.click("css=#alert-btn");
      assert.equal(await page.dismissDialog?.(), true);
      await waitForText(page, "dismissed");

      const page2 = await task.newPage?.();
      assert.ok(page2, "task.newPage did not return a page");
      await page2.goto(`${fixture.baseUrl}/page2.html`);
      assert.equal(await page2.title?.(), "AutoQA P3 第二页");
      assert.match(await page2.getText(), /第二页内容/);
      await page2.close?.();
      await page.close?.();
    } finally {
      try { await task?.finish({ keep: [] }); } catch { /* cleanup */ }
      try { await runtime.close(); } catch { /* cleanup */ }
      await fixture.close();
    }
  }
);

test(
  "live runner executes the P3 action flow end-to-end with evidence",
  liveTestOptions,
  async () => {
    const fixture = await startP3FixtureServer();
    const evidenceDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-p3-evidence-"));
    const runtime = await EgoLiveRuntime.create({ runtimeVersion: runtimeInfo.version ?? "unknown" });
    try {
      const testCase: TestCase = {
        id: `LIVE-P3-${Date.now()}`,
        title: "Live P3 action flow",
        project: "autoqa",
        environment: "local-fixture",
        priority: "P1",
        risk: "safe",
        steps: [
          { id: "S1", action: "goto", value: "/form.html" },
          { id: "S2", action: "select", target: "css=#color", value: { label: "绿色" }, timeoutMs: 3_000 },
          { id: "S3", action: "wait", target: "已选择:green", timeoutMs: 5_000 },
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
          { id: "S24", action: "wait", target: "AutoQA P3 动作夹具", timeoutMs: 5_000 },
          { id: "S25", action: "uncheck", target: "css=#agree" },
          { id: "S26", action: "wait", target: "未同意", timeoutMs: 5_000 }
        ],
        assertions: [
          { type: "text", expected: "dismissed", mode: "contains" },
          { type: "text", expected: "已滚动", mode: "contains" },
          { type: "visible", target: "css=#delayed" },
          { type: "count", target: "css=#color", expected: 1 },
          { type: "url", expected: "form.html", mode: "contains" }
        ]
      };

      const result = await runCase(testCase, { runtime, baseUrl: fixture.baseUrl, evidenceDir });
      assert.equal(
        result.status,
        "passed",
        result.error ?? result.steps.map((step) => `${step.stepId}:${step.message ?? "ok"}`).join("; ") +
          " | assertions: " +
          result.assertions.map((item) => `${item.status}:${item.message}`).join("; ")
      );
      assert.equal(result.steps.length, 26);
      assert.ok(result.steps.every((step) => step.status === "passed"));
      assert.ok(result.assertions.every((assertion) => assertion.status === "passed"));

      const screenshot = result.evidence.find((item) => item.kind === "screenshot");
      const snapshot = result.evidence.find((item) => item.kind === "snapshot");
      assert.ok(screenshot?.path);
      assert.ok(snapshot?.path);
      await access(screenshot.path);
      await access(snapshot.path);
      const snapshotText = await readFile(snapshot.path, "utf8");
      assert.match(snapshotText, /AutoQA P3 动作夹具/);
    } finally {
      await runtime.close();
      await fixture.close();
      await rm(evidenceDir, { recursive: true, force: true });
    }
  }
);
