import path from "node:path";
import type {
  AssertionResult,
  RiskDecision,
  TestCase,
  TestResult,
  TestStatus,
  TestStep
} from "./types.js";
import type {
  EgoPageAdapter,
  EgoRuntimeAdapter,
  EgoScrollOptions,
  EgoSelectValue,
  EgoTaskSpaceAdapter
} from "../ego/contracts.js";
import { evaluateAssertionWithContext } from "../assertions/engine.js";
import { FileEvidenceManager } from "../evidence/manager.js";
import { validateTestCase } from "./schema.js";
import { computeCaseVersion } from "./case-version.js";
import { MissingSecretError, resolveSecrets, type ResolvedSecrets } from "../secrets/resolver.js";
import { createRedactor, redactUnknown, type Redactor } from "../secrets/redact.js";
import {
  evaluateRiskPolicy,
  type RiskApproval,
  type RiskPolicyOptions
} from "../policies/risk-policy.js";
import { EventBus } from "../events/event-bus.js";
import { InspectorSession } from "../events/inspector.js";
import type { TestEvent } from "../events/types.js";
import { buildFailureContext } from "../judgment/failure-context.js";

export const DEFAULT_HARD_CANCEL_GRACE_MS = 5_000;

export interface RunnerOptions {
  runtime: EgoRuntimeAdapter;
  runId?: string;
  baseUrl?: string;
  evidenceDir?: string;
  /** Extra CSS selectors to mask in screenshots (defaults are always applied). */
  maskSelectors?: string[];
  /** Environment used to resolve `${VAR}` placeholders. Default: process.env. */
  env?: Record<string, string | undefined>;
  allowCaution?: boolean;
  allowDestructive?: boolean;
  approval?: RiskApproval;
  /** Soft-cancels between actions; hard-cancels after the grace period. */
  signal?: AbortSignal;
  /** Grace period before force-closing the runtime for a hung action. Default 5000ms. */
  hardCancelGraceMs?: number;
  /** Enables CDP network/console monitoring when supported. Default true. */
  monitor?: boolean;
  /** Test-environment only: ignore HTTPS certificate errors via CDP. Default false. */
  ignoreHTTPSErrors?: boolean;
  now?: () => Date;
  onEvent?: (event: { type: string; caseId: string; detail?: unknown }) => void;
}

export interface CasePreflightOptions {
  env?: Record<string, string | undefined>;
  allowCaution?: boolean;
  allowDestructive?: boolean;
  approval?: RiskApproval;
}

export type CasePreflight =
  | {
      allowed: true;
      riskDecision: RiskDecision;
      testCase: TestCase;
      resolvedSecrets: ResolvedSecrets;
      redact: Redactor;
    }
  | {
      allowed: false;
      riskDecision: RiskDecision;
      reason: string;
      stage: "risk" | "secrets";
    };

/**
 * Runs all pre-browser checks (risk policy, then secrets) so CLI callers can
 * block a case without launching the Ego runtime.
 */
export function evaluateCasePreconditions(
  testCase: TestCase,
  options: CasePreflightOptions = {}
): CasePreflight {
  const policyOptions: RiskPolicyOptions = {};
  if (options.allowCaution !== undefined) policyOptions.allowCaution = options.allowCaution;
  if (options.allowDestructive !== undefined) policyOptions.allowDestructive = options.allowDestructive;
  if (options.approval !== undefined) policyOptions.approval = options.approval;
  const riskDecision = evaluateRiskPolicy(testCase.risk, policyOptions);
  if (!riskDecision.allowed) {
    return { allowed: false, riskDecision, reason: riskDecision.reason, stage: "risk" };
  }
  try {
    const resolved = resolveSecrets(testCase, options.env ?? process.env);
    return {
      allowed: true,
      riskDecision,
      testCase: resolved.testCase,
      resolvedSecrets: resolved,
      redact: createRedactor(resolved.secretValues)
    };
  } catch (cause) {
    if (cause instanceof MissingSecretError) {
      return { allowed: false, riskDecision, reason: cause.message, stage: "secrets" };
    }
    throw cause;
  }
}

export interface BlockedResultMeta {
  runId?: string;
  caseVersion?: string;
}

