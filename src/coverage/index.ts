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
export { normalizeFeatures, tokenize, maxSimilarityToParts } from "./matching.js";
export {
  DEFAULT_SEMANTIC_THRESHOLD,
  normalizeSemanticSuggestion,
  renderSemanticMatchingPrompt
} from "./semantic.js";
export { renderCoverageGapMarkdown, renderSupplementalCasesMarkdown } from "./markdown.js";
export {
  loadAliasConfigFile,
  loadCasesFromPaths,
  loadCoverageGapFile,
  loadCoveragePolicyFile,
  loadFeatureMapFile,
  loadRequirementsFile,
  loadSemanticSuggestionsFile,
  parseCoverageCase
} from "./io.js";
export type {
  LoadedAliases,
  LoadedCases,
  LoadedCoveragePolicy,
  LoadedRequirements,
  LoadedSemanticSuggestions
} from "./io.js";
