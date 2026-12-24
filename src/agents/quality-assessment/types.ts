import type { ExecutionCaseResultRecord, ExecutionSummaryFile } from "../test-execution/types.js";
import type { Priority } from "../base/types.js";
import type { TestDimension } from "../../knowledge/index.js";
import type { ScenarioExclusion, TestScenario } from "../test-design/types.js";
import type { RequirementAnalysis } from "../requirement-analysis/types.js";
import type { PageExploration } from "../page-exploration/types.js";
import type { TestCase } from "../../core/types.js";

export type DefectCategory =
  | "FUNC"
  | "LOGIC"
  | "SECURITY"
  | "DATA"
  | "DESIGN"
  | "UX"
  | "COMPATIBILITY"
  | "ENVIRONMENT"
  | "AUTOMATION";

export type DefectSeverity = "critical" | "high" | "medium" | "low";

export interface QualityDefect {
  defectId: string;
  category: DefectCategory;
  severity: DefectSeverity;
  title: string;
  description: string;
  caseId?: string;
  runId?: string;
  scenarioId?: string;
  evidenceRefs: string[];
  sourceRefs: string[];
  suggestion?: string;
  confirmed?: boolean;
}

export interface AutomationIssue {
  issueId: string;
  category: string;
  title: string;
  description?: string;
  caseId?: string;
  runId?: string;
  diagnosisCategory?: string;
  falsePositiveRisk?: boolean;
}

export type CoverageGapCategory = TestDimension | "execution";

export interface QualityCoverageGap {
  gapId: string;
  featureId: string;
  dimension: string;
  missingScenario: string;
  category: CoverageGapCategory;
  severity: DefectSeverity;
  suggestedAction?: string;
  closable?: boolean;
  /** Original scenario dimension preserved when category is "execution". */
  sourceDimension?: string;
  /** True when the gap is caused by structural-only assertions and needs a business assertion. */
  requiresBusinessAssertion?: boolean;
  /** Risk notes for write/delete gaps routed to retest. */
  riskNotes?: string;
  /** Data cleanup plan for write/delete gaps routed to retest. */
  dataCleanupPlan?: string;
  /** How the gap should be closed: design / assertion_upgrade / reexecute / manual. */
  route?: "design" | "assertion_upgrade" | "reexecute" | "manual";
}

export interface QualityGateResult {
  passed: boolean;
  blockers: string[];
  disclosures: string[];
}

export interface QualityAssessment {
  schemaVersion?: 1;
  projectId: string;
  taskId: string;
  generatedAt?: string;
  defects: QualityDefect[];
  automationIssues: AutomationIssue[];
  coverageGaps: QualityCoverageGap[];
  gate: QualityGateResult;
  summary: Record<string, unknown>;
  qualityConclusion?: string;
  retestRequested?: boolean;
  retestRequestRef?: string;
}

export interface QualityAssessmentAgentInput {
  requirementsFile: string;
  explorationFile: string;
  scenariosFile: string;
  casesFile: string;
  coverageFile?: string;
  executionFile: string;
  gapsFile?: string;
  /** Maximum retest rounds for the workflow (default from knowledge). */
  maxRounds?: number;
  /** Previous round quality-assessment.json (for history/dedupe). */
  previousQualityFile?: string;
  /** Previous round retest-request.json (same gap is not requested twice). */
  previousRetestRequestFile?: string;
}

export interface QualityAssessmentAgentOutput {
  filePath: string;
  retestRequestFile?: string;
  assessment: QualityAssessment;
}

export interface ReviewContext {
  scenarios: TestScenario[];
  exclusions: ScenarioExclusion[];
  casesById: Map<string, TestCase>;
  caseScenarioMap: Record<string, string>;
  execution: ExecutionSummaryFile;
  resultsByRunId: Map<string, import("../../core/types.js").TestResult>;
  workspaceRel: (filePath: string) => string;
  now: () => Date;
}

export interface QualityContextInput {
  projectId: string;
  taskId: string;
  analysis: RequirementAnalysis;
  exploration: PageExploration;
  scenarios: TestScenario[];
  exclusions: ScenarioExclusion[];
  cases: TestCase[];
  caseScenarioMap: Record<string, string>;
  execution: ExecutionSummaryFile;
  coverageFile?: string;
  designCoverage?: import("../test-design/types.js").TestDesignCoverageFile;
  designGaps?: import("../test-design/types.js").DesignGapsFile;
  round: number;
  maxRounds: number;
  previousGapKeys: Set<string>;
}

export interface PlannedRetest {
  retestRequested: boolean;
  request?: import("../test-design/types.js").RetestRequest;
  reason?: string;
  budgetExhausted: boolean;
}

export type { ExecutionCaseResultRecord, Priority, ScenarioExclusion, TestScenario };
