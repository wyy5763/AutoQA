import { readFile } from "node:fs/promises";
import path from "node:path";
import { includesAnyKeyword, padNumber, uniqueStrings } from "../base/text.js";
import type { Priority } from "../base/types.js";
import { loadKnowledge } from "../../knowledge/index.js";
import type {
  BusinessRule,
  FeatureRisk,
  RequirementFeature,
  RequirementModule,
  RequirementSourceInput
} from "./types.js";

interface DraftRule {
  description: string;
  sourceRefs: string[];
}

export interface DraftFeature {
  name: string;
  description: string;
  rules: DraftRule[];
  roles: string[];
  risk?: FeatureRisk;
  sourceRefs: string[];
  flow: string[];
}

export interface DraftModule {
  name: string;
  priority: Priority;
  description: string;
  sourceRefs: string[];
  features: DraftFeature[];
}

export interface RequirementParseResult {
  requirements: RequirementModule[];
  unknowns: string[];
  warnings: string[];
  parsedFeatureCount: number;
}

const PRIORITY_PATTERN = /\[(P[0-3])\]|优先级\s*[:：]\s*(P[0-3])/;
const UNKNOWN_MARKERS = ["待确认", "待定", "TBD", "tbd", "未明确", "???", "？?"];
const RULE_PREFIX = /^(?:业务规则|规则|校验|约束)\s*[:：]\s*(.+)$/;
const ROLE_PREFIX = /^(?:角色|roles?)\s*[:：]\s*(.+)$/i;
const RISK_PREFIX = /^(?:风险|risk)\s*[:：]\s*(low|medium|high)/i;
const FLOW_PREFIX = /^(?:流程|业务流程|flow)\s*[:：]\s*(.+)$/i;
const DESC_PREFIX = /^(?:描述|说明|description)\s*[:：]\s*(.+)$/i;
const UNKNOWN_PREFIX = /^(?:待确认|待定|未知|unknown|unknowns?|问题|TBD)\s*[:：]\s*(.+)$/i;
const BULLET_PREFIX = /^(?:[-*+]|\d+[.)、])\s+(.+)$/;

function parsePriority(text: string): { priority: Priority; cleaned: string } {
  const match = PRIORITY_PATTERN.exec(text);
  if (!match) return { priority: "P1", cleaned: text.trim() };
  const raw = (match[1] ?? match[2] ?? "P1").toUpperCase() as Priority;
  return { priority: raw, cleaned: text.replace(PRIORITY_PATTERN, "").replace(/[-—:：]\s*$/, "").trim() };
}

