import path from "node:path";
import { BaseAgent } from "../base/agent.js";
import { emitAgentLog, type AgentContext } from "../base/agent-context.js";
import { AgentCancelledError, AgentInputError, throwIfAborted } from "../base/agent-errors.js";
import type { AgentExecutionOutcome } from "../base/agent-result.js";
import { ensureDir, nowIso, refPath, writeJsonFile } from "../base/io.js";
import { validateAgainstSchema } from "../base/schema-validator.js";
import type { TraceabilityEntry } from "../base/types.js";
import { uniqueStrings } from "../base/text.js";
import {
  finalizeDraft,
  loadRequirementSource,
  parseRequirementText
} from "./analyzer.js";
import {
  buildRequirementAnalysis,
  mergeAiRequirements,
  normalizeRequirements,
  type AiRequirementSuggestion
} from "./normalizer.js";
import { buildRequirementAnalysisPrompt } from "./prompt.js";
import type {
  RequirementAnalysis,
  RequirementAnalysisAgentInput,
  RequirementAnalysisAgentOutput,
  RequirementModule
} from "./types.js";

const REQUIRED_DIMENSION_WARNING = "未识别到需求模块或功能点";

export class RequirementAnalysisAgent extends BaseAgent<RequirementAnalysisAgentInput> {
  readonly agentType = "requirement_analysis" as const;
  readonly description = "A1 需求分析 Agent：解析需求资料，生成结构化需求清单、业务规则与需求追踪 ID";

  protected async execute(
    input: RequirementAnalysisAgentInput,
    context: AgentContext,
    trace: TraceabilityEntry[]
  ): Promise<AgentExecutionOutcome> {
    if (!Array.isArray(input.sources) || input.sources.length === 0) {
      throw new AgentInputError("需求分析至少需要一个需求来源（sources: filePath 或 text）");
    }
    throwIfAborted(context.signal);
    await ensureDir(context.artifactsDir);

    const warnings: string[] = [];
    const unknowns: string[] = [];
    const modules: RequirementModule[] = [];
    const aiTextParts: string[] = [];
    const sourceRefs: string[] = [];

    for (let index = 0; index < input.sources.length; index += 1) {
      throwIfAborted(context.signal);
      const source = input.sources[index];
      if (!source) continue;
      const loaded = await loadRequirementSource(source, index);
      warnings.push(...loaded.warnings);
      unknowns.push(...loaded.unknowns);
      sourceRefs.push(loaded.label);
      if (loaded.structured !== undefined) {
        const parsed = parseStructured(loaded.structured, loaded.label, warnings, unknowns);
        modules.push(...parsed);
        aiTextParts.push(JSON.stringify(loaded.structured));
      } else if (loaded.text !== undefined) {
        const parsed = parseRequirementText(loaded.text, loaded.label);
        modules.push(...parsed.requirements);
        warnings.push(...parsed.warnings);
        unknowns.push(...parsed.unknowns);
        aiTextParts.push(loaded.text);
      }
    }

    let requirements = normalizeRequirements(modules, warnings);

    // Optional AI suggestion layer: advisory only, merged after deterministic parsing.
    const aiText = aiTextParts.join("\n\n").trim();
    if (context.ai?.enabled && aiText.length > 0) {
      const summary = requirements
        .flatMap((requirement) =>
          requirement.features.map((feature) => `${requirement.name}/${feature.name}: ${feature.description}`)
        )
        .join("; ");
      const prompt = buildRequirementAnalysisPrompt({ requirementText: aiText, sourceRefs, existingSummary: summary });
      const suggestion = await context.ai.suggest<AiRequirementSuggestion>({
        agentType: this.agentType,
        stage: context.stage,
        schemaFile: "ai-requirement-analysis.schema.json",
        systemPrompt: prompt.systemPrompt,
        userPrompt: prompt.userPrompt,
        signal: context.signal,
        trace
      });
      if (suggestion.status === "cancelled") throw new AgentCancelledError("需求分析 AI 调用被取消");
      if (suggestion.status === "used" && suggestion.data) {
        const merged = mergeAiRequirements(requirements, suggestion.data, warnings);
        unknowns.push(...suggestion.data.unknowns);
        warnings.push(...suggestion.data.warnings);
        requirements = normalizeRequirements(merged.requirements, warnings);
      } else if (suggestion.status === "unavailable" || suggestion.status === "budget") {
        warnings.push(
          `AI 需求分析建议不可用（${suggestion.errorCode ?? suggestion.status}）：已仅使用确定性解析结果`
        );
      }
    }

    let analysis = buildRequirementAnalysis(
      context.projectId,
      requirements,
      unknowns,
      warnings,
      nowIso(context.now)
    );
    analysis = validateAgainstSchema<RequirementAnalysis>(
      "requirement-analysis.schema.json",
      analysis,
      "requirement-analysis.json"
    );

    const filePath = path.join(context.artifactsDir, "requirement-analysis.json");
    await writeJsonFile(filePath, analysis);
    const outputRef = refPath(context.workspaceDir, filePath);
    trace.push({ artifact: outputRef, sourceRefs });
    emitAgentLog(context, {
      type: "artifact:written",
      detail: { artifact: outputRef, requirements: analysis.requirements.length }
    });

    const featureCount = analysis.requirements.reduce((sum, item) => sum + item.features.length, 0);
    const ruleCount = analysis.requirements.reduce(
      (sum, item) => sum + item.features.reduce((inner, feature) => inner + feature.businessRules.length, 0),
      0
    );
    const hasFeature = featureCount > 0;
    const finalWarnings = uniqueStrings(
      hasFeature ? analysis.warnings : [...analysis.warnings, REQUIRED_DIMENSION_WARNING]
    );
    const metrics = {
      requirements: analysis.requirements.length,
      features: featureCount,
      rules: ruleCount,
      unknowns: analysis.unknowns.length,
      aiEnabled: context.ai?.enabled ?? false,
      aiUsed: trace.some((entry) => entry.artifact === "ai-suggestion" && entry.aiUsed === true)
    };
    const output: RequirementAnalysisAgentOutput = { filePath, analysis };
    return {
      status: hasFeature ? "completed" : "needs_input",
      summary: hasFeature
        ? `需求分析完成：识别 ${analysis.requirements.length} 个需求模块、${featureCount} 个功能点、${ruleCount} 条业务规则`
        : "未能从需求资料中识别出需求模块或功能点，请补充 Markdown/文本或 JSON 格式的需求资料",
      outputRef,
      outputRefs: [outputRef],
      warnings: finalWarnings,
      unknowns: analysis.unknowns,
      nextAction: hasFeature ? "page_exploration" : null,
      metrics: { ...metrics, output: output.filePath }
    };
  }
}

