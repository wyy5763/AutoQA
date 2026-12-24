/**
 * P7 live smoke: full six-agent workflow with the real Ego runtime against the
 * local explorer fixture server (no browser double, no external test target).
 * Page exploration uses Ego first, then TEST_EXECUTION drives the generated
 * Test DSL cases through src/core/runner.ts -> src/ego/live-adapter.ts.
 *
 * Outputs: reports/_runs/<runId>/ (workspace, inputs, report-workspace).
 *
 * Usage: npm run smoke:p7-live
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { AgentOrchestrator } from "../src/orchestrator/index.js";
import { createRunLayout } from "../src/reporting/run-layout.js";
import { startExplorerFixtureServer } from "./explorer-site/serve.js";

const REQUIREMENT_TEXT = `# 示例系统

### 搜索
规则: 关键词支持按状态筛选
角色: 管理员
流程: 打开首页 -> 输入关键词 -> 点击搜索
`;

async function main(): Promise<void> {
  const info = await inspectEgoRuntime();
  if (!info.installed) {
    console.error("[p7-live] Ego runtime is not installed; run `npm run doctor` first");
    process.exitCode = 1;
    return;
  }
  console.log(`[p7-live] Ego: ego-browser ${info.version ?? "unknown"}`);
  const layout = createRunLayout({ name: "p7-live-smoke" });
  const outputRoot = layout.runRoot;
  const workspaceRoot = layout.workspaceRoot;
  const reportsRoot = path.join(outputRoot, "report-workspace");
  const inputDir = layout.inputsDir;
  await mkdir(inputDir, { recursive: true });
  const requirementFile = path.join(inputDir, "requirement.md");
  await writeFile(requirementFile, REQUIREMENT_TEXT, "utf8");

  const fixture = await startExplorerFixtureServer();
  const runtime = await EgoLiveRuntime.create({ runtimeVersion: info.version ?? "unknown" });
  try {
    const projectId = "p7-live-demo";
    const taskId = `p7-live-${Date.now()}`;
    const orchestrator = new AgentOrchestrator({ workspaceRoot, runtime });
    const created = await orchestrator.createTask({
      projectId,
      taskId,
      requirementFile,
      projectUrl: `${fixture.baseUrl}/index.html`,
      environment: "test",
      feature: "示例系统-P7真实Ego",
      author: "autoqa-live",
      origin: "examples/p7-live-smoke.ts",
      reportsRoot,
      allowCaution: true,
      exploreOptions: { maxPages: 4, maxDepth: 1, waitMs: 300, timeoutMs: 15000 }
    });
    console.log(`[p7-live] task ${created.taskId} workspace ${created.taskDir}`);

    let state = await orchestrator.runTask(taskId, { projectId });
    console.log(`[p7-live] run#1 status=${state.status} currentStage=${state.currentStage}`);
    if (state.status === "WAITING_APPROVAL") {
      const required = Array.isArray(state.stats.requiresApproval)
        ? (state.stats.requiresApproval as unknown[]).filter((item): item is string => typeof item === "string")
        : [];
      console.log(`[p7-live] approving: ${required.join(", ")}`);
      await orchestrator.approve(
        taskId,
        required.map((caseId) => ({ caseId, approvalId: `LIVE-APPROVAL-${caseId}`, approvedBy: "autoqa-live" })),
        { projectId }
      );
      state = await orchestrator.runTask(taskId, { projectId });
      console.log(`[p7-live] run#2 status=${state.status} currentStage=${state.currentStage}`);
    }
    console.log(`[p7-live] stages: ${state.stages.map((item) => `${item.stage}=${item.status}(${item.attempts})`).join(" | ")}`);
    if (state.error) console.log(`[p7-live] error: ${state.error}`);

    const reportFile = path.join(created.taskDir, `round-${state.retestRounds + 1}`, "test-report", "test-report.json");
    console.log(`[p7-live] report: ${reportFile}`);
    console.log(`[p7-live] run directory: ${outputRoot}`);
    if (state.status !== "COMPLETED") {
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
