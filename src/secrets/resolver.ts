import type { TestCase } from "../core/types.js";

const SECRET_PATTERN = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export class MissingSecretError extends Error {
  readonly missing: Array<{ stepId: string; variable: string }>;

  constructor(missing: Array<{ stepId: string; variable: string }>) {
    const detail = missing.map((item) => `${item.variable} (step ${item.stepId})`).join(", ");
    super(`Missing environment variable(s) required by test case: ${detail}`);
    this.name = "MissingSecretError";
    this.missing = missing;
  }
}

export interface ResolvedSecrets {
  testCase: TestCase;
  usedVariables: string[];
  secretValues: string[];
}

type Env = Record<string, string | undefined>;

function scanValue(value: unknown, stepId: string, used: Map<string, string[]>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(SECRET_PATTERN)) {
      const name = match[1];
      if (!name) continue;
      const owners = used.get(name) ?? [];
      if (!owners.includes(stepId)) owners.push(stepId);
      used.set(name, owners);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) scanValue(item, stepId, used);
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      scanValue(item, stepId, used);
    }
  }
}

function replaceValue(value: unknown, env: Env): unknown {
  if (typeof value === "string") {
    return value.replace(SECRET_PATTERN, (_match, name: string) => env[name] ?? "");
  }
  if (Array.isArray(value)) {
    return value.map((item) => replaceValue(item, env));
  }
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = replaceValue(item, env);
    }
    return output;
  }
  return value;
}

/**
 * Resolves `${ENV_NAME}` placeholders in step `value` fields from the provided
 * environment. Missing variables fail the whole case before any browser opens.
 * Returns resolved secret values so results, logs and snapshot evidence can be
 * redacted.
 */
export function resolveSecrets(testCase: TestCase, env: Env = process.env): ResolvedSecrets {
  const used = new Map<string, string[]>();
  for (const step of testCase.steps) {
    scanValue(step.value, step.id, used);
  }

  const missing: Array<{ stepId: string; variable: string }> = [];
  for (const [variable, stepIds] of used) {
    if (env[variable] === undefined) {
      for (const stepId of stepIds) missing.push({ stepId, variable });
    }
  }
  if (missing.length > 0) throw new MissingSecretError(missing);

  const steps = testCase.steps.map((step) => {
    if (!("value" in step)) return { ...step };
    return { ...step, value: replaceValue(step.value, env) };
  });

  const secretValues: string[] = [];
  for (const variable of used.keys()) {
    const value = env[variable];
    if (typeof value === "string" && value.length > 0) secretValues.push(value);
  }

  return {
    testCase: { ...testCase, steps },
    usedVariables: Array.from(used.keys()),
    secretValues: Array.from(new Set(secretValues))
  };
}
