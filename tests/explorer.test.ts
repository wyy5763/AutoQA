import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { EgoPageAdapter, EgoRuntimeAdapter, EgoTaskSpaceAdapter } from "../src/ego/contracts.js";
import {
  collectDomLinks,
  collectPerfApis,
  ensureExpanded,
  extractDomFeatures
} from "../src/explorer/browser-scripts.js";
import { exploreSite } from "../src/explorer/explorer.js";
import type { RawApiEntry, RawDomFeature } from "../src/explorer/types.js";

interface FakePageData {
  title: string;
  links?: string[];
  features?: RawDomFeature[];
  apis?: RawApiEntry[];
  failGoto?: boolean;
}

class FakePage implements EgoPageAdapter {
  readonly calls = { goto: [] as string[], expanded: 0, closed: 0 };
  private current = "about:blank";

  constructor(private readonly pages: Map<string, FakePageData>) {}

  async goto(url: string): Promise<void> {
    this.calls.goto.push(url);
    const data = this.pages.get(url);
    if (!data || data.failGoto) throw new Error(`fake goto failed: ${url}`);
    this.current = url;
  }

  async snapshot(): Promise<string> {
    return `snapshot:${this.current}`;
  }

  async getText(): Promise<string> {
    return "";
  }

  async title(): Promise<string> {
    return this.pages.get(this.current)?.title ?? "";
  }

  async click(): Promise<void> {}
  async fill(): Promise<void> {}
  async isVisible(): Promise<boolean> {
    return true;
  }
  async count(): Promise<number> {
    return 1;
  }

  async evaluate<T = unknown>(
    script: string | ((...args: any[]) => T),
    _arg?: unknown
  ): Promise<T> {
    const data = this.pages.get(this.current);
    if (script === extractDomFeatures) {
      return (data?.features ?? []) as unknown as T;
    }
    if (script === collectDomLinks) {
      return (data?.links ?? []) as unknown as T;
    }
    if (script === ensureExpanded) {
      this.calls.expanded += 1;
      return 1 as unknown as T;
    }
    if (script === collectPerfApis) {
      return (data?.apis ?? []) as unknown as T;
    }
    throw new Error("unexpected evaluate script in fake page");
  }

  async currentUrl(): Promise<string> {
    return this.current;
  }

  async screenshot(): Promise<void> {}

  async close(): Promise<void> {
    this.calls.closed += 1;
  }
}

function makeFakeRuntime(pages: Map<string, FakePageData>) {
  const page = new FakePage(pages);
  let finishCalls = 0;
  const runtime: EgoRuntimeAdapter = {
    runtimeName: "ego",
    runtimeVersion: "fake-ego",
    async createTaskSpace(): Promise<EgoTaskSpaceAdapter> {
      return {
        id: "task-fake",
        page: () => page,
        async finish() {
          finishCalls += 1;
        }
      };
    }
  };
  return { runtime, page, getFinishCalls: () => finishCalls };
}

const fixturePages = new Map<string, FakePageData>([
  [
    "https://demo.test/index.html",
    {
      title: "首页",
      links: [
        "/about.html",
        "/features.html",
        "https://external.test/x",
        "/logout",
        "/logo.png",
        "/report.pdf"
      ],
      features: [
        { label: "打开详情", type: "button", context: "main", href: "", selector: "button#open", disabled: false },
        { label: "首页", type: "menu", context: "menu", href: "https://demo.test/index.html", selector: "nav a", disabled: false }
      ],
      apis: [
        { method: "GET", url: "https://demo.test/api/nav", path: "/api/nav", status: null },
        { method: "GET", url: "https://demo.test/api/nav", path: "/api/nav", status: null }
      ]
    }
  ],
  [
    "https://demo.test/about.html",
    {
      title: "关于我们",
      links: ["/index.html", "/features.html", "/deep.html"],
      features: [
        { label: "查看功能", type: "link", context: "main", href: "https://demo.test/features.html", selector: "a", disabled: false }
      ]
    }
  ],
  [
    "https://demo.test/features.html",
    {
      title: "功能特性",
      links: ["/about.html"],
      features: [
        { label: "查看价格", type: "button", context: "main", href: "", selector: "button", disabled: false }
      ]
    }
  ],
  ["https://demo.test/deep.html", { title: "深层页面", links: [] }]
]);