function splitList(value: string): string[] {
  return uniqueStrings(
    value
      .split(/[,，、;；|/]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  );
}

function hasUnknownMarker(line: string): boolean {
  return UNKNOWN_MARKERS.some((marker) => line.includes(marker));
}

function defaultRisk(name: string, description: string, rules: string[]): FeatureRisk {
  const knowledge = loadKnowledge().workflow;
  const text = `${name} ${description} ${rules.join(" ")}`;
  if (includesAnyKeyword(text, knowledge.destructiveKeywords) || includesAnyKeyword(text, ["支付", "审批", "发布", "权限", "密码", "导入"])) {
    return "high";
  }
  if (includesAnyKeyword(text, knowledge.writeKeywords)) return "medium";
  return "low";
}

function newFeature(name: string, description: string, sourceRefs: string[]): DraftFeature {
  return { name, description, rules: [], roles: [], sourceRefs, flow: [] };
}

function newModule(name: string, priority: Priority, sourceRefs: string[]): DraftModule {
  return { name, priority, description: "", sourceRefs, features: [] };
}

function parseStructuredRequirements(value: unknown): DraftModule[] | null {
  const list = Array.isArray(value)
    ? value
    : typeof value === "object" && value !== null && Array.isArray((value as { requirements?: unknown }).requirements)
      ? (value as { requirements: unknown[] }).requirements
      : null;
  if (!list) return null;
  const modules: DraftModule[] = [];
  for (const rawRequirement of list) {
    if (typeof rawRequirement !== "object" || rawRequirement === null) continue;
    const req = rawRequirement as Record<string, unknown>;
    const name = typeof req.name === "string" && req.name.trim().length > 0 ? req.name.trim() : "";
    if (!name) continue;
    const priority = typeof req.priority === "string" && /^P[0-3]$/.test(req.priority) ? (req.priority as Priority) : "P1";
    const sourceRefs = Array.isArray(req.sourceRefs) ? req.sourceRefs.map(String) : [];
    const draft = newModule(name, priority, sourceRefs);
    if (typeof req.description === "string") draft.description = req.description;
    const features = Array.isArray(req.features) ? req.features : [];
    for (const rawFeature of features) {
      if (typeof rawFeature !== "object" || rawFeature === null) continue;
      const feat = rawFeature as Record<string, unknown>;
      const featureName = typeof feat.name === "string" && feat.name.trim().length > 0 ? feat.name.trim() : "";
      if (!featureName) continue;
      const featureRefs = Array.isArray(feat.sourceRefs) ? feat.sourceRefs.map(String) : [];
      const feature = newFeature(
        featureName,
        typeof feat.description === "string" ? feat.description : "",
        featureRefs
      );
      const rules = Array.isArray(feat.businessRules) ? feat.businessRules : [];
      for (const rawRule of rules) {
        if (typeof rawRule === "string") {
          feature.rules.push({ description: rawRule, sourceRefs: featureRefs });
        } else if (typeof rawRule === "object" && rawRule !== null) {
          const rule = rawRule as Record<string, unknown>;
          if (typeof rule.description === "string" && rule.description.trim().length > 0) {
            feature.rules.push({
              description: rule.description.trim(),
              sourceRefs: Array.isArray(rule.sourceRefs) ? rule.sourceRefs.map(String) : featureRefs
            });
          }
        }
      }
      feature.roles = Array.isArray(feat.roles) ? feat.roles.map(String) : [];
      if (feat.risk === "low" || feat.risk === "medium" || feat.risk === "high") feature.risk = feat.risk;
      if (Array.isArray(feat.flow)) feature.flow = feat.flow.map(String);
      draft.features.push(feature);
    }
    modules.push(draft);
  }
  return modules;
}

export function parseRequirementText(text: string, sourceLabel: string): RequirementParseResult {
  const lines = text.split(/\r?\n/);
  const modules: DraftModule[] = [];
  const unknowns: string[] = [];
  const warnings: string[] = [];
  let currentModule: DraftModule | undefined;
  let currentFeature: DraftFeature | undefined;
  let inCodeFence = false;

  const ensureModule = (name: string, priority: Priority, sourceRef: string): DraftModule => {
    const existing = modules.find((item) => item.name === name);
    if (existing) return existing;
    const moduleDraft = newModule(name, priority, [sourceRef]);
    modules.push(moduleDraft);
    return moduleDraft;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? "";
    const lineNumber = index + 1;
    const trimmed = rawLine.trim();
    const sourceRef = `${sourceLabel}#L${lineNumber}`;
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || trimmed.length === 0) continue;

    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      const headingText = heading[2] ?? "";
      if (hasUnknownMarker(headingText)) unknowns.push(`${headingText} (${sourceRef})`);
      const { priority, cleaned } = parsePriority(headingText);
      if (level <= 2 || modules.length === 0) {
        currentModule = ensureModule(cleaned, priority, sourceRef);
        currentFeature = undefined;
      } else {
        currentModule ??= ensureModule("业务需求", "P1", sourceRef);
        const feature = newFeature(cleaned, "", [sourceRef]);
        currentModule.features.push(feature);
        currentFeature = feature;
      }
      continue;
    }

    const unknownPrefix = UNKNOWN_PREFIX.exec(trimmed);
    if (unknownPrefix) {
      unknowns.push(`${unknownPrefix[1]?.trim() ?? trimmed} (${sourceRef})`);
      continue;
    }

    // Bare meta lines (without bullet): "规则: ...", "角色: ...", etc.
    if (currentFeature && !BULLET_PREFIX.test(trimmed)) {
      const bareRule = RULE_PREFIX.exec(trimmed);
      if (bareRule) {
        currentFeature.rules.push({ description: (bareRule[1] ?? "").trim(), sourceRefs: [sourceRef] });
        continue;
      }
      const bareRole = ROLE_PREFIX.exec(trimmed);
      if (bareRole) {
        currentFeature.roles = uniqueStrings([...currentFeature.roles, ...splitList(bareRole[1] ?? "")]);
        continue;
      }
      const bareRisk = RISK_PREFIX.exec(trimmed);
      if (bareRisk) {
        currentFeature.risk = (bareRisk[1]?.toLowerCase() ?? "medium") as FeatureRisk;
        continue;
      }
      const bareFlow = FLOW_PREFIX.exec(trimmed);
      if (bareFlow) {
        currentFeature.flow = (bareFlow[1] ?? "")
          .split(/\s*(?:->|→|=>)\s*/)
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
        continue;
      }
    }

    const bullet = BULLET_PREFIX.exec(trimmed);
    if (bullet) {
      const body = (bullet[1] ?? "").trim();
      if (hasUnknownMarker(body)) {
        unknowns.push(`${body} (${sourceRef})`);
        continue;
      }
      const ruleMatch = RULE_PREFIX.exec(body);
      if (ruleMatch && currentFeature) {
        currentFeature.rules.push({ description: (ruleMatch[1] ?? "").trim(), sourceRefs: [sourceRef] });
        continue;
      }
      const roleMatch = ROLE_PREFIX.exec(body);
      if (roleMatch && currentFeature) {
        currentFeature.roles = uniqueStrings([...currentFeature.roles, ...splitList(roleMatch[1] ?? "")]);
        continue;
      }
      const riskMatch = RISK_PREFIX.exec(body);
      if (riskMatch && currentFeature) {
        currentFeature.risk = (riskMatch[1]?.toLowerCase() ?? "medium") as FeatureRisk;
        continue;
      }
      const flowMatch = FLOW_PREFIX.exec(body);
      if (flowMatch && currentFeature) {
        currentFeature.flow = (flowMatch[1] ?? "")
          .split(/\s*(?:->|→|=>)\s*/)
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
        continue;
      }
      const descMatch = DESC_PREFIX.exec(body);
      if (descMatch && currentFeature) {
        currentFeature.description = uniqueStrings([currentFeature.description, (descMatch[1] ?? "").trim()]).join(" ");
        continue;
      }
      // Determine nesting from indentation: indented bullets under a feature
      // are business rules; top-level bullets under a module are features.
      const indent = rawLine.length - rawLine.trimStart().length;
      if (currentFeature && indent >= 2) {
        currentFeature.rules.push({ description: body, sourceRefs: [sourceRef] });
        continue;
      }
      currentModule ??= ensureModule("业务需求", "P1", sourceRef);
      const { cleaned: featureName } = parsePriority(body);
      const separator = /[:：]/.exec(featureName);
      const name = separator ? featureName.slice(0, separator.index).trim() : featureName;
      const description = separator ? featureName.slice(separator.index + 1).trim() : "";
      if (name.length === 0) continue;
      const feature = newFeature(name, description, [sourceRef]);
      if (separator) {
        const tail = description;
        const inlineRule = RULE_PREFIX.exec(tail);
        if (inlineRule) feature.rules.push({ description: (inlineRule[1] ?? "").trim(), sourceRefs: [sourceRef] });
      }
      currentModule.features.push(feature);
      currentFeature = feature;
      continue;
    }

    // Plain text paragraph: attach as description or module-level note.
    if (hasUnknownMarker(trimmed)) {
      unknowns.push(`${trimmed} (${sourceRef})`);
      continue;
    }
    if (currentFeature) {
      currentFeature.description = uniqueStrings([currentFeature.description, trimmed]).join(" ");
    } else if (currentModule) {
      currentModule.description = uniqueStrings([currentModule.description, trimmed]).join(" ");
    } else {
      // Business description without headings: implicit module with a
      // single implicit feature keeps the original wording intact.
      currentModule = ensureModule("业务需求", "P1", sourceRef);
      currentModule.description = uniqueStrings([currentModule.description, trimmed]).join(" ");
    }
  }

  return finalizeDraft(modules, unknowns, warnings, sourceLabel);
}

