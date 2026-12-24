import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { createAIProviderFromEnv } from "../ai/provider.js";
import type { AIProvider } from "../ai/types.js";
import { EgoLiveRuntime } from "../ego/live-adapter.js";
import { AgentOrchestrator, OrchestratorError } from "../orchestrator/index.js";
import { DEFAULT_TEST_AI_WORKSPACE } from "../reporting/run-layout.js";
import type {
  CreateTaskOptions,
  StageName,
  WorkflowBudgets,
  WorkflowState
} from "../orchestrator/index.js";

export const TEST_AI_USAGE = `AutoQA P7 六阶段智能体协作（test-ai）

Usage:
  autoqa test-ai init --project <id> (--requirement <file> | --text <file>) [options]
  autoqa test-ai run --task <taskId> [options]
  autoqa test-ai stage <STAGE> --task <taskId> [options]
  autoqa test-ai status --task <taskId> [options]
  autoqa test-ai approve --task <taskId> (--all | --approval <caseId:approvalId[:approvedBy]>) [options]
  autoqa test-ai cancel --task <taskId> [--reason <text>] [options]
  autoqa test-ai report --task <taskId> [options]

Stages (staged mode, run in order):
  REQUIREMENT_ANALYSIS -> PAGE_EXPLORATION -> TEST_DESIGN -> DESIGN_GATE
  -> TEST_EXECUTION -> QUALITY_ASSESSMENT -> TEST_REPORT

Common options:
  --workspace <dir>          Task workspace root (default reports/_runs/test-ai; ignored by git)
  --project <id>             Project id (data isolation; required for init)
  --task <id>                Task id (init: optional deterministic id; run/stage/status: required)
  --ai <none|mock|openai-compatible|openai>  AI provider mode (default: env AUTOQA_AI_PROVIDER or none)
  --ai-model <model>         Override AUTOQA_AI_MODEL
  --ai-base-url <url>        Override AUTOQA_AI_BASE_URL
  --json                     Print workflow state as JSON
  --resume                   Re-attempt the current stage after FAILED/BLOCKED/NEEDS_INPUT/CANCELLED
  --report-approval <caseId:approvalId[:approvedBy]>  Approve once and continue (repeatable, with --resume)

init options:
  --requirement <file>       Requirement document (.md/.markdown/.txt/.json)
  --text <file>              Read UTF-8 requirement text from a file as requirementText
  --url <url>                System URL to explore with Ego (test environment only)
  --feature-map <file>       Reuse an existing Explorer feature-map.json (project must match)
  --env <label>              Environment label stored in generated cases (default test)
  --base-url <url>           Base URL for relative goto steps
  --feature <name>           Feature name used for the report round directory
  --author <name> --origin <name>  Report metadata
  --reports-root <dir>       Also write a tester-bak compatible reports/{date}-{feature}-第{N}轮 workspace
  --max-rounds <n>           maxRetestRounds (default from knowledge: 3)
  --max-cases <n>            maxCasesPerTask (default 50)
  --ai-max-calls <n>         maxAICalls (default 20)
  --stage-timeout-ms <n>     Stage timeout budget (default 120000)
  --max-total-ms <n>         Whole-workflow time budget (default 900000)
  --max-stage-retries <n>    Automatic retries per failed stage (default 1)
  --allow-caution            Project opt-in for caution-risk cases (still requires per-case approval id)
  --allow-destructive        Project opt-in for destructive-risk cases (never automatic; requires approval id)
  --approval <caseId:approvalId[:approvedBy]>  Pre-record an approval (repeatable)
  --upload-fixture <file>    Harmless upload fixture file for upload scenarios (repeatable, authorized test env only)
  --ignore-https-errors      Ignore TLS certificate errors of the test environment
  --dry-run                  TEST_EXECUTION validates DSL/permissions without launching Ego
  --explore-max-pages <n> --explore-max-depth <n>  Explorer limits

approve options:
  --all                      Approve every case currently listed as requiresApproval
  --approval <caseId:approvalId[:approvedBy]>  Explicit approval records (repeatable)
  --continue                 Run the task immediately after recording approvals

Exit codes:
  0 completed / command ok    2 FAILED or BLOCKED     3 WAITING_APPROVAL
  4 NEEDS_INPUT               5 CANCELLED             1 config / usage error

AI configuration (environment, never hardcoded):
  AUTOQA_AI_PROVIDER=none|mock|openai-compatible
  AUTOQA_AI_API_KEY, AUTOQA_AI_MODEL, AUTOQA_AI_BASE_URL, AUTOQA_AI_TIMEOUT_MS, AUTOQA_AI_MAX_RETRIES
`;

