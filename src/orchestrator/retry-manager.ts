import type { StageState } from "./types.js";

export interface StageAbortHandle {
  signal: AbortSignal;
  timedOut: () => boolean;
  cleanup: () => void;
}

/**
 * Creates the abort signal for a single stage attempt: it aborts on external
 * cancellation or when the stage timeout elapses (and reports which happened).
 */
export function createStageAbort(external: AbortSignal | undefined, timeoutMs: number): StageAbortHandle {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = (): void => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, Math.floor(timeoutMs)));
  if (typeof timer.unref === "function") timer.unref();
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    }
  };
}

/** A failed attempt may be retried while attempts <= maxStageRetries (1 retry = 2 total attempts). */
export function canRetryStage(stage: StageState, maxStageRetries: number): boolean {
  return stage.attempts <= maxStageRetries;
}

export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
