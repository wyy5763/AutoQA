import path from "node:path";
import { BaseAgent } from "../base/agent.js";
import { emitAgentLog, type AgentContext } from "../base/agent-context.js";
import { AgentCancelledError, AgentInputError, throwIfAborted } from "../base/agent-errors.js";
import type { AgentExecutionOutcome } from "../base/agent-result.js";
import { ensureDir, nowIso, refPath, writeJsonFile } from "../base/io.js";
import { validateAgainstSchema } from "../base/schema-validator.js";
import type { TraceabilityEntry } from "../base/types.js";
import { uniqueStrings } from "../base/text.js";
import { applyPageTypeSuggestion, buildPageExploration, type PageTypeSuggestion } from "./analyzer.js";
import { runExplorer } from "./explorer-adapter.js";
import { buildPageTypeSuggestionPrompt } from "./prompt.js";
import type {
  PageExploration,
  PageExplorationAgentInput,
  PageExplorationAgentOutput
} from "./types.js";

export class PageExplorationAgent extends BaseAgent<PageExplorationAgentInput> {
  readonly agentType = "page_exploration" as const;
  readonly description = "A2 页面探索 Agent：复用 Ego Explorer 建立页面与业务功能地图";

  protected async execute(
    input: PageExplorationAgentInput,
    context: AgentContext,
    trace: TraceabilityEntry[]
  ): Promise<AgentExecutionOutcome> {
    if (!input.featureMapFile && !input.projectUrl) {
      throw new AgentInputError("页面探索需要提供 projectUrl 或 featureMapFile");
    }
    throwIfAborted(context.signal);
    await ensureDir(context.artifactsDir);
    await ensureDir(context.workspaceDir);

    const warnings: string[] = [];
    let explorerResult;
    try {
      explorerResult = await runExplorer(input, {
        projectId: context.projectId,
        workspaceDir: context.workspaceDir
      });
    } catch (cause) {
      throw new AgentInputError(cause instanceof Error ? cause.message : String(cause));
    }
    throwIfAborted(context.signal);
    warnings.push(...explorerResult.warnings);

    const built = buildPageExploration({
      projectId: context.projectId,
      generatedAt: nowIso(context.now),
      featureMap: explorerResult.featureMap,
      ...(explorerResult.snapshotPaths.length > 0 ? { snapshotPaths: explorerResult.snapshotPaths } : {}),
      ...(explorerResult.featureMapPath !== undefined
        ? { featureMapRef: refPath(context.workspaceDir, explorerResult.featureMapPath) }
        : {})
    });
    warnings.push(...built.warnings);
    const exploration = built.exploration;

    // AI page-type suggestions are restricted to UNKNOWN pages.
    const unknownPages = exploration.pages.filter(
      (page) => page.pageType === "UNKNOWN" && page.explorationStatus !== "unexplored"
    );
    if (context.ai?.enabled && unknownPages.length > 0) {
      const prompt = buildPageTypeSuggestionPrompt(
        unknownPages.map((page) => ({
          url: page.url,
          name: page.name,
          labels: page.elements.map((element) => element.label)
        }))
      );
      const suggestion = await context.ai.suggest<PageTypeSuggestion>({
        agentType: this.agentType,
        stage: context.stage,
        schemaFile: "ai-page-type-suggestion.schema.json",
        systemPrompt: prompt.systemPrompt,
        userPrompt: prompt.userPrompt,
        signal: context.signal,
        trace
      });
      if (suggestion.status === "cancelled") throw new AgentCancelledError("页面探索 AI 调用被取消");
      if (suggestion.status === "used" && suggestion.data) {
        const applied = applyPageTypeSuggestion(exploration, suggestion.data, "ai");
        if (applied.applied > 0) warnings.push(`AI 为 ${applied.applied} 个 UNKNOWN 页面补充了页面原型建议`);
        warnings.push(...applied.warnings);
      } else if (suggestion.status === "unavailable" || suggestion.status === "budget") {
        warnings.push(`AI 页面原型建议不可用（${suggestion.errorCode ?? suggestion.status}）：已保留确定性结果`);
      }
    }

    const validated = validateAgainstSchema<PageExploration>(
      "page-exploration.schema.json",
      exploration,
      "page-exploration.json"
    );
    const filePath = path.join(context.artifactsDir, "page-exploration.json");
    await writeJsonFile(filePath, validated);
    const outputRef = refPath(context.workspaceDir, filePath);
    const sourceRefs = uniqueStrings([
      ...(explorerResult.featureMapPath ? [refPath(context.workspaceDir, explorerResult.featureMapPath)] : []),
      ...(input.featureMapFile ? [input.featureMapFile.replace(/\\/g, "/")] : [])
    ]);
    trace.push({ artifact: outputRef, sourceRefs });
    emitAgentLog(context, {
      type: "artifact:written",
      detail: { artifact: outputRef, pages: validated.pages.length }
    });

    const unknowns = validated.pages
      .filter((page) => page.explorationStatus === "unexplored" || page.explorationStatus === "failed")
      .map((page) => `页面 ${page.url} 未完成探索：${page.unexploredReason ?? "未知原因"}`);
    const elementCount = validated.pages.reduce((sum, page) => sum + page.elements.length, 0);
    const failedAll = validated.coverage.exploredPages === 0;
    const output: PageExplorationAgentOutput = {
      filePath,
      exploration: validated,
      ...(explorerResult.featureMapPath !== undefined ? { featureMapPath: explorerResult.featureMapPath } : {})
    };
    const metrics = {
      discoveredPages: validated.coverage.discoveredPages,
      exploredPages: validated.coverage.exploredPages,
      unexploredPages: validated.coverage.unexploredPages,
      elements: elementCount,
      reusedExistingFeatureMap: explorerResult.reusedExisting,
      aiUsed: trace.some((entry) => entry.artifact === "ai-suggestion" && entry.aiUsed === true),
      output: output.filePath
    };
    return {
      status: failedAll ? "failed" : "completed",
      summary: failedAll
        ? `页面探索未能访问任何页面（发现 ${validated.coverage.discoveredPages} 个，未探索/失败 ${validated.coverage.unexploredPages} 个）`
        : `页面探索完成：发现 ${validated.coverage.discoveredPages} 个页面，已探索 ${validated.coverage.exploredPages} 个，未探索 ${validated.coverage.unexploredPages} 个，识别 ${elementCount} 个元素`,
      outputRef,
      outputRefs: [outputRef],
      warnings: uniqueStrings(validated.warnings.concat(warnings)),
      unknowns,
      nextAction: failedAll ? null : "test_design",
      metrics
    };
  }
}
