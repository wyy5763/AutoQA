import path from "node:path";
import type { TestCase } from "../../core/types.js";
import { validateTestCase } from "../../core/schema.js";
import { BaseAgent } from "../base/agent.js";
import { emitAgentLog, type AgentContext } from "../base/agent-context.js";
import {
  AgentCancelledError,
  AgentInputError,
  AgentValidationError,
  throwIfAborted
} from "../base/agent-errors.js";
import type { AgentExecutionOutcome } from "../base/agent-result.js";
import { ensureDir, nowIso, readJsonFile, refPath, writeJsonFile } from "../base/io.js";
import { validateAgainstSchema } from "../base/schema-validator.js";
import type { TraceabilityEntry } from "../base/types.js";
import { uniqueStrings } from "../base/text.js";
import { buildCase, makeCaseId } from "./case-generator.js";
import { evaluateDesignGate } from "./coverage-gate.js";
import { buildTestDesignSuggestionPrompt } from "./prompt.js";
import { CURRENT_DSL_LABEL } from "../../knowledge/dsl-capabilities.js";
import { generateScenarios, type AiTestDesignSuggestion } from "./scenario-generator.js";
import { featurePageMap, findFeature, flattenFeatures } from "./rule-engine.js";
import type {
  DesignGapsFile,
  PageExploration,
  RequirementAnalysis,
  RetestRequest,
  ScenarioExclusion,
  TestCasesFile,
  TestDesignAgentInput,
  TestDesignAgentOutput,
  TestDesignCoverageFile,
  TestScenario,
  TestScenariosFile
} from "./types.js";

export class TestDesignAgent extends BaseAgent<TestDesignAgentInput> {
  readonly agentType = "test_design" as const;
  readonly description = "A3 测试设计 Agent：将需求与页面信息转化为测试场景、Test DSL 用例与设计门禁结果";

