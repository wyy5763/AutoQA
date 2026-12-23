import { randomUUID } from "node:crypto";
import { link as linkFile, mkdir, open, readdir, readFile, stat, unlink } from "node:fs/promises";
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

export type ExecutionRecordIssueCode =
  | "invalid-json"
  | "invalid-record"
  | "unsupported-schema"
  | "duplicate-run-id"
  | "unreadable"
  | "not-a-run"
  | "conversion-failed";

export interface ExecutionRecordIssue {
  file: string;
  code: ExecutionRecordIssueCode;
  message: string;
  runId?: string;
}

export interface ExecutionRecordScanResult {
  files: string[];
  records: TestExecutionRecord[];
  issues: ExecutionRecordIssue[];
  duplicateRunIds: string[];
}

export interface ExecutionRecordPreviewResult {
  action: "create" | "unchanged" | "conflict" | "invalid";
  recordPath: string | null;
  message?: string;
}

export interface LoadedExecutionRecordsFromRunsDir {
  records: TestExecutionRecord[];
  files: string[];
  warnings: string[];
  diagnostics: ExecutionRecordIssue[];
}

export interface AtomicExclusiveWriteHooks {
  /** Override the temp-file write step (tests use it to simulate interruption). */
  writeTemp?: (tempPath: string, content: string) => Promise<void>;
  /** Override the atomic publish step (hard link by default). */
  link?: (existingPath: string, newPath: string) => Promise<void>;
}

const LINK_FALLBACK_CODES = new Set(["EPERM", "ENOSYS", "ENOTSUP", "EINVAL", "EXDEV"]);

function errorCode(cause: unknown): string | undefined {
  return cause !== null && typeof cause === "object" && "code" in cause
    ? String((cause as { code?: unknown }).code ?? "")
    : undefined;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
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

async function writeTempFile(tempPath: string, content: string): Promise<void> {
  const handle = await open(tempPath, "wx");
  let closed = false;
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    closed = true;
  } catch (cause) {
    if (!closed) await handle.close().catch(() => undefined);
    throw cause;
  }
}

async function createExclusiveFallback(filePath: string, content: string): Promise<"created" | "exists"> {
  let handle;
  try {
    handle = await open(filePath, "wx");
  } catch (cause) {
    if (errorCode(cause) === "EEXIST") return "exists";
    throw cause;
  }
  let closed = false;
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    closed = true;
    return "created";
  } catch (cause) {
    if (!closed) await handle.close().catch(() => undefined);
    // Never leave a half-written record that could be mistaken for a complete one.
    await unlink(filePath).catch(() => undefined);
    throw cause;
  }
}

/**
 * Atomically creates `filePath` with complete `content`.
 *
 * The content is first written (and flushed) to a dot-prefixed temp file in the
 * same directory, then published via hard link. `link(2)` fails with `EEXIST`
 * when the destination already exists, so concurrent writers can never
 * overwrite each other and readers never observe a partially written record.
 * On failure the temp file is removed; if the process is killed mid-write only
 * a dot-prefixed `.tmp` file can remain, which stores and scanners ignore.
 *
 * Returns `"created"` when this call published the file, or `"exists"` when a
 * file was already present (caller decides idempotency vs duplicate conflict).
 */
