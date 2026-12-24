import { loadKnowledge, type ControlMatchingRules, type SecurityCapabilityRule } from "../../knowledge/index.js";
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

export type ControlMatchConfidence = "high" | "medium" | "low";

export type ControlMatchCode =
  | "matched"
  | "generic_fallback"
  | "ambiguous"
  | "below_threshold"
  | "no_match"
  | "no_element"
  | "no_page";

export interface ControlMatch {
  element?: PageElement;
  score: number;
  confidence: ControlMatchConfidence;
  code: ControlMatchCode;
  reason: string;
  candidates?: number;
}

type LabelMatchKind = "exact" | "contains" | "tokens";

interface LabelMatch {
  score: number;
  kind: LabelMatchKind;
}

function controlMatchingConfig(): ControlMatchingRules {
  return loadKnowledge().workflow.controlMatching;
}

/**
 * Control label matching against feature text. Independent from the legacy
 * `labelScore` used by feature↔page mapping so A2 behavior stays unchanged.
 *   exact normalized label     -> 1.0
 *   contains (label >= 2 chars) -> 0.85
 *   token overlap               -> min(0.8, shared / min(labelTokens, featureTokens))
 * Short (single character) labels are downgraded.
 */
function matchLabelToFeature(featureName: string, label: string): LabelMatch | undefined {
  const text = normalizeText(featureName);
  const candidate = normalizeText(label);
  if (candidate.length === 0 || text.length === 0) return undefined;
  if (text === candidate) return { score: 1, kind: "exact" };
  const shortLabel = candidate.length < 2;
  if (!shortLabel && (text.includes(candidate) || candidate.includes(text))) {
    return { score: 0.85, kind: "contains" };
  }
  const featureTokens = new Set(tokenize(featureName));
  const labelTokens = Array.from(new Set(tokenize(label)));
  if (featureTokens.size === 0 || labelTokens.length === 0) return undefined;
  let shared = 0;
  for (const token of labelTokens) {
    if (featureTokens.has(token)) shared += 1;
  }
  if (shared === 0) return undefined;
  const ratio = shared / Math.max(1, Math.min(labelTokens.length, featureTokens.size));
  const score = Math.min(0.8, ratio) * (shortLabel ? 0.4 : 1);
  if (score <= 0) return undefined;
  return { score: Number(score.toFixed(4)), kind: "tokens" };
}

function confidenceForScore(score: number, config: ControlMatchingRules): ControlMatchConfidence {
  if (score >= config.highThreshold) return "high";
  if (score >= config.mediumThreshold) return "medium";
  return "low";
}

function matchKindLabel(kind: LabelMatchKind): string {
  switch (kind) {
    case "exact":
      return "标签完全一致";
    case "contains":
      return "标签包含于功能文本";
    default:
      return "关键词 Token 重叠";
  }
}

interface ScoredElement {
  element: PageElement;
  match: LabelMatch;
}

function scoreElements(elements: PageElement[], featureName: string): ScoredElement[] {
  const scored: ScoredElement[] = [];
  for (const element of elements) {
    const match = matchLabelToFeature(featureName, element.label);
    if (match !== undefined) scored.push({ element, match });
  }
  scored.sort((left, right) => right.match.score - left.match.score);
  return scored;
}

function isLowConfidenceMatch(match: ControlMatch): boolean {
  return match.code === "ambiguous" || match.code === "below_threshold" || match.code === "no_match";
}

/** Exported helper used by scenario/case generators to flag low-confidence control matches. */
export function hasLowConfidenceControl(match: ControlMatch | undefined): boolean {
  return match !== undefined && isLowConfidenceMatch(match);
}

/**
 * Selects the input control whose label best matches the feature text.
 * Never falls back to the first input: unmatched / low-confidence controls
 * return no element so the caller can exclude or mark the scenario unsupported.
 */
