import type {
  ApiEndpoint,
  FeatureContext,
  FeatureType,
  FlattenedFeature,
  PageBaseline,
  PageFeature,
  RawApiEntry
} from "./types.js";

const FEATURE_TYPES: FeatureType[] = ["menu", "tab", "button", "link", "input", "upload", "download", "api"];
const FEATURE_CONTEXTS: FeatureContext[] = ["menu", "tab", "dialog", "table-row", "toolbar", "main"];
const TYPE_ORDER: Record<string, number> = {
  menu: 1,
  tab: 2,
  button: 3,
  link: 4,
  input: 5,
  upload: 6,
  download: 7,
  api: 8
};

export function normalizeLabel(value: unknown): string {
  return String(value == null ? "" : value)
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[·、，,。．.：:；;！!？?（）()【】\[\]{}"'`~^*+=|\\/<>@#$%&_-]/g, "");
}

export function absUrl(url: string | null | undefined, baseUrl?: string): string | null {
  if (!url) return null;
  try {
    return new URL(url, baseUrl || undefined).toString();
  } catch {
    return null;
  }
}

export function normalizeRoute(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.hash && parsed.hash.length > 1) return parsed.hash.replace(/^#/, "");
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return String(url || "");
  }
}

export function normalizeCollectedUrl(url: string | null | undefined): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    parsed.hash = parsed.hash || "";
    return `${parsed.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return String(url || "");
  }
}

export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

const ASSET_EXTENSION =
  /\.(png|jpe?g|gif|svg|webp|ico|css|js|mjs|map|woff2?|ttf|otf|eot|zip|rar|7z|pdf|docx?|xlsx?|pptx?|mp4|mp3)(\?|$)/i;
const UNSAFE_PATH =
  /(logout|signout|log-out|sign-out|\bdelete\b|\bremove\b|purge|download|export|退出|登出|注销|删除|移除|下载|导出)/i;

export interface CollectibleLinkOptions {
  sameOriginOnly?: boolean;
}

export function isCollectibleLink(
  href: string,
  currentUrl?: string,
  options: CollectibleLinkOptions = {}
): boolean {
  const url = absUrl(href, currentUrl);
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(parsed.protocol)) return false;
  if (options.sameOriginOnly && currentUrl && !sameOrigin(url, currentUrl)) return false;
  if (ASSET_EXTENSION.test(parsed.pathname)) return false;
  if (UNSAFE_PATH.test(`${parsed.pathname}${parsed.search}${parsed.hash}`)) return false;
  return true;
}

/** FNV-1a 32-bit hash used for stable feature keys. */
export function shortHash(value: unknown): string {
  let hash = 0x811c9dc5;
  const text = String(value == null ? "" : value);
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function normalizeFeatures(raw: unknown): PageFeature[] {
  if (!Array.isArray(raw)) return [];
  const map = new Map<string, PageFeature>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const value = item as Record<string, unknown>;
    const type = String(value.type ?? "");
    if (!FEATURE_TYPES.includes(type as FeatureType) || type === "api") continue;
    const label = String(value.label ?? "").replace(/\s+/g, " ").trim();
    if (!label || label.length > 80) continue;
    const contextValue = String(value.context ?? "main");
    const context = FEATURE_CONTEXTS.includes(contextValue as FeatureContext)
      ? (contextValue as FeatureContext)
      : "main";
    const href = typeof value.href === "string" ? value.href : "";
    const selector = typeof value.selector === "string" ? value.selector : "";
    const key = `${type}|${context}|${normalizeLabel(label)}|${href}`;
    if (map.has(key)) continue;
    map.set(key, {
      label,
      type: type as FeatureType,
      context,
      href,
      selector,
      disabled: value.disabled === true
    });
  }
  return Array.from(map.values())
    .sort(
      (a, b) =>
        (TYPE_ORDER[a.type] ?? 99) - (TYPE_ORDER[b.type] ?? 99) ||
        a.label.localeCompare(b.label, "zh-CN")
    )
    .slice(0, 300);
}

export function uniqueRequests(raw: unknown): ApiEndpoint[] {
  if (!Array.isArray(raw)) return [];
  const map = new Map<string, ApiEndpoint>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as RawApiEntry;
    const url = typeof entry.url === "string" ? entry.url : "";
    const path = typeof entry.path === "string" ? entry.path : "";
    if (!url || !path) continue;
    const method = String(entry.method || "GET").toUpperCase();
    const status =
      typeof entry.status === "number" || entry.status === null ? entry.status : null;
    const key = `${method} ${path}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { method, url, path, status, count: 1 });
      continue;
    }
    existing.count = (existing.count ?? 1) + 1;
    if (status !== null && (existing.status === null || status >= 400)) existing.status = status;
  }
  return Array.from(map.values());
}

export function flattenFeatures(pages: PageBaseline[]): FlattenedFeature[] {
  const map = new Map<string, PageFeature & { route: string }>();
  const push = (feature: PageFeature & { route: string }) => {
    const key = [
      feature.route || "",
      feature.type || "",
      normalizeLabel(feature.label),
      feature.href || "",
      feature.path || "",
      feature.method || ""
    ].join("|");
    if (!map.has(key)) map.set(key, feature);
  };
  for (const page of pages) {
    const route = page.route || normalizeRoute(page.url);
    for (const feature of page.features || []) {
      push({ ...feature, route });
    }
    for (const api of page.apiEndpoints || []) {
      push({
        label: `${api.method} ${api.path}`,
        type: "api",
        route,
        selector: `request:${api.method} ${api.path}`,
        href: api.url,
        method: api.method,
        status: api.status,
        ...(api.count !== undefined ? { count: api.count } : {})
      });
    }
  }
  const list = Array.from(map.values());
  list.sort(
    (a, b) =>
      String(a.route).localeCompare(String(b.route), "zh-CN") ||
      (TYPE_ORDER[a.type] ?? 99) - (TYPE_ORDER[b.type] ?? 99) ||
      String(a.label).localeCompare(String(b.label), "zh-CN")
  );
  return list.map((feature, index) => ({
    ...feature,
    id: `PF-${String(index + 1).padStart(3, "0")}`,
    source: "page-baseline" as const,
    featureKey: shortHash(
      [
        feature.route || "",
        feature.type || "",
        normalizeLabel(feature.label),
        feature.href || "",
        feature.selector || ""
      ].join("|")
    )
  }));
}
