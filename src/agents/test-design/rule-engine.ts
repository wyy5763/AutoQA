import { loadKnowledge, type SecurityCapabilityRule } from "../../knowledge/index.js";
import { includesAnyKeyword, normalizeText, tokenize } from "../base/text.js";
import type {
  ExploredPage,
  FlattenedFeature,
  PageElement,
  PageExploration,
  RequirementAnalysis,
  RequirementFeature,
  RequirementModule,
  TestScenario
} from "./types.js";

export function flattenFeatures(analysis: RequirementAnalysis): FlattenedFeature[] {
  const result: FlattenedFeature[] = [];
  for (const requirement of analysis.requirements) {
    for (const feature of requirement.features) {
      result.push({ requirement, feature });
    }
  }
  return result;
}

export function findFeature(analysis: RequirementAnalysis, featureId: string): FlattenedFeature | undefined {
  for (const requirement of analysis.requirements) {
    const feature = requirement.features.find((item) => item.featureId === featureId);
    if (feature) return { requirement, feature };
  }
  return undefined;
}

export function featureText(requirement: RequirementFeature | RequirementModule, feature?: RequirementFeature): string {
  if (feature === undefined) {
    const module = requirement as RequirementModule;
    return `${module.name} ${module.description ?? ""}`;
  }
  const rules = feature.businessRules.map((rule) => rule.description).join(" ");
  return `${feature.name} ${feature.description} ${rules} ${feature.flow?.join(" ") ?? ""}`;
}

function labelScore(featureName: string, label: string): number {
  if (label.trim().length === 0) return 0;
  if (normalizeText(featureName) === normalizeText(label)) return 1;
  if (featureName.includes(label) || label.includes(featureName)) return 0.85;
  const nameTokens = new Set(tokenize(featureName));
  const labelTokens = tokenize(label);
  if (nameTokens.size === 0 || labelTokens.length === 0) return 0;
  let shared = 0;
  for (const token of new Set(labelTokens)) {
    if (nameTokens.has(token)) shared += 1;
  }
  if (shared === 0) return 0;
  return Math.min(1, shared / Math.max(nameTokens.size, 2));
}

const PAGE_TYPE_HINTS: Record<string, string[]> = {
  AUTH: ["登录", "注册", "认证", "login", "signin"],
  UPLOAD: ["上传", "附件", "upload"],
  DOWNLOAD: ["下载", "导出", "download", "export"],
  WORKFLOW: ["审批", "审核", "流转", "workflow"],
  DASHBOARD: ["仪表盘", "概览", "统计", "dashboard"],
  DETAIL: ["详情", "detail"]
};

/** Deterministic feature ↔ page mapping based on label/name token overlap. */
export function matchFeatureToPage(
  requirement: RequirementFeature | RequirementModule,
  feature: RequirementFeature | undefined,
  pages: ExploredPage[]
): { page: ExploredPage; score: number } | undefined {
  const featureName = feature?.name ?? (requirement as RequirementModule).name;
  const description = feature?.description ?? (requirement as RequirementModule).description ?? "";
  let best: { page: ExploredPage; score: number } | undefined;
  for (const page of pages) {
    if (page.explorationStatus === "unexplored" || page.explorationStatus === "failed") continue;
    let score = 0;
    score = Math.max(score, labelScore(featureName, page.name));
    for (const element of page.elements) {
      score = Math.max(score, labelScore(featureName, element.label));
    }
    const hints = PAGE_TYPE_HINTS[page.pageType];
    if (hints && hints.some((hint) => includesAnyKeyword(featureName, [hint]) || includesAnyKeyword(description, [hint]))) {
      score = Math.max(score, 0.55);
    }
    if (score < 0.34) continue;
    if (!best || score > best.score) best = { page, score };
  }
  return best;
}

export function isWriteFeature(feature: RequirementFeature): boolean {
  const knowledge = loadKnowledge().workflow;
  const rules = feature.businessRules.map((rule) => rule.description).join(" ");
  return includesAnyKeyword(`${feature.name} ${feature.description} ${rules}`, knowledge.writeKeywords);
}

export function isDeleteFeature(feature: RequirementFeature): boolean {
  const knowledge = loadKnowledge().workflow;
  const rules = feature.businessRules.map((rule) => rule.description).join(" ");
  return includesAnyKeyword(`${feature.name} ${feature.description} ${rules}`, knowledge.deleteKeywords);
}

/**
 * Security capabilities triggered by page capability + requirement keywords,
 * following knowledge/security-rules/security-triggers.json.
 */