export function matchInput(page: ExploredPage | undefined, featureName: string): ControlMatch {
  if (!page) return { score: 0, confidence: "low", code: "no_page", reason: "未匹配到页面，无法定位输入框" };
  const inputs = page.elements.filter(isFillableInput);
  if (inputs.length === 0) return { score: 0, confidence: "low", code: "no_element", reason: "页面未发现可填写的输入框" };
  const config = controlMatchingConfig();
  const scored = scoreElements(inputs, featureName);
  if (scored.length === 0) {
    return {
      score: 0,
      confidence: "low",
      code: "no_match",
      reason: `输入框标签与功能文本无匹配（共 ${inputs.length} 个候选，未自动选择首个输入框）`,
      candidates: inputs.length
    };
  }
  const best = scored[0]!;
  const second = scored[1];
  if (second !== undefined && best.match.score - second.match.score < config.ambiguityGap) {
    return {
      score: best.match.score,
      confidence: "low",
      code: "ambiguous",
      reason: `多个输入框匹配度接近（「${best.element.label}」${best.match.score.toFixed(2)} / 「${second.element.label}」${second.match.score.toFixed(2)}），无法确定唯一输入框`,
      candidates: scored.length
    };
  }
  const confidence = confidenceForScore(best.match.score, config);
  if (confidence === "low") {
    return {
      score: best.match.score,
      confidence,
      code: "below_threshold",
      reason: `输入框「${best.element.label}」匹配得分 ${best.match.score.toFixed(2)} 低于阈值 ${config.mediumThreshold.toFixed(2)}`,
      candidates: scored.length
    };
  }
  return {
    element: best.element,
    score: best.match.score,
    confidence,
    code: "matched",
    reason: `输入框「${best.element.label}」匹配（${matchKindLabel(best.match.kind)}，得分 ${best.match.score.toFixed(2)}）`,
    candidates: scored.length
  };
}

export function findUpload(page: ExploredPage | undefined): PageElement | undefined {
  return page?.elements.find((element) => element.type === "upload" && element.selector !== undefined);
}

export function findDownload(page: ExploredPage | undefined): PageElement | undefined {
  return page?.elements.find((element) => element.type === "download" && element.selector !== undefined);
}

const GENERIC_SUBMIT = ["保存", "提交", "上传", "登录", "确定", "确认", "创建", "新增", "添加", "发送", "save", "submit", "login", "create"];

function isDestructiveButtonLabel(label: string): boolean {
  const workflow = loadKnowledge().workflow;
  return includesAnyKeyword(label, workflow.destructiveKeywords) || includesAnyKeyword(label, workflow.deleteKeywords);
}

/**
 * Selects the primary action button. Destructive controls are never eligible.
 * Low-confidence / ambiguous matches return no element. The generic submit
 * keyword fallback only applies when exactly one eligible button matches and
 * the feature text itself has no delete/logout semantics (confidence: medium).
 */
export function matchPrimaryButton(page: ExploredPage | undefined, featureName: string): ControlMatch {
  if (!page) return { score: 0, confidence: "low", code: "no_page", reason: "未匹配到页面，无法定位主操作按钮" };
  const buttons = page.elements.filter(
    (element) =>
      element.type === "button" &&
      !element.disabled &&
      element.selector !== undefined &&
      element.risk !== "destructive" &&
      !isDestructiveButtonLabel(element.label)
  );
  if (buttons.length === 0) return { score: 0, confidence: "low", code: "no_element", reason: "页面未发现可用的非破坏性按钮" };
  const config = controlMatchingConfig();
  const scored = scoreElements(buttons, featureName);
  const best = scored[0];
  const second = scored[1];
  if (best !== undefined && second !== undefined && best.match.score - second.match.score < config.ambiguityGap) {
    return {
      score: best.match.score,
      confidence: "low",
      code: "ambiguous",
      reason: `多个按钮匹配度接近（「${best.element.label}」${best.match.score.toFixed(2)} / 「${second.element.label}」${second.match.score.toFixed(2)}），无法确定唯一主操作按钮`,
      candidates: scored.length
    };
  }
  if (best !== undefined) {
    const confidence = confidenceForScore(best.match.score, config);
    if (confidence !== "low") {
      return {
        element: best.element,
        score: best.match.score,
        confidence,
        code: "matched",
        reason: `主操作按钮「${best.element.label}」匹配（${matchKindLabel(best.match.kind)}，得分 ${best.match.score.toFixed(2)}）`,
        candidates: scored.length
      };
    }
  }
  const workflow = loadKnowledge().workflow;
  const featureHasDestructive = includesAnyKeyword(featureName, [
    ...workflow.destructiveKeywords,
    ...workflow.deleteKeywords
  ]);
  const generic = buttons.filter((element) => includesAnyKeyword(element.label, GENERIC_SUBMIT));
  if (config.allowGenericButtonFallback && !featureHasDestructive) {
    if (generic.length === 1) {
      const element = generic[0]!;
      return {
        element,
        score: Math.min(0.7, Math.max(config.mediumThreshold + 0.05, 0.6)),
        confidence: "medium",
        code: "generic_fallback",
        reason: `未找到与功能直接匹配的按钮，回退到唯一通用提交按钮「${element.label}」（置信度 medium）`,
        candidates: generic.length
      };
    }
    if (generic.length > 1) {
      return {
        score: best?.match.score ?? 0,
        confidence: "low",
        code: "ambiguous",
        reason: `未找到与功能直接匹配的按钮，且存在多个通用提交按钮（${generic.map((element) => `「${element.label}」`).join("、")}），无法确定主操作按钮`,
        candidates: generic.length
      };
    }
  }
  if (best !== undefined) {
    return {
      score: best.match.score,
      confidence: "low",
      code: "below_threshold",
      reason: `按钮「${best.element.label}」匹配得分 ${best.match.score.toFixed(2)} 低于阈值 ${config.mediumThreshold.toFixed(2)}`,
      candidates: scored.length
    };
  }
  return {
    score: 0,
    confidence: "low",
    code: "no_match",
    reason: `未找到与功能匹配的主操作按钮（共 ${buttons.length} 个候选，未自动选择）`,
    candidates: buttons.length
  };
}

