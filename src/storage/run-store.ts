import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EvidenceRecord, TestResult } from "../core/types.js";

export const RUN_SCHEMA_VERSION = "autoqa.run.v1";

export interface PersistedRun {
  schemaVersion: typeof RUN_SCHEMA_VERSION;
  runId: string;
  savedAt: string;
  result: TestResult;
}

export interface PersistedEvidenceIndex {
  schemaVersion: typeof RUN_SCHEMA_VERSION;
  runId: string;
  caseId: string;
  savedAt: string;
  evidence: EvidenceRecord[];
}

export interface SaveRunOptions {
  runId?: string;
  now?: () => Date;
}

export interface SavedRun {
  runId: string;
  directory: string;
  resultPath: string;
  evidenceIndexPath: string;
}

/**
 * Persists one test result and its evidence index under:
 *   <baseDir>/<project>/<runId>/{result.json,evidence-index.json}
 * The runner has already resolved secrets and redacted the result, so stored
 * content never contains secret values.
 */
export class FileResultStore {
  constructor(
    private readonly baseDir: string,
    private readonly now: () => Date = () => new Date()
  ) {}

  async save(result: TestResult, options: SaveRunOptions = {}): Promise<SavedRun> {
    const savedAt = (options.now ?? this.now)().toISOString();
    const runId = options.runId ?? createRunId(result, options.now ?? this.now);
    const directory = path.join(
      this.baseDir,
      safeSegment(result.project, "project"),
      safeSegment(runId, "run")
    );
    const resultPath = path.join(directory, "result.json");
    const evidenceIndexPath = path.join(directory, "evidence-index.json");

    const persisted: PersistedRun = {
      schemaVersion: RUN_SCHEMA_VERSION,
      runId,
      savedAt,
      result
    };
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
    return { runId, directory, resultPath, evidenceIndexPath };
  }
}

function createRunId(result: TestResult, now: () => Date): string {
  const timestamp = now().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const suffix = randomBytes(3).toString("hex");
  return `${timestamp}-${safeSegment(result.caseId, "case")}-${suffix}`;
}

function safeSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_")
    .replace(/^\.+$/, "_")
    .trim()
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}
