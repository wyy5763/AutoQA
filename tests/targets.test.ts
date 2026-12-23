import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeTarget,
  parseCountTarget,
  parseRoleTarget,
  parseTextTarget
} from "../src/ego/targets.js";

test("normalizeTarget maps AutoQA shorthand prefixes to Ego locator forms", () => {
  assert.equal(normalizeTarget('role:button[name="登录"]'), 'loc=role:button[name="登录"]');
  assert.equal(normalizeTarget("css:#username"), "loc=css:#username");
  assert.equal(normalizeTarget("text:登录成功"), "text=登录成功");
  assert.equal(normalizeTarget("xpath://button"), "xpath=//button");
  assert.equal(normalizeTarget("ref:12"), "ref=12");
  assert.equal(normalizeTarget("@21"), "@21");
  assert.equal(normalizeTarget("loc=role:textbox[name=用户名]"), "loc=role:textbox[name=用户名]");
  assert.equal(normalizeTarget("button.primary"), "button.primary");
});

test("normalizeTarget rejects the unsupported Playwright-style label prefix", () => {
  assert.throws(() => normalizeTarget("label:用户名"), /Unsupported target prefix "label:"/);
  assert.throws(() => normalizeTarget("   "), /must not be empty/);
});

test("parseRoleTarget parses exact, contains and unnamed role locators", () => {
  assert.deepEqual(parseRoleTarget('loc=role:button[name="登录"]'), {
    role: "button",
    name: "登录",
    nameMode: "exact"
  });
  assert.deepEqual(parseRoleTarget("loc=role:button[name*='保存']"), {
    role: "button",
    name: "保存",
    nameMode: "contains"
  });
  assert.deepEqual(parseRoleTarget("loc=role:textbox"), {
    role: "textbox",
    nameMode: "exact"
  });
  assert.equal(parseRoleTarget("css=#login"), undefined);
  assert.throws(() => parseRoleTarget("loc=role:button[foo=bar]"), /Unsupported role locator syntax/);
});

test("parseTextTarget follows Ego quoted versus unquoted text semantics", () => {
  assert.deepEqual(parseTextTarget('"Save changes"'), {
    text: "Save changes",
    exact: true,
    caseSensitive: true
  });
  assert.deepEqual(parseTextTarget("save"), {
    text: "save",
    exact: false,
    caseSensitive: false
  });
});

test("parseCountTarget classifies stable selectors and rejects refs", () => {
  assert.deepEqual(parseCountTarget('loc=role:button[name="登录"]'), {
    kind: "role",
    role: "button",
    name: "登录",
    nameMode: "exact"
  });
  assert.deepEqual(parseCountTarget("loc=css:#welcome"), { kind: "css", selector: "#welcome" });
  assert.deepEqual(parseCountTarget("css=button"), { kind: "css", selector: "button" });
  assert.deepEqual(parseCountTarget("xpath=//button"), { kind: "xpath", expression: "//button" });
  assert.deepEqual(parseCountTarget("text=登录"), {
    kind: "text",
    text: "登录",
    exact: false,
    caseSensitive: false
  });
  assert.deepEqual(parseCountTarget("button"), { kind: "css", selector: "button" });
  assert.throws(() => parseCountTarget("@3"), /do not support snapshot refs/);
  assert.throws(() => parseCountTarget("loc=href:/dashboard"), /do not support/);
});
