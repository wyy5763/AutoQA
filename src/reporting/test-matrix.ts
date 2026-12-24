import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { loadCasesFromPaths } from "../coverage/index.js";
import type { CoverageCase } from "../coverage/index.js";
import { withFileLock, writeFileAtomic } from "./matrix-lock.js";
import type { FileLockOptions } from "./matrix-lock.js";
import { formatLocalDate, formatLocalTime } from "./workspace.js";

export const MATRIX_SCHEMA_VERSION = 1;

export const MATRIX_RESULTS = [
  "PASS",
  "FAIL",
  "WARN",
  "SKIP",
  "PARTIAL",
  "BLOCKED",
  "PENDING",
  "NOT_EXECUTED",
  "UNKNOWN"
] as const;
export type MatrixResult = (typeof MATRIX_RESULTS)[number];

export const MATRIX_BUG_STATUSES = [
  "OPEN_CANDIDATE",
  "SUBMITTED",
  "FIXED_VERIFIED",
  "NOT_FIXED",
  "CLOSED_NOT_BUG",
  "WONT_FIX"
] as const;
export type MatrixBugStatus = (typeof MATRIX_BUG_STATUSES)[number];

export const BUG_STATUS_LABELS: Record<MatrixBugStatus, string> = {
  OPEN_CANDIDATE: "待评审·未提交",
  SUBMITTED: "已提交禅道",
  FIXED_VERIFIED: "已解决·复测通过",
  NOT_FIXED: "未修复",
  CLOSED_NOT_BUG: "非缺陷关闭",
  WONT_FIX: "不修复"
};

export const MATRIX_RESULT_STYLES: Record<MatrixResult, { style: string; label: string }> = {
  PASS: { style: "bg:#eaf3de;color:#3b6d11", label: "✅ 通过" },
  FAIL: { style: "bg:#fcebeb;color:#a32d2d", label: "❌ 失败" },
  WARN: { style: "bg:#faeeda;color:#854f0b", label: "⚠️ 缺陷/弱通过" },
  SKIP: { style: "bg:#f1efe8;color:#5f5e5a", label: "➖ 未测" },
  PARTIAL: { style: "bg:#e6f1fb;color:#185fa5", label: "📋 部分" },
  BLOCKED: { style: "bg:#f3e8fb;color:#713f92", label: "⛔ 阻塞" },
  PENDING: { style: "bg:#fff3d6;color:#8a5a00", label: "⏳ 待补测" },
  NOT_EXECUTED: {
    style: "bg:#eceae4;color:#777;border:0.5px dashed #bbb",
    label: "⬜ 未执行"
  },
  UNKNOWN: { style: "bg:#f1efe8;color:#5f5e5a", label: "? 未记录" }
};

export const UNMAPPED_REQUIREMENT_ID = "UNMAPPED";
export const UNMAPPED_REQUIREMENT_TITLE = "未映射需求";

export interface MatrixExecution {
  round: string;
  date: string;
  time?: string;
  result: MatrixResult;
  note?: string;
  /** Unique persisted run id from AutoQA runs; legacy tester-bak records have none. */
  runId?: string;
  [key: string]: unknown;
}

export interface MatrixCase {
  id: string;
  title: string;
  priority: string | null;
  req: string | null;
  executions: MatrixExecution[];
  lastExecuted: string | null;
  lastResult: MatrixResult;
  [key: string]: unknown;
}

export interface MatrixRequirement {
  id: string;
  title: string;
  source?: string;
  note?: string;
  module?: string;
  cases: string[];
  [key: string]: unknown;
}

export interface MatrixBug {
  id: string;
  zentaoId: number | null;
  severity: number | null;
  type: string;
  title: string;
  foundRound: string;
  cases: string[];
  status: MatrixBugStatus;
  statusLabel: string;
  verify: string;
  [key: string]: unknown;
}

export interface MatrixRound {
  key?: string;
  round?: string;
  date?: string;
  desc?: string;
  feature?: string;
  dir?: string;
  [key: string]: unknown;
}

export interface TestMatrix {
  schemaVersion: number;
  project: string;
  env: string;
  generatedAt: string;
  rounds: MatrixRound[];
  requirements: MatrixRequirement[];
  cases: MatrixCase[];
  bugs: MatrixBug[];
  [key: string]: unknown;
}

export interface NormalizeTestMatrixOptions {
  project?: string;
  env?: string;
  now?: Date;
  autoLinkOrphans?: boolean;
}

export interface TestMatrixStats {
  requirements: number;
  coveredRequirements: number;
  totalCases: number;
  executedCases: number;
  notExecutedCases: number;
  executionRate: number;
  executionRateLabel: string;
  lastPass: number;
  totalExecutions: number;
  bugs: number;
  openBugs: number;
  fixedBugs: number;
}

export class TestMatrixProjectMismatchError extends Error {
  readonly baseProject: string;
  readonly incomingProject: string;

