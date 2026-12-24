import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { evaluateAssertion, evaluateAssertionWithContext } from "../src/assertions/engine.js";
import { buildCase } from "../src/agents/test-design/case-generator.js";
import { TestCaseValidationError, validateTestCase } from "../src/core/schema.js";
import { computeCaseVersion } from "../src/core/case-version.js";
import { runCase } from "../src/core/runner.js";
import type { AssertionSpec, TestCase } from "../src/core/types.js";
import type { TestEvent } from "../src/events/types.js";
import type { RequirementFeature, RequirementModule } from "../src/agents/requirement-analysis/types.js";
import type { ExploredPage } from "../src/agents/page-exploration/types.js";
import type { TestCasesFile } from "../src/agents/test-design/types.js";
import {
  BASE_URL,
  createFakePage,
  createFakeRuntime,
  makeTempDir,
  prepareDesignPipeline
} from "./p7-helpers.js";

const validCaseV03 = {
  id: "T-001",
  title: "Valid v0.3 case",
  project: "demo",
  environment: "test",
  priority: "P1",
  risk: "safe",
  steps: [{ id: "S1", action: "goto", value: "https://example.test/" }],
  assertions: [{ type: "url", expected: "example.test", mode: "contains" }]
};

const validCaseV04 = {
  ...validCaseV03,
  dslVersion: "0.4",
  assertions: [
    { type: "text", expected: "^工作台", mode: "regex" },
    { type: "url", expected: "/dashboard$", mode: "regex" },
    { type: "attribute", target: "css:input#kw", attribute: "disabled", expected: false },
    { type: "form-value", target: "css:input#kw", expected: "autoqa_input", mode: "equals" },
    { type: "network-status", urlContains: "/api/tasks", method: "POST", status: 201, stepId: "S1" },
    { type: "response-field", urlContains: "/api/tasks", path: "data.items[0].name", expected: "hello" }
  ]
};

function expectInvalid(input: unknown, matcher: RegExp): void {
  assert.throws(
    () => validateTestCase(input, "case.json"),
    (error: unknown) => {
      assert.ok(error instanceof TestCaseValidationError);
      assert.match(error.message, matcher);
      return true;
    }
  );
}

function makeEvent(partial: Partial<TestEvent> & Pick<TestEvent, "id" | "type">): TestEvent {
  return {
    runId: "run-1",
    caseId: "CASE-1",
    timestamp: "2026-12-24T00:00:00.000Z",
    ...partial
  };
}

// ---------------------------------------------------------------------------
// Schema v0.4 and v0.3 compatibility
// ---------------------------------------------------------------------------

test("P7.1 schema accepts v0.4 assertions and keeps v0.3 validation backward compatible", () => {
  const parsed = validateTestCase(validCaseV04, "v04.json");
  assert.equal(parsed.dslVersion, "0.4");
  assert.equal(parsed.assertions.length, 6);

  // Explicit dslVersion "0.3" is accepted and preserved.
  const explicitV03 = validateTestCase({ ...validCaseV03, dslVersion: "0.3" });
  assert.equal(explicitV03.dslVersion, "0.3");
  // v0.3 cases without dslVersion keep working and keep their error messages.
  assert.equal(validateTestCase(validCaseV03).id, "T-001");
  expectInvalid({ ...validCaseV03, priority: "P9" }, /allowed: P0, P1, P2, P3/);
  expectInvalid({ ...validCaseV03, unexpected: true }, /must NOT have additional properties/);
  // v0.3 rejects regex mode and new assertion types unless dslVersion 0.4 is declared.
  expectInvalid(
    { ...validCaseV03, assertions: [{ type: "text", expected: "^a", mode: "regex" }] },
    /allowed: contains, equals/
  );
  // Explicit dslVersion "0.3" rejects regex mode and new assertion types.
  expectInvalid(
    { ...validCaseV03, dslVersion: "0.3", assertions: [{ type: "text", expected: "^a", mode: "regex" }] },
    /allowed: contains, equals/
  );
  expectInvalid(
    {
      ...validCaseV03,
      dslVersion: "0.3",
      assertions: [{ type: "attribute", target: "css:#x", attribute: "disabled", expected: true }]
    },
    /allowed: text, url, visible, not-visible, count/
  );
  // New assertions without dslVersion are routed to v0.4 and fail on the required version.
  expectInvalid(
    { ...validCaseV03, assertions: [{ type: "form-value", target: "css:#x", expected: "v" }] },
    /must have required property 'dslVersion'/
  );
  expectInvalid(
    { ...validCaseV03, assertions: [{ type: "attribute", target: "css:#x", attribute: "disabled", expected: true }] },
    /must have required property 'dslVersion'/
  );
  // Unknown dslVersion is rejected explicitly.
  expectInvalid({ ...validCaseV04, dslVersion: "0.5" }, /dslVersion must be equal to one of the allowed values/);
});

