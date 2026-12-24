import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { EgoPageAdapter, EgoRuntimeAdapter, EgoTaskSpaceAdapter } from "../src/ego/contracts.js";
import { AIProviderError, type AIErrorCode, type AIProvider, type AIGenerateInput, type AIGenerateResult } from "../src/ai/types.js";

export interface FakePageOptions {
  text?: string;
  currentUrl?: string;
  visible?: boolean;
  count?: number;
  /** Attribute values keyed by CSS selector then attribute name (false/null included). */
  attributes?: Record<string, Record<string, string | boolean | null>>;
  /** Initial form values keyed by CSS selector. */
  formValues?: Record<string, unknown>;
  /** Selectors treated as missing by evaluate() probes. */
  missingSelectors?: string[];
  /** Raw CDP events returned by events() on each drain (queue is cleared). */
  events?: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }>;
  /** Response bodies returned by cdp("Network.getResponseBody") keyed by requestId. */
  responseBodies?: Record<string, unknown>;
  onGoto?: (url: string, page: FakePage) => void;
  onFill?: (target: unknown, value: string, page: FakePage) => void;
  onClick?: (target: unknown, page: FakePage) => void;
  onSnapshot?: (() => Promise<string> | string) | undefined;
}

export interface FakePage extends EgoPageAdapter {
  calls: Array<Record<string, unknown>>;
  state: {
    text: string;
    url: string;
    visible: boolean;
    count: number;
    filled: Record<string, unknown>;
  };
}

function normalizeFakeSelector(target: unknown): string {
  return String(target ?? "")
    .trim()
    .replace(/^loc=css:/i, "")
    .replace(/^css:/i, "")
    .replace(/^css=/i, "")
    .trim();
}

