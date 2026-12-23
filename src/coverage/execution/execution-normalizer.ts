import type { TestResult } from "../../core/types.js";
import { createRunId } from "../../storage/run-store.js";
import type {
  CoverageExecutionEvidence,
  CoverageExecutionSource,
  CoverageExecutionStatus,
  TestExecutionEnvironment,
  TestExecutionRecord
} from "../types.js";

export interface RunRecordOptions {
  runId?: string;
  batchId?: string;
  project?: string;
  title?: string;
  featureIds?: string[];
  source?: CoverageExecutionSource;
  engine?: string;
  browser?: string;
  version?: string;
  eventsUri?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseExecutionTimestamp(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(trimmed)) return null;
  const normalized = trimmed
    .replace(/\//g, "-")
    .replace(
      /^(\d{4})-(\d{1,2})-(\d{1,2})/,
      (_match, year: string, month: string, day: string) =>
        `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`
    )
    .replace(" ", "T");
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : parsed;
}

export function naturalCompareStrings(left: string, right: string): number {
  const leftParts = left.match(/\d+|\D+/g) ?? [];
  const rightParts = right.match(/\d+|\D+/g) ?? [];
  const length = Math.min(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index] ?? "";
    const b = rightParts[index] ?? "";
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      const diff = Number(a) - Number(b);
      if (diff !== 0) return diff < 0 ? -1 : 1;
      if (a.length !== b.length) return a.length < b.length ? -1 : 1;
    } else if (a !== b) {
      return a < b ? -1 : 1;
    }
  }
  return leftParts.length - rightParts.length;
}

export function normalizeExecutionStatus(value: unknown): CoverageExecutionStatus | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (raw.length === 0) return null;
  if (/^(pass|passed|passes|success|succeeded|ok|通过|成功)$/i.test(raw)) return "passed";
  if (/^(fail|failed|failure|blocked|broken|不通过|失败|阻塞)$/i.test(raw)) return "failed";
  if (/^(error|errored|exception|crash|异常|错误)$/i.test(raw)) return "error";
  if (/^(skip|skipped|ignored|跳过|忽略)$/i.test(raw)) return "skipped";
  if (/^(unknown|未知|无法确定)$/i.test(raw)) return "unknown";
  return "unknown";
}

export function normalizeExecutionSource(value: unknown): CoverageExecutionSource {
  if (typeof value !== "string") return "unknown";
  const normalized = value.trim().toLowerCase();
  if (normalized === "autoqa") return "autoqa";
  if (normalized === "import" || normalized === "imported" || normalized === "external") {
    return "import";
  }
  if (normalized === "legacy") return "legacy";
  return "unknown";
}

function normalizeEvidenceType(
  value: unknown
): CoverageExecutionEvidence["type"] | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "screenshot") return "screenshot";
  if (normalized === "console") return "console";
  if (normalized === "network") return "network";
  if (normalized === "log" || normalized === "snapshot") return "log";
  if (normalized === "video" || normalized === "trace") return "video";
  return null;
}

function parseEvidenceList(value: unknown): CoverageExecutionEvidence[] {
  if (!Array.isArray(value)) return [];
  const evidence: CoverageExecutionEvidence[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const type = normalizeEvidenceType(item.type);
    if (!type) continue;
    const parsed: CoverageExecutionEvidence = { type };
    if (typeof item.uri === "string" && item.uri.trim().length > 0) {
      parsed.uri = item.uri.trim();
    }
    if (typeof item.description === "string" && item.description.trim().length > 0) {
      parsed.description = item.description.trim();
    }
    evidence.push(parsed);
  }
  return evidence;
}

function parseEnvironment(value: unknown): TestExecutionEnvironment | undefined {
  if (!isRecord(value)) return undefined;
  const environment: TestExecutionEnvironment = {};
  if (typeof value.baseUrl === "string" && value.baseUrl.length > 0) {
    environment.baseUrl = value.baseUrl;
  }
  if (typeof value.browser === "string" && value.browser.length > 0) {
    environment.browser = value.browser;
  }
  if (typeof value.version === "string" && value.version.length > 0) {
    environment.version = value.version;
  }
  return Object.keys(environment).length > 0 ? environment : undefined;
}