const TEXT_ANCHOR_TYPES = ["menu", "tab", "button", "link"];

function safeTextAnchors(page: ExploredPage): PageElement[] {
  const anchors: PageElement[] = [];
  for (const type of TEXT_ANCHOR_TYPES) {
    for (const element of page.elements) {
      if (
        element.type === type &&
        element.risk === "safe" &&
        element.label.trim().length >= 2 &&
        !element.disabled &&
        element.selector !== undefined
      ) {
        anchors.push(element);
      }
    }
  }
  return anchors;
}

/**
 * Picks a safe text assertion anchor. Prefers anchors matching the feature
 * text; when nothing matches it returns the generic first safe anchor with
 * confidence "low" (stage 4/5 use this to judge assertion strength).
 */
export function matchTextAnchor(page: ExploredPage | undefined, featureName: string): ControlMatch {
  if (!page) return { score: 0, confidence: "low", code: "no_page", reason: "未匹配到页面，无法定位文本锚点" };
  const anchors = safeTextAnchors(page);
  if (anchors.length === 0) return { score: 0, confidence: "low", code: "no_element", reason: "页面未发现安全的文本锚点控件" };
  const config = controlMatchingConfig();
  if (normalizeText(featureName).length > 0) {
    const scored = scoreElements(anchors, featureName);
    const best = scored[0];
    const second = scored[1];
    if (best !== undefined) {
      if (second !== undefined && best.match.score - second.match.score < config.ambiguityGap) {
        return {
          score: best.match.score,
          confidence: "low",
          code: "ambiguous",
          reason: `多个文本锚点匹配度接近（「${best.element.label}」${best.match.score.toFixed(2)} / 「${second.element.label}」${second.match.score.toFixed(2)}），无法确定唯一文本锚点`,
          candidates: scored.length
        };
      }
      const confidence = confidenceForScore(best.match.score, config);
      if (confidence !== "low") {
        return {
          element: best.element,
          score: best.match.score,
          confidence,
          code: "matched",
          reason: `文本锚点「${best.element.label}」匹配（${matchKindLabel(best.match.kind)}，得分 ${best.match.score.toFixed(2)}）`,
          candidates: scored.length
        };
      }
    }
  }
  const generic = anchors[0]!;
  return {
    element: generic,
    score: 0,
    confidence: "low",
    code: "generic_fallback",
    reason: `仅页面通用锚点「${generic.label}」（未与功能文本匹配）`,
    candidates: anchors.length
  };
}

/** Legacy compatibility wrappers (no first-input fallback anymore). */
export function findInput(page: ExploredPage | undefined, featureName: string): PageElement | undefined {
  return matchInput(page, featureName).element;
}

export function findPrimaryButton(page: ExploredPage | undefined, featureName: string): PageElement | undefined {
  return matchPrimaryButton(page, featureName).element;
}

/** Safe on-page text label used for a deterministic text assertion (legacy generic anchor). */
export function textAnchor(page: ExploredPage | undefined): PageElement | undefined {
  if (!page) return undefined;
  return safeTextAnchors(page)[0];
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
