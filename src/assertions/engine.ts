import type { AssertionResult, AssertionSpec } from "../core/types.js";
import type { EgoPageAdapter } from "../ego/contracts.js";
import type { TestEvent } from "../events/types.js";
import { readResponseField } from "./response-path.js";

export interface AssertionContext {
  page: EgoPageAdapter;
  /** Browser events collected in this run (read-only). */
  events?: TestEvent[];
  /** Optional step attribution hint for callers that scope assertions to a step. */
  stepId?: string;
  /** Captured response bodies keyed by TestEvent.id (response-field assertions). */
  responseBodies?: Map<string, unknown>;
  /** True when CDP monitoring was explicitly disabled (monitor=false). */
  monitorDisabled?: boolean;
}

interface AttributeProbeResult {
  found: boolean;
  value: string | boolean | null;
}

interface FormValueProbeResult {
  found: boolean;
  kind: string;
  value: unknown;
}

function cssSelectorFromTarget(target: string): string | undefined {
  const trimmed = target.trim();
  if (trimmed.startsWith("css:")) {
    const selector = trimmed.slice(4).trim();
    return selector.length > 0 ? selector : undefined;
  }
  if (/^(?:role:|text[:=]|loc[:=]|ref[:=]|@|xpath[:=]|label[:=])/i.test(trimmed)) return undefined;
  return trimmed.length > 0 ? trimmed : undefined;
}

export async function evaluateAssertion(
  page: EgoPageAdapter,
  assertion: AssertionSpec
): Promise<AssertionResult> {
  return evaluateAssertionWithContext({ page, events: [] }, assertion);
}

export async function evaluateAssertionWithContext(
  context: AssertionContext,
  assertion: AssertionSpec
): Promise<AssertionResult> {
  const { page } = context;
  try {
    switch (assertion.type) {
      case "text": {
        const actual = await page.getText();
        if (assertion.mode === "regex") {
          const regex = new RegExp(assertion.expected);
          const passed = regex.test(actual);
          return result(
            assertion,
            passed,
            passed ? "页面文本匹配正则" : "页面文本不匹配正则",
            actual,
            assertion.expected
          );
        }
        const passed = assertion.mode === "equals"
          ? actual.trim() === assertion.expected
          : actual.includes(assertion.expected);
        return result(assertion, passed, passed ? "页面文本符合预期" : "页面文本不符合预期", actual, assertion.expected);
      }
      case "url": {
        const actual = await page.currentUrl();
        if (assertion.mode === "regex") {
          const regex = new RegExp(assertion.expected);
          const passed = regex.test(actual);
          return result(
            assertion,
            passed,
            passed ? "URL 匹配正则" : "URL 不匹配正则",
            actual,
            assertion.expected
          );
        }
        const passed = assertion.mode === "equals"
          ? actual === assertion.expected
          : actual.includes(assertion.expected);
        return result(assertion, passed, passed ? "URL 符合预期" : "URL 不符合预期", actual, assertion.expected);
      }
      case "visible": {
        const actual = await page.isVisible(assertion.target);
        return result(assertion, actual, actual ? "目标元素可见" : "目标元素不可见", actual, true);
      }
      case "not-visible": {
        const actual = await page.isVisible(assertion.target);
        return result(assertion, !actual, !actual ? "目标元素不可见" : "目标元素仍然可见", actual, false);
      }
      case "count": {
        const actual = await page.count(assertion.target);
        return result(assertion, actual === assertion.expected, actual === assertion.expected ? "元素数量符合预期" : "元素数量不符合预期", actual, assertion.expected);
      }
      case "attribute":
        return await evaluateAttribute(context, assertion);
      case "form-value":
        return await evaluateFormValue(context, assertion);
      case "network-status":
        return evaluateNetworkStatus(context, assertion);
      case "response-field":
        return evaluateResponseField(context, assertion);
    }
  } catch (cause) {
    return {
      assertion,
      status: "failed",
      message: cause instanceof Error ? cause.message : String(cause)
    };
  }
}

