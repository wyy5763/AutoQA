import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseResponseFieldPath } from "../assertions/response-path.js";
import type { AssertionSpec, TestCase } from "./types.js";

const SCHEMA_PATH = fileURLToPath(new URL("../../../schemas/test-case.schema.json", import.meta.url));
const SCHEMA_PATH_V04 = fileURLToPath(
  new URL("../../../schemas/test-case.v0.4.schema.json", import.meta.url)
);

let compiled: ValidateFunction | undefined;
let compiledV04: ValidateFunction | undefined;

function compileSchema(filePath: string): ValidateFunction {
  const schema = JSON.parse(readFileSync(filePath, "utf8")) as object;
  const ajv = new Ajv({ allErrors: true, strict: false });
  return ajv.compile(schema);
}

function getValidator(): ValidateFunction {
  if (!compiled) compiled = compileSchema(SCHEMA_PATH);
  return compiled;
}

function getValidatorV04(): ValidateFunction {
  if (!compiledV04) compiledV04 = compileSchema(SCHEMA_PATH_V04);
  return compiledV04;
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

const V04_ASSERTION_TYPES: ReadonlySet<string> = new Set([
  "attribute",
  "form-value",
  "network-status",
  "response-field"
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasV04Assertion(input: unknown): boolean {
  if (!isRecord(input) || !Array.isArray(input.assertions)) return false;
  return input.assertions.some(
    (item) => isRecord(item) && typeof item.type === "string" && V04_ASSERTION_TYPES.has(item.type)
  );
}

function stripDslVersion(input: Record<string, unknown>): Record<string, unknown> {
  const { dslVersion: _omitted, ...rest } = input;
  return rest;
}

/**
 * Validates raw JSON against schemas/test-case.schema.json (v0.3) or
 * schemas/test-case.v0.4.schema.json (v0.4), checks unique step ids and
 * enforces the action-level retry policy. v0.3 cases without an explicit
 * dslVersion keep their original validation behavior and error messages.
 */
export function validateTestCase(input: unknown, source = "test case"): TestCase {
  const dslVersionRaw = isRecord(input) ? input.dslVersion : undefined;
  let selected: "0.3" | "0.4";
  if (dslVersionRaw === "0.4") {
    selected = "0.4";
  } else if (dslVersionRaw === "0.3") {
    selected = "0.3";
  } else if (dslVersionRaw === undefined) {
    selected = hasV04Assertion(input) ? "0.4" : "0.3";
  } else {
    throw new TestCaseValidationError(source, [
      "/dslVersion must be equal to one of the allowed values (allowed: 0.3, 0.4)"
    ]);
  }
  const validator = selected === "0.4" ? getValidatorV04() : getValidator();
  const payload =
    selected === "0.3" && dslVersionRaw === "0.3" && isRecord(input)
      ? stripDslVersion(input)
      : input;
  if (!validator(payload)) {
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
  if (selected === "0.4") {
    errors.push(...collectDslV04Errors(testCase));
  }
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

const NON_CSS_TARGET = /^(?:role:|text[:=]|loc[:=]|ref[:=]|@|xpath[:=]|label[:=])/i;
const FORBIDDEN_ATTRIBUTE_NAMES: ReadonlySet<string> = new Set(["__proto__", "prototype", "constructor"]);

function isCssTarget(target: string): boolean {
  const trimmed = target.trim();
  if (trimmed.startsWith("css:")) return trimmed.slice(4).trim().length > 0;
  if (NON_CSS_TARGET.test(trimmed)) return false;
  return trimmed.length > 0;
}

function regexPatternError(prefix: string, pattern: string, label = "expected"): string | undefined {
  if (pattern.length === 0) return `${prefix}/${label} must be a non-empty string`;
  if (pattern.length > 200) return `${prefix}/${label} must be at most 200 characters`;
  try {
    new RegExp(pattern);
    return undefined;
  } catch (cause) {
    return `${prefix}/${label} invalid regex: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
}

function collectDslV04Errors(testCase: TestCase): string[] {
  const errors: string[] = [];
  const stepIds = new Set(testCase.steps.map((step) => step.id));
  testCase.assertions.forEach((assertion, index) => validateV04Assertion(assertion, index, stepIds, errors));
  return errors;
}

function validateV04Assertion(
  assertion: AssertionSpec,
  index: number,
  stepIds: ReadonlySet<string>,
  errors: string[]
): void {
  const prefix = `/assertions/${index}`;
  switch (assertion.type) {
    case "text":
    case "url": {
      if (assertion.mode === "regex") {
        const message = regexPatternError(prefix, assertion.expected);
        if (message) errors.push(message);
      }
      return;
    }
    case "visible":
    case "not-visible":
    case "count":
      return;
    case "attribute": {
      const name = assertion.attribute;
      const lower = name.toLowerCase();
      if (FORBIDDEN_ATTRIBUTE_NAMES.has(lower)) {
        errors.push(`${prefix}/attribute uses a forbidden property name: ${name}`);
      } else if (lower.startsWith("on")) {
        errors.push(`${prefix}/attribute event handler attribute is not allowed: ${name}`);
      }
      if (!isCssTarget(assertion.target)) {
        errors.push(`${prefix}/target only supports CSS selectors (css: prefix or raw CSS) for attribute assertions`);
      }
      if (assertion.mode === "regex") {
        if (typeof assertion.expected !== "string") {
          errors.push(`${prefix}/expected must be a string when mode is regex`);
        } else {
          const message = regexPatternError(prefix, assertion.expected);
          if (message) errors.push(message);
        }
      }
      return;
    }
    case "form-value": {
      if (!isCssTarget(assertion.target)) {
        errors.push(`${prefix}/target only supports CSS selectors (css: prefix or raw CSS) for form-value assertions`);
      }
      if (assertion.mode === "regex") {
        if (typeof assertion.expected !== "string") {
          errors.push(`${prefix}/expected must be a string when mode is regex`);
        } else {
          const message = regexPatternError(prefix, assertion.expected);
          if (message) errors.push(message);
        }
      }
      return;
    }
    case "network-status": {
      if (assertion.urlContains === undefined && assertion.urlPattern === undefined) {
        errors.push(`${prefix} must provide urlContains or urlPattern`);
      }
      if (assertion.urlPattern !== undefined) {
        const message = regexPatternError(prefix, assertion.urlPattern, "urlPattern");
        if (message) errors.push(message);
      }
      if (assertion.status === undefined && assertion.statusRange === undefined) {
        errors.push(`${prefix} must provide status or statusRange`);
      }
      if (assertion.statusRange !== undefined && assertion.statusRange.min > assertion.statusRange.max) {
        errors.push(`${prefix}/statusRange min must be <= max`);
      }
      if (assertion.stepId !== undefined && !stepIds.has(assertion.stepId)) {
        errors.push(`${prefix}/stepId references unknown step: ${assertion.stepId}`);
      }
      return;
    }
    case "response-field": {
      if (assertion.urlContains === undefined && assertion.urlPattern === undefined) {
        errors.push(`${prefix} must provide urlContains or urlPattern`);
      }
      if (assertion.urlPattern !== undefined) {
        const message = regexPatternError(prefix, assertion.urlPattern, "urlPattern");
        if (message) errors.push(message);
      }
      if (parseResponseFieldPath(assertion.path) === undefined) {
        errors.push(`${prefix}/path is not a valid response field path: ${assertion.path}`);
      }
      const mode = assertion.mode ?? "equals";
      if (mode === "type") {
        if (assertion.valueType === undefined) {
          errors.push(`${prefix}/valueType is required when mode is type`);
        }
      } else if (assertion.valueType !== undefined) {
        errors.push(`${prefix}/valueType is only allowed when mode is type`);
      }
      if (mode !== "type" && mode !== "exists" && assertion.expected === undefined) {
        errors.push(`${prefix}/expected is required for mode ${mode}`);
      }
      if ((mode === "contains" || mode === "regex") && assertion.expected !== undefined && typeof assertion.expected !== "string") {
        errors.push(`${prefix}/expected must be a string for mode ${mode}`);
      }
      if (mode === "regex" && typeof assertion.expected === "string") {
        const message = regexPatternError(prefix, assertion.expected);
        if (message) errors.push(message);
      }
      return;
    }
  }
}
