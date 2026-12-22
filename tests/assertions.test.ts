import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAssertion } from "../src/assertions/engine.js";
import type { EgoPageAdapter } from "../src/ego/contracts.js";

const page: EgoPageAdapter = {
  async goto() {},
  async snapshot() { return "snapshot"; },
  async getText() { return "欢迎进入工作台"; },
  async click() {},
  async fill() {},
  async isVisible() { return true; },
  async count() { return 3; },
  async currentUrl() { return "https://example.test/dashboard"; },
  async screenshot() {}
};

test("text assertion passes when expected text is present", async () => {
  const result = await evaluateAssertion(page, { type: "text", expected: "工作台" });
  assert.equal(result.status, "passed");
});

test("url assertion fails when exact URL differs", async () => {
  const result = await evaluateAssertion(page, {
    type: "url", expected: "https://example.test/login", mode: "equals"
  });
  assert.equal(result.status, "failed");
});

test("count assertion compares exact count", async () => {
  const result = await evaluateAssertion(page, { type: "count", target: "role:row", expected: 3 });
  assert.equal(result.status, "passed");
});
