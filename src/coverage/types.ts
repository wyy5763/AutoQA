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

export type CoverageMappingType =
  | "requirement-id"
  | "manual"
  | "step-match"
  | "assertion-match"
  | "text-similarity"
  | "semantic-suggestion";
export type CoverageMappingSource = "system" | "user" | "ai" | "import";
export type CoverageMappingReviewStatus = "confirmed" | "pending" | "rejected";
export type CoverageExecutionSource = "autoqa" | "import" | "legacy" | "unknown";
export type CoverageExecutionStatus =
  | "passed"
  | "failed"
  | "error"
  | "skipped"
  | "unknown";
export type CoverageCaseExecutionStatus = CoverageExecutionStatus | "not-executed";

export interface CoverageMappingEvidence {
  type: string;
  description: string;
  source?: string;
  score?: number;
}

export interface CoverageMappingInput {
  featureId: string;
  caseId: string;
  mappingType?: CoverageMappingType;
  mappingConfidence?: number;
  mappingEvidence?: CoverageMappingEvidence[];
  source?: CoverageMappingSource | string;
  reviewStatus?: CoverageMappingReviewStatus | string;
  confirmedBy?: string | null;
  confirmedAt?: string | null;
  reason?: string;
}

export interface CoverageMapping {
  featureId: string;
  caseId: string;
  mappingType: CoverageMappingType;
  mappingConfidence: number;
  mappingEvidence: CoverageMappingEvidence[];
  source: CoverageMappingSource;
  reviewStatus: CoverageMappingReviewStatus;
  confirmedBy: string | null;
  confirmedAt: string | null;
}

export interface CoverageTrustPolicy {
  allowTextSimilarity: boolean;
  textSimilarityThreshold: number;
  allowStepAssertion: boolean;
  stepAssertionThreshold: number;
  allowLegacyExecutions: boolean;
}

export interface CoverageMappingSummary {
  total: number;
  confirmed: number;
  pending: number;
  rejected: number;
  confirmedFeatures: number;
  pendingFeatures: number;
  byType: Record<string, number>;
  bySource: Record<string, number>;
}

export interface CoverageExecutionEvidence {
  type: "screenshot" | "console" | "network" | "log" | "video";
  uri?: string;
  description?: string;
}

export interface TestExecutionEnvironment {
  baseUrl?: string;
  browser?: string;
  version?: string;
}

export interface TestExecutionRecord {
  runId: string;
  caseId: string;
  featureIds: string[];
  status: CoverageExecutionStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  engine: string;
  source: CoverageExecutionSource;
  evidence: CoverageExecutionEvidence[];
  environment?: TestExecutionEnvironment;
  batchId?: string;
  project?: string;
  title?: string;
  failureReason?: string;
}

export interface ExecutionRecordFilter {
  project?: string;
  batchId?: string;
  caseId?: string;
  featureId?: string;
  status?: CoverageExecutionStatus;
  source?: CoverageExecutionSource;
  since?: string;
  until?: string;
}

export interface CoverageExecutionDataSummary {
  totalRecords: number;
  trustedRecords: number;
  untrustedRecords: number;
  bySource: Record<string, number>;
  legacyCases: number;
  legacyTrustedCases: number;
  orphanRecords: number;
  timeAnomalyRecords: number;
}

export interface FeatureTrustExecutionSummary {
  linkedCases: number;
  executedCases: number;
  passedCases: number;
  failedCases: number;
  errorCases: number;
  unknownCases: number;
  skippedCases: number;
  notExecutedCases: number;
  executionStrategy: CoverageExecutionStrategy;
  passStrategy: CoveragePassStrategy;
}

export type FeatureTrustStatus =
  | "passed"
  | "failed"
  | "error"
  | "unknown"
  | "skipped"
  | "partial"
  | "not-executed"
  | "not-mapped";

export interface FeatureTrustSummary {
  mapped: boolean;
  confirmedCaseIds: string[];
  pendingCaseIds: string[];
  rejectedCaseIds: string[];
  executed: boolean;
  passed: boolean;
  executionStatus: FeatureTrustStatus;
  executionSummary: FeatureTrustExecutionSummary;
  failingCaseIds: string[];
  unknownCaseIds: string[];
  skippedCaseIds: string[];
  pendingReview: boolean;
}

export interface CoverageCaseExecutionDetail {
  id: string;
  title: string;
  req: string | null;
  linkedFeatureIds: string[];
  executed: boolean;
  status: CoverageCaseExecutionStatus;
  trusted: boolean;
  source: CoverageExecutionSource | null;
  runId: string | null;
  batchId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  result: string | null;
  failureReason: string | null;
  evidence: CoverageExecutionEvidence[];
  recordCount: number;
  legacyExecuted: boolean;
  legacyOutcome: CoverageExecutionOutcome | null;
  legacyLastResult: string | null;
  legacyExecutedAt: string | null;
}

