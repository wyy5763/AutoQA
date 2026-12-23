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

export type DiagnosisConfidence = "high" | "medium" | "low";

export interface FailureWindow {
  startedAt: string;
  finishedAt: string;
}

export interface FailureSignals {
  status: TestStatus;
  error?: string;
  failedStepId?: string;
  failedStepMessage?: string;
  failedAssertionMessages?: string[];
  riskBlocked?: boolean;
  events: TestEvent[];
  /** Time window of the failed step; correlates events that have no stepId. */
  failedWindow?: FailureWindow;
  /** Page the failure happened on; events from other pages are secondary. */
  failedPageLabel?: string;
}

export interface FailureDiagnosis {
  category: FailureCategory;
  summary: string;
  failedStepId?: string;
  /** Event that supports the primary diagnosis, when the primary cause is event-based. */
  primaryEventId?: string;
  relatedEventIds: string[];
  /** Error events correlated with the failure but not supporting the primary cause. */
  secondaryEventIds?: string[];
  secondaryIssues?: string[];
  indicators: string[];
  confidence: DiagnosisConfidence;
}

interface EventFindings {
  pageErrors: TestEvent[];
  networkFailures: TestEvent[];
  httpErrors: TestEvent[];
  consoleErrors: TestEvent[];
}

interface EventIssue {
  category: FailureCategory;
  event: TestEvent;
  summary: string;
}

/** Trailing tolerance around the failed step end for buffered CDP timestamps. */
const EVENT_WINDOW_TOLERANCE_MS = 1_000;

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

function eventPageLabel(event: TestEvent): string | undefined {
  const label = event.metadata?.pageLabel;
  return typeof label === "string" && label.length > 0 ? label : undefined;
}

function isWithinWindow(event: TestEvent, window: FailureWindow, trailingToleranceMs: number): boolean {
  const timestamp = Date.parse(event.timestamp);
  const start = Date.parse(window.startedAt);
  const end = Date.parse(window.finishedAt);
  if (!Number.isFinite(timestamp) || !Number.isFinite(start) || !Number.isFinite(end)) return true;
  // No lookback before the failed step started: an earlier step's event must
  // not be pulled into the failure window just because the steps are close.
  return timestamp >= start && timestamp <= end + trailingToleranceMs;
}

function collectFindings(events: TestEvent[]): EventFindings {
  return {
    pageErrors: events.filter((event) => event.type === "page.error"),
    networkFailures: events.filter(
      (event) => event.type === "network.failed" && !isCanceledFailure(event)
    ),
    httpErrors: events.filter(
      (event) =>
        event.type === "network.response" &&
        typeof event.status === "number" &&
        event.status >= 400
    ),
    consoleErrors: events.filter((event) => event.type === "console.error")
  };
}

function errorEventsFromFindings(findings: EventFindings): TestEvent[] {
  return [
    ...findings.pageErrors,
    ...findings.networkFailures,
    ...findings.httpErrors,
    ...findings.consoleErrors
  ];
}

function indicatorList(findings: EventFindings): string[] {
  const indicators: string[] = [];
  if (findings.pageErrors.length > 0) indicators.push("page_error");
  if (findings.networkFailures.length > 0) indicators.push("network_failure");
  if (findings.httpErrors.length > 0) indicators.push("http_error");
  if (findings.consoleErrors.length > 0) indicators.push("console_error");
  return indicators;
}

function issuesFromFindings(findings: EventFindings): EventIssue[] {
  const issues: EventIssue[] = [];
  if (findings.pageErrors.length > 0) {
    const first = findings.pageErrors[0] as TestEvent;
    issues.push({
      category: "page_error",
      event: first,
      summary: `JavaScript page error: ${truncate(first.message)}`
    });
  }
  if (findings.networkFailures.length > 0) {
    const first = findings.networkFailures[0] as TestEvent;
    const target = first.url ?? "(unknown request)";
    issues.push({
      category: "network_failure",
      event: first,
      summary: `Network request failed: ${truncate(first.message ?? "request failed")} (${truncate(target, 160)})`
    });
  }
  if (findings.httpErrors.length > 0) {
    const first = findings.httpErrors[0] as TestEvent;
    const method = first.method ?? "GET";
    const target = first.url ?? "(unknown URL)";
    const extra =
      findings.consoleErrors.length > 0
        ? `; ${findings.consoleErrors.length} console error(s) also observed`
        : "";
    issues.push({
      category: "http_error",
      event: first,
      summary: `HTTP ${first.status} response from ${method} ${truncate(target, 160)}${extra}`
    });
  }
  if (findings.consoleErrors.length > 0) {
    const first = findings.consoleErrors[0] as TestEvent;
    issues.push({
      category: "console_error",
      event: first,
      summary: `Console error: ${truncate(first.message)}`
    });
  }
  return issues;
}

