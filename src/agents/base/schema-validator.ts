import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SCHEMA_DIR = new URL("../../../../schemas/", import.meta.url);

let ajv: Ajv | undefined;
const cache = new Map<string, ValidateFunction<unknown>>();

export interface SchemaValidationResult<T> {
  ok: true;
  value: T;
}

export interface SchemaValidationFailure {
  ok: false;
  errors: string[];
}

export function formatSchemaError(error: ErrorObject): string {
  const path = error.instancePath || "/";
  const params = error.params as { allowedValues?: unknown[]; missingProperty?: string; additionalProperty?: string };
  const allowed = Array.isArray(params.allowedValues) ? ` (allowed: ${params.allowedValues.map(String).join(", ")})` : "";
  const missing = typeof params.missingProperty === "string" ? ` (missing: ${params.missingProperty})` : "";
  const additional = typeof params.additionalProperty === "string" ? ` (unexpected: ${params.additionalProperty})` : "";
  return `${path} ${error.message ?? "is invalid"}${allowed}${missing}${additional}`;
}

export function getSchemaValidator<T = unknown>(schemaFile: string): (value: unknown) => SchemaValidationResult<T> | SchemaValidationFailure {
  let validate = cache.get(schemaFile);
  if (!validate) {
    ajv ??= new Ajv({ allErrors: true, strict: false });
    const filePath = fileURLToPath(new URL(schemaFile, SCHEMA_DIR));
    const schema = JSON.parse(readFileSync(filePath, "utf8")) as object;
    validate = ajv.compile(schema);
    cache.set(schemaFile, validate);
  }
  const fn = validate;
  return (value: unknown) => {
    if (fn(value)) return { ok: true, value: value as T };
    const errors = (fn.errors ?? []).map(formatSchemaError);
    return { ok: false, errors: errors.length > 0 ? errors : ["schema validation failed"] };
  };
}

export class SchemaValidationError extends Error {
  readonly errors: string[];
  readonly schemaFile: string;

  constructor(schemaFile: string, errors: string[], source = "value") {
    super(`Invalid ${source} against ${schemaFile}: ${errors.join("; ")}`);
    this.name = "SchemaValidationError";
    this.schemaFile = schemaFile;
    this.errors = errors;
  }
}

export function validateAgainstSchema<T>(schemaFile: string, value: unknown, source?: string): T {
  const result = getSchemaValidator<T>(schemaFile)(value);
  if (!result.ok) throw new SchemaValidationError(schemaFile, result.errors, source);
  return result.value;
}
