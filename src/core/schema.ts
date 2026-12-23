import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { TestCase } from "./types.js";

const SCHEMA_PATH = fileURLToPath(new URL("../../../schemas/test-case.schema.json", import.meta.url));

let compiled: ValidateFunction | undefined;

function getValidator(): ValidateFunction {
  if (!compiled) {
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as object;
    const ajv = new Ajv({ allErrors: true, strict: false });
    compiled = ajv.compile(schema);
  }
  return compiled;
}

export class TestCaseValidationError extends Error {
  readonly errors: string[];

  constructor(source: string, errors: string[]) {
    super(`Invalid test case in ${source}: ${errors.join("; ")}`);
    this.name = "TestCaseValidationError";
    this.errors = errors;
  }
}

function formatError(error: ErrorObject): string {
  const path = error.instancePath || "/";
  const allowed = (error.params as { allowedValues?: unknown[] }).allowedValues;
  const extra = Array.isArray(allowed) ? ` (allowed: ${allowed.map(String).join(", ")})` : "";
  return `${path} ${error.message ?? "is invalid"}${extra}`;
}

/**
 * Actions whose retries are safe by default. Waits/fills are observations or
 * state-replacing operations; clicks, uploads, dialogs and navigation can
 * produce side effects and therefore require retry.idempotent=true.
 */
export const DEFAULT_RETRYABLE_ACTIONS: ReadonlySet<string> = new Set([
  "wait",
  "waitSelector",
  "waitUrl",
  "fill"
]);

/**
 * Validates raw JSON against schemas/test-case.schema.json, checks unique
 * step ids and enforces the action-level retry policy. Throws
 * TestCaseValidationError with deterministic messages.
 */
export function validateTestCase(input: unknown, source = "test case"): TestCase {
  const validator = getValidator();
  if (!validator(input)) {
    const errors = (validator.errors ?? []).map(formatError);
    throw new TestCaseValidationError(source, errors.length > 0 ? errors : ["schema validation failed"]);
  }
  const testCase = input as TestCase;
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const step of testCase.steps) {
    if (seen.has(step.id)) duplicates.push(step.id);
    seen.add(step.id);
  }
  const errors: string[] = [];
  if (duplicates.length > 0) {
    errors.push(`duplicate step id(s): ${Array.from(new Set(duplicates)).join(", ")}`);
  }
  errors.push(...collectRetryPolicyErrors(testCase.steps));
  if (errors.length > 0) {
    throw new TestCaseValidationError(source, errors);
  }
  return testCase;
}

function collectRetryPolicyErrors(steps: TestCase["steps"]): string[] {
  const errors: string[] = [];
  for (const step of steps) {
    const maxAttempts = step.retry?.maxAttempts ?? 1;
    if (maxAttempts <= 1) continue;
    const idempotent = step.retry?.idempotent;
    if (idempotent === true) continue;
    if (idempotent === false) {
      errors.push(`step "${step.id}" action "${step.action}" retry denied by retry.idempotent=false`);
      continue;
    }
    if (DEFAULT_RETRYABLE_ACTIONS.has(step.action)) continue;
    errors.push(
      `step "${step.id}" action "${step.action}" is not retryable by default; set retry.idempotent=true to allow retries`
    );
  }
  return errors;
}
