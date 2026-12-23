import type { FeatureType } from "../explorer/types.js";

export type CoverageStatus =
  | "COVERED"
  | "MAPPED"
  | "AMBIGUOUS"
  | "GAP"
  | "REQUIREMENT_WITHOUT_CASE";

export type CoverageRisk = "read-only" | "write" | "high-write" | "unknown";
export type SuggestedDslRisk = "safe" | "caution" | "destructive";
export type CoverageExecutionOutcome = "passed" | "failed" | "unknown";
export type FeatureExecutionStatus =
  | "passed"
  | "failed"
  | "unknown"
  | "not-executed"
  | "partial"
  | "not-mapped";
export type CoverageExecutionStrategy = "any" | "all" | "majority" | "primary";
export type CoveragePassStrategy =
  | "any"
  | "all"
  | "all-executed"
  | "majority"
  | "primary";
export type CoverageExecutionDenominator = "considered" | "mapped";
export type CoveragePassDenominator = "considered" | "mapped" | "executed";

export interface CoveragePolicy {
  executionStrategy: CoverageExecutionStrategy;
  passStrategy: CoveragePassStrategy;
  executionDenominator: CoverageExecutionDenominator;
  passDenominator: CoveragePassDenominator;
}
export type CaseMatchSource =
  | "case"
  | "steps"
  | "assertions"
  | "requirement"
  | "execution"
  | "semantic";
export type IntegritySeverity = "error" | "warning";
export type IntegrityIssueCode =
  | "ORPHAN_REQUIREMENT_CASE"
  | "MISSING_REQUIREMENT"
  | "DUPLICATE_REQUIREMENT_ID"
  | "DUPLICATE_CASE_ID";

export interface CoverageThresholds {
  covered: number;
  mapped: number;
  ambiguous: number;
  requirement: number;
}

export interface CoverageRequirement {
  id: string;
  title: string;
  source?: string;
  note?: string;
  cases?: string[];
}

export interface CoverageExecution {
  round?: string;
  date?: string;
  executedAt?: string;
  runId?: string;
  result?: string;
  note?: string;
}

export interface CoverageCase {
  id: string;
  title: string;
  priority?: string;
  req?: string | null;
  tags?: string[];
  executions?: CoverageExecution[];
  lastExecuted?: string;
  lastResult?: string | null;
  stepTexts?: string[];
  assertionTexts?: string[];
}

export interface FeatureLike {
  id?: string;
  label?: unknown;
  type?: unknown;
  route?: string;
  selector?: string;
  href?: string;
  method?: string | null;
  path?: string;
  status?: number | null;
  source?: string;
  featureKey?: string;
}

export interface FeatureMapInput {
  project?: string;
  env?: string;
  features?: FeatureLike[];
  pages?: Array<{
    route?: string;
    url?: string;
    features?: FeatureLike[];
  }>;
}

export interface NormalizedFeature {
  id: string;
  label: string;
  type: string;
  route: string;
  selector: string;
  href: string;
  method: string | null;
  source: string;
  featureKey: string;
}

export interface SemanticMatchSuggestion {
  featureId: string;
  caseId: string;
  requirementId?: string | null;
  confidence: number;
  reason?: string;
  source?: string;
  confirmed?: boolean;
}

export interface SemanticMatchFeatureInput {
  id: string;
  label: string;
  type: string;
  route: string;
  selector: string;
  href: string;
  method: string | null;
  deterministicStatus: CoverageStatus;
  bestCaseId: string | null;
}

export interface SemanticMatchCaseInput {
  id: string;
  title: string;
  req: string | null;
  priority: string;
  tags: string[];
  stepTexts: string[];
  assertionTexts: string[];
  lastResult: string | null;
}

export interface SemanticMatchRequirementInput {
  id: string;
  title: string;
  source: string;
  note: string;
  cases: string[];
}

export interface SemanticMatchInput {
  project: string;
  env: string;
  features: SemanticMatchFeatureInput[];
  requirements: SemanticMatchRequirementInput[];
  cases: SemanticMatchCaseInput[];
}

export interface SemanticMatcher {
  name: string;
  suggest(input: SemanticMatchInput): Promise<SemanticMatchSuggestion[]>;
}

export interface CoverageOptions {
  coveredThreshold?: number;
  mappedThreshold?: number;
  ambiguousThreshold?: number;
  requirementThreshold?: number;
  includeNoise?: boolean;
  aliases?: Record<string, string[] | string>;
  excludePatterns?: string[];
  semanticSuggestions?: SemanticMatchSuggestion[];
  semanticThreshold?: number;
  policy?: Partial<CoveragePolicy>;
  featureMapPath?: string | null;
  requirementsPath?: string | null;
  casePaths?: string[];
  project?: string;
  env?: string;
  now?: () => Date;
}

export interface CoverageCaseMatch {
  id: string;
  title: string;
  score: number;
  lastResult: string | null;
  req: string | null;
  matchSource: CaseMatchSource;
  executed: boolean;
  outcome: CoverageExecutionOutcome | null;
  executedAt: string | null;
  runId: string | null;
}

export interface CoverageRequirementMatch {
  id: string;
  title: string;
  score: number;
  caseCount: number;
}

export interface FeatureExecutionSummary {
  linkedCases: number;
  executedCases: number;
  passedCases: number;
  failedCases: number;
  unknownCases: number;
  notExecutedCases: number;
  executionStrategy: CoverageExecutionStrategy;
  passStrategy: CoveragePassStrategy;
}