export function normalizeExecutionRecord(value: unknown): TestExecutionRecord | null {
  if (!isRecord(value)) return null;
  const runId =
    typeof value.runId === "string" && value.runId.trim().length > 0
      ? value.runId.trim()
      : undefined;
  const caseId =
    typeof value.caseId === "string" && value.caseId.trim().length > 0
      ? value.caseId.trim()
      : undefined;
  const startedAt =
    typeof value.startedAt === "string" && value.startedAt.trim().length > 0
      ? value.startedAt.trim()
      : undefined;
  const status = normalizeExecutionStatus(value.status);
  if (runId === undefined || caseId === undefined || startedAt === undefined || !status) {
    return null;
  }
  const record: TestExecutionRecord = {
    runId,
    caseId,
    featureIds: Array.isArray(value.featureIds)
      ? Array.from(
          new Set(
            value.featureIds
              .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
              .map((item) => item.trim())
          )
        )
      : [],
    status,
    startedAt,
    engine:
      typeof value.engine === "string" && value.engine.trim().length > 0
        ? value.engine.trim()
        : "ego",
    source: normalizeExecutionSource(value.source),
    evidence: parseEvidenceList(value.evidence)
  };
  if (typeof value.finishedAt === "string" && value.finishedAt.trim().length > 0) {
    record.finishedAt = value.finishedAt.trim();
  }
  if (typeof value.durationMs === "number" && Number.isFinite(value.durationMs)) {
    record.durationMs = value.durationMs;
  }
  if (typeof value.batchId === "string" && value.batchId.trim().length > 0) {
    record.batchId = value.batchId.trim();
  }
  if (typeof value.project === "string" && value.project.trim().length > 0) {
    record.project = value.project.trim();
  }
  if (typeof value.title === "string" && value.title.trim().length > 0) {
    record.title = value.title.trim();
  }
  if (typeof value.failureReason === "string" && value.failureReason.trim().length > 0) {
    record.failureReason = value.failureReason.trim();
  }
  const environment = parseEnvironment(value.environment);
  if (environment) record.environment = environment;
  return record;
}

function mapEvidenceKind(
  kind: string
): CoverageExecutionEvidence["type"] | null {
  if (kind === "screenshot") return "screenshot";
  if (kind === "snapshot") return "log";
  if (kind === "console") return "console";
  if (kind === "network") return "network";
  if (kind === "trace") return "video";
  return "log";
}

function statusFromTestResult(result: TestResult): CoverageExecutionStatus {
  if (result.status === "passed") return "passed";
  if (result.status === "skipped" || result.status === "blocked") return "skipped";
  const hasFailedAssertion = result.assertions.some((assertion) => assertion.status === "failed");
  if (result.error && !hasFailedAssertion && !result.diagnosis) return "error";
  return "failed";
}

function failureReasonFromTestResult(result: TestResult): string | undefined {
  if (result.diagnosis) {
    return `[${result.diagnosis.category}] ${result.diagnosis.summary}`;
  }
  if (typeof result.error === "string" && result.error.trim().length > 0) {
    return result.error.trim();
  }
  const failedAssertion = result.assertions.find((assertion) => assertion.status === "failed");
  if (failedAssertion) return failedAssertion.message;
  const failedStep = result.steps.find(
    (step) => step.status === "failed" || step.status === "blocked"
  );
  if (failedStep) {
    return failedStep.message ?? `step ${failedStep.stepId} ${failedStep.status}`;
  }
  return undefined;
}

