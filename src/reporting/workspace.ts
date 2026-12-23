import { copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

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
  if (await pathExists(roundDir)) {
    throw new ReportRoundExistsError(roundDir);
  }

  const evidenceDir = path.join(roundDir, ROUND_EVIDENCE_DIR);
  const scriptsDir = path.join(roundDir, ROUND_SCRIPTS_DIR);
  await mkdir(projectDir, { recursive: true });
  await mkdir(roundDir, { recursive: true });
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

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw cause;
  }
}

export function roundLabelFromMeta(meta: RoundMeta): string {
  return `第${meta.round}轮`;
}

export interface ArchivedRunArtifacts {
  archiveDir: string;
  files: string[];
}

/**
 * Copies persisted run artifacts into `<roundDir>/证据/<runId>/` so that every
 * round folder is self-contained (evidence + persisted result in one place).
 */
export async function archiveRunToRound(
  roundDir: string,
  runId: string,
  sourceFiles: string[]
): Promise<ArchivedRunArtifacts> {
  const archiveDir = path.join(roundDir, ROUND_EVIDENCE_DIR, safeDirectorySegment(runId, "run"));
  await mkdir(archiveDir, { recursive: true });
  const copied: string[] = [];
  for (const source of sourceFiles) {
    if (!(await fileExists(source))) continue;
    const destination = path.join(archiveDir, path.basename(source));
    await copyFile(source, destination);
    copied.push(destination);
  }
  return { archiveDir, files: copied };
}

async function fileExists(target: string): Promise<boolean> {
  try {
    const info = await stat(target);
    return info.isFile();
  } catch {
    return false;
  }
}
