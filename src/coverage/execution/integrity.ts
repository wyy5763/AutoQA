import { copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  compareExecutionRecords,
  naturalCompareStrings,
  normalizeExecutionRecord,
  normalizeExecutionStatus,
  parseExecutionTimestamp
} from "./execution-normalizer.js";
import {
  ExecutionRecordStore,
  loadExecutionRecordsFromRunsDir,
  scanExecutionRecords
} from "./run-store.js";
import type {
  CoverageExecutionStatus,
  CoverageReport,
  TestExecutionRecord
} from "../types.js";

export type ExecutionIntegritySeverity = "error" | "warning" | "info";

export type ExecutionIntegrityCategory =
  | "duplicate-run-id"
  | "missing-case"
  | "missing-feature"
  | "invalid-association"
  | "invalid-result"
  | "invalid-timestamp"
  | "time-anomaly"
  | "unknown-field"
  | "corrupt-record"
  | "project-mismatch"
  | "project-cross-talk"
  | "missing-object"
  | "data-inconsistency"
  | "quarantined";

export interface ExecutionIntegrityIssue {
  code: string;
  category: ExecutionIntegrityCategory;
  severity: ExecutionIntegritySeverity;
  message: string;
  source?: string;
  file?: string;
  runId?: string;
  caseId?: string;
  requirementId?: string;
  project?: string;
}

export interface QuarantinedItem {
  sourcePath: string;
  code: string;
  reason: string;
}

export interface ExecutionIntegritySummary {
  totalRecords: number;
  uniqueRunIds: number;
  duplicateRunIds: string[];
  totalCases: number;
  legacyCases: number;
  invalidLegacyResults: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  valid: boolean;
  byCategory: Record<string, number>;
}

export interface ExecutionIntegrityReport {
  schemaVersion: 1;
  generatedAt: string;
  project: string;
  inputs: {
    storeDir?: string;
    runsDir?: string;
    matrixPath?: string;
    recordCount: number;
  };
  summary: ExecutionIntegritySummary;
  issues: ExecutionIntegrityIssue[];
  quarantined: QuarantinedItem[];
  records: TestExecutionRecord[];
}

export interface ExecutionIntegrityOptions {
  storeDir?: string;
  runsDir?: string;
  matrixPath?: string;
  records?: TestExecutionRecord[];
  knownCaseIds?: string[];
  knownFeatureIds?: string[];
  coverageReport?: CoverageReport;
  project?: string;
  now?: () => Date;
}

const ALLOWED_PERSISTED_FIELDS = new Set(["schemaVersion", "savedAt", "record"]);
const ALLOWED_RECORD_FIELDS = new Set([
  "runId",
  "caseId",
  "featureIds",
  "status",
  "startedAt",
  "finishedAt",
  "durationMs",
  "engine",
  "source",
  "evidence",
  "environment",
  "batchId",
  "project",
  "title",
  "failureReason"
]);
const CORRUPT_CODES = new Set([
  "invalid-json",
  "invalid-record",
  "unsupported-schema",
  "unreadable",
  "not-a-run",
  "conversion-failed"
]);
const LEGACY_RESULT_TOKEN =
  /^(pass|passed|passes|success|succeeded|ok|fail|failed|failure|error|blocked|broken|partial|skip|skipped|unknown|通过|成功|不通过|失败|阻塞|跳过|部分|部分通过|未知|无法确定)$/i;
const UNKNOWN_STATUS_TOKEN = /^(unknown|未知|无法确定)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_")
    .replace(/^\.+$/, "_")
    .trim()
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function legacyOutcome(
  value: string | null | undefined
): "passed" | "failed" | "unknown" | null {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (raw.length === 0) return null;
  if (/^(pass|passed|passes|success|succeeded|ok|通过|成功)$/i.test(raw)) return "passed";
  if (/^(fail|failed|failure|error|blocked|broken|不通过|失败|阻塞)$/i.test(raw)) {
    return "failed";
  }
  return "unknown";
}

function legacyStatus(value: string | null | undefined): CoverageExecutionStatus {
  const outcome = legacyOutcome(value);
  if (outcome === "passed") return "passed";
  if (outcome === "failed") return "failed";
  return "unknown";
}

interface LegacyCandidate {
  timeMs: number | null;
  runId: string | null;
  executedAt: string | null;
  rawResult: string | null;
  index: number;
  note: string | null;
}

function isNewerLegacyCandidate(candidate: LegacyCandidate, current: LegacyCandidate): boolean {
  const candidateHasTime = candidate.timeMs !== null;
  const currentHasTime = current.timeMs !== null;
  if (candidateHasTime !== currentHasTime) return candidateHasTime;
  if (candidateHasTime && currentHasTime && candidate.timeMs !== current.timeMs) {
    return (candidate.timeMs ?? 0) > (current.timeMs ?? 0);
  }
  const candidateHasRun = candidate.runId !== null;
  const currentHasRun = current.runId !== null;
  if (candidateHasRun !== currentHasRun) return candidateHasRun;
  if (candidate.runId !== null && current.runId !== null) {
    const comparison = naturalCompareStrings(candidate.runId, current.runId);
    if (comparison !== 0) return comparison > 0;
  }
  return candidate.index > current.index;
}

function selectLatestLegacyExecution(caseRaw: Record<string, unknown>): {
  executed: boolean;
  rawResult: string | null;
  status: CoverageExecutionStatus;
  outcome: "passed" | "failed" | "unknown" | null;
  executedAt: string | null;
  runId: string | null;
  executionIndex: number;
  note: string | null;
  lastResultRaw: string | null;
  latestExecutionRaw: string | null;
} {
  const executionsRaw = Array.isArray(caseRaw.executions) ? caseRaw.executions : [];
  const candidates: LegacyCandidate[] = [];
  executionsRaw.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const dateRaw =
      typeof entry.executedAt === "string"
        ? entry.executedAt
        : typeof entry.date === "string"
          ? entry.date
          : undefined;
    candidates.push({
      timeMs: parseExecutionTimestamp(dateRaw),
      runId:
        typeof entry.runId === "string" && entry.runId.trim().length > 0
          ? entry.runId.trim()
          : null,
      executedAt: dateRaw ?? null,
      rawResult: typeof entry.result === "string" ? entry.result : null,
      index,
      note: typeof entry.note === "string" ? entry.note : null
    });
  });
  const lastResultRaw = typeof caseRaw.lastResult === "string" ? caseRaw.lastResult : null;
  const lastExecutedRaw =
    typeof caseRaw.lastExecuted === "string" ? caseRaw.lastExecuted : null;
  if (lastResultRaw !== null || lastExecutedRaw !== null) {
    candidates.push({
      timeMs: parseExecutionTimestamp(lastExecutedRaw),
      runId: null,
      executedAt: lastExecutedRaw,
      rawResult: lastResultRaw,
      index: -1,
      note: null
    });
  }
  if (candidates.length === 0) {
    return {
      executed: false,
      rawResult: null,
      status: "unknown",
      outcome: null,
      executedAt: null,
      runId: null,
      executionIndex: -1,
      note: null,
      lastResultRaw,
      latestExecutionRaw: null
    };
  }
  let selected = candidates[0] as LegacyCandidate;
  for (const candidate of candidates.slice(1)) {
    if (isNewerLegacyCandidate(candidate, selected)) selected = candidate;
  }
  const selectedResult = legacyOutcome(selected.rawResult);
  const normalizedRaw =
    selectedResult !== null
      ? selected.rawResult
      : lastResultRaw;
  const normalized = legacyOutcome(normalizedRaw);
  const executed =
    executionsRaw.length > 0 ||
    (typeof normalizedRaw === "string" && normalizedRaw.trim().length > 0) ||
    (lastExecutedRaw !== null && lastExecutedRaw.trim().length > 0);
  return {
    executed,
    rawResult: normalizedRaw,
    status: legacyStatus(normalizedRaw),
    outcome: executed ? normalized ?? "unknown" : null,
    executedAt: selected.executedAt,
    runId: selected.runId,
    executionIndex: selected.index,
    note: selected.note,
    lastResultRaw,
    latestExecutionRaw: selected.index >= 0 ? selected.rawResult : null
  };
}

