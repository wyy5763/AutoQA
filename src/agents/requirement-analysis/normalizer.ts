import { normalizeText, padNumber, uniqueStrings } from "../base/text.js";
import type { FeatureRisk, RequirementAnalysis, RequirementFeature, RequirementModule } from "./types.js";
import type { Priority } from "../base/types.js";

/**
 * Renumbers all requirement/feature/rule ids deterministically (REQ-001,
 * FEAT-001, RULE-001), merges same-named modules and drops duplicate features
 * so ids stay unique after merging multiple sources or AI suggestions.
 */
export function normalizeRequirements(
  requirements: RequirementModule[],
  warnings: string[] = []
): RequirementModule[] {
  const merged: RequirementModule[] = [];
  for (const requirement of requirements) {
    const key = normalizeText(requirement.name);
    const existing = merged.find((item) => normalizeText(item.name) === key);
    if (existing) {
      existing.features.push(...requirement.features);
      if (requirement.description && !existing.description) existing.description = requirement.description;
      existing.sourceRefs = uniqueStrings([...(existing.sourceRefs ?? []), ...(requirement.sourceRefs ?? [])]);
    } else {
      merged.push({
        ...requirement,
        features: [...requirement.features],
        ...(requirement.sourceRefs !== undefined ? { sourceRefs: [...requirement.sourceRefs] } : {})
      });
    }
  }
  let reqIndex = 0;
  let featureIndex = 0;
  let ruleIndex = 0;
  const normalized: RequirementModule[] = [];
  for (const requirement of merged) {
    reqIndex += 1;
    const seenFeatureNames = new Set<string>();
    const features: RequirementFeature[] = [];
    for (const feature of requirement.features) {
      const nameKey = normalizeText(feature.name);
      if (seenFeatureNames.has(nameKey)) {
        warnings.push(`重复功能点 "${feature.name}" 已合并去重（模块 ${requirement.name}）`);
        continue;
      }
      seenFeatureNames.add(nameKey);
      featureIndex += 1;
      const featureId = `FEAT-${padNumber(featureIndex)}`;
      const rules = feature.businessRules.map((rule) => {
        ruleIndex += 1;
        return { ...rule, ruleId: `RULE-${padNumber(ruleIndex)}` };
      });
      const item: RequirementFeature = {
        featureId,
        name: feature.name,
        description: feature.description,
        businessRules: rules,
        roles: uniqueStrings(feature.roles),
        risk: feature.risk,
        sourceRefs: uniqueStrings(feature.sourceRefs)
      };
      if (feature.flow !== undefined && feature.flow.length > 0) item.flow = [...feature.flow];
      features.push(item);
    }
    const moduleItem: RequirementModule = {
      requirementId: `REQ-${padNumber(reqIndex)}`,
      name: requirement.name,
      priority: requirement.priority,
      features
    };
    if (requirement.description !== undefined && requirement.description.length > 0) {
      moduleItem.description = requirement.description;
    }
    if (requirement.sourceRefs !== undefined && requirement.sourceRefs.length > 0) {
      moduleItem.sourceRefs = uniqueStrings(requirement.sourceRefs);
    }
    normalized.push(moduleItem);
  }
  return normalized;
}

export function buildRequirementAnalysis(
  projectId: string,
  requirements: RequirementModule[],
  unknowns: string[],
  warnings: string[],
  generatedAt: string
): RequirementAnalysis {
  const normalizedWarnings = [...warnings];
  const normalized = normalizeRequirements(requirements, normalizedWarnings);
  return {
    schemaVersion: 1,
    projectId,
    generatedAt,
    requirements: normalized,
    unknowns: uniqueStrings(unknowns),
    warnings: uniqueStrings(normalizedWarnings)
  };
}

export interface AiRequirementSuggestion {
  requirements: Array<{
    requirementId: string;
    name: string;
    priority: Priority;
    description?: string;
    features: Array<{
      featureId: string;
      name: string;
      description: string;
      businessRules: unknown[];
      roles: string[];
      risk: FeatureRisk;
      sourceRefs: string[];
    }>;
  }>;
  unknowns: string[];
  warnings: string[];
}