export interface CoverageTotals {
  totalFeatures: number;
  mappedFeatures: number;
  unmappedFeatures: number;
  executedFeatures: number;
  passedFeatures: number;
  failedFeatures: number;
  errorFeatures: number;
  notExecutedFeatures: number;
  pendingMappingFeatures: number;
  totalCases: number;
  mappedCases: number;
  executedCases: number;
  passedCases: number;
  failedCases: number;
  errorCases: number;
  skippedCases: number;
  unknownCases: number;
  notExecutedCases: number;
}

export interface CoverageMetricDenominators {
  mappingCoverage: "consideredFeatures";
  executionCoverage: "consideredFeatures";
  featurePassCoverage: "consideredFeatures";
  executedCasePassRate: "executedCases";
  caseExecutionCoverage: "totalCases";
}

export interface CoverageLineage {
  mappingPath: string | null;
  executionRecordPaths: string[];
  runsDir: string | null;
  trustPolicy: CoverageTrustPolicy;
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
  | "DUPLICATE_CASE_ID"
  | "DUPLICATE_FEATURE_ID"
  | "DUPLICATE_MAPPING"
  | "MAPPING_UNKNOWN_FEATURE"
  | "MAPPING_UNKNOWN_CASE"
  | "CONFLICTING_MAPPING"
  | "EXECUTION_UNKNOWN_CASE"
  | "UNTRUSTED_EXECUTION_SOURCE"
  | "EXECUTION_TIME_ANOMALY"
  | "DUPLICATE_EXECUTION_RUN_ID";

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
  requirementId?: string;
  requirementIds?: string[];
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
  requirementIds: string[];
}

export interface SemanticMatchSuggestion {
  featureId: string;
  caseId: string;
  requirementId?: string | null;
  confidence: number;
  reason?: string;
  source?: string;
  confirmed?: boolean;
  confirmedBy?: string | null;
  confirmedAt?: string | null;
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
  mappings?: CoverageMappingInput[];
  executionRecords?: TestExecutionRecord[];
  trustPolicy?: Partial<CoverageTrustPolicy>;
  featureMapPath?: string | null;
  requirementsPath?: string | null;
  casePaths?: string[];
  mappingPath?: string | null;
  executionRecordPaths?: string[];
  runsDir?: string | null;
  project?: string;
  env?: string;
  now?: () => Date;
  auditContext?: CoverageAuditContext;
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
  mappings: CoverageMapping[];
  trust: FeatureTrustSummary;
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
  duplicateFeatureIds: string[];
  orphanExecutionRunIds: string[];
  untrustedExecutionRunIds: string[];
  executionTimeAnomalyRunIds: string[];
  duplicateMappingCount: number;
  conflictingMappingCount: number;
  blockingIssueCount: number;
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
  mappingCoverage: number;
  executionCoverage: number;
  featurePassCoverage: number;
  executedCasePassRate: number;
  caseExecutionCoverage: number;
  totals: CoverageTotals;
  metricDenominators: CoverageMetricDenominators;
  pendingMappingCount: number;
  formalStatsEligible: boolean;
}

export interface CoverageAuditDataSource {
  role: string;
  path: string;
  sha256?: string;
  bytes?: number;
}

export interface CoverageAuditDiagnosticInput {
  code: string;
  message: string;
  file?: string;
  runId?: string;
}

export interface CoverageAuditContext {
  dataVersion?: string;
  dataSources?: CoverageAuditDataSource[];
  diagnostics?: CoverageAuditDiagnosticInput[];
  auditTime?: string;
}

export type CoverageMetricKey =
  | "mappingCoverage"
  | "executionCoverage"
  | "featurePassCoverage"
  | "executedCasePassRate"
  | "caseExecutionCoverage";

export interface CoverageAuditMetric {
  key: CoverageMetricKey;
  label: string;
  numerator: number;
  denominator: number;
  value: number;
  formula: string;
  denominatorKey: string;
  integrityStatus: "valid" | "blocked";
  integrityNote: string;
}

export interface CoverageAuditOverview {
  project: string;
  env: string;
  auditTime: string;
  dataVersion: string;
  dataSources: CoverageAuditDataSource[];
  featureCount: number;
  baselineFeatureCount: number;
  requirementCount: number;
  caseCount: number;
  executionRecordCount: number;
  legacyExecutionCaseCount: number;
  mappingCount: number;
}

