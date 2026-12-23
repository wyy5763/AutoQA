import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  COVERAGE_EXECUTION_DENOMINATORS,
  COVERAGE_EXECUTION_STRATEGIES,
  COVERAGE_PASS_DENOMINATORS,
  COVERAGE_PASS_STRATEGIES
} from "./engine.js";
import { normalizeSemanticSuggestion } from "./semantic.js";
import { parseMappingInput } from "./mapping.js";
import { normalizeExecutionRecord } from "./execution/execution-normalizer.js";
import type {
  CoverageCase,
  CoverageExecution,
  CoverageExecutionDenominator,
  CoverageExecutionStrategy,
  CoverageMappingInput,
  CoveragePassDenominator,
  CoveragePassStrategy,
  CoveragePolicy,
  CoverageReport,
  CoverageRequirement,
  FeatureMapInput,
  SemanticMatchSuggestion,
  TestExecutionRecord
} from "./types.js";

export interface LoadedMappings {
  mappings: CoverageMappingInput[];
  warnings: string[];
}

export interface LoadedExecutionRecords {
  records: TestExecutionRecord[];
  warnings: string[];
}

export interface LoadedCoveragePolicy {
  policy: Partial<CoveragePolicy>;
  warnings: string[];
}

export interface LoadedSemanticSuggestions {
  suggestions: SemanticMatchSuggestion[];
  warnings: string[];
}

export interface LoadedAliases {
  aliases: Record<string, string[]>;
  excludePatterns: string[];
}

export interface LoadedRequirements {
  requirements: CoverageRequirement[];
  cases: CoverageCase[];
  project?: string;
  env?: string;
  warnings: string[];
}

export interface LoadedCases {
  cases: CoverageCase[];
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function collectText(value: unknown, depth = 0): string[] {
  if (depth > 4) return [];
  if (typeof value === "string") {
    const text = value.trim();
    return text.length > 0 ? [text] : [];
  }
  if (typeof value === "number" || typeof value === "boolean") return [String(value)];
  if (Array.isArray(value)) return value.flatMap((item) => collectText(item, depth + 1));
  if (isRecord(value)) {
    const parts: string[] = [];
    for (const [key, item] of Object.entries(value)) {
      if (key === "id" || key === "timeoutMs" || key === "retry") continue;
      parts.push(...collectText(item, depth + 1));
    }
    return parts;
  }
  return [];
}

function extractTextEntries(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const entries: string[] = [];
  for (const item of value) {
    const text = collectText(item).join(" ").trim();
    if (text.length > 0) entries.push(text);
  }
  return entries.slice(0, 200);
}

function parseTextList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const texts = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return texts.length > 0 ? texts : undefined;
}

export function parseCoverageCase(value: unknown): CoverageCase | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" && value.id.length > 0 ? value.id : undefined;
  const title = typeof value.title === "string" ? value.title : undefined;
  if (id === undefined || title === undefined) return null;
  const item: CoverageCase = { id, title };
  if (typeof value.priority === "string") item.priority = value.priority;
  if (typeof value.req === "string") item.req = value.req;
  else if (value.req === null) item.req = null;
  if (Array.isArray(value.tags)) {
    const tags = value.tags.filter((tag): tag is string => typeof tag === "string" && tag.length > 0);
    if (tags.length > 0) item.tags = tags;
  }
  if (Array.isArray(value.executions)) {
    const executions: CoverageExecution[] = [];
    for (const entry of value.executions) {
      if (!isRecord(entry)) continue;
      const execution: CoverageExecution = {};
      for (const key of ["round", "date", "executedAt", "runId", "result", "note"] as const) {
        if (typeof entry[key] === "string") execution[key] = entry[key] as string;
      }
      if (Object.keys(execution).length > 0) executions.push(execution);
    }
    if (executions.length > 0) item.executions = executions;
  }
  if (typeof value.lastExecuted === "string") item.lastExecuted = value.lastExecuted;
  if (typeof value.lastResult === "string") item.lastResult = value.lastResult;
  else if (value.lastResult === null) item.lastResult = null;
  const stepTexts = parseTextList(value.stepTexts) ?? extractTextEntries(value.steps);
  if (stepTexts.length > 0) item.stepTexts = stepTexts;
  const assertionTexts =
    parseTextList(value.assertionTexts) ?? extractTextEntries(value.assertions);
  if (assertionTexts.length > 0) item.assertionTexts = assertionTexts;
  return item;
}