interface RecordEntry {
  record: TestExecutionRecord;
  source: "store" | "runs-dir" | "records";
  file?: string;
  projectKey: string;
}

function severityRank(severity: ExecutionIntegritySeverity): number {
  if (severity === "error") return 0;
  if (severity === "warning") return 1;
  return 2;
}

/**
 * Audits historical execution data sources (Run Store, AutoQA runs directory,
 * legacy tester-bak matrix, explicit records) for duplicate runIds, missing
 * objects, invalid associations/results/timestamps, unknown fields, corrupt
 * files, project cross-talk and unrecognized legacy values. Unrecognized data
 * is listed in `quarantined` and never silently deleted.
 */
export async function auditExecutionHistory(
  options: ExecutionIntegrityOptions = {}
): Promise<ExecutionIntegrityReport> {
  const now = options.now ?? (() => new Date());
  const generatedAt = now().toISOString();
  const issues: ExecutionIntegrityIssue[] = [];
  const quarantined: QuarantinedItem[] = [];
  const entries: RecordEntry[] = [];
  const addIssue = (issue: ExecutionIntegrityIssue): void => {
    issues.push(issue);
  };
  const addQuarantine = (item: QuarantinedItem): void => {
    if (
      quarantined.some(
        (existing) => existing.sourcePath === item.sourcePath && existing.code === item.code
      )
    ) {
      return;
    }
    quarantined.push(item);
  };
  const knownCaseIds = new Set<string>(options.knownCaseIds ?? []);
  const knownFeatureIds = new Set<string>(options.knownFeatureIds ?? []);
  if (options.coverageReport !== undefined) {
    for (const item of options.coverageReport.caseExecutions) knownCaseIds.add(item.id);
    for (const feature of options.coverageReport.features) knownFeatureIds.add(feature.id);
  }
  let legacyCases = 0;
  let invalidLegacyResults = 0;
  let matrixProject = "";
  let matrixCaseCount = 0;

  // 1. Legacy tester-bak matrix.
  if (options.matrixPath !== undefined) {
    const matrixPath = path.resolve(options.matrixPath);
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(matrixPath, "utf8"));
    } catch (cause) {
      const reason = `${matrixPath}: unreadable legacy matrix (${errorMessage(cause)})`;
      addIssue({
        code: "matrix-unreadable",
        category: "corrupt-record",
        severity: "error",
        message: reason,
        source: "matrix",
        file: matrixPath
      });
      addQuarantine({ sourcePath: matrixPath, code: "matrix-unreadable", reason });
      raw = null;
    }
    if (raw !== null) {
      if (!isRecord(raw) || !Array.isArray(raw.cases)) {
        const reason = `${matrixPath}: legacy matrix must be an object with a cases array`;
        addIssue({
          code: "matrix-invalid",
          category: "corrupt-record",
          severity: "error",
          message: reason,
          source: "matrix",
          file: matrixPath
        });
        addQuarantine({ sourcePath: matrixPath, code: "matrix-invalid", reason });
      } else {
        if (typeof raw.project === "string") matrixProject = raw.project;
        if (
          options.project !== undefined &&
          options.project.length > 0 &&
          matrixProject.length > 0 &&
          matrixProject !== options.project
        ) {
          addIssue({
            code: "matrix-project-mismatch",
            category: "project-mismatch",
            severity: "warning",
            message: `legacy matrix project "${matrixProject}" differs from expected project "${options.project}"`,
            source: "matrix",
            file: matrixPath,
            project: matrixProject
          });
        }
        const requirementIds = new Set<string>();
        const requirementCases = new Map<string, string[]>();
        const rawRequirements = Array.isArray(raw.requirements) ? raw.requirements : [];
        rawRequirements.forEach((entry, index) => {
          if (!isRecord(entry) || typeof entry.id !== "string" || entry.id.length === 0) {
            addIssue({
              code: "matrix-invalid-requirement",
              category: "corrupt-record",
              severity: "warning",
              message: `${matrixPath}: requirements[${index}] is not a valid requirement object`,
              source: "matrix",
              file: matrixPath
            });
            addQuarantine({
              sourcePath: `${matrixPath}#requirements[${index}]`,
              code: "invalid-legacy-entry",
              reason: "requirements entry is not a valid object with id"
            });
            return;
          }
          if (requirementIds.has(entry.id)) {
            addIssue({
              code: "legacy-duplicate-requirement-id",
              category: "data-inconsistency",
              severity: "error",
              message: `legacy matrix has duplicate requirement id "${entry.id}"`,
              source: "matrix",
              file: matrixPath,
              requirementId: entry.id
            });
          }
          requirementIds.add(entry.id);
          const cases = Array.isArray(entry.cases)
            ? entry.cases.filter((item): item is string => typeof item === "string")
            : [];
          requirementCases.set(entry.id, cases);
        });

        const caseIds = new Set<string>();
        raw.cases.forEach((entry, index) => {
          if (!isRecord(entry) || typeof entry.id !== "string" || entry.id.trim().length === 0) {
            const reason = `${matrixPath}: cases[${index}] is not a valid case object with id`;
            addIssue({
              code: "matrix-invalid-case",
              category: "corrupt-record",
              severity: "error",
              message: reason,
              source: "matrix",
              file: matrixPath
            });
            addQuarantine({
              sourcePath: `${matrixPath}#cases[${index}]`,
              code: "invalid-legacy-entry",
              reason
            });
            return;
          }
          const caseId = entry.id.trim();
          if (caseIds.has(caseId)) {
            addIssue({
              code: "legacy-duplicate-case-id",
              category: "data-inconsistency",
              severity: "error",
              message: `legacy matrix has duplicate case id "${caseId}"`,
              source: "matrix",
              file: matrixPath,
              caseId
            });
          }
          caseIds.add(caseId);
          knownCaseIds.add(caseId);

          if (typeof entry.req === "string" && entry.req.length > 0) {
            if (!requirementIds.has(entry.req)) {
              addIssue({
                code: "legacy-case-missing-requirement",
                category: "missing-object",
                severity: "warning",
                message: `legacy case ${caseId} references missing requirement ${entry.req}`,
                source: "matrix",
                file: matrixPath,
                caseId,
                requirementId: entry.req
              });
            }
          }

          const executionsRaw = Array.isArray(entry.executions) ? entry.executions : [];
          if (entry.executions !== undefined && !Array.isArray(entry.executions)) {
            addIssue({
              code: "legacy-invalid-executions",
              category: "data-inconsistency",
              severity: "warning",
              message: `legacy case ${caseId} has a non-array executions field`,
              source: "matrix",
              file: matrixPath,
              caseId
            });
          }
          executionsRaw.forEach((execution, executionIndex) => {
            if (!isRecord(execution)) {
              addIssue({
                code: "legacy-invalid-execution-entry",
                category: "data-inconsistency",
                severity: "warning",
                message: `legacy case ${caseId} executions[${executionIndex}] is not an object`,
                source: "matrix",
                file: matrixPath,
                caseId
              });
              addQuarantine({
                sourcePath: `${matrixPath}#cases[${index}].executions[${executionIndex}]`,
                code: "invalid-legacy-entry",
                reason: "execution entry is not an object"
              });
              return;
            }
            if (typeof execution.result === "string" && execution.result.trim().length > 0) {
              if (!LEGACY_RESULT_TOKEN.test(execution.result.trim())) {
                invalidLegacyResults += 1;
                addIssue({
                  code: "legacy-unknown-result",
                  category: "invalid-result",
                  severity: "warning",
                  message: `legacy case ${caseId} executions[${executionIndex}] has unrecognized result "${execution.result}"`,
                  source: "matrix",
                  file: matrixPath,
                  caseId
                });
              }
            }
            const dateValue =
              typeof execution.executedAt === "string"
                ? execution.executedAt
                : typeof execution.date === "string"
                  ? execution.date
                  : undefined;
            if (dateValue !== undefined && parseExecutionTimestamp(dateValue) === null) {
              addIssue({
                code: "legacy-invalid-timestamp",
                category: "invalid-timestamp",
                severity: "error",
                message: `legacy case ${caseId} executions[${executionIndex}] has invalid timestamp "${dateValue}"`,
                source: "matrix",
                file: matrixPath,
                caseId
              });
            }
          });

          if (typeof entry.lastResult === "string" && entry.lastResult.trim().length > 0) {
            if (!LEGACY_RESULT_TOKEN.test(entry.lastResult.trim())) {
              invalidLegacyResults += 1;
              addIssue({
                code: "legacy-unknown-result",
                category: "invalid-result",
                severity: "warning",
                message: `legacy case ${caseId} has unrecognized lastResult "${entry.lastResult}"`,
                source: "matrix",
                file: matrixPath,
                caseId
              });
            }
          }
          if (typeof entry.lastExecuted === "string" && entry.lastExecuted.trim().length > 0) {
            if (parseExecutionTimestamp(entry.lastExecuted) === null) {
              addIssue({
                code: "legacy-invalid-timestamp",
                category: "invalid-timestamp",
                severity: "error",
                message: `legacy case ${caseId} has invalid lastExecuted "${entry.lastExecuted}"`,
                source: "matrix",
                file: matrixPath,
                caseId
              });
            }
          }
          const selected = selectLatestLegacyExecution(entry);
          if (selected.executed) {
            legacyCases += 1;
            if (
              selected.executedAt === null ||
              parseExecutionTimestamp(selected.executedAt) === null
            ) {
              addIssue({
                code: "legacy-missing-timestamp",
                category: "invalid-timestamp",
                severity: "warning",
                message: `legacy case ${caseId} is marked executed but has no valid execution timestamp`,
                source: "matrix",
                file: matrixPath,
                caseId
              });
            }
            if (
              selected.lastResultRaw !== null &&
              selected.latestExecutionRaw !== null &&
              selected.lastResultRaw.trim().toUpperCase() !==
                selected.latestExecutionRaw.trim().toUpperCase()
            ) {
              addIssue({
                code: "legacy-last-result-mismatch",
                category: "data-inconsistency",
                severity: "info",
                message: `legacy case ${caseId} lastResult "${selected.lastResultRaw}" differs from latest executions[] result "${selected.latestExecutionRaw}"`,
                source: "matrix",
                file: matrixPath,
                caseId
              });
            }
          }
        });
        for (const [requirementId, cases] of requirementCases) {
          for (const caseId of cases) {
            if (!caseIds.has(caseId)) {
              addIssue({
                code: "legacy-requirement-missing-case",
                category: "missing-object",
                severity: "warning",
                message: `legacy requirement ${requirementId} references missing case ${caseId}`,
                source: "matrix",
                file: matrixPath,
                requirementId,
                caseId
              });
            }
          }
        }
        matrixCaseCount = raw.cases.length;
      }
    }
  }

  // 2. Run Store.
  if (options.storeDir !== undefined) {
    const storeDir = path.resolve(options.storeDir);
    const scan = await scanExecutionRecords(storeDir);
    for (const issue of scan.issues) {
      if (issue.code === "duplicate-run-id") continue;
      const message = issue.message;
      addIssue({
        code: `store-${issue.code}`,
        category: CORRUPT_CODES.has(issue.code) ? "corrupt-record" : "data-inconsistency",
        severity: "error",
        message,
        source: "store",
        file: issue.file,
        ...(issue.runId !== undefined ? { runId: issue.runId } : {})
      });
      addQuarantine({ sourcePath: issue.file, code: issue.code, reason: message });
    }
    for (const file of scan.files) {
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(file, "utf8"));
      } catch {
        continue;
      }
      if (!isRecord(raw)) continue;
      for (const key of Object.keys(raw)) {
        if (!ALLOWED_PERSISTED_FIELDS.has(key)) {
          addIssue({
            code: "unknown-field",
            category: "unknown-field",
            severity: "warning",
            message: `${file}: unknown persisted field "${key}"`,
            source: "store",
            file
          });
        }
      }
      if (isRecord(raw.record)) {
        for (const key of Object.keys(raw.record)) {
          if (!ALLOWED_RECORD_FIELDS.has(key)) {
            addIssue({
              code: "unknown-field",
              category: "unknown-field",
              severity: "warning",
              message: `${file}: unknown execution record field "${key}"`,
              source: "store",
              file,
              ...(typeof raw.record.runId === "string" ? { runId: raw.record.runId } : {})
            });
          }
        }
        if (
          typeof raw.record.status === "string" &&
          normalizeExecutionStatus(raw.record.status) === "unknown" &&
          !UNKNOWN_STATUS_TOKEN.test(raw.record.status.trim())
        ) {
          addIssue({
            code: "invalid-status",
            category: "invalid-result",
            severity: "warning",
            message: `${file}: unrecognized execution status "${raw.record.status}"`,
            source: "store",
            file,
            ...(typeof raw.record.runId === "string" ? { runId: raw.record.runId } : {})
          });
        }
        const relative = path.relative(storeDir, file).split(path.sep);
        if (relative.length >= 3) {
          const projectSegment = relative[0] ?? "";
          const runSegment = relative[1] ?? "";
          const recordProject =
            typeof raw.record.project === "string" && raw.record.project.trim().length > 0
              ? raw.record.project.trim()
              : "default";
          const expectedProjectSegment = sanitizeSegment(recordProject, "default");
          if (projectSegment !== expectedProjectSegment) {
            addIssue({
              code: "project-path-mismatch",
              category: "project-mismatch",
              severity: "error",
              message: `${file}: store project segment "${projectSegment}" does not match record project "${recordProject}"`,
              source: "store",
              file,
              project: recordProject,
              ...(typeof raw.record.runId === "string" ? { runId: raw.record.runId } : {})
            });
          }
          if (
            typeof raw.record.runId === "string" &&
            runSegment !== sanitizeSegment(raw.record.runId.trim(), "run")
          ) {
            addIssue({
              code: "run-id-path-mismatch",
              category: "data-inconsistency",
              severity: "warning",
              message: `${file}: store run directory "${runSegment}" does not match runId "${raw.record.runId}"`,
              source: "store",
              file,
              runId: raw.record.runId
            });
          }
        }
      }
    }
    for (const record of scan.records) {
      entries.push({ record, source: "store", projectKey: record.project ?? "default" });
    }
  }

  // 3. AutoQA runs directory (`<runsDir>/<project>/<runId>/result.json`).
  if (options.runsDir !== undefined) {
    const runsDir = path.resolve(options.runsDir);
    const loaded = await loadExecutionRecordsFromRunsDir(runsDir);
    for (const diagnostic of loaded.diagnostics) {
      if (diagnostic.code === "duplicate-run-id") continue;
      const corrupt = CORRUPT_CODES.has(diagnostic.code);
      addIssue({
        code: `runs-${diagnostic.code}`,
        category: corrupt ? "corrupt-record" : "data-inconsistency",
        severity: corrupt ? "error" : "warning",
        message: diagnostic.message,
        source: "runs-dir",
        file: diagnostic.file,
        ...(diagnostic.runId !== undefined ? { runId: diagnostic.runId } : {})
      });
      if (corrupt) {
        addQuarantine({
          sourcePath: diagnostic.file,
          code: diagnostic.code,
          reason: diagnostic.message
        });
      }
    }
    for (const file of loaded.files) {
      if (!loaded.records.length) break;
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(file, "utf8"));
      } catch {
        continue;
      }
      if (!isRecord(raw)) continue;
      const result = isRecord(raw.result) ? raw.result : raw;
      const project =
        typeof result.project === "string" && result.project.trim().length > 0
          ? result.project.trim()
          : undefined;
      const relative = path.relative(runsDir, file).split(path.sep);
      if (project !== undefined && relative.length >= 3) {
        const projectSegment = relative[0] ?? "";
        if (projectSegment !== sanitizeSegment(project, "default")) {
          addIssue({
            code: "runs-project-path-mismatch",
            category: "project-mismatch",
            severity: "warning",
            message: `${file}: runs directory project segment "${projectSegment}" does not match result project "${project}"`,
            source: "runs-dir",
            file,
            project
          });
        }
      }
    }
    for (const record of loaded.records) {
      entries.push({ record, source: "runs-dir", projectKey: record.project ?? "default" });
    }
  }

  // 4. Explicit in-memory records.
  for (const record of options.records ?? []) {
    const normalized = normalizeExecutionRecord(record);
    if (normalized === null) {
      addIssue({
        code: "record-invalid",
        category: "corrupt-record",
        severity: "error",
        message: `invalid explicit execution record for case ${record?.caseId ?? "unknown"} (runId=${record?.runId ?? "unknown"})`,
        source: "records"
      });
      continue;
    }
    entries.push({ record: normalized, source: "records", projectKey: normalized.project ?? "default" });
  }

  // 5. Per-record validation.
  const nowMs = now().getTime();
  for (const entry of entries) {
    const { record, source } = entry;
    const label = `${source}${entry.file !== undefined ? ` (${entry.file})` : ""}`;
    const startedMs = parseExecutionTimestamp(record.startedAt);
    if (startedMs === null) {
      addIssue({
        code: "execution-invalid-timestamp",
        category: "invalid-timestamp",
        severity: "error",
        message: `runId ${record.runId} has invalid startedAt "${record.startedAt}" [${label}]`,
        source,
        runId: record.runId,
        caseId: record.caseId,
        ...(entry.file !== undefined ? { file: entry.file } : {})
      });
    }
    const finishedMs =
      record.finishedAt !== undefined ? parseExecutionTimestamp(record.finishedAt) : null;
    if (record.finishedAt !== undefined && finishedMs === null) {
      addIssue({
        code: "execution-invalid-timestamp",
        category: "invalid-timestamp",
        severity: "error",
        message: `runId ${record.runId} has invalid finishedAt "${record.finishedAt}" [${label}]`,
        source,
        runId: record.runId,
        caseId: record.caseId,
        ...(entry.file !== undefined ? { file: entry.file } : {})
      });
    }
    if (startedMs !== null && finishedMs !== null && finishedMs < startedMs) {
      addIssue({
        code: "execution-time-anomaly",
        category: "time-anomaly",
        severity: "error",
        message: `runId ${record.runId} finishedAt is earlier than startedAt [${label}]`,
        source,
        runId: record.runId,
        caseId: record.caseId,
        ...(entry.file !== undefined ? { file: entry.file } : {})
      });
    }
    if (record.durationMs !== undefined && record.durationMs < 0) {
      addIssue({
        code: "execution-duration-anomaly",
        category: "time-anomaly",
        severity: "error",
        message: `runId ${record.runId} has negative durationMs ${record.durationMs} [${label}]`,
        source,
        runId: record.runId,
        caseId: record.caseId,
        ...(entry.file !== undefined ? { file: entry.file } : {})
      });
    }
    if (startedMs !== null && startedMs > nowMs + 24 * 60 * 60 * 1000) {
      addIssue({
        code: "execution-future-timestamp",
        category: "time-anomaly",
        severity: "warning",
        message: `runId ${record.runId} startedAt is in the future (${record.startedAt}) [${label}]`,
        source,
        runId: record.runId,
        caseId: record.caseId,
        ...(entry.file !== undefined ? { file: entry.file } : {})
      });
    }
    if (record.status === "unknown") {
      addIssue({
        code: "execution-unknown-result",
        category: "invalid-result",
        severity: "warning",
        message: `runId ${record.runId} has unknown execution result [${label}]`,
        source,
        runId: record.runId,
        caseId: record.caseId,
        ...(entry.file !== undefined ? { file: entry.file } : {})
      });
    }
    if (record.source === "unknown") {
      addIssue({
        code: "execution-unknown-source",
        category: "data-inconsistency",
        severity: "warning",
        message: `runId ${record.runId} has unknown execution source, excluded from trusted evidence [${label}]`,
        source,
        runId: record.runId,
        caseId: record.caseId,
        ...(entry.file !== undefined ? { file: entry.file } : {})
      });
    }
    if (
      options.project !== undefined &&
      record.project !== undefined &&
      record.project !== options.project
    ) {
      addIssue({
        code: "execution-project-mismatch",
        category: "project-mismatch",
        severity: "error",
        message: `runId ${record.runId} project "${record.project}" differs from expected project "${options.project}" [${label}]`,
        source,
        runId: record.runId,
        caseId: record.caseId,
        project: record.project,
        ...(entry.file !== undefined ? { file: entry.file } : {})
      });
    }
    if (knownCaseIds.size > 0 && !knownCaseIds.has(record.caseId)) {
      addIssue({
        code: "execution-unknown-case",
        category: "missing-case",
        severity: "warning",
        message: `runId ${record.runId} references missing case "${record.caseId}" [${label}]`,
        source,
        runId: record.runId,
        caseId: record.caseId,
        ...(entry.file !== undefined ? { file: entry.file } : {})
      });
    }
    for (const featureId of record.featureIds) {
      if (knownFeatureIds.size > 0 && !knownFeatureIds.has(featureId)) {
        addIssue({
          code: "execution-unknown-feature",
          category: "missing-feature",
          severity: "warning",
          message: `runId ${record.runId} references missing feature "${featureId}" [${label}]`,
          source,
          runId: record.runId,
          caseId: record.caseId,
          ...(entry.file !== undefined ? { file: entry.file } : {})
        });
        continue;
      }
      if (options.coverageReport !== undefined) {
        const feature = options.coverageReport.features.find((item) => item.id === featureId);
        if (
          feature !== undefined &&
          !feature.mappings.some((mapping) => mapping.caseId === record.caseId)
        ) {
          addIssue({
            code: "execution-feature-association-mismatch",
            category: "invalid-association",
            severity: "warning",
            message: `runId ${record.runId} links feature "${featureId}" but feature ${featureId} has no mapping to case ${record.caseId} [${label}]`,
            source,
            runId: record.runId,
            caseId: record.caseId,
            ...(entry.file !== undefined ? { file: entry.file } : {})
          });
        }
      }
    }
  }

  // 6. Duplicate runIds and cross-project runId reuse.
  const entriesByRunId = new Map<string, RecordEntry[]>();
  for (const entry of entries) {
    const list = entriesByRunId.get(entry.record.runId) ?? [];
    list.push(entry);
    entriesByRunId.set(entry.record.runId, list);
  }
  const duplicateRunIds: string[] = [];
  for (const [runId, runEntries] of entriesByRunId) {
    if (runEntries.length <= 1) continue;
    duplicateRunIds.push(runId);
    const sources = runEntries.map((entry) =>
      entry.file !== undefined ? `${entry.source}:${entry.file}` : entry.source
    );
    addIssue({
      code: "duplicate-execution-run-id",
      category: "duplicate-run-id",
      severity: "error",
      message: `duplicate runId "${runId}" appears ${runEntries.length} times (${sources.join("; ")}); all copies kept for review`,
      runId
    });
    const projects = Array.from(new Set(runEntries.map((entry) => entry.projectKey)));
    if (projects.length > 1) {
      addIssue({
        code: "execution-project-cross-talk",
        category: "project-cross-talk",
        severity: "error",
        message: `runId "${runId}" is reused across projects (${projects.join(", ")}), possible project data cross-talk`,
        runId
      });
    }
  }
  duplicateRunIds.sort((a, b) => a.localeCompare(b));

  const errorCount = issues.filter((issue) => issue.severity === "error").length;
  const warningCount = issues.filter((issue) => issue.severity === "warning").length;
  const infoCount = issues.filter((issue) => issue.severity === "info").length;
  const byCategory: Record<string, number> = {};
  for (const issue of issues) {
    byCategory[issue.category] = (byCategory[issue.category] ?? 0) + 1;
  }
  issues.sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      a.category.localeCompare(b.category) ||
      a.code.localeCompare(b.code) ||
      a.message.localeCompare(b.message)
  );
  const records = entries.map((entry) => entry.record).sort(compareExecutionRecords);
  const inputs: ExecutionIntegrityReport["inputs"] = {
    recordCount: records.length
  };
  if (options.storeDir !== undefined) inputs.storeDir = path.resolve(options.storeDir);
  if (options.runsDir !== undefined) inputs.runsDir = path.resolve(options.runsDir);
  if (options.matrixPath !== undefined) inputs.matrixPath = path.resolve(options.matrixPath);
  const project = options.project ?? matrixProject ?? options.coverageReport?.project ?? "";
  if (matrixCaseCount === 0 && knownCaseIds.size > 0) matrixCaseCount = knownCaseIds.size;
  return {
    schemaVersion: 1,
    generatedAt,
    project,
    inputs,
    summary: {
      totalRecords: records.length,
      uniqueRunIds: entriesByRunId.size,
      duplicateRunIds,
      totalCases: matrixCaseCount,
      legacyCases,
      invalidLegacyResults,
      errorCount,
      warningCount,
      infoCount,
      valid: errorCount === 0,
      byCategory
    },
    issues,
    quarantined,
    records
  };
}