async function evaluateAttribute(
  context: AssertionContext,
  assertion: Extract<AssertionSpec, { type: "attribute" }>
): Promise<AssertionResult> {
  const selector = cssSelectorFromTarget(assertion.target);
  if (!selector) {
    return result(
      assertion,
      false,
      `元素属性断言仅支持 CSS 选择器（css: 前缀或原始 CSS）：${assertion.target}`,
      null,
      assertion.expected
    );
  }
  if (typeof context.page.evaluate !== "function") {
    return result(assertion, false, "当前页面适配器不支持 evaluate()，无法读取元素属性", null, assertion.expected);
  }
  const raw = await context.page.evaluate<AttributeProbeResult>(
    (arg: { selector: string; attribute: string }) => {
      const el = document.querySelector(arg.selector);
      if (!el) return { found: false, value: null };
      const attr = arg.attribute;
      const lower = attr.toLowerCase();
      const booleanAttrs = [
        "disabled",
        "readonly",
        "required",
        "hidden",
        "multiple",
        "autofocus",
        "open",
        "async",
        "defer",
        "novalidate",
        "autoplay",
        "controls",
        "loop",
        "muted",
        "default"
      ];
      if (lower === "checked") {
        const input = el as HTMLInputElement;
        return {
          found: true,
          value: typeof input.checked === "boolean" ? input.checked : el.hasAttribute(attr)
        };
      }
      if (lower === "selected") {
        const option = el as HTMLOptionElement;
        return {
          found: true,
          value: typeof option.selected === "boolean" ? option.selected : el.hasAttribute(attr)
        };
      }
      if (booleanAttrs.indexOf(lower) >= 0) {
        return { found: true, value: el.hasAttribute(attr) };
      }
      return { found: true, value: el.getAttribute(attr) };
    },
    { selector, attribute: assertion.attribute }
  );
  if (!raw || raw.found !== true) {
    return result(
      assertion,
      false,
      `未找到目标元素：${assertion.target}`,
      null,
      assertion.expected
    );
  }
  const passed = compareAttribute(raw.value, assertion.expected, assertion.mode ?? "equals");
  const missingNote = raw.value === null ? "（属性不存在）" : "";
  return result(
    assertion,
    passed,
    passed
      ? `元素属性「${assertion.attribute}」符合预期`
      : `元素属性「${assertion.attribute}」不符合预期${missingNote}`,
    raw.value,
    assertion.expected
  );
}

async function evaluateFormValue(
  context: AssertionContext,
  assertion: Extract<AssertionSpec, { type: "form-value" }>
): Promise<AssertionResult> {
  const selector = cssSelectorFromTarget(assertion.target);
  if (!selector) {
    return result(
      assertion,
      false,
      `表单值断言仅支持 CSS 选择器（css: 前缀或原始 CSS）：${assertion.target}`,
      null,
      assertion.expected
    );
  }
  if (typeof context.page.evaluate !== "function") {
    return result(assertion, false, "当前页面适配器不支持 evaluate()，无法读取表单值", null, assertion.expected);
  }
  const raw = await context.page.evaluate<FormValueProbeResult>(
    (arg: { selector: string }) => {
      const el = document.querySelector(arg.selector);
      if (!el) return { found: false, kind: "missing", value: null };
      if (el instanceof HTMLInputElement) {
        const type = (el.type || "").toLowerCase();
        if (type === "checkbox" || type === "radio") {
          return { found: true, kind: type, value: el.checked };
        }
        return { found: true, kind: "input", value: el.value };
      }
      if (el instanceof HTMLTextAreaElement) {
        return { found: true, kind: "textarea", value: el.value };
      }
      if (el instanceof HTMLSelectElement) {
        if (el.multiple) {
          return {
            found: true,
            kind: "select-multiple",
            value: Array.from(el.selectedOptions).map((option) => option.value)
          };
        }
        return { found: true, kind: "select", value: el.value };
      }
      return { found: false, kind: "unsupported", value: null };
    },
    { selector }
  );
  if (!raw || raw.found !== true) {
    const kind = raw?.kind ?? "missing";
    const message =
      kind === "unsupported"
        ? `目标元素不支持表单值读取（仅支持 input/textarea/select）：${assertion.target}`
        : `未找到目标表单元素：${assertion.target}`;
    return result(assertion, false, message, null, assertion.expected);
  }
  const passed = compareFormValue(raw.value, assertion.expected, assertion.mode ?? "equals");
  return result(
    assertion,
    passed,
    passed ? "表单值符合预期" : "表单值不符合预期",
    raw.value,
    assertion.expected
  );
}

