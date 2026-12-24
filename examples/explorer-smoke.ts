import path from "node:path";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { exploreSite } from "../src/explorer/explorer.js";
import { startExplorerFixtureServer } from "./explorer-site/serve.js";
import { createRunLayout, ensureRunLayout } from "../src/reporting/run-layout.js";

/**
 * P2 acceptance smoke:
 * explore a real multi-page site with Ego, expand a collapsed menu, collect
 * DOM features + Resource Timing APIs + semantic snapshots, and persist a
 * feature map with stable PF-xxx ids.
 */
async function main(): Promise<void> {
  const info = await inspectEgoRuntime();
  console.log(`Ego: ${info.installed ? `ego-browser ${info.version ?? "unknown"}` : "not installed"}`);
  const fixture = await startExplorerFixtureServer();
  const runtime = await EgoLiveRuntime.create({ runtimeVersion: info.version ?? "unknown" });
  try {
    const layout = createRunLayout({ name: "explorer-smoke" });
    await ensureRunLayout(layout);
    const outPath = path.join(layout.runRoot, "feature-map.json");
    const result = await exploreSite({
      runtime,
      startUrl: `${fixture.baseUrl}/index.html`,
      project: "explorer-demo",
      maxPages: 10,
      maxDepth: 1,
      sameOriginOnly: true,
      collectApi: true,
      expandMenus: true,
      waitMs: 400,
      timeoutMs: 15_000,
      outPath,
      snapshotDir: path.join(layout.runRoot, "snapshots")
    });
    const map = result.featureMap;
    const byType: Record<string, number> = {};
    for (const feature of map.features) {
      byType[feature.type] = (byType[feature.type] ?? 0) + 1;
    }
    console.log(`Feature map: ${result.outPath}`);
    console.log(`Snapshots: ${result.snapshotDir} (${result.snapshotPaths.length})`);
    console.log(`Pages: ${map.pages.length}, Features: ${map.features.length}`);
    console.log(
      `By type: ${Object.entries(byType).map(([type, count]) => `${type}=${count}`).join(", ") || "none"}`
    );
    for (const page of map.pages) {
      console.log(`  - [${page.route}] ${page.title} (${page.features.length} features)`);
      for (const error of page.errors) console.log(`      ! ${error}`);
    }
    const highlights = ["刷新数据", "导出报表", "GET /api/features"];
    for (const label of highlights) {
      console.log(`${label}: ${map.features.some((feature) => feature.label === label) ? "found" : "MISSING"}`);
    }
    const hasErrors = map.pages.some((page) => page.errors.length > 0);
    if (map.pages.length === 0 || map.features.length === 0 || hasErrors) {
      process.exitCode = 1;
    }
  } finally {
    await runtime.close();
    await fixture.close();
  }
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.stack ?? cause.message : String(cause));
  process.exitCode = 1;
});
