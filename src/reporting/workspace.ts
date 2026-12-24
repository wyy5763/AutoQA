import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "./matrix-lock.js";

export const DEFAULT_REPORTS_ROOT = "reports";
export const DEFAULT_AUTHOR = "未登记";
export const DEFAULT_ROUND_ORIGIN = "QA_TEST";
export const ROUND_META_ARTIFACT_VERSION = 1;

export const ROUND_MARKDOWN_FILES = [
  "01-快速评估.md",
  "02-测试点与用例清单.md",
  "03-执行日志.md",
  "04-缺陷清单.md",
  "05-测试交付报告.md",
  "06-会话工作记忆.md"
] as const;

export const ROUND_EVIDENCE_DIR = "证据";
export const ROUND_SCRIPTS_DIR = "自动化脚本";
export const ROUND_META_FILE = "meta.json";
export const ROUND_OVERVIEW_SNAPSHOT = "测试总览.html";
export const PROJECT_MATRIX_FILE = "test-matrix.json";
export const PROJECT_OVERVIEW_FILE = "test-overview.html";
export const ARCHIVE_MANIFEST_FILE = "archive-manifest.json";

export interface RoundMeta {
  project: string;
  feature: string;
  round: number;
  date: string;
  author: string;
  origin: string;
  createdAt: string | null;
  commit: string | null;
  env: string;
  artifactVersion: number;
}

export interface ParsedRoundDirName {
  date: string;
  feature: string;
  round: number;
}

export interface RoundDirectoryInfo extends ParsedRoundDirName {
  name: string;
  directory: string;
}

export interface InitReportRoundOptions {
  reportsRoot?: string;
  project: string;
  feature: string;
  round?: number;
  date?: string;
  author?: string;
  origin?: string;
  env?: string;
  commit?: string | null;
  now?: Date;
  createTemplates?: boolean;
}

export interface ReportRoundWorkspace {
  reportsRoot: string;
  projectDir: string;
  roundDir: string;
  roundDirName: string;
  metaPath: string;
  meta: RoundMeta;
  templateFiles: string[];
  evidenceDir: string;
  scriptsDir: string;
}

export class ReportRoundExistsError extends Error {
  readonly roundDir: string;

  constructor(roundDir: string) {
    super(
      `Round directory already exists: ${roundDir}. Existing rounds are never overwritten; use the next round number or a different feature/date.`
    );
    this.name = "ReportRoundExistsError";
    this.roundDir = roundDir;
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatLocalDate(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatLocalTime(date: Date = new Date()): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatLocalDateTime(date: Date = new Date()): string {
  return `${formatLocalDate(date)} ${formatLocalTime(date)}`;
}

export function isValidDateString(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

export function safeDirectorySegment(value: string, fallback = "未命名"): string {
  const cleaned = value
    .trim()
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "");
  return cleaned.length > 0 ? cleaned : fallback;
}

export function resolveReportsRoot(reportsRoot?: string): string {
  return path.resolve(reportsRoot ?? DEFAULT_REPORTS_ROOT);
}

export function buildRoundDirectoryName(input: {
  date: string;
  feature: string;
  round: number;
}): string {
  const feature = safeDirectorySegment(input.feature, "测试");
  return `${input.date}-${feature}-第${input.round}轮`;
}

export function parseRoundDirectoryName(name: string): ParsedRoundDirName | null {
  const match = /^(\d{4}-\d{2}-\d{2})-(.+)-第(\d+)轮$/.exec(name);
  if (!match) return null;
  const date = match[1];
  const feature = match[2];
  const roundText = match[3];
  if (date === undefined || feature === undefined || roundText === undefined) return null;
  if (!isValidDateString(date)) return null;
  const round = Number(roundText);
  if (!Number.isInteger(round) || round < 1) return null;
  return { date, feature, round };
}

export async function listRoundDirectories(reportsRoot: string): Promise<RoundDirectoryInfo[]> {
  let entries;
  try {
    entries = await readdir(reportsRoot, { withFileTypes: true });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cause;
  }
  const rounds: RoundDirectoryInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const parsed = parseRoundDirectoryName(entry.name);
    if (!parsed) continue;
    rounds.push({
      ...parsed,
      name: entry.name,
      directory: path.join(reportsRoot, entry.name)
    });
  }
  rounds.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.feature !== b.feature) return a.feature.localeCompare(b.feature);
    return a.round - b.round;
  });
  return rounds;
}

