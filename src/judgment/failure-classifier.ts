import type { TestStatus } from "../core/types.js";
import type { TestEvent } from "../events/types.js";

export type FailureCategory =
  | "policy_blocked"
  | "missing_secret"
  | "cancelled"
  | "timeout"
  | "page_error"
  | "network_failure"
  | "http_error"
  | "console_error"
  | "locator_failure"
  | "assertion_failure"
  | "step_failure"
  | "unknown";

export interface FailureSignals {
  status: TestStatus;
  error?: string;
  failedStepId?: string;
  failedStepMessage?: string;
  failedAssertionMessages?: string[];
  riskBlocked?: boolean;
  events: TestEvent[];
}

export interface FailureDiagnosis {
  category: FailureCategory;
  summary: string;
  failedStepId?: string;
  relatedEventIds: string[];
  indicators: string[];
}

function truncate(value: string | undefined, limit = 240): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

function uniqueIds(events: TestEvent[]): string[] {
  return Array.from(new Set(events.map((event) => event.id)));
}

function isCanceledFailure(event: TestEvent): boolean {
  return event.metadata?.canceled === true;
}

/**
 * Deterministic, rule-based failure classification. It never calls an LLM;
 * agents may later enrich the result, but pass/fail and diagnosis stay
 * explainable from recorded signals.
 */
export function classifyFailure(signals: FailureSignals): FailureDiagnosis | undefined {
  if (signals.status === "passed") return undefined;
  const base: { failedStepId?: string } = {};
  if (signals.failedStepId !== undefined) base.failedStepId = signals.failedStepId;

  if (signals.riskBlocked) {
    return {
      category: "policy_blocked",
      summary: signals.error ?? "Blocked by risk policy",
      ...base,
      relatedEventIds: [],
      indicators: ["risk_policy"]
    };
  }

  const error = signals.error ?? "";
  if (signals.status === "blocked" && /Missing environment variable/i.test(error)) {
    return {
      category: "missing_secret",
      summary: error,
      ...base,
      relatedEventIds: [],
      indicators: ["missing_secret"]
    };
  }
  if (signals.status === "blocked" && /cancelled/i.test(error)) {
    return {
      category: "cancelled",
      summary: error,
      ...base,
      relatedEventIds: [],
      indicators: ["cancellation"]
    };
  }

  const events = signals.events;
  const pageErrors = events.filter((event) => event.type === "page.error");
  const consoleErrors = events.filter((event) => event.type === "console.error");
  const networkFailures = events.filter(
    (event) => event.type === "network.failed" && !isCanceledFailure(event)
  );
  const httpErrors = events.filter(
    (event) => event.type === "network.response" && typeof event.status === "number" && event.status >= 400
  );
  const relatedEventIds = uniqueIds([...pageErrors, ...networkFailures, ...httpErrors, ...consoleErrors]);
  const indicators: string[] = [];
  if (pageErrors.length > 0) indicators.push("page_error");
  if (networkFailures.length > 0) indicators.push("network_failure");
  if (httpErrors.length > 0) indicators.push("http_error");
  if (consoleErrors.length > 0) indicators.push("console_error");

  if (pageErrors.length > 0) {
    const first = pageErrors[0] as TestEvent;
    return {
      category: "page_error",
      summary: `JavaScript page error: ${truncate(first.message)}`,
      ...base,
      relatedEventIds,
      indicators
    };
  }
  if (networkFailures.length > 0) {
    const first = networkFailures[0] as TestEvent;
    const target = first.url ?? "(unknown request)";
    return {
      category: "network_failure",
      summary: `Network request failed: ${truncate(first.message ?? "request failed")} (${truncate(target, 160)})`,
      ...base,
      relatedEventIds,
      indicators
    };
  }
  if (httpErrors.length > 0) {
    const first = httpErrors[0] as TestEvent;
    const method = first.method ?? "GET";
    const target = first.url ?? "(unknown URL)";
    const extra = consoleErrors.length > 0 ? `; ${consoleErrors.length} console error(s) also observed` : "";
    return {
      category: "http_error",
      summary: `HTTP ${first.status} response from ${method} ${truncate(target, 160)}${extra}`,
      ...base,
      relatedEventIds,
      indicators
    };
  }
  if (consoleErrors.length > 0) {
    const first = consoleErrors[0] as TestEvent;
    return {
      category: "console_error",
      summary: `Console error: ${truncate(first.message)}`,
      ...base,
      relatedEventIds,
      indicators
    };
  }

  const failedAssertions = signals.failedAssertionMessages ?? [];
  const stepMessage = signals.failedStepMessage ?? "";
  if (/timed out|timeout/i.test(error) || /timed out|timeout/i.test(stepMessage)) {
    return {
      category: "timeout",
      summary: `Timed out: ${truncate(error || stepMessage)}`,
      ...base,
      relatedEventIds: [],
      indicators: ["timeout"]
    };
  }
  if (
    /locator|no element|not found|matched .* elements|waiting for selector|cannot find|未找到/i.test(
      `${error} ${stepMessage}`
    )
  ) {
    return {
      category: "locator_failure",
      summary: `Element/locator failure: ${truncate(error || stepMessage)}`,
      ...base,
      relatedEventIds: [],
      indicators: ["locator_failure"]
    };
  }
  if (failedAssertions.length > 0 && !signals.failedStepId) {
    return {
      category: "assertion_failure",
      summary: `Assertion failed: ${truncate(failedAssertions.join("; "))}`,
      ...base,
      relatedEventIds: [],
      indicators: ["assertion_failure"]
    };
  }
  if (signals.failedStepId !== undefined) {
    return {
      category: "step_failure",
      summary: `Step ${signals.failedStepId} failed: ${truncate(error || stepMessage)}`,
      ...base,
      relatedEventIds: [],
      indicators: ["step_failure"]
    };
  }
  if (failedAssertions.length > 0) {
    return {
      category: "assertion_failure",
      summary: `Assertion failed: ${truncate(failedAssertions.join("; "))}`,
      ...base,
      relatedEventIds: [],
      indicators: ["assertion_failure"]
    };
  }
  return {
    category: "unknown",
    summary: truncate(error) || "Case failed without a classified signal",
    ...base,
    relatedEventIds: [],
    indicators: []
  };
}