export function matchedSecurityCapabilities(
  requirement: RequirementModule,
  feature: RequirementFeature,
  page: ExploredPage | undefined
): SecurityCapabilityRule[] {
  const knowledge = loadKnowledge();
  const combined = `${featureText(feature)} ${feature.roles.join(" ")} ${requirement.name}`;
  const matched: SecurityCapabilityRule[] = [];
  for (const rule of knowledge.securityTriggers.capabilities) {
    const keywordMatch = rule.keywords?.some((keyword) => includesAnyKeyword(combined, [keyword])) ?? false;
    const pageTypeMatch = page !== undefined && (rule.pageTypes?.includes(page.pageType) ?? false);
    const elementMatch =
      page !== undefined && rule.elementTypes?.some((type) => page.elements.some((element) => element.type === type)) === true;
    if (pageTypeMatch) {
      matched.push(rule);
      continue;
    }
    if (elementMatch && keywordMatch) {
      matched.push(rule);
      continue;
    }
    if (!rule.pageTypes && !rule.elementTypes && keywordMatch) {
      matched.push(rule);
    }
  }
  return matched;
}

export function hasCapability(requirement: RequirementModule, feature: RequirementFeature, page: ExploredPage | undefined, capability: string): boolean {
  return matchedSecurityCapabilities(requirement, feature, page).some((rule) => rule.capability === capability);
}

function isFillableInput(element: PageElement): boolean {
  if (element.type !== "input") return false;
  const selector = element.selector ?? "";
  return /^(input|textarea)/i.test(selector);
}

export function findInput(page: ExploredPage | undefined, featureName: string): PageElement | undefined {
  if (!page) return undefined;
  const inputs = page.elements.filter(isFillableInput);
  if (inputs.length === 0) return undefined;
  let best: { element: PageElement; score: number } | undefined;
  for (const element of inputs) {
    const score = labelScore(featureName, element.label);
    if (score > 0 && (!best || score > best.score)) best = { element, score };
  }
  return best?.element ?? inputs[0];
}

export function findUpload(page: ExploredPage | undefined): PageElement | undefined {
  return page?.elements.find((element) => element.type === "upload" && element.selector !== undefined);
}

export function findDownload(page: ExploredPage | undefined): PageElement | undefined {
  return page?.elements.find((element) => element.type === "download" && element.selector !== undefined);
}

const GENERIC_SUBMIT = ["保存", "提交", "上传", "登录", "确定", "确认", "创建", "新增", "添加", "发送", "save", "submit", "login", "create"];

export function findPrimaryButton(page: ExploredPage | undefined, featureName: string): PageElement | undefined {
  if (!page) return undefined;
  const buttons = page.elements.filter(
    (element) => element.type === "button" && !element.disabled && element.selector !== undefined && element.risk !== "destructive"
  );
  if (buttons.length === 0) return undefined;
  let best: { element: PageElement; score: number } | undefined;
  for (const element of buttons) {
    const score = labelScore(featureName, element.label);
    if (score > 0 && (!best || score > best.score)) best = { element, score };
  }
  if (best) return best.element;
  return buttons.find((element) => includesAnyKeyword(element.label, GENERIC_SUBMIT));
}

/** Safe on-page text label used for a deterministic text assertion. */
export function textAnchor(page: ExploredPage | undefined): PageElement | undefined {
  if (!page) return undefined;
  const preferredTypes = ["menu", "tab", "button", "link"];
  for (const type of preferredTypes) {
    const found = page.elements.find(
      (element) =>
        element.type === type &&
        element.risk === "safe" &&
        element.label.trim().length >= 2 &&
        !element.disabled &&
        element.selector !== undefined
    );
    if (found) return found;
  }
  return undefined;
}

export function cssTarget(selector: string): string {
  return `css:${selector}`;
}

export function scenarioDimensionKey(scenario: TestScenario): string {
  const pageId = scenario.pageId ?? "-";
  return `${scenario.featureId}|${scenario.dimension}|${normalizeText(scenario.title)}|${pageId}`;
}

export function exclusionKey(exclusion: { featureId: string; dimension: string }): string {
  return `${exclusion.featureId}|${exclusion.dimension}`;
}

export function featurePageMap(
  analysis: RequirementAnalysis,
  exploration: PageExploration
): Map<string, ExploredPage> {
  const pages = exploration.pages;
  const map = new Map<string, ExploredPage>();
  for (const { requirement, feature } of flattenFeatures(analysis)) {
    const matched = matchFeatureToPage(requirement, feature, pages);
    if (matched) map.set(feature.featureId, matched.page);
  }
  return map;
}