export interface CoverageAuditFeatureDetail {
  id: string;
  label: string;
  type: string;
  route: string;
  status: CoverageStatus;
  reason: string;
  trustedMapped: boolean;
  confirmedCaseIds: string[];
  pendingCaseIds: string[];
  executionStatus: FeatureTrustStatus;
  bestCaseId: string | null;
  bestCaseScore: number | null;
}

export interface CoverageAuditRequirementDetail {
  id: string;
  title: string;
  observedInBaseline: boolean;
  withoutCases: boolean;
  notObserved: boolean;
  caseCount: number;
  matchedFeatureIds: string[];
  linkedCaseIds: string[];
  executedCaseIds: string[];
  passedCaseIds: string[];
  failedCaseIds: string[];
}

export interface CoverageAuditCaseDetail {
  id: string;
  title: string;
  req: string | null;
  status: CoverageCaseExecutionStatus;
  trusted: boolean;
  source: CoverageExecutionSource | null;
  runId: string | null;
  linkedFeatureIds: string[];
  legacyExecuted: boolean;
  legacyOutcome: CoverageExecutionOutcome | null;
}

export interface CoverageAuditDetail {
  coveredFeatures: CoverageAuditFeatureDetail[];
  uncoveredFeatures: CoverageAuditFeatureDetail[];
  coveredRequirements: CoverageAuditRequirementDetail[];
  uncoveredRequirements: CoverageAuditRequirementDetail[];
  executedCases: CoverageAuditCaseDetail[];
  notExecutedCases: CoverageAuditCaseDetail[];
  untrustedMappingObjects: {
    features: Array<{
      id: string;
      label: string;
      status: CoverageStatus;
      pendingCaseIds: string[];
    }>;
    casesWithoutTrustedMapping: string[];
  };
}

export interface CoverageAuditMappingEvidence {
  sourceObjectId: string;
  targetObjectId: string;
  sourceType: "feature";
  targetType: "case";
  mappingType: CoverageMappingType;
  mappingTypeLabel: string;
  method: CoverageMappingSource;
  confidence: number;
  reviewStatus: CoverageMappingReviewStatus;
  trustStatus: "trusted" | "untrusted" | "rejected";
  manuallyConfirmed: boolean;
  confirmedBy: string | null;
  confirmedAt: string | null;
  evidence: string[];
}

export type CoverageAuditAnomalyCategory =
  | "duplicate-execution"
  | "missing-object"
  | "invalid-mapping"
  | "ambiguous-mapping"
  | "corrupt-record"
  | "unknown-execution-result"
  | "data-inconsistency";

export interface CoverageAuditAnomaly {
  category: CoverageAuditAnomalyCategory;
  severity: IntegritySeverity | "info";
  code: string;
  message: string;
  objectIds: string[];
}

export type CoverageAuditConclusionStatus = "pass" | "risk" | "fail" | "insufficient";

export interface CoverageAuditConclusion {
  status: CoverageAuditConclusionStatus;
  label: "通过" | "有风险" | "不通过" | "数据不足，无法判断";
  reasons: string[];
  criteria: {
    integrityValid: boolean;
    formalStatsEligible: boolean;
    blockingIssueCount: number;
    warningIssueCount: number;
    confirmedMappings: number;
    trustedMappedFeatures: number;
    trustedExecutedFeatures: number;
    trustedPassedFeatures: number;
    trustedExecutionRecords: number;
    legacyTrustedCases: number;
    executedCases: number;
    failedCases: number;
    errorCases: number;
    pendingMappings: number;
  };
}

export interface CoverageAuditReport {
  overview: CoverageAuditOverview;
  metrics: CoverageAuditMetric[];
  integrityStatus: {
    valid: boolean;
    issueCount: number;
    blockingIssueCount: number;
    formalStatsEligible: boolean;
  };
  details: CoverageAuditDetail;
  mappingEvidence: CoverageAuditMappingEvidence[];
  anomalies: CoverageAuditAnomaly[];
  conclusion: CoverageAuditConclusion;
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
  trustPolicy: CoverageTrustPolicy;
  lineage: CoverageLineage;
  summary: CoverageSummary;
  features: CoverageFeatureResult[];
  gaps: CoverageFeatureResult[];
  ambiguities: CoverageFeatureResult[];
  requirements: RequirementCoverageResult[];
  integrity: CoverageIntegrity;
  semantic: CoverageSemanticSummary;
  mappings: CoverageMapping[];
  mappingSummary: CoverageMappingSummary;
  caseExecutions: CoverageCaseExecutionDetail[];
  executionRecords: TestExecutionRecord[];
  executionDataSummary: CoverageExecutionDataSummary;
  formalStats: { eligible: boolean; blockingIssueCount: number };
  audit: CoverageAuditReport;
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