function evaluateNetworkStatus(
  context: AssertionContext,
  assertion: Extract<AssertionSpec, { type: "network-status" }>
): AssertionResult {
  const events = context.events ?? [];
  const responseEvents = events.filter((event) => event.type === "network.response");
  if (responseEvents.length === 0) {
    const message = context.monitorDisabled === true
      ? "页面监控已关闭（monitor=false），未采集到网络响应事件"
      : events.length === 0
        ? "未采集到任何网络事件（monitor 可能已关闭或页面无网络请求）"
        : "未采集到网络响应事件";
    return result(assertion, false, message, null, describeStatusExpectation(assertion));
  }
  let pattern: RegExp | undefined;
  if (assertion.urlPattern !== undefined) pattern = new RegExp(assertion.urlPattern);
  const candidates = responseEvents.filter((event) => {
    if (assertion.urlContains !== undefined && !(event.url ?? "").includes(assertion.urlContains)) return false;
    if (pattern !== undefined && !pattern.test(event.url ?? "")) return false;
    if (
      assertion.method !== undefined &&
      (event.method ?? "").toUpperCase() !== assertion.method.toUpperCase()
    ) {
      return false;
    }
    if (assertion.stepId !== undefined && event.stepId !== assertion.stepId) return false;
    return true;
  });
  const expected = describeStatusExpectation(assertion);
  if (candidates.length === 0) {
    const filters: string[] = [];
    if (assertion.urlContains !== undefined) filters.push(`urlContains=${assertion.urlContains}`);
    if (assertion.urlPattern !== undefined) filters.push(`urlPattern=${assertion.urlPattern}`);
    if (assertion.method !== undefined) filters.push(`method=${assertion.method}`);
    if (assertion.stepId !== undefined) filters.push(`stepId=${assertion.stepId}`);
    return result(
      assertion,
      false,
      `未观察到匹配的网络响应请求（${filters.join(", ")}）`,
      null,
      expected
    );
  }
  const matchesStatus = (status: number | undefined): boolean => {
    if (status === undefined) return false;
    if (assertion.status !== undefined && status !== assertion.status) return false;
    if (assertion.statusRange !== undefined) {
      if (status < assertion.statusRange.min || status > assertion.statusRange.max) return false;
    }
    return true;
  };
  const matched = candidates.filter((event) => matchesStatus(event.status));
  if (matched.length > 0) {
    const statuses = matched.map((event) => event.status);
    return result(
      assertion,
      true,
      "网络响应状态符合预期",
      statuses.length === 1 ? statuses[0] : statuses,
      expected
    );
  }
  const actualStatuses = candidates.map((event) => event.status ?? null);
  return result(
    assertion,
    false,
    `观察到匹配请求但响应状态不符（实际状态: ${actualStatuses.map((status) => String(status)).join(", ")}）`,
    actualStatuses,
    expected
  );
}

function responseBodiesForEvent(
  context: AssertionContext,
  event: TestEvent
): { available: boolean; value: unknown } {
  if (context.responseBodies && context.responseBodies.has(event.id)) {
    return { available: true, value: context.responseBodies.get(event.id) };
  }
  if (event.metadata && "responseBody" in event.metadata) {
    return { available: true, value: event.metadata.responseBody };
  }
  return { available: false, value: undefined };
}

