import path from "node:path";
import { exploreSite } from "../../explorer/explorer.js";
import type { FeatureMap, PageBaseline } from "../../explorer/types.js";
import type { EgoPageAdapter, EgoRuntimeAdapter, EgoTaskSpaceAdapter } from "../../ego/contracts.js";
import { readJsonFile } from "../base/io.js";
import type { PageExplorationAgentInput } from "./types.js";

export interface ExplorerRunResult {
  featureMap: FeatureMap;
  featureMapPath?: string;
  snapshotPaths: string[];
  reusedExisting: boolean;
  warnings: string[];
}

function isFeatureMapShape(value: unknown): value is FeatureMap {
  if (typeof value !== "object" || value === null) return false;
  const record = value as { pages?: unknown; features?: unknown };
  return Array.isArray(record.pages) && Array.isArray(record.features);
}

function wrapPageForHttps(page: EgoPageAdapter): EgoPageAdapter {
  let applied = false;
  const apply = async (): Promise<void> => {
    if (applied || typeof page.cdp !== "function") return;
    await page.cdp("Security.setIgnoreCertificateErrors", { ignore: true });
    applied = true;
  };
  const wrapped: EgoPageAdapter = {
    ...page,
    async goto(url, options) {
      await apply();
      return page.goto(url, options);
    }
  };
  return wrapped;
}

/** Test-environment helper: applies certificate bypass before first navigation. */
export function wrapRuntimeIgnoreHttps(runtime: EgoRuntimeAdapter): EgoRuntimeAdapter {
  const wrapped: EgoRuntimeAdapter = {
    runtimeName: runtime.runtimeName,
    runtimeVersion: runtime.runtimeVersion,
    async createTaskSpace(name: string): Promise<EgoTaskSpaceAdapter> {
      const task = await runtime.createTaskSpace(name);
      const wrappedTask: EgoTaskSpaceAdapter = {
        id: task.id,
        ...(task.name !== undefined ? { name: task.name } : {}),
        page(label?: string) {
          return wrapPageForHttps(task.page(label));
        },
        async finish(options) {
          return task.finish(options);
        }
      };
      if (task.newPage) {
        wrappedTask.newPage = async () => wrapPageForHttps(await task.newPage!());
      }
      return wrappedTask;
    }
  };
  if (runtime.close) wrapped.close = () => runtime.close!();
  if (runtime.forceClose) wrapped.forceClose = () => runtime.forceClose!();
  return wrapped;
}

/**
 * Reuses the existing Intelligent Explorer (`exploreSite`) or an existing
 * feature-map.json. It never implements a second browser discovery engine.
 */
export async function runExplorer(input: PageExplorationAgentInput, options: {
  projectId: string;
  workspaceDir: string;
}): Promise<ExplorerRunResult> {
  const warnings: string[] = [];
  if (input.featureMapFile) {
    const filePath = path.resolve(input.featureMapFile);
    let loaded: unknown;
    try {
      loaded = await readJsonFile(filePath);
    } catch (cause) {
      throw new Error(`无法读取 feature map 文件 ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
    if (!isFeatureMapShape(loaded)) {
      throw new Error(`feature map 文件结构非法（需要 pages/features 数组）：${filePath}`);
    }
    if (loaded.project && options.projectId && loaded.project !== options.projectId) {
      throw new Error(
        `feature map 项目不一致：文件 project=${loaded.project}，当前项目=${options.projectId}；为满足项目数据隔离，拒绝混用`
      );
    }
    return {
      featureMap: loaded,
      featureMapPath: filePath,
      snapshotPaths: loaded.pages
        .map((page: PageBaseline) => page.snapshotPath)
        .filter((item): item is string => typeof item === "string" && item.length > 0),
      reusedExisting: true,
      warnings
    };
  }
  if (!input.projectUrl) {
    throw new Error("页面探索需要提供 projectUrl 或 featureMapFile");
  }
  if (!input.runtime) {
    throw new Error("页面探索需要注入 Ego runtime（Agent 不会自行启动浏览器进程）");
  }
  const outPath = path.join(options.workspaceDir, "feature-map.json");
  const snapshotDir = path.join(options.workspaceDir, "explorer-snapshots");
  const stageOptions = input.exploreOptions ?? {};
  const runtime = stageOptions.ignoreHTTPSErrors ? wrapRuntimeIgnoreHttps(input.runtime) : input.runtime;
  const startUrl = input.projectUrl;
  const explicitBase = extractOrigin(startUrl);
  const result = await exploreSite({
    runtime,
    startUrl,
    ...(explicitBase !== undefined ? { baseUrl: explicitBase } : {}),
    project: options.projectId,
    maxPages: stageOptions.maxPages ?? 10,
    maxDepth: stageOptions.maxDepth ?? 1,
    sameOriginOnly: stageOptions.sameOriginOnly ?? true,
    collectApi: stageOptions.collectApi ?? true,
    expandMenus: stageOptions.expandMenus ?? false,
    waitMs: stageOptions.waitMs ?? 300,
    timeoutMs: stageOptions.timeoutMs ?? 30_000,
    outPath,
    snapshotDir
  });
  return {
    featureMap: result.featureMap,
    featureMapPath: result.outPath,
    snapshotPaths: result.snapshotPaths,
    reusedExisting: false,
    warnings
  };
}

function extractOrigin(value: string): string | undefined {
  try {
    const parsed = new URL(value);
    if (!/^https?:$/.test(parsed.protocol)) return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}
