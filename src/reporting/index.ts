export { renderHtmlReport } from "./html-report.js";
export type { HtmlReportOptions } from "./html-report.js";
export {
  DEFAULT_TEST_AI_WORKSPACE,
  REPORTS_RUNS_DIR,
  createRunLayout,
  ensureRunLayout
} from "./run-layout.js";
export type { CreateRunLayoutOptions, RunLayout, RunLayoutDir } from "./run-layout.js";
export {
  FileLockTimeoutError,
  isProcessAlive,
  withFileLock,
  writeFileAtomic
} from "./matrix-lock.js";
export type { FileLockOptions, LockOwner } from "./matrix-lock.js";
export {
  DEFAULT_AUTHOR,
  DEFAULT_REPORTS_ROOT,
  DEFAULT_ROUND_ORIGIN,
  ARCHIVE_MANIFEST_FILE,
  PROJECT_MATRIX_FILE,
  PROJECT_OVERVIEW_FILE,
  ROUND_EVIDENCE_DIR,
  ROUND_MARKDOWN_FILES,
  ROUND_META_ARTIFACT_VERSION,
  ROUND_META_FILE,
  ROUND_OVERVIEW_SNAPSHOT,
  ROUND_SCRIPTS_DIR,
  ReportRoundExistsError,
  RunArchiveError,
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
  ArchiveManifest,
  ArchiveManifestFile,
  ArchiveRunOptions,
  ArchivedRunArtifacts,
  InitReportRoundOptions,
  ParsedRoundDirName,
  ReportRoundWorkspace,
  RoundDirectoryInfo,
  RoundMeta,
  RunArchiveErrorDetails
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
  saveTestMatrixFile,
  updateTestMatrixFile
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
  TestMatrixStats,
  TestMatrixUpdateOutcome,
  TestMatrixUpdater,
  UpdateTestMatrixOptions,
  UpdateTestMatrixResult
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