export function finalizeDraft(
  drafts: DraftModule[],
  unknowns: string[],
  warnings: string[],
  sourceLabel: string
): RequirementParseResult {
  let reqIndex = 0;
  let featureIndex = 0;
  let ruleIndex = 0;
  const requirements: RequirementModule[] = [];
  for (const draft of drafts) {
    reqIndex += 1;
    const requirementId = `REQ-${padNumber(reqIndex)}`;
    const features: RequirementFeature[] = [];
    if (draft.features.length === 0 && draft.description.trim().length > 0) {
      // Description-only module becomes one feature using its own wording.
      const feature = newFeature(draft.name, draft.description, draft.sourceRefs);
      draft.features.push(feature);
      warnings.push(`${requirementId} "${draft.name}" 未拆分出子功能，已按模块整体生成一个功能点，请人工确认`);
    }
    if (draft.features.length === 0) {
      unknowns.push(`需求模块 "${draft.name}" 未识别到功能点 (${sourceLabel})`);
      warnings.push(`${requirementId} "${draft.name}" 未识别到功能点`);
    }
    for (const feature of draft.features) {
      featureIndex += 1;
      const featureId = `FEAT-${padNumber(featureIndex)}`;
      const rules: BusinessRule[] = feature.rules.map((rule) => {
        ruleIndex += 1;
        return {
          ruleId: `RULE-${padNumber(ruleIndex)}`,
          description: rule.description,
          sourceRefs: rule.sourceRefs
        };
      });
      const risk = feature.risk ?? defaultRisk(feature.name, feature.description, rules.map((rule) => rule.description));
      const item: RequirementFeature = {
        featureId,
        name: feature.name,
        description: feature.description,
        businessRules: rules,
        roles: feature.roles,
        risk,
        sourceRefs: feature.sourceRefs
      };
      if (feature.flow.length > 0) item.flow = feature.flow;
      features.push(item);
    }
    const moduleItem: RequirementModule = {
      requirementId,
      name: draft.name,
      priority: draft.priority,
      features
    };
    if (draft.description.trim().length > 0) moduleItem.description = draft.description.trim();
    if (draft.sourceRefs.length > 0) moduleItem.sourceRefs = draft.sourceRefs;
    requirements.push(moduleItem);
  }
  const parsedFeatureCount = requirements.reduce((sum, requirement) => sum + requirement.features.length, 0);
  return { requirements, unknowns: uniqueStrings(unknowns), warnings, parsedFeatureCount };
}