function evaluateResponseField(
  context: AssertionContext,
  assertion: Extract<AssertionSpec, { type: "response-field" }>
): AssertionResult {
  const events = context.events ?? [];
  const expected = assertion.expected ?? (assertion.mode === "type" ? assertion.valueType : assertion.mode ?? "equals");
  const responseEvents = events.filter((event) => event.type === "network.response");
  if (responseEvents.length === 0) {
    const message = context.monitorDisabled === true
      ? "页面监控已关闭（monitor=false），未采集到网络响应事件"
      : events.length === 0
        ? "未采集到任何网络事件（monitor 可能已关闭或页面无网络请求）"
        : "未采集到网络响应事件";
    return result(assertion, false, message, null, expected);
  }
  let pattern: RegExp | undefined;
  if (assertion.urlPattern !== undefined) pattern = new RegExp(assertion.urlPattern);
  const candidates = responseEvents.filter((event) => {
    if (assertion.urlContains !== undefined && !(event.url ?? "").includes(assertion.urlContains)) return false;
    if (pattern !== undefined && !pattern.test(event.url ?? "")) return false;
    if (
      assertion.method !== undefined &&
      (event.method ?? "").toUpperCase() !== assertion.method.toUpperCase()
    ) {
      return false;
    }
    return true;
  });
  if (candidates.length === 0) {
    const filters: string[] = [];
    if (assertion.urlContains !== undefined) filters.push(`urlContains=${assertion.urlContains}`);
    if (assertion.urlPattern !== undefined) filters.push(`urlPattern=${assertion.urlPattern}`);
    if (assertion.method !== undefined) filters.push(`method=${assertion.method}`);
    return result(
      assertion,
      false,
      `未观察到匹配的网络响应请求（${filters.join(", ")}）`,
      null,
      expected
    );
  }
  let selected: TestEvent | undefined;
  let rawBody: unknown;
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index]!;
    const body = responseBodiesForEvent(context, candidate);
    if (body.available) {
      selected = candidate;
      rawBody = body.value;
      break;
    }
  }
  if (!selected) {
    return result(
      assertion,
      false,
      "观察到匹配请求但未捕获到响应体（CDP 响应体不可用、二进制或响应体过大）",
      null,
      expected
    );
  }
  let parsed: unknown = rawBody;
  if (typeof rawBody === "string") {
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return result(
        assertion,
        false,
        "匹配请求的响应体不是合法 JSON",
        displayValue(rawBody),
        expected
      );
    }
  }
  const lookup = readResponseField(parsed, assertion.path);
  if (!lookup.found) {
    return result(
      assertion,
      false,
      `响应字段「${assertion.path}」不存在`,
      null,
      expected
    );
  }
  const mode = assertion.mode ?? "equals";
  let passed = false;
  switch (mode) {
    case "exists":
      passed = lookup.value !== undefined && lookup.value !== null;
      break;
    case "type":
      passed = matchesValueType(lookup.value, assertion.valueType);
      break;
    case "contains":
      passed = typeof assertion.expected === "string" && containsResponseValue(lookup.value, assertion.expected);
      break;
    case "regex":
      passed =
        typeof assertion.expected === "string" &&
        regexMatchesResponseValue(lookup.value, new RegExp(assertion.expected));
      break;
    case "equals":
    default:
      passed = deepEqual(lookup.value, assertion.expected);
      break;
  }
  return result(
    assertion,
    passed,
    passed
      ? `响应字段「${assertion.path}」符合预期`
      : `响应字段「${assertion.path}」不符合预期（模式: ${mode}）`,
    displayValue(lookup.value),
    expected
  );
}