export async function nextRoundNumber(reportsRoot: string, feature: string): Promise<number> {
  const targetRaw = feature.trim();
  const targetSafe = safeDirectorySegment(feature, "测试");
  const rounds = await listRoundDirectories(reportsRoot);
  let max = 0;
  for (const item of rounds) {
    if (item.feature !== targetRaw && item.feature !== targetSafe) continue;
    if (item.round > max) max = item.round;
  }
  return max + 1;
}

function renderTemplateFiles(meta: RoundMeta, reportsRoot: string): Record<string, string> {
  const projectDirName = safeDirectorySegment(meta.project, "项目");
  const relativeRoot = path
    .relative(reportsRoot, path.join(reportsRoot, projectDirName))
    .replace(/\\/g, "/");
  const matrixHint = `${relativeRoot || "."}/${PROJECT_MATRIX_FILE}`;
  const overviewHint = `${relativeRoot || "."}/${PROJECT_OVERVIEW_FILE}`;
  const header = `- 项目：${meta.project}
- 功能：${meta.feature}
- 轮次：第${meta.round}轮
- 日期：${meta.date}
- 环境：${meta.env}
- 执行人：${meta.author}`;
  return {
    "01-快速评估.md": `# 01 · 快速评估

${header}

## 测试范围
（待补充：需求/页面/菜单范围）

## 风险与关注点
（待补充）

## 结论
（待补充）
`,
    "02-测试点与用例清单.md": `# 02 · 测试点与用例清单

${header}

> 用例清单与跨轮执行结果统一维护在 \`${matrixHint}\`；未执行用例也会保留（\`executions: []\`、\`lastResult: NOT_EXECUTED\`）。

## 一、功能清单
| 功能 | 说明 | 模块 | 关联需求 |
|---|---|---|---|

## 二、覆盖率映射
| 功能 | 用例 | 优先级 | 执行结果 |
|---|---|---|---|
`,
    "03-执行日志.md": `# 03 · 执行日志

${header}

| 时间 | 用例 | 结果 | Run ID / 备注 |
|---|---|---|---|
`,
    "04-缺陷清单.md": `# 04 · 缺陷清单

${header}

| 缺陷编号 | 级别 | 标题 | 关联用例 | 状态 | 禅道 |
|---|---|---|---|---|---|
`,
    "05-测试交付报告.md": `# 05 · 测试交付报告

${header}

- 项目级测试总览：\`${overviewHint}\`
- 项目级测试矩阵：\`${matrixHint}\`

## 执行摘要
（待补充）

## 缺陷与遗留问题
（待补充）

## 结论
（待补充）
`,
    "06-会话工作记忆.md": `# 06 · 会话工作记忆

${header}

- 本轮目录：\`${meta.date}-${safeDirectorySegment(meta.feature, "测试")}-第${meta.round}轮\`
- 测试矩阵：\`${matrixHint}\`
- 测试总览：\`${overviewHint}\`（本轮快照：\`${ROUND_OVERVIEW_SNAPSHOT}\`）

## 本轮变更
（待补充）
`
  };
}

