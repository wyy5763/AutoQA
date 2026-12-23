import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_MASK_SELECTORS, FileEvidenceManager } from "../src/evidence/manager.js";
import { createRedactor } from "../src/secrets/redact.js";
import type { EgoPageAdapter } from "../src/ego/contracts.js";

function fakePage(overrides: Partial<EgoPageAdapter> = {}): EgoPageAdapter {
  return {
    async goto() {},
    async snapshot() { return "snapshot"; },
    async getText() { return ""; },
    async click() {},
    async fill() {},
    async isVisible() { return true; },
    async count() { return 0; },
    async currentUrl() { return "https://example.test/"; },
    async screenshot() {},
    ...overrides
  };
}

test("screenshot evidence masks sensitive fields before capture and removes overlay afterwards", async () => {
  const calls: string[] = [];
  let receivedSelectors: string[] = [];
  const page = fakePage({
    async maskSensitive(selectors) {
      calls.push("mask");
      receivedSelectors = selectors;
      return 2;
    },
    async unmaskSensitive() {
      calls.push("unmask");
    },
    async screenshot(file) {
      calls.push(`screenshot:${path.basename(file).includes("final") ? "final" : "other"}`);
    }
  });
  const manager = new FileEvidenceManager("unused", createRedactor([]), ["#custom-secret"]);
  const record = await manager.captureScreenshot(page, "CASE-1", "final");
  assert.deepEqual(calls, ["mask", "screenshot:final", "unmask"]);
  assert.ok(receivedSelectors.includes('input[type="password"]'));
  assert.ok(receivedSelectors.includes("#custom-secret"));
  assert.deepEqual(record.metadata, { maskedElements: 2, maskSelectors: receivedSelectors });
  for (const selector of DEFAULT_MASK_SELECTORS) {
    assert.ok(receivedSelectors.includes(selector));
  }
});

test("screenshot evidence removes overlay even when screenshot capture fails", async () => {
  const calls: string[] = [];
  const page = fakePage({
    async maskSensitive() {
      calls.push("mask");
      return 1;
    },
    async unmaskSensitive() {
      calls.push("unmask");
    },
    async screenshot() {
      calls.push("screenshot");
      throw new Error("capture failed");
    }
  });
  const manager = new FileEvidenceManager("unused");
  await assert.rejects(() => manager.captureScreenshot(page, "CASE-2", "failure"), /capture failed/);
  assert.deepEqual(calls, ["mask", "screenshot", "unmask"]);
});

test("screenshot evidence refuses to capture when masking is unsupported", async () => {
  let screenshotCalled = false;
  const page = fakePage({
    async screenshot() {
      screenshotCalled = true;
    }
  });
  const manager = new FileEvidenceManager("unused");
  await assert.rejects(
    () => manager.captureScreenshot(page, "CASE-3", "final"),
    /does not support maskSensitive/
  );
  assert.equal(screenshotCalled, false);
});

test("snapshot evidence redacts secrets from the persisted file", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "autoqa-evidence-test-"));
  try {
    const manager = new FileEvidenceManager(dir, createRedactor(["secret-token"]));
    const page = fakePage({
      async snapshot() {
        return "textbox value=secret-token";
      }
    });
    const record = await manager.captureSnapshot(page, "CASE-4", "final");
    assert.ok(record.path);
    assert.equal(await readFile(record.path, "utf8"), "textbox value=***");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
