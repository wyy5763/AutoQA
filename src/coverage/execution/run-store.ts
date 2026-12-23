import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestResult } from "../../core/types.js";
import type { ExecutionRecordFilter, TestExecutionRecord } from "../types.js";
import {
  compareExecutionRecords,
  normalizeExecutionRecord,
  parseExecutionTimestamp,
  recordFromTestResult
} from "./execution-normalizer.js";

export const EXECUTION_RECORD_SCHEMA_VERSION = "autoqa.execution-record.v1";

export interface PersistedExecutionRecord {
  schemaVersion: typeof EXECUTION_RECORD_SCHEMA_VERSION;
  savedAt: string;
  record: TestExecutionRecord;
}

export interface SavedExecutionRecord {
  runId: string;
  caseId: string;
  project: string;
  recordPath: string;
  record: TestExecutionRecord;
}

export interface SaveExecutionRecordsResult {
  saved: SavedExecutionRecord[];
}

export interface LoadedExecutionRecordsFromRunsDir {
  records: TestExecutionRecord[];
  files: string[];
  warnings: string[];
}

function safeSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_")
    .replace(/^\.+$/, "_")
    .trim()
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function exists(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

async function collectFiles(
  directory: string,
  fileName: string,
  output: string[],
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
      await collectFiles(fullPath, fileName, output, warnings);
    } else if (entry.isFile() && entry.name === fileName) {
      output.push(fullPath);
    }
  }
}

function resolveFilterTime(
  value: string | undefined,
  name: "since" | "until"
): number | null {
  if (value === undefined) return null;
  const parsed = parseExecutionTimestamp(value);
  if (parsed === null) {
    throw new Error(`Invalid execution record filter: ${name} must be a valid timestamp`);
  }
  return parsed;
}

function matchesFilter(
  record: TestExecutionRecord,
  filter: ExecutionRecordFilter,
  sinceMs: number | null,
  untilMs: number | null
): boolean {
  if (filter.project !== undefined && record.project !== filter.project) return false;
  if (filter.batchId !== undefined && record.batchId !== filter.batchId) return false;
  if (filter.caseId !== undefined && record.caseId !== filter.caseId) return false;
  if (filter.featureId !== undefined && !record.featureIds.includes(filter.featureId)) return false;
  if (filter.status !== undefined && record.status !== filter.status) return false;
  if (filter.source !== undefined && record.source !== filter.source) return false;
  if (sinceMs !== null || untilMs !== null) {
    const time =
      parseExecutionTimestamp(record.startedAt) ?? parseExecutionTimestamp(record.finishedAt);
    if (time === null) return false;
    if (sinceMs !== null && time < sinceMs) return false;
    if (untilMs !== null && time > untilMs) return false;
  }
  return true;
}

/**
 * Unified execution record store. Each record is persisted in its own run
 * directory (mirroring FileResultStore's layout):
 *   <baseDir>/<project>/<runId>/execution-record.json
 */
export class ExecutionRecordStore {
  constructor(
    private readonly baseDir: string,
    private readonly now: () => Date = () => new Date()
  ) {}

  async save(record: TestExecutionRecord): Promise<SavedExecutionRecord> {
    const normalized = normalizeExecutionRecord(record);
    if (!normalized) {
      throw new Error(
        `Invalid execution record for case ${record?.caseId ?? "unknown"} (runId=${record?.runId ?? "unknown"})`
      );
    }
    const projectSegment = safeSegment(normalized.project ?? "default", "default");
    const runSegment = safeSegment(normalized.runId, "run");
    const directory = path.join(this.baseDir, projectSegment, runSegment);
    const recordPath = path.join(directory, "execution-record.json");
    if (await exists(recordPath)) {
      let existingPersisted: unknown;
      try {
        existingPersisted = JSON.parse(await readFile(recordPath, "utf8"));
      } catch {
        existingPersisted = null;
      }
      const existingRecord =
        isRecord(existingPersisted) && isRecord(existingPersisted.record)
          ? normalizeExecutionRecord(existingPersisted.record)
          : null;
      const sameSchema =
        isRecord(existingPersisted) &&
        existingPersisted.schemaVersion === EXECUTION_RECORD_SCHEMA_VERSION;
      if (
        sameSchema &&
        existingRecord !== null &&
        JSON.stringify(existingRecord) === JSON.stringify(normalized)
      ) {
        return {
          runId: normalized.runId,
          caseId: normalized.caseId,
          project: normalized.project ?? "default",
          recordPath,
          record: existingRecord
        };
      }
      throw new Error(
        `Duplicate execution runId "${normalized.runId}": refusing to overwrite existing execution record at ${recordPath}`
      );
    }
    const persisted: PersistedExecutionRecord = {
      schemaVersion: EXECUTION_RECORD_SCHEMA_VERSION,
      savedAt: this.now().toISOString(),
      record: normalized
    };
    await mkdir(directory, { recursive: true });
    await writeFile(recordPath, `${JSON.stringify(persisted, null, 2)}\n`, "utf8");
    return {
      runId: normalized.runId,
      caseId: normalized.caseId,
      project: normalized.project ?? "default",
      recordPath,
      record: normalized
    };
  }