  constructor(baseProject: string, incomingProject: string) {
    super(
      `Test matrix project mismatch: target project "${baseProject}" cannot merge matrix for "${incomingProject}"`
    );
    this.name = "TestMatrixProjectMismatchError";
    this.baseProject = baseProject;
    this.incomingProject = incomingProject;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatMatrixTimestamp(date: Date = new Date()): string {
  return `${formatLocalDate(date)} ${formatLocalTime(date)}:${pad2(date.getSeconds())}`;
}

export function normalizeMatrixResult(value: unknown): MatrixResult {
  if (typeof value !== "string") return "UNKNOWN";
  const trimmed = value.trim();
  if (trimmed.length === 0) return "UNKNOWN";
  const upper = trimmed.toUpperCase();
  if ((MATRIX_RESULTS as readonly string[]).includes(upper)) return upper as MatrixResult;
  if (trimmed.includes("❌")) return "FAIL";
  if (trimmed.includes("⚠")) return "WARN";
  if (trimmed.includes("📋")) return "PARTIAL";
  if (trimmed.includes("⛔")) return "BLOCKED";
  if (trimmed.includes("⏳")) return "PENDING";
  if (trimmed.includes("⬜")) return "NOT_EXECUTED";
  if (trimmed.includes("➖") || trimmed.includes("⏸")) return "SKIP";
  if (trimmed.includes("✅")) return "PASS";
  switch (trimmed.toLowerCase()) {
    case "passed":
    case "pass":
    case "ok":
      return "PASS";
    case "failed":
    case "fail":
    case "error":
      return "FAIL";
    case "warn":
    case "warning":
      return "WARN";
    case "skipped":
    case "skip":
      return "SKIP";
    case "partial":
      return "PARTIAL";
    case "blocked":
    case "block":
      return "BLOCKED";
    case "pending":
      return "PENDING";
    case "not_executed":
    case "not-executed":
    case "notexecuted":
    case "unexecuted":
      return "NOT_EXECUTED";
    default:
      return "UNKNOWN";
  }
}

export function normalizeBugStatus(value: unknown): MatrixBugStatus {
  if (typeof value === "string") {
    const upper = value.trim().toUpperCase();
    if ((MATRIX_BUG_STATUSES as readonly string[]).includes(upper)) {
      return upper as MatrixBugStatus;
    }
  }
  return "OPEN_CANDIDATE";
}

function normalizeTime(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return undefined;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return undefined;
  return `${pad2(hour)}:${pad2(minute)}`;
}

function executionSortKey(execution: MatrixExecution): string {
  return `${execution.date} ${execution.time ?? ""}`;
}

function normalizeExecution(raw: unknown): MatrixExecution | null {
  if (!isRecord(raw)) return null;
  const round =
    typeof raw.round === "string" && raw.round.trim().length > 0 ? raw.round.trim() : "未记录";
  const date = typeof raw.date === "string" ? raw.date.trim() : "";
  const result = normalizeMatrixResult(raw.result);
  const execution: MatrixExecution = { round, date, result };
  const time = normalizeTime(raw.time);
  if (time !== undefined) execution.time = time;
  if (typeof raw.note === "string" && raw.note.trim().length > 0) {
    execution.note = raw.note.trim();
  }
  if (typeof raw.runId === "string" && raw.runId.trim().length > 0) {
    execution.runId = raw.runId.trim();
  }
  for (const [key, value] of Object.entries(raw)) {
    if (
      key === "round" ||
      key === "date" ||
      key === "time" ||
      key === "result" ||
      key === "note" ||
      key === "runId"
    ) {
      continue;
    }
    if (value !== undefined) execution[key] = value;
  }
  return execution;
}

function computeCaseLast(caseItem: MatrixCase): void {
  if (caseItem.executions.length === 0) {
    caseItem.lastExecuted = null;
    caseItem.lastResult = "NOT_EXECUTED";
    return;
  }
  const sorted = [...caseItem.executions].sort((a, b) =>
    executionSortKey(a).localeCompare(executionSortKey(b))
  );
  const last = sorted[sorted.length - 1];
  if (last === undefined) {
    caseItem.lastExecuted = null;
    caseItem.lastResult = "NOT_EXECUTED";
    return;
  }
  caseItem.lastExecuted =
    last.date.length > 0
      ? last.time !== undefined
        ? `${last.date} ${last.time}`
        : last.date
      : null;
  caseItem.lastResult = last.result;
}

function normalizeCase(raw: unknown): MatrixCase | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || raw.id.trim().length === 0) return null;
  const executionsRaw = Array.isArray(raw.executions) ? raw.executions : [];
  const executions: MatrixExecution[] = [];
  for (const entry of executionsRaw) {
    const parsed = normalizeExecution(entry);
    if (parsed !== null) executions.push(parsed);
  }
  const priority =
    typeof raw.priority === "string" && raw.priority.trim().length > 0
      ? raw.priority.trim()
      : typeof raw.priority === "number"
        ? String(raw.priority)
        : null;
  const req =
    typeof raw.req === "string" && raw.req.trim().length > 0 ? raw.req.trim() : null;
  const caseItem: MatrixCase = {
    id: raw.id.trim(),
    title: typeof raw.title === "string" ? raw.title : "",
    priority,
    req,
    executions,
    lastExecuted: null,
    lastResult: "NOT_EXECUTED"
  };
  computeCaseLast(caseItem);
  for (const [key, value] of Object.entries(raw)) {
    if (
      key === "id" ||
      key === "title" ||
      key === "priority" ||
      key === "req" ||
      key === "executions" ||
      key === "lastExecuted" ||
      key === "lastResult"
    ) {
      continue;
    }
    if (value !== undefined) caseItem[key] = value;
  }
  return caseItem;
}

function normalizeRequirement(raw: unknown): MatrixRequirement | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || raw.id.trim().length === 0) return null;
  const casesRaw = Array.isArray(raw.cases) ? raw.cases : [];
  const cases = Array.from(
    new Set(
      casesRaw.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    )
  );
  const requirement: MatrixRequirement = {
    id: raw.id.trim(),
    title: typeof raw.title === "string" ? raw.title : "",
    cases
  };
  if (typeof raw.source === "string" && raw.source.length > 0) requirement.source = raw.source;
  if (typeof raw.note === "string" && raw.note.length > 0) requirement.note = raw.note;
  if (typeof raw.module === "string" && raw.module.length > 0) requirement.module = raw.module;
  for (const [key, value] of Object.entries(raw)) {
    if (
      key === "id" ||
      key === "title" ||
      key === "source" ||
      key === "note" ||
      key === "module" ||
      key === "cases"
    ) {
      continue;
    }
    if (value !== undefined) requirement[key] = value;
  }
  return requirement;
}