function parseRequirement(value: unknown): CoverageRequirement | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" && value.id.length > 0 ? value.id : undefined;
  const title = typeof value.title === "string" ? value.title : undefined;
  if (id === undefined || title === undefined) return null;
  const requirement: CoverageRequirement = { id, title };
  if (typeof value.source === "string") requirement.source = value.source;
  if (typeof value.note === "string") requirement.note = value.note;
  if (Array.isArray(value.cases)) {
    const cases = value.cases.filter((item): item is string => typeof item === "string" && item.length > 0);
    if (cases.length > 0) requirement.cases = Array.from(new Set(cases));
  }
  return requirement;
}

function parseCaseList(values: unknown[], warnings: string[], sourceLabel: string): CoverageCase[] {
  const cases: CoverageCase[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const parsed = parseCoverageCase(values[index]);
    if (parsed) cases.push(parsed);
    else warnings.push(`${sourceLabel}: skipped non-case entry at index ${index}`);
  }
  return cases;
}

export async function loadFeatureMapFile(filePath: string): Promise<FeatureMapInput> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    throw new Error(
      `Failed to read feature map ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  if (!isRecord(raw)) {
    throw new Error(`Feature map ${filePath} must be a JSON object`);
  }
  if (!Array.isArray(raw.features) && !Array.isArray(raw.pages)) {
    throw new Error(`Feature map ${filePath} must contain a features or pages array`);
  }
  return raw as unknown as FeatureMapInput;
}

/**
 * Loads requirements from:
 * - `[{ id, title, ... }]`
 * - `{ project, env, requirements: [...], cases?: [...] }`
 * - a tester-bak `test-matrix.json` (`requirements` + `cases`)
 */
export async function loadRequirementsFile(filePath: string): Promise<LoadedRequirements> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    throw new Error(
      `Failed to read requirements ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  const result: LoadedRequirements = { requirements: [], cases: [], warnings: [] };
  if (Array.isArray(raw)) {
    for (let index = 0; index < raw.length; index += 1) {
      const requirement = parseRequirement(raw[index]);
      if (requirement) result.requirements.push(requirement);
      else result.warnings.push(`${filePath}: skipped non-requirement entry at index ${index}`);
    }
    return result;
  }
  if (!isRecord(raw)) {
    throw new Error(`Requirements file ${filePath} must be a JSON array or object`);
  }
  if (typeof raw.project === "string") result.project = raw.project;
  if (typeof raw.env === "string") result.env = raw.env;
  if (Array.isArray(raw.requirements)) {
    for (let index = 0; index < raw.requirements.length; index += 1) {
      const requirement = parseRequirement(raw.requirements[index]);
      if (requirement) result.requirements.push(requirement);
      else result.warnings.push(`${filePath}: skipped non-requirement entry at index ${index}`);
    }
  } else if (parseRequirement(raw)) {
    result.requirements.push(parseRequirement(raw) as CoverageRequirement);
  }
  if (Array.isArray(raw.cases)) {
    result.cases.push(...parseCaseList(raw.cases, result.warnings, filePath));
  }
  return result;
}

interface CollectedFile {
  file: string;
  explicit: boolean;
}

async function collectJsonFiles(
  directory: string,
  output: CollectedFile[],
  warnings: string[]
): Promise<void> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (cause) {
    warnings.push(
      `${directory}: failed to read directory: ${cause instanceof Error ? cause.message : String(cause)}`
    );
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectJsonFiles(fullPath, output, warnings);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".json")) {
      output.push({ file: fullPath, explicit: false });
    }
  }
}

/**
 * Loads coverage cases from:
 * - AutoQA TestCase JSON files
 * - tester-bak matrix files (`{ cases: [...] }`) or case arrays
 * - directories (recursively scanning `*.json`)
 */