  protected async execute(
    input: TestDesignAgentInput,
    context: AgentContext,
    trace: TraceabilityEntry[]
  ): Promise<AgentExecutionOutcome> {
    if (!input.requirementsFile || !input.explorationFile) {
      const missing: string[] = [];
      if (!input.requirementsFile) missing.push("requirementsFile");
      if (!input.explorationFile) missing.push("explorationFile");
      throw new AgentInputError("测试设计需要 requirementsFile 与 explorationFile", { missingInputs: missing });
    }
    throwIfAborted(context.signal);
    await ensureDir(context.artifactsDir);
    const warnings: string[] = [];
    const unknowns: string[] = [];

    const analysis = await loadArtifact<RequirementAnalysis>(
      input.requirementsFile,
      "requirement-analysis.schema.json",
      "requirement-analysis.json"
    );
    if (analysis.projectId !== context.projectId) {
      throw new AgentInputError(
        `需求分析产物项目不一致：文件 projectId=${analysis.projectId}，当前项目=${context.projectId}（项目数据隔离）`
      );
    }
    const exploration = await loadArtifact<PageExploration>(
      input.explorationFile,
      "page-exploration.schema.json",
      "page-exploration.json"
    );
    if (exploration.projectId !== context.projectId) {
      throw new AgentInputError(
        `页面探索产物项目不一致：文件 projectId=${exploration.projectId}，当前项目=${context.projectId}（项目数据隔离）`
      );
    }

    let retestRequest: RetestRequest | undefined;
    if (input.retestRequestFile) {
      retestRequest = await loadArtifact<RetestRequest>(
        input.retestRequestFile,
        "retest-request.schema.json",
        "retest-request.json"
      );
    }

    let existingScenarios: TestScenario[] = [];
    let existingExclusions: ScenarioExclusion[] = [];
    let existingCases: TestCase[] = [];
    let existingCaseScenarioMap: Record<string, string> = {};
    if (input.previousScenariosFile) {
      const previous = await readJsonFile<TestScenariosFile>(path.resolve(input.previousScenariosFile));
      if (previous.projectId !== context.projectId) {
        throw new AgentInputError(
          `上一轮场景文件项目不一致：projectId=${previous.projectId}，当前项目=${context.projectId}（项目数据隔离）`
        );
      }
      existingScenarios = Array.isArray(previous.scenarios) ? previous.scenarios : [];
      existingExclusions = Array.isArray(previous.exclusions) ? previous.exclusions : [];
    }
    if (input.previousCasesFile) {
      const previousCases = await readJsonFile<TestCasesFile>(path.resolve(input.previousCasesFile));
      if (previousCases.projectId !== context.projectId) {
        throw new AgentInputError(
          `上一轮用例文件项目不一致：projectId=${previousCases.projectId}，当前项目=${context.projectId}（项目数据隔离）`
        );
      }
      existingCases = Array.isArray(previousCases.cases) ? previousCases.cases : [];
      existingCaseScenarioMap = { ...(previousCases.caseScenarioMap ?? {}) };
    }

    // Optional AI advisory scenarios/exclusions (validated against schema first).
    let aiSuggestion: AiTestDesignSuggestion | undefined;
    if (context.ai?.enabled) {
      const flat = flattenFeatures(analysis);
      const featuresSummary = flat
        .map(({ requirement, feature }) => {
          const rules = feature.businessRules.map((rule) => rule.description).join("；");
          return `${feature.featureId} | ${feature.name} | ${feature.description} | 规则: ${rules || "无"} | 角色: ${feature.roles.join(",") || "未声明"} | 风险: ${feature.risk} | ${requirement.priority}`;
        })
        .join("\n");
      const pagesSummary = exploration.pages
        .map((page) => `${page.url} | ${page.pageType} | ${page.name} | ${page.elements.map((element) => `${element.type}:${element.label}`).slice(0, 15).join(", ")}`)
        .join("\n");
      const existingSummary = existingScenarios
        .map((scenario) => `${scenario.featureId} | ${scenario.dimension} | ${scenario.title}`)
        .join("\n");
      const prompt = buildTestDesignSuggestionPrompt({
        featuresSummary,
        pagesSummary,
        existingScenariosSummary: existingSummary
      });
      const suggestion = await context.ai.suggest<AiTestDesignSuggestion>({
        agentType: this.agentType,
        stage: context.stage,
        schemaFile: "ai-test-design.schema.json",
        systemPrompt: prompt.systemPrompt,
        userPrompt: prompt.userPrompt,
        signal: context.signal,
        trace
      });
      if (suggestion.status === "cancelled") throw new AgentCancelledError("测试设计 AI 调用被取消");
      if (suggestion.status === "used" && suggestion.data) {
        aiSuggestion = suggestion.data;
      } else if (suggestion.status === "unavailable" || suggestion.status === "budget") {
        warnings.push(`AI 测试设计建议不可用（${suggestion.errorCode ?? suggestion.status}）：已仅使用确定性设计结果`);
      }
    }
    throwIfAborted(context.signal);

    const generated = generateScenarios({
      analysis,
      exploration,
      round: context.round,
      ...(retestRequest !== undefined ? { retestRequest } : {}),
      existingScenarios,
      existingExclusions,
      ...(input.uploadFixturePaths !== undefined ? { uploadFixturePaths: input.uploadFixturePaths } : {}),
      ...(aiSuggestion !== undefined ? { aiSuggestion } : {})
    });
    warnings.push(...generated.warnings);
    const scenarios = generated.scenarios;

    // Build/validate executable DSL cases for every automatable scenario.
    const cases: TestCase[] = [];
    const caseScenarioMap: Record<string, string> = {};
    const caseById = new Map<string, TestCase>();
    const featurePages = featurePageMap(analysis, exploration);
    for (const testCase of existingCases) {
      try {
        validateTestCase(testCase, testCase.id);
        cases.push(testCase);
        caseById.set(testCase.id, testCase);
        const scenarioId = existingCaseScenarioMap[testCase.id];
        if (scenarioId) caseScenarioMap[testCase.id] = scenarioId;
      } catch (cause) {
        warnings.push(`上一轮用例 ${testCase.id} 未通过 DSL 校验，已丢弃：${errorMessage(cause)}`);
      }
    }
    const nextSeqByFeature = new Map<string, number>();
    for (const testCase of cases) {
      const match = /^TC-(FEAT-\d+)-(\d+)$/.exec(testCase.id);
      if (match?.[1] && match[2]) {
        nextSeqByFeature.set(match[1], Math.max(nextSeqByFeature.get(match[1]) ?? 0, Number(match[2])));
      }
    }
    const environment = input.environment ?? "test";
    let maxCases = input.maxCases ?? context.maxCases;
    let budgetTruncated = 0;

    for (const scenario of scenarios) {
      throwIfAborted(context.signal);
      if (!scenario.automatable) {
        delete scenario.caseId;
        continue;
      }
      if (scenario.caseId && caseById.has(scenario.caseId)) {
        caseScenarioMap[scenario.caseId] = scenario.scenarioId;
        continue;
      }
      const flat = findFeature(analysis, scenario.featureId);
      if (!flat) {
        scenario.automatable = false;
        scenario.unsupportedReason = `未找到功能点 ${scenario.featureId}，无法生成可执行用例`;
        warnings.push(`场景 ${scenario.scenarioId} 引用了不存在的功能点 ${scenario.featureId}`);
        continue;
      }
      const page = featurePages.get(scenario.featureId);
      const nextSeq = (nextSeqByFeature.get(scenario.featureId) ?? 0) + 1;
      const caseId = makeCaseId(scenario.featureId, nextSeq);
      const built = buildCase({
        scenarioId: scenario.scenarioId,
        caseId,
        priority: scenario.priority,
        projectId: context.projectId,
        environment,
        dimension: scenario.dimension,
        cycle: scenario.cycle ?? "N/A",
        title: scenario.title,
        risk: scenario.risk,
        feature: flat.feature,
        requirement: flat.requirement,
        ...(page !== undefined ? { page } : {}),
        ...(input.uploadFixturePaths !== undefined ? { uploadFixturePaths: input.uploadFixturePaths } : {}),
        ...(scenario.requiresBusinessAssertion === true ? { requiresBusinessAssertion: true } : {})
      });
      if (!built.testCase) {
        scenario.automatable = false;
        scenario.unsupportedReason = built.unsupportedReason ?? `当前 ${CURRENT_DSL_LABEL} 不支持该场景自动执行`;
        delete scenario.caseId;
        continue;
      }
      let validated: TestCase;
      try {
        validated = validateTestCase(built.testCase, caseId);
      } catch (cause) {
        scenario.automatable = false;
        scenario.unsupportedReason = `生成的用例未通过 ${CURRENT_DSL_LABEL} 校验：${errorMessage(cause)}`;
        delete scenario.caseId;
        warnings.push(`场景 ${scenario.scenarioId} 生成的用例 ${caseId} 未通过 DSL 校验，已标记为不可自动执行`);
        continue;
      }
      nextSeqByFeature.set(scenario.featureId, nextSeq);
      scenario.caseId = caseId;
      cases.push(validated);
      caseById.set(caseId, validated);
      caseScenarioMap[caseId] = scenario.scenarioId;
    }

    // Budget: cap the number of executable cases per task.
    if (maxCases !== undefined && maxCases >= 0 && cases.length > maxCases) {
      const kept = cases.slice(0, maxCases);
      const keptIds = new Set(kept.map((testCase) => testCase.id));
      const dropped = cases.slice(maxCases);
      budgetTruncated = dropped.length;
      for (const testCase of dropped) {
        delete caseScenarioMap[testCase.id];
      }
      for (const scenario of scenarios) {
        if (scenario.caseId && !keptIds.has(scenario.caseId)) {
          scenario.automatable = false;
          scenario.unsupportedReason = `超出单次任务最大用例数预算（maxCases=${maxCases}），本轮未生成用例`;
          delete scenario.caseId;
        }
      }
      cases.length = 0;
      cases.push(...kept);
      warnings.push(`本次生成用例数超过单次任务最大用例数 ${maxCases}，已截断 ${budgetTruncated} 条（剩余场景记录为预算缺口）`);
    }

    // Validate every scenario against the shared protocol schema.
    const scenarioErrors: string[] = [];
    for (const scenario of scenarios) {
      const result = validateSingleScenario(scenario);
      if (!result.ok) scenarioErrors.push(...result.errors.map((error) => `${scenario.scenarioId}: ${error}`));
    }
    if (scenarioErrors.length > 0) {
      throw new AgentValidationError("测试场景未通过 Schema 校验", scenarioErrors);
    }

    const generatedAt = nowIso(context.now);
    const scenariosFileData: TestScenariosFile = {
      schemaVersion: 1,
      projectId: context.projectId,
      round: context.round,
      generatedAt,
      scenarios,
      exclusions: generated.exclusions
    };
    const casesFileData: TestCasesFile = {
      schemaVersion: 1,
      projectId: context.projectId,
      round: context.round,
      generatedAt,
      cases,
      caseScenarioMap
    };
    const evaluation = evaluateDesignGate({
      projectId: context.projectId,
      round: context.round,
      generatedAt,
      analysis,
      exploration,
      scenarios,
      exclusions: generated.exclusions,
      cases,
      caseScenarioMap,
      budgetTruncated,
      controlMatchingDisclosures: generated.controlMatchingWarnings
    });
    warnings.push(...evaluation.coverage.gate.disclosures);

    const scenariosPath = path.join(context.artifactsDir, "test-scenarios.json");
    const casesPath = path.join(context.artifactsDir, "test-cases.json");
    const coveragePath = path.join(context.artifactsDir, "test-design-coverage.json");
    const gapsPath = path.join(context.artifactsDir, "design-gaps.json");
    const validatedScenariosFile = validateAgainstSchema<TestScenariosFile>(
      "test-scenarios.schema.json",
      scenariosFileData,
      "test-scenarios.json"
    );
    const validatedCasesFile = validateAgainstSchema<TestCasesFile>(
      "test-cases.schema.json",
      casesFileData,
      "test-cases.json"
    );
    const validatedCoverage = validateAgainstSchema<TestDesignCoverageFile>(
      "test-design-coverage.schema.json",
      evaluation.coverage,
      "test-design-coverage.json"
    );
    const validatedGaps = validateAgainstSchema<DesignGapsFile>(
      "design-gaps.schema.json",
      evaluation.gaps,
      "design-gaps.json"
    );
    await writeJsonFile(scenariosPath, validatedScenariosFile);
    await writeJsonFile(casesPath, validatedCasesFile);
    await writeJsonFile(coveragePath, validatedCoverage);
    await writeJsonFile(gapsPath, validatedGaps);

    const reqRef = input.requirementsFile.replace(/\\/g, "/");
    const expRef = input.explorationFile.replace(/\\/g, "/");
    const scenariosRef = refPath(context.workspaceDir, scenariosPath);
    const casesRef = refPath(context.workspaceDir, casesPath);
    const coverageRef = refPath(context.workspaceDir, coveragePath);
    const gapsRef = refPath(context.workspaceDir, gapsPath);
    trace.push({ artifact: scenariosRef, sourceRefs: [reqRef, expRef, ...(input.retestRequestFile ? [input.retestRequestFile.replace(/\\/g, "/")] : [])] });
    trace.push({ artifact: casesRef, sourceRefs: [scenariosRef] });
    trace.push({ artifact: coverageRef, sourceRefs: [scenariosRef, casesRef] });
    trace.push({ artifact: gapsRef, sourceRefs: [coverageRef] });
    emitAgentLog(context, {
      type: "artifact:written",
      detail: { scenarios: scenarios.length, cases: cases.length, gatePassed: evaluation.coverage.gate.passed }
    });

    const gate = evaluation.coverage.gate;
    const stats = evaluation.coverage.stats;
    if (!gate.passed) {
      unknowns.push(...gate.blockers);
    }
    if (retestRequest && retestRequest.gaps.length > 0 && generated.stats.retestScenariosAdded === 0) {
      warnings.push(
        `补测请求 ${retestRequest.requestId} 的 ${retestRequest.gaps.length} 项缺口未新增场景（对应维度已有场景/排除项、路由为重新执行/人工，或缺口已覆盖），详见补测消费告警`
      );
    }
    const output: TestDesignAgentOutput = {
      scenariosFile: scenariosPath,
      casesFile: casesPath,
      coverageFile: coveragePath,
      gapsFile: gapsPath,
      scenarios: validatedScenariosFile,
      cases: validatedCasesFile,
      coverage: validatedCoverage,
      gaps: validatedGaps
    };
    const metrics = {
      round: context.round,
      requirements: analysis.requirements.length,
      features: stats.features,
      scenarios: stats.scenarios,
      automatableScenarios: stats.automatableScenarios,
      nonAutomatableScenarios: stats.nonAutomatableScenarios,
      cases: cases.length,
      exclusions: stats.exclusions,
      gatePassed: gate.passed,
      gateBlockers: gate.blockers.length,
      gateDisclosures: gate.disclosures.length,
      unsupportedCapabilities: evaluation.gaps.unsupportedCapabilities.length,
      retestScenariosAdded: generated.stats.retestScenariosAdded,
      aiScenariosAdded: generated.stats.aiScenariosAdded,
      aiUsed: trace.some((entry) => entry.artifact === "ai-suggestion" && entry.aiUsed === true),
      budgetTruncated,
      outputDir: context.artifactsDir
    };
    return {
      status: gate.passed ? "completed" : "blocked",
      summary: gate.passed
        ? `测试设计完成（第 ${context.round} 轮）：${stats.features} 个功能，${stats.scenarios} 条场景（${stats.automatableScenarios} 条可自动执行），${cases.length} 条 Test DSL 用例，设计门禁通过`
        : `测试设计未通过门禁（第 ${context.round} 轮）：${gate.blockers.length} 项阻断问题，${stats.scenarios} 条场景，${cases.length} 条用例`,
      outputRef: scenariosRef,
      outputRefs: [scenariosRef, casesRef, coverageRef, gapsRef],
      warnings: uniqueStrings(warnings),
      unknowns: uniqueStrings(unknowns),
      nextAction: gate.passed ? "test_execution" : null,
      metrics
    };
  }
}