export function normalizeRoundMeta(raw: unknown, fallback?: Partial<RoundMeta>): RoundMeta {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("meta.json must contain a JSON object");
  }
  const record = raw as Record<string, unknown>;
  const project =
    typeof record.project === "string" && record.project.trim().length > 0
      ? record.project.trim()
      : fallback?.project;
  const feature =
    typeof record.feature === "string" && record.feature.trim().length > 0
      ? record.feature.trim()
      : fallback?.feature;
  if (project === undefined || feature === undefined) {
    throw new Error("meta.json requires non-empty project and feature fields");
  }
  const roundValue = typeof record.round === "number" ? record.round : Number(record.round);
  const round = Number.isInteger(roundValue) && roundValue >= 1 ? roundValue : fallback?.round;
  if (round === undefined) {
    throw new Error("meta.json requires a positive integer round field");
  }
  const date =
    typeof record.date === "string" && isValidDateString(record.date) ? record.date : fallback?.date;
  if (date === undefined) {
    throw new Error("meta.json requires a valid date field (YYYY-MM-DD)");
  }
  const author =
    typeof record.author === "string" && record.author.trim().length > 0
      ? record.author.trim()
      : (fallback?.author ?? DEFAULT_AUTHOR);
  const origin =
    typeof record.origin === "string" && record.origin.trim().length > 0
      ? record.origin.trim()
      : (fallback?.origin ?? DEFAULT_ROUND_ORIGIN);
  const createdAt =
    typeof record.createdAt === "string"
      ? record.createdAt
      : record.createdAt === null
        ? null
        : (fallback?.createdAt ?? null);
  const commit =
    typeof record.commit === "string"
      ? record.commit
      : record.commit === null
        ? null
        : (fallback?.commit ?? null);
  const env =
    typeof record.env === "string" && record.env.trim().length > 0
      ? record.env.trim()
      : (fallback?.env ?? "未登记");
  const artifactVersionValue =
    typeof record.artifactVersion === "number" ? record.artifactVersion : Number(record.artifactVersion);
  const artifactVersion =
    Number.isFinite(artifactVersionValue) && artifactVersionValue >= 1
      ? artifactVersionValue
      : (fallback?.artifactVersion ?? ROUND_META_ARTIFACT_VERSION);
  return {
    project,
    feature,
    round,
    date,
    author,
    origin,
    createdAt,
    commit,
    env,
    artifactVersion
  };
}

