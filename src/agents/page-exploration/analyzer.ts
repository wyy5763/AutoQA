import type { FeatureMap, PageBaseline, PageFeature } from "../../explorer/types.js";
import { loadKnowledge } from "../../knowledge/index.js";
import { includesAnyKeyword, padNumber, uniqueStrings } from "../base/text.js";
import type {
  ApiObservationRecord,
  BusinessFlowRecord,
  ExploredPage,
  PageElement,
  PageExploration,
  PageFeatureRecord,
  PageType
} from "./types.js";

const ASSET_EXTENSION = /\.(?:png|jpe?g|gif|svg|ico|css|js|map|woff2?|ttf|eot|zip|rar|7z|mp4|mp3|pdf)$/i;

const LOGOUT_LABEL = /(退出登录|退出|注销|登出|logout|sign\s*out|signout)/i;

function pageText(page: PageBaseline): string {
  // Logout/exit menu labels contain "登录" as a substring; they must not turn
  // an ordinary page into an AUTH (login) page.
  const labels = page.features
    .map((feature) => feature.label)
    .filter((label) => !LOGOUT_LABEL.test(label))
    .join(" ");
  return `${page.title} ${page.route} ${labels}`;
}

function capabilitySet(page: PageBaseline): Set<string> {
  const capabilities = new Set<string>();
  for (const feature of page.features) {
    if (feature.type === "upload") capabilities.add("upload");
    if (feature.type === "download") capabilities.add("download");
    if (feature.type === "input") capabilities.add("input");
    if (feature.type === "button") capabilities.add("submit");
    if (feature.type === "button" || feature.type === "link" || feature.type === "tab" || feature.type === "menu") {
      capabilities.add("list");
    }
  }
  return capabilities;
}

/**
 * Deterministic page-type classification driven by knowledge/page-patterns.
 * AI suggestions are only accepted for pages that stay UNKNOWN here.
 */
export function classifyPageType(page: PageBaseline): PageType {
  const knowledge = loadKnowledge().pageTypes;
  const route = `${page.route} ${page.url}`.toLowerCase();
  const text = pageText(page);
  const capabilities = capabilitySet(page);
  const actionLabels = page.features.map((feature) => feature.label);
  for (const rule of knowledge.detection) {
    if (rule.urlPatterns?.some((pattern) => route.includes(pattern.toLowerCase()))) return rule.pageType as PageType;
    if (rule.labelPatterns && rule.labelPatterns.some((pattern) => text.toLowerCase().includes(pattern.toLowerCase()))) {
      return rule.pageType as PageType;
    }
    if (rule.actionPatterns && rule.actionPatterns.length > 0) {
      const hits = new Set<string>();
      for (const pattern of rule.actionPatterns) {
        if (actionLabels.some((label) => label.toLowerCase().includes(pattern.toLowerCase()))) hits.add(pattern);
      }
      if (hits.size >= (rule.minActionHits ?? 1)) return rule.pageType as PageType;
    }
    if (rule.capabilities && rule.capabilities.every((capability) => capabilities.has(capability))) {
      return rule.pageType as PageType;
    }
  }
  return "UNKNOWN";
}

export function classifyElementRisk(label: string, type: string): "safe" | "caution" | "destructive" {
  const knowledge = loadKnowledge().workflow;
  const text = label;
  if (includesAnyKeyword(text, knowledge.destructiveKeywords)) return "destructive";
  if (includesAnyKeyword(text, knowledge.cautionKeywords)) return "caution";
  if (type === "upload") return "caution";
  return "safe";
}

function classifyFeatureRisk(feature: PageFeature): "safe" | "caution" | "destructive" {
  if (feature.type === "api") return "safe";
  return classifyElementRisk(feature.label, feature.type);
}