function buildEvidenceFromTestResult(
  result: TestResult,
  eventsUri: string | undefined
): CoverageExecutionEvidence[] {
  const evidence: CoverageExecutionEvidence[] = [];
  for (const item of result.evidence ?? []) {
    const type = mapEvidenceKind(item.kind);
    if (!type) continue;
    const entry: CoverageExecutionEvidence = { type };
    if (typeof item.path === "string" && item.path.length > 0) entry.uri = item.path;
    if (typeof item.description === "string" && item.description.length > 0) {
      entry.description = item.description;
    }
    evidence.push(entry);
  }
  const events = result.events ?? [];
  const networkEvents = events.filter(
    (event) =>
      event.type === "network.failed" ||
      (event.type === "network.response" && typeof event.status === "number" && event.status >= 400)
  );
  for (const event of networkEvents.slice(0, 5)) {
    const parts = [event.method, event.url].filter(
      (part): part is string => typeof part === "string" && part.length > 0
    );
    if (typeof event.status === "number") parts.push(`HTTP ${event.status}`);
    if (event.message) parts.push(event.message);
    const description = parts.join(" ").slice(0, 300) || "network error";
    const entry: CoverageExecutionEvidence = { type: "network", description };
    if (eventsUri) entry.uri = eventsUri;
    evidence.push(entry);
  }
  const consoleEvents = events.filter(
    (event) => event.type === "console.error" || event.type === "page.error"
  );
  for (const event of consoleEvents.slice(0, 5)) {
    const description = [event.type, event.url, event.message]
      .filter((part): part is string => typeof part === "string" && part.length > 0)
      .join(" ")
      .slice(0, 300);
    const entry: CoverageExecutionEvidence = {
      type: "console",
      description: description || "console error"
    };
    if (eventsUri) entry.uri = eventsUri;
    evidence.push(entry);
  }
  if (eventsUri && events.length > 0) {
    evidence.push({ type: "log", uri: eventsUri, description: "normalized test events" });
  }
  return evidence;
}

export function recordFromTestResult(
  result: TestResult,
  options: RunRecordOptions = {}
): TestExecutionRecord {
  const runId = options.runId ?? result.runId ?? createRunId(result.caseId);
  const status = statusFromTestResult(result);
  const record: TestExecutionRecord = {
    runId,
    caseId: result.caseId,
    featureIds: options.featureIds ? Array.from(new Set(options.featureIds)) : [],
    status,
    startedAt: result.startedAt,
    engine: options.engine ?? "ego",
    source: options.source ?? "autoqa",
    evidence: buildEvidenceFromTestResult(result, options.eventsUri)
  };
  if (typeof result.finishedAt === "string" && result.finishedAt.length > 0) {
    record.finishedAt = result.finishedAt;
  }
  if (typeof result.durationMs === "number" && Number.isFinite(result.durationMs)) {
    record.durationMs = result.durationMs;
  }
  if (options.batchId !== undefined) record.batchId = options.batchId;
  const project = options.project ?? result.project;
  if (project !== undefined) record.project = project;
  const title = options.title ?? result.title;
  if (title !== undefined) record.title = title;
  const reason = failureReasonFromTestResult(result);
  if (reason) record.failureReason = reason;
  const environment: TestExecutionEnvironment = { baseUrl: result.environment };
  if (options.browser) environment.browser = options.browser;
  if (options.version) environment.version = options.version;
  record.environment = environment;
  return record;
}

function recordTimestamp(record: TestExecutionRecord): number {
  return (
    parseExecutionTimestamp(record.finishedAt) ??
    parseExecutionTimestamp(record.startedAt) ??
    0
  );
}

function sourcePriority(source: CoverageExecutionSource): number {
  if (source === "autoqa") return 3;
  if (source === "import") return 2;
  if (source === "legacy") return 1;
  return 0;
}

export function compareExecutionRecords(
  left: TestExecutionRecord,
  right: TestExecutionRecord
): number {
  const timeDiff = recordTimestamp(left) - recordTimestamp(right);
  if (timeDiff !== 0) return timeDiff;
  const priorityDiff = sourcePriority(left.source) - sourcePriority(right.source);
  if (priorityDiff !== 0) return priorityDiff;
  return naturalCompareStrings(left.runId, right.runId);
}

export function selectLatestExecutionRecord(
  records: TestExecutionRecord[]
): TestExecutionRecord | null {
  let latest: TestExecutionRecord | null = null;
  for (const record of records) {
    if (!latest || compareExecutionRecords(record, latest) > 0) {
      latest = record;
    }
  }
  return latest;
}