const COMMON_OPTIONS = {
  workspace: { type: "string" },
  project: { type: "string" },
  task: { type: "string" },
  ai: { type: "string" },
  "ai-model": { type: "string" },
  "ai-base-url": { type: "string" },
  json: { type: "boolean" }
} as const;

const RUN_OPTIONS = {
  ...COMMON_OPTIONS,
  resume: { type: "boolean" },
  "report-approval": { type: "string", multiple: true }
} as const;

const INIT_OPTIONS = {
  ...COMMON_OPTIONS,
  requirement: { type: "string" },
  text: { type: "string" },
  url: { type: "string" },
  "feature-map": { type: "string" },
  env: { type: "string" },
  "base-url": { type: "string" },
  feature: { type: "string" },
  author: { type: "string" },
  origin: { type: "string" },
  "reports-root": { type: "string" },
  "max-rounds": { type: "string" },
  "max-cases": { type: "string" },
  "ai-max-calls": { type: "string" },
  "stage-timeout-ms": { type: "string" },
  "max-total-ms": { type: "string" },
  "max-stage-retries": { type: "string" },
  "allow-caution": { type: "boolean" },
  "allow-destructive": { type: "boolean" },
  approval: { type: "string", multiple: true },
  "upload-fixture": { type: "string", multiple: true },
  "ignore-https-errors": { type: "boolean" },
  "dry-run": { type: "boolean" },
  "explore-max-pages": { type: "string" },
  "explore-max-depth": { type: "string" }
} as const;

const APPROVE_OPTIONS = {
  ...COMMON_OPTIONS,
  all: { type: "boolean" },
  approval: { type: "string", multiple: true },
  continue: { type: "boolean" }
} as const;

type ParsedValues = Record<string, string | boolean | string[] | undefined>;

interface ApprovalInput {
  caseId: string;
  approvalId: string;
  approvedBy?: string;
}

function parseApproval(raw: string): ApprovalInput {
  const parts = raw.split(":");
  const caseId = (parts[0] ?? "").trim();
  const approvalId = (parts[1] ?? "").trim();
  const approvedBy = parts.length > 2 ? parts.slice(2).join(":").trim() : "";
  if (!caseId || !approvalId) {
    throw new OrchestratorError("OPTION_INVALID", `--approval 格式应为 caseId:approvalId[:approvedBy]，收到 "${raw}"`);
  }
  return { caseId, approvalId, ...(approvedBy ? { approvedBy } : {}) };
}

function parseIntegerOption(values: ParsedValues, key: string): number | undefined {
  const raw = values[key];
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new OrchestratorError("OPTION_INVALID", `--${key} 需要非负整数`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || Math.floor(value) !== value) {
    throw new OrchestratorError("OPTION_INVALID", `--${key} 需要非负整数，收到 "${raw}"`);
  }
  return value;
}

function parseStringList(raw: unknown): string[] {
  if (typeof raw === "string") return raw.trim().length > 0 ? [raw] : [];
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return [];
}

function buildBudgetOverrides(values: ParsedValues): Partial<WorkflowBudgets> | undefined {
  const budgets: Partial<WorkflowBudgets> = {};
  const map: Array<[string, keyof WorkflowBudgets]> = [
    ["max-rounds", "maxRetestRounds"],
    ["max-cases", "maxCasesPerTask"],
    ["ai-max-calls", "maxAICalls"],
    ["stage-timeout-ms", "stageTimeoutMs"],
    ["max-total-ms", "maxTotalRunMs"],
    ["max-stage-retries", "maxStageRetries"]
  ];
  for (const [flag, field] of map) {
    const value = parseIntegerOption(values, flag);
    if (value !== undefined) budgets[field] = value;
  }
  return Object.keys(budgets).length > 0 ? budgets : undefined;
}