function normalizeBug(raw: unknown): MatrixBug | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || raw.id.trim().length === 0) return null;
  const zentaoRaw = raw.zentaoId !== undefined ? raw.zentaoId : raw.zentao;
  let zentaoId: number | null = null;
  if (typeof zentaoRaw === "number" && Number.isFinite(zentaoRaw)) zentaoId = zentaoRaw;
  else if (typeof zentaoRaw === "string" && /^\d+$/.test(zentaoRaw.trim())) {
    zentaoId = Number(zentaoRaw.trim());
  }
  const severityRaw = raw.severity;
  const severity =
    typeof severityRaw === "number" && Number.isFinite(severityRaw)
      ? severityRaw
      : typeof severityRaw === "string" && /^\d+$/.test(severityRaw.trim())
        ? Number(severityRaw.trim())
        : null;
  const status = normalizeBugStatus(raw.status);
  const casesRaw = Array.isArray(raw.cases) ? raw.cases : [];
  const cases = Array.from(
    new Set(
      casesRaw.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    )
  );
  const bug: MatrixBug = {
    id: raw.id.trim(),
    zentaoId,
    severity,
    type: typeof raw.type === "string" ? raw.type : "",
    title: typeof raw.title === "string" ? raw.title : "",
    foundRound: typeof raw.foundRound === "string" ? raw.foundRound : "",
    cases,
    status,
    statusLabel:
      typeof raw.statusLabel === "string" && raw.statusLabel.trim().length > 0
        ? raw.statusLabel.trim()
        : BUG_STATUS_LABELS[status],
    verify: typeof raw.verify === "string" ? raw.verify : ""
  };
  for (const [key, value] of Object.entries(raw)) {
    if (
      key === "id" ||
      key === "zentaoId" ||
      key === "zentao" ||
      key === "severity" ||
      key === "type" ||
      key === "title" ||
      key === "foundRound" ||
      key === "cases" ||
      key === "status" ||
      key === "statusLabel" ||
      key === "verify"
    ) {
      continue;
    }
    if (value !== undefined) bug[key] = value;
  }
  return bug;
}

function normalizeRound(raw: unknown): MatrixRound | null {
  if (!isRecord(raw)) return null;
  const round: MatrixRound = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined) round[key] = value;
  }
  if (typeof raw.key === "string" && raw.key.trim().length === 0) delete round.key;
  if (typeof raw.round === "string" && raw.round.trim().length === 0) delete round.round;
  if (Object.keys(round).length === 0) return null;
  return round;
}

export function normalizeTestMatrix(
  raw: unknown,
  options: NormalizeTestMatrixOptions = {}
): TestMatrix {
  if (!isRecord(raw)) {
    throw new Error("Test matrix must be a JSON object");
  }
  const project =
    typeof raw.project === "string" && raw.project.trim().length > 0
      ? raw.project.trim()
      : options.project;
  if (project === undefined || project.trim().length === 0) {
    throw new Error("Test matrix requires a non-empty project field");
  }
  const env =
    typeof raw.env === "string" ? raw.env : options.env !== undefined ? options.env : "";
  const schemaVersion =
    typeof raw.schemaVersion === "number" && Number.isFinite(raw.schemaVersion)
      ? raw.schemaVersion
      : MATRIX_SCHEMA_VERSION;
  const generatedAt =
    typeof raw.generatedAt === "string" && raw.generatedAt.trim().length > 0
      ? raw.generatedAt
      : formatMatrixTimestamp(options.now ?? new Date());

  const rounds: MatrixRound[] = [];
  if (Array.isArray(raw.rounds)) {
    for (const entry of raw.rounds) {
      const parsed = normalizeRound(entry);
      if (parsed !== null) rounds.push(parsed);
    }
  }

  const cases: MatrixCase[] = [];
  const caseIds = new Set<string>();
  if (Array.isArray(raw.cases)) {
    for (const entry of raw.cases) {
      const parsed = normalizeCase(entry);
      if (parsed === null || caseIds.has(parsed.id)) continue;
      caseIds.add(parsed.id);
      cases.push(parsed);
    }
  }

  const requirements: MatrixRequirement[] = [];
  const requirementById = new Map<string, MatrixRequirement>();
  if (Array.isArray(raw.requirements)) {
    for (const entry of raw.requirements) {
      const parsed = normalizeRequirement(entry);
      if (parsed === null) continue;
      const existing = requirementById.get(parsed.id);
      if (existing !== undefined) {
        existing.cases = Array.from(new Set([...existing.cases, ...parsed.cases]));
        if (parsed.title.length > 0) existing.title = parsed.title;
        if (parsed.module !== undefined) existing.module = parsed.module;
        if (parsed.note !== undefined) existing.note = parsed.note;
        if (parsed.source !== undefined) existing.source = parsed.source;
        continue;
      }
      requirementById.set(parsed.id, parsed);
      requirements.push(parsed);
    }
  }

  const bugs: MatrixBug[] = [];
  const bugById = new Map<string, MatrixBug>();
  if (Array.isArray(raw.bugs)) {
    for (const entry of raw.bugs) {
      const parsed = normalizeBug(entry);
      if (parsed === null) continue;
      const existing = bugById.get(parsed.id);
      if (existing !== undefined) {
        existing.cases = Array.from(new Set([...existing.cases, ...parsed.cases]));
        existing.status = parsed.status;
        existing.statusLabel = BUG_STATUS_LABELS[parsed.status];
        bugById.set(parsed.id, { ...existing, ...parsed, cases: existing.cases });
        const index = bugs.findIndex((item) => item.id === parsed.id);
        if (index >= 0) bugs[index] = bugById.get(parsed.id) as MatrixBug;
        continue;
      }
      bugById.set(parsed.id, parsed);
      bugs.push(parsed);
    }
  }

  // Keep only case ids that exist, then attach every case to a requirement.
  for (const requirement of requirements) {
    requirement.cases = requirement.cases.filter((id) => caseIds.has(id));
  }
  if (options.autoLinkOrphans !== false) {
    for (const caseItem of cases) {
      const reqId = caseItem.req;
      if (reqId !== null) {
        let requirement = requirementById.get(reqId);
        if (requirement === undefined) {
          requirement = {
            id: reqId,
            title: `（未登记需求 ${reqId}）`,
            source: "autoqa:inferred",
            cases: []
          };
          requirementById.set(reqId, requirement);
          requirements.push(requirement);
        }
        if (!requirement.cases.includes(caseItem.id)) requirement.cases.push(caseItem.id);
        continue;
      }
      let unmapped = requirementById.get(UNMAPPED_REQUIREMENT_ID);
      if (unmapped === undefined) {
        unmapped = {
          id: UNMAPPED_REQUIREMENT_ID,
          title: UNMAPPED_REQUIREMENT_TITLE,
          source: "autoqa",
          cases: []
        };
        requirementById.set(UNMAPPED_REQUIREMENT_ID, unmapped);
        requirements.push(unmapped);
      }
      if (!unmapped.cases.includes(caseItem.id)) unmapped.cases.push(caseItem.id);
      caseItem.req = UNMAPPED_REQUIREMENT_ID;
    }
  }

  const matrix: TestMatrix = {
    schemaVersion,
    project: project.trim(),
    env,
    generatedAt,
    rounds,
    requirements,
    cases,
    bugs
  };
  for (const [key, value] of Object.entries(raw)) {
    if (
      key === "schemaVersion" ||
      key === "project" ||
      key === "env" ||
      key === "generatedAt" ||
      key === "rounds" ||
      key === "requirements" ||
      key === "cases" ||
      key === "bugs"
    ) {
      continue;
    }
    if (value !== undefined) matrix[key] = value;
  }
  return matrix;
}

