import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type {
  CoverageCase,
  CoverageExecution,
  CoverageReport,
  CoverageRequirement,
  FeatureMapInput
} from "./types.js";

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
      for (const key of ["round", "date", "result", "note"] as const) {
        if (typeof entry[key] === "string") execution[key] = entry[key] as string;
      }
      if (Object.keys(execution).length > 0) executions.push(execution);
    }
    if (executions.length > 0) item.executions = executions;
  }
  if (typeof value.lastResult === "string") item.lastResult = value.lastResult;
  else if (value.lastResult === null) item.lastResult = null;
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