function describeStatusExpectation(assertion: Extract<AssertionSpec, { type: "network-status" }>): unknown {
  if (assertion.status !== undefined && assertion.statusRange !== undefined) {
    return { status: assertion.status, statusRange: assertion.statusRange };
  }
  if (assertion.statusRange !== undefined) {
    return { min: assertion.statusRange.min, max: assertion.statusRange.max };
  }
  return assertion.status;
}

function compareAttribute(
  actual: string | boolean | null,
  expected: string | number | boolean,
  mode: "contains" | "equals" | "regex"
): boolean {
  if (actual === null) return false;
  if (mode === "equals") {
    return actual === expected || String(actual) === String(expected);
  }
  if (mode === "contains") {
    return String(actual).includes(String(expected));
  }
  if (typeof expected !== "string") return false;
  return new RegExp(expected).test(String(actual));
}

function valuesEqual(actual: unknown, expected: string | string[] | boolean | number): boolean {
  if (Array.isArray(actual) || Array.isArray(expected)) {
    if (!Array.isArray(actual) || !Array.isArray(expected)) return false;
    return actual.length === expected.length && actual.every((item, index) => String(item) === expected[index]);
  }
  if (actual === expected) return true;
  if (typeof actual === "string" && typeof expected === "number") return actual === String(expected);
  if (typeof actual === "string" && typeof expected === "boolean") return actual === String(expected);
  return false;
}

function compareFormValue(
  actual: unknown,
  expected: string | string[] | boolean | number,
  mode: "contains" | "equals" | "regex"
): boolean {
  if (mode === "equals") return valuesEqual(actual, expected);
  if (mode === "contains") {
    const needles = Array.isArray(expected) ? expected : [String(expected)];
    if (Array.isArray(actual)) {
      const values = actual.map((item) => String(item));
      return needles.every((needle) => values.some((value) => value.includes(needle)));
    }
    const text = String(actual);
    return needles.every((needle) => text.includes(needle));
  }
  if (typeof expected !== "string") return false;
  const regex = new RegExp(expected);
  if (Array.isArray(actual)) return actual.some((item) => regex.test(String(item)));
  return regex.test(String(actual));
}

function matchesValueType(
  value: unknown,
  valueType: "string" | "number" | "boolean" | "object" | "array" | undefined
): boolean {
  switch (valueType) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    default:
      return false;
  }
}

function containsResponseValue(value: unknown, needle: string): boolean {
  if (typeof value === "string") return value.includes(needle);
  if (Array.isArray(value)) return value.some((item) => String(item).includes(needle));
  if (value !== null && typeof value === "object") {
    try {
      return JSON.stringify(value).includes(needle);
    } catch {
      return false;
    }
  }
  return String(value).includes(needle);
}

function regexMatchesResponseValue(value: unknown, regex: RegExp): boolean {
  if (typeof value === "string") return regex.test(value);
  if (Array.isArray(value)) return value.some((item) => regex.test(String(item)));
  if (value !== null && typeof value === "object") {
    try {
      return regex.test(JSON.stringify(value));
    } catch {
      return false;
    }
  }
  return regex.test(String(value));
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left === "number" && typeof right === "number") {
    return Number.isNaN(left) && Number.isNaN(right);
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => deepEqual(item, right[index]));
  }
  if (left !== null && right !== null && typeof left === "object" && typeof right === "object") {
    const leftKeys = Object.keys(left as Record<string, unknown>);
    const rightKeys = Object.keys(right as Record<string, unknown>);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) &&
        deepEqual(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key]
        )
    );
  }
  return false;
}

function displayValue(value: unknown, maxLength = 300): unknown {
  if (typeof value === "string") {
    return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
  }
  if (value === null || typeof value !== "object") return value;
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
  } catch {
    return String(value);
  }
}

function result(
  assertion: AssertionSpec,
  passed: boolean,
  message: string,
  actual: unknown,
  expected: unknown
): AssertionResult {
  return {
    assertion,
    status: passed ? "passed" : "failed",
    message,
    actual,
    expected
  };
}