test("explorer crawls links, expands menus, collects APIs and persists a feature map", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-explorer-"));
  try {
    const fake = makeFakeRuntime(fixturePages);
    const outPath = path.join(workDir, "feature-map.json");
    const snapshotDir = path.join(workDir, "snapshots");
    const fixedNow = new Date("2026-12-22T00:00:00.000Z");
    const result = await exploreSite({
      runtime: fake.runtime,
      startUrl: "https://demo.test/index.html",
      project: "demo",
      maxPages: 10,
      maxDepth: 1,
      sameOriginOnly: true,
      collectApi: true,
      expandMenus: true,
      waitMs: 0,
      outPath,
      snapshotDir,
      now: () => fixedNow
    });

    const map = result.featureMap;
    assert.equal(map.project, "demo");
    assert.equal(map.env, "https://demo.test");
    assert.equal(map.runtimeVersion, "fake-ego");
    assert.equal(map.generatedAt, fixedNow.toISOString());
    assert.equal(map.source.method, "ego-browser");
    assert.equal(map.source.expandMenus, true);
    assert.deepEqual(
      map.pages.map((page) => page.route),
      ["/index.html", "/about.html", "/features.html"]
    );
    assert.equal(map.pages[0]?.title, "首页");
    assert.equal(map.pages[0]?.depth, 0);
    assert.equal(map.pages[1]?.depth, 1);
    assert.equal(map.pages[0]?.links.includes("https://demo.test/about.html"), true);
    assert.equal(map.pages[0]?.links.includes("https://external.test/x"), true);
    assert.ok(map.pages.every((page) => page.errors.length === 0));
    assert.equal(fake.page.calls.expanded, 3);
    assert.equal(fake.page.calls.closed, 1);
    assert.equal(fake.getFinishCalls(), 1);

    assert.equal(map.features.length, 5);
    assert.deepEqual(
      map.features.map((feature) => feature.id),
      ["PF-001", "PF-002", "PF-003", "PF-004", "PF-005"]
    );
    const api = map.features.find((feature) => feature.type === "api");
    assert.equal(api?.label, "GET /api/nav");
    assert.equal(api?.count, 2);
    assert.equal(api?.route, "/index.html");
    assert.ok(map.features.every((feature) => /^[0-9a-f]{8}$/.test(feature.featureKey)));

    assert.equal(result.snapshotPaths.length, 3);
    for (const snapshotPath of result.snapshotPaths) {
      await access(snapshotPath);
    }
    assert.equal(await readFile(result.snapshotPaths[0]!, "utf8"), "snapshot:https://demo.test/index.html");
    const persisted = JSON.parse(await readFile(outPath, "utf8")) as typeof map;
    assert.deepEqual(persisted, map);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("explorer respects maxPages and records goto failures without stale page features", async () => {
  const pages = new Map<string, FakePageData>([
    [
      "https://demo.test/index.html",
      {
        title: "首页",
        links: ["/about.html", "/broken.html"],
        features: [
          { label: "首页操作", type: "button", context: "main", href: "", selector: "button", disabled: false }
        ]
      }
    ],
    ["https://demo.test/about.html", { title: "关于我们", links: [] }],
    ["https://demo.test/broken.html", { title: "坏页面", failGoto: true }]
  ]);
  const workDir = await mkdtemp(path.join(os.tmpdir(), "autoqa-explorer-errors-"));
  try {
    const fake = makeFakeRuntime(pages);
    const result = await exploreSite({
      runtime: fake.runtime,
      startUrl: "https://demo.test/index.html",
      maxPages: 3,
      maxDepth: 1,
      waitMs: 0,
      outPath: path.join(workDir, "feature-map.json"),
      snapshotDir: path.join(workDir, "snapshots")
    });
    const map = result.featureMap;
    assert.deepEqual(
      map.pages.map((page) => page.route),
      ["/index.html", "/about.html", "/broken.html"]
    );
    const broken = map.pages[2];
    assert.ok(broken);
    assert.equal(broken.title, "");
    assert.equal(broken.features.length, 0);
    assert.equal(broken.errors.length, 1);
    assert.match(broken.errors[0] ?? "", /^goto: fake goto failed/);
    assert.equal(result.snapshotPaths.length, 2);

    const limited = await exploreSite({
      runtime: fake.runtime,
      startUrl: "https://demo.test/index.html",
      maxPages: 1,
      maxDepth: 5,
      waitMs: 0,
      outPath: path.join(workDir, "limited.json"),
      snapshotDir: path.join(workDir, "limited-snapshots")
    });
    assert.equal(limited.featureMap.pages.length, 1);
    assert.equal(limited.featureMap.pages[0]?.route, "/index.html");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
