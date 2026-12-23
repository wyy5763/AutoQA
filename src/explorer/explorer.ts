import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EgoPageAdapter } from "../ego/contracts.js";
import {
  collectDomLinks,
  collectPerfApis,
  ensureExpanded,
  extractDomFeatures
} from "./browser-scripts.js";
import {
  absUrl,
  flattenFeatures,
  isCollectibleLink,
  normalizeCollectedUrl,
  normalizeFeatures,
  normalizeRoute,
  uniqueRequests
} from "./core.js";
import type {
  ApiEndpoint,
  ExploreEvent,
  ExploreOptions,
  ExploreResult,
  FeatureMap,
  PageBaseline,
  PageFeature
} from "./types.js";

const DEFAULT_MAX_PAGES = 10;
const DEFAULT_MAX_DEPTH = 1;
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Intelligent Explorer: opens a real Ego page, walks same-site links, reads
 * DOM features + semantic snapshots + Resource Timing API calls, and persists
 * a normalized feature map.
 */
export async function exploreSite(options: ExploreOptions): Promise<ExploreResult> {
  const start = normalizeCollectedUrl(absUrl(options.startUrl, options.baseUrl));
  if (!start) throw new Error(`Invalid start URL: ${options.startUrl}`);
  const parsedStart = new URL(start);
  if (!/^https?:$/.test(parsedStart.protocol)) {
    throw new Error(`Start URL must use http or https: ${start}`);
  }

  const runtime = options.runtime;
  const project = options.project || parsedStart.hostname || "default";
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? DEFAULT_MAX_PAGES));
  const maxDepth = Math.max(0, Math.floor(options.maxDepth ?? DEFAULT_MAX_DEPTH));
  const sameOriginOnly = options.sameOriginOnly ?? true;
  const collectApi = options.collectApi ?? true;
  const expandMenus = options.expandMenus ?? false;
  const waitMs = Math.max(0, options.waitMs ?? 0);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? (() => new Date());
  const outPath = path.resolve(
    options.outPath ?? path.join(process.cwd(), "artifacts", "explorer", "feature-map.json")
  );
  const snapshotDir = path.resolve(
    options.snapshotDir ?? path.join(path.dirname(outPath), "snapshots")
  );
  await mkdir(snapshotDir, { recursive: true });

  const emit = (type: string, detail: Record<string, unknown>) => {
    const event: ExploreEvent = { type, detail };
    options.onEvent?.(event);
  };

  const task = await runtime.createTaskSpace(`autoqa-explore-${Date.now()}`);
  const page = task.page("p1");
  const pages: PageBaseline[] = [];
  const snapshotPaths: string[] = [];
  const visited = new Set<string>();
  const queued = new Set<string>([start]);
  const queue: Array<{ url: string; depth: number }> = [{ url: start, depth: 0 }];

  try {
    while (queue.length > 0 && pages.length < maxPages) {
      const item = queue.shift();
      if (!item || visited.has(item.url)) continue;
      const { url, depth } = item;
      visited.add(url);
      emit("page:start", { url, depth });

      const errors: string[] = [];
      try {
        await page.goto(url, { timeoutMs });
      } catch (cause) {
        errors.push(`goto: ${errorMessage(cause)}`);
        const failedPage: PageBaseline = {
          url,
          route: normalizeRoute(url),
          title: "",
          depth,
          features: [],
          apiEndpoints: [],
          links: [],
          errors
        };
        pages.push(failedPage);
        emit("page:done", { url, route: failedPage.route, featureCount: 0, errorCount: errors.length });
        continue;
      }

      if (waitMs > 0) await sleep(waitMs);
      if (expandMenus) {
        try {
          await evaluateInPage(page, ensureExpanded);
          if (waitMs > 0) await sleep(Math.min(waitMs, 1500));
        } catch (cause) {
          errors.push(`expandMenus: ${errorMessage(cause)}`);
        }
      }

      const finalUrl = await page.currentUrl().catch(() => url);
      let title = "";
      if (page.title) {
        try {
          title = await page.title();
        } catch {
          // Title is optional metadata; keep exploring.
        }
      }

      let features: PageFeature[] = [];
      try {
        features = normalizeFeatures(await evaluateInPage(page, extractDomFeatures));
      } catch (cause) {
        errors.push(`features: ${errorMessage(cause)}`);
      }

      let links: string[] = [];
      try {
        const rawLinks = await evaluateInPage(page, collectDomLinks);
        if (Array.isArray(rawLinks)) {
          const resolved = rawLinks
            .map((href) => absUrl(String(href), finalUrl))
            .filter((href): href is string => Boolean(href))
            .map((href) => normalizeCollectedUrl(href));
          links = Array.from(new Set(resolved));
        }
      } catch (cause) {
        errors.push(`links: ${errorMessage(cause)}`);
      }

      let apiEndpoints: ApiEndpoint[] = [];
      if (collectApi) {
        try {
          apiEndpoints = uniqueRequests(await evaluateInPage(page, collectPerfApis));
        } catch (cause) {
          errors.push(`api: ${errorMessage(cause)}`);
        }
      }

      const route = normalizeRoute(finalUrl);
      if (/login|signin|auth/i.test(route) && normalizeRoute(url) !== route) {
        errors.push("疑似跳转登录页，采集结果可能不完整；请在 Ego 中确认已登录该站点后重跑。");
      }

      let snapshotPath: string | undefined;
      try {
        const snapshot = await page.snapshot({ scope: "full_page", includeStableLocator: true });
        const fileName = `${String(pages.length + 1).padStart(2, "0")}-${safeFileName(route)}.txt`;
        const filePath = path.join(snapshotDir, fileName);
        await writeFile(filePath, snapshot, "utf8");
        snapshotPath = filePath;
        snapshotPaths.push(filePath);
      } catch (cause) {
        errors.push(`snapshot: ${errorMessage(cause)}`);
      }

      const pageBaseline: PageBaseline = {
        url: finalUrl,
        route,
        title,
        depth,
        features,
        apiEndpoints,
        links,
        ...(snapshotPath !== undefined ? { snapshotPath } : {}),
        errors: Array.from(new Set(errors))
      };
      pages.push(pageBaseline);
      emit("page:done", {
        url: finalUrl,
        route,
        featureCount: features.length,
        errorCount: pageBaseline.errors.length
      });

      if (depth < maxDepth) {
        for (const link of links) {
          if (visited.has(link) || queued.has(link)) continue;
          if (!isCollectibleLink(link, finalUrl, { sameOriginOnly })) continue;
          queued.add(link);
          queue.push({ url: link, depth: depth + 1 });
        }
      }
    }

    const featureMap: FeatureMap = {
      schemaVersion: 1,
      generatedAt: now().toISOString(),
      project,
      env: pages[0] ? new URL(pages[0].url).origin : parsedStart.origin,
      runtimeVersion: runtime.runtimeVersion,
      source: {
        requestedUrls: [start],
        method: "ego-browser",
        collectApi,
        expandMenus,
        depth: maxDepth,
        maxPages,
        sameOriginOnly,
        ...(waitMs > 0 ? { waitMs } : {}),
        apiCapture: collectApi ? "performance-resource-timing" : "disabled"
      },
      pages,
      features: flattenFeatures(pages)
    };

    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(featureMap, null, 2), "utf8");
    emit("feature-map:saved", { outPath, pages: pages.length, features: featureMap.features.length });
    return { featureMap, outPath, snapshotDir, snapshotPaths };
  } finally {
    try {
      await page.close?.();
    } catch {
      // Cleanup must not mask exploration output.
    }
    try {
      await task.finish({ keep: [] });
    } catch {
      // Cleanup must not mask exploration output.
    }
  }
}

async function evaluateInPage<T>(page: EgoPageAdapter, fn: () => T): Promise<T> {
  if (!page.evaluate) {
    throw new Error("The current page adapter does not support evaluate(); Explorer needs the live Ego adapter");
  }
  return page.evaluate<T>(fn);
}

function safeFileName(value: string): string {
  const cleaned = value
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/^_+$/, "")
    .slice(0, 60);
  return cleaned || "root";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
