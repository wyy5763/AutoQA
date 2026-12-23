export * from "./types.js";
export {
  COVERAGE_EXECUTION_DENOMINATORS,
  COVERAGE_EXECUTION_STRATEGIES,
  COVERAGE_PASS_DENOMINATORS,
  COVERAGE_PASS_STRATEGIES,
  DEFAULT_COVERAGE_POLICY,
  DEFAULT_THRESHOLDS,
  TYPE_LABELS,
  analyzeCoverageGap,
  assessRisk,
  generateSupplementalCases,
  isNoiseFeature,
  normalizeExecutionResult,
  normalizeLabel,
  resolveCoveragePolicy,
  similarity
} from "./engine.js";
export type { RiskAssessment } from "./engine.js";
export { normalizeFeatures, findDuplicateFeatureIds, tokenize, maxSimilarityToParts } from "./matching.js";
export {
  COVERAGE_MAPPING_REVIEW_STATUSES,
  COVERAGE_MAPPING_SOURCES,
  COVERAGE_MAPPING_TYPES,
  DEFAULT_TRUST_POLICY,
  buildDeterministicMappings,
  compareMappingPreference,
  isGeneralizedLabel,
  mappingTypeLabel,
  mappingTypePriority,
  mergeFeatureMappings,
  normalizeMapping,
  parseMappingInput,
  resolveTrustPolicy
} from "./mapping.js";
export type { DeterministicMappingInput } from "./mapping.js";
export {
  DEFAULT_SEMANTIC_THRESHOLD,
  normalizeSemanticSuggestion,
  renderSemanticMatchingPrompt
} from "./semantic.js";
export { renderCoverageGapMarkdown, renderSupplementalCasesMarkdown } from "./markdown.js";
export { renderCoverageGapHtml } from "./html.js";
export { buildCoverageAudit, buildCoverageAuditMetrics } from "./audit.js";
export type { CoverageReportWithoutAudit } from "./audit.js";
export {
  BASELINE_METRIC_LABELS,
  P531_XISI_BASELINE,
  RealAuditDataMissingError,
  loadRealAuditBaselineFile,
  renderRealProjectAuditMarkdown,
  resolveRealAuditReportDir,
  runRealProjectAudit
} from "./real-audit.js";
export type {
  BaselineMetricComparison,
  LegacyReportComparison,
  RealAuditBaseline,
  RealAuditBaselineComparison,
  RealAuditBaselineMetrics,
  RealAuditFileInfo,
  RealAuditStats,
  RealProjectAuditOptions,
  RealProjectAuditReport,
  RealProjectAuditResult
} from "./real-audit.js";
export {
  EXECUTION_RECORD_SCHEMA_VERSION,
  ExecutionRecordStore,
  listExecutionRecords,
  loadExecutionRecordsFromRunsDir,
  saveExecutionRecords,
  scanExecutionRecords,
  writeFileExclusiveAtomic
} from "./execution/run-store.js";
export type {
  AtomicExclusiveWriteHooks,
  ExecutionRecordIssue,
  ExecutionRecordIssueCode,
  ExecutionRecordPreviewResult,
  ExecutionRecordScanResult,
  LoadedExecutionRecordsFromRunsDir,
  PersistedExecutionRecord,
  SaveExecutionRecordsResult,
  SavedExecutionRecord
} from "./execution/run-store.js";
export {
  auditExecutionHistory,
  migrateExecutionHistory,
  renderExecutionIntegrityMarkdown,
  renderExecutionMigrationMarkdown
} from "./execution/integrity.js";
export type {
  ExecutionIntegrityCategory,
  ExecutionIntegrityIssue,
  ExecutionIntegrityOptions,
  ExecutionIntegrityReport,
  ExecutionIntegritySeverity,
  ExecutionIntegritySummary,
  ExecutionMigrationAction,
  ExecutionMigrationFailure,
  ExecutionMigrationOptions,
  ExecutionMigrationOutcome,
  ExecutionMigrationReport,
  QuarantinedItem
} from "./execution/integrity.js";
export {
  compareExecutionRecords,
  naturalCompareStrings,
  normalizeExecutionRecord,
  normalizeExecutionSource,
  normalizeExecutionStatus,
  parseExecutionTimestamp,
  recordFromTestResult,
  selectLatestExecutionRecord
} from "./execution/execution-normalizer.js";
export type { RunRecordOptions } from "./execution/execution-normalizer.js";
export {
  loadAliasConfigFile,
  loadCasesFromPaths,
  loadCoverageGapFile,
  loadCoveragePolicyFile,
  loadExecutionRecordsFile,
  loadFeatureMapFile,
  loadMappingsFile,
  loadRequirementsFile,
  loadSemanticSuggestionsFile,
  parseCoverageCase
} from "./io.js";
export {
  CONFIDENCE_HIGH_THRESHOLD,
  CONFIDENCE_MEDIUM_THRESHOLD,
  MAPPING_ANNOTATION_LABELS,
  MAPPING_CONFIDENCE_BUCKETS,
  MAPPING_RELATION_TYPES,
  MAPPING_SAMPLE_CATEGORIES,
  buildMappingAccuracyReport,
  collectMappingSamples,
  confidenceBucket,
  filterMappingSamples,
  generateMappingSampleFile,
  loadMappingAnnotationsFile,
  loadMappingSampleFile,
  parseMappingAnnotationLabel,
  recordSampleAnnotation,
  renderMappingAccuracyMarkdown,
  renderMappingSampleChecklistMarkdown,
  sampleMappingRelations,
  saveMappingAnnotationsFile
} from "./sampling.js";
export type {
  MappingAccuracyDimension,
  MappingAccuracyReport,
  MappingAnnotationEntry,
  MappingAnnotationFile,
  MappingAnnotationLabel,
  MappingConfidenceBucket,
  MappingRelationType,
  MappingReviewStatus,
  MappingSample,
  MappingSampleCategory,
  MappingSampleFile,
  MappingSampleFilters,
  MappingSamplingOptions
} from "./sampling.js";
export type {
  LoadedAliases,
  LoadedCases,
  LoadedCoveragePolicy,
  LoadedExecutionRecords,
  LoadedMappings,
  LoadedRequirements,
  LoadedSemanticSuggestions
} from "./io.js";