export interface LoadedRequirementSource {
  label: string;
  text?: string;
  structured?: unknown;
  warnings: string[];
  unknowns: string[];
}

const SUPPORTED_TEXT_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);
const UNSUPPORTED_EXTENSIONS = new Set([".docx", ".doc", ".pdf"]);

export async function loadRequirementSource(source: RequirementSourceInput, index: number): Promise<LoadedRequirementSource> {
  const warnings: string[] = [];
  const unknowns: string[] = [];
  if (source.filePath !== undefined) {
    const absolute = path.resolve(source.filePath);
    const ext = path.extname(absolute).toLowerCase();
    const label = path.basename(absolute) || `source-${index + 1}`;
    if (UNSUPPORTED_EXTENSIONS.has(ext)) {
      const message = `需求资料 ${label} 为 ${ext} 格式，当前环境未集成二进制文档解析器，请转换为 Markdown/文本或 JSON 后重试`;
      warnings.push(message);
      unknowns.push(message);
      return { label, warnings, unknowns };
    }
    let content: string;
    try {
      content = await readFile(absolute, "utf8");
    } catch (cause) {
      const message = `无法读取需求文件 ${absolute}: ${cause instanceof Error ? cause.message : String(cause)}`;
      warnings.push(message);
      unknowns.push(message);
      return { label, warnings, unknowns };
    }
    if (ext === ".json") {
      try {
        return { label, structured: JSON.parse(content) as unknown, warnings, unknowns };
      } catch {
        warnings.push(`需求文件 ${label} 不是合法 JSON，已按纯文本解析`);
        return { label, text: content, warnings, unknowns };
      }
    }
    if (!SUPPORTED_TEXT_EXTENSIONS.has(ext) && ext.length > 0) {
      warnings.push(`需求文件 ${label} 扩展名 ${ext} 未明确支持，已按纯文本解析`);
    }
    return { label, text: content, warnings, unknowns };
  }
  if (typeof source.text === "string") {
    const label = source.label ?? `input-${index + 1}`;
    const trimmed = source.text.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return { label, structured: JSON.parse(trimmed) as unknown, warnings, unknowns };
      } catch {
        return { label, text: source.text, warnings, unknowns };
      }
    }
    return { label, text: source.text, warnings, unknowns };
  }
  warnings.push(`需求来源 #${index + 1} 未提供 filePath 或 text`);
  return { label: `source-${index + 1}`, warnings, unknowns };
}