export function createBlockedResult(
  testCase: TestCase,
  riskDecision: RiskDecision,
  reason: string,
  now: () => Date = () => new Date(),
  started: Date = now(),
  meta: BlockedResultMeta = {}
): TestResult {
  const finished = now();
  const result: TestResult = {
    runId: meta.runId ?? `adhoc-${started.getTime()}`,
    caseId: testCase.id,
    caseVersion: meta.caseVersion ?? computeCaseVersion(testCase),
    title: testCase.title,
    project: testCase.project,
    environment: testCase.environment,
    priority: testCase.priority,
    status: "blocked",
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
    durationMs: finished.getTime() - started.getTime(),
    steps: [],
    assertions: [],
    evidence: [],
    events: [],
    riskDecision,
    ...(testCase.dslVersion !== undefined ? { dslVersion: testCase.dslVersion } : {}),
    error: reason
  };
  if (testCase.tags) result.tags = [...testCase.tags];
  const diagnosis = buildFailureContext({
    status: "blocked",
    error: reason,
    steps: [],
    assertions: [],
    events: [],
    riskDecision
  });
  if (diagnosis) result.diagnosis = diagnosis;
  return result;
}

interface StepContext {
  task: EgoTaskSpaceAdapter;
  page: EgoPageAdapter;
  pageLabel: string;
  openedPages: EgoPageAdapter[];
  runtime: EgoRuntimeAdapter;
  hardCancelGraceMs: number;
  baseUrl: string | undefined;
  signal: AbortSignal | undefined;
  inspector: InspectorSession | undefined;
  ignoreHTTPSErrors: boolean;
}

async function applyCertificatePolicy(ctx: StepContext, page: EgoPageAdapter): Promise<void> {
  if (!ctx.ignoreHTTPSErrors || typeof page.cdp !== "function") return;
  await page.cdp("Security.setIgnoreCertificateErrors", { ignore: true });
}

class CancelledError extends Error {
  constructor() {
    super("Run cancelled by signal");
    this.name = "CancelledError";
  }
}

class HardCancelledError extends Error {
  constructor(graceMs: number) {
    super(`Run hard-cancelled after ${graceMs}ms grace period`);
    this.name = "HardCancelledError";
  }
}