function describeEvent(event: TestEvent): string {
  switch (event.type) {
    case "page.error":
      return `page.error: ${truncate(event.message)}`;
    case "network.failed":
      return `network failure: ${truncate(event.message ?? "request failed")} (${truncate(event.url ?? "unknown request", 160)})`;
    case "network.response":
      return `HTTP ${event.status} response from ${event.method ?? "GET"} ${truncate(event.url ?? "unknown URL", 160)}`;
    case "console.error":
      return `console.error: ${truncate(event.message)}`;
    default:
      return `${event.type}: ${truncate(event.message ?? event.url)}`;
  }
}

function describeSecondaryEvent(event: TestEvent): string {
  const details: string[] = [];
  if (event.stepId !== undefined) details.push(`step ${event.stepId}`);
  const page = eventPageLabel(event);
  if (page !== undefined) details.push(`page ${page}`);
  const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
  return `${describeEvent(event)}${suffix}`;
}

function filterEventsByPage(events: TestEvent[], pageLabel?: string): TestEvent[] {
  if (!pageLabel) return events;
  return events.filter((event) => {
    const label = eventPageLabel(event);
    // Events without a page label (minimal test doubles) stay eligible.
    return label === undefined || label === pageLabel;
  });
}

interface AssociatedEvents {
  events: TestEvent[];
  /** True when events were explicitly tagged with the failed step id. */
  stepScoped: boolean;
}

/**
 * Correlates collected events with the failure. For a failed step, events are
 * matched by stepId first; otherwise unassigned events are matched against
 * the failed step's time window. Events from other steps or pages are kept
 * out of the primary diagnosis and reported as secondary issues instead.
 * Assertion failures are case-level and consider events from the failing page.
 */
function selectAssociatedEvents(signals: FailureSignals): AssociatedEvents {
  const pageFiltered = filterEventsByPage(signals.events, signals.failedPageLabel);
  if (signals.failedStepId === undefined) {
    return { events: pageFiltered, stepScoped: false };
  }
  const stepId = signals.failedStepId;
  const stepEvents = pageFiltered.filter((event) => event.stepId === stepId);
  if (stepEvents.length > 0) {
    return { events: stepEvents, stepScoped: true };
  }
  const unassigned = pageFiltered.filter(
    (event) => event.stepId === undefined || event.stepId === stepId
  );
  if (!signals.failedWindow) {
    return { events: unassigned, stepScoped: false };
  }
  const windowEvents = unassigned.filter((event) =>
    isWithinWindow(event, signals.failedWindow as FailureWindow, EVENT_WINDOW_TOLERANCE_MS)
  );
  return { events: windowEvents, stepScoped: false };
}

function isTimeoutText(text: string): boolean {
  return /timed out|timeout/i.test(text);
}

function isLocatorText(text: string): boolean {
  return /locator|no element|not found|matched .* elements|waiting for selector|cannot find|未找到/i.test(
    text
  );
}

