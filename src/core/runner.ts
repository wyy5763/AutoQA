import type { AssertionResult, TestCase, TestResult, TestStatus } from "./types.js";
import type { EgoPageAdapter, EgoRuntimeAdapter } from "../ego/contracts.js";
import { evaluateAssertion } from "../assertions/engine.js";
import { FileEvidenceManager } from "../evidence/manager.js";

export interface RunnerOptions {
  runtime: EgoRuntimeAdapter;
  baseUrl?: string;
  evidenceDir?: string;
  now?: () => Date;
  onEvent?: (event: { type: string; caseId: string; detail?: unknown }) => void;
}

export async function runCase(testCase: TestCase, options: RunnerOptions): Promise<TestResult> {
  const now = options.now ?? (() => new Date());
  const started = now();
  const steps: TestResult["steps"] = [];
  const assertions: AssertionResult[] = [];
  const evidence: TestResult["evidence"] = [];
  const evidenceManager = options.evidenceDir ? new FileEvidenceManager(options.evidenceDir) : undefined;
  let status: TestStatus = "passed";
  let error: string | undefined;
  let task: Awaited<ReturnType<EgoRuntimeAdapter["createTaskSpace"]>> | undefined;
  let page: EgoPageAdapter | undefined;

  const emit = (type: string, detail?: unknown) =>
    options.onEvent?.({ type, caseId: testCase.id, detail });

  try {
    task = await options.runtime.createTaskSpace(`autoqa-${testCase.id}`);
    page = task.page("p1");

    for (const step of testCase.steps) {
      const stepStart = now();
      emit("step:start", step);
      try {
        await executeStep(page, step, options.baseUrl);
        steps.push({
          stepId: step.id,
          status: "passed",
          startedAt: stepStart.toISOString(),
          finishedAt: now().toISOString(),
          durationMs: now().getTime() - stepStart.getTime()
        });
        emit("step:passed", { stepId: step.id });
      } catch (cause) {
        const finished = now();
        steps.push({
          stepId: step.id,
          status: "failed",
          startedAt: stepStart.toISOString(),
          finishedAt: finished.toISOString(),
          durationMs: finished.getTime() - stepStart.getTime(),
          message: errorMessage(cause)
        });
        status = "failed";
        throw cause;
      }
    }

    for (const assertion of testCase.assertions) {
      const result = await evaluateAssertion(page, assertion);
      assertions.push(result);
      if (result.status === "failed") status = "failed";
    }
  } catch (cause) {
    status = "failed";
    error = errorMessage(cause);
    emit("case:failed", { error });
  } finally {
    // Evidence must be captured before Ego closes the Page and finishes the space.
    if (evidenceManager && page) {
      const label = status === "passed" ? "final" : "failure";
      try {
        evidence.push(await evidenceManager.captureScreenshot(page, testCase.id, label));
      } catch (cause) {
        emit("evidence:failed", { kind: "screenshot", error: errorMessage(cause) });
      }
      try {
        evidence.push(await evidenceManager.captureSnapshot(page, testCase.id, label));
      } catch (cause) {
        emit("evidence:failed", { kind: "snapshot", error: errorMessage(cause) });
      }
    }
    // Ego lifecycle: closing a Page only closes that tab. Finishing the
    // TaskSpace (task.finish({ keep: [] })) is the goal-end release protocol.
    try { await page?.close?.(); } catch { /* cleanup must not mask test result */ }
    try { await task?.finish({ keep: [] }); } catch { /* cleanup must not mask test result */ }
  }

  const finished = now();
  return {
    caseId: testCase.id,
    title: testCase.title,
    project: testCase.project,
    environment: testCase.environment,
    status,
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
    durationMs: finished.getTime() - started.getTime(),
    steps,
    assertions,
    evidence,
    ...(error ? { error } : {})
  };
}

async function executeStep(page: EgoPageAdapter, step: TestCase["steps"][number], baseUrl?: string): Promise<void> {
  const timeoutMs = step.timeoutMs;
  switch (step.action) {
    case "goto": {
      const url = String(step.value ?? step.target ?? "");
      if (!url) throw new Error(`Step ${step.id}: goto requires a URL`);
      await page.goto(/^https?:\/\//i.test(url) || !baseUrl ? url : new URL(url, baseUrl).toString(), timeoutMs === undefined ? {} : { timeoutMs });
      return;
    }
    case "click":
      if (!step.target) throw new Error(`Step ${step.id}: click requires target`);
      await page.click(step.target, timeoutMs === undefined ? {} : { timeoutMs });
      return;
    case "fill":
      if (!step.target) throw new Error(`Step ${step.id}: fill requires target`);
      await page.fill(step.target, String(step.value ?? ""), timeoutMs === undefined ? {} : { timeoutMs });
      return;
    case "wait":
      if (!step.target) throw new Error(`Step ${step.id}: wait requires a text target`);
      await waitForText(page, step.target, timeoutMs ?? 10_000);
      return;
    default:
      throw new Error(`Unsupported action: ${step.action}`);
  }
}

async function waitForText(page: EgoPageAdapter, expected: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await page.getText()).includes(expected)) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for text: ${expected}`);
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
