import type { RawApiEntry, RawDomFeature } from "./types.js";

/**
 * Browser-side functions for the Intelligent Explorer.
 *
 * Each exported function is passed to `EgoPageAdapter.evaluate()` and is
 * serialized with fn.toString(), so every function must be fully
 * self-contained: no references to module-level helpers or imports.
 */

export function extractDomFeatures(): RawDomFeature[] {
  const normalizeLabelDom = (value: unknown): string =>
    String(value == null ? "" : value)
      .toLowerCase()
      .replace(/\s+/g, "");

  const labelOf = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    const text = ((el as HTMLElement).innerText || el.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    if (tag === "input" && (el as HTMLInputElement).type === "file") {
      const wrapper = el.closest("label, .upload, .ant-upload, .el-upload, [class*=upload]");
      const wrapperText = wrapper
        ? ((wrapper as HTMLElement).innerText || wrapper.textContent || "").replace(/\s+/g, " ").trim()
        : "";
      return wrapperText || el.getAttribute("aria-label") || (el as HTMLElement).title || "文件上传";
    }
    if (tag === "input" || tag === "textarea" || tag === "select") {
      const id = el.id ? `label[for="${el.id}"]` : null;
      const linkedLabel = id ? document.querySelector(id) : null;
      return (
        el.getAttribute("aria-label") ||
        (el as HTMLInputElement).placeholder ||
        ((linkedLabel as HTMLElement | null)?.innerText ?? "") ||
        (el as HTMLElement).title ||
        (el.getAttribute("name") ? `字段:${el.getAttribute("name")}` : "")
      );
    }
    return (
      el.getAttribute("aria-label") ||
      text ||
      (el as HTMLElement).title ||
      el.getAttribute("alt") ||
      ""
    );
  };

  const isVisible = (el: Element): boolean => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return (
      rect.width > 1 &&
      rect.height > 1 &&
      style.visibility !== "hidden" &&
      style.display !== "none"
    );
  };

  const contextOf = (el: Element): RawDomFeature["context"] => {
    if (el.closest("table, [class*=table]")) return "table-row";
    if (el.closest("[role=dialog], .ant-modal, .el-dialog, .modal, [class*=drawer]")) return "dialog";
    if (el.closest("nav, aside, [class*=menu], [class*=sidebar]")) return "menu";
    if (el.closest("[class*=toolbar], [class*=header], [class*=action]")) return "toolbar";
    return "main";
  };

  const selectorOf = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    const classes = Array.from(el.classList || [])
      .filter((name) => /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name))
      .slice(0, 2)
      .map((name) => `.${name}`)
      .join("");
    const id = el.id ? `#${el.id}` : "";
    let nth = "";
    if (el.parentElement) {
      const same = Array.from(el.parentElement.children).filter((node) => node.tagName === el.tagName);
      if (same.length > 1) nth = `:nth-of-type(${same.indexOf(el) + 1})`;
    }
    return `${tag}${id}${classes}${nth}`;
  };

  const detectType = (el: Element): RawDomFeature["type"] | null => {
    if (el.matches("[role=\"menuitem\"], .ant-menu-item, .el-menu-item, [data-menu-item]")) return "menu";
    if (el.matches("nav a[href], aside a[href], [class*=menu] a[href]")) return "menu";
    if (el.matches("[role=\"tab\"], .ant-tabs-tab, .el-tabs__item, [data-tab]")) return "tab";
    if (
      el.matches("input[type=\"file\"]") ||
      el.closest(".ant-upload, .el-upload, [class*=upload], [class*=dragger]")
    ) {
      return "upload";
    }
    const text = `${labelOf(el)} ${el.getAttribute("href") || ""}`;
    if (el.matches("a[download]") || /下载|导出|download|export/i.test(text)) return "download";
    if (el.matches("input, select, textarea")) return "input";
    if (el.matches("button, [role=\"button\"], .btn, [class*=btn]")) return "button";
    if (el.matches("a[href]")) return "link";
    return null;
  };

  const nodes = Array.from(
    document.querySelectorAll(
      [
        "button",
        "[role=\"button\"]",
        "a[href]",
        "[role=\"menuitem\"]",
        "[role=\"tab\"]",
        ".ant-menu-item",
        ".el-menu-item",
        ".ant-tabs-tab",
        ".el-tabs__item",
        "input",
        "select",
        "textarea",
        ".ant-upload",
        ".el-upload"
      ].join(",")
    )
  );

  const map = new Map<string, RawDomFeature>();
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const type = detectType(el);
    if (!type) continue;
    const label = labelOf(el).replace(/\s+/g, " ").trim();
    if (!label || label.length > 80) continue;
    const href = el.matches("a[href]") ? (el as HTMLAnchorElement).href : "";
    const context = contextOf(el);
    const key = `${type}|${context}|${normalizeLabelDom(label)}|${href}`;
    if (map.has(key)) continue;
    map.set(key, {
      label,
      type,
      context,
      href,
      selector: selectorOf(el),
      disabled: Boolean((el as HTMLButtonElement).disabled) || el.getAttribute("aria-disabled") === "true"
    });
  }

  const order: Record<string, number> = {
    menu: 1,
    tab: 2,
    button: 3,
    link: 4,
    input: 5,
    upload: 6,
    download: 7
  };
  return Array.from(map.values())
    .sort(
      (a, b) =>
        (order[a.type] || 99) - (order[b.type] || 99) || a.label.localeCompare(b.label)
    )
    .slice(0, 300);
}

export function collectDomLinks(): string[] {
  return Array.from(document.querySelectorAll("a[href]"))
    .map((anchor) => anchor.getAttribute("href") || "")
    .filter((href): href is string => Boolean(href));
}

/** Expands collapsed menus by clicking only non-link `aria-expanded=false` controls. */
export function ensureExpanded(): number {
  const nodes = Array.from(document.querySelectorAll("[aria-expanded=\"false\"]"))
    .filter((el) => !el.matches("a[href]"))
    .filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
  nodes.slice(0, 30).forEach((el) => (el as HTMLElement).click());
  return nodes.length;
}

/** Ego has no requestfinished event; read occurred fetch/XHR from Resource Timing. */
export function collectPerfApis(): RawApiEntry[] {
  const list: RawApiEntry[] = [];
  try {
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    for (const entry of entries) {
      if (!["xmlhttprequest", "fetch"].includes(entry.initiatorType)) continue;
      let url: URL;
      try {
        url = new URL(entry.name);
      } catch {
        continue;
      }
      if (/\.(png|jpe?g|gif|svg|css|js|mjs|map|woff2?|ttf)(\?|$)/i.test(url.pathname)) continue;
      list.push({
        method: "GET",
        url: entry.name,
        path: `${url.pathname}${url.search}`,
        status: null
      });
    }
  } catch {
    return [];
  }
  return list;
}