function parseStructured(
  structured: unknown,
  label: string,
  warnings: string[],
  unknowns: string[]
): RequirementModule[] {
  const list = Array.isArray(structured)
    ? structured
    : typeof structured === "object" && structured !== null
      ? (structured as { requirements?: unknown }).requirements
      : undefined;
  if (!Array.isArray(list)) {
    warnings.push(`需求 JSON ${label} 未包含 requirements 数组，已忽略`);
    unknowns.push(`需求 JSON ${label} 结构无法识别`);
    return [];
  }
  // Reuse the text parser pipeline by converting structured items through the
  // same draft normalization to keep ids and defaults consistent.
  const drafts = list
    .map((raw) => convertStructuredItem(raw, label))
    .filter((item): item is NonNullable<ReturnType<typeof convertStructuredItem>> => item !== null);
  const parsed = finalizeDraft(drafts, unknowns, warnings, label);
  return parsed.requirements;
}

function convertStructuredItem(raw: unknown, label: string): import("./analyzer.js").DraftModule | null {
  if (typeof raw !== "object" || raw === null) return null;
  const req = raw as Record<string, unknown>;
  const name = typeof req.name === "string" ? req.name.trim() : "";
  if (!name) return null;
  const priority = typeof req.priority === "string" && /^P[0-3]$/.test(req.priority) ? (req.priority as "P0" | "P1" | "P2" | "P3") : "P1";
  const featuresRaw = Array.isArray(req.features) ? req.features : [];
  const features: import("./analyzer.js").DraftFeature[] = [];
  for (const rawFeature of featuresRaw) {
    if (typeof rawFeature !== "object" || rawFeature === null) continue;
    const feature = rawFeature as Record<string, unknown>;
    const featureName = typeof feature.name === "string" ? feature.name.trim() : "";
    if (!featureName) continue;
    const refs = Array.isArray(feature.sourceRefs) ? feature.sourceRefs.map(String) : [`${label}#json`];
    const rules = Array.isArray(feature.businessRules)
      ? feature.businessRules
          .map((rule) => {
            if (typeof rule === "string") return { description: rule, sourceRefs: refs };
            if (typeof rule === "object" && rule !== null) {
              const record = rule as { description?: unknown; sourceRefs?: unknown };
              if (typeof record.description === "string" && record.description.trim().length > 0) {
                return {
                  description: record.description.trim(),
                  sourceRefs: Array.isArray(record.sourceRefs) ? record.sourceRefs.map(String) : refs
                };
              }
            }
            return null;
          })
          .filter((rule): rule is { description: string; sourceRefs: string[] } => rule !== null)
      : [];
    features.push({
      name: featureName,
      description: typeof feature.description === "string" ? feature.description : "",
      rules,
      roles: Array.isArray(feature.roles) ? feature.roles.map(String) : [],
      ...(feature.risk === "low" || feature.risk === "medium" || feature.risk === "high" ? { risk: feature.risk } : {}),
      sourceRefs: refs,
      flow: Array.isArray(feature.flow) ? feature.flow.map(String) : []
    });
  }
  return {
    name,
    priority,
    description: typeof req.description === "string" ? req.description : "",
    sourceRefs: Array.isArray(req.sourceRefs) ? req.sourceRefs.map(String) : [`${label}#json`],
    features
  };
}