test("P7.1 schema rejects malformed v0.4 assertions (regex, attribute, target, network-status, response-field)", () => {
  const withAssertion = (assertion: unknown): Record<string, unknown> => ({
    ...validCaseV04,
    assertions: [assertion]
  });
  expectInvalid(
    withAssertion({ type: "attribute", target: "css:#x", attribute: "disabled", expected: true, extra: 1 }),
    /must NOT have additional properties/
  );
  expectInvalid(
    withAssertion({ type: "attribute", target: "css:#x", attribute: "disabled", expected: true, mode: "like" }),
    /allowed: equals, contains, regex/
  );
  expectInvalid(
    withAssertion({ type: "text", expected: "[", mode: "regex" }),
    /expected invalid regex/
  );
  expectInvalid(
    withAssertion({ type: "text", expected: "a".repeat(201), mode: "regex" }),
    /must NOT have more than 200 characters/
  );
  expectInvalid(
    withAssertion({ type: "attribute", target: "css:#x", attribute: "onclick", expected: "run()" }),
    /event handler attribute is not allowed/
  );
  expectInvalid(
    withAssertion({ type: "attribute", target: "css:#x", attribute: "__proto__", expected: "x" }),
    /forbidden property name/
  );
  expectInvalid(
    withAssertion({ type: "attribute", target: "css:#x", attribute: "data bad", expected: "x" }),
    /must match pattern/
  );
  expectInvalid(
    withAssertion({ type: "form-value", target: "role:button[name=\"保存\"]", expected: "x" }),
    /only supports CSS selectors/
  );
  expectInvalid(
    withAssertion({ type: "network-status", status: 200 }),
    /must match a schema in anyOf/
  );
  expectInvalid(
    withAssertion({ type: "network-status", urlContains: "/api", statusRange: { min: 500, max: 400 } }),
    /min must be <= max/
  );
  expectInvalid(
    withAssertion({ type: "network-status", urlPattern: "[", status: 200 }),
    /urlPattern invalid regex/
  );
  expectInvalid(
    withAssertion({ type: "network-status", urlContains: "/api", status: 200, stepId: "S9" }),
    /references unknown step/
  );
  expectInvalid(
    withAssertion({ type: "response-field", urlContains: "/api", path: "data..name" }),
    /path is not a valid response field path/
  );
  expectInvalid(
    withAssertion({ type: "response-field", urlContains: "/api", path: "__proto__.name" }),
    /path is not a valid response field path/
  );
  expectInvalid(
    withAssertion({ type: "response-field", urlContains: "/api", path: "a;b" }),
    /must match pattern/
  );
  expectInvalid(
    withAssertion({ type: "response-field", urlContains: "/api", path: "data.name", mode: "type" }),
    /valueType is required/
  );
  expectInvalid(
    withAssertion({ type: "response-field", urlContains: "/api", path: "data.name", mode: "equals" }),
    /expected is required/
  );
  expectInvalid(
    withAssertion({
      type: "response-field",
      urlContains: "/api",
      path: "data.name",
      expected: "x",
      valueType: "string"
    }),
    /valueType is only allowed/
  );
  expectInvalid(
    withAssertion({ type: "response-field", urlContains: "/api", path: "data.name", mode: "regex", expected: "[" }),
    /expected invalid regex/
  );
  expectInvalid(
    withAssertion({ type: "response-field", urlContains: "/api", path: "data.name", mode: "contains", expected: 123 }),
    /expected must be a string/
  );
  expectInvalid(
    withAssertion({ type: "response-field", path: "data.name", expected: "x" }),
    /must match a schema in anyOf/
  );
});

