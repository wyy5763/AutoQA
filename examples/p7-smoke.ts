/**
 * P7 offline smoke: six-agent workflow through the Orchestrator using the
 * local explorer fixture server as baseUrl, a synthetic feature-map.json and
 * an in-process Ego runtime double (no browser process, no production env).
 *
 * Usage: npm run smoke:p7
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EgoPageAdapter, EgoRuntimeAdapter, EgoTaskSpaceAdapter } from "../src/ego/contracts.js";
import { AgentOrchestrator } from "../src/orchestrator/index.js";
import { createRunLayout } from "../src/reporting/run-layout.js";
import { startExplorerFixtureServer } from "./explorer-site/serve.js";

function createSmokePage(): EgoPageAdapter {
  const pageText = "新增任务 任务名称 autoqa_persist dashboard";
  return {
    async goto() {},
    async snapshot() {
      return "smoke-snapshot";
    },
    async getText() {
      return pageText;
    },
    async click() {},
    async fill() {},
    async isVisible() {
      return true;
    },
    async count() {
      return 1;
    },
    async currentUrl() {
      return "http://127.0.0.1/smoke";
    },
    async screenshot() {}
  };
}

function createSmokeRuntime(): EgoRuntimeAdapter {
  const page = createSmokePage();
  const task: EgoTaskSpaceAdapter = {
    id: "p7-smoke-task-space",
    page() {
      return page;
    },
    async finish() {}
  };
  return {
    runtimeName: "ego",
    runtimeVersion: "p7-smoke-double",
    async createTaskSpace() {
      return task;
    }
  };
}

function smokeFeatureMap(baseUrl: string, project: string): Record<string, unknown> {
  const pageUrl = `${baseUrl}/`;
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    project,
    env: "test",
    source: {
      requestedUrls: [pageUrl],
      method: "ego-browser",
      collectApi: true,
      expandMenus: false,
      depth: 1,
      maxPages: 10,
      sameOriginOnly: true,
      apiCapture: "disabled"
    },
    pages: [
      {
        url: pageUrl,
        route: "/",
        title: "任务管理（P7 冒烟夹具）",
        features: [
          { label: "任务名称", type: "input", selector: "input#task-name", context: "main" },
          { label: "新增任务", type: "button", selector: "button#add-task", context: "main" },
          { label: "删除任务", type: "button", selector: "button#delete-task", context: "main" }
        ],
        apiEndpoints: [],
        links: [],
        errors: []
      }
    ],
    features: [
      { id: "PF-001", label: "任务名称", type: "input", selector: "input#task-name", context: "main", route: "/", source: "page-baseline", featureKey: "input:任务名称" },
      { id: "PF-002", label: "新增任务", type: "button", selector: "button#add-task", context: "main", route: "/", source: "page-baseline", featureKey: "button:新增任务" },
      { id: "PF-003", label: "删除任务", type: "button", selector: "button#delete-task", context: "main", route: "/", source: "page-baseline", featureKey: "button:删除任务" }
    ]
  };
}

const REQUIREMENT_TEXT = `# 任务管理

### 新增任务
规则: 任务名称不能为空
规则: 任务名称长度不超过 256 字符
角色: 管理员
流程: 打开页面 -> 填写任务名称 -> 点击新增任务

### 删除任务
规则: 删除后不可恢复
角色: 管理员
`;

async function main(): Promise<void> {
  const layout = createRunLayout({ name: "p7-smoke" });
  const outputRoot = layout.runRoot;
  const workspaceRoot = layout.workspaceRoot;
  const reportsRoot = path.join(outputRoot, "report-workspace");
  const fixture = await startExplorerFixtureServer();
  try {
    const projectId = "p7-smoke-demo";
    const taskId = `p7-smoke-${Date.now()}`;
    const inputDir = layout.inputsDir;
    await mkdir(inputDir, { recursive: true });
    const requirementFile = path.join(inputDir, "requirement.md");
    await writeFile(requirementFile, REQUIREMENT_TEXT, "utf8");
    const featureMapFile = path.join(inputDir, "feature-map.json");
    await writeFile(featureMapFile, JSON.stringify(smokeFeatureMap(fixture.baseUrl, projectId), null, 2), "utf8");

    const orchestrator = new AgentOrchestrator({ workspaceRoot, runtime: createSmokeRuntime() });
    const created = await orchestrator.createTask({
      projectId,
      taskId,
      requirementFile,
      featureMapFile,
      baseUrl: fixture.baseUrl,
      environment: "test",
      feature: "任务管理-P7冒烟",
      author: "autoqa-smoke",
      origin: "examples/p7-smoke.ts",
      reportsRoot,
      allowCaution: true
    });
    console.log(`[p7-smoke] task ${created.taskId} created at ${created.taskDir}`);

    let state = await orchestrator.runTask(taskId, { projectId });
    console.log(`[p7-smoke] run#1 status=${state.status} currentStage=${state.currentStage}`);
    if (state.status === "WAITING_APPROVAL") {
      const required = Array.isArray(state.stats.requiresApproval)
        ? (state.stats.requiresApproval as string[])
        : [];
      console.log(`[p7-smoke] waiting approval for: ${required.join(", ")}`);
      await orchestrator.approve(
        taskId,
        required.map((caseId) => ({ caseId, approvalId: `SMOKE-APPROVAL-${caseId}`, approvedBy: "autoqa-smoke" })),
        { projectId }
      );
      state = await orchestrator.runTask(taskId, { projectId });
      console.log(`[p7-smoke] run#2 status=${state.status} currentStage=${state.currentStage}`);
    }
    console.log(`[p7-smoke] stages: ${state.stages.map((item) => `${item.stage}=${item.status}(${item.attempts})`).join(" | ")}`);
    if (state.error) console.log(`[p7-smoke] error: ${state.error}`);

    const roundDir = path.join(created.taskDir, `round-${state.retestRounds + 1}`, "test-report");
    console.log(`[p7-smoke] report artifacts: ${roundDir}`);
    for (const name of ["test-report.json", "test-report.md", "test-report.html", "defects.md", "coverage-analysis.json", "unexecuted.json"]) {
      console.log(`  - ${path.join(roundDir, name)}`);
    }
    console.log(`[p7-smoke] run directory: ${outputRoot}`);
    console.log(`[p7-smoke] reports round dir under: ${reportsRoot}`);
    if (state.status !== "COMPLETED") {
      process.exitCode = 1;
    }
  } finally {
    await fixture.close();
  }
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.stack ?? cause.message : String(cause));
  process.exitCode = 1;
});