export async function loadRoundMeta(roundDir: string): Promise<RoundMeta> {
  const metaPath = path.join(roundDir, ROUND_META_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(metaPath, "utf8"));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        `Round meta not found: ${metaPath}. Initialize the round with "autoqa workspace init" first.`
      );
    }
    throw new Error(
      `Failed to read round meta ${metaPath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  const parsedName = parseRoundDirectoryName(path.basename(roundDir));
  const fallback: Partial<RoundMeta> = parsedName
    ? { feature: parsedName.feature, round: parsedName.round, date: parsedName.date }
    : {};
  return normalizeRoundMeta(raw, fallback);
}

export async function writeRoundMeta(roundDir: string, meta: RoundMeta): Promise<string> {
  await mkdir(roundDir, { recursive: true });
  const metaPath = path.join(roundDir, ROUND_META_FILE);
  await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  return metaPath;
}

export async function initReportRound(options: InitReportRoundOptions): Promise<ReportRoundWorkspace> {
  const project = options.project?.trim();
  const feature = options.feature?.trim();
  if (!project) throw new Error("workspace init requires a non-empty --project");
  if (!feature) throw new Error("workspace init requires a non-empty --feature");
  const reportsRoot = resolveReportsRoot(options.reportsRoot);
  const now = options.now ?? new Date();
  const date = options.date ?? formatLocalDate(now);
  if (!isValidDateString(date)) {
    throw new Error(`Invalid --date "${date}": expected YYYY-MM-DD`);
  }
  const round = options.round ?? (await nextRoundNumber(reportsRoot, feature));
  if (!Number.isInteger(round) || round < 1) {
    throw new Error("--round must be a positive integer");
  }

  const roundDirName = buildRoundDirectoryName({ date, feature, round });
  const roundDir = path.join(reportsRoot, roundDirName);
  const projectDir = path.join(reportsRoot, safeDirectorySegment(project, "项目"));

  const evidenceDir = path.join(roundDir, ROUND_EVIDENCE_DIR);
  const scriptsDir = path.join(roundDir, ROUND_SCRIPTS_DIR);
  await mkdir(reportsRoot, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  // Exclusive, atomic directory creation: concurrent initializations of the
  // same round race on mkdir(); exactly one succeeds and losers never touch
  // the winner's meta.json or templates.
  try {
    await mkdir(roundDir);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") {
      throw new ReportRoundExistsError(roundDir);
    }
    throw cause;
  }
  await mkdir(evidenceDir, { recursive: true });
  await mkdir(scriptsDir, { recursive: true });

  const meta: RoundMeta = {
    project,
    feature,
    round,
    date,
    author: options.author?.trim() || DEFAULT_AUTHOR,
    origin: options.origin?.trim() || DEFAULT_ROUND_ORIGIN,
    createdAt: formatLocalDateTime(now),
    commit: options.commit ?? null,
    env: options.env?.trim() || "未登记",
    artifactVersion: ROUND_META_ARTIFACT_VERSION
  };
  const metaPath = await writeRoundMeta(roundDir, meta);

  const templateFiles: string[] = [];
  if (options.createTemplates !== false) {
    const templates = renderTemplateFiles(meta, reportsRoot);
    for (const [fileName, content] of Object.entries(templates)) {
      const target = path.join(roundDir, fileName);
      await writeFile(target, content, "utf8");
      templateFiles.push(target);
    }
  }

  return {
    reportsRoot,
    projectDir,
    roundDir,
    roundDirName,
    metaPath,
    meta,
    templateFiles,
    evidenceDir,
    scriptsDir
  };
}

export function roundLabelFromMeta(meta: RoundMeta): string {
  return `第${meta.round}轮`;
}

export interface ArchiveManifestFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface ArchiveManifest {
  schemaVersion: 1;
  runId: string;
  archivedAt: string;
  roundDir: string;
  sourceDirectory: string | null;
  files: ArchiveManifestFile[];
}

export interface ArchiveRunOptions {
  /** Files referenced by result.evidence[].path that must also be archived. */
  evidenceFiles?: string[];
  /** Original persisted run directory (for traceability in manifest/errors). */
  sourceDirectory?: string;
  now?: Date;
  retryHint?: string;
}

export interface RunArchiveErrorDetails {
  runId: string;
  roundDir: string;
  archiveDir: string;
  reason: string;
  missingFiles?: string[];
  retryHint?: string;
  cause?: unknown;
}

export class RunArchiveError extends Error {
  readonly runId: string;
  readonly roundDir: string;
  readonly archiveDir: string;
  readonly reason: string;
  readonly missingFiles: string[];
  readonly retryHint?: string;
  readonly originalCause?: unknown;

  constructor(details: RunArchiveErrorDetails) {
    const missing =
      details.missingFiles !== undefined && details.missingFiles.length > 0
        ? ` Missing file(s): ${details.missingFiles.join(", ")}.`
        : "";
    const retry = details.retryHint !== undefined ? ` Retry: ${details.retryHint}` : "";
    super(
      `Run archive failed for run "${details.runId}" in round "${details.roundDir}" (target: ${details.archiveDir}): ${details.reason}.${missing}${retry}`
    );
    this.name = "RunArchiveError";
    this.runId = details.runId;
    this.roundDir = details.roundDir;
    this.archiveDir = details.archiveDir;
    this.reason = details.reason;
    this.missingFiles = details.missingFiles ?? [];
    if (details.retryHint !== undefined) this.retryHint = details.retryHint;
    if (details.cause !== undefined) this.originalCause = details.cause;
  }

  withRetryHint(retryHint: string): RunArchiveError {
    return new RunArchiveError({
      runId: this.runId,
      roundDir: this.roundDir,
      archiveDir: this.archiveDir,
      reason: this.reason,
      ...(this.missingFiles.length > 0 ? { missingFiles: this.missingFiles } : {}),
      retryHint,
      ...(this.originalCause !== undefined ? { cause: this.originalCause } : {})
    });
  }
}

export interface ArchivedRunArtifacts {
  archiveDir: string;
  files: string[];
  manifestPath: string;
  manifest: ArchiveManifest;
}

async function fileStat(target: string): Promise<Awaited<ReturnType<typeof stat>> | null> {
  try {
    return await stat(target);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    return null;
  }
}

async function hashFile(filePath: string): Promise<{ bytes: number; sha256: string }> {
  const content = await readFile(filePath);
  return {
    bytes: content.byteLength,
    sha256: createHash("sha256").update(content).digest("hex")
  };
}

/**
 * Copies persisted run artifacts (result.json/evidence-index.json/events.json)
 * plus referenced evidence files into `<roundDir>/证据/<runId>/`, publishes
 * each file via temp+rename, and writes `archive-manifest.json` with sizes and
 * SHA-256 hashes. Any failure throws a traceable `RunArchiveError` so callers
 * can avoid recording an execution whose evidence was not archived.
 */
export async function archiveRunToRound(
  roundDir: string,
  runId: string,
  sourceFiles: string[],
  options: ArchiveRunOptions = {}
): Promise<ArchivedRunArtifacts> {
  const resolvedRoundDir = path.resolve(roundDir);
  const archiveDir = path.join(resolvedRoundDir, ROUND_EVIDENCE_DIR, safeDirectorySegment(runId, "run"));
  const fail = (reason: string, extra: { missingFiles?: string[]; cause?: unknown } = {}): RunArchiveError =>
    new RunArchiveError({
      runId,
      roundDir: resolvedRoundDir,
      archiveDir,
      reason,
      ...(extra.missingFiles !== undefined ? { missingFiles: extra.missingFiles } : {}),
      ...(options.retryHint !== undefined ? { retryHint: options.retryHint } : {}),
      ...(extra.cause !== undefined ? { cause: extra.cause } : {})
    });

  const roundStat = await fileStat(resolvedRoundDir);
  if (roundStat === null || !roundStat.isDirectory()) {
    throw fail(`Round directory not found: ${resolvedRoundDir}`);
  }
  const targetStat = await fileStat(archiveDir);
  if (targetStat !== null && !targetStat.isDirectory()) {
    throw fail(`Archive target exists but is not a directory: ${archiveDir}`);
  }

  const sourceDirectory = options.sourceDirectory;
  const resolveSource = (value: string): string => {
    if (path.isAbsolute(value)) return path.resolve(value);
    return sourceDirectory !== undefined
      ? path.resolve(sourceDirectory, value)
      : path.resolve(process.cwd(), value);
  };

  const entries: Array<{ source: string }> = [];
  const seenSources = new Set<string>();
  const addEntry = (source: string): void => {
    const resolved = resolveSource(source);
    if (!seenSources.has(resolved)) {
      seenSources.add(resolved);
      entries.push({ source: resolved });
    }
  };
  for (const source of sourceFiles) addEntry(source);
  for (const evidence of options.evidenceFiles ?? []) addEntry(evidence);

  const missingFiles: string[] = [];
  for (const entry of entries) {
    const info = await fileStat(entry.source);
    if (info === null || !info.isFile()) missingFiles.push(entry.source);
  }
  if (missingFiles.length > 0) {
    throw fail("Required archive source file(s) are missing", { missingFiles });
  }

  try {
    await mkdir(archiveDir, { recursive: true });
  } catch (cause) {
    throw fail(
      `Unable to create archive directory: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause }
    );
  }

  const manifestFiles: ArchiveManifestFile[] = [];
  const copiedFiles: string[] = [];
  const usedNames = new Map<string, string>();
  for (const entry of entries) {
    const baseName = path.basename(entry.source);
    let destinationName = baseName;
    let collisionIndex = 1;
    while (
      usedNames.has(destinationName) &&
      usedNames.get(destinationName) !== entry.source
    ) {
      collisionIndex += 1;
      destinationName = `${collisionIndex}-${baseName}`;
    }
    usedNames.set(destinationName, entry.source);
    const destination = path.join(archiveDir, destinationName);
    if (path.resolve(entry.source) !== path.resolve(destination)) {
      const tempPath = `${destination}.${process.pid}.${Date.now()}.tmp`;
      try {
        await copyFile(entry.source, tempPath);
        await rename(tempPath, destination);
      } catch (cause) {
        await unlink(tempPath).catch(() => undefined);
        throw fail(
          `Unable to archive ${entry.source}: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause }
        );
      }
    }
    let hashed;
    try {
      hashed = await hashFile(destination);
    } catch (cause) {
      throw fail(
        `Unable to verify archived file ${destination}: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause }
      );
    }
    manifestFiles.push({ name: destinationName, ...hashed });
    copiedFiles.push(destination);
  }

  const manifest: ArchiveManifest = {
    schemaVersion: 1,
    runId,
    archivedAt: formatLocalDateTime(options.now ?? new Date()),
    roundDir: resolvedRoundDir,
    sourceDirectory: sourceDirectory !== undefined ? path.resolve(sourceDirectory) : null,
    files: manifestFiles
  };
  const manifestPath = path.join(archiveDir, ARCHIVE_MANIFEST_FILE);
  try {
    await writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  } catch (cause) {
    throw fail(
      `Unable to write archive manifest: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause }
    );
  }
  return { archiveDir, files: copiedFiles, manifestPath, manifest };
}