export async function loadCasesFromPaths(inputPaths: string[]): Promise<LoadedCases> {
  const warnings: string[] = [];
  const files: CollectedFile[] = [];
  for (const input of inputPaths) {
    const resolved = path.resolve(input);
    const info = await stat(resolved);
    if (info.isDirectory()) {
      await collectJsonFiles(resolved, files, warnings);
    } else {
      files.push({ file: resolved, explicit: true });
    }
  }

  const cases: CoverageCase[] = [];
  const seen = new Set<string>();
  const addCase = (caseItem: CoverageCase, sourceLabel: string): void => {
    if (seen.has(caseItem.id)) {
      warnings.push(`${sourceLabel}: duplicate case id "${caseItem.id}" ignored`);
      return;
    }
    seen.add(caseItem.id);
    cases.push(caseItem);
  };

  for (const { file, explicit } of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(file, "utf8"));
    } catch (cause) {
      if (explicit) {
        throw new Error(
          `Failed to read cases file ${file}: ${cause instanceof Error ? cause.message : String(cause)}`
        );
      }
      warnings.push(`${file}: skipped invalid JSON`);
      continue;
    }
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const parsed = parseCoverageCase(item);
        if (parsed) addCase(parsed, file);
        else if (explicit) warnings.push(`${file}: skipped non-case entry`);
      }
      continue;
    }
    if (isRecord(raw) && Array.isArray(raw.cases)) {
      for (const item of raw.cases) {
        const parsed = parseCoverageCase(item);
        if (parsed) addCase(parsed, file);
        else if (explicit) warnings.push(`${file}: skipped non-case entry in cases`);
      }
      continue;
    }
    const single = parseCoverageCase(raw);
    if (single) {
      addCase(single, file);
    } else if (explicit) {
      warnings.push(`${file}: no test cases found`);
    }
  }
  return { cases, warnings };
}

export async function loadCoverageGapFile(filePath: string): Promise<CoverageReport> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    throw new Error(
      `Failed to read coverage gap ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  if (!isRecord(raw) || !Array.isArray(raw.gaps)) {
    throw new Error(`Coverage gap ${filePath} must be a JSON object with a gaps array`);
  }
  return raw as unknown as CoverageReport;
}

export async function loadAliasConfigFile(filePath: string): Promise<LoadedAliases> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    throw new Error(
      `Failed to read aliases ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  if (!isRecord(raw)) {
    throw new Error(`Aliases file ${filePath} must be a JSON object`);
  }
  const aliases: Record<string, string[]> = {};
  const source = isRecord(raw.aliases) ? raw.aliases : raw;
  for (const [key, value] of Object.entries(source)) {
    if (key === "excludePatterns") continue;
    if (Array.isArray(value)) {
      const list = value.filter((item): item is string => typeof item === "string" && item.length > 0);
      if (list.length > 0) aliases[key] = list;
    } else if (typeof value === "string" && value.length > 0) {
      aliases[key] = [value];
    }
  }
  const excludePatterns: string[] = [];
  const excludes = raw.excludePatterns;
  if (Array.isArray(excludes)) {
    for (const pattern of excludes) {
      if (typeof pattern === "string" && pattern.length > 0) excludePatterns.push(pattern);
    }
  }
  return { aliases, excludePatterns };
}

/**
 * Loads advisory semantic matching suggestions from:
 * - `[{ featureId, caseId, confidence, reason?, confirmed? }]`
 * - `{ suggestions: [...] }` or `{ matches: [...] }`
 * Invalid entries are skipped with warnings; unconfirmed suggestions never
 * change coverage results.
 */