/**
 * Converts validated AI requirement suggestions into internal modules. AI
 * output is advisory only; callers merge non-duplicate items and record the
 * AI usage in traceability.
 */
export function aiSuggestionToRequirements(suggestion: AiRequirementSuggestion): RequirementModule[] {
  const modules: RequirementModule[] = [];
  for (const requirement of suggestion.requirements) {
    const features: RequirementFeature[] = [];
    for (const feature of requirement.features) {
      const rules = feature.businessRules
        .map((raw, index) => normalizeAiRule(raw, index))
        .filter((rule): rule is { description: string; sourceRefs: string[] } => rule !== null)
        .map((rule) => ({ ruleId: "RULE-000", description: rule.description, sourceRefs: rule.sourceRefs }));
      features.push({
        featureId: feature.featureId,
        name: feature.name,
        description: feature.description,
        businessRules: rules,
        roles: feature.roles,
        risk: feature.risk,
        sourceRefs: feature.sourceRefs.length > 0 ? feature.sourceRefs : ["ai:requirement-analysis"]
      });
    }
    const moduleItem: RequirementModule = {
      requirementId: requirement.requirementId,
      name: requirement.name,
      priority: requirement.priority,
      features
    };
    if (requirement.description !== undefined) moduleItem.description = requirement.description;
    modules.push(moduleItem);
  }
  return modules;
}

function normalizeAiRule(raw: unknown, index: number): { description: string; sourceRefs: string[] } | null {
  if (typeof raw === "string" && raw.trim().length > 0) {
    return { description: raw.trim(), sourceRefs: ["ai:requirement-analysis"] };
  }
  if (typeof raw === "object" && raw !== null) {
    const record = raw as { description?: unknown; sourceRefs?: unknown; ruleId?: unknown };
    if (typeof record.description === "string" && record.description.trim().length > 0) {
      return {
        description: record.description.trim(),
        sourceRefs: Array.isArray(record.sourceRefs) ? record.sourceRefs.map(String) : [`ai:requirement-analysis#rule-${index + 1}`]
      };
    }
  }
  return null;
}

/** Merges AI-derived requirements into deterministic ones, keeping existing names. */
export function mergeAiRequirements(
  existing: RequirementModule[],
  suggestion: AiRequirementSuggestion,
  warnings: string[]
): { requirements: RequirementModule[]; addedFeatures: number; addedRequirements: number } {
  const aiModules = aiSuggestionToRequirements(suggestion);
  const result = existing.map((requirement) => ({
    ...requirement,
    features: requirement.features.map((feature) => ({ ...feature, businessRules: [...feature.businessRules], roles: [...feature.roles], sourceRefs: [...feature.sourceRefs] }))
  }));
  let addedFeatures = 0;
  let addedRequirements = 0;
  for (const aiModule of aiModules) {
    const target = result.find((item) => normalizeText(item.name) === normalizeText(aiModule.name));
    const host = target ?? {
      requirementId: aiModule.requirementId,
      name: aiModule.name,
      priority: aiModule.priority,
      ...(aiModule.description !== undefined ? { description: aiModule.description } : {}),
      sourceRefs: ["ai:requirement-analysis"],
      features: [] as RequirementFeature[]
    };
    if (!target) {
      result.push(host);
      addedRequirements += 1;
    }
    const existingFeatureNames = new Set(host.features.map((feature) => normalizeText(feature.name)));
    for (const feature of aiModule.features) {
      if (existingFeatureNames.has(normalizeText(feature.name))) continue;
      existingFeatureNames.add(normalizeText(feature.name));
      host.features.push(feature);
      addedFeatures += 1;
    }
  }
  if (addedFeatures > 0 || addedRequirements > 0) {
    warnings.push(`AI 建议补充了 ${addedRequirements} 个需求模块、${addedFeatures} 个功能点，属于模型建议，需人工确认`);
  }
  return { requirements: result, addedFeatures, addedRequirements };
}