function buildProvider(values: ParsedValues): AIProvider | undefined {
  const env: Record<string, string | undefined> = { ...process.env };
  if (typeof values.ai === "string") env.AUTOQA_AI_PROVIDER = values.ai;
  if (typeof values["ai-model"] === "string") env.AUTOQA_AI_MODEL = values["ai-model"];
  if (typeof values["ai-base-url"] === "string") env.AUTOQA_AI_BASE_URL = values["ai-base-url"];
  const mode = (env.AUTOQA_AI_PROVIDER ?? "none").trim().toLowerCase();
  return createAIProviderFromEnv({
    env,
    ...(mode === "mock" ? { mockResponder: () => ({ content: "{}", model: "mock" }) } : {})
  });
}

function buildOrchestrator(values: ParsedValues): { orchestrator: AgentOrchestrator; workspaceRoot: string } {
  const workspaceRoot = path.resolve(typeof values.workspace === "string" ? values.workspace : DEFAULT_TEST_AI_WORKSPACE);
  const provider = buildProvider(values);
  const orchestrator = new AgentOrchestrator({
    workspaceRoot,
    ...(provider !== undefined ? { aiProvider: provider } : {}),
    runtimeFactory: async () => EgoLiveRuntime.create()
  });
  return { orchestrator, workspaceRoot };
}

function requireTaskId(values: ParsedValues): string {
  const taskId = typeof values.task === "string" ? values.task.trim() : "";
  if (!taskId) throw new OrchestratorError("OPTION_INVALID", "需要 --task <taskId>");
  return taskId;
}

function projectOf(values: ParsedValues): string | undefined {
  return typeof values.project === "string" && values.project.trim().length > 0 ? values.project.trim() : undefined;
}

function exitCodeForStatus(state: WorkflowState): number {
  switch (state.status) {
    case "COMPLETED":
    case "RUNNING":
    case "CREATED":
    case "RETEST_REQUIRED":
      return 0;
    case "WAITING_APPROVAL":
      return 3;
    case "NEEDS_INPUT":
      return 4;
    case "BLOCKED":
    case "FAILED":
      return 2;
    case "CANCELLED":
      return 5;
    default:
      return 0;
  }
}

function printState(state: WorkflowState, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(state, null, 2));
    return;
  }
  console.log(`Task: ${state.taskId}  Project: ${state.projectId}`);
  console.log(`Status: ${state.status}  CurrentStage: ${state.currentStage}  RetestRounds: ${state.retestRounds}`);
  if (state.artifactsDir) console.log(`Workspace: ${state.artifactsDir}`);
  console.log("Stages:");
  for (const stage of state.stages) {
    const timing = [stage.startedAt, stage.finishedAt].filter(Boolean).join(" -> ");
    console.log(
      `  - [${stage.status}] ${stage.stage} attempts=${stage.attempts}${timing ? ` (${timing})` : ""}${
        stage.summary ? `: ${stage.summary}` : ""
      }`
    );
    if (stage.artifacts.length > 0) console.log(`      artifacts: ${stage.artifacts.join(", ")}`);
    if (stage.error) console.log(`      error: ${stage.error}`);
  }
  if (state.error) console.log(`Error: ${state.error}`);
  const requiresApproval = state.stats.requiresApproval;
  if (Array.isArray(requiresApproval) && requiresApproval.length > 0) {
    console.log(`Requires approval: ${requiresApproval.join(", ")}`);
  }
  if (state.status === "WAITING_APPROVAL") {
    console.log(`Next: autoqa test-ai approve --task ${state.taskId} --all --continue`);
  } else if (state.status === "FAILED" || state.status === "BLOCKED" || state.status === "NEEDS_INPUT" || state.status === "CANCELLED") {
    console.log(`Next: autoqa test-ai run --task ${state.taskId} --resume`);
  }
}

function printError(cause: unknown): void {
  if (cause instanceof OrchestratorError) {
    console.error(`[${cause.code}] ${cause.message}`);
  } else {
    console.error(cause instanceof Error ? cause.message : String(cause));
  }
  process.exitCode = 1;
}

