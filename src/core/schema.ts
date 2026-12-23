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
 * Validates raw JSON against schemas/test-case.schema.json and checks unique
 * step ids. Throws TestCaseValidationError with deterministic messages.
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
  if (duplicates.length > 0) {
    throw new TestCaseValidationError(source, [
      `duplicate step id(s): ${Array.from(new Set(duplicates)).join(", ")}`
    ]);
  }
  return testCase;
}