export function createEmptyTestMatrix(
  project: string,
  env = "",
  now: Date = new Date()
): TestMatrix {
  const trimmed = project.trim();
  if (trimmed.length === 0) throw new Error("createEmptyTestMatrix requires a project name");
  return {
    schemaVersion: MATRIX_SCHEMA_VERSION,
    project: trimmed,
    env,
    generatedAt: formatMatrixTimestamp(now),
    rounds: [],
    requirements: [],
    cases: [],
    bugs: []
  };
}

export interface LoadedTestMatrix {
  matrix: TestMatrix;
  path: string;
}

export async function loadTestMatrixFile(
  filePath: string,
  options: NormalizeTestMatrixOptions = {}
): Promise<TestMatrix> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Test matrix not found: ${resolved}`);
    }
    throw new Error(
      `Failed to read test matrix ${resolved}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  return normalizeTestMatrix(raw, options);
}

export async function saveTestMatrixFile(
  filePath: string,
  matrix: TestMatrix,
  now?: Date
): Promise<string> {
  const resolved = path.resolve(filePath);
  const output = now !== undefined ? { ...matrix, generatedAt: formatMatrixTimestamp(now) } : matrix;
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFileAtomic(resolved, `${JSON.stringify(output, null, 2)}\n`);
  return resolved;
}

export interface TestMatrixUpdateOutcome {
  matrix: TestMatrix;
  /** When false the existing file is left untouched (no rewrite, no generatedAt bump). */
  write?: boolean;
}

export type TestMatrixUpdater = (
  current: TestMatrix | null
) => TestMatrixUpdateOutcome | Promise<TestMatrixUpdateOutcome>;

export interface UpdateTestMatrixOptions extends FileLockOptions {
  /** Fallback project name used only when an existing matrix has no project field. */
  project?: string;
  now?: Date;
}

export interface UpdateTestMatrixResult {
  matrixPath: string;
  lockPath: string;
  matrix: TestMatrix;
  written: boolean;
}

/**
 * Serializes read-modify-write updates of a project matrix across processes
 * using an exclusive lock file (`<matrixPath>.lock`) and publishes the JSON
 * atomically (temp file + fsync + rename). Concurrent updates are queued, so
 * two execution processes never overwrite each other's records.
 */
export async function updateTestMatrixFile(
  filePath: string,
  updater: TestMatrixUpdater,
  options: UpdateTestMatrixOptions = {}
): Promise<UpdateTestMatrixResult> {
  const matrixPath = path.resolve(filePath);
  const lockPath = `${matrixPath}.lock`;
  await mkdir(path.dirname(matrixPath), { recursive: true });
  const lockOptions: FileLockOptions = {};
  if (options.timeoutMs !== undefined) lockOptions.timeoutMs = options.timeoutMs;
  if (options.staleMs !== undefined) lockOptions.staleMs = options.staleMs;
  if (options.retryDelayMs !== undefined) lockOptions.retryDelayMs = options.retryDelayMs;
  return withFileLock(
    lockPath,
    async () => {
      let current: TestMatrix | null = null;
      try {
        current = await loadTestMatrixFile(matrixPath, {
          ...(options.project !== undefined ? { project: options.project } : {}),
          ...(options.now !== undefined ? { now: options.now } : {})
        });
      } catch (cause) {
        if (!(cause instanceof Error) || !/^Test matrix not found:/.test(cause.message)) {
          throw cause;
        }
        current = null;
      }
      const outcome = await updater(current);
      if (outcome.write === false) {
        return {
          matrixPath,
          lockPath,
          matrix: outcome.matrix,
          written: false
        };
      }
      const output =
        options.now !== undefined
          ? { ...outcome.matrix, generatedAt: formatMatrixTimestamp(options.now) }
          : outcome.matrix;
      await writeFileAtomic(matrixPath, `${JSON.stringify(output, null, 2)}\n`);
      return {
        matrixPath,
        lockPath,
        matrix: output,
        written: true
      };
    },
    lockOptions
  );
}

function roundIdentity(round: MatrixRound): string {
  const label = round.key ?? round.round ?? "";
  return `${label}|${round.date ?? ""}|${round.feature ?? ""}|${round.dir ?? ""}`;
}