export async function writeFileExclusiveAtomic(
  filePath: string,
  content: string,
  hooks: AtomicExclusiveWriteHooks = {}
): Promise<"created" | "exists"> {
  const directory = path.dirname(filePath);
  const tempPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`
  );
  const writeTemp = hooks.writeTemp ?? writeTempFile;
  const publish = hooks.link ?? linkFile;
  try {
    await writeTemp(tempPath, content);
    try {
      await publish(tempPath, filePath);
      return "created";
    } catch (cause) {
      if (errorCode(cause) === "EEXIST") return "exists";
      if (LINK_FALLBACK_CODES.has(errorCode(cause) ?? "")) {
        return await createExclusiveFallback(filePath, content);
      }
      throw cause;
    }
  } finally {
    await unlink(tempPath).catch(() => undefined);
  }
}

type ExistingRecordRead =
  | { ok: true; record: TestExecutionRecord; savedAt: string }
  | { ok: false; message: string };

async function readExistingExecutionRecord(
  recordPath: string,
  runId: string
): Promise<ExistingRecordRead> {
  const prefix = `Existing execution record at ${recordPath} for runId "${runId}"`;
  let text: string;
  try {
    text = await readFile(recordPath, "utf8");
  } catch (cause) {
    return { ok: false, message: `${prefix} is unreadable: ${errorMessage(cause)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { ok: false, message: `${prefix} is corrupt: invalid JSON (${errorMessage(cause)})` };
  }
  if (!isRecord(parsed)) {
    return { ok: false, message: `${prefix} is corrupt: expected a JSON object` };
  }
  if (parsed.schemaVersion !== EXECUTION_RECORD_SCHEMA_VERSION) {
    const actual =
      typeof parsed.schemaVersion === "string" ? `"${parsed.schemaVersion}"` : "missing";
    return {
      ok: false,
      message: `${prefix} has unsupported schemaVersion ${actual} (expected "${EXECUTION_RECORD_SCHEMA_VERSION}")`
    };
  }
  if (typeof parsed.savedAt !== "string" || parseExecutionTimestamp(parsed.savedAt) === null) {
    return { ok: false, message: `${prefix} is corrupt: missing or invalid savedAt timestamp` };
  }
  if (!isRecord(parsed.record)) {
    return { ok: false, message: `${prefix} is corrupt: missing record payload` };
  }
  const record = normalizeExecutionRecord(parsed.record);
  if (!record) {
    return { ok: false, message: `${prefix} is corrupt: invalid execution record payload` };
  }
  return { ok: true, record, savedAt: parsed.savedAt };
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
    warnings.push(`${directory}: failed to read directory: ${errorMessage(cause)}`);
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

interface ScannedRecordEntry {
  file: string;
  record: TestExecutionRecord;
}

/**
 * Unified execution record store. Each record is persisted in its own run
 * directory (mirroring FileResultStore's layout):
 *   <baseDir>/<project>/<runId>/execution-record.json
 *
 * Records are created with `writeFileExclusiveAtomic`; an existing runId is
 * either an idempotent retry (same normalized record) or rejected as a
 * duplicate conflict. History is never overwritten.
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
    const persisted: PersistedExecutionRecord = {
      schemaVersion: EXECUTION_RECORD_SCHEMA_VERSION,
      savedAt: this.now().toISOString(),
      record: normalized
    };
    await mkdir(directory, { recursive: true });
    const outcome = await writeFileExclusiveAtomic(
      recordPath,
      `${JSON.stringify(persisted, null, 2)}\n`
    );
    if (outcome === "created") {
      return {
        runId: normalized.runId,
        caseId: normalized.caseId,
        project: normalized.project ?? "default",
        recordPath,
        record: normalized
      };
    }
    const existing = await readExistingExecutionRecord(recordPath, normalized.runId);
    if (!existing.ok) {
      throw new Error(existing.message);
    }
    if (JSON.stringify(existing.record) === JSON.stringify(normalized)) {
      return {
        runId: normalized.runId,
        caseId: normalized.caseId,
        project: normalized.project ?? "default",
        recordPath,
        record: existing.record
      };
    }
    throw new Error(
      `Duplicate execution runId "${normalized.runId}": refusing to overwrite existing execution record at ${recordPath}`
    );
  }

  /**
   * Non-destructive classification of what `save` would do for a record.
   * Used by dry-run migration and diagnostics.
   */
  async preview(record: TestExecutionRecord): Promise<ExecutionRecordPreviewResult> {
    const normalized = normalizeExecutionRecord(record);
    if (!normalized) {
      return {
        action: "invalid",
        recordPath: null,
        message: `Invalid execution record for case ${record?.caseId ?? "unknown"} (runId=${record?.runId ?? "unknown"})`
      };
    }
    const projectSegment = safeSegment(normalized.project ?? "default", "default");
    const runSegment = safeSegment(normalized.runId, "run");
    const recordPath = path.join(this.baseDir, projectSegment, runSegment, "execution-record.json");
    if (!(await exists(recordPath))) return { action: "create", recordPath };
    const existing = await readExistingExecutionRecord(recordPath, normalized.runId);
    if (!existing.ok) {
      return { action: "conflict", recordPath, message: existing.message };
    }
    if (JSON.stringify(existing.record) === JSON.stringify(normalized)) {
      return { action: "unchanged", recordPath };
    }
    return {
      action: "conflict",
      recordPath,
      message: `Duplicate execution runId "${normalized.runId}": refusing to overwrite existing execution record at ${recordPath}`
    };
  }

  /**
   * Non-throwing scan with explicit diagnostics for corrupt JSON, unsupported
   * schemas, invalid records and duplicate runIds. Duplicate runIds are kept
   * (never silently deduplicated) so integrity checks can report them.
   */
  async scan(filter: ExecutionRecordFilter = {}): Promise<ExecutionRecordScanResult> {
    const sinceMs = resolveFilterTime(filter.since, "since");
    const untilMs = resolveFilterTime(filter.until, "until");
    const files: string[] = [];
    const directoryWarnings: string[] = [];
    await collectFiles(this.baseDir, "execution-record.json", files, directoryWarnings);
    const issues: ExecutionRecordIssue[] = [];
    for (const warning of directoryWarnings) {
      const file = warning.split(":")[0] ?? this.baseDir;
      issues.push({ file, code: "unreadable", message: warning });
    }
    const entries: ScannedRecordEntry[] = [];
    for (const file of files) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(file, "utf8"));
      } catch (cause) {
        issues.push({
          file,
          code: "invalid-json",
          message: `${file}: corrupt execution record (${errorMessage(cause)})`
        });
        continue;
      }
      if (isRecord(parsed) && "schemaVersion" in parsed) {
        if (parsed.schemaVersion !== EXECUTION_RECORD_SCHEMA_VERSION) {
          issues.push({
            file,
            code: "unsupported-schema",
            message: `${file}: unsupported execution record schemaVersion ${JSON.stringify(parsed.schemaVersion)} (expected "${EXECUTION_RECORD_SCHEMA_VERSION}")`
          });
          continue;
        }
      }
      const rawRecord = isRecord(parsed) && isRecord(parsed.record) ? parsed.record : parsed;
      const record = normalizeExecutionRecord(rawRecord);
      if (!record) {
        issues.push({
          file,
          code: "invalid-record",
          message: `${file}: invalid execution record payload (expected runId/caseId/startedAt/status)`
        });
        continue;
      }
      entries.push({ file, record });
    }
    const filesByRunId = new Map<string, string[]>();
    for (const entry of entries) {
      const list = filesByRunId.get(entry.record.runId) ?? [];
      list.push(entry.file);
      filesByRunId.set(entry.record.runId, list);
    }
    const duplicateRunIds: string[] = [];
    for (const [runId, runFiles] of filesByRunId) {
      if (runFiles.length <= 1) continue;
      duplicateRunIds.push(runId);
      for (const file of runFiles) {
        issues.push({
          file,
          code: "duplicate-run-id",
          runId,
          message: `${file}: duplicate execution runId "${runId}" (${runFiles.length} records across store; kept for integrity validation)`
        });
      }
    }
    duplicateRunIds.sort((a, b) => a.localeCompare(b));
    const records = entries
      .filter((entry) => matchesFilter(entry.record, filter, sinceMs, untilMs))
      .map((entry) => entry.record)
      .sort(compareExecutionRecords);
    return { files, records, issues, duplicateRunIds };
  }

  async list(filter: ExecutionRecordFilter = {}): Promise<TestExecutionRecord[]> {
    const scan = await this.scan(filter);
    const blocking = scan.issues.filter((issue) => issue.code !== "duplicate-run-id");
    if (blocking.length > 0) {
      throw new Error(
        `Execution record store at ${this.baseDir} contains ${blocking.length} corrupt or unsupported record(s): ${blocking
          .map((issue) => issue.message)
          .join("; ")}`
      );
    }
    return scan.records;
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

/** Non-throwing store scan used by audit/integrity tooling. */
export async function scanExecutionRecords(
  baseDir: string,
  filter: ExecutionRecordFilter = {}
): Promise<ExecutionRecordScanResult> {
  const store = new ExecutionRecordStore(baseDir);
  return store.scan(filter);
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
 * Invalid/duplicate entries are reported in both `warnings` and structured
 * `diagnostics` — nothing is silently dropped.
 */
export async function loadExecutionRecordsFromRunsDir(
  runsDir: string
): Promise<LoadedExecutionRecordsFromRunsDir> {
  const resolved = path.resolve(runsDir);
  const warnings: string[] = [];
  const files: string[] = [];
  const diagnostics: ExecutionRecordIssue[] = [];
  await collectFiles(resolved, "result.json", files, warnings);
  for (const warning of warnings) {
    const file = warning.split(":")[0] ?? resolved;
    diagnostics.push({ file, code: "unreadable", message: warning });
  }
  const records: TestExecutionRecord[] = [];
  const filesByRunId = new Map<string, string[]>();
  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(file, "utf8"));
    } catch (cause) {
      const message = `${file}: skipped invalid JSON (${errorMessage(cause)})`;
      warnings.push(message);
      diagnostics.push({ file, code: "invalid-json", message });
      continue;
    }
    const directory = path.dirname(file);
    const run = parsePersistedRun(parsed, directory);
    if (!run) {
      const message = `${file}: skipped entry that is not a persisted run or test result`;
      warnings.push(message);
      diagnostics.push({ file, code: "not-a-run", message });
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
      const seenFiles = filesByRunId.get(record.runId) ?? [];
      const previous = seenFiles[0];
      if (previous !== undefined) {
        warnings.push(
          `${file}: duplicate runId ${record.runId} (already loaded from ${previous}); keeping both for integrity validation`
        );
      }
      seenFiles.push(file);
      filesByRunId.set(record.runId, seenFiles);
      records.push(record);
    } catch (cause) {
      const message = `${file}: failed to convert run ${run.runId}: ${errorMessage(cause)}`;
      warnings.push(message);
      diagnostics.push({
        file,
        code: "conversion-failed",
        runId: run.runId,
        message
      });
    }
  }
  for (const [runId, runFiles] of filesByRunId) {
    if (runFiles.length <= 1) continue;
    for (const file of runFiles) {
      diagnostics.push({
        file,
        code: "duplicate-run-id",
        runId,
        message: `${file}: duplicate runId ${runId} (${runFiles.length} persisted runs; kept for integrity validation)`
      });
    }
  }
  records.sort(compareExecutionRecords);
  return { records, files, warnings, diagnostics };
}