export interface CoverageFeatureResult {
  id: string;
  label: string;
  type: string;
  route: string;
  selector: string;
  href: string;
  method: string | null;
  status: CoverageStatus;
  reason: string;
  bestCase: CoverageCaseMatch | null;
  bestRequirement: CoverageRequirementMatch | null;
  caseMatches: CoverageCaseMatch[];
  requirementMatches: CoverageRequirementMatch[];
  source: string;
  matchedCaseIds: string[];
  matchedRequirementIds: string[];
  executed: boolean;
  passed: boolean;
  executionStatus: FeatureExecutionStatus;
  executionResult: string | null;
  executionAt: string | null;
  executionSummary: FeatureExecutionSummary;
}

export interface CoverageMatchedFeature {
  id: string;
  label: string;
  score: number;
}

export interface RequirementLinkedCase {
  id: string;
  title: string;
  executed: boolean;
  outcome: CoverageExecutionOutcome | null;
  passed: boolean;
  lastResult: string | null;
  executedAt: string | null;
}

export interface RequirementCoverageResult {
  id: string;
  title: string;
  source: string;
  caseCount: number;
  missingCaseIds: string[];
  withoutCases: boolean;
  observedInBaseline: boolean;
  notObserved: boolean;
  bestPageFeatureScore: number;
  matchedFeatures: CoverageMatchedFeature[];
  linkedCases: RequirementLinkedCase[];
}

export interface CoverageIntegrityIssue {
  code: IntegrityIssueCode;
  severity: IntegritySeverity;
  message: string;
  requirementId?: string;
  caseId?: string;
  path?: string;
}

export interface CoverageIntegrity {
  valid: boolean;
  issueCount: number;
  issues: CoverageIntegrityIssue[];
  duplicateRequirementIds: string[];
  duplicateCaseIds: string[];
  missingRequirementIds: string[];
  orphanCaseIds: string[];
  requirementsWithMissingCases: Array<{ requirementId: string; missingCaseIds: string[] }>;
}

export interface SemanticReviewItem {
  featureId: string;
  featureLabel: string;
  featureStatus: CoverageStatus | null;
  caseId: string;
  caseTitle: string | null;
  confidence: number;
  reason: string;
  decision: "review" | "rejected";
  priority: "high" | "low";
}

export interface AcceptedSemanticMapping {
  featureId: string;
  featureLabel: string;
  caseId: string;
  caseTitle: string | null;
  confidence: number;
  reason: string;
  source: string;
}

export interface CoverageSemanticSummary {
  suggestionCount: number;
  acceptedCount: number;
  reviewCount: number;
  rejectedCount: number;
  accepted: AcceptedSemanticMapping[];
  reviewQueue: SemanticReviewItem[];
  rejected: SemanticReviewItem[];
}

export interface CoverageSummary {
  totalBaselineFeatures: number;
  consideredFeatures: number;
  covered: number;
  mapped: number;
  ambiguous: number;
  requirementWithoutCase: number;
  gaps: number;
  coverageRate: number;
  strictCoverageRate: number;
  mappingRate: number;
  strictMappingRate: number;
  executedFeatures: number;
  notExecutedFeatures: number;
  failedFeatures: number;
  passedFeatures: number;
  executionRate: number;
  passRate: number;
  requirementCount: number;
  requirementsWithoutCases: number;
  requirementsNotObserved: number;
  integrityIssues: number;
  semanticReviewCount: number;
  semanticAcceptedCount: number;
}

export interface CoverageSources {
  featureMap: string | null;
  requirements: string | null;
  cases: string[];
}

export interface CoverageReport {
  schemaVersion: 1;
  engine: "autoqa";
  generatedAt: string;
  project: string;
  env: string;
  sources: CoverageSources;
  thresholds: CoverageThresholds;
  policy: CoveragePolicy;
  summary: CoverageSummary;
  features: CoverageFeatureResult[];
  gaps: CoverageFeatureResult[];
  ambiguities: CoverageFeatureResult[];
  requirements: RequirementCoverageResult[];
  integrity: CoverageIntegrity;
  semantic: CoverageSemanticSummary;
  recommendations: string[];
  existingCaseIds: string[];
}

export interface AnalyzeCoverageInput {
  featureMap: FeatureMapInput;
  requirements?: CoverageRequirement[] | { requirements?: CoverageRequirement[] };
  cases?: CoverageCase[] | { cases?: CoverageCase[] };
  options?: CoverageOptions;
}

export interface SupplementalCase {
  id: string;
  title: string;
  priority: "P0" | "P1" | "P2" | "P3";
  requirementId: string | null;
  status: "CANDIDATE";
  source: "feature-map-gap";
  sourceFeature: string;
  sourceRoute: string;
  sourceType: string;
  risk: CoverageRisk;
  dslRisk: SuggestedDslRisk;
  autoExecutable: boolean;
  requiresApproval: boolean;
  riskReason: string;
  steps: string[];
  lastResult: "PENDING";
}

export interface SupplementalCasesReport {
  schemaVersion: 1;
  engine: "autoqa";
  generatedAt: string;
  project: string;
  sourceCoverage: string | null;
  cases: SupplementalCase[];
}

export interface SupplementOptions {
  prefix?: string;
  includeAmbiguous?: boolean;
  maxCases?: number;
  existingCaseIds?: string[];
  requirementThreshold?: number;
  sourceCoverage?: string | null;
  project?: string;
  generatedAt?: string;
}

export interface CoverageInputBundle {
  featureMap: FeatureMapInput;
  requirements: CoverageRequirement[];
  cases: CoverageCase[];
  project?: string;
  env?: string;
  warnings: string[];
}

export type { FeatureType };