export function createFakePage(options: FakePageOptions = {}): FakePage {
  const calls: Array<Record<string, unknown>> = [];
  const state = {
    text: options.text ?? "新增任务 任务名称 autoqa_persist dashboard",
    url: options.currentUrl ?? "http://127.0.0.1:59999/",
    visible: options.visible ?? true,
    count: options.count ?? 1,
    filled: {} as Record<string, unknown>
  };
  const eventQueue = (options.events ?? []).map((event) => ({
    method: event.method,
    ...(event.params !== undefined ? { params: event.params } : {}),
    ...(event.sessionId !== undefined ? { sessionId: event.sessionId } : {})
  }));
  const page: FakePage = {
    calls,
    state,
    async goto(url: string) {
      calls.push({ method: "goto", url });
      for (const key of Object.keys(state.filled)) delete state.filled[key];
      state.url = url;
      options.onGoto?.(url, page);
    },
    async snapshot() {
      calls.push({ method: "snapshot" });
      if (options.onSnapshot) return options.onSnapshot();
      return state.text;
    },
    async getText() {
      calls.push({ method: "getText" });
      return state.text;
    },
    async click(target: unknown) {
      calls.push({ method: "click", target });
      options.onClick?.(target, page);
    },
    async fill(target: unknown, value: string) {
      calls.push({ method: "fill", target, value });
      state.filled[normalizeFakeSelector(target)] = value;
      options.onFill?.(target, value, page);
    },
    async isVisible(target: unknown) {
      calls.push({ method: "isVisible", target });
      return state.visible;
    },
    async count() {
      calls.push({ method: "count" });
      return state.count;
    },
    async currentUrl() {
      return state.url;
    },
    async screenshot(filePath?: string) {
      calls.push({ method: "screenshot", ...(filePath !== undefined ? { filePath } : {}) });
      if (typeof filePath === "string" && filePath.length > 0) {
        await mkdir(path.dirname(filePath), { recursive: true });
        await writeFile(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      }
    },
    async maskSensitive(selectors: string[]) {
      calls.push({ method: "maskSensitive", selectors });
      return 0;
    },
    async unmaskSensitive() {
      calls.push({ method: "unmaskSensitive" });
    },
    async startMonitoring(monitoring?: { network?: boolean; console?: boolean }) {
      calls.push({ method: "startMonitoring", monitoring });
    },
    async events() {
      calls.push({ method: "events" });
      return eventQueue.splice(0, eventQueue.length);
    },
    async cdp(
      method: string,
      params: Record<string, unknown> = {},
      _options?: { timeout?: number }
    ): Promise<Record<string, unknown> | undefined> {
      calls.push({ method: "cdp", cdpMethod: method, params });
      if (method === "Network.getResponseBody") {
        const requestId = typeof params.requestId === "string" ? params.requestId : "";
        if (!options.responseBodies || !Object.prototype.hasOwnProperty.call(options.responseBodies, requestId)) {
          return undefined;
        }
        const body = options.responseBodies[requestId];
        return {
          body: typeof body === "string" ? body : JSON.stringify(body),
          base64Encoded: false
        };
      }
      return {};
    },
    async evaluate<T = unknown>(
      _script: string | ((...args: any[]) => T),
      arg?: unknown
    ): Promise<T> {
      calls.push({ method: "evaluate", arg });
      const probe = (arg ?? {}) as { selector?: string; attribute?: string };
      const selector = normalizeFakeSelector(probe.selector ?? "");
      if (typeof probe.attribute === "string") {
        if ((options.missingSelectors ?? []).includes(selector)) {
          return { found: false, value: null } as T;
        }
        const attrs = options.attributes?.[selector];
        const hasValue = attrs !== undefined && Object.prototype.hasOwnProperty.call(attrs, probe.attribute);
        return { found: true, value: hasValue ? attrs[probe.attribute] : null } as T;
      }
      if ((options.missingSelectors ?? []).includes(selector)) {
        return { found: false, kind: "missing", value: null } as T;
      }
      if (options.formValues && Object.prototype.hasOwnProperty.call(options.formValues, selector)) {
        const value = options.formValues[selector];
        const kind = Array.isArray(value) ? "select-multiple" : typeof value === "boolean" ? "checkbox" : "input";
        return { found: true, kind, value } as T;
      }
      if (Object.prototype.hasOwnProperty.call(state.filled, selector)) {
        return { found: true, kind: "input", value: state.filled[selector] } as T;
      }
      return { found: true, kind: "input", value: "" } as T;
    }
  };
  return page;
}

export function createFakeRuntime(page: EgoPageAdapter = createFakePage()): {
  runtime: EgoRuntimeAdapter;
  state: { created: number; finished: number };
} {
  const state = { created: 0, finished: 0 };
  const task: EgoTaskSpaceAdapter = {
    id: "p7-test-task-space",
    page() {
      return page;
    },
    async finish() {
      state.finished += 1;
    }
  };
  const runtime: EgoRuntimeAdapter = {
    runtimeName: "ego",
    runtimeVersion: "p7-test-double",
    async createTaskSpace() {
      state.created += 1;
      return task;
    }
  };
  return { runtime, state };
}

export async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

export const BASE_URL = "http://127.0.0.1:59999";

export const SAMPLE_REQUIREMENT = `# 任务管理

### 新增任务
规则: 任务名称不能为空
规则: 任务名称长度不超过 256 字符
角色: 管理员
流程: 打开页面 -> 填写任务名称 -> 点击新增任务

### 删除任务
规则: 删除后不可恢复
角色: 管理员
`;

export function buildFeatureMap(project: string, baseUrl = BASE_URL): Record<string, unknown> {
  return {
    schemaVersion: 1,
    generatedAt: "2026-12-24T00:00:00.000Z",
    project,
    env: "test",
    source: {
      requestedUrls: [`${baseUrl}/`],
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
        url: `${baseUrl}/`,
        route: "/",
        title: "任务管理",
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

export async function writeJson(filePath: string, value: unknown): Promise<string> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return filePath;
}

export interface ScriptedProvider extends AIProvider {
  calls: Array<AIGenerateInput>;
}

/** Deterministic provider: returns queued contents or throws queued errors. */
export function providerFrom(responses: Array<string | Error | { content: string; model?: string }>): ScriptedProvider {
  const queue = [...responses];
  const calls: Array<AIGenerateInput> = [];
  return {
    name: "scripted-test-provider",
    calls,
    async generate(input: AIGenerateInput): Promise<AIGenerateResult> {
      calls.push(input);
      const next = queue.shift();
      if (next === undefined) throw new AIProviderError("UNAVAILABLE", "no scripted response left");
      if (next instanceof Error) throw next;
      if (typeof next === "string") return { content: next, model: "scripted-model" };
      return { content: next.content, model: next.model ?? "scripted-model" };
    }
  };
}

export function alwaysFails(code: AIErrorCode = "UNAVAILABLE"): ScriptedProvider {
  return providerFrom([new AIProviderError(code, `scripted ${code}`), new AIProviderError(code, `scripted ${code}`), new AIProviderError(code, `scripted ${code}`), new AIProviderError(code, `scripted ${code}`)]);
}

import { readFile } from "node:fs/promises";
import { createAgentContext } from "../src/agents/base/agent-context.js";
import { RequirementAnalysisAgent } from "../src/agents/requirement-analysis/agent.js";
import { PageExplorationAgent } from "../src/agents/page-exploration/agent.js";
import { TestDesignAgent } from "../src/agents/test-design/agent.js";
import type { RequirementAnalysis } from "../src/agents/requirement-analysis/types.js";
import type { PageExploration } from "../src/agents/page-exploration/types.js";
import type { TestCasesFile, TestScenariosFile } from "../src/agents/test-design/types.js";

export interface DesignPipelineArtifacts {
  workspaceDir: string;
  requirementsFile: string;
  explorationFile: string;
  scenariosFile: string;
  casesFile: string;
  coverageFile: string;
  gapsFile: string;
  analysis: RequirementAnalysis;
  exploration: PageExploration;
  scenarios: TestScenariosFile;
  cases: TestCasesFile;
}

/** Runs A1 -> A2 (featureMapFile) -> A3 in an isolated workspace. */
export async function prepareDesignPipeline(
  projectId: string,
  workspaceDir: string,
  options: { requirementText?: string; maxCases?: number; designDir?: string } = {}
): Promise<DesignPipelineArtifacts> {
  const requirementFile = path.join(workspaceDir, "requirement.md");
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(requirementFile, options.requirementText ?? SAMPLE_REQUIREMENT, "utf8");
  const a1 = new RequirementAnalysisAgent();
  const a1Result = await a1.run(
    { sources: [{ filePath: requirementFile }] },
    createAgentContext({
      projectId,
      agentType: "requirement_analysis",
      stage: "REQUIREMENT_ANALYSIS",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "requirement-analysis")
    })
  );
  if (a1Result.status !== "completed") throw new Error(`prepareDesignPipeline: A1 failed (${a1Result.status})`);
  const requirementsFile = path.join(workspaceDir, "requirement-analysis", "requirement-analysis.json");
  const analysis = JSON.parse(await readFile(requirementsFile, "utf8")) as RequirementAnalysis;

  const featureMapFile = await writeJson(path.join(workspaceDir, "feature-map.json"), buildFeatureMap(projectId));
  const a2 = new PageExplorationAgent();
  const a2Result = await a2.run(
    { featureMapFile },
    createAgentContext({
      projectId,
      agentType: "page_exploration",
      stage: "PAGE_EXPLORATION",
      workspaceDir,
      artifactsDir: path.join(workspaceDir, "page-exploration")
    })
  );
  if (a2Result.status !== "completed") throw new Error(`prepareDesignPipeline: A2 failed (${a2Result.status})`);
  const explorationFile = path.join(workspaceDir, "page-exploration", "page-exploration.json");
  const exploration = JSON.parse(await readFile(explorationFile, "utf8")) as PageExploration;

  const designDir = path.join(workspaceDir, options.designDir ?? "test-design");
  const a3 = new TestDesignAgent();
  const a3Result = await a3.run(
    {
      requirementsFile,
      explorationFile,
      environment: "test",
      ...(options.maxCases !== undefined ? { maxCases: options.maxCases } : {})
    },
    createAgentContext({
      projectId,
      agentType: "test_design",
      stage: "TEST_DESIGN",
      workspaceDir,
      artifactsDir: designDir,
      ...(options.maxCases !== undefined ? { maxCases: options.maxCases } : {})
    })
  );
  if (a3Result.status !== "completed") {
    throw new Error(`prepareDesignPipeline: A3 failed (${a3Result.status}): ${a3Result.unknowns.join(" | ")}`);
  }
  const scenariosFile = path.join(designDir, "test-scenarios.json");
  const casesFile = path.join(designDir, "test-cases.json");
  const coverageFile = path.join(designDir, "test-design-coverage.json");
  const gapsFile = path.join(designDir, "design-gaps.json");
  return {
    workspaceDir,
    requirementsFile,
    explorationFile,
    scenariosFile,
    casesFile,
    coverageFile,
    gapsFile,
    analysis,
    exploration,
    scenarios: JSON.parse(await readFile(scenariosFile, "utf8")) as TestScenariosFile,
    cases: JSON.parse(await readFile(casesFile, "utf8")) as TestCasesFile
  };
}