function parseOrExit<T extends Record<string, unknown>>(
  args: string[],
  options: T
): { values: ParsedValues; positionals: string[] } | undefined {
  try {
    const parsed = parseArgs({ args, options: options as never, allowPositionals: true, strict: true });
    return { values: parsed.values as ParsedValues, positionals: parsed.positionals };
  } catch (cause) {
    console.error(`参数错误：${cause instanceof Error ? cause.message : String(cause)}\n`);
    console.error(TEST_AI_USAGE);
    process.exitCode = 1;
    return undefined;
  }
}

async function initCommand(args: string[]): Promise<void> {
  const parsed = parseOrExit(args, INIT_OPTIONS);
  if (!parsed) return;
  try {
    const { values, positionals } = parsed;
    if (positionals.length > 0) throw new OrchestratorError("OPTION_INVALID", `init 不接受位置参数：${positionals.join(" ")}`);
    const projectId = projectOf(values);
    if (!projectId) throw new OrchestratorError("OPTION_INVALID", "init 需要 --project <id>");
    const requirementFile = typeof values.requirement === "string" ? values.requirement : undefined;
    const textFile = typeof values.text === "string" ? values.text : undefined;
    if (!requirementFile && !textFile) {
      throw new OrchestratorError("OPTION_INVALID", "init 需要 --requirement <file> 或 --text <file>");
    }
    const requirementText = textFile ? await readFile(path.resolve(textFile), "utf8") : undefined;
    const budgets = buildBudgetOverrides(values);
    const approvals = parseStringList(values.approval).map(parseApproval);
    const uploadFixtures = parseStringList(values["upload-fixture"]).map((file) => path.resolve(file));
    const exploreMaxPages = parseIntegerOption(values, "explore-max-pages");
    const exploreMaxDepth = parseIntegerOption(values, "explore-max-depth");
    const exploreOptions = {
      ...(exploreMaxPages !== undefined ? { maxPages: exploreMaxPages } : {}),
      ...(exploreMaxDepth !== undefined ? { maxDepth: exploreMaxDepth } : {})
    };
    const options: CreateTaskOptions = {
      projectId,
      ...(typeof values.task === "string" && values.task.trim() ? { taskId: values.task.trim() } : {}),
      ...(requirementFile !== undefined ? { requirementFile: path.resolve(requirementFile) } : {}),
      ...(requirementText !== undefined ? { requirementText } : {}),
      ...(typeof values.url === "string" ? { projectUrl: values.url } : {}),
      ...(typeof values["feature-map"] === "string" ? { featureMapFile: path.resolve(values["feature-map"]) } : {}),
      ...(typeof values.env === "string" ? { environment: values.env } : {}),
      ...(typeof values["base-url"] === "string" ? { baseUrl: values["base-url"] } : {}),
      ...(typeof values.feature === "string" ? { feature: values.feature } : {}),
      ...(typeof values.author === "string" ? { author: values.author } : {}),
      ...(typeof values.origin === "string" ? { origin: values.origin } : {}),
      ...(typeof values["reports-root"] === "string" ? { reportsRoot: path.resolve(values["reports-root"]) } : {}),
      ...(budgets !== undefined ? { budgets } : {}),
      ...(values["allow-caution"] === true ? { allowCaution: true } : {}),
      ...(values["allow-destructive"] === true ? { allowDestructive: true } : {}),
      ...(approvals.length > 0 ? { approvals } : {}),
      ...(uploadFixtures.length > 0 ? { uploadFixturePaths: uploadFixtures } : {}),
      ...(values["ignore-https-errors"] === true ? { ignoreHTTPSErrors: true } : {}),
      ...(values["dry-run"] === true ? { dryRun: true } : {}),
      ...(Object.keys(exploreOptions).length > 0 ? { exploreOptions } : {})
    };
    const { orchestrator } = buildOrchestrator(values);
    const created = await orchestrator.createTask(options);
    if (values.json === true) {
      console.log(JSON.stringify(created, null, 2));
    } else {
      console.log(`${created.resumed ? "已加载已有任务（未重复创建）" : "已创建任务"}: ${created.taskId}`);
      console.log(`Project: ${created.projectId}`);
      console.log(`Workspace: ${created.taskDir}`);
      printState(created.state, false);
    }
  } catch (cause) {
    printError(cause);
  }
}