// ---------------------------------------------------------------------------
// Assertion engine: attribute / form-value / regex
// ---------------------------------------------------------------------------

test("P7.1 attribute assertions read string and boolean attributes and fail explicitly on missing targets", async () => {
  const page = createFakePage({
    attributes: {
      "input#kw": { placeholder: "请输入关键词", disabled: false, "aria-label": "关键词" }
    }
  });
  const equals = await evaluateAssertion(page, {
    type: "attribute",
    target: "css:input#kw",
    attribute: "placeholder",
    expected: "请输入关键词"
  });
  assert.equal(equals.status, "passed");
  assert.equal(equals.actual, "请输入关键词");

  const contains = await evaluateAssertion(page, {
    type: "attribute",
    target: "css:input#kw",
    attribute: "aria-label",
    expected: "关键",
    mode: "contains"
  });
  assert.equal(contains.status, "passed");

  const regex = await evaluateAssertion(page, {
    type: "attribute",
    target: "css:input#kw",
    attribute: "placeholder",
    expected: "^请",
    mode: "regex"
  });
  assert.equal(regex.status, "passed");

  const boolean = await evaluateAssertion(page, {
    type: "attribute",
    target: "css:input#kw",
    attribute: "disabled",
    expected: false
  });
  assert.equal(boolean.status, "passed");
  assert.equal(boolean.actual, false);

  const missingAttr = await evaluateAssertion(page, {
    type: "attribute",
    target: "css:input#kw",
    attribute: "title",
    expected: "x"
  });
  assert.equal(missingAttr.status, "failed");
  assert.equal(missingAttr.actual, null);
  assert.match(missingAttr.message, /属性不存在/);

  const missingElementPage = createFakePage({ missingSelectors: ["input#nope"] });
  const missingElement = await evaluateAssertion(missingElementPage, {
    type: "attribute",
    target: "css:input#nope",
    attribute: "disabled",
    expected: true
  });
  assert.equal(missingElement.status, "failed");
  assert.match(missingElement.message, /未找到目标元素/);

  const nonCss = await evaluateAssertion(page, {
    type: "attribute",
    target: "role:button[name=\"保存\"]",
    attribute: "disabled",
    expected: true
  });
  assert.equal(nonCss.status, "failed");
  assert.match(nonCss.message, /仅支持 CSS 选择器/);

  const noEvaluate = createFakePage();
  delete noEvaluate.evaluate;
  const unsupported = await evaluateAssertion(noEvaluate, {
    type: "attribute",
    target: "css:input#kw",
    attribute: "disabled",
    expected: true
  });
  assert.equal(unsupported.status, "failed");
  assert.match(unsupported.message, /不支持 evaluate/);
});