/**
 * Deterministic, rule-based failure classification. It never calls an LLM;
 * agents may later enrich the result, but pass/fail and diagnosis stay
 * explainable from recorded signals. Events are correlated with the failed
 * step, page and time window so unrelated browser errors do not override the
 * direct failure cause.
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
      indicators: ["risk_policy"],
      confidence: "high"
    };
  }

  const error = signals.error ?? "";
  if (signals.status === "blocked" && /Missing environment variable/i.test(error)) {
    return {
      category: "missing_secret",
      summary: error,
      ...base,
      relatedEventIds: [],
      indicators: ["missing_secret"],
      confidence: "high"
    };
  }
  if (signals.status === "blocked" && /cancelled/i.test(error)) {
    return {
      category: "cancelled",
      summary: error,
      ...base,
      relatedEventIds: [],
      indicators: ["cancellation"],
      confidence: "high"
    };
  }

  const failedAssertions = signals.failedAssertionMessages ?? [];
  const stepMessage = signals.failedStepMessage ?? "";
  const directText = `${error} ${stepMessage}`;

  const associated = selectAssociatedEvents(signals);
  const associatedFindings = collectFindings(associated.events);
  const associatedIssues = issuesFromFindings(associatedFindings);
  const associatedErrorEvents = errorEventsFromFindings(associatedFindings);
  const relatedEventIds = uniqueIds(associatedErrorEvents);
  const indicators = indicatorList(associatedFindings);

  const allErrorEvents = errorEventsFromFindings(collectFindings(signals.events));
  const relatedSet = new Set(relatedEventIds);
  const otherErrorEvents = allErrorEvents.filter((event) => !relatedSet.has(event.id));

  const directLocatorBeforeEvents =
    !isTimeoutText(directText) && isLocatorText(directText);

  if (directLocatorBeforeEvents) {
    const secondaryIssues = [
      ...associatedIssues.map((issue) => issue.summary),
      ...otherErrorEvents.map(describeSecondaryEvent)
    ];
    const secondaryEventIds = uniqueIds([...associatedErrorEvents, ...otherErrorEvents]);
    const diagnosis: FailureDiagnosis = {
      category: "locator_failure",
      summary: `Element/locator failure: ${truncate(error || stepMessage)}`,
      ...base,
      relatedEventIds: [],
      indicators: ["locator_failure"],
      confidence: "high"
    };
    if (secondaryIssues.length > 0) diagnosis.secondaryIssues = secondaryIssues;
    if (secondaryEventIds.length > 0) diagnosis.secondaryEventIds = secondaryEventIds;
    return diagnosis;
  }

  if (associatedIssues.length > 0) {
    const primary = associatedIssues[0] as EventIssue;
    const secondaryIssues = [
      ...associatedIssues.slice(1).map((issue) => issue.summary),
      ...otherErrorEvents.map(describeSecondaryEvent)
    ];
    const secondaryEventIds = uniqueIds(otherErrorEvents);
    const confidence: DiagnosisConfidence =
      signals.failedStepId !== undefined
        ? associated.stepScoped
          ? "high"
          : "medium"
        : "medium";
    const diagnosis: FailureDiagnosis = {
      category: primary.category,
      summary: primary.summary,
      ...base,
      primaryEventId: primary.event.id,
      relatedEventIds,
      indicators,
      confidence
    };
    if (secondaryIssues.length > 0) diagnosis.secondaryIssues = secondaryIssues;
    if (secondaryEventIds.length > 0) diagnosis.secondaryEventIds = secondaryEventIds;
    return diagnosis;
  }

  const secondaryIssues = otherErrorEvents.map(describeSecondaryEvent);
  const secondaryEventIds = uniqueIds(otherErrorEvents);
  const withSecondary = (diagnosis: FailureDiagnosis): FailureDiagnosis => {
    if (secondaryIssues.length > 0) diagnosis.secondaryIssues = secondaryIssues;
    if (secondaryEventIds.length > 0) diagnosis.secondaryEventIds = secondaryEventIds;
    return diagnosis;
  };

  if (isTimeoutText(directText)) {
    return withSecondary({
      category: "timeout",
      summary: `Timed out: ${truncate(error || stepMessage)}`,
      ...base,
      relatedEventIds: [],
      indicators: ["timeout"],
      confidence: "high"
    });
  }
  if (isLocatorText(directText)) {
    return withSecondary({
      category: "locator_failure",
      summary: `Element/locator failure: ${truncate(error || stepMessage)}`,
      ...base,
      relatedEventIds: [],
      indicators: ["locator_failure"],
      confidence: "high"
    });
  }
  if (failedAssertions.length > 0 && !signals.failedStepId) {
    return withSecondary({
      category: "assertion_failure",
      summary: `Assertion failed: ${truncate(failedAssertions.join("; "))}`,
      ...base,
      relatedEventIds: [],
      indicators: ["assertion_failure"],
      confidence: "high"
    });
  }
  if (signals.failedStepId !== undefined) {
    return withSecondary({
      category: "step_failure",
      summary: `Step ${signals.failedStepId} failed: ${truncate(error || stepMessage)}`,
      ...base,
      relatedEventIds: [],
      indicators: ["step_failure"],
      confidence: error || stepMessage ? "high" : "medium"
    });
  }
  if (failedAssertions.length > 0) {
    return withSecondary({
      category: "assertion_failure",
      summary: `Assertion failed: ${truncate(failedAssertions.join("; "))}`,
      ...base,
      relatedEventIds: [],
      indicators: ["assertion_failure"],
      confidence: "high"
    });
  }
  return withSecondary({
    category: "unknown",
    summary: truncate(error) || "Case failed without a classified signal",
    ...base,
    relatedEventIds: [],
    indicators: [],
    confidence: "low"
  });
}
