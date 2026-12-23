export { renderHtmlReport } from "./html-report.js";
export type { HtmlReportOptions } from "./html-report.js";
export {
  DEFAULT_AUTHOR,
  DEFAULT_REPORTS_ROOT,
  DEFAULT_ROUND_ORIGIN,
  PROJECT_MATRIX_FILE,
  PROJECT_OVERVIEW_FILE,
  ROUND_EVIDENCE_DIR,
  ROUND_MARKDOWN_FILES,
  ROUND_META_ARTIFACT_VERSION,
  ROUND_META_FILE,
  ROUND_OVERVIEW_SNAPSHOT,
  ROUND_SCRIPTS_DIR,
  ReportRoundExistsError,
  archiveRunToRound,
  buildRoundDirectoryName,
  formatLocalDate,
  formatLocalDateTime,
  formatLocalTime,
  initReportRound,
  isValidDateString,
  listRoundDirectories,
  loadRoundMeta,
  nextRoundNumber,
  normalizeRoundMeta,
  parseRoundDirectoryName,
  resolveReportsRoot,
  roundLabelFromMeta,
  safeDirectorySegment,
  writeRoundMeta
} from "./workspace.js";
export type {
  ArchivedRunArtifacts,
  InitReportRoundOptions,
  ParsedRoundDirName,
  ReportRoundWorkspace,
  RoundDirectoryInfo,
  RoundMeta
} from "./workspace.js";
export {
  BUG_STATUS_LABELS,
  MATRIX_BUG_STATUSES,
  MATRIX_RESULTS,
  MATRIX_RESULT_STYLES,
  MATRIX_SCHEMA_VERSION,
  TestMatrixProjectMismatchError,
  UNMAPPED_REQUIREMENT_ID,
  UNMAPPED_REQUIREMENT_TITLE,
  computeTestMatrixStats,
  createEmptyTestMatrix,
  formatMatrixTimestamp,
  ingestCasesIntoMatrix,
  ingestRunsIntoMatrix,
  loadTestMatrixFile,
  mergeTestMatrices,
  normalizeBugStatus,
  normalizeMatrixResult,
  normalizeTestMatrix,
  saveTestMatrixFile
} from "./test-matrix.js";
export type {
  IngestCasesOptions,
  IngestCasesResult,
  IngestRunsOptions,
  IngestRunsResult,
  IngestedRunSummary,
  LoadedTestMatrix,
  MatrixBug,
  MatrixBugStatus,
  MatrixCase,
  MatrixExecution,
  MatrixRequirement,
  MatrixResult,
  MatrixRound,
  NormalizeTestMatrixOptions,
  TestMatrix,
  TestMatrixStats
} from "./test-matrix.js";
export { DEFAULT_ZENTAO_BASE_URL, renderTestOverviewHtml } from "./test-overview.js";
export type { TestOverviewRenderOptions } from "./test-overview.js";
export {
  OVERVIEW_QUESTION,
  askOverviewQuestion,
  parseOverviewChoice,
  renderProjectOverview
} from "./overview-service.js";
export type {
  AskOverviewOptions,
  OverviewChoice,
  ProjectOverviewOptions,
  ProjectOverviewResult
} from "./overview-service.js";