export function renderExecutionIntegrityMarkdown(report: ExecutionIntegrityReport): string {
  const lines: string[] = [];
  lines.push("# 历史执行数据完整性检查报告");
  lines.push("");
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 项目：${report.project || "-"}`);
  lines.push(`- 输入：${report.inputs.storeDir ? `store=${report.inputs.storeDir}` : ""}${report.inputs.runsDir ? ` runsDir=${report.inputs.runsDir}` : ""}${report.inputs.matrixPath ? ` matrix=${report.inputs.matrixPath}` : ""}${!report.inputs.storeDir && !report.inputs.runsDir && !report.inputs.matrixPath ? "显式 records" : ""}`);
  lines.push(
    `- 结论：${report.summary.valid ? "通过（无阻塞错误）" : `存在 ${report.summary.errorCount} 个阻塞错误`} · 错误 ${report.summary.errorCount} · 警告 ${report.summary.warningCount} · 提示 ${report.summary.infoCount}`
  );
  lines.push(
    `- 记录统计：有效记录 ${report.summary.totalRecords} · 唯一 runId ${report.summary.uniqueRunIds} · 重复 runId ${report.summary.duplicateRunIds.length} · 用例 ${report.summary.totalCases} · legacy 执行用例 ${report.summary.legacyCases} · 无法识别 legacy 结果 ${report.summary.invalidLegacyResults}`
  );
  lines.push(
    `- 分类统计：${Object.entries(report.summary.byCategory).map(([key, value]) => `${key}=${value}`).join("，") || "无"}`
  );
  lines.push("");
  lines.push("## 问题清单");
  lines.push("");
  if (report.issues.length === 0) {
    lines.push("未发现历史执行数据异常。");
  } else {
    lines.push("| 级别 | 类别 | 代码 | 来源 | runId | 用例 | 需求 | 说明 |");
    lines.push("|---|---|---|---|---|---|---|---|");
    for (const issue of report.issues.slice(0, 500)) {
      lines.push(
        `| ${issue.severity} | ${issue.category} | ${issue.code} | ${issue.source ?? "-"} | ${issue.runId ?? "-"} | ${issue.caseId ?? "-"} | ${issue.requirementId ?? "-"} | ${issue.message.replace(/\|/g, "\\|")} |`
      );
    }
    if (report.issues.length > 500) {
      lines.push(`| ... | 其余 ${report.issues.length - 500} 条详见 JSON 报告 | - | - | - | - | - | - |`);
    }
  }
  lines.push("");
  lines.push("## 隔离清单（无法识别/损坏数据，未删除）");
  lines.push("");
  if (report.quarantined.length === 0) {
    lines.push("无。");
  } else {
    lines.push("| 来源路径 | 代码 | 原因 |");
    lines.push("|---|---|---|");
    for (const item of report.quarantined) {
      lines.push(
        `| ${item.sourcePath.replace(/\|/g, "\\|")} | ${item.code} | ${item.reason.replace(/\|/g, "\\|")} |`
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

export interface ExecutionMigrationOptions {
  sourceStoreDir?: string;
  sourceRunsDir?: string;
  matrixPath?: string;
  outDir: string;
  dryRun?: boolean;
  backupDir?: string;
  quarantineDir?: string;
  project?: string;
  now?: () => Date;
}

export type ExecutionMigrationAction = "created" | "planned" | "unchanged" | "conflict" | "failed";

export interface ExecutionMigrationOutcome {
  runId: string;
  caseId: string;
  project: string;
  status: string;
  source: string;
  action: ExecutionMigrationAction;
  recordPath?: string;
  message?: string;
}

export interface ExecutionMigrationFailure {
  source: string;
  runId?: string;
  caseId?: string;
  reason: string;
}

export interface ExecutionMigrationReport {
  schemaVersion: 1;
  generatedAt: string;
  dryRun: boolean;
  outDir: string;
  inputs: {
    sourceStoreDir?: string;
    sourceRunsDir?: string;
    matrixPath?: string;
  };
  backup: {
    performed: boolean;
    dir: string | null;
    fileCount: number;
    files: string[];
  };
  quarantine: {
    dir: string | null;
    manifestPath: string | null;
    items: Array<QuarantinedItem & { quarantinePath: string | null }>;
  };
  stats: {
    candidates: number;
    plannedCreated: number;
    created: number;
    unchanged: number;
    conflicts: number;
    failed: number;
    skippedInvalid: number;
    skippedUnexecuted: number;
    byProject: Record<string, number>;
    byStatus: Record<string, number>;
  };
  outcomes: ExecutionMigrationOutcome[];
  failures: ExecutionMigrationFailure[];
  postIntegrity: ExecutionIntegrityReport | null;
  acceptance: { passed: boolean; reasons: string[] };
}

async function walkFiles(directory: string, output: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) await walkFiles(fullPath, output);
    else if (entry.isFile()) output.push(fullPath);
  }
}

function timestampToken(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

function dateToken(value: string | null): string {
  if (value === null) return "unknown";
  const parsed = parseExecutionTimestamp(value);
  if (parsed === null) return sanitizeSegment(value, "unknown").replace(/\s+/g, "_");
  return new Date(parsed).toISOString().slice(0, 10).replace(/-/g, "");
}

interface MigrationCandidate {
  record: TestExecutionRecord;
  source: string;
}

/**
 * Migrates historical execution data (Run Store, AutoQA runs directory and/or
 * legacy tester-bak matrix) into a unified Run Store directory. Never modifies
 * source data: records are copied/created in `outDir`; existing destination
 * files are backed up (dot-prefixed `.backups/` directory, ignored by scanners)
 * before writing; unrecognized files are quarantined under `.quarantine/` and
 * listed in the report; re-running is idempotent (same content => unchanged);
 * a fresh integrity audit runs on the destination afterwards.
 */
export async function migrateExecutionHistory(
  options: ExecutionMigrationOptions
): Promise<ExecutionMigrationReport> {
  if (
    options.sourceStoreDir === undefined &&
    options.sourceRunsDir === undefined &&
    options.matrixPath === undefined
  ) {
    throw new Error(
      "migrateExecutionHistory requires at least one source: sourceStoreDir, sourceRunsDir, or matrixPath"
    );
  }
  const now = options.now ?? (() => new Date());
  const generatedAt = now().toISOString();
  const outDir = path.resolve(options.outDir);
  const dryRun = options.dryRun === true;
  const candidates: MigrationCandidate[] = [];
  const quarantined: QuarantinedItem[] = [];
  const failures: ExecutionMigrationFailure[] = [];
  let skippedInvalid = 0;
  let skippedUnexecuted = 0;
  const matrixCaseIds = new Set<string>();
  const addQuarantine = (item: QuarantinedItem): void => {
    if (
      quarantined.some(
        (existing) => existing.sourcePath === item.sourcePath && existing.code === item.code
      )
    ) {
      return;
    }
    quarantined.push(item);
  };

  if (options.sourceStoreDir !== undefined) {
    const storeDir = path.resolve(options.sourceStoreDir);
    const scan = await scanExecutionRecords(storeDir);
    for (const issue of scan.issues) {
      if (issue.code === "duplicate-run-id") continue;
      skippedInvalid += 1;
      addQuarantine({ sourcePath: issue.file, code: issue.code, reason: issue.message });
    }
    for (const record of scan.records) {
      candidates.push({ record, source: `store:${storeDir}` });
    }
  }

  if (options.sourceRunsDir !== undefined) {
    const runsDir = path.resolve(options.sourceRunsDir);
    const loaded = await loadExecutionRecordsFromRunsDir(runsDir);
    for (const diagnostic of loaded.diagnostics) {
      if (diagnostic.code === "duplicate-run-id") continue;
      if (!CORRUPT_CODES.has(diagnostic.code)) continue;
      skippedInvalid += 1;
      addQuarantine({
        sourcePath: diagnostic.file,
        code: diagnostic.code,
        reason: diagnostic.message
      });
    }
    for (const record of loaded.records) {
      candidates.push({ record, source: `runs-dir:${runsDir}` });
    }
  }

  let matrixProject: string | undefined;
  if (options.matrixPath !== undefined) {
    const matrixPath = path.resolve(options.matrixPath);
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(matrixPath, "utf8"));
    } catch (cause) {
      failures.push({
        source: matrixPath,
        reason: `legacy matrix unreadable: ${errorMessage(cause)}`
      });
      raw = null;
    }
    if (raw !== null && (!isRecord(raw) || !Array.isArray(raw.cases))) {
      failures.push({
        source: matrixPath,
        reason: "legacy matrix must be an object with a cases array"
      });
    } else if (isRecord(raw)) {
      if (typeof raw.project === "string" && raw.project.length > 0) {
        matrixProject = raw.project;
      }
      const project = matrixProject ?? options.project ?? "default";
      const projectToken = sanitizeSegment(project, "default");
      const legacyCases = Array.isArray(raw.cases) ? raw.cases : [];
      legacyCases.forEach((entry, index) => {
        if (!isRecord(entry) || typeof entry.id !== "string" || entry.id.trim().length === 0) {
          skippedInvalid += 1;
          addQuarantine({
            sourcePath: `${matrixPath}#cases[${index}]`,
            code: "invalid-legacy-entry",
            reason: "cases entry is not a valid object with id"
          });
          return;
        }
        const caseId = entry.id.trim();
        matrixCaseIds.add(caseId);
        const selected = selectLatestLegacyExecution(entry);
        if (!selected.executed) {
          skippedUnexecuted += 1;
          return;
        }
        const startedAt = selected.executedAt;
        if (startedAt === null || parseExecutionTimestamp(startedAt) === null) {
          failures.push({
            source: `matrix:${matrixPath}`,
            caseId,
            reason: `cannot migrate executed legacy case: missing or invalid execution timestamp (${String(startedAt)})`
          });
          return;
        }
        const resultToken =
          selected.rawResult !== null && selected.rawResult.trim().length > 0
            ? selected.rawResult.trim()
            : "UNKNOWN";
        const indexToken = selected.executionIndex >= 0 ? `e${selected.executionIndex + 1}` : "last";
        const runId = `legacy-${projectToken}-${caseId}-${dateToken(startedAt)}-${indexToken}`;
        const evidenceDescription = [
          `legacy tester-bak matrix ${matrixPath}#cases[${index}]`,
          `result=${resultToken}`,
          selected.executionIndex >= 0 ? `executionIndex=${selected.executionIndex + 1}` : "source=lastResult",
          selected.note !== null && selected.note.length > 0 ? `note=${selected.note}` : ""
        ]
          .filter((part) => part.length > 0)
          .join("; ");
        const record: TestExecutionRecord = {
          runId,
          caseId,
          featureIds: [],
          status: selected.status,
          startedAt,
          engine: "legacy",
          source: "legacy",
          evidence: [{ type: "log", description: evidenceDescription }],
          project
        };
        if (typeof entry.title === "string" && entry.title.trim().length > 0) {
          record.title = entry.title.trim();
        }
        if (selected.status === "failed" && selected.note !== null && selected.note.length > 0) {
          record.failureReason = selected.note;
        }
        candidates.push({ record, source: `matrix:${matrixPath}` });
      });
    }
  }

  const store = new ExecutionRecordStore(outDir, now);
  const byProject: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  for (const candidate of candidates) {
    const projectKey = candidate.record.project ?? "default";
    byProject[projectKey] = (byProject[projectKey] ?? 0) + 1;
    byStatus[candidate.record.status] = (byStatus[candidate.record.status] ?? 0) + 1;
  }

  // Backup existing destination files before writing.
  const backup: ExecutionMigrationReport["backup"] = {
    performed: false,
    dir: null,
    fileCount: 0,
    files: []
  };
  if (!dryRun) {
    const existingFiles: string[] = [];
    await walkFiles(outDir, existingFiles);
    if (existingFiles.length > 0) {
      const backupDir =
        options.backupDir !== undefined
          ? path.resolve(options.backupDir)
          : path.join(outDir, ".backups", timestampToken(now()));
      for (const file of existingFiles) {
        const relative = path.relative(outDir, file);
        const destination = path.join(backupDir, relative);
        await mkdir(path.dirname(destination), { recursive: true });
        await copyFile(file, destination);
        backup.files.push(destination);
      }
      backup.performed = true;
      backup.dir = backupDir;
      backup.fileCount = backup.files.length;
    }
  }

  // Quarantine unrecognized/corrupt source files without deleting originals.
  const quarantineReport: ExecutionMigrationReport["quarantine"] = {
    dir: null,
    manifestPath: null,
    items: quarantined.map((item) => ({ ...item, quarantinePath: null }))
  };
  if (!dryRun && quarantined.length > 0) {
    const quarantineDir =
      options.quarantineDir !== undefined
        ? path.resolve(options.quarantineDir)
        : path.join(outDir, ".quarantine", timestampToken(now()));
    await mkdir(quarantineDir, { recursive: true });
    const manifestItems: Array<QuarantinedItem & { quarantinePath: string | null }> = [];
    let copyIndex = 0;
    const copiedSourceFiles = new Map<string, string>();
    const copySourceFile = async (sourceFile: string): Promise<string | null> => {
      const cached = copiedSourceFiles.get(sourceFile);
      if (cached !== undefined) return cached;
      try {
        const info = await stat(sourceFile);
        if (!info.isFile()) return null;
        copyIndex += 1;
        const name = `q-${String(copyIndex).padStart(3, "0")}-${path.basename(sourceFile)}`;
        const destination = path.join(quarantineDir, name);
        await copyFile(sourceFile, destination);
        copiedSourceFiles.set(sourceFile, destination);
        return destination;
      } catch {
        return null;
      }
    };
    for (const item of quarantined) {
      const sourceFile = item.sourcePath.split("#")[0] ?? item.sourcePath;
      const quarantinePath = await copySourceFile(sourceFile);
      manifestItems.push({ ...item, quarantinePath });
    }
    const manifestPath = path.join(quarantineDir, "quarantine.json");
    await writeFile(
      manifestPath,
      `${JSON.stringify({ generatedAt, items: manifestItems }, null, 2)}\n`,
      "utf8"
    );
    quarantineReport.dir = quarantineDir;
    quarantineReport.manifestPath = manifestPath;
    quarantineReport.items = manifestItems;
  }

  const outcomes: ExecutionMigrationOutcome[] = [];
  const stats = {
    candidates: candidates.length,
    plannedCreated: 0,
    created: 0,
    unchanged: 0,
    conflicts: 0,
    failed: 0,
    skippedInvalid,
    skippedUnexecuted,
    byProject,
    byStatus
  };
  for (const candidate of candidates) {
    const { record, source } = candidate;
    const project = record.project ?? "default";
    const preview = await store.preview(record);
    if (dryRun) {
      if (preview.action === "create") {
        stats.plannedCreated += 1;
        const outcome: ExecutionMigrationOutcome = {
          runId: record.runId,
          caseId: record.caseId,
          project,
          status: record.status,
          source,
          action: "planned"
        };
        if (preview.recordPath !== null) outcome.recordPath = preview.recordPath;
        outcomes.push(outcome);
      } else if (preview.action === "unchanged") {
        stats.unchanged += 1;
        const outcome: ExecutionMigrationOutcome = {
          runId: record.runId,
          caseId: record.caseId,
          project,
          status: record.status,
          source,
          action: "unchanged"
        };
        if (preview.recordPath !== null) outcome.recordPath = preview.recordPath;
        outcomes.push(outcome);
      } else {
        // conflict or invalid
        if (preview.action === "invalid") {
          stats.failed += 1;
          failures.push({
            source,
            runId: record.runId,
            caseId: record.caseId,
            reason: preview.message ?? "invalid execution record"
          });
        } else {
          stats.conflicts += 1;
          failures.push({
            source,
            runId: record.runId,
            caseId: record.caseId,
            reason: preview.message ?? "duplicate runId conflict"
          });
        }
        const outcome: ExecutionMigrationOutcome = {
          runId: record.runId,
          caseId: record.caseId,
          project,
          status: record.status,
          source,
          action: preview.action === "invalid" ? "failed" : "conflict"
        };
        if (preview.recordPath !== null) outcome.recordPath = preview.recordPath;
        if (preview.message !== undefined) outcome.message = preview.message;
        outcomes.push(outcome);
      }
      continue;
    }
    try {
      const saved = await store.save(record);
      if (preview.action === "create") {
        stats.created += 1;
        outcomes.push({
          runId: record.runId,
          caseId: record.caseId,
          project,
          status: record.status,
          source,
          action: "created",
          recordPath: saved.recordPath
        });
      } else {
        stats.unchanged += 1;
        outcomes.push({
          runId: record.runId,
          caseId: record.caseId,
          project,
          status: record.status,
          source,
          action: "unchanged",
          recordPath: saved.recordPath
        });
      }
    } catch (cause) {
      const message = errorMessage(cause);
      const action: ExecutionMigrationAction =
        preview.action === "conflict" ? "conflict" : "failed";
      if (action === "conflict") stats.conflicts += 1;
      else stats.failed += 1;
      failures.push({
        source,
        runId: record.runId,
        caseId: record.caseId,
        reason: message
      });
      const outcome: ExecutionMigrationOutcome = {
        runId: record.runId,
        caseId: record.caseId,
        project,
        status: record.status,
        source,
        action,
        message
      };
      if (preview.recordPath !== null) outcome.recordPath = preview.recordPath;
      outcomes.push(outcome);
    }
  }

  let postIntegrity: ExecutionIntegrityReport | null = null;
  if (!dryRun) {
    const postOptions: ExecutionIntegrityOptions = { storeDir: outDir, now };
    if (options.project !== undefined) postOptions.project = options.project;
    if (matrixCaseIds.size > 0) postOptions.knownCaseIds = Array.from(matrixCaseIds);
    postIntegrity = await auditExecutionHistory(postOptions);
  }

  const reasons: string[] = [];
  if (stats.failed > 0) reasons.push(`${stats.failed} candidate(s) failed to migrate`);
  if (stats.conflicts > 0) {
    reasons.push(`${stats.conflicts} conflict(s) kept existing records untouched`);
  }
  if (postIntegrity !== null && !postIntegrity.summary.valid) {
    reasons.push(
      `post-migration integrity check found ${postIntegrity.summary.errorCount} error(s)`
    );
  }
  const inputs: ExecutionMigrationReport["inputs"] = {};
  if (options.sourceStoreDir !== undefined) {
    inputs.sourceStoreDir = path.resolve(options.sourceStoreDir);
  }
  if (options.sourceRunsDir !== undefined) {
    inputs.sourceRunsDir = path.resolve(options.sourceRunsDir);
  }
  if (options.matrixPath !== undefined) {
    inputs.matrixPath = path.resolve(options.matrixPath);
  }
  return {
    schemaVersion: 1,
    generatedAt,
    dryRun,
    outDir,
    inputs,
    backup,
    quarantine: quarantineReport,
    stats,
    outcomes,
    failures,
    postIntegrity,
    acceptance: { passed: reasons.length === 0, reasons }
  };
}

