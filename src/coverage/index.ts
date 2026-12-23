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
export {
  EXECUTION_RECORD_SCHEMA_VERSION,
  ExecutionRecordStore,
  listExecutionRecords,
  loadExecutionRecordsFromRunsDir,
  saveExecutionRecords
} from "./execution/run-store.js";
export type {
  LoadedExecutionRecordsFromRunsDir,
  PersistedExecutionRecord,
  SaveExecutionRecordsResult,
  SavedExecutionRecord
} from "./execution/run-store.js";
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
export type {
  LoadedAliases,
  LoadedCases,
  LoadedCoveragePolicy,
  LoadedExecutionRecords,
  LoadedMappings,
  LoadedRequirements,
  LoadedSemanticSuggestions
} from "./io.js";