export async function runCase(input: TestCase, options: RunnerOptions): Promise<TestResult> {
  const testCase = validateTestCase(input, input.id ?? "test case");
  const now = options.now ?? (() => new Date());
  const started = now();
  const startedAt = started.toISOString();
  const runId = options.runId ?? `adhoc-${started.getTime()}`;
  const caseVersion = computeCaseVersion(testCase);
  const steps: TestResult["steps"] = [];
  const assertions: AssertionResult[] = [];
  const evidence: TestResult["evidence"] = [];

  const preflight = evaluateCasePreconditions(testCase, options);
  if (!preflight.allowed) {
    options.onEvent?.({
      type: "case:blocked",
      caseId: testCase.id,
      detail: { stage: preflight.stage, reason: preflight.reason }
    });
    return createBlockedResult(testCase, preflight.riskDecision, preflight.reason, now, started, {
      runId,
      caseVersion
    });
  }

  const { riskDecision, redact } = preflight;
  const resolvedCase = preflight.testCase;
  const redactMessage = (cause: unknown): string => redact(errorMessage(cause));
  const graceCandidate = options.hardCancelGraceMs ?? DEFAULT_HARD_CANCEL_GRACE_MS;
  const hardCancelGraceMs =
    Number.isFinite(graceCandidate) && graceCandidate >= 0
      ? graceCandidate
      : DEFAULT_HARD_CANCEL_GRACE_MS;

  const evidenceManager = options.evidenceDir
    ? new FileEvidenceManager(options.evidenceDir, redact, options.maskSelectors ?? [])
    : undefined;

  const eventBus = new EventBus();
  const inspector = new InspectorSession({
    runId,
    caseId: testCase.id,
    redact,
    now,
    bus: eventBus,
    monitor: options.monitor ?? true,
    onEvent: (event: TestEvent) => {
      options.onEvent?.({ type: "test:event", caseId: testCase.id, detail: event });
    }
  });

  let status: TestStatus = "passed";
  let error: string | undefined;
  let task: EgoTaskSpaceAdapter | undefined;
  let context: StepContext | undefined;

  const emit = (type: string, detail?: unknown) => {
    if (!options.onEvent) return;
    const event: { type: string; caseId: string; detail?: unknown } = {
      type,
      caseId: testCase.id
    };
    if (detail !== undefined) event.detail = redactUnknown(detail, redact);
    options.onEvent(event);
  };

  try {
    throwIfAborted(options.signal);
    task = await options.runtime.createTaskSpace(`autoqa-${testCase.id}`);
    const initialPage = task.page("p1");
    if (options.ignoreHTTPSErrors === true && typeof initialPage.cdp === "function") {
      await initialPage.cdp("Security.setIgnoreCertificateErrors", { ignore: true });
    }
    await inspector.attachPage(initialPage, "p1");
    context = {
      task,
      page: initialPage,
      pageLabel: "p1",
      openedPages: [initialPage],
      runtime: options.runtime,
      hardCancelGraceMs,
      baseUrl: options.baseUrl,
      signal: options.signal,
      inspector,
      ignoreHTTPSErrors: options.ignoreHTTPSErrors === true
    };

    for (const step of resolvedCase.steps) {
      throwIfAborted(options.signal);
      // Drain leftovers before the step starts: events still sitting in the
      // buffer belong to earlier activity and must not inherit this step's id.
      try {
        await inspector.collect();
      } catch {
        // Monitoring failures must not break test execution.
      }
      const stepStart = now();
      emit("step:start", step);
      const maxAttempts = step.retry?.maxAttempts ?? 1;
      const delayMs = step.retry?.delayMs ?? 0;
      let attempts = 0;
      let lastCause: unknown;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        attempts = attempt;
        throwIfAborted(options.signal);
        try {
          await guardAction(executeStep(context, step), context);
          lastCause = undefined;
          break;
        } catch (cause) {
          lastCause = cause;
          if (
            cause instanceof CancelledError ||
            cause instanceof HardCancelledError ||
            options.signal?.aborted
          ) {
            break;
          }
          if (attempt < maxAttempts) {
            if (delayMs > 0) await cancellableDelay(delayMs, options.signal);
            emit("step:retry", { stepId: step.id, attempt, maxAttempts, error: redactMessage(cause) });
          }
        }
      }

      // Collect page events for this step before recording the outcome or
      // throwing. The step window lets the inspector leave late/leftover
      // events unassigned when their timestamps fall outside the step.
      const finished = now();
      try {
        await inspector.collect(step.id, { startedAt: stepStart, finishedAt: finished });
      } catch {
        // Monitoring failures must not break test execution.
      }

      if (lastCause === undefined) {
        steps.push({
          stepId: step.id,
          status: "passed",
          startedAt: stepStart.toISOString(),
          finishedAt: finished.toISOString(),
          durationMs: finished.getTime() - stepStart.getTime(),
          pageLabel: context.pageLabel,
          attempts
        });
        emit("step:passed", { stepId: step.id, attempts });
      } else {
        const cancelled =
          lastCause instanceof CancelledError ||
          lastCause instanceof HardCancelledError ||
          Boolean(options.signal?.aborted);
        steps.push({
          stepId: step.id,
          status: cancelled ? "blocked" : "failed",
          startedAt: stepStart.toISOString(),
          finishedAt: finished.toISOString(),
          durationMs: finished.getTime() - stepStart.getTime(),
          pageLabel: context.pageLabel,
          attempts,
          message: redactMessage(lastCause)
        });
        emit(cancelled ? "step:cancelled" : "step:failed", {
          stepId: step.id,
          attempts,
          error: redactMessage(lastCause)
        });
        throw lastCause;
      }
    }

    // Capture events buffered before assertions (and eligible response bodies)
    // so network-status / response-field assertions see them without changing
    // step attribution rules.
    try {
      await inspector.collect(undefined);
    } catch {
      // Monitoring failures must not break test execution.
    }
    try {
      await inspector.captureResponseBodies();
    } catch {
      // Response body capture must not break test execution.
    }
    const assertionEvents = inspector.events;
    const responseBodies = new Map<string, unknown>();
    for (const event of assertionEvents) {
      if (event.metadata && "responseBody" in event.metadata) {
        responseBodies.set(event.id, event.metadata.responseBody);
      }
    }
    for (const assertion of resolvedCase.assertions) {
      throwIfAborted(options.signal);
      const result = await guardAction(
        evaluateAssertionWithContext(
          {
            page: context.page,
            events: assertionEvents,
            responseBodies,
            monitorDisabled: options.monitor === false
          },
          assertion
        ),
        context
      );
      const safeResult = redactUnknown(result, redact);
      assertions.push(safeResult);
      if (safeResult.status === "failed") {
        status = "failed";
        emit("assertion:failed", { assertion: safeResult });
      }
    }
    throwIfAborted(options.signal);
  } catch (cause) {
    if (cause instanceof HardCancelledError) {
      status = "blocked";
      error = redact(cause.message);
      emit("case:hard-cancelled", { graceMs: hardCancelGraceMs });
    } else if (cause instanceof CancelledError || options.signal?.aborted) {
      status = "blocked";
      error = "Run cancelled by signal";
      emit("case:cancelled");
    } else {
      status = "failed";
      error = redactMessage(cause);
      emit("case:failed", { error });
    }
  } finally {
    try {
      await inspector.collect(undefined);
    } catch {
      // Best effort event drain before cleanup.
    }
    // Evidence must be captured before Ego closes the Page and finishes the space.
    if (evidenceManager && context?.page) {
      const label = status === "passed" ? "final" : "failure";
      try {
        evidence.push(await evidenceManager.captureScreenshot(context.page, testCase.id, label));
      } catch (cause) {
        emit("evidence:failed", { kind: "screenshot", error: redactMessage(cause) });
      }
      try {
        evidence.push(await evidenceManager.captureSnapshot(context.page, testCase.id, label));
      } catch (cause) {
        emit("evidence:failed", { kind: "snapshot", error: redactMessage(cause) });
      }
    }
    // Ego lifecycle: closing a Page only closes that tab. Finishing the
    // TaskSpace (task.finish({ keep: [] })) is the goal-end release protocol.
    if (context) {
      for (const page of context.openedPages) {
        try { await page.close?.(); } catch { /* cleanup must not mask test result */ }
      }
    }
    try { await task?.finish({ keep: [] }); } catch { /* cleanup must not mask test result */ }
  }

  const finished = now();
  const events = stripResponseBodies(inspector.events);
  for (const message of Array.from(new Set(inspector.monitorErrors))) {
    emit("monitor:warning", { message });
  }
  const result: TestResult = {
    runId,
    caseId: testCase.id,
    caseVersion,
    title: testCase.title,
    project: testCase.project,
    environment: testCase.environment,
    priority: testCase.priority,
    status,
    startedAt,
    finishedAt: finished.toISOString(),
    durationMs: finished.getTime() - started.getTime(),
    steps,
    assertions,
    evidence,
    events,
    riskDecision,
    ...(error ? { error } : {})
  };
  if (testCase.tags) result.tags = [...testCase.tags];
  if (testCase.dslVersion !== undefined) result.dslVersion = testCase.dslVersion;
  const diagnosis = buildFailureContext({
    status,
    ...(error !== undefined ? { error } : {}),
    steps,
    assertions,
    events,
    riskDecision,
    ...(context?.pageLabel !== undefined ? { pageLabel: context.pageLabel } : {})
  });
  if (diagnosis) result.diagnosis = diagnosis;
  return result;
}

