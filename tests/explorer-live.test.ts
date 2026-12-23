import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { exploreSite } from "../src/explorer/explorer.js";
import { startExplorerFixtureServer } from "../examples/explorer-site/serve.js";

const runtimeInfo = await inspectEgoRuntime();
const liveTestOptions = runtimeInfo.installed
  ? {}
  : { skip: "ego-browser is not installed in PATH; live explorer test skipped" };

test(
  "live explorer builds a persisted feature map from a real multi-page site",
  liveTestOptions,
  async () => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-explorer-live-"));
    const fixture = await startExplorerFixtureServer();
    const runtime = await EgoLiveRuntime.create({ runtimeVersion: runtimeInfo.version ?? "unknown" });
    try {
      const result = await exploreSite({
        runtime,
        startUrl: `${fixture.baseUrl}/index.html`,
        project: "explorer-fixture",
        maxPages: 10,
        maxDepth: 1,
        sameOriginOnly: true,
        collectApi: true,
        expandMenus: true,
        waitMs: 400,
        timeoutMs: 15_000,
        outPath: path.join(workDir, "feature-map.json"),
        snapshotDir: path.join(workDir, "snapshots")
      });
      const map = result.featureMap;

      assert.equal(map.project, "explorer-fixture");
      assert.equal(map.source.expandMenus, true);
      assert.equal(map.source.collectApi, true);
      assert.deepEqual(
        map.pages.map((page) => page.route).sort(),
        ["/about.html", "/features.html", "/help.html", "/index.html"]
      );
      for (const page of map.pages) {
        assert.deepEqual(page.errors, [], `unexpected errors on ${page.url}: ${page.errors.join("; ")}`);
        assert.ok(page.url.startsWith(fixture.baseUrl));
        assert.ok(page.snapshotPath, `missing snapshot path for ${page.url}`);
        await access(page.snapshotPath);
      }
      const titles = new Map(map.pages.map((page) => [page.route, page.title]));
      assert.match(titles.get("/index.html") ?? "", /AutoQA Explorer Demo/);
      assert.match(titles.get("/features.html") ?? "", /功能特性/);

      const types = new Set(map.features.map((feature) => feature.type));
      for (const expectedType of ["menu", "tab", "button", "link", "input", "upload", "download", "api"]) {
        assert.ok(types.has(expectedType as never), `feature type missing: ${expectedType}`);
      }
      const labels = new Set(map.features.map((feature) => feature.label));
      for (const label of ["功能特性", "概览", "搜索", "了解功能", "请输入关键词", "上传附件", "导出报表", "刷新数据"]) {
        assert.ok(labels.has(label), `feature label missing: ${label}`);
      }
      const apiFeature = map.features.find((feature) => feature.label === "GET /api/features");
      assert.ok(apiFeature, "Resource Timing API feature was not collected");
      assert.equal(apiFeature.type, "api");
      assert.equal(apiFeature.route, "/index.html");
      assert.equal(apiFeature.selector, "request:GET /api/features");

      assert.ok(map.features.every((feature) => /^PF-\d{3}$/.test(feature.id)));
      assert.ok(map.features.every((feature) => /^[0-9a-f]{8}$/.test(feature.featureKey)));
      assert.equal(result.snapshotPaths.length, map.pages.length);

      const persisted = JSON.parse(
        await readFile(result.outPath, "utf8")
      ) as typeof map;
      assert.equal(persisted.pages.length, map.pages.length);
      assert.equal(persisted.features.length, map.features.length);
      const snapshot = await readFile(result.snapshotPaths[0]!, "utf8");
      assert.match(snapshot, /AutoQA 示例系统|AutoQA Explorer Demo|功能特性|首页|帮助/);
    } finally {
      await runtime.close();
      await fixture.close();
      await rm(workDir, { recursive: true, force: true });
    }
  }
);
