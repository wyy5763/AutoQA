export * from "./types.js";
export {
  DEFAULT_THRESHOLDS,
  TYPE_LABELS,
  analyzeCoverageGap,
  generateSupplementalCases,
  isNoiseFeature,
  normalizeLabel,
  similarity
} from "./engine.js";
export { normalizeFeatures, tokenize, maxSimilarityToParts } from "./matching.js";
export { renderCoverageGapMarkdown, renderSupplementalCasesMarkdown } from "./markdown.js";
export {
  loadAliasConfigFile,
  loadCasesFromPaths,
  loadCoverageGapFile,
  loadFeatureMapFile,
  loadRequirementsFile,
  parseCoverageCase
} from "./io.js";
export type { LoadedAliases, LoadedCases, LoadedRequirements } from "./io.js";