function buildFlows(page: PageBaseline, pageId: string, pageType: PageType): BusinessFlowRecord[] {
  const labels = uniqueStrings(
    page.features
      .filter((feature) => feature.type === "button" || feature.type === "link" || feature.type === "tab")
      .map((feature) => feature.label)
  );
  if (labels.length === 0) return [];
  const knowledge = loadKnowledge().workflow;
  const actionLabels = labels.filter(
    (label) =>
      includesAnyKeyword(label, knowledge.writeKeywords) ||
      includesAnyKeyword(label, knowledge.deleteKeywords) ||
      includesAnyKeyword(label, knowledge.primaryActionKeywords)
  );
  const steps = actionLabels.length > 0 ? actionLabels : labels.slice(0, 5);
  const name =
    pageType === "CRUD_LIST" || pageType === "CRUD"
      ? "新增/编辑/删除主流程"
      : pageType === "AUTH"
        ? "登录认证流程"
        : `${page.title || page.route} 主要交互流程`;
  return [{ flowId: `${pageId}-FLOW-01`, name, steps }];
}

export interface BuildPageExplorationOptions {
  projectId: string;
  generatedAt: string;
  featureMap: FeatureMap;
  snapshotPaths?: string[];
  featureMapRef?: string;
}

export function buildPageExploration(options: BuildPageExplorationOptions): { exploration: PageExploration; warnings: string[] } {
  const { featureMap, projectId, generatedAt } = options;
  const warnings: string[] = [];
  const exploredRoutes = new Set(featureMap.pages.map((page) => normalizeRouteKey(page.route || page.url)));
  const startOrigin = originOf(featureMap.pages[0]?.url ?? featureMap.source?.requestedUrls?.[0] ?? "");
  const pages: ExploredPage[] = [];
  let pageIndex = 0;
  let elementIndex = 0;
  let featureIndex = 0;
  let discoveredLinks: Array<{ url: string; route: string }> = [];

  for (const page of featureMap.pages) {
    pageIndex += 1;
    const pageId = `PAGE-${padNumber(pageIndex)}`;
    const pageType = classifyPageType(page);
    const elements: PageElement[] = [];
    const features: PageFeatureRecord[] = [];
    for (const feature of page.features) {
      if (feature.type === "api") continue;
      elementIndex += 1;
      const risk = classifyFeatureRisk(feature);
      const element: PageElement = {
        elementId: `ELEM-${padNumber(elementIndex)}`,
        type: feature.type,
        label: feature.label,
        risk
      };
      if (feature.selector) element.selector = feature.selector;
      if (feature.route ?? page.route) element.route = feature.route ?? page.route;
      if (feature.disabled === true) element.disabled = true;
      elements.push(element);
      featureIndex += 1;
      const featureRecord: PageFeatureRecord = {
        featureId: `${pageId}-F${padNumber(features.length + 1, 2)}`,
        name: feature.label,
        type: feature.type,
        risk,
        elementId: element.elementId
      };
      if (feature.selector) featureRecord.selector = feature.selector;
      if (feature.context) featureRecord.context = feature.context;
      if (feature.href) featureRecord.href = feature.href;
      features.push(featureRecord);
    }
    const apiObservations: ApiObservationRecord[] = page.apiEndpoints.map((endpoint) => ({
      method: endpoint.method,
      path: endpoint.path,
      status: endpoint.status
    }));
    const errors = page.errors.filter((error) => error.trim().length > 0);
    let explorationStatus: ExploredPage["explorationStatus"] = "completed";
    let unexploredReason: string | undefined;
    if (errors.length > 0) {
      const onlyGotoError = elements.length === 0;
      explorationStatus = onlyGotoError ? "failed" : "partial";
      unexploredReason = errors.join("; ");
      warnings.push(`${pageId} ${page.route} 探索${onlyGotoError ? "失败" : "不完整"}：${unexploredReason}`);
    }
    const explored: ExploredPage = {
      pageId,
      name: page.title || page.route || page.url,
      url: page.route || page.url,
      pageType,
      features,
      elements,
      businessFlows: buildFlows(page, pageId, pageType),
      apiObservations,
      explorationStatus
    };
    if (unexploredReason !== undefined) explored.unexploredReason = unexploredReason;
    pages.push(explored);

    for (const link of page.links) {
      const route = normalizeLinkRoute(link, startOrigin);
      if (!route) continue;
      if (exploredRoutes.has(normalizeRouteKey(route))) continue;
      if (ASSET_EXTENSION.test(route)) continue;
      if (!discoveredLinks.some((item) => normalizeRouteKey(item.route) === normalizeRouteKey(route))) {
        discoveredLinks.push({ url: link, route });
      }
    }
  }

  // Discovered but unvisited same-origin links are reported as unexplored
  // pages with an explicit reason (never silently dropped).
  discoveredLinks = discoveredLinks.slice(0, 30);
  for (const link of discoveredLinks) {
    pageIndex += 1;
    const pageId = `PAGE-${padNumber(pageIndex)}`;
    const segment = link.route.split("/").filter(Boolean).pop() ?? link.route;
    pages.push({
      pageId,
      name: segment,
      url: link.route,
      pageType: "UNKNOWN",
      features: [],
      elements: [],
      businessFlows: [],
      apiObservations: [],
      explorationStatus: "unexplored",
      unexploredReason: "页面链接已发现但未访问：超出探索页数/深度上限或被 Explorer 过滤规则跳过"
    });
  }

  const exploredPages = pages.filter((page) => page.explorationStatus === "completed" || page.explorationStatus === "partial").length;
  const unexploredPages = pages.filter(
    (page) => page.explorationStatus === "unexplored" || page.explorationStatus === "failed"
  ).length;
  if (unexploredPages > 0) {
    warnings.push(`共发现 ${pages.length} 个页面，已探索 ${exploredPages} 个，未探索/失败 ${unexploredPages} 个`);
  }
  const exploration: PageExploration = {
    schemaVersion: 1,
    projectId,
    generatedAt,
    source: {
      runtimeVersion: featureMap.runtimeVersion ?? "unknown",
      requestedUrls: featureMap.source?.requestedUrls ?? [],
      featureMapFile: options.featureMapRef ?? null,
      collectApi: featureMap.source?.collectApi ?? false,
      expandMenus: featureMap.source?.expandMenus ?? false
    },
    pages,
    coverage: {
      discoveredPages: pages.length,
      exploredPages,
      unexploredPages
    },
    warnings: uniqueStrings(warnings)
  };
  return { exploration, warnings: exploration.warnings };
}

