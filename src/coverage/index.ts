export * from "./types.js";
export {
  DEFAULT_THRESHOLDS,
  TYPE_LABELS,
  analyzeCoverageGap,
  assessRisk,
  generateSupplementalCases,
  isNoiseFeature,
  normalizeExecutionResult,
  normalizeLabel,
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
  loadFeatureMapFile,
  loadRequirementsFile,
  loadSemanticSuggestionsFile,
  parseCoverageCase
} from "./io.js";
export type {
  LoadedAliases,
  LoadedCases,
  LoadedRequirements,
  LoadedSemanticSuggestions
} from "./io.js";
