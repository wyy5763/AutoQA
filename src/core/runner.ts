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
import { evaluateAssertion } from "../assertions/engine.js";
import { FileEvidenceManager } from "../evidence/manager.js";
import { validateTestCase } from "./schema.js";
import { MissingSecretError, resolveSecrets } from "../secrets/resolver.js";
import { createRedactor, redactUnknown, type Redactor } from "../secrets/redact.js";
import {
  evaluateRiskPolicy,
  type RiskApproval,
  type RiskPolicyOptions
} from "../policies/risk-policy.js";

export interface RunnerOptions {
  runtime: EgoRuntimeAdapter;
  baseUrl?: string;
  evidenceDir?: string;
  /** Environment used to resolve `${VAR}` placeholders. Default: process.env. */
  env?: Record<string, string | undefined>;
  allowCaution?: boolean;
  allowDestructive?: boolean;
  approval?: RiskApproval;
  /** Cancels the run between actions, retries and waits. Cleanup still runs. */
  signal?: AbortSignal;
  now?: () => Date;
  onEvent?: (event: { type: string; caseId: string; detail?: unknown }) => void;
}

interface StepContext {
  task: EgoTaskSpaceAdapter;
  page: EgoPageAdapter;
  openedPages: EgoPageAdapter[];
  baseUrl?: string;
  signal?: AbortSignal;
}

class CancelledError extends Error {
  constructor() {
    super("Run cancelled by signal");
    this.name = "CancelledError";
  }
}

export async function runCase(input: TestCase, options: RunnerOptions): Promise<TestResult> {
  const testCase = validateTestCase(input, input.id ?? "test case");
  const now = options.now ?? (() => new Date());
  const started = now();
  const steps: TestResult["steps"] = [];
  const assertions: AssertionResult[] = [];
  const evidence: TestResult["evidence"] = [];

  const policyOptions: RiskPolicyOptions = {};
  if (options.allowCaution !== undefined) policyOptions.allowCaution = options.allowCaution;
  if (options.allowDestructive !== undefined) policyOptions.allowDestructive = options.allowDestructive;
  if (options.approval !== undefined) policyOptions.approval = options.approval;
  const riskDecision = evaluateRiskPolicy(testCase.risk, policyOptions);

  const identity: Redactor = (text) => text;
  if (!riskDecision.allowed) {
    options.onEvent?.({
      type: "case:blocked",
      caseId: testCase.id,
      detail: { risk: riskDecision.risk, reason: riskDecision.reason }
    });
    return blockedResult(testCase, started, now(), riskDecision, riskDecision.reason);
  }

  let resolvedSecrets: ReturnType<typeof resolveSecrets>;
  try {
    resolvedSecrets = resolveSecrets(testCase, options.env ?? process.env);
  } catch (cause) {
    if (cause instanceof MissingSecretError) {
      options.onEvent?.({
        type: "case:blocked",
        caseId: testCase.id,
        detail: { reason: cause.message }
      });
      return blockedResult(testCase, started, now(), riskDecision, cause.message);
    }
    throw cause;
  }

  const resolvedCase = resolvedSecrets.testCase;
  const redact = createRedactor(resolvedSecrets.secretValues);
  const redactMessage = (cause: unknown): string => redact(errorMessage(cause));

  const evidenceManager = options.evidenceDir
    ? new FileEvidenceManager(options.evidenceDir, redact)
    : undefined;

  let status: TestStatus = "passed";
  let error: string | undefined;
  let task: EgoTaskSpaceAdapter | undefined;
  let context: StepContext | undefined;
  const startedAt = started.toISOString();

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
    context = {
      task,
      page: initialPage,
      openedPages: [initialPage],
      ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {})
    };

    for (const step of resolvedCase.steps) {
      throwIfAborted(options.signal);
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
          await executeStep(context, step);
          lastCause = undefined;
          break;
        } catch (cause) {
          lastCause = cause;
          if (cause instanceof CancelledError || options.signal?.aborted) break;
          if (attempt < maxAttempts) {
            if (delayMs > 0) await cancellableDelay(delayMs, options.signal);
            emit("step:retry", { stepId: step.id, attempt, maxAttempts, error: redactMessage(cause) });
          }
        }
      }

      const finished = now();
      if (lastCause === undefined) {
        steps.push({
          stepId: step.id,
          status: "passed",
          startedAt: stepStart.toISOString(),
          finishedAt: finished.toISOString(),
          durationMs: finished.getTime() - stepStart.getTime(),
          attempts
        });
        emit("step:passed", { stepId: step.id, attempts });
      } else {
        steps.push({
          stepId: step.id,
          status: "failed",
          startedAt: stepStart.toISOString(),
          finishedAt: finished.toISOString(),
          durationMs: finished.getTime() - stepStart.getTime(),
          attempts,
          message: redactMessage(lastCause)
        });
        emit("step:failed", { stepId: step.id, attempts, error: redactMessage(lastCause) });
        throw lastCause;
      }
    }

    for (const assertion of resolvedCase.assertions) {
      throwIfAborted(options.signal);
      const result = await evaluateAssertion(context.page, assertion);
      const safeResult = redactUnknown(result, redact);
      assertions.push(safeResult);
      if (safeResult.status === "failed") {
        status = "failed";
        emit("assertion:failed", { assertion: safeResult });
      }
    }
  } catch (cause) {
    if (cause instanceof CancelledError || options.signal?.aborted) {
      status = "blocked";
      error = "Run cancelled by signal";
      emit("case:cancelled");
    } else {
      status = "failed";
      error = redactMessage(cause);
      emit("case:failed", { error });
    }
  } finally {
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
  return {
    caseId: testCase.id,
    title: testCase.title,
    project: testCase.project,
    environment: testCase.environment,
    status,
    startedAt,
    finishedAt: finished.toISOString(),
    durationMs: finished.getTime() - started.getTime(),
    steps,
    assertions,
    evidence,
    riskDecision,
    ...(error ? { error } : {})
  };
}

function blockedResult(
  testCase: TestCase,
  started: Date,
  finished: Date,
  riskDecision: RiskDecision,
  reason: string
): TestResult {
  return {
    caseId: testCase.id,
    title: testCase.title,
    project: testCase.project,
    environment: testCase.environment,
    status: "blocked",
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
    durationMs: finished.getTime() - started.getTime(),
    steps: [],
    assertions: [],
    evidence: [],
    riskDecision,
    error: reason
  };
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
      await waitForText(ctx.page, step.target, step.timeoutMs ?? 10_000, ctx.signal);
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
      await waitForUrl(ctx.page, expected, step.timeoutMs ?? 10_000, ctx.signal);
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
      if (!ctx.openedPages.includes(next)) ctx.openedPages.push(next);
      ctx.page = next;
      return;
    }
    case "switchPage": {
      const label = String(step.value ?? "");
      if (!label) throw new Error(`Step ${step.id}: switchPage requires a page label`);
      const next = ctx.task.page(label);
      if (!ctx.openedPages.includes(next)) ctx.openedPages.push(next);
      ctx.page = next;
      return;
    }
    default:
      throw new Error(`Unsupported action: ${step.action}`);
  }
}

async function waitForText(
  page: EgoPageAdapter,
  expected: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    throwIfAborted(signal);
    if ((await page.getText()).includes(expected)) return;
    await cancellableDelay(250, signal);
  }
  throw new Error(`Timed out waiting for text: ${expected}`);
}

async function waitForUrl(
  page: EgoPageAdapter,
  expected: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    throwIfAborted(signal);
    if ((await page.currentUrl()).includes(expected)) return;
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