test("P7.1 form-value assertions cover input, textarea, checkbox, select single/multi and missing elements", async () => {
  const withValues = createFakePage({
    formValues: {
      "input#kw": "hello",
      "textarea#note": "备注内容",
      "input#agree": true,
      "input#color": "red",
      "select#multi": ["a", "b"],
      "input#num": 5
    },
    missingSelectors: ["input#ghost"]
  });
  const inputEquals = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:input#kw",
    expected: "hello"
  });
  assert.equal(inputEquals.status, "passed");
  assert.equal(inputEquals.actual, "hello");

  const inputContains = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:input#kw",
    expected: "ell",
    mode: "contains"
  });
  assert.equal(inputContains.status, "passed");

  const inputRegex = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:input#kw",
    expected: "^he",
    mode: "regex"
  });
  assert.equal(inputRegex.status, "passed");

  const textarea = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:textarea#note",
    expected: "备注内容"
  });
  assert.equal(textarea.status, "passed");

  const checkbox = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:input#agree",
    expected: true
  });
  assert.equal(checkbox.status, "passed");
  const checkboxFail = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:input#agree",
    expected: false
  });
  assert.equal(checkboxFail.status, "failed");

  const selectSingle = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:input#color",
    expected: "red"
  });
  assert.equal(selectSingle.status, "passed");

  const selectMulti = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:select#multi",
    expected: ["a", "b"]
  });
  assert.equal(selectMulti.status, "passed");
  const selectMultiFail = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:select#multi",
    expected: ["a"]
  });
  assert.equal(selectMultiFail.status, "failed");

  const numeric = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:input#num",
    expected: 5
  });
  assert.equal(numeric.status, "passed");

  const missing = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "css:input#ghost",
    expected: ""
  });
  assert.equal(missing.status, "failed");
  assert.match(missing.message, /未找到目标表单元素/);

  const nonCss = await evaluateAssertion(withValues, {
    type: "form-value",
    target: "text:保存",
    expected: "x"
  });
  assert.equal(nonCss.status, "failed");
  assert.match(nonCss.message, /仅支持 CSS 选择器/);

  // fill() updates the fake DOM value seen by form-value.
  const filled = createFakePage();
  await filled.fill("css:input#kw", "abc");
  const afterFill = await evaluateAssertion(filled, {
    type: "form-value",
    target: "css:input#kw",
    expected: "abc"
  });
  assert.equal(afterFill.status, "passed");
});

test("P7.1 text and url regex assertions pass/fail deterministically", async () => {
  const page = createFakePage({
    text: "欢迎进入工作台",
    currentUrl: "https://example.test/dashboard"
  });
  const textPass = await evaluateAssertion(page, { type: "text", expected: "工作台$", mode: "regex" });
  assert.equal(textPass.status, "passed");
  const textFail = await evaluateAssertion(page, { type: "text", expected: "不存在\\d+", mode: "regex" });
  assert.equal(textFail.status, "failed");
  assert.match(textFail.message, /正则/);
  assert.equal(textFail.actual, "欢迎进入工作台");

  const urlPass = await evaluateAssertion(page, {
    type: "url",
    expected: "^https://example\\.test/",
    mode: "regex"
  });
  assert.equal(urlPass.status, "passed");
  const urlFail = await evaluateAssertion(page, { type: "url", expected: "/login$", mode: "regex" });
  assert.equal(urlFail.status, "failed");
  assert.match(urlFail.message, /正则/);
});

// ---------------------------------------------------------------------------
// Assertion engine: network-status / response-field
// ---------------------------------------------------------------------------