async function runCommand(args: string[], defaultResume: boolean): Promise<void> {
  const parsed = parseOrExit(args, RUN_OPTIONS);
  if (!parsed) return;
  try {
    const { values, positionals } = parsed;
    if (positionals.length > 0) throw new OrchestratorError("OPTION_INVALID", `run 不接受位置参数：${positionals.join(" ")}`);
    const taskId = requireTaskId(values);
    const projectId = projectOf(values);
    const { orchestrator } = buildOrchestrator(values);
    const approvals = parseStringList(values["report-approval"]).map(parseApproval);
    if (approvals.length > 0) {
      await orchestrator.approve(taskId, approvals, {
        ...(projectId !== undefined ? { projectId } : {})
      });
    }
    const state = await orchestrator.runTask(taskId, {
      ...(projectId !== undefined ? { projectId } : {}),
      ...(values.resume === true || defaultResume ? { resume: true } : {})
    });
    printState(state, values.json === true);
    process.exitCode = exitCodeForStatus(state);
  } catch (cause) {
    printError(cause);
  }
}

async function stageCommand(args: string[]): Promise<void> {
  const parsed = parseOrExit(args, RUN_OPTIONS);
  if (!parsed) return;
  try {
    const { values, positionals } = parsed;
    if (positionals.length !== 1) throw new OrchestratorError("OPTION_INVALID", "stage 需要且仅需要一个阶段名，例如: test-ai stage TEST_DESIGN --task <id>");
    const stage = (positionals[0] ?? "").toUpperCase() as StageName;
    const taskId = requireTaskId(values);
    const projectId = projectOf(values);
    const { orchestrator } = buildOrchestrator(values);
    const state = await orchestrator.runStage(taskId, stage, {
      ...(projectId !== undefined ? { projectId } : {}),
      ...(values.resume === true ? { resume: true } : {})
    });
    printState(state, values.json === true);
    process.exitCode = exitCodeForStatus(state);
  } catch (cause) {
    printError(cause);
  }
}

async function statusCommand(args: string[]): Promise<void> {
  const parsed = parseOrExit(args, COMMON_OPTIONS);
  if (!parsed) return;
  try {
    const { values, positionals } = parsed;
    if (positionals.length > 0) throw new OrchestratorError("OPTION_INVALID", `status 不接受位置参数：${positionals.join(" ")}`);
    const taskId = requireTaskId(values);
    const { orchestrator } = buildOrchestrator(values);
    const state = await orchestrator.getStatus(taskId, projectOf(values));
    printState(state, values.json === true);
    process.exitCode = exitCodeForStatus(state);
  } catch (cause) {
    printError(cause);
  }
}

async function approveCommand(args: string[]): Promise<void> {
  const parsed = parseOrExit(args, APPROVE_OPTIONS);
  if (!parsed) return;
  try {
    const { values, positionals } = parsed;
    if (positionals.length > 0) throw new OrchestratorError("OPTION_INVALID", `approve 不接受位置参数：${positionals.join(" ")}`);
    const taskId = requireTaskId(values);
    const { orchestrator } = buildOrchestrator(values);
    const projectId = projectOf(values);
    let approvals = parseStringList(values.approval).map(parseApproval);
    if (values.all === true) {
      const state = await orchestrator.getStatus(taskId, projectId);
      const required = Array.isArray(state.stats.requiresApproval)
        ? (state.stats.requiresApproval as unknown[]).filter((item): item is string => typeof item === "string")
        : [];
      if (required.length === 0) throw new OrchestratorError("APPROVAL_NOT_EXPECTED", `任务 ${taskId} 当前没有待审批用例`);
      const existing = new Set(approvals.map((item) => item.caseId));
      for (const caseId of required) {
        if (!existing.has(caseId)) approvals.push({ caseId, approvalId: `APPROVAL-${caseId}` });
      }
    }
    if (approvals.length === 0) throw new OrchestratorError("OPTION_INVALID", "approve 需要 --all 或 --approval <caseId:approvalId[:approvedBy]>");
    const approvedState = await orchestrator.approve(taskId, approvals, {
      ...(projectId !== undefined ? { projectId } : {})
    });
    if (values.continue === true) {
      const state = await orchestrator.runTask(taskId, {
        ...(projectId !== undefined ? { projectId } : {}),
        resume: true
      });
      printState(state, values.json === true);
      process.exitCode = exitCodeForStatus(state);
    } else {
      printState(approvedState, values.json === true);
      process.exitCode = 0;
    }
  } catch (cause) {
    printError(cause);
  }
}