async function executeStep(ctx: StepContext, step: TestStep): Promise<void> {
  const timeoutOptions = (): { timeoutMs?: number } => {
    const options: { timeoutMs?: number } = {};
    if (step.timeoutMs !== undefined) options.timeoutMs = step.timeoutMs;
    return options;
  };

  switch (step.action) {
    case "goto": {
      const url = String(step.value ?? "");
      if (!url) throw new Error(`Step ${step.id}: goto requires a URL`);
      const target = /^https?:\/\//i.test(url) || !ctx.baseUrl
        ? url
        : new URL(url, ctx.baseUrl).toString();
      const options: {
        timeoutMs?: number;
        waitUntil?: "commit" | "domcontentloaded" | "load" | "networkidle";
      } = {};
      if (step.timeoutMs !== undefined) options.timeoutMs = step.timeoutMs;
      if (step.waitUntil !== undefined) options.waitUntil = step.waitUntil;
      await ctx.page.goto(target, options);
      return;
    }
    case "click": {
      if (!step.target) throw new Error(`Step ${step.id}: click requires target`);
      await ctx.page.click(step.target, timeoutOptions());
      return;
    }
    case "fill": {
      if (!step.target) throw new Error(`Step ${step.id}: fill requires target`);
      await ctx.page.fill(step.target, String(step.value ?? ""), timeoutOptions());
      return;
    }
    case "select": {
      if (!step.target) throw new Error(`Step ${step.id}: select requires target`);
      if (!ctx.page.select) throw new Error(`Step ${step.id}: adapter does not support select`);
      await ctx.page.select(step.target, step.value as EgoSelectValue, timeoutOptions());
      return;
    }
    case "check":
    case "uncheck": {
      if (!step.target) throw new Error(`Step ${step.id}: ${step.action} requires target`);
      if (!ctx.page.isChecked) {
        throw new Error(`Step ${step.id}: adapter does not support ${step.action}`);
      }
      const desired = step.action === "check";
      const current = await ctx.page.isChecked(step.target);
      if (current !== desired) {
        await ctx.page.click(step.target, timeoutOptions());
      }
      return;
    }
    case "upload": {
      if (!step.target) throw new Error(`Step ${step.id}: upload requires target`);
      if (!ctx.page.setInputFiles) throw new Error(`Step ${step.id}: adapter does not support upload`);
      const rawPaths = Array.isArray(step.value)
        ? step.value.map((item) => String(item))
        : [String(step.value ?? "")];
      if (rawPaths.length === 0 || rawPaths.some((item) => item.length === 0)) {
        throw new Error(`Step ${step.id}: upload requires a non-empty file path`);
      }
      const paths = rawPaths.map((item) =>
        path.isAbsolute(item) ? item : path.resolve(process.cwd(), item)
      );
      await ctx.page.setInputFiles(step.target, paths);
      return;
    }
    case "wait": {
      if (!step.target) throw new Error(`Step ${step.id}: wait requires a text target`);
      await waitForText(ctx.page, step.target, step.timeoutMs ?? 10_000, ctx.signal, ctx);
      return;
    }
    case "waitSelector": {
      if (!step.target) throw new Error(`Step ${step.id}: waitSelector requires target`);
      if (!ctx.page.waitForSelector) {
        throw new Error(`Step ${step.id}: adapter does not support waitSelector`);
      }
      const options: {
        state?: "attached" | "detached" | "visible" | "hidden";
        timeoutMs?: number;
      } = {
        timeoutMs: step.timeoutMs ?? 10_000
      };
      if (step.state !== undefined) options.state = step.state;
      await ctx.page.waitForSelector(step.target, options);
      return;
    }
    case "waitUrl": {
      const expected = String(step.value ?? "");
      if (!expected) throw new Error(`Step ${step.id}: waitUrl requires expected URL text`);
      await waitForUrl(ctx.page, expected, step.timeoutMs ?? 10_000, ctx.signal, ctx);
      return;
    }
    case "scroll": {
      if (!ctx.page.scroll) throw new Error(`Step ${step.id}: adapter does not support scroll`);
      const options: EgoScrollOptions = {};
      if (step.value && typeof step.value === "object" && !Array.isArray(step.value)) {
        const raw = step.value as { direction?: EgoScrollOptions["direction"]; amount?: number };
        if (raw.direction !== undefined) options.direction = raw.direction;
        if (raw.amount !== undefined) options.amount = raw.amount;
      }
      await ctx.page.scroll(options);
      return;
    }
    case "acceptDialog": {
      if (!ctx.page.acceptDialog) {
        throw new Error(`Step ${step.id}: adapter does not support acceptDialog`);
      }
      const promptText = typeof step.value === "string" ? step.value : undefined;
      const handled = await ctx.page.acceptDialog(promptText);
      if (handled === false) throw new Error(`Step ${step.id}: acceptDialog found no pending dialog`);
      return;
    }
    case "dismissDialog": {
      if (!ctx.page.dismissDialog) {
        throw new Error(`Step ${step.id}: adapter does not support dismissDialog`);
      }
      const handled = await ctx.page.dismissDialog();
      if (handled === false) throw new Error(`Step ${step.id}: dismissDialog found no pending dialog`);
      return;
    }
    case "newPage": {
      if (!ctx.task.newPage) throw new Error(`Step ${step.id}: adapter does not support newPage`);
      const next = await ctx.task.newPage();
      await applyCertificatePolicy(ctx, next);
      const previousCount = ctx.openedPages.length;
      if (!ctx.openedPages.includes(next)) ctx.openedPages.push(next);
      ctx.page = next;
      // Ego labels agent pages p1, p2, ...; keep the runner label in sync so
      // StepResult/diagnosis can correlate events to the active page.
      ctx.pageLabel = `p${Math.max(ctx.openedPages.length, previousCount + 1)}`;
      await ctx.inspector?.attachPage(next, ctx.pageLabel);
      return;
    }
    case "switchPage": {
      const label = String(step.value ?? "");
      if (!label) throw new Error(`Step ${step.id}: switchPage requires a page label`);
      const next = ctx.task.page(label);
      await applyCertificatePolicy(ctx, next);
      if (!ctx.openedPages.includes(next)) ctx.openedPages.push(next);
      ctx.page = next;
      ctx.pageLabel = label;
      await ctx.inspector?.attachPage(next, label);
      return;
    }
    default:
      throw new Error(`Unsupported action: ${step.action}`);
  }
}