function mergeRounds(
  baseRounds: MatrixRound[],
  incomingRounds: MatrixRound[]
): MatrixRound[] {
  const merged: MatrixRound[] = baseRounds.map((round) => ({ ...round }));
  const indexByKey = new Map<string, number>();
  merged.forEach((round, index) => indexByKey.set(roundIdentity(round), index));
  for (const incoming of incomingRounds) {
    const key = roundIdentity(incoming);
    const existingIndex = indexByKey.get(key);
    if (existingIndex === undefined) {
      indexByKey.set(key, merged.length);
      merged.push({ ...incoming });
    } else {
      const existing = merged[existingIndex] as MatrixRound;
      merged[existingIndex] = { ...existing, ...incoming };
    }
  }
  return merged;
}

function mergeRequirements(
  baseRequirements: MatrixRequirement[],
  incomingRequirements: MatrixRequirement[]
): MatrixRequirement[] {
  const merged: MatrixRequirement[] = baseRequirements.map((requirement) => ({
    ...requirement,
    cases: [...requirement.cases]
  }));
  const byId = new Map(merged.map((requirement) => [requirement.id, requirement]));
  for (const incoming of incomingRequirements) {
    const existing = byId.get(incoming.id);
    if (existing === undefined) {
      const clone: MatrixRequirement = { ...incoming, cases: [...incoming.cases] };
      byId.set(incoming.id, clone);
      merged.push(clone);
      continue;
    }
    const isInferred = incoming.source === "autoqa:inferred";
    if (!isInferred) {
      if (incoming.title.length > 0) existing.title = incoming.title;
      if (incoming.source !== undefined && incoming.source.length > 0) existing.source = incoming.source;
      if (incoming.note !== undefined && incoming.note.length > 0) existing.note = incoming.note;
      if (incoming.module !== undefined && incoming.module.length > 0) {
        existing.module = incoming.module;
      }
    }
    existing.cases = Array.from(new Set([...existing.cases, ...incoming.cases]));
    for (const [key, value] of Object.entries(incoming)) {
      if (
        key === "id" ||
        key === "title" ||
        key === "source" ||
        key === "note" ||
        key === "module" ||
        key === "cases"
      ) {
        continue;
      }
      if (!(key in existing) && value !== undefined) existing[key] = value;
    }
  }
  return merged;
}

function copyDefinedExtraFields(
  target: Record<string, unknown>,
  incoming: Record<string, unknown>,
  knownKeys: readonly string[]
): void {
  const known = new Set(knownKeys);
  for (const [key, value] of Object.entries(incoming)) {
    if (known.has(key)) continue;
    if (!(key in target) && value !== undefined) target[key] = value;
  }
}

type ExecutionMatch = { index: number; mode: "exact" | "same-day" | "enrich" };

function findExecutionMatch(
  list: MatrixExecution[],
  incoming: MatrixExecution
): ExecutionMatch | null {
  // AutoQA runs are identified by runId: different runIds are distinct real
  // executions even if round/date/time/result are identical. Same runId is
  // always idempotent.
  if (incoming.runId !== undefined) {
    const byRunId = list.findIndex((item) => item.runId === incoming.runId);
    return byRunId >= 0 ? { index: byRunId, mode: "exact" } : null;
  }
  // Legacy records without runId keep the previous round/date/time/result
  // compatibility matching.
  const exactIndex = list.findIndex(
    (item) =>
      item.round === incoming.round &&
      item.date === incoming.date &&
      item.result === incoming.result &&
      (item.time ?? "") === (incoming.time ?? "")
  );
  if (exactIndex >= 0) return { index: exactIndex, mode: "exact" };
  if (incoming.time === undefined) {
    const sameDay = list.findIndex(
      (item) =>
        item.round === incoming.round &&
        item.date === incoming.date &&
        item.result === incoming.result
    );
    return sameDay >= 0 ? { index: sameDay, mode: "same-day" } : null;
  }
  const withoutTime = list.findIndex(
    (item) =>
      item.round === incoming.round &&
      item.date === incoming.date &&
      item.result === incoming.result &&
      item.time === undefined
  );
  return withoutTime >= 0 ? { index: withoutTime, mode: "enrich" } : null;
}

function mergeExecutions(
  baseExecutions: MatrixExecution[],
  incomingExecutions: MatrixExecution[]
): MatrixExecution[] {
  const merged = baseExecutions.map((execution) => ({ ...execution }));
  for (const incoming of incomingExecutions) {
    const match = findExecutionMatch(merged, incoming);
    if (match !== null) {
      const existing = merged[match.index];
      if (existing !== undefined) {
        if (match.mode === "enrich" && incoming.time !== undefined) {
          // Same round/date/result but the incoming record has a confirmed
          // time: enrich the existing record instead of duplicating it.
          existing.time = incoming.time;
        }
        if ((existing.note ?? "").length === 0 && incoming.note !== undefined) {
          existing.note = incoming.note;
        }
        if (existing.runId === undefined && incoming.runId !== undefined) {
          existing.runId = incoming.runId;
        }
        copyDefinedExtraFields(
          existing,
          incoming,
          ["round", "date", "time", "result", "note", "runId"] as const
        );
      }
      continue;
    }
    merged.push({ ...incoming });
  }
  return merged;
}

function mergeCases(baseCases: MatrixCase[], incomingCases: MatrixCase[]): MatrixCase[] {
  const merged: MatrixCase[] = baseCases.map((caseItem) => ({
    ...caseItem,
    executions: caseItem.executions.map((execution) => ({ ...execution }))
  }));
  const byId = new Map(merged.map((caseItem) => [caseItem.id, caseItem]));
  for (const incoming of incomingCases) {
    const existing = byId.get(incoming.id);
    if (existing === undefined) {
      const clone: MatrixCase = {
        ...incoming,
        executions: incoming.executions.map((execution) => ({ ...execution }))
      };
      computeCaseLast(clone);
      byId.set(incoming.id, clone);
      merged.push(clone);
      continue;
    }
    if (incoming.title.length > 0) existing.title = incoming.title;
    if (incoming.priority !== null && incoming.priority.length > 0) {
      existing.priority = incoming.priority;
    }
    if (incoming.req !== null && incoming.req.length > 0) existing.req = incoming.req;
    existing.executions = mergeExecutions(existing.executions, incoming.executions);
    copyDefinedExtraFields(existing, incoming, [
      "id",
      "title",
      "priority",
      "req",
      "executions",
      "lastExecuted",
      "lastResult"
    ]);
    computeCaseLast(existing);
  }
  return merged;
}

