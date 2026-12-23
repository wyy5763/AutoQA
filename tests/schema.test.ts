import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TestCaseValidationError, validateTestCase } from "../src/core/schema.js";

const validCase = {
  id: "T-001",
  title: "Valid case",
  project: "demo",
  environment: "test",
  priority: "P1",
  risk: "safe",
  steps: [{ id: "S1", action: "goto", value: "https://example.test/" }],
  assertions: [{ type: "url", expected: "example.test", mode: "contains" }]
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

test("schema accepts a minimal valid case and the shipped P1 example", () => {
  const parsed = validateTestCase(validCase);
  assert.equal(parsed.id, "T-001");
  const p1Path = fileURLToPath(new URL("../../examples/p1-smoke/case.json", import.meta.url));
  const p1 = validateTestCase(JSON.parse(readFileSync(p1Path, "utf8")), p1Path);
  assert.equal(p1.id, "P1-SMOKE-001");
});

test("schema rejects missing fields, extra properties and bad enums", () => {
  const { risk: _risk, ...withoutRisk } = validCase;
  expectInvalid(withoutRisk, /must have required property 'risk'/);
  expectInvalid({ ...validCase, unexpected: true }, /must NOT have additional properties/);
  expectInvalid({ ...validCase, priority: "P9" }, /allowed: P0, P1, P2, P3/);
  expectInvalid({ ...validCase, risk: "write" }, /allowed: safe, caution, destructive/);
});

test("schema enforces action-specific step shapes", () => {
  expectInvalid(
    { ...validCase, steps: [{ id: "S1", action: "click" }] },
    /must have required property 'target'/
  );
  expectInvalid(
    { ...validCase, steps: [{ id: "S1", action: "goto", value: "/login", target: "css=#x" }] },
    /boolean schema is false/
  );
  expectInvalid(
    { ...validCase, steps: [{ id: "S1", action: "fill", target: "css=#x", value: 123 }] },
    /must be string/
  );
  expectInvalid(
    { ...validCase, steps: [{ id: "S1", action: "check", target: "css=#x", value: "yes" }] },
    /boolean schema is false/
  );
  expectInvalid(
    { ...validCase, steps: [{ id: "S1", action: "select", target: "css=#x", value: [] }] },
    /must NOT have fewer than 1 items/
  );
  expectInvalid(
    { ...validCase, steps: [{ id: "S1", action: "scroll", value: { direction: "left" } }] },
    /allowed: up, down, top, bottom/
  );
  expectInvalid(
    { ...validCase, steps: [{ id: "S1", action: "newPage", value: "p2" }] },
    /boolean schema is false/
  );
  expectInvalid(
    { ...validCase, steps: [{ id: "S1", action: "teleport" }] },
    /allowed: goto, click, fill, select/
  );
});

test("schema enforces action-level retry policy and idempotent override", () => {
  expectInvalid(
    {
      ...validCase,
      steps: [
        { id: "S1", action: "goto", value: "/" },
        { id: "S2", action: "click", target: "css=#submit", retry: { maxAttempts: 2 } }
      ]
    },
    /step "S2" action "click" is not retryable by default; set retry\.idempotent=true/
  );
  expectInvalid(
    {
      ...validCase,
      steps: [{ id: "S1", action: "upload", target: "css=#file", value: "/tmp/a.txt", retry: { maxAttempts: 2 } }]
    },
    /action "upload" is not retryable by default/
  );
  expectInvalid(
    {
      ...validCase,
      steps: [{ id: "S1", action: "wait", target: "ok", retry: { maxAttempts: 2, idempotent: false } }]
    },
    /step "S1" action "wait" retry denied by retry\.idempotent=false/
  );

  const allowed = [
    { id: "S1", action: "wait", target: "ok", retry: { maxAttempts: 2 } },
    { id: "S2", action: "waitSelector", target: "css=#ok", retry: { maxAttempts: 2 } },
    { id: "S3", action: "waitUrl", value: "/done", retry: { maxAttempts: 2 } },
    { id: "S4", action: "fill", target: "css=#q", value: "x", retry: { maxAttempts: 2 } },
    { id: "S5", action: "click", target: "css=#submit", retry: { maxAttempts: 2, idempotent: true } }
  ];
  assert.equal(validateTestCase({ ...validCase, steps: allowed }).steps.length, 5);
});

test("schema validates retry, timeouts and assertions", () => {
  expectInvalid(
    {
      ...validCase,
      steps: [{ id: "S1", action: "goto", value: "/", retry: { maxAttempts: 6 } }]
    },
    /must be <= 5/
  );
  expectInvalid(
    { ...validCase, steps: [{ id: "S1", action: "goto", value: "/", timeoutMs: 0 }] },
    /must be >= 1/
  );
  expectInvalid(
    { ...validCase, assertions: [{ type: "count", target: "css=.row", expected: 1.5 }] },
    /must be integer/
  );
  expectInvalid(
    { ...validCase, assertions: [{ type: "visible" }] },
    /must have required property 'target'/
  );
  expectInvalid(
    { ...validCase, assertions: [{ type: "text" }] },
    /must have required property 'expected'/
  );
  expectInvalid(
    { ...validCase, assertions: [{ type: "url", expected: "/", target: "css=#x" }] },
    /boolean schema is false/
  );
});

test("schema rejects duplicate step ids and empty step/assertion arrays", () => {
  expectInvalid(
    {
      ...validCase,
      steps: [
        { id: "S1", action: "goto", value: "/" },
        { id: "S1", action: "wait", target: "ok" }
      ]
    },
    /duplicate step id\(s\): S1/
  );
  expectInvalid({ ...validCase, steps: [] }, /must NOT have fewer than 1 items/);
  expectInvalid({ ...validCase, assertions: [] }, /must NOT have fewer than 1 items/);
});
