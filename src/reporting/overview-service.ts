import { createInterface } from "node:readline/promises";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  PROJECT_MATRIX_FILE,
  PROJECT_OVERVIEW_FILE,
  ROUND_OVERVIEW_SNAPSHOT
} from "./workspace.js";
import { computeTestMatrixStats, loadTestMatrixFile } from "./test-matrix.js";
import type { TestMatrixStats } from "./test-matrix.js";
import { renderTestOverviewHtml } from "./test-overview.js";
import type { TestOverviewRenderOptions } from "./test-overview.js";

export const OVERVIEW_QUESTION = "是否生成测试总览？";

export type OverviewChoice = "yes" | "no";

export function parseOverviewChoice(value: string): OverviewChoice {
  const normalized = value.trim().toLowerCase();
  if (["yes", "y", "true", "1", "是", "生成"].includes(normalized)) return "yes";
  if (["no", "n", "false", "0", "否", "不生成"].includes(normalized)) return "no";
  throw new Error(`--overview must be yes or no (got "${value}")`);
}

export interface ProjectOverviewOptions {
  project: string;
  projectDir: string;
  roundDir?: string;
  dataSourceLabel?: string;
  renderCommand?: string;
  zentaoBaseUrl?: string;
  now?: Date;
}

export interface ProjectOverviewResult {
  project: string;
  matrixPath: string;
  htmlPath: string;
  snapshotPath?: string;
  warnings: string[];
  stats: TestMatrixStats;
  bytes: number;
}

/**
 * Renders the project-level `test-overview.html` from
 * `reports/{project}/test-matrix.json` and, when `roundDir` is given, writes
 * the round delivery snapshot `测试总览.html` next to 证据/ and 自动化脚本/.
 */
export async function renderProjectOverview(
  options: ProjectOverviewOptions
): Promise<ProjectOverviewResult> {
  const projectDir = path.resolve(options.projectDir);
  const matrixPath = path.join(projectDir, PROJECT_MATRIX_FILE);
  const matrix = await loadTestMatrixFile(matrixPath, {
    project: options.project,
    ...(options.now !== undefined ? { now: options.now } : {})
  });
  if (matrix.project !== options.project) {
    throw new Error(
      `Test matrix project mismatch: ${matrixPath} belongs to "${matrix.project}", expected "${options.project}"`
    );
  }
  const renderOptions: TestOverviewRenderOptions = {};
  if (options.dataSourceLabel !== undefined) {
    renderOptions.dataSourceLabel = options.dataSourceLabel;
  }
  if (options.renderCommand !== undefined) renderOptions.renderCommand = options.renderCommand;
  if (options.zentaoBaseUrl !== undefined) renderOptions.zentaoBaseUrl = options.zentaoBaseUrl;
  const html = renderTestOverviewHtml(matrix, renderOptions);
  const htmlPath = path.join(projectDir, PROJECT_OVERVIEW_FILE);
  await mkdir(projectDir, { recursive: true });
  await writeFile(htmlPath, html, "utf8");
  const warnings: string[] = [];
  const result: ProjectOverviewResult = {
    project: matrix.project,
    matrixPath,
    htmlPath,
    warnings,
    stats: computeTestMatrixStats(matrix),
    bytes: Buffer.byteLength(html, "utf8")
  };
  if (options.roundDir !== undefined) {
    const roundDir = path.resolve(options.roundDir);
    const roundStat = await stat(roundDir).catch(() => null);
    if (roundStat === null || !roundStat.isDirectory()) {
      warnings.push(`--round directory not found, snapshot not written: ${roundDir}`);
    } else {
      const snapshotPath = path.join(roundDir, ROUND_OVERVIEW_SNAPSHOT);
      await writeFile(snapshotPath, html, "utf8");
      result.snapshotPath = snapshotPath;
    }
  }
  return result;
}

export interface AskOverviewOptions {
  isTTY?: boolean;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

/**
 * Asks “是否生成测试总览？”. In a non-interactive terminal it never blocks and
 * answers "no" after printing the question and the default-safe explanation.
 */
export async function askOverviewQuestion(
  options: AskOverviewOptions = {}
): Promise<OverviewChoice> {
  const output = options.output ?? process.stdout;
  const isTTY = options.isTTY ?? process.stdin.isTTY === true;
  if (!isTTY) {
    output.write(
      `${OVERVIEW_QUESTION}(y/N) 未检测到交互终端，按「否」处理：仅增量维护 test-matrix.json；如需生成 HTML 请追加 --overview yes 或运行 autoqa overview。\n`
    );
    return "no";
  }
  const rl = createInterface({ input: options.input ?? process.stdin, output });
  try {
    const answer = await rl.question(`${OVERVIEW_QUESTION}(y/N) `);
    const trimmed = answer.trim();
    if (trimmed.length === 0) return "no";
    return /^(y|yes|1|true|是|生成)$/i.test(trimmed) ? "yes" : "no";
  } finally {
    rl.close();
  }
}