function mergeBugs(baseBugs: MatrixBug[], incomingBugs: MatrixBug[]): MatrixBug[] {
  const merged: MatrixBug[] = baseBugs.map((bug) => ({ ...bug, cases: [...bug.cases] }));
  const byId = new Map(merged.map((bug) => [bug.id, bug]));
  for (const incoming of incomingBugs) {
    const existing = byId.get(incoming.id);
    if (existing === undefined) {
      const clone: MatrixBug = { ...incoming, cases: [...incoming.cases] };
      byId.set(incoming.id, clone);
      merged.push(clone);
      continue;
    }
    if (incoming.title.length > 0) existing.title = incoming.title;
    if (incoming.zentaoId !== null) existing.zentaoId = incoming.zentaoId;
    if (incoming.severity !== null) existing.severity = incoming.severity;
    if (incoming.type.length > 0) existing.type = incoming.type;
    if (incoming.foundRound.length > 0) existing.foundRound = incoming.foundRound;
    if (incoming.verify.length > 0) existing.verify = incoming.verify;
    existing.status = incoming.status;
    existing.statusLabel = BUG_STATUS_LABELS[incoming.status];
    existing.cases = Array.from(new Set([...existing.cases, ...incoming.cases]));
    copyDefinedExtraFields(existing, incoming, [
      "id",
      "zentaoId",
      "severity",
      "type",
      "title",
      "foundRound",
      "cases",
      "status",
      "statusLabel",
      "verify"
    ]);
  }
  return merged;
}

/**
 * Incrementally merges an incoming matrix (e.g. a new round or a source
 * snapshot) into the project-level SSOT. Existing rounds/executions are
 * preserved; exact duplicate executions are de-duplicated so re-importing the
 * same file is idempotent.
 */
export function mergeTestMatrices(
  base: TestMatrix,
  incoming: TestMatrix,
  options: { now?: Date } = {}
): TestMatrix {
  if (base.project !== incoming.project) {
    throw new TestMatrixProjectMismatchError(base.project, incoming.project);
  }
  const mergedRaw: Record<string, unknown> = {
    schemaVersion: base.schemaVersion ?? MATRIX_SCHEMA_VERSION,
    project: base.project,
    env: base.env.length > 0 ? base.env : incoming.env,
    generatedAt: formatMatrixTimestamp(options.now ?? new Date()),
    rounds: mergeRounds(base.rounds, incoming.rounds),
    requirements: mergeRequirements(base.requirements, incoming.requirements),
    cases: mergeCases(base.cases, incoming.cases),
    bugs: mergeBugs(base.bugs, incoming.bugs)
  };
  for (const [key, value] of Object.entries(base)) {
    if (!(key in mergedRaw) && value !== undefined) mergedRaw[key] = value;
  }
  return normalizeTestMatrix(mergedRaw, {
    project: base.project,
    ...(options.now !== undefined ? { now: options.now } : {})
  });
}

export function computeTestMatrixStats(matrix: TestMatrix): TestMatrixStats {
  const totalCases = matrix.cases.length;
  const executedCases = matrix.cases.filter((caseItem) => caseItem.executions.length > 0).length;
  const notExecutedCases = totalCases - executedCases;
  const executionRate = totalCases > 0 ? Number(((executedCases / totalCases) * 100).toFixed(1)) : 0;
  return {
    requirements: matrix.requirements.length,
    coveredRequirements: matrix.requirements.filter((requirement) => requirement.cases.length > 0)
      .length,
    totalCases,
    executedCases,
    notExecutedCases,
    executionRate,
    executionRateLabel: executionRate.toFixed(1),
    lastPass: matrix.cases.filter((caseItem) => caseItem.lastResult === "PASS").length,
    totalExecutions: matrix.cases.reduce((sum, caseItem) => sum + caseItem.executions.length, 0),
    bugs: matrix.bugs.length,
    openBugs: matrix.bugs.filter((bug) => bug.status === "OPEN_CANDIDATE").length,
    fixedBugs: matrix.bugs.filter((bug) => bug.status === "FIXED_VERIFIED").length
  };
}

function requirementIdFromTags(tags: unknown): string | null {
  if (!Array.isArray(tags)) return null;
  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    const match = /^(?:req|requirement)\s*[:=]\s*(.+)$/i.exec(tag.trim());
    if (match?.[1] !== undefined && match[1].trim().length > 0) return match[1].trim();
  }
  return null;
}

function parseTimestampToExecutionTime(
  value: unknown
): { date: string; time?: string } | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const date = formatLocalDate(parsed);
  const time = formatLocalTime(parsed);
  return { date, time };
}

function executionFromCoverageCase(
  item: CoverageCase,
  options: { roundLabel: string; requirementId?: string }
): { id: string; title: string; priority: string | null; req: string | null; executions: MatrixExecution[] } {
  const executions: MatrixExecution[] = [];
  for (const entry of item.executions ?? []) {
    const parsedTime = parseTimestampToExecutionTime(entry.executedAt);
    const date = entry.date ?? parsedTime?.date ?? "";
    const round = entry.round ?? options.roundLabel;
    const execution: MatrixExecution = {
      round: round.trim().length > 0 ? round.trim() : options.roundLabel,
      date,
      result: normalizeMatrixResult(entry.result)
    };
    const time = parsedTime?.time;
    if (time !== undefined) execution.time = time;
    if (entry.note !== undefined && entry.note.trim().length > 0) execution.note = entry.note.trim();
    executions.push(execution);
  }
  const req =
    item.req ??
    requirementIdFromTags(item.tags) ??
    options.requirementId ??
    null;
  return {
    id: item.id,
    title: item.title,
    priority: item.priority ?? null,
    req,
    executions
  };
}

