import type { AssertionResult, RiskDecision, StepResult, TestStatus } from "../core/types.js";
import type { TestEvent } from "../events/types.js";
import { classifyFailure, type FailureDiagnosis, type FailureSignals } from "./failure-classifier.js";

export interface FailureContextInput {
  status: TestStatus;
  error?: string;
  steps: StepResult[];
  assertions: AssertionResult[];
  events: TestEvent[];
  riskDecision?: RiskDecision;
  /** Page active when assertions were evaluated (used for assertion failures). */
  pageLabel?: string;
}

/** Collects run signals and produces the deterministic failure diagnosis. */
export function buildFailureContext(input: FailureContextInput): FailureDiagnosis | undefined {
  if (input.status === "passed") return undefined;
  const failedStep = [...input.steps]
    .reverse()
    .find((step) => step.status === "failed" || step.status === "blocked");
  const failedAssertions = input.assertions.filter((assertion) => assertion.status === "failed");
  const signals: FailureSignals = {
    status: input.status,
    events: input.events,
    riskBlocked: input.riskDecision ? !input.riskDecision.allowed : false
  };
  if (input.error !== undefined) signals.error = input.error;
  if (failedStep) {
    signals.failedStepId = failedStep.stepId;
    if (failedStep.message !== undefined) signals.failedStepMessage = failedStep.message;
    signals.failedWindow = {
      startedAt: failedStep.startedAt,
      finishedAt: failedStep.finishedAt
    };
    if (failedStep.pageLabel !== undefined) {
      signals.failedPageLabel = failedStep.pageLabel;
    }
  }
  if (signals.failedPageLabel === undefined && input.pageLabel !== undefined) {
    signals.failedPageLabel = input.pageLabel;
  }
  if (failedAssertions.length > 0) {
    signals.failedAssertionMessages = failedAssertions.map(
      (assertion) => `${assertion.assertion.type}: ${assertion.message}`
    );
  }
  return classifyFailure(signals);
}
