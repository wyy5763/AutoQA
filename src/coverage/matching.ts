import { createHash } from "node:crypto";
import type { FeatureLike, FeatureMapInput, NormalizedFeature } from "./types.js";

export const DEFAULT_THRESHOLDS = {
  covered: 0.72,
  mapped: 0.55,
  ambiguous: 0.45,
  requirement: 0.6
} as const;

export const TYPE_LABELS: Record<string, string> = {
  menu: "菜单",
  tab: "页签",
  button: "按钮",
  link: "链接",
  input: "输入/筛选",
  upload: "上传",
  download: "下载",
  api: "接口"
};

export function normalizeLabel(value: unknown): string {
  return String(value == null ? "" : value)
    .replace(/[\u200b-\u200f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[·、，,。．.：:；;！!？?（）()【】\[\]{}"'`~^*+=|\\\/<>@#$%&_-]/g, "")
    .trim();
}

export function tokenize(value: unknown): string[] {
  const normalized = normalizeLabel(value);
  if (!normalized) return [];
  const latin = normalized.match(/[a-z0-9_]+/g) ?? [];
  const cjkSegments = normalized.match(/[\u3400-\u9fff]+/g) ?? [];
  const words: string[] = [];
  for (const segment of cjkSegments) {
    if (segment.length === 1) words.push(segment);
    for (let i = 0; i + 1 < segment.length; i += 1) {
      words.push(segment.slice(i, i + 2));
    }
  }
  return Array.from(
    new Set([normalized, ...latin.filter((word) => word.length > 1), ...words])
  );
}

function getExpandedTokens(
  value: unknown,
  aliases: Record<string, string[] | string> = {}
): Set<string> {
  const tokens = new Set(tokenize(value));
  const normalized = normalizeLabel(value);
  if (!normalized) return tokens;
  for (const [canonical, list] of Object.entries(aliases)) {
    const terms = [canonical, ...(Array.isArray(list) ? list : String(list || "").split(/[|,，]/))]
      .map(normalizeLabel)
      .filter(Boolean);
    const hit = terms.some(
      (term) => normalized.includes(term) || term.includes(normalized)
    );
    if (hit) {
      for (const term of terms) {
        for (const token of tokenize(term)) tokens.add(token);
      }
    }
  }
  return tokens;
}

export function similarity(
  a: unknown,
  b: unknown,
  aliases: Record<string, string[] | string> = {}
): number {
  const na = normalizeLabel(a);
  const nb = normalizeLabel(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = getExpandedTokens(a, aliases);
  const tb = getExpandedTokens(b, aliases);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const token of ta) if (tb.has(token)) inter += 1;
  if (!inter) return 0;
  const asymmetric = inter / Math.max(1, Math.min(ta.size, tb.size));
  const jaccard = inter / (ta.size + tb.size - inter);
  let score = 0.7 * asymmetric + 0.3 * jaccard;
  if (
    (na.length >= 2 && nb.includes(na)) ||
    (nb.length >= 2 && na.includes(nb))
  ) {
    score = Math.max(score, 0.93);
  }
  return Math.min(1, score);
}

export function maxSimilarityToParts(
  label: unknown,
  parts: string[],
  aliases: Record<string, string[] | string> = {}
): number {
  let best = 0;
  for (const part of parts) {
    best = Math.max(best, similarity(label, part, aliases));
  }
  return best;
}

function safeRegExp(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, "i");
  } catch {
    return null;
  }
}

const NOISE_LABELS = new Set([
  "",
  "更多",
  "返回",
  "退出",
  "退出登录",
  "登出",
  "登录",
  "logo",
  "刷新",
  "上一页",
  "下一页",
  "close",
  "x",
  "el",
  "span",
  "div"
]);

export interface NoiseOptions {
  excludePatterns?: string[];
}

export function isNoiseFeature(
  feature: Pick<NormalizedFeature, "label" | "type" | "route" | "selector" | "href">,
  options: NoiseOptions = {}
): boolean {
  if (!feature || !feature.label || !normalizeLabel(feature.label)) return true;
  if (["text", "unknown"].includes(feature.type)) return true;
  const key = `${feature.type} ${feature.label} ${feature.route || ""} ${feature.selector || ""} ${feature.href || ""}`.trim();
  for (const raw of options.excludePatterns ?? []) {
    const re = safeRegExp(raw);
    if (re && re.test(key)) return true;
  }
  const normalized = normalizeLabel(feature.label);
  if (NOISE_LABELS.has(normalized)) return true;
  if (
    feature.type === "link" &&
    /(logout|退出|下载|download|export|导出)/i.test(feature.href || "")
  ) {
    return true;
  }
  return false;
}

function flattenFeatures(input: FeatureMapInput): FeatureLike[] {
  if (Array.isArray(input.features) && input.features.length > 0) {
    return input.features;
  }
  const flattened: FeatureLike[] = [];
  for (const page of input.pages ?? []) {
    for (const feature of page.features ?? []) {
      flattened.push({
        ...feature,
        route: feature.route ?? page.route ?? page.url ?? ""
      });
    }
  }
  return flattened;
}

/**
 * Normalizes AutoQA FeatureMap or legacy tester-bak page-baseline.json features
 * into a deduplicated list with stable IDs and default fields.
 */
export function normalizeFeatures(input: FeatureMapInput): NormalizedFeature[] {
  const byKey = new Map<string, NormalizedFeature>();
  for (const raw of flattenFeatures(input)) {
    const label = typeof raw.label === "string" ? raw.label : String(raw.label ?? "");
    const type = typeof raw.type === "string" ? raw.type : "unknown";
    const route = typeof raw.route === "string" ? raw.route : "";
    const selector = typeof raw.selector === "string" ? raw.selector : "";
    const href = typeof raw.href === "string" ? raw.href : "";
    const key = [route, type, normalizeLabel(label), href, selector].join("|");
    const hash = createHash("sha1").update(key).digest("hex").slice(0, 8);
    const hasId = typeof raw.id === "string" && raw.id.length > 0;
    const dedupeKey = hasId ? `id:${raw.id}` : `u:${hash}`;
    if (byKey.has(dedupeKey)) continue;
    const requirementIds = Array.from(
      new Set([
        ...(Array.isArray(raw.requirementIds)
          ? raw.requirementIds.filter(
              (item): item is string => typeof item === "string" && item.trim().length > 0
            ).map((item) => item.trim())
          : []),
        ...(typeof raw.requirementId === "string" && raw.requirementId.trim().length > 0
          ? [raw.requirementId.trim()]
          : [])
      ])
    );
    byKey.set(dedupeKey, {
      id: hasId ? (raw.id as string) : `u-${hash}`,
      label,
      type,
      route,
      selector,
      href,
      method: typeof raw.method === "string" ? raw.method : null,
      source: typeof raw.source === "string" ? raw.source : "page-baseline",
      featureKey: typeof raw.featureKey === "string" ? raw.featureKey : hash,
      requirementIds
    });
  }
  return Array.from(byKey.values());
}

export function findDuplicateFeatureIds(input: FeatureMapInput): string[] {
  const counts = new Map<string, number>();
  for (const raw of flattenFeatures(input)) {
    if (typeof raw.id !== "string" || raw.id.length === 0) continue;
    counts.set(raw.id, (counts.get(raw.id) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([id]) => id);
}
