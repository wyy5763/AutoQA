import test from "node:test";
import assert from "node:assert/strict";
import { MissingSecretError, resolveSecrets } from "../src/secrets/resolver.js";
import { createRedactor, redactUnknown } from "../src/secrets/redact.js";
import type { TestCase } from "../src/core/types.js";

const secretCase: TestCase = {
  id: "SECRET-001",
  title: "Secret resolution",
  project: "demo",
  environment: "test",
  priority: "P1",
  risk: "safe",
  steps: [
    { id: "S1", action: "goto", value: "/login" },
    { id: "S2", action: "fill", target: "css=#user", value: "user-${QA_USER}" },
    { id: "S3", action: "fill", target: "css=#password", value: "${QA_PASSWORD}" },
    {
      id: "S4",
      action: "upload",
      target: "css=#file",
      value: ["${QA_FILE}", "/fixed/path.txt"]
    },
    {
      id: "S5",
      action: "select",
      target: "css=#role",
      value: { label: "${QA_ROLE}" }
    }
  ],
  assertions: [{ type: "url", expected: "/login" }]
};

test("resolveSecrets replaces placeholders across strings, arrays and objects", () => {
  const env = {
    QA_USER: "alice",
    QA_PASSWORD: "p@ss",
    QA_FILE: "/tmp/secret.pdf",
    QA_ROLE: "管理员"
  };
  const resolved = resolveSecrets(secretCase, env);
  assert.deepEqual(resolved.usedVariables, ["QA_USER", "QA_PASSWORD", "QA_FILE", "QA_ROLE"]);
  assert.deepEqual(resolved.secretValues, ["alice", "p@ss", "/tmp/secret.pdf", "管理员"]);
  assert.equal(resolved.testCase.steps[1]?.value, "user-alice");
  assert.equal(resolved.testCase.steps[2]?.value, "p@ss");
  assert.deepEqual(resolved.testCase.steps[3]?.value, ["/tmp/secret.pdf", "/fixed/path.txt"]);
  assert.deepEqual(resolved.testCase.steps[4]?.value, { label: "管理员" });
  // The input case must not be mutated.
  assert.equal(secretCase.steps[1]?.value, "user-${QA_USER}");
  // Steps without placeholders keep their original values.
  assert.equal(resolved.testCase.steps[0]?.value, "/login");
});

test("resolveSecrets reports every missing variable per step before execution", () => {
  assert.throws(
    () => resolveSecrets(secretCase, { QA_USER: "alice" }),
    (error: unknown) => {
      assert.ok(error instanceof MissingSecretError);
      assert.match(error.message, /QA_PASSWORD \(step S3\)/);
      assert.match(error.message, /QA_FILE \(step S4\)/);
      assert.match(error.message, /QA_ROLE \(step S5\)/);
      assert.equal(error.missing.length, 3);
      return true;
    }
  );
});

test("resolveSecrets deduplicates secret values while keeping variable names", () => {
  const testCase: TestCase = {
    ...secretCase,
    steps: [
      { id: "S1", action: "fill", target: "css=#a", value: "${SAME_A}" },
      { id: "S2", action: "fill", target: "css=#b", value: "${SAME_B}" }
    ]
  };
  const resolved = resolveSecrets(testCase, { SAME_A: "shared", SAME_B: "shared" });
  assert.deepEqual(resolved.usedVariables, ["SAME_A", "SAME_B"]);
  assert.deepEqual(resolved.secretValues, ["shared"]);
});

test("redactor masks longest secrets first and redacts nested data", () => {
  const redact = createRedactor(["abc", "abcdef", "xyz"]);
  assert.equal(redact("token=abcdef and abc and xyz"), "token=*** and *** and ***");
  const nested = redactUnknown(
    { a: "abcdef", b: ["xyz", { c: "plain" }], n: 3, ok: true },
    redact
  );
  assert.deepEqual(nested, { a: "***", b: ["***", { c: "plain" }], n: 3, ok: true });
  assert.equal(createRedactor([])("unchanged"), "unchanged");
});