test("P7.1 network-status assertions filter collected events and fail clearly without matches or monitoring", async () => {
  const page = createFakePage();
  const events: TestEvent[] = [
    makeEvent({
      id: "evt-1",
      type: "network.response",
      url: "http://127.0.0.1:59999/api/tasks",
      method: "POST",
      status: 201,
      stepId: "S3"
    }),
    makeEvent({
      id: "evt-2",
      type: "network.response",
      url: "http://127.0.0.1:59999/api/tasks",
      method: "GET",
      status: 200
    }),
    makeEvent({
      id: "evt-3",
      type: "network.response",
      url: "http://127.0.0.1:59999/api/other",
      method: "POST",
      status: 500
    }),
    makeEvent({ id: "evt-4", type: "console.error", message: "boom" })
  ];

  const exact = await evaluateAssertionWithContext(
    { page, events },
    { type: "network-status", urlContains: "/api/tasks", method: "POST", status: 201, stepId: "S3" }
  );
  assert.equal(exact.status, "passed");
  assert.equal(exact.actual, 201);

  const range = await evaluateAssertionWithContext(
    { page, events },
    { type: "network-status", urlContains: "/api/tasks", statusRange: { min: 200, max: 201 } }
  );
  assert.equal(range.status, "passed");
  assert.deepEqual(range.actual, [201, 200]);

  const pattern = await evaluateAssertionWithContext(
    { page, events },
    { type: "network-status", urlPattern: "/api/(tasks|other)$", method: "GET", status: 200 }
  );
  assert.equal(pattern.status, "passed");

  const mismatch = await evaluateAssertionWithContext(
    { page, events },
    { type: "network-status", urlContains: "/api/tasks", method: "GET", status: 201 }
  );
  assert.equal(mismatch.status, "failed");
  assert.match(mismatch.message, /响应状态不符/);
  assert.match(mismatch.message, /200/);
  assert.deepEqual(mismatch.actual, [200]);

  const noMatch = await evaluateAssertionWithContext(
    { page, events },
    { type: "network-status", urlContains: "/api/missing", status: 200 }
  );
  assert.equal(noMatch.status, "failed");
  assert.match(noMatch.message, /未观察到匹配的网络响应请求/);

  const stepMismatch = await evaluateAssertionWithContext(
    { page, events },
    { type: "network-status", urlContains: "/api/tasks", status: 200, stepId: "S9" }
  );
  assert.equal(stepMismatch.status, "failed");
  assert.match(stepMismatch.message, /未观察到匹配/);

  const noEvents = await evaluateAssertionWithContext(
    { page, events: [] },
    { type: "network-status", urlContains: "/api/tasks", status: 200 }
  );
  assert.equal(noEvents.status, "failed");
  assert.match(noEvents.message, /未采集到任何网络事件/);

  const monitorOff = await evaluateAssertionWithContext(
    { page, events: [], monitorDisabled: true },
    { type: "network-status", urlContains: "/api/tasks", status: 200 }
  );
  assert.equal(monitorOff.status, "failed");
  assert.match(monitorOff.message, /monitor=false/);

  const onlyConsole = await evaluateAssertionWithContext(
    { page, events: [makeEvent({ id: "evt-9", type: "console.error", message: "boom" })] },
    { type: "network-status", urlContains: "/api/tasks", status: 200 }
  );
  assert.equal(onlyConsole.status, "failed");
  assert.match(onlyConsole.message, /未采集到网络响应事件/);
});