export async function loadSemanticSuggestionsFile(
  filePath: string
): Promise<LoadedSemanticSuggestions> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    throw new Error(
      `Failed to read semantic suggestions ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  let entries: unknown[];
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isRecord(raw) && Array.isArray(raw.suggestions)) {
    entries = raw.suggestions;
  } else if (isRecord(raw) && Array.isArray(raw.matches)) {
    entries = raw.matches;
  } else {
    throw new Error(
      `Semantic suggestions ${filePath} must be an array or an object with a suggestions array`
    );
  }
  const suggestions: SemanticMatchSuggestion[] = [];
  const warnings: string[] = [];
  entries.forEach((entry, index) => {
    const normalized = normalizeSemanticSuggestion(entry);
    if (normalized) suggestions.push(normalized);
    else warnings.push(`${filePath}: skipped invalid semantic suggestion at index ${index}`);
  });
  return { suggestions, warnings };
}

const POLICY_KEYS = new Set([
  "executionStrategy",
  "passStrategy",
  "executionDenominator",
  "passDenominator"
]);

/**
 * Loads coverage policy configuration from:
 * - `{ executionStrategy, passStrategy, executionDenominator, passDenominator }`
 * - `{ policy: { executionStrategy, ... } }`
 * Invalid enum values throw; unknown keys are ignored with warnings.
 */
export async function loadCoveragePolicyFile(
  filePath: string
): Promise<LoadedCoveragePolicy> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    throw new Error(
      `Failed to read coverage policy ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  if (!isRecord(raw)) {
    throw new Error(`Coverage policy ${filePath} must be a JSON object`);
  }
  const source = isRecord(raw.policy) ? raw.policy : raw;
  const policy: Partial<CoveragePolicy> = {};
  const warnings: string[] = [];
  if ("executionStrategy" in source) {
    const value = source.executionStrategy;
    if (
      typeof value !== "string" ||
      !(COVERAGE_EXECUTION_STRATEGIES as readonly string[]).includes(value)
    ) {
      throw new Error(
        `Coverage policy ${filePath}: executionStrategy must be one of ${COVERAGE_EXECUTION_STRATEGIES.join(", ")}`
      );
    }
    policy.executionStrategy = value as CoverageExecutionStrategy;
  }
  if ("passStrategy" in source) {
    const value = source.passStrategy;
    if (
      typeof value !== "string" ||
      !(COVERAGE_PASS_STRATEGIES as readonly string[]).includes(value)
    ) {
      throw new Error(
        `Coverage policy ${filePath}: passStrategy must be one of ${COVERAGE_PASS_STRATEGIES.join(", ")}`
      );
    }
    policy.passStrategy = value as CoveragePassStrategy;
  }
  if ("executionDenominator" in source) {
    const value = source.executionDenominator;
    if (
      typeof value !== "string" ||
      !(COVERAGE_EXECUTION_DENOMINATORS as readonly string[]).includes(value)
    ) {
      throw new Error(
        `Coverage policy ${filePath}: executionDenominator must be one of ${COVERAGE_EXECUTION_DENOMINATORS.join(", ")}`
      );
    }
    policy.executionDenominator = value as CoverageExecutionDenominator;
  }
  if ("passDenominator" in source) {
    const value = source.passDenominator;
    if (
      typeof value !== "string" ||
      !(COVERAGE_PASS_DENOMINATORS as readonly string[]).includes(value)
    ) {
      throw new Error(
        `Coverage policy ${filePath}: passDenominator must be one of ${COVERAGE_PASS_DENOMINATORS.join(", ")}`
      );
    }
    policy.passDenominator = value as CoveragePassDenominator;
  }
  const unknownKeys = new Set<string>();
  if (isRecord(raw.policy)) {
    for (const key of Object.keys(raw)) {
      if (key !== "policy") unknownKeys.add(key);
    }
    for (const key of Object.keys(raw.policy)) {
      if (!POLICY_KEYS.has(key)) unknownKeys.add(key);
    }
  } else {
    for (const key of Object.keys(raw)) {
      if (!POLICY_KEYS.has(key)) unknownKeys.add(key);
    }
  }
  for (const key of unknownKeys) {
    warnings.push(`${filePath}: unknown coverage policy key "${key}" ignored`);
  }
  return { policy, warnings };
}

/**
 * Loads explicit mapping declarations from:
 * - `[{ featureId, caseId, mappingType?, reviewStatus?, source?, ... }]`
 * - `{ mappings: [...] }`
 * Invalid entries are skipped with warnings. Confirmation rules are applied
 * later by the coverage engine (AI-sourced mappings default to pending).
 */
export async function loadMappingsFile(filePath: string): Promise<LoadedMappings> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    throw new Error(
      `Failed to read mappings ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  let entries: unknown[];
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isRecord(raw) && Array.isArray(raw.mappings)) {
    entries = raw.mappings;
  } else {
    throw new Error(
      `Mappings ${filePath} must be an array or an object with a mappings array`
    );
  }
  const mappings: CoverageMappingInput[] = [];
  const warnings: string[] = [];
  entries.forEach((entry, index) => {
    const parsed = parseMappingInput(entry);
    if (parsed) mappings.push(parsed);
    else warnings.push(`${filePath}: skipped invalid mapping at index ${index}`);
  });
  return { mappings, warnings };
}

/**
 * Loads execution records from:
 * - `[{ runId, caseId, status, startedAt, ... }]`
 * - `{ records: [...] }` or `{ executions: [...] }`
 * Invalid entries are skipped with warnings.
 */
export async function loadExecutionRecordsFile(
  filePath: string
): Promise<LoadedExecutionRecords> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    throw new Error(
      `Failed to read execution records ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  let entries: unknown[];
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isRecord(raw) && Array.isArray(raw.records)) {
    entries = raw.records;
  } else if (isRecord(raw) && Array.isArray(raw.executions)) {
    entries = raw.executions;
  } else {
    throw new Error(
      `Execution records ${filePath} must be an array or an object with a records array`
    );
  }
  const records: TestExecutionRecord[] = [];
  const warnings: string[] = [];
  entries.forEach((entry, index) => {
    const parsed = normalizeExecutionRecord(entry);
    if (parsed) records.push(parsed);
    else warnings.push(`${filePath}: skipped invalid execution record at index ${index}`);
  });
  return { records, warnings };
}
