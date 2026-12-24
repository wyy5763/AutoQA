import type { TestEvent } from "../events/types.js";
import type { FailureDiagnosis } from "../judgment/failure-classifier.js";

export type TestStatus = "passed" | "failed" | "skipped" | "blocked";
export type Severity = "critical" | "high" | "medium" | "low";
export type RiskLevel = "safe" | "caution" | "destructive";

export interface StepRetry {
  maxAttempts?: number;
  delayMs?: number;
  /**
   * Explicitly opts a non-idempotent action into retries (or denies retries
   * for a normally retryable action when false). Defaults are action-based.
   */
  idempotent?: boolean;
}

export interface TestStep {
  id: string;
  action: string;
  target?: string;
  value?: unknown;
  timeoutMs?: number;
  description?: string;
  state?: "attached" | "detached" | "visible" | "hidden";
  waitUntil?: "commit" | "domcontentloaded" | "load" | "networkidle";
  retry?: StepRetry;
}

export type TestCaseDslVersion = "0.3" | "0.4";

export interface TestCase {
  /** Test DSL version; omitted defaults to "0.3". New assertions require "0.4". */
  dslVersion?: TestCaseDslVersion;
  id: string;
  title: string;
  project: string;
  environment: string;
  priority: "P0" | "P1" | "P2" | "P3";
  risk: RiskLevel;
  tags?: string[];
  preconditions?: string[];
  steps: TestStep[];
  assertions: AssertionSpec[];
}

export type AssertionMode = "contains" | "equals" | "regex";

export type ResponseFieldValueType = "string" | "number" | "boolean" | "object" | "array";

export type ResponseFieldMode = "equals" | "contains" | "regex" | "exists" | "type";

export type AssertionSpec =
  | { type: "text"; expected: string; mode?: AssertionMode; target?: string }
  | { type: "url"; expected: string; mode?: AssertionMode }
  | { type: "visible"; target: string }
  | { type: "not-visible"; target: string }
  | { type: "count"; target: string; expected: number }
  | {
      type: "attribute";
      target: string;
      attribute: string;
      expected: string | number | boolean;
      mode?: AssertionMode;
    }
  | {
      type: "form-value";
      target: string;
      expected: string | string[] | boolean | number;
      mode?: AssertionMode;
    }
  | {
      type: "network-status";
      urlContains?: string;
      urlPattern?: string;
      method?: string;
      status?: number;
      statusRange?: { min: number; max: number };
      stepId?: string;
    }
  | {
      type: "response-field";
      urlContains?: string;
      urlPattern?: string;
      method?: string;
      path: string;
      expected?: unknown;
      mode?: ResponseFieldMode;
      valueType?: ResponseFieldValueType;
    };

export interface StepResult {
  stepId: string;
  status: TestStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  /** Page label the step was executing on (e.g. `p1`, `p2`). */
  pageLabel?: string;
  attempts?: number;
  message?: string;
  data?: unknown;
}

export interface AssertionResult {
  assertion: AssertionSpec;
  status: "passed" | "failed";
  message: string;
  actual?: unknown;
  expected?: unknown;
}

export interface RiskDecision {
  risk: RiskLevel;
  allowed: boolean;
  reason: string;
  approvalId?: string;
  approvedBy?: string;
}

export interface TestResult {
  runId?: string;
  caseId: string;
  caseVersion?: string;
  /** Test DSL version declared by the executed case (v0.4 cases only). */
  dslVersion?: TestCaseDslVersion;
  title: string;
  project: string;
  environment: string;
  priority?: TestCase["priority"];
  tags?: string[];
  status: TestStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  steps: StepResult[];
  assertions: AssertionResult[];
  evidence: EvidenceRecord[];
  events?: TestEvent[];
  diagnosis?: FailureDiagnosis;
  riskDecision?: RiskDecision;
  error?: string;
}

export interface EvidenceRecord {
  id: string;
  kind: "screenshot" | "snapshot" | "console" | "network" | "trace" | "other";
  path?: string;
  capturedAt: string;
  description?: string;
  metadata?: Record<string, unknown>;
}