async function cancelCommand(args: string[]): Promise<void> {
  const parsed = parseOrExit(args, { ...COMMON_OPTIONS, reason: { type: "string" } } as const);
  if (!parsed) return;
  try {
    const { values } = parsed;
    const taskId = requireTaskId(values);
    const { orchestrator } = buildOrchestrator(values);
    const reason = typeof values.reason === "string" && values.reason.trim() ? values.reason.trim() : undefined;
    const projectId = projectOf(values);
    const state = await orchestrator.cancelTask(taskId, {
      ...(projectId !== undefined ? { projectId } : {}),
      ...(reason !== undefined ? { reason } : {})
    });
    printState(state, values.json === true);
    process.exitCode = 0;
  } catch (cause) {
    printError(cause);
  }
}

async function reportCommand(args: string[]): Promise<void> {
  const parsed = parseOrExit(args, COMMON_OPTIONS);
  if (!parsed) return;
  try {
    const { values } = parsed;
    const taskId = requireTaskId(values);
    const { orchestrator } = buildOrchestrator(values);
    const state = await orchestrator.getStatus(taskId, projectOf(values));
    const round = state.retestRounds + 1;
    const taskDir = state.artifactsDir ?? process.cwd();
    const reportDir = path.join(taskDir, `round-${round}`, "test-report");
    const candidates = ["test-report.json", "test-report.md", "test-report.html", "defects.md", "coverage-analysis.json", "unexecuted.json"];
    const artifacts: Array<{ name: string; path: string; exists: boolean }> = [];
    for (const name of candidates) {
      const filePath = path.join(reportDir, name);
      let exists = false;
      try {
        await readFile(filePath);
        exists = true;
      } catch {
        exists = false;
      }
      artifacts.push({ name, path: filePath, exists });
    }
    const stage = state.stages.find((item) => item.stage === "TEST_REPORT");
    const reportState = stage?.artifacts ?? [];
    if (values.json === true) {
      console.log(JSON.stringify({ taskId: state.taskId, projectId: state.projectId, status: state.status, currentStage: state.currentStage, retestRounds: state.retestRounds, reportStage: stage ?? null, artifacts }, null, 2));
    } else {
      console.log(`Task: ${state.taskId}  Status: ${state.status}  CurrentStage: ${state.currentStage}  Round: ${round}`);
      if (reportState.length === 0) {
        console.log("尚未生成测试报告。请先运行: autoqa test-ai run --task " + state.taskId);
        process.exitCode = 1;
        return;
      }
      console.log("Report artifacts:");
      for (const item of artifacts) {
        if (item.exists) console.log(`  - ${item.name}: ${item.path}`);
      }
    }
    process.exitCode = stage && stage.status === "completed" ? 0 : 1;
  } catch (cause) {
    printError(cause);
  }
}

export async function testAiCommand(rest: string[]): Promise<void> {
  const [sub, ...args] = rest;
  switch (sub) {
    case undefined:
    case "-h":
    case "--help":
    case "help":
      console.log(TEST_AI_USAGE);
      return;
    case "init":
      await initCommand(args);
      return;
    case "run":
      await runCommand(args, false);
      return;
    case "resume":
      await runCommand(args, true);
      return;
    case "stage":
      await stageCommand(args);
      return;
    case "status":
      await statusCommand(args);
      return;
    case "approve":
      await approveCommand(args);
      return;
    case "cancel":
      await cancelCommand(args);
      return;
    case "report":
      await reportCommand(args);
      return;
    default:
      console.error(`Unknown test-ai subcommand: ${sub}\n`);
      console.error(TEST_AI_USAGE);
      process.exitCode = 2;
  }
}