/**
 * Soft cancellation lets an in-flight action finish; if the signal is aborted
 * and the action still has not settled after the grace period, the runtime is
 * force-closed and the wait rejects with HardCancelledError.
 */
function guardAction<T>(action: Promise<T>, ctx: StepContext): Promise<T> {
  const signal = ctx.signal;
  if (!signal) return action;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      signal.removeEventListener("abort", onAbort);
    };
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const onAbort = () => {
      if (settled || timer) return;
      timer = setTimeout(() => {
        settle(() => {
          void emergencyClose(ctx.runtime);
          reject(new HardCancelledError(ctx.hardCancelGraceMs));
        });
      }, ctx.hardCancelGraceMs);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    action.then(
      (value) => settle(() => resolve(value)),
      (cause) => settle(() => reject(cause))
    );
  });
}

function emergencyClose(runtime: EgoRuntimeAdapter): Promise<void> {
  if (typeof runtime.forceClose === "function") {
    try {
      return Promise.resolve(runtime.forceClose()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  }
  if (typeof runtime.close === "function") {
    try {
      return Promise.resolve(runtime.close()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  }
  return Promise.resolve();
}

async function waitForText(
  page: EgoPageAdapter,
  expected: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  ctx: StepContext
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    throwIfAborted(signal);
    const text = await guardAction(page.getText(), ctx);
    if (text.includes(expected)) return;
    await cancellableDelay(250, signal);
  }
  throw new Error(`Timed out waiting for text: ${expected}`);
}

async function waitForUrl(
  page: EgoPageAdapter,
  expected: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  ctx: StepContext
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    throwIfAborted(signal);
    const url = await guardAction(page.currentUrl(), ctx);
    if (url.includes(expected)) return;
    await cancellableDelay(250, signal);
  }
  throw new Error(`Timed out waiting for URL to contain: ${expected}`);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CancelledError();
}

function cancellableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new CancelledError());
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Removes in-memory response bodies from events before persisting results so
 * reports/history do not grow with payloads or retain captured content.
 */
function stripResponseBodies(events: TestEvent[]): TestEvent[] {
  return events.map((event) => {
    const metadata = event.metadata;
    if (!metadata || (!("responseBody" in metadata) && !("responseBodyTruncated" in metadata))) {
      return event;
    }
    const { responseBody: _body, responseBodyTruncated: _truncated, ...rest } = metadata;
    if (Object.keys(rest).length === 0) {
      const { metadata: _metadata, ...eventRest } = event;
      return eventRest;
    }
    return { ...event, metadata: rest };
  });
}