test("P7.1 response-field assertions read JSON paths and report missing/non-JSON/uncaptured bodies", async () => {
  const page = createFakePage();
  const event = makeEvent({
    id: "evt-1",
    type: "network.response",
    url: "http://127.0.0.1:59999/api/tasks",
    method: "POST",
    status: 200
  });
  const body = {
    code: 0,
    data: {
      name: "hello",
      items: [
        { id: 1, name: "a" },
        { id: 2, name: "b" }
      ],
      flags: [true, false]
    }
  };
  const context = { page, events: [event], responseBodies: new Map<string, unknown>([["evt-1", body]]) };

  const equals = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.name",
    expected: "hello"
  });
  assert.equal(equals.status, "passed");
  assert.equal(equals.actual, "hello");

  const nestedArray = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.items[1].name",
    expected: "b"
  });
  assert.equal(nestedArray.status, "passed");

  const numeric = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.items[0].id",
    expected: 1
  });
  assert.equal(numeric.status, "passed");

  const deepEquals = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.items[0]",
    expected: { id: 1, name: "a" }
  });
  assert.equal(deepEquals.status, "passed");

  const exists = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.items",
    mode: "exists"
  });
  assert.equal(exists.status, "passed");
  const missingField = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.missing",
    mode: "exists"
  });
  assert.equal(missingField.status, "failed");
  assert.match(missingField.message, /不存在/);

  const typeString = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.name",
    mode: "type",
    valueType: "string"
  });
  assert.equal(typeString.status, "passed");
  const typeArray = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.items",
    mode: "type",
    valueType: "array"
  });
  assert.equal(typeArray.status, "passed");
  const typeFail = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.name",
    mode: "type",
    valueType: "boolean"
  });
  assert.equal(typeFail.status, "failed");

  const contains = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.name",
    mode: "contains",
    expected: "ell"
  });
  assert.equal(contains.status, "passed");
  const regex = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.name",
    mode: "regex",
    expected: "^h.*o$"
  });
  assert.equal(regex.status, "passed");
  const regexFail = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/tasks",
    path: "data.name",
    mode: "regex",
    expected: "^z"
  });
  assert.equal(regexFail.status, "failed");
  assert.match(regexFail.message, /不符合预期/);

  const nonJson = await evaluateAssertionWithContext(
    { page, events: [event], responseBodies: new Map<string, unknown>([["evt-1", "not-json"]]) },
    { type: "response-field", urlContains: "/api/tasks", path: "data.name", expected: "x" }
  );
  assert.equal(nonJson.status, "failed");
  assert.match(nonJson.message, /不是合法 JSON/);

  const noBody = await evaluateAssertionWithContext(
    { page, events: [event] },
    { type: "response-field", urlContains: "/api/tasks", path: "data.name", expected: "x" }
  );
  assert.equal(noBody.status, "failed");
  assert.match(noBody.message, /未捕获到响应体/);

  const noMatch = await evaluateAssertionWithContext(context, {
    type: "response-field",
    urlContains: "/api/none",
    path: "data.name",
    expected: "x"
  });
  assert.equal(noMatch.status, "failed");
  assert.match(noMatch.message, /未观察到匹配/);

  const noEvents = await evaluateAssertionWithContext(
    { page, events: [] },
    { type: "response-field", urlContains: "/api/tasks", path: "data.name", expected: "x" }
  );
  assert.equal(noEvents.status, "failed");
  assert.match(noEvents.message, /未采集到任何网络事件/);
});

// ---------------------------------------------------------------------------
// Runner integration
// ---------------------------------------------------------------------------