  async list(filter: ExecutionRecordFilter = {}): Promise<TestExecutionRecord[]> {
    const sinceMs = resolveFilterTime(filter.since, "since");
    const untilMs = resolveFilterTime(filter.until, "until");
    const files: string[] = [];
    const warnings: string[] = [];
    await collectFiles(this.baseDir, "execution-record.json", files, warnings);
    const records: TestExecutionRecord[] = [];
    for (const file of files) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(file, "utf8"));
      } catch {
        continue;
      }
      const rawRecord =
        isRecord(parsed) && isRecord(parsed.record) ? parsed.record : parsed;
      const record = normalizeExecutionRecord(rawRecord);
      if (!record) continue;
      if (matchesFilter(record, filter, sinceMs, untilMs)) records.push(record);
    }
    return records.sort(compareExecutionRecords);
  }
}

export async function saveExecutionRecords(
  records: TestExecutionRecord[],
  baseDir: string,
  options: { now?: () => Date } = {}
): Promise<SaveExecutionRecordsResult> {
  const store = new ExecutionRecordStore(baseDir, options.now ?? (() => new Date()));
  const saved: SavedExecutionRecord[] = [];
  for (const record of records) {
    saved.push(await store.save(record));
  }
  return { saved };
}

export async function listExecutionRecords(
  baseDir: string,
  filter: ExecutionRecordFilter = {}
): Promise<TestExecutionRecord[]> {
  const store = new ExecutionRecordStore(baseDir);
  return store.list(filter);
}

function parsePersistedRun(
  raw: unknown,
  directory: string
): { result: TestResult; runId: string; batchId?: string } | null {
  if (!isRecord(raw)) return null;
  if (isRecord(raw.result) && typeof raw.result.caseId === "string") {
    const result = raw.result as unknown as TestResult;
    const runId =
      typeof raw.runId === "string" && raw.runId.trim().length > 0
        ? raw.runId.trim()
        : result.runId ?? path.basename(directory);
    const batchId =
      typeof raw.batchId === "string" && raw.batchId.trim().length > 0
        ? raw.batchId.trim()
        : isRecord(raw.summary) &&
            typeof raw.summary.batchId === "string" &&
            raw.summary.batchId.trim().length > 0
          ? raw.summary.batchId.trim()
          : undefined;
    const parsed: { result: TestResult; runId: string; batchId?: string } = {
      result,
      runId
    };
    if (batchId !== undefined) parsed.batchId = batchId;
    return parsed;
  }
  if (
    typeof raw.caseId === "string" &&
    typeof raw.startedAt === "string" &&
    Array.isArray(raw.steps)
  ) {
    const result = raw as unknown as TestResult;
    const runId =
      typeof result.runId === "string" && result.runId.trim().length > 0
        ? result.runId.trim()
        : path.basename(directory);
    return { result, runId };
  }
  return null;
}

/**
 * Converts persisted AutoQA runs (`<runsDir>/<project>/<runId>/result.json`,
 * either PersistedRun envelopes or bare TestResult JSON) into execution
 * records. Adjacent `events.json` is used for network/console evidence.
 */
export async function loadExecutionRecordsFromRunsDir(
  runsDir: string
): Promise<LoadedExecutionRecordsFromRunsDir> {
  const resolved = path.resolve(runsDir);
  const warnings: string[] = [];
  const files: string[] = [];
  await collectFiles(resolved, "result.json", files, warnings);
  const records: TestExecutionRecord[] = [];
  const seenRunIds = new Map<string, string>();
  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(file, "utf8"));
    } catch (cause) {
      warnings.push(
        `${file}: skipped invalid JSON (${cause instanceof Error ? cause.message : String(cause)})`
      );
      continue;
    }
    const directory = path.dirname(file);
    const run = parsePersistedRun(parsed, directory);
    if (!run) {
      warnings.push(`${file}: skipped entry that is not a persisted run or test result`);
      continue;
    }
    const eventsPath = path.join(directory, "events.json");
    const options: Parameters<typeof recordFromTestResult>[1] = {
      runId: run.runId,
      source: "autoqa",
      project: run.result.project
    };
    if (run.batchId !== undefined) options.batchId = run.batchId;
    if (await exists(eventsPath)) options.eventsUri = eventsPath;
    try {
      const record = recordFromTestResult(run.result, options);
      const previous = seenRunIds.get(record.runId);
      if (previous !== undefined) {
        warnings.push(
          `${file}: duplicate runId ${record.runId} (already loaded from ${previous}); keeping both for integrity validation`
        );
      } else {
        seenRunIds.set(record.runId, file);
      }
      records.push(record);
    } catch (cause) {
      warnings.push(
        `${file}: failed to convert run ${run.runId}: ${cause instanceof Error ? cause.message : String(cause)}`
      );
    }
  }
  records.sort(compareExecutionRecords);
  return { records, files, warnings };
}
