import type { TestCase } from "../../core/types.js";
import type { TestCycle, TestDimension } from "../../knowledge/index.js";
import type { Priority } from "../base/types.js";
import type { RequirementAnalysis, RequirementFeature, RequirementModule } from "../requirement-analysis/types.js";
import type { ExploredPage, PageElement, PageExploration } from "../page-exploration/types.js";

export type ScenarioSource = "requirement" | "page" | "retest" | "knowledge" | "ai";

export interface TestScenario {
  schemaVersion?: 1;
  scenarioId: string;
  featureId: string;
  requirementId?: string;
  pageId?: string;
  dimension: TestDimension;
  title: string;
  description: string;
  preconditions?: string[];
  stepsText?: string[];
  expectedResults?: string[];
  priority: Priority;
  risk: "safe" | "caution" | "destructive";
  automatable: boolean;
  unsupportedReason?: string;
  sourceRefs?: string[];
  cycle?: TestCycle;
  source?: ScenarioSource;
  /** Set when a retest gap asked for a business-level assertion on an existing feature/dimension. */
  requiresBusinessAssertion?: boolean;
  caseId?: string;
}

export interface ScenarioExclusion {
  featureId: string;
  dimension: TestDimension;
  reason: string;
  source?: ScenarioSource;
}

export interface TestScenariosFile {
  schemaVersion: 1;
  projectId: string;
  round: number;
  generatedAt: string;
  scenarios: TestScenario[];
  exclusions: ScenarioExclusion[];
}

export interface TestCasesFile {
  schemaVersion: 1;
  projectId: string;
  round: number;
  generatedAt: string;
  cases: TestCase[];
  caseScenarioMap: Record<string, string>;
}

export interface DimensionCoverageCell {
  featureId: string;
  featureName: string;
  dimension: TestDimension;
  required: boolean;
  status: "scenario" | "exclusion" | "missing";
  scenarioIds: string[];
  automatableCount: number;
  caseIds: string[];
  exclusionReason?: string;
}

export interface FeatureCoverageRow {
  featureId: string;
  featureName: string;
  requirementId: string;
  priority: Priority;
  risk: "low" | "medium" | "high";
  pageId?: string;
  pageType?: string;
  cells: DimensionCoverageCell[];
}

export interface DesignGateSummary {
  passed: boolean;
  blockers: string[];
  disclosures: string[];
}

export interface DesignCoverageStats {
  features: number;
  scenarios: number;
  automatableScenarios: number;
  nonAutomatableScenarios: number;
  cases: number;
  exclusions: number;
  missingCells: number;
  dimensionCoverage: Record<string, { featuresWithScenario: number; requiredFeatures: number; rate: number }>;
  requiredDimensionCoverageRate: number;
  scenarioAutomatableRate: number;
}

export interface TestDesignCoverageFile {
  schemaVersion: 1;
  projectId: string;
  round: number;
  generatedAt: string;
  features: FeatureCoverageRow[];
  gate: DesignGateSummary;
  stats: DesignCoverageStats;
  /** Inputs recorded by A3 so DESIGN_GATE can re-evaluate with identical inputs. */
  selfCheck?: {
    budgetTruncated: number;
    controlMatchingDisclosures: string[];
  };
}

export interface DesignGap {
  gapId: string;
  featureId: string;
  dimension: TestDimension;
  missingScenario: string;
  category: "design" | "capability" | "execution";
  severity: "critical" | "high" | "medium" | "low";
  suggestedAction: string;
  closable: boolean;
}

export interface UnsupportedCapability {
  capabilityId: string;
  description: string;
  dslGap: string;
  suggestedExtension: string;
  affectedScenarioIds: string[];
}

export interface DesignGapsFile {
  schemaVersion: 1;
  projectId: string;
  round: number;
  generatedAt: string;
  gaps: DesignGap[];
  unsupportedCapabilities: UnsupportedCapability[];
}

export interface RetestRequestGap {
  featureId: string;
  category: TestDimension | "execution";
  missingScenario: string;
  priority?: Priority;
  /** Original scenario dimension preserved when category is "execution". */
  sourceDimension?: TestDimension;
  suggestedAction?: string;
  requiresBusinessAssertion?: boolean;
  riskNotes?: string;
  dataCleanupPlan?: string;
  /** How the quality agent expects the gap to be closed. */
  route?: RetestRoute;
}

export type RetestRoute = "design" | "assertion_upgrade" | "reexecute" | "manual";

export interface RetestRequest {
  schemaVersion?: 1;
  requestId: string;
  round?: number;
  reason: string;
  gaps: RetestRequestGap[];
  requiredAction: "test_design";
  priority: Priority;
}

export interface TestDesignAgentInput {
  requirementsFile: string;
  explorationFile: string;
  retestRequestFile?: string;
  previousScenariosFile?: string;
  previousCasesFile?: string;
  /** Maximum number of executable cases generated for this task/round. */
  maxCases?: number;
  /** Environment label written into generated DSL cases (default "test"). */
  environment?: string;
  /** Harmless fixture file paths used for upload scenarios (authorized test env only). */
  uploadFixturePaths?: string[];
}

export interface TestDesignAgentOutput {
  scenariosFile: string;
  casesFile: string;
  coverageFile: string;
  gapsFile: string;
  scenarios: TestScenariosFile;
  cases: TestCasesFile;
  coverage: TestDesignCoverageFile;
  gaps: DesignGapsFile;
}

export interface FlattenedFeature {
  requirement: RequirementModule;
  feature: RequirementFeature;
}

export interface PageMatch {
  page: ExploredPage;
  score: number;
}

export interface BuildCaseContext {
  projectId: string;
  environment: string;
  testDataPrefix: string;
  uploadFixturePaths?: string[];
  baseRouteByPageId: Map<string, string>;
}

export interface ScenarioPlanContext {
  knowledge: ReturnType<typeof import("../../knowledge/index.js").loadKnowledge>;
  uploadFixturePaths?: string[];
}

export type { ExploredPage, PageElement, PageExploration, RequirementAnalysis, RequirementFeature, RequirementModule, TestCase };