test("P7.1 runner executes v0.4 assertions with real event context, redacts secrets and strips response bodies", async () => {
  const rawEvents = [
    {
      method: "Network.requestWillBeSent",
      params: {
        requestId: "req-1",
        request: { url: `${BASE_URL}/api/tasks`, method: "POST" },
        type: "XHR",
        wallTime: Date.now() / 1000
      }
    },
    {
      method: "Network.responseReceived",
      params: {
        requestId: "req-1",
        response: {
          url: `${BASE_URL}/api/tasks`,
          status: 201,
          mimeType: "application/json"
        },
        type: "XHR"
      }
    },
    { method: "Network.loadingFinished", params: { requestId: "req-1" } }
  ];
  const page = createFakePage({
    text: "欢迎进入工作台",
    currentUrl: `${BASE_URL}/`,
    attributes: { "input#kw": { placeholder: "请输入关键词" } },
    events: rawEvents,
    responseBodies: {
      "req-1": JSON.stringify({ code: 0, data: { name: "hello", items: [{ id: 1 }] } })
    }
  });
  const testCase: TestCase = {
    dslVersion: "0.4",
    id: "P71-RUNNER-001",
    title: "v0.4 assertions through the runner",
    project: "demo",
    environment: "test",
    priority: "P1",
    risk: "safe",
    steps: [
      { id: "S1", action: "goto", value: "/" },
      { id: "S2", action: "fill", target: "css:input#kw", value: "${QA_TOKEN}" },
      { id: "S3", action: "click", target: "css:button#search" }
    ],
    assertions: [
      { type: "text", expected: "工作台$", mode: "regex" },
      { type: "url", expected: "127\\.0\\.0\\.1", mode: "regex" },
      { type: "form-value", target: "css:input#kw", expected: "S3cr3t!", mode: "equals" },
      { type: "attribute", target: "css:input#kw", attribute: "placeholder", expected: "请输入关键词" },
      { type: "network-status", urlContains: "/api/tasks", method: "POST", status: 201 },
      { type: "response-field", urlContains: "/api/tasks", path: "data.items[0].id", expected: 1 }
    ]
  };
  const result = await runCase(testCase, {
    runtime: createFakeRuntime(page).runtime,
    baseUrl: BASE_URL,
    env: { QA_TOKEN: "S3cr3t!" }
  });
  assert.equal(result.status, "passed", JSON.stringify(result.assertions));
  assert.equal(result.dslVersion, "0.4");
  assert.equal(result.assertions.length, 6);
  assert.ok(result.assertions.every((assertion) => assertion.status === "passed"));
  const formValue = result.assertions.find((assertion) => assertion.assertion.type === "form-value");
  assert.equal(formValue?.actual, "***");
  assert.equal(formValue?.expected, "***");
  assert.ok(page.calls.some((call) => call.method === "cdp" && call.cdpMethod === "Network.getResponseBody"));
  // Captured response bodies stay in memory only and never reach persisted result events.
  assert.ok(result.events?.some((event) => event.type === "network.response"));
  for (const event of result.events ?? []) {
    assert.equal(event.metadata && "responseBody" in event.metadata, false);
    assert.equal(event.metadata && "responseBodyTruncated" in event.metadata, false);
  }
  assert.equal(JSON.stringify(result).includes("responseBody"), false);

  // Changed assertion or DSL version changes caseVersion so A4 detects content changes.
  const originalVersion = computeCaseVersion(testCase);
  const changedAssertion: TestCase = {
    ...testCase,
    assertions: testCase.assertions.map((assertion) =>
      assertion.type === "response-field" ? { ...assertion, expected: 2 } : assertion
    )
  };
  assert.notEqual(computeCaseVersion(changedAssertion), originalVersion);
  const v03SameContent: TestCase = { ...testCase };
  delete v03SameContent.dslVersion;
  assert.notEqual(computeCaseVersion(v03SameContent), originalVersion);

  // Failing response-field assertion reports failure with captured body value.
  const failingCase: TestCase = {
    ...testCase,
    id: "P71-RUNNER-002",
    assertions: [{ type: "response-field", urlContains: "/api/tasks", path: "data.name", expected: "wrong" }]
  };
  const failingPage = createFakePage({
    text: "欢迎进入工作台",
    currentUrl: `${BASE_URL}/`,
    events: rawEvents,
    responseBodies: {
      "req-1": JSON.stringify({ code: 0, data: { name: "hello" } })
    }
  });
  const failed = await runCase(failingCase, {
    runtime: createFakeRuntime(failingPage).runtime,
    baseUrl: BASE_URL,
    env: { QA_TOKEN: "S3cr3t!" }
  });
  assert.equal(failed.status, "failed");
  assert.equal(failed.assertions[0]?.status, "failed");
  assert.equal(failed.assertions[0]?.actual, "hello");
  assert.equal(JSON.stringify(failed).includes("responseBody"), false);

  // A failing action still takes precedence over assertions (assertions never run).
  const actionFailing: TestCase = {
    dslVersion: "0.4",
    id: "P71-RUNNER-003",
    title: "action failure precedence",
    project: "demo",
    environment: "test",
    priority: "P1",
    risk: "safe",
    steps: [
      { id: "S1", action: "goto", value: "/" },
      { id: "S2", action: "select", target: "css:select#x", value: "a" }
    ],
    assertions: [{ type: "text", expected: "工作台$", mode: "regex" }]
  };
  const actionFailed = await runCase(actionFailing, {
    runtime: createFakeRuntime(createFakePage()).runtime,
    baseUrl: BASE_URL
  });
  assert.equal(actionFailed.status, "failed");
  assert.equal(actionFailed.assertions.length, 0);
  assert.match(actionFailed.error ?? "", /adapter does not support select/);
});