export interface IngestCasesOptions {
  casePaths: string[];
  requirementId?: string;
  roundLabel?: string;
  now?: Date;
}

export interface IngestCasesResult {
  matrix: TestMatrix;
  addedCases: number;
  addedExecutions: number;
  warnings: string[];
}

/**
 * Ingests Test DSL / coverage case JSON files into the matrix. Cases without
 * execution records are kept with `executions: []` and
 * `lastResult: NOT_EXECUTED` so that unexecuted cases are always visible in the
 * overview.
 */
export async function ingestCasesIntoMatrix(
  matrix: TestMatrix,
  options: IngestCasesOptions
): Promise<IngestCasesResult> {
  const loaded = await loadCasesFromPaths(options.casePaths);
  const roundLabel = options.roundLabel ?? "当前轮";
  const cases = loaded.cases.map((item) => {
    const parsed = executionFromCoverageCase(item, {
      roundLabel,
      ...(options.requirementId !== undefined ? { requirementId: options.requirementId } : {})
    });
    return parsed;
  });
  const incomingRaw: Record<string, unknown> = {
    project: matrix.project,
    env: matrix.env,
    requirements: [],
    cases,
    bugs: [],
    rounds: []
  };
  const incoming = normalizeTestMatrix(incomingRaw, {
    project: matrix.project,
    ...(options.now !== undefined ? { now: options.now } : {})
  });
  const baseCaseIds = new Set(matrix.cases.map((item) => item.id));
  const baseExecutions = matrix.cases.reduce((sum, item) => sum + item.executions.length, 0);
  const merged = mergeTestMatrices(matrix, incoming, {
    ...(options.now !== undefined ? { now: options.now } : {})
  });
  const addedCases = incoming.cases.filter((item) => !baseCaseIds.has(item.id)).length;
  const addedExecutions =
    merged.cases.reduce((sum, item) => sum + item.executions.length, 0) - baseExecutions;
  return { matrix: merged, addedCases, addedExecutions, warnings: [...loaded.warnings] };
}

export interface IngestRunsOptions {
  runsDir: string;
  /** Explicit persisted result.json paths; when set only these runs are ingested. */
  resultFiles?: string[];
  project?: string;
  roundLabel?: string;
  roundDate?: string;
  requirementId?: string;
  feature?: string;
  roundDir?: string;
  now?: Date;
}

export interface IngestedRunSummary {
  runId: string;
  caseId: string;
  title: string;
  status: MatrixResult;
  round: string;
  date: string;
  time?: string;
}

export interface IngestRunsResult {
  matrix: TestMatrix;
  addedCases: number;
  addedExecutions: number;
  totalRuns: number;
  skippedRuns: number;
  warnings: string[];
  runs: IngestedRunSummary[];
}

async function collectResultFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
      throw cause;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(target);
      } else if (entry.isFile() && entry.name === "result.json") {
        found.push(target);
      }
    }
  };
  await walk(root);
  return found;
}

interface ParsedRunResult {
  runId: string;
  caseId: string;
  title: string;
  project: string;
  priority: string | null;
  tags: unknown;
  status: string;
  startedAt: unknown;
  finishedAt: unknown;
  diagnosisCategory?: string;
}

function parsePersistedRun(raw: unknown, fallbackRunId: string): ParsedRunResult | null {
  if (!isRecord(raw)) return null;
  const result = isRecord(raw.result) ? raw.result : raw;
  if (typeof result.caseId !== "string" || result.caseId.trim().length === 0) return null;
  const runId =
    typeof raw.runId === "string" && raw.runId.trim().length > 0
      ? raw.runId.trim()
      : typeof result.runId === "string" && result.runId.trim().length > 0
        ? result.runId.trim()
        : fallbackRunId;
  const diagnosis = isRecord(result.diagnosis) ? result.diagnosis : null;
  const parsed: ParsedRunResult = {
    runId,
    caseId: result.caseId.trim(),
    title: typeof result.title === "string" ? result.title : "",
    project: typeof result.project === "string" ? result.project : "",
    priority:
      typeof result.priority === "string" && result.priority.trim().length > 0
        ? result.priority.trim()
        : null,
    tags: result.tags,
    status: typeof result.status === "string" ? result.status : "unknown",
    startedAt: result.startedAt,
    finishedAt: result.finishedAt
  };
  if (diagnosis !== null && typeof diagnosis.category === "string") {
    parsed.diagnosisCategory = diagnosis.category;
  }
  return parsed;
}

/**
 * Ingests persisted AutoQA runs (`result.json`) into the matrix. Execution
 * round/date/time come from the recorded startedAt (local time, minute
 * precision); if a timestamp is invalid the run is skipped unless `roundDate`
 * is supplied, in which case only the date is recorded (no fabricated time).
 */