export function renderExecutionMigrationMarkdown(
  report: ExecutionMigrationReport
): string {
  const lines: string[] = [];
  lines.push("# 历史执行数据迁移报告");
  lines.push("");
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 模式：${report.dryRun ? "dry-run（未写入任何文件）" : "实际迁移"}`);
  lines.push(`- 目标 Run Store：${report.outDir}`);
  lines.push(
    `- 来源：${[
      report.inputs.sourceStoreDir ? `store=${report.inputs.sourceStoreDir}` : "",
      report.inputs.sourceRunsDir ? `runsDir=${report.inputs.sourceRunsDir}` : "",
      report.inputs.matrixPath ? `matrix=${report.inputs.matrixPath}` : ""
    ]
      .filter((part) => part.length > 0)
      .join(" · ")}`
  );
  lines.push(
    `- 迁移统计：候选 ${report.stats.candidates} · 计划新增(dry-run) ${report.stats.plannedCreated} · 已新增 ${report.stats.created} · 幂等跳过(unchanged) ${report.stats.unchanged} · 冲突 ${report.stats.conflicts} · 失败 ${report.stats.failed} · 跳过无效 ${report.stats.skippedInvalid} · 跳过未执行 ${report.stats.skippedUnexecuted}`
  );
  lines.push(
    `- 按项目：${Object.entries(report.stats.byProject).map(([key, value]) => `${key}=${value}`).join("，") || "无"}`
  );
  lines.push(
    `- 按状态：${Object.entries(report.stats.byStatus).map(([key, value]) => `${key}=${value}`).join("，") || "无"}`
  );
  lines.push(
    `- 迁移前备份：${report.backup.performed ? `${report.backup.dir}（${report.backup.fileCount} 个文件）` : "无需备份（目标为空或 dry-run）"}`
  );
  lines.push(
    `- 隔离：${report.quarantine.items.length} 项${report.quarantine.dir ? ` · 目录 ${report.quarantine.dir}` : ""}${report.quarantine.manifestPath ? ` · 清单 ${report.quarantine.manifestPath}` : ""}`
  );
  lines.push(
    `- 迁移后完整性检查：${report.postIntegrity === null ? "dry-run 未执行" : report.postIntegrity.summary.valid ? `通过（错误 0，警告 ${report.postIntegrity.summary.warningCount}，提示 ${report.postIntegrity.summary.infoCount}）` : `失败（错误 ${report.postIntegrity.summary.errorCount}）`}`
  );
  lines.push(
    `- 验收：${report.acceptance.passed ? "通过" : `未通过（${report.acceptance.reasons.join("；")}）`}`
  );
  lines.push("");
  lines.push("## 失败/冲突记录");
  lines.push("");
  if (report.failures.length === 0) {
    lines.push("无。");
  } else {
    lines.push("| 来源 | runId | 用例 | 原因 |");
    lines.push("|---|---|---|---|");
    for (const failure of report.failures.slice(0, 300)) {
      lines.push(
        `| ${failure.source} | ${failure.runId ?? "-"} | ${failure.caseId ?? "-"} | ${failure.reason.replace(/\|/g, "\\|")} |`
      );
    }
    if (report.failures.length > 300) {
      lines.push(`| ... | 其余 ${report.failures.length - 300} 条详见 JSON 报告 | - | - |`);
    }
  }
  lines.push("");
  lines.push("## 隔离清单");
  lines.push("");
  if (report.quarantine.items.length === 0) {
    lines.push("无。");
  } else {
    lines.push("| 来源路径 | 代码 | 原因 | 隔离副本 |");
    lines.push("|---|---|---|---|");
    for (const item of report.quarantine.items) {
      lines.push(
        `| ${item.sourcePath.replace(/\|/g, "\\|")} | ${item.code} | ${item.reason.replace(/\|/g, "\\|")} | ${item.quarantinePath ?? "未复制（dry-run）"} |`
      );
    }
  }
  lines.push("");
  if (report.postIntegrity !== null) {
    lines.push("## 迁移后完整性检查摘要");
    lines.push("");
    lines.push(
      `- 记录 ${report.postIntegrity.summary.totalRecords} · 唯一 runId ${report.postIntegrity.summary.uniqueRunIds} · 重复 runId ${report.postIntegrity.summary.duplicateRunIds.length} · 错误 ${report.postIntegrity.summary.errorCount} · 警告 ${report.postIntegrity.summary.warningCount}`
    );
    for (const issue of report.postIntegrity.issues.slice(0, 100)) {
      lines.push(`- [${issue.severity}/${issue.category}] ${issue.code}: ${issue.message}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
