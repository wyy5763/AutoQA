import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { formatLocalDate, resolveReportsRoot, safeDirectorySegment } from "./workspace.js";

export const REPORTS_RUNS_DIR = "_runs";
export const DEFAULT_TEST_AI_WORKSPACE = path.join("reports", REPORTS_RUNS_DIR, "test-ai");
const reservedRunRoots = new Set<string>();

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export interface RunLayout {
  runId: string;
  name: string;
  date: string;
  /** Root that also contains human-facing round directories (`reports/`). */
  reportsRoot: string;
  /** Root that contains every run's raw process data (`reports/_runs/`). */
  runsRoot: string;
  /** Per-run root: `reports/_runs/<date>_<time>_<name>/`. */
  runRoot: string;
  workspaceRoot: string;
  inputsDir: string;
  probesDir: string;
  logsDir: string;
}

export interface CreateRunLayoutOptions {
  name: string;
  reportsRoot?: string;
  now?: Date;
  runId?: string;
}

/**
 * Allocates an isolated per-run directory under `<reportsRoot>/_runs/`.
 * Human-facing deliverables stay in `<reportsRoot>/<date>-<feature>-第N轮/`
 * (A6 report workspace); raw workspaces, inputs, probes and logs go into the
 * run directory so repeated executions never overwrite or scatter files.
 */
export function createRunLayout(options: CreateRunLayoutOptions): RunLayout {
  const now = options.now ?? new Date();
  const reportsRoot = resolveReportsRoot(options.reportsRoot);
  const name = safeDirectorySegment(options.name, "run");
  const date = formatLocalDate(now);
  const time = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  const runsRoot = path.join(reportsRoot, REPORTS_RUNS_DIR);
  const baseId = safeDirectorySegment(options.runId ?? `${date}_${time}_${name}`, "run");
  let runId = baseId;
  let suffix = 2;
  while (reservedRunRoots.has(path.join(runsRoot, runId)) || existsSync(path.join(runsRoot, runId))) {
    runId = `${baseId}-${suffix}`;
    suffix += 1;
  }
  const runRoot = path.join(runsRoot, runId);
  reservedRunRoots.add(runRoot);
  return {
    runId,
    name,
    date,
    reportsRoot,
    runsRoot,
    runRoot,
    workspaceRoot: path.join(runRoot, "workspace"),
    inputsDir: path.join(runRoot, "inputs"),
    probesDir: path.join(runRoot, "probes"),
    logsDir: path.join(runRoot, "logs")
  };
}

export type RunLayoutDir = "workspace" | "inputs" | "probes" | "logs";

/** Creates the run root and any requested subdirectories. */
export async function ensureRunLayout(layout: RunLayout, dirs: RunLayoutDir[] = []): Promise<void> {
  await mkdir(layout.runRoot, { recursive: true });
  for (const dir of dirs) {
    const target =
      dir === "workspace"
        ? layout.workspaceRoot
        : dir === "inputs"
          ? layout.inputsDir
          : dir === "probes"
            ? layout.probesDir
            : layout.logsDir;
    await mkdir(target, { recursive: true });
  }
}
