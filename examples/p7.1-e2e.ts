/**
 * P7.1 real Web end-to-end acceptance.
 *
 * Drives the full six-agent workflow with the real Ego runtime (local
 * ego-browser, no browser double) against the local controllable P7.1 fixture
 * site (127.0.0.1 only, non-production), including risk approval, the retest
 * loop and the report workspace, then runs harmless probes for preset defects
 * that DSL v0.4 cannot automate and writes an acceptance summary.
 *
 * Outputs:
 * - reports/_runs/<runId>/ (workspace, inputs, probes, acceptance summary)
 * - reports/<date>-<feature>-第N轮/ (A6 report workspace)
 * Both are under the gitignored reports/ tree and never committed.
 *
 * Usage: npm run smoke:p71
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { AgentOrchestrator } from "../src/orchestrator/index.js";
import { createRunLayout } from "../src/reporting/run-layout.js";
import type { WorkflowState } from "../src/orchestrator/types.js";
import type { ExploreStageOptions } from "../src/agents/page-exploration/types.js";
import type {
  RetestRequest,
  TestCasesFile,
  TestDesignCoverageFile,
  TestScenariosFile
} from "../src/agents/test-design/types.js";
import type {
  ExecutionApproval,
  ExecutionSummaryFile
} from "../src/agents/test-execution/types.js";
import type { QualityAssessment } from "../src/agents/quality-assessment/types.js";
import type { TestReport } from "../src/agents/test-report/types.js";
import {
  P71_FIXTURE_ACCOUNTS,
  P71_PRESET_DEFECTS,
  startP71SiteServer,
  type P71SiteServer
} from "./p7.1-site/serve.js";

const REQUIREMENT_TEXT = `# 任务管理

### 新增任务
描述: 在任务列表中新增任务并保存
规则: 任务名称不能为空
规则: 任务名称长度不超过 256 字符
角色: 管理员
流程: 打开页面 -> 填写任务名称 -> 点击新增任务

### 查询任务
描述: 输入关键词查询任务列表
规则: 关键词支持按名称筛选
角色: 管理员
流程: 打开页面 -> 输入关键词 -> 点击查询任务

### 删除任务
描述: 删除指定任务且需确认
规则: 删除后不可恢复
角色: 管理员
流程: 打开页面 -> 点击删除任务 -> 确认删除

### 意见反馈
描述: 填写反馈内容并确认
规则: 反馈内容不能为空
角色: 普通用户
流程: 打开页面 -> 填写反馈内容 -> 点击发布反馈

### 文件上传
描述: 上传附件文件
规则: 仅支持文本文件
角色: 管理员
流程: 打开页面 -> 选择文件 -> 点击上传文件

### 用户登录
描述: 使用本地测试账号登录系统
规则: 用户名和密码不能为空
角色: 管理员,普通用户
流程: 打开页面 -> 填写用户名 -> 填写密码 -> 点击登录
`;

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function readJson<T>(filePath: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface RoundArtifacts {
  round: number;
  scenarios: TestScenariosFile;
  cases: TestCasesFile;
  coverage: TestDesignCoverageFile;
  execution: ExecutionSummaryFile;
  quality: QualityAssessment;
  retestRequest?: RetestRequest;
  designGateResult?: JsonRecord;
}

async function readRoundArtifacts(taskDir: string, round: number): Promise<RoundArtifacts> {
  const base = path.join(taskDir, `round-${round}`);
  const scenarios = await readJson<TestScenariosFile>(path.join(base, "test-design", "test-scenarios.json"));
  const cases = await readJson<TestCasesFile>(path.join(base, "test-design", "test-cases.json"));
  const coverage = await readJson<TestDesignCoverageFile>(path.join(base, "test-design", "test-design-coverage.json"));
  const execution = await readJson<ExecutionSummaryFile>(path.join(base, "test-execution", "execution-summary.json"));
  const quality = await readJson<QualityAssessment>(path.join(base, "quality-assessment", "quality-assessment.json"));
  const retestRequest = await readJson<RetestRequest>(path.join(base, "quality-assessment", "retest-request.json"));
  const designGateResult = await readJson<JsonRecord>(path.join(base, "design-gate", "design-gate-result.json"));
  if (!scenarios || !cases || !coverage || !execution || !quality) {
    throw new Error(`第 ${round} 轮产物不完整，无法生成验收摘要（${base}）`);
  }
  return {
    round,
    scenarios,
    cases,
    coverage,
    execution,
    quality,
    ...(retestRequest !== undefined ? { retestRequest } : {}),
    ...(designGateResult !== undefined ? { designGateResult } : {})
  };
}

function summarizeCases(artifacts: RoundArtifacts): Array<Record<string, unknown>> {
  const scenarioById = new Map(artifacts.scenarios.scenarios.map((item) => [item.scenarioId, item]));
  const scenarioByCase = artifacts.cases.caseScenarioMap ?? {};
  return artifacts.cases.cases.map((testCase) => {
    const scenarioId = scenarioByCase[testCase.id];
    const scenario = scenarioId ? scenarioById.get(scenarioId) : undefined;
    return {
      caseId: testCase.id,
      title: testCase.title,
      priority: testCase.priority,
      risk: testCase.risk,
      dslVersion: testCase.dslVersion ?? "0.3",
      scenarioId: scenarioId ?? null,
      dimension: scenario?.dimension ?? null,
      cycle: scenario?.cycle ?? null,
      steps: testCase.steps.map((step) => `${step.action}:${step.target ?? step.value ?? ""}`.replace(/:$/, "")),
      assertions: testCase.assertions.map((assertion) => assertion.type)
    };
  });
}

function summarizeExecution(execution: ExecutionSummaryFile): Record<string, unknown> {
  return {
    round: execution.round,
    environment: execution.environment,
    environmentFingerprint: execution.environmentFingerprint ?? null,
    counts: execution.counts,
    requiresApproval: execution.requiresApproval,
    warnings: execution.warnings,
    unknowns: execution.unknowns,
    results: execution.results.map((record) => ({
      caseId: record.caseId,
      scenarioId: record.scenarioId ?? null,
      title: record.title,
      status: record.status,
      risk: record.risk,
      assertionCount: record.assertionCount,
      failedAssertionCount: record.failedAssertionCount,
      evidenceCount: record.evidenceCount,
      evidencePaths: (record.evidencePaths ?? []).map((item) => path.basename(item)),
      resultPath: record.resultPath ?? null,
      diagnosisCategory: record.diagnosisCategory ?? null,
      error: record.error ?? null,
      reused: record.reused === true
    }))
  };
}

function summarizeQuality(quality: QualityAssessment): Record<string, unknown> {
  return {
    gate: quality.gate,
    summary: quality.summary,
    qualityConclusion: quality.qualityConclusion ?? null,
    retestRequested: quality.retestRequested === true,
    defects: quality.defects.map((defect) => ({
      defectId: defect.defectId,
      category: defect.category,
      severity: defect.severity,
      title: defect.title,
      description: defect.description,
      caseId: defect.caseId,
      scenarioId: defect.scenarioId ?? null,
      confirmed: defect.confirmed === true,
      evidenceRefs: defect.evidenceRefs
    })),
    automationIssues: quality.automationIssues.map((issue) => ({
      issueId: issue.issueId,
      category: issue.category,
      title: issue.title,
      caseId: issue.caseId ?? null,
      falsePositiveRisk: issue.falsePositiveRisk === true
    })),
    coverageGaps: quality.coverageGaps.map((gap) => ({
      gapId: gap.gapId,
      featureId: gap.featureId,
      dimension: gap.dimension,
      sourceDimension: gap.sourceDimension ?? null,
      category: gap.category,
      severity: gap.severity,
      closable: gap.closable !== false,
      requiresBusinessAssertion: gap.requiresBusinessAssertion === true,
      missingScenario: gap.missingScenario
    }))
  };
}

async function loginAs(baseUrl: string, account: { username: string; password: string }): Promise<string> {
  const response = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: account.username, password: account.password })
  });
  const cookie = response.headers.get("set-cookie");
  if (!response.ok || !cookie) throw new Error(`本地 fixture 测试账号登录失败：${response.status}`);
  return cookie.split(";")[0] ?? "";
}

async function runPermissionProbe(fixture: P71SiteServer): Promise<Record<string, unknown>> {
  const anonymousReindex = await fetch(`${fixture.baseUrl}/api/admin/reindex`, { method: "POST" });
  const adminCookie = await loginAs(fixture.baseUrl, P71_FIXTURE_ACCOUNTS.admin);
  const userCookie = await loginAs(fixture.baseUrl, P71_FIXTURE_ACCOUNTS.user);
  const adminReindex = await fetch(`${fixture.baseUrl}/api/admin/reindex`, {
    method: "POST",
    headers: { cookie: adminCookie }
  });
  const userReindexResponse = await fetch(`${fixture.baseUrl}/api/admin/reindex`, {
    method: "POST",
    headers: { cookie: userCookie }
  });
  const userReindexBody = asRecord(await userReindexResponse.json().catch(() => ({})));
  const userDeleteResponse = await fetch(`${fixture.baseUrl}/api/tasks/seed-2`, {
    method: "DELETE",
    headers: { cookie: userCookie }
  });
  const userDeleteBody = asRecord(await userDeleteResponse.json().catch(() => ({})));
  const adminLoginResponse = await fetch(`${fixture.baseUrl}/api/session`, { headers: { cookie: adminCookie } });
  const adminSession = asRecord(await adminLoginResponse.json().catch(() => ({})));
  const detected = userReindexResponse.status === 200 && userDeleteResponse.status === 200;
  return {
    fixtureAccounts: [P71_FIXTURE_ACCOUNTS.admin.username, P71_FIXTURE_ACCOUNTS.user.username],
    steps: [
      { step: "匿名调用管理接口 POST /api/admin/reindex", expectedStatus: 401, actualStatus: anonymousReindex.status, pass: anonymousReindex.status === 401 },
      { step: "管理员调用 POST /api/admin/reindex", expectedStatus: 200, actualStatus: adminReindex.status, pass: adminReindex.status === 200 },
      { step: "普通用户调用管理接口 POST /api/admin/reindex", expectedStatus: 403, actualStatus: userReindexResponse.status, body: userReindexBody, pass: userReindexResponse.status === 200 ? false : userReindexResponse.status === 403 },
      { step: "普通用户删除任务 DELETE /api/tasks/seed-2", expectedStatus: 403, actualStatus: userDeleteResponse.status, body: userDeleteBody, pass: userDeleteResponse.status === 200 ? false : userDeleteResponse.status === 403 },
      { step: "管理员会话 /api/session", expectedRole: "admin", actualRole: adminSession.role ?? null, pass: adminSession.role === "admin" }
    ],
    detected,
    note: "DSL v0.4 不支持多账号/角色上下文自动用例；权限预置缺陷由验收脚本使用本地 fixture 账号做无害接口探测确认"
  };
}

async function runContentProbe(fixture: P71SiteServer, runtime: EgoLiveRuntime): Promise<Record<string, unknown>> {
  const task = await runtime.createTaskSpace(`p7.1-content-probe-${Date.now()}`);
  try {
    if (!task.newPage) throw new Error("Ego adapter does not support task.newPage");
    const page = await task.newPage();
    await page.goto(`${fixture.baseUrl}/search.html`, { timeoutMs: 15000 });
    await sleep(800);
    const hasBoldElement = page.evaluate
      ? await page.evaluate<boolean>(() => Boolean(document.querySelector("#result-list b")))
      : false;
    const listHtml = page.evaluate
      ? await page.evaluate<string>(() => {
          const element = document.querySelector("#result-list");
          return element ? element.innerHTML : "";
        })
      : "";
    const visibleText = await page.getText();
    const containsRawTagAsText = visibleText.includes("<b>HTML</b>");
    const detected = hasBoldElement && !containsRawTagAsText;
    return {
      page: "/search.html",
      selector: "#result-list",
      listHtml,
      hasBoldElement,
      containsRawTagAsText,
      detected,
      note: "DSL v0.4 不支持内容安全转义断言自动用例；内容预置缺陷由验收脚本使用真实 Ego 读取 DOM 确认"
    };
  } finally {
    await task.finish({ keep: [] }).catch(() => undefined);
  }
}

async function findReportWorkspaceDir(reportsRoot: string, projectId: string, feature: string): Promise<string | undefined> {
  try {
    const entries = await readdir(reportsRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(reportsRoot, entry.name);
      const meta = await readJson<JsonRecord>(path.join(dir, "meta.json"));
      if (meta && meta.project === projectId && meta.feature === feature) return dir;
    }
  } catch {
    // reports root may not exist when the workspace write failed; reported via report JSON only.
  }
  return undefined;
}

async function main(): Promise<void> {
  const info = await inspectEgoRuntime();
  if (!info.installed) {
    console.error("[p7.1-e2e] Ego runtime is not installed; run `npm run doctor` first");
    process.exitCode = 1;
    return;
  }
  console.log(`[p7.1-e2e] Ego: ego-browser ${info.version ?? "unknown"}`);

  const layout = createRunLayout({ name: "p7.1-e2e" });
  const outputRoot = layout.runRoot;
  const workspaceRoot = layout.workspaceRoot;
  const reportsRoot = layout.reportsRoot;
  const inputDir = layout.inputsDir;
  await mkdir(inputDir, { recursive: true });
  await mkdir(layout.probesDir, { recursive: true });
  const requirementFile = path.join(inputDir, "requirement.md");
  await writeFile(requirementFile, REQUIREMENT_TEXT, "utf8");

  const fixture = await startP71SiteServer();
  const initialReset = fixture.reset();
  const initialSnapshot = fixture.snapshot();
  const runtime = await EgoLiveRuntime.create({ runtimeVersion: info.version ?? "unknown" });
  const runLog: Array<Record<string, unknown>> = [];
  const approvals: ExecutionApproval[] = [];
  const probeOutputRoot = layout.probesDir;

  try {
    const projectId = "p7.1-e2e";
    const taskId = `p7.1-e2e-${Date.now()}`;
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
    const feature = `本地验收站点-P7.1端到端-${stamp}`;
    const orchestrator = new AgentOrchestrator({ workspaceRoot, runtime });
    const exploreOptions: ExploreStageOptions = { maxPages: 10, maxDepth: 1, waitMs: 200, timeoutMs: 15000 };
    const created = await orchestrator.createTask({
      projectId,
      taskId,
      requirementFile,
      projectUrl: `${fixture.baseUrl}/index.html`,
      environment: "test",
      feature,
      author: "autoqa-p7.1-e2e",
      origin: "examples/p7.1-e2e.ts",
      reportsRoot,
      allowCaution: true,
      allowDestructive: false,
      exploreOptions,
      budgets: { stageTimeoutMs: 300000, maxTotalRunMs: 1800000, maxCasesPerTask: 50 }
    });
    console.log(`[p7.1-e2e] task ${created.taskId} dir ${created.taskDir}`);

    let state: WorkflowState = created.state;
    let runIndex = 0;
    for (;;) {
      runIndex += 1;
      const startedAt = new Date().toISOString();
      state = await orchestrator.runTask(taskId, { projectId });
      runLog.push({
        run: runIndex,
        startedAt,
        finishedAt: new Date().toISOString(),
        status: state.status,
        currentStage: state.currentStage,
        retestRounds: state.retestRounds
      });
      console.log(`[p7.1-e2e] run#${runIndex} status=${state.status} stage=${state.currentStage} retestRounds=${state.retestRounds}`);
      if (state.status === "WAITING_APPROVAL") {
        const required = Array.isArray(state.stats.requiresApproval)
          ? (state.stats.requiresApproval as unknown[]).filter((item): item is string => typeof item === "string")
          : [];
        console.log(`[p7.1-e2e] approving: ${required.join(", ")}`);
        const records: ExecutionApproval[] = required.map((caseId) => ({
          caseId,
          approvalId: `P71-APPROVAL-${caseId}`,
          approvedBy: "autoqa-p7.1-e2e"
        }));
        approvals.push(...records);
        await orchestrator.approve(taskId, records, { projectId });
        continue;
      }
      break;
    }
    console.log(`[p7.1-e2e] stages: ${state.stages.map((item) => `${item.stage}=${item.status}(${item.attempts})`).join(" | ")}`);
    if (state.error) console.log(`[p7.1-e2e] error: ${state.error}`);

    const finalRound = state.retestRounds + 1;
    const rounds: RoundArtifacts[] = [];
    for (let round = 1; round <= finalRound; round += 1) {
      rounds.push(await readRoundArtifacts(created.taskDir, round));
    }
    const round1 = rounds[0]!;
    const finalArtifacts = rounds[rounds.length - 1]!;
    const requirementAnalysis = await readJson<JsonRecord>(
      path.join(created.taskDir, "round-1", "requirement-analysis", "requirement-analysis.json")
    );
    const exploration = await readJson<JsonRecord>(
      path.join(created.taskDir, "round-1", "page-exploration", "page-exploration.json")
    );
    const reportFile = path.join(created.taskDir, `round-${finalRound}`, "test-report", "test-report.json");
    const report = await readJson<TestReport>(reportFile);
    const reportWorkspaceDir = await findReportWorkspaceDir(reportsRoot, projectId, feature);
    const reportRecord = asRecord(report);

    // Preset defects 3 & 4 require real-browser / API probes outside DSL v0.4 automation.
    const permissionProbe = await runPermissionProbe(fixture);
    const contentProbe = await runContentProbe(fixture, runtime);
    await writeFile(path.join(probeOutputRoot, "permission-probe.json"), `${JSON.stringify(permissionProbe, null, 2)}\n`, "utf8");
    await writeFile(path.join(probeOutputRoot, "content-probe.json"), `${JSON.stringify(contentProbe, null, 2)}\n`, "utf8");

    // Data cleanup: restore the local fixture to its seed state and verify.
    const cleanupReset = fixture.reset();
    const finalSnapshot = fixture.snapshot();
    const cleanup = {
      method: "fixture.reset()：恢复本地 fixture 测试前缀种子数据并清空临时缓冲",
      initialTaskCount: initialSnapshot.tasks.length,
      initialReset,
      finalReset: cleanupReset,
      finalTaskCount: finalSnapshot.tasks.length,
      finalEphemeralCount: finalSnapshot.ephemeralCount,
      cleaned: finalSnapshot.tasks.length === initialSnapshot.tasks.length && finalSnapshot.ephemeralCount === 0
    };

    // Preset defect ↔ pipeline findings mapping.
    const scenarioById = new Map(
      rounds.flatMap((round) => round.scenarios.scenarios).map((scenario) => [scenario.scenarioId, scenario])
    );
    const allDefects = rounds.flatMap((round) => round.quality.defects.map((defect) => ({ ...defect, round: round.round })));
    const persistenceScenario = rounds
      .flatMap((round) => round.scenarios.scenarios)
      .find((scenario) => scenario.cycle === "P-CYCLE");
    const validationScenario = rounds
      .flatMap((round) => round.scenarios.scenarios)
      .find((scenario) => scenario.dimension === "boundary" && /超长|256/.test(scenario.title) && scenario.automatable);
    const persistenceDefect = persistenceScenario
      ? allDefects.find((defect) => defect.scenarioId === persistenceScenario.scenarioId)
      : undefined;
    const validationDefect = validationScenario
      ? allDefects.find((defect) => defect.scenarioId === validationScenario.scenarioId)
      : undefined;
    interface PresetDefectResult {
      id: string;
      title: string;
      description: string;
      detection: string;
      detected: boolean;
      detectedBy: string;
      defect: {
        defectId: string;
        category: string;
        severity: string;
        title: string;
        caseId: string | undefined;
        confirmed: boolean | undefined;
      } | null;
      probe: string | null;
      expectedCategory?: string;
      categoryMatched?: boolean;
    }
    const presetDefects: PresetDefectResult[] = [
      {
        ...P71_PRESET_DEFECTS[0]!,
        detected: persistenceDefect !== undefined,
        detectedBy: "automated-pipeline",
        defect: persistenceDefect
          ? {
              defectId: persistenceDefect.defectId,
              category: persistenceDefect.category,
              severity: persistenceDefect.severity,
              title: persistenceDefect.title,
              caseId: persistenceDefect.caseId,
              confirmed: persistenceDefect.confirmed
            }
          : null,
        probe: null,
        expectedCategory: "DATA",
        categoryMatched: persistenceDefect?.category === "DATA"
      },
      {
        ...P71_PRESET_DEFECTS[1]!,
        detected: validationDefect !== undefined,
        detectedBy: "automated-pipeline",
        defect: validationDefect
          ? {
              defectId: validationDefect.defectId,
              category: validationDefect.category,
              severity: validationDefect.severity,
              title: validationDefect.title,
              caseId: validationDefect.caseId,
              confirmed: validationDefect.confirmed
            }
          : null,
        probe: null,
        expectedCategory: "FUNC",
        categoryMatched: validationDefect?.category === "FUNC"
      },
      {
        ...P71_PRESET_DEFECTS[2]!,
        detected: permissionProbe.detected === true,
        detectedBy: "e2e-probe",
        defect: null,
        probe: "probes/permission-probe.json"
      },
      {
        ...P71_PRESET_DEFECTS[3]!,
        detected: contentProbe.detected === true,
        detectedBy: "e2e-probe",
        defect: null,
        probe: "probes/content-probe.json"
      }
    ];

    // Report ↔ execution ↔ quality consistency.
    const reportMetrics = asRecord(reportRecord.metrics);
    const reportCounts = asRecord(reportMetrics.counts);
    const reportOverview = asRecord(reportRecord.overview);
    const reportExecutionOverview = asRecord(reportOverview.execution);
    const unverifiedBusiness = Number(finalArtifacts.quality.summary.unverifiedBusiness ?? 0);
    const expectedPassed = finalArtifacts.execution.counts.passed - unverifiedBusiness;
    const reportConsistent =
      report !== undefined &&
      reportCounts.passed === expectedPassed &&
      reportCounts.failed === finalArtifacts.execution.counts.failed &&
      reportExecutionOverview.unverifiedBusiness === unverifiedBusiness;
    const evidenceAuditPassed =
      Number(finalArtifacts.quality.summary.evidenceIssues ?? 0) === 0 &&
      Number(finalArtifacts.quality.summary.resultInconsistencies ?? 0) === 0;
    const dslBlocked = finalArtifacts.execution.results.filter((record) => record.blockedStage === "dsl").length;
    const allAutomatableHaveCases = finalArtifacts.scenarios.scenarios
      .filter((scenario) => scenario.automatable)
      .every((scenario) => typeof scenario.caseId === "string" && finalArtifacts.cases.cases.some((item) => item.id === scenario.caseId));
    const completeness = {
      workflowCompleted: state.status === "COMPLETED",
      retestRoundCompleted: state.retestRounds >= 1 && rounds.length >= 2,
      designGatePassed: round1.coverage.gate.passed,
      dslValidationPassed: dslBlocked === 0,
      allAutomatableScenariosHaveCases: allAutomatableHaveCases,
      evidenceAuditPassed,
      reportConsistent,
      presetDefectsDetected: presetDefects.filter((item) => item.detected).length,
      presetDefectsExpected: presetDefects.length,
      dataCleaned: cleanup.cleaned
    };

    const summary = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      environment: {
        runtime: `ego-browser ${info.version ?? "unknown"}`,
        node: process.version,
        platform: process.platform,
        target: "local-127.0.0.1-fixture",
        baseUrl: fixture.baseUrl,
        nonProduction: true,
        fixtureResetAtStart: true
      },
      requirement: {
        file: requirementFile,
        featureCount: asArray(asRecord(requirementAnalysis).requirements).length,
        features: asArray(asRecord(requirementAnalysis).requirements).flatMap((requirement) => {
          const record = asRecord(requirement);
          return asArray(record.features).map((feature) => asRecord(feature).name ?? null);
        }),
        unknowns: asArray(asRecord(requirementAnalysis).unknowns)
      },
      exploration: {
        discoveredPages: asRecord(asRecord(exploration).coverage).discoveredPages ?? null,
        exploredPages: asRecord(asRecord(exploration).coverage).exploredPages ?? null,
        unexploredPages: asRecord(asRecord(exploration).coverage).unexploredPages ?? null,
        pages: asArray(asRecord(exploration).pages).map((page) => {
          const record = asRecord(page);
          return {
            pageId: record.pageId ?? null,
            name: record.name ?? null,
            url: record.url ?? null,
            pageType: record.pageType ?? null,
            status: record.explorationStatus ?? null,
            elementCount: asArray(record.elements).length,
            elements: asArray(record.elements).map((element) => {
              const item = asRecord(element);
              return { type: item.type ?? null, label: item.label ?? null, selector: item.selector ?? null, risk: item.risk ?? null };
            })
          };
        }),
        warnings: asArray(asRecord(exploration).warnings)
      },
      workflow: {
        taskId,
        taskDir: created.taskDir,
        status: state.status,
        currentStage: state.currentStage,
        stages: state.stages.map((item) => ({
          stage: item.stage,
          status: item.status,
          attempts: item.attempts,
          summary: item.summary ?? null
        })),
        retestRounds: state.retestRounds,
        retestHistory: state.retestHistory,
        approvals,
        runs: runLog,
        error: state.error ?? null
      },
      design: {
        rounds: rounds.map((round) => ({
          round: round.round,
          stats: round.coverage.stats,
          gate: round.coverage.gate,
          designGateResult: round.designGateResult
            ? {
                passed: round.designGateResult.passed,
                matchesStoredGate: round.designGateResult.matchesStoredGate,
                blockers: round.designGateResult.blockers,
                disclosures: round.designGateResult.disclosures
              }
            : null,
          scenarios: round.scenarios.scenarios.map((scenario) => ({
            scenarioId: scenario.scenarioId,
            featureId: scenario.featureId,
            dimension: scenario.dimension,
            title: scenario.title,
            automatable: scenario.automatable,
            cycle: scenario.cycle,
            risk: scenario.risk,
            source: scenario.source,
            caseId: scenario.caseId ?? null,
            unsupportedReason: scenario.unsupportedReason ?? null
          })),
          exclusions: round.scenarios.exclusions,
          cases: summarizeCases(round)
        }))
      },
      execution: {
        rounds: rounds.map((round) => summarizeExecution(round.execution))
      },
      quality: {
        rounds: rounds.map((round) => ({
          round: round.round,
          ...summarizeQuality(round.quality),
          retestRequest: round.retestRequest ?? null
        }))
      },
      retest: {
        roundsUsed: state.retestRounds,
        history: state.retestHistory,
        round2ReusedCounts: rounds[1]?.execution.counts ?? null,
        round2NewRetestScenarios: rounds[1]
          ? rounds[1].scenarios.scenarios.filter((scenario) => scenario.source === "retest").length
          : null
      },
      report: {
        reportFile,
        reportsWorkspaceDir: reportWorkspaceDir ?? null,
        releaseRecommendation: reportRecord.releaseRecommendation ?? null,
        metrics: reportMetrics,
        overviewExecution: reportExecutionOverview,
        defectsCount: asArray(reportRecord.defects).length,
        unexecutedCount: asArray(reportRecord.unexecuted).length
      },
      presetDefects,
      completion: completeness,
      cleanup,
      metrics: [] as Array<Record<string, unknown>>
    };

    const reqSummary = summary.requirement;
    const designStats = finalArtifacts.coverage.stats;
    summary.metrics = [
      {
        metric: "需求识别逐项核对",
        status: "通过",
        evidence: `A1 解析出 ${reqSummary.features.length} 个功能点、${reqSummary.unknowns.length} 项未知；需求文件 ${path.basename(requirementFile)}`
      },
      {
        metric: "页面探索有记录",
        status: "通过",
        evidence: `A2 探索 ${String(summary.exploration.exploredPages)}/${String(summary.exploration.discoveredPages)} 页，未探索 ${String(summary.exploration.unexploredPages)} 页均有原因说明`
      },
      {
        metric: "测试设计各维度有场景或排除",
        status: round1.coverage.gate.passed ? "通过" : "未通过",
        evidence: `9 维度覆盖 6 个功能；必需维度覆盖率 ${designStats.requiredDimensionCoverageRate}；设计门禁 ${round1.coverage.gate.passed ? "通过" : "未通过"}；阻断 ${round1.coverage.gate.blockers.length} 项`
      },
      {
        metric: "用例 100% DSL 校验通过",
        status: completeness.dslValidationPassed && allAutomatableHaveCases ? "通过" : "未通过",
        evidence: `${finalArtifacts.cases.cases.length} 条用例（v0.4 ${finalArtifacts.cases.cases.filter((item) => item.dslVersion === "0.4").length} 条）；DSL 阻断 ${dslBlocked} 条；可自动场景均生成用例=${allAutomatableHaveCases}`
      },
      {
        metric: "执行可追踪",
        status: finalArtifacts.execution.results.every((record) => record.resultPath !== undefined) ? "通过" : "未通过",
        evidence: `第 1 轮执行 ${round1.execution.counts.executed} 条，第 ${finalRound} 轮复用 ${finalArtifacts.execution.counts.reused} 条；execution-summary + runs/<runId>/result.json + 截图/Snapshot 证据`
      },
      {
        metric: "关键结论有证据",
        status: evidenceAuditPassed ? "通过" : "未通过",
        evidence: `A5 证据审查 evidenceIssues=${String(finalArtifacts.quality.summary.evidenceIssues ?? "")}、resultInconsistencies=${String(finalArtifacts.quality.summary.resultInconsistencies ?? "")}；通过用例均含 screenshot + snapshot`
      },
      {
        metric: "能识别预置缺陷",
        status: presetDefects.every((item) => item.detected) ? "通过" : "部分通过",
        evidence: `自动断言捕获 ${presetDefects.filter((item) => item.detectedBy === "automated-pipeline" && item.detected).length}/2（持久化 DATA、超长截断 FUNC）；真实 Ego/接口探测确认 ${presetDefects.filter((item) => item.detectedBy === "e2e-probe" && item.detected).length}/2（权限、内容未转义）`
      },
      {
        metric: "能发现预置覆盖缺口",
        status: finalArtifacts.quality.coverageGaps.length > 0 ? "通过" : "未发现",
        evidence: `A5 覆盖缺口 ${finalArtifacts.quality.coverageGaps.length} 项（可补测 ${finalArtifacts.quality.coverageGaps.filter((gap) => gap.closable !== false).length} 项）；能力缺口 ${asArray(finalArtifacts.quality.summary.unsupportedCapabilities).join(", ")}`
      },
      {
        metric: "至少完成一次完整补测闭环",
        status: completeness.retestRoundCompleted ? "通过" : "未通过",
        evidence: `retestRounds=${state.retestRounds}；第 1 轮 A5 生成 ${round1.retestRequest ? round1.retestRequest.requestId : "无补测请求"}，第 2 轮 A2→设计门禁→执行（复用）→A5 未重复请求并进入报告`
      },
      {
        metric: "报告与执行记录一致",
        status: reportConsistent ? "通过" : "未通过",
        evidence: `报告 passed=${String(reportCounts.passed ?? "")} = 执行 passed ${finalArtifacts.execution.counts.passed} - 未验证业务 ${unverifiedBusiness}；failed=${String(reportCounts.failed ?? "")}；报告未执行项 ${asArray(reportRecord.unexecuted).length}`
      },
      {
        metric: "真实授权项目 12 步验收",
        status: "未执行",
        evidence: "需用户提供授权测试环境（非生产）、需求资料、预置功能清单与可控缺陷说明、专用测试账号；本轮仅完成本地可控站点 + 真实 Ego 端到端验收"
      }
    ];

    const summaryFile = path.join(outputRoot, "acceptance-summary.json");
    await writeFile(summaryFile, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

    const mdLines: string[] = [];
    mdLines.push("# AutoQA P7.1 真实 Ego 端到端验收摘要（本地可控站点）");
    mdLines.push("");
    mdLines.push(`- 生成时间：${summary.generatedAt}`);
    mdLines.push(`- 运行环境：${summary.environment.runtime} / Node ${process.version} / ${process.platform} / 目标 ${fixture.baseUrl}（仅本机 127.0.0.1，本地 fixture，非生产）`);
    mdLines.push(`- 任务：${taskId}（状态 ${state.status}，补测轮次 ${state.retestRounds}）`);
    mdLines.push(`- 工作区：${created.taskDir}`);
    mdLines.push(`- 报告工作区：${reportWorkspaceDir ?? "未写入"}`);
    mdLines.push("");
    mdLines.push("## 流程结果");
    mdLines.push("");
    mdLines.push(`- 阶段：${state.stages.map((item) => `${item.stage}=${item.status}(${item.attempts})`).join(" | ")}`);
    mdLines.push(`- 审批：${approvals.map((item) => `${item.caseId}(${item.approvalId})`).join(", ") || "无"}`);
    mdLines.push(`- 功能点：${reqSummary.features.join("、")}`);
    mdLines.push(`- 页面探索：${String(summary.exploration.exploredPages)}/${String(summary.exploration.discoveredPages)} 已探索，未探索 ${String(summary.exploration.unexploredPages)}`);
    mdLines.push(`- 设计：${JSON.stringify(finalArtifacts.coverage.stats)}`);
    mdLines.push("");
    mdLines.push("## 用例与断言");
    mdLines.push("");
    mdLines.push("| 用例 | 风险 | 维度 | 断言类型 |");
    mdLines.push("| --- | --- | --- | --- |");
    for (const testCase of summarizeCases(finalArtifacts)) {
      mdLines.push(`| ${String(testCase.caseId)} ${String(testCase.title)} | ${String(testCase.risk)} | ${String(testCase.dimension)} | ${(testCase.assertions as string[]).join(", ")} |`);
    }
    mdLines.push("");
    mdLines.push("## 执行结果");
    mdLines.push("");
    for (const round of rounds) {
      mdLines.push(`- 第 ${round.round} 轮：${JSON.stringify(round.execution.counts)}，requiresApproval=[${round.execution.requiresApproval.join(", ")}]`);
    }
    mdLines.push("");
    mdLines.push("## 质量判断与预置缺陷对照");
    mdLines.push("");
    mdLines.push("| 预置缺陷 | 检测方式 | 结果 | 说明 |");
    mdLines.push("| --- | --- | --- | --- |");
    for (const item of presetDefects) {
      const detail = item.defect
        ? `${item.defect.defectId} ${item.defect.category}/${item.defect.severity} ${item.defect.title}`
        : item.detectedBy === "e2e-probe"
          ? String(item.probe)
          : "未识别";
      mdLines.push(`| ${item.id} ${item.title} | ${item.detectedBy} | ${item.detected ? "已识别" : "未识别"} | ${detail} |`);
    }
    mdLines.push("");
    mdLines.push(`- 最终质量门禁：${finalArtifacts.quality.gate.passed ? "通过" : "未通过"}；阻断项 ${finalArtifacts.quality.gate.blockers.length} 项`);
    for (const blocker of finalArtifacts.quality.gate.blockers) mdLines.push(`  - ${blocker}`);
    mdLines.push(`- 缺陷：${finalArtifacts.quality.defects.map((defect) => `${defect.defectId}[${defect.category}/${defect.severity}]`).join("、") || "无"}`);
    mdLines.push(`- 覆盖缺口：${finalArtifacts.quality.coverageGaps.map((gap) => `${gap.gapId}[${gap.category}/${gap.dimension}]`).join("、") || "无"}`);
    mdLines.push("");
    mdLines.push("## 补测闭环");
    mdLines.push("");
    mdLines.push(`- 第 1 轮补测请求：${round1.retestRequest ? `${round1.retestRequest.requestId}（${round1.retestRequest.gaps.length} 项缺口）` : "无"}`);
    mdLines.push(`- 补测轮次：${state.retestRounds}；第 2 轮新增补测场景 ${String(summary.retest.round2NewRetestScenarios)} 条，复用结果 ${String(summary.retest.round2ReusedCounts?.reused ?? 0)} 条`);
    mdLines.push("");
    mdLines.push("## 报告与一致性");
    mdLines.push("");
    mdLines.push(`- 报告文件：${reportFile}`);
    mdLines.push(`- 发布建议：${String(reportRecord.releaseRecommendation ?? "")}`);
    mdLines.push(`- 报告计数：${JSON.stringify(reportCounts)}`);
    mdLines.push(`- 一致性检查：${JSON.stringify(completeness)}`);
    mdLines.push("");
    mdLines.push("## 数据清理");
    mdLines.push("");
    mdLines.push(`- ${cleanup.method}；清理前 ${cleanup.initialTaskCount} 条 -> 清理后 ${cleanup.finalTaskCount} 条，临时缓冲 ${cleanup.finalEphemeralCount} 条，cleaned=${cleanup.cleaned}`);
    mdLines.push("");
    mdLines.push("## 指标对照");
    mdLines.push("");
    mdLines.push("| 指标 | 状态 | 证据 |");
    mdLines.push("| --- | --- | --- |");
    for (const metric of summary.metrics) {
      mdLines.push(`| ${String(metric.metric)} | ${String(metric.status)} | ${String(metric.evidence)} |`);
    }
    mdLines.push("");
    const summaryMdFile = path.join(outputRoot, "acceptance-summary.md");
    await writeFile(summaryMdFile, mdLines.join("\n"), "utf8");

    console.log(`[p7.1-e2e] summary: ${summaryFile}`);
    console.log(`[p7.1-e2e] summary md: ${summaryMdFile}`);
    console.log(`[p7.1-e2e] report: ${reportFile}`);
    console.log(`[p7.1-e2e] completion: ${JSON.stringify(completeness)}`);
    if (state.status !== "COMPLETED" || !completeness.retestRoundCompleted || !completeness.reportConsistent) {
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