export async function ingestRunsIntoMatrix(
  matrix: TestMatrix,
  options: IngestRunsOptions
): Promise<IngestRunsResult> {
  const runsDir = path.resolve(options.runsDir);
  const files =
    options.resultFiles !== undefined
      ? options.resultFiles.map((file) => path.resolve(file))
      : await collectResultFiles(runsDir);
  if (options.resultFiles === undefined) {
    const dirStat = await stat(runsDir).catch(() => null);
    if (dirStat === null || !dirStat.isDirectory()) {
      throw new Error(`Runs directory not found: ${runsDir}`);
    }
  }
  const roundLabel = (options.roundLabel ?? "第1轮").trim() || "第1轮";
  const warnings: string[] = [];
  const runs: IngestedRunSummary[] = [];
  const incomingCases: Array<Record<string, unknown>> = [];
  const incomingCaseById = new Map<string, Record<string, unknown>>();
  const roundDates = new Set<string>();
  const runProjects = new Set<string>();
  const skippedOtherProject: Array<{ runId: string; project: string }> = [];
  let skippedRuns = 0;

  for (const file of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(file, "utf8"));
    } catch (cause) {
      warnings.push(
        `Skipped unreadable run result ${file}: ${cause instanceof Error ? cause.message : String(cause)}`
      );
      skippedRuns += 1;
      continue;
    }
    const fallbackRunId = path.basename(path.dirname(file));
    const parsed = parsePersistedRun(raw, fallbackRunId);
    if (parsed === null) {
      warnings.push(`Skipped ${file}: missing caseId`);
      skippedRuns += 1;
      continue;
    }
    if (options.project !== undefined && parsed.project !== options.project) {
      skippedRuns += 1;
      skippedOtherProject.push({
        runId: parsed.runId,
        project: parsed.project.length > 0 ? parsed.project : "(project missing)"
      });
      continue;
    }
    if (parsed.project.length > 0) runProjects.add(parsed.project);
    let date = "";
    let time: string | undefined;
    const startParts = parseTimestampToExecutionTime(parsed.startedAt);
    const finishParts = parseTimestampToExecutionTime(parsed.finishedAt);
    if (startParts !== null) {
      date = startParts.date;
      time = startParts.time;
    } else if (finishParts !== null) {
      date = finishParts.date;
      time = finishParts.time;
    } else if (options.roundDate !== undefined) {
      date = options.roundDate;
    } else {
      warnings.push(
        `Skipped run ${parsed.runId} (${parsed.caseId}): missing/invalid timestamps and no roundDate fallback`
      );
      skippedRuns += 1;
      continue;
    }
    const result = normalizeMatrixResult(parsed.status);
    const noteBase = `AutoQA run ${parsed.runId}`;
    const note =
      parsed.diagnosisCategory !== undefined
        ? `${noteBase} · ${parsed.diagnosisCategory}`
        : noteBase;
    const execution: Record<string, unknown> = {
      round: roundLabel,
      date,
      result,
      note,
      runId: parsed.runId
    };
    if (time !== undefined) execution.time = time;
    const reqFromTags = requirementIdFromTags(parsed.tags);
    const req = reqFromTags ?? options.requirementId ?? null;
    const existingIncomingCase = incomingCaseById.get(parsed.caseId);
    if (existingIncomingCase !== undefined) {
      const executions = existingIncomingCase.executions as Array<Record<string, unknown>>;
      executions.push(execution);
      if (existingIncomingCase.req === null && req !== null) existingIncomingCase.req = req;
      if (
        (typeof existingIncomingCase.title !== "string" ||
          existingIncomingCase.title.length === 0) &&
        parsed.title.length > 0
      ) {
        existingIncomingCase.title = parsed.title;
      }
      if (existingIncomingCase.priority === null && parsed.priority !== null) {
        existingIncomingCase.priority = parsed.priority;
      }
    } else {
      const incomingCase: Record<string, unknown> = {
        id: parsed.caseId,
        title: parsed.title,
        priority: parsed.priority,
        req,
        executions: [execution]
      };
      incomingCaseById.set(parsed.caseId, incomingCase);
      incomingCases.push(incomingCase);
    }
    if (date.length > 0) roundDates.add(date);
    const summary: IngestedRunSummary = {
      runId: parsed.runId,
      caseId: parsed.caseId,
      title: parsed.title,
      status: result,
      round: roundLabel,
      date
    };
    if (time !== undefined) summary.time = time;
    runs.push(summary);
  }

  if (skippedOtherProject.length > 0) {
    const preview = skippedOtherProject
      .slice(0, 8)
      .map((item) => `${item.runId} (${item.project})`)
      .join(", ");
    const more =
      skippedOtherProject.length > 8
        ? `, ... +${skippedOtherProject.length - 8} more`
        : "";
    warnings.push(
      `Skipped ${skippedOtherProject.length} run(s) from other project(s) while building "${matrix.project}" matrix: ${preview}${more}`
    );
  }
  if (runProjects.size > 1) {
    warnings.push(
      `Runs from multiple projects were ingested into "${matrix.project}": ${Array.from(runProjects).sort().join(", ")}`
    );
  }
  const incomingRounds: Array<Record<string, unknown>> = [];
  if (runs.length > 0) {
    const latestDate = Array.from(roundDates).sort().pop();
    const roundDateValue = options.roundDate ?? latestDate;
    const round: Record<string, unknown> = { key: roundLabel };
    if (roundDateValue !== undefined) round.date = roundDateValue;
    if (options.feature !== undefined && options.feature.trim().length > 0) {
      round.feature = options.feature.trim();
    }
    if (options.roundDir !== undefined && options.roundDir.length > 0) {
      round.dir = options.roundDir;
    }
    if (options.requirementId !== undefined) round.requirementId = options.requirementId;
    incomingRounds.push(round);
  }

  const incomingRaw: Record<string, unknown> = {
    project: matrix.project,
    env: matrix.env,
    rounds: incomingRounds,
    requirements: [],
    cases: incomingCases,
    bugs: []
  };
  const incoming = normalizeTestMatrix(incomingRaw, {
    project: matrix.project,
    ...(options.now !== undefined ? { now: options.now } : {})
  });
  const baseCaseIds = new Set(matrix.cases.map((item) => item.id));
  const baseExecutions = matrix.cases.reduce((sum, item) => sum + item.executions.length, 0);
  const merged = mergeTestMatrices(matrix, incoming, {
    ...(options.now !== undefined ? { now: options.now } : {})
  });
  const addedCases = incoming.cases.filter((item) => !baseCaseIds.has(item.id)).length;
  const addedExecutions =
    merged.cases.reduce((sum, item) => sum + item.executions.length, 0) - baseExecutions;
  return {
    matrix: merged,
    addedCases,
    addedExecutions,
    totalRuns: files.length,
    skippedRuns,
    warnings,
    runs
  };
}