async function loadArtifact<T>(filePath: string, schemaFile: string, label: string): Promise<T> {
  const absolute = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = await readJsonFile(absolute);
  } catch (cause) {
    throw new AgentInputError(`无法读取 ${label}（${absolute}）：${cause instanceof Error ? cause.message : String(cause)}`);
  }
  return validateAgainstSchemaOrThrow<T>(schemaFile, raw, label);
}

function validateAgainstSchemaOrThrow<T>(schemaFile: string, value: unknown, label: string): T {
  try {
    return validateAgainstSchema<T>(schemaFile, value, label);
  } catch (cause) {
    const errors = cause instanceof Error ? (cause as { errors?: string[] }).errors ?? [cause.message] : [String(cause)];
    throw new AgentInputError(`输入产物 ${label} 未通过 Schema 校验：${errors.join("; ")}`);
  }
}

function validateSingleScenario(scenario: TestScenario): { ok: true; value: TestScenario } | { ok: false; errors: string[] } {
  // Reuse the shared schema validator with a per-scenario wrapper.
  try {
    const module = validateAgainstSchema<TestScenario>("test-scenario.schema.json", scenario, scenario.scenarioId);
    return { ok: true, value: module };
  } catch (cause) {
    const errors = cause instanceof Error ? (cause as { errors?: string[] }).errors ?? [cause.message] : [String(cause)];
    return { ok: false, errors };
  }
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