// ---------------------------------------------------------------------------
// A3 integration
// ---------------------------------------------------------------------------

test("P7.1 A3 generates v0.4 cases with business assertions and marks structural-only cases", async () => {
  const dir = await makeTempDir("autoqa-p71-v04-a3-");
  const pipeline = await prepareDesignPipeline("demo", dir);
  const casesFile = JSON.parse(await readFile(pipeline.casesFile, "utf8")) as TestCasesFile;
  assert.ok(casesFile.cases.length > 0);
  for (const testCase of casesFile.cases) {
    assert.equal(testCase.dslVersion, "0.4");
    validateTestCase(testCase, testCase.id);
  }
  const functional = casesFile.cases.find((item) => item.id === "TC-FEAT-001-01");
  assert.ok(functional);
  assert.ok(functional?.assertions.some((assertion) => assertion.type === "form-value"));
  const functionalForm = functional?.assertions.find((assertion) => assertion.type === "form-value");
  assert.deepEqual(functionalForm, {
    type: "form-value",
    target: "css:input#task-name",
    expected: "autoqa_input",
    mode: "equals"
  });
  assert.equal(functional?.tags?.includes("onlyStructuralAssertions"), false);

  const exception = casesFile.cases.find((item) => item.id === "TC-FEAT-001-02");
  const exceptionForm = exception?.assertions.find((assertion) => assertion.type === "form-value");
  assert.equal(exceptionForm?.expected, "");

  const boundary = casesFile.cases.find((item) => item.id === "TC-FEAT-001-03");
  const boundaryForm = boundary?.assertions.find((assertion) => assertion.type === "form-value");
  assert.equal(boundaryForm?.expected, "A".repeat(256));

  const persistence = casesFile.cases.find((item) => item.id === "TC-FEAT-001-04");
  assert.ok(persistence?.assertions.some((assertion) => assertion.type === "text" && assertion.expected === "autoqa_persist"));
  assert.ok(persistence?.tags?.includes("P-CYCLE"));

  const ux = casesFile.cases.find((item) => item.id === "TC-FEAT-001-05");
  assert.ok(ux?.assertions.every((assertion) => assertion.type === "visible"));
  assert.equal(ux?.tags?.includes("onlyStructuralAssertions"), false);

  // A non-UX case whose only assertion is structural is tagged explicitly.
  const feature: RequirementFeature = {
    featureId: "FEAT-009",
    name: "存",
    description: "",
    businessRules: [],
    roles: ["管理员"],
    risk: "low",
    sourceRefs: ["unit"]
  };
  const requirement: RequirementModule = {
    requirementId: "REQ-001",
    name: "演示",
    priority: "P1",
    features: [feature]
  };
  const page: ExploredPage = {
    pageId: "PAGE-001",
    name: "演示页",
    url: `${BASE_URL}/`,
    pageType: "FORM",
    features: [],
    elements: [
      { elementId: "EL-1", type: "button", label: "存", selector: "button#save", risk: "safe" }
    ],
    businessFlows: [],
    apiObservations: [],
    explorationStatus: "completed"
  };
  const built = buildCase({
    scenarioId: "SC-001",
    caseId: "TC-FEAT-009-01",
    priority: "P2",
    projectId: "demo",
    environment: "test",
    dimension: "functional",
    cycle: "N/A",
    title: "存 - 正常流程",
    risk: "safe",
    feature,
    requirement,
    page
  });
  assert.ok(built.testCase);
  const structuralCase = validateTestCase(built.testCase, "structural.json");
  assert.equal(structuralCase.dslVersion, "0.4");
  assert.ok(structuralCase.tags?.includes("onlyStructuralAssertions"));
  assert.deepEqual(structuralCase.assertions.map((assertion: AssertionSpec) => assertion.type), ["visible"]);
});