export interface PageTypeSuggestion {
  pageTypes: Array<{ url: string; pageType: PageType; confidence?: string; reason?: string }>;
  warnings: string[];
}

/** AI suggestions may only fill pages whose deterministic type is UNKNOWN. */
export function applyPageTypeSuggestion(
  exploration: PageExploration,
  suggestion: PageTypeSuggestion,
  _traceNote: string
): { applied: number; warnings: string[] } {
  const warnings: string[] = [];
  let applied = 0;
  for (const page of exploration.pages) {
    if (page.pageType !== "UNKNOWN" || page.explorationStatus === "unexplored") continue;
    const match = suggestion.pageTypes.find(
      (item) => normalizeRouteKey(item.url) === normalizeRouteKey(page.url) || normalizeRouteKey(page.url).includes(normalizeRouteKey(item.url))
    );
    if (!match) continue;
    page.pageType = match.pageType;
    applied += 1;
  }
  warnings.push(...suggestion.warnings);
  return { applied, warnings: uniqueStrings(warnings) };
}

function originOf(value: string): string | undefined {
  try {
    const parsed = new URL(value);
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function normalizeLinkRoute(link: string, startOrigin: string | undefined): string | undefined {
  try {
    const parsed = new URL(link, startOrigin ?? "http://localhost");
    if (!/^https?:$/.test(parsed.protocol)) return undefined;
    if (startOrigin && parsed.origin !== startOrigin) return undefined;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return undefined;
  }
}

export function normalizeRouteKey(route: string): string {
  const trimmed = route.split("?")[0] ?? route;
  if (trimmed.length > 1 && trimmed.endsWith("/")) return trimmed.slice(0, -1);
  return trimmed || "/";
}
