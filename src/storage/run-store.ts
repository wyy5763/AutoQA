import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EvidenceRecord, TestResult } from "../core/types.js";
import type { TestEvent } from "../events/types.js";
import type { FailureCategory } from "../judgment/failure-classifier.js";

export const RUN_SCHEMA_VERSION = "autoqa.run.v1";

export interface RunSummary {
  runId: string;
  batchId?: string;
  project: string;
  caseId: string;
  caseVersion?: string;
  title: string;
  environment: string;
  priority?: TestResult["priority"];
  tags?: string[];
  status: TestResult["status"];
  risk?: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  stepCount: number;
  failedStepCount: number;
  assertionCount: number;
  failedAssertionCount: number;
  evidenceCount: number;
  eventCount: number;
  networkErrorCount: number;
  consoleErrorCount: number;
  pageErrorCount: number;
  diagnosisCategory?: FailureCategory;
}

export interface PersistedRun {
  schemaVersion: typeof RUN_SCHEMA_VERSION;
  runId: string;
  batchId?: string;
  savedAt: string;
  caseVersion?: string;
  summary: RunSummary;
  result: TestResult;
}

export interface PersistedEvidenceIndex {
  schemaVersion: typeof RUN_SCHEMA_VERSION;
  runId: string;
  caseId: string;
  savedAt: string;
  evidence: EvidenceRecord[];
}

export interface PersistedEvents {
  schemaVersion: typeof RUN_SCHEMA_VERSION;
  runId: string;
  caseId: string;
  savedAt: string;
  events: TestEvent[];
}

export interface SaveRunOptions {
  runId?: string;
  batchId?: string;
  now?: () => Date;
}

export interface SavedRun {
  runId: string;
  directory: string;
  resultPath: string;
  evidenceIndexPath: string;
  eventsPath?: string;
  historyPath: string;
  summary: RunSummary;
}

export function createRunId(caseId: string, now: () => Date = () => new Date()): string {
  const timestamp = now().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const suffix = randomBytes(3).toString("hex");
  return `${timestamp}-${safeSegment(caseId, "case")}-${suffix}`;
}

function buildSummary(result: TestResult, runId: string, batchId?: string): RunSummary {
  const events = result.events ?? [];
  const summary: RunSummary = {
    runId,
    project: result.project,
    caseId: result.caseId,
    title: result.title,
    environment: result.environment,
    status: result.status,
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    durationMs: result.durationMs,
    stepCount: result.steps.length,
    failedStepCount: result.steps.filter(
      (step) => step.status === "failed" || step.status === "blocked"
    ).length,
    assertionCount: result.assertions.length,
    failedAssertionCount: result.assertions.filter(
      (assertion) => assertion.status === "failed"
    ).length,
    evidenceCount: result.evidence.length,
    eventCount: events.length,
    networkErrorCount: events.filter(
      (event) => event.type === "network.failed" && event.metadata?.canceled !== true
    ).length,
    consoleErrorCount: events.filter((event) => event.type === "console.error").length,
    pageErrorCount: events.filter((event) => event.type === "page.error").length
  };
  if (batchId !== undefined) summary.batchId = batchId;
  if (result.caseVersion !== undefined) summary.caseVersion = result.caseVersion;
  if (result.priority !== undefined) summary.priority = result.priority;
  if (result.tags !== undefined) summary.tags = result.tags;
  if (result.riskDecision !== undefined) summary.risk = result.riskDecision.risk;
  if (result.diagnosis !== undefined) summary.diagnosisCategory = result.diagnosis.category;
  return summary;
}

/**
 * Persists one test result, its evidence index, optional normalized events and
 * an append-only project history line under:
 *   <baseDir>/<project>/<runId>/{result.json,evidence-index.json,events.json}
 *   <baseDir>/<project>/history.jsonl
 * The runner has already resolved secrets and redacted the result, so stored
 * content never contains secret values.
 */
export class FileResultStore {
  constructor(
    private readonly baseDir: string,
    private readonly now: () => Date = () => new Date()
  ) {}

  async save(result: TestResult, options: SaveRunOptions = {}): Promise<SavedRun> {
    const now = options.now ?? this.now;
    const savedAt = now().toISOString();
    const runId = options.runId ?? result.runId ?? createRunId(result.caseId, now);
    const projectDir = path.join(this.baseDir, safeSegment(result.project, "project"));
    const directory = path.join(projectDir, safeSegment(runId, "run"));
    const resultPath = path.join(directory, "result.json");
    const evidenceIndexPath = path.join(directory, "evidence-index.json");
    const historyPath = path.join(projectDir, "history.jsonl");

    const summary = buildSummary(result, runId, options.batchId);
    const persisted: PersistedRun = {
      schemaVersion: RUN_SCHEMA_VERSION,
      runId,
      savedAt,
      summary,
      result
    };
    if (options.batchId !== undefined) persisted.batchId = options.batchId;
    if (result.caseVersion !== undefined) persisted.caseVersion = result.caseVersion;
    const evidenceIndex: PersistedEvidenceIndex = {
      schemaVersion: RUN_SCHEMA_VERSION,
      runId,
      caseId: result.caseId,
      savedAt,
      evidence: result.evidence
    };

    await mkdir(directory, { recursive: true });
    await writeFile(resultPath, `${JSON.stringify(persisted, null, 2)}\n`, "utf8");
    await writeFile(evidenceIndexPath, `${JSON.stringify(evidenceIndex, null, 2)}\n`, "utf8");

    let eventsPath: string | undefined;
    const events = result.events ?? [];
    if (events.length > 0) {
      const persistedEvents: PersistedEvents = {
        schemaVersion: RUN_SCHEMA_VERSION,
        runId,
        caseId: result.caseId,
        savedAt,
        events
      };
      eventsPath = path.join(directory, "events.json");
      await writeFile(eventsPath, `${JSON.stringify(persistedEvents, null, 2)}\n`, "utf8");
    }
    await appendFile(historyPath, `${JSON.stringify(summary)}\n`, "utf8");

    const saved: SavedRun = {
      runId,
      directory,
      resultPath,
      evidenceIndexPath,
      historyPath,
      summary
    };
    if (eventsPath !== undefined) saved.eventsPath = eventsPath;
    return saved;
  }

  async readHistory(project: string): Promise<RunSummary[]> {
    const historyPath = path.join(this.baseDir, safeSegment(project, "project"), "history.jsonl");
    let content: string;
    try {
      content = await readFile(historyPath, "utf8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw cause;
    }
    const entries: RunSummary[] = [];
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        entries.push(JSON.parse(trimmed) as RunSummary);
      } catch {
        // Ignore a partially written/corrupt line instead of failing history reads.
      }
    }
    return entries;
  }
}

function safeSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_")
    .replace(/^\.+$/, "_")
    .trim()
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}
