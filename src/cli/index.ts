#!/usr/bin/env node
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { runCase, createBlockedResult, evaluateCasePreconditions, type CasePreflightOptions } from "../core/runner.js";
import { TestCaseValidationError, validateTestCase } from "../core/schema.js";
import type { RiskApproval } from "../policies/risk-policy.js";
import type { TestResult } from "../core/types.js";
import { EgoLiveRuntime } from "../ego/live-adapter.js";
import { testAiCommand } from "./test-ai-command.js";
import { inspectEgoRuntime } from "../ego/runtime-info.js";
import { exploreSite } from "../explorer/explorer.js";
import type { ExploreOptions, ExploreResult } from "../explorer/types.js";
import { createRunId, FileResultStore, type SavedRun } from "../storage/run-store.js";
import { renderHtmlReport } from "../reporting/html-report.js";
import {
  COVERAGE_EXECUTION_DENOMINATORS,
  COVERAGE_EXECUTION_STRATEGIES,
  COVERAGE_PASS_DENOMINATORS,
  COVERAGE_PASS_STRATEGIES,
  analyzeCoverageGap,
  auditExecutionHistory,
  generateSupplementalCases,
  loadAliasConfigFile,
  loadCasesFromPaths,
  loadCoverageGapFile,
  loadCoveragePolicyFile,
  loadExecutionRecordsFile,
  loadExecutionRecordsFromRunsDir,
  buildMappingAccuracyReport,
  generateMappingSampleFile,
  loadFeatureMapFile,
  loadMappingsFile,
  loadMappingAnnotationsFile,
  loadMappingSampleFile,
  loadRealAuditBaselineFile,
  loadRequirementsFile,
  loadSemanticSuggestionsFile,
  migrateExecutionHistory,
  MAPPING_CONFIDENCE_BUCKETS,
  MAPPING_RELATION_TYPES,
  MAPPING_SAMPLE_CATEGORIES,
  recordSampleAnnotation,
  renderCoverageGapHtml,
  renderCoverageGapMarkdown,
  renderExecutionIntegrityMarkdown,
  renderExecutionMigrationMarkdown,
  renderMappingAccuracyMarkdown,
  renderMappingSampleChecklistMarkdown,
  renderRealProjectAuditMarkdown,
  renderSupplementalCasesMarkdown,
  resolveRealAuditReportDir,
  runRealProjectAudit,
  RealAuditDataMissingError,
  saveMappingAnnotationsFile
} from "../coverage/index.js";
import type {
  CoverageCase,
  CoverageExecutionDenominator,
  CoverageExecutionStrategy,
  CoverageMappingInput,
  CoverageOptions,
  CoveragePassDenominator,
  CoveragePassStrategy,
  CoveragePolicy,
  CoverageReport,
  CoverageRequirement,
  CoverageTrustPolicy,
  ExecutionIntegrityOptions,
  ExecutionIntegrityReport,
  ExecutionMigrationOptions,
  ExecutionMigrationReport,
  FeatureMapInput,
  MappingConfidenceBucket,
  MappingRelationType,
  MappingSampleCategory,
  MappingSamplingOptions,
  SupplementOptions,
  TestExecutionRecord
} from "../coverage/index.js";
import {
  PROJECT_MATRIX_FILE,
  RunArchiveError,
  TestMatrixProjectMismatchError,
  archiveRunToRound,
  askOverviewQuestion,
  computeTestMatrixStats,
  createEmptyTestMatrix,
  ingestCasesIntoMatrix,
  ingestRunsIntoMatrix,
  initReportRound,
  loadRoundMeta,
  loadTestMatrixFile,
  mergeTestMatrices,
  parseOverviewChoice,
  parseRoundDirectoryName,
  renderProjectOverview,
  resolveReportsRoot,
  roundLabelFromMeta,
  safeDirectorySegment,
  updateTestMatrixFile
} from "../reporting/index.js";
import type {
  ArchivedRunArtifacts,
  IngestRunsResult,
  InitReportRoundOptions,
  ProjectOverviewResult,
  RoundMeta,
  TestMatrix,
  TestMatrixStats
} from "../reporting/index.js";

const USAGE = `AutoQA 2.0 CLI

Usage:
  autoqa doctor
  autoqa validate <case.json> [--json]
  autoqa run <case.json> [options]
  autoqa report <run-dir|result.json> [options]
  autoqa workspace init --project <name> --feature <feature> [options]
  autoqa workspace repair-archive --round-dir <dir> --run-dir <dir> [options]
  autoqa overview --project <name> [options]
  autoqa explore <start-url> [options]
  autoqa coverage [options]
  autoqa supplement [options]
  autoqa audit [options]
  autoqa sample-mappings [coverage inputs] [options]
  autoqa mapping-accuracy [options]
  autoqa integrity [options]
  autoqa migrate-executions [options]
  autoqa test-ai <init|run|stage|status|approve|cancel|report> [options]  (see: autoqa test-ai --help)
  autoqa --help

Commands:
  doctor    Inspect the installed Ego Lite runtime and API guide version
  validate  Validate a test case JSON file against Test DSL v0.3/v0.4
  run       Execute a JSON test case against the real Ego browser
  report    Render a self-contained HTML report from a persisted run
  workspace Initialize a reports/{date}-{feature}-第{N}轮 delivery workspace with meta.json, 01~06 templates, 证据/ and 自动化脚本/; repair-archive retries archiving a persisted run into a round and updates the locked matrix
  overview  Merge test results into reports/{project}/test-matrix.json and render test-overview.html (+ round 测试总览.html snapshot)
  explore   Explore a real site into a persisted feature map
  coverage  Analyze requirement/page/case coverage gaps from a feature map
  supplement Generate candidate supplemental test cases for coverage gaps
  audit     Run the real-project coverage audit (trusted vs raw stats, baseline check)
  sample-mappings Generate a seeded mapping sample checklist, annotate samples and compute accuracy
  mapping-accuracy Compute a mapping accuracy report from an existing sample + annotation file
  integrity Check execution history integrity (legacy matrix, run store, runs dir) and report issues/quarantine
  migrate-executions Migrate legacy/runs/records execution history into a Run Store with backup and dry-run
  test-ai   P7 six-agent workflow: init/run/stage/status/approve/cancel/report (full-auto and staged modes)

Run options:
  --base-url <url>         Base URL for relative goto steps
  --evidence-dir <dir>     Evidence output directory (screenshots/snapshots)
  --mask-selector <css>    Extra sensitive CSS selector to mask in screenshots (repeatable)
  --results-dir <dir>      Run result store directory (default artifacts/runs)
  --batch-id <id>          Batch identifier stored in result/history summaries
  --run-id <id>            Explicit run identifier (default generated)
  --round-dir <dir>        Round workspace directory (from \`autoqa workspace init\`); archives run artifacts into 证据/<runId>/ and updates reports/{project}/test-matrix.json
  --reports-root <dir>     Reports workspace root used with --round-dir (default reports)
  --round-label <label>    Round label stored in matrix executions (default 第{N}轮 from round meta)
  --requirement <id>       Default requirement id for matrix mapping when the case has no req tag
  --overview <yes|no>      After the run: yes renders test-overview.html + 测试总览.html; no updates JSON only; omitted asks on an interactive terminal (non-interactive defaults to no)
  --allow-caution          Allow risk=caution cases (requires --approval-id)
  --allow-destructive      Allow risk=destructive cases (requires --approval-id)
  --approval-id <id>       Approval identifier recorded in the result audit trail
  --approved-by <name>     Optional approver recorded with the approval id
  --no-monitor             Disable CDP network/console event monitoring
  --ignore-https-errors    Test environments only: ignore HTTPS certificate errors via CDP
  --json                   Print the full test result JSON

Workspace options (\`autoqa workspace init\`):
  --project <name>         Project name (required); project-level directory is reports/{project}/
  --feature <feature>      Feature name for the round directory (required)
  --reports-root <dir>     Reports workspace root (default reports)
  --round <n>              Explicit round number (default: max existing round for this feature + 1; existing rounds are never overwritten)
  --date <YYYY-MM-DD>      Round date (default today, local time)
  --author <name>          Author recorded in meta.json (default 未登记)
  --origin <origin>        QA_TEST | DEV_SELFTEST | CI (default QA_TEST)
  --env <env>              Target environment/URL recorded in meta.json
  --commit <sha>           Optional commit recorded in meta.json
  --no-templates           Do not create the 01~06 markdown templates
  --json                   Print the workspace JSON

Workspace options (\`autoqa workspace repair-archive\`):
  --round-dir <dir>        Round workspace directory to archive into (required)
  --run-dir <dir>          Persisted run directory containing result.json (required)
  --reports-root <dir>     Reports workspace root (default parent directory of --round-dir)
  --round-label <label>    Round label stored in matrix executions (default from round meta)
  --requirement <id>       Default requirement id for matrix mapping when the run has no req tag
  --json                   Print the repair summary JSON

Overview options (\`autoqa overview\`):
  --project <name>         Project name; project directory is reports/{project}/
  --out <dir>              Project directory override (like tester-bak build-overview.js --out)
  --reports-root <dir>     Reports workspace root (default reports)
  --matrix <file>          Merge a test-matrix.json (tester-bak/AutoQA schema; repeatable)
  --cases <path>           Add Test DSL / case JSON files or directories as NOT_EXECUTED cases (repeatable)
  --runs-dir <dir>         Ingest persisted AutoQA runs (result.json) into the matrix (repeatable)
  --round-label <label>    Round label for ingested runs (default from --round meta or 第1轮)
  --requirement <id>       Default requirement id for cases without req mapping
  --round <dir>            Round directory; also write 测试总览.html delivery snapshot after rendering
  --env <env>              Set matrix env when creating/updating
  --ask                    Ask “是否生成测试总览？” before rendering (non-interactive terminal defaults to no; JSON data layer is always updated)
  --no-render              Update test-matrix.json only, skip HTML rendering
  --zentao-base-url <url>  Zentao base URL for bug links (default http://10.10.30.122:81)
  --json                   Print the overview summary JSON

Report options:
  --out <file>             HTML report output path (default report.html in the run directory)
  --events <file>          Events JSON path when result.json has no embedded events

Explore options:
  --project <name>         Project label stored in the feature map
  --max-pages <n>          Maximum pages to explore (default 10)
  --max-depth <n>          Link crawl depth from the entry URL (default 1)
  --same-origin <bool>     Only follow same-origin links (default true)
  --api <bool>             Collect Resource Timing API calls (default true)
  --expand-menus           Click aria-expanded=false non-link controls
  --wait-ms <n>            Extra wait after navigation/render (default 0)
  --timeout-ms <n>         Per-page goto timeout (default 30000)
  --out <file>             Feature map JSON path (default artifacts/explorer/feature-map.json)
  --evidence-dir <dir>     Snapshot evidence directory (default <out-dir>/snapshots)
  --json                   Print the full feature map JSON

Coverage options:
  --feature-map <file>     Feature map JSON from \`autoqa explore\`
  --requirements <file>    Requirements JSON (or tester-bak test-matrix.json)
  --cases <path>           Test cases JSON file or directory (repeatable)
  --alias-config <file>    Alias/exclude config JSON ({ aliases, excludePatterns })
  --semantic-suggestions <file> Advisory AI semantic matching suggestions JSON
  --semantic-threshold <n> High-priority review threshold for semantic suggestions (default 0.8)
  --policy <file>          Coverage policy JSON ({ policy: { executionStrategy, passStrategy, executionDenominator, passDenominator } })
  --mappings <file>        Explicit mapping declarations JSON (reviewStatus confirmed/pending/rejected)
  --executions <file>      Execution records JSON (repeatable)
  --runs-dir <dir>         AutoQA run store directory (converted to execution records)
  --allow-text-similarity <bool>  Trust text-similarity mappings (default false)
  --text-similarity-threshold <n> Text-similarity trust threshold (default 0.72)
  --allow-step-assertion <bool>   Trust step/assertion deterministic mappings (default true)
  --step-assertion-threshold <n>  Step/assertion trust threshold (default 0.65)
  --allow-legacy-executions <bool> Accept legacy case lastResult/executions as trusted evidence (default false)
  --html <file>            Coverage self-contained HTML report output (optional)
  --execution-strategy <s> Execution aggregation: any | all | majority | primary (default any)
  --pass-strategy <s>      Pass aggregation: any | all | all-executed | majority | primary (default all)
  --execution-denominator <d> Execution denominator: considered | mapped (default considered)
  --pass-denominator <d>   Pass denominator: considered | mapped | executed (default considered)
  --exclude <regex>        Extra feature label exclusion pattern (repeatable)
  --include-noise          Include default noise features (logout, etc.)
  --covered-threshold <n>  Covered threshold (default 0.72)
  --mapped-threshold <n>   Mapped threshold (default 0.55)
  --ambiguous-threshold <n> Ambiguous threshold (default 0.45)
  --requirement-threshold <n> Requirement link threshold (default 0.6)
  --project <name>         Project label override
  --env <name>             Environment label override
  --out <file>             Coverage JSON output (default artifacts/coverage/coverage-gap.json)
  --md <file>              Coverage Markdown output (default alongside --out)
  --json                   Print the full coverage report JSON

Supplement options:
  --gap <file>             Existing coverage-gap.json (or pass --feature-map/--requirements/--cases)
  --cases <path>           Existing case files for ID de-duplication (repeatable)
  --prefix <prefix>        Candidate case id prefix (default TC-SUP)
  --include-ambiguous      Include AMBIGUOUS features in candidates
  --max <n>                Maximum candidate cases (0 = unlimited)
  --out <file>             Candidate JSON output (default artifacts/coverage/supplemental-cases.json)
  --md <file>              Candidate Markdown output (default alongside --out)
  --json                   Print the candidate JSON
  (coverage options above are also accepted in direct analysis mode)
  Candidate generation is dry-run only and never modifies existing case files.

Audit options (real-project coverage audit):
  --report-dir <dir>       tester-bak style report directory containing page-baseline.json and test-matrix.json
                           (default: env AUTOQA_TESTER_BAK_REPORT / AUTOQA_REAL_AUDIT_REPORT, else ../tester-bak/reports/习思三期)
  --baseline <file>        Optional baseline JSON ({ name, project, metrics: { featureCount, ... } })
  --project <name>         Project label override
  --out <file>             Audit JSON output (default artifacts/p532-real/audit.json)
  --md <file>              Audit Markdown output (default alongside --out)
  --coverage-out <dir>     Directory for trusted/raw coverage reports (default <out-dir>/coverage)
  --json                   Print the full audit report JSON
  Missing real data exits with code 2 and is reported as NOT executed; no simulated data is used.

Mapping sampling options (sample-mappings; accepts coverage input options above):
  --feature-map/--requirements/--cases/--mappings/--executions/--runs-dir and trust flags as in coverage
  --size <n>               Samples to draw (0 = all, default 50)
  --seed <value>           Deterministic random seed (default 20261223)
  --relation-type <t>      Filter relation type: requirement-feature | case-requirement | feature-case | step-assertion-feature | execution-case (repeatable)
  --mapping-type <t>       Filter mapping type (repeatable/comma separated)
  --category <c>           Filter sample category: manual-confirmed | auto-confirmed | pending | rejected | unmapped | ambiguous (repeatable)
  --confidence-bucket <b>  Filter confidence bucket: high | medium | low | none (repeatable)
  --min-confidence <n>     Minimum mapping confidence (0-1, inclusive)
  --max-confidence <n>     Maximum mapping confidence (0-1, inclusive)
  --no-stratify            Disable round-robin stratification across relation/bucket/category
  --sample-out <file>      Sample checklist JSON (default artifacts/p532-sampling/mapping-samples.json)
  --checklist-md <file>    Sample checklist Markdown (default alongside --sample-out)
  --annotations <file>     Human annotation file (default artifacts/p532-sampling/annotations.json)
  --annotate <id=label>    Record a human annotation: correct | incorrect | unsure (repeatable; 正确/错误/无法判断 also accepted)
  --note <text>            Note for --annotate
  --annotator <name>       Annotator name for --annotate
  --report-out <file>      Accuracy report JSON (default artifacts/p532-sampling/mapping-accuracy.json)
  --report-md <file>       Accuracy report Markdown (default alongside --report-out)
  --json                   Print the accuracy report JSON
  Annotations never promote untrusted mappings; unannotated samples are never counted as correct.

Mapping accuracy options (mapping-accuracy):
  --samples <file>         Sample checklist JSON from sample-mappings
  --annotations <file>     Annotation file
  --out <file>             Accuracy JSON output (default artifacts/p532-sampling/mapping-accuracy.json)
  --md <file>              Accuracy Markdown output (default alongside --out)
  --json                   Print the accuracy report JSON

Execution integrity options (integrity):
  --store-dir <dir>        Execution record Run Store directory to scan
  --runs-dir <dir>         AutoQA runs directory to inspect (run.json/result.json)
  --matrix <file>          Legacy tester-bak test-matrix.json to inspect
  --project <name>         Project label override
  --out <file>             Integrity JSON output (default artifacts/p532-integrity/history-integrity.json)
  --md <file>              Integrity Markdown output (default alongside --out)
  --json                   Print the full integrity report JSON
  At least one of --store-dir/--runs-dir/--matrix is required. Invalid history (errors) exits with code 1.

Execution migration options (migrate-executions):
  --store-dir <dir>        Source execution record Run Store directory
  --runs-dir <dir>         Source AutoQA runs directory
  --matrix <file>          Legacy tester-bak test-matrix.json
  --out-dir <dir>          Destination Run Store directory (default artifacts/p532-integrity/migrated)
  --dry-run                Plan only; do not write any records or backups
  --backup-dir <dir>       Existing destination backup directory (default <out-dir>/.backups/<timestamp>)
  --quarantine-dir <dir>   Quarantine copy directory (default <out-dir>/.quarantine/<timestamp>)
  --project <name>         Project label override
  --report-out <file>      Migration report JSON output (default artifacts/p532-integrity/migration.json)
  --report-md <file>       Migration report Markdown output (default alongside --report-out)
  --json                   Print the full migration report JSON
  At least one of --store-dir/--runs-dir/--matrix is required. Failed migration exits with code 1.
`;

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  switch (command) {
    case undefined:
    case "-h":
    case "--help":
    case "help":
      console.log(USAGE);
      return;
    case "doctor":
      await runDoctor();
      return;
    case "validate":
      await validateCommand(rest);
      return;
    case "run":
      await runCommand(rest);
      return;
    case "report":
      await reportCommand(rest);
      return;
    case "workspace":
      await workspaceCommand(rest);
      return;
    case "overview":
      await overviewCommand(rest);
      return;
    case "explore":
      await exploreCommand(rest);
      return;
    case "coverage":
      await coverageCommand(rest);
      return;
    case "supplement":
      await supplementCommand(rest);
      return;
    case "audit":
      await auditCommand(rest);
      return;
    case "sample-mappings":
      await sampleMappingsCommand(rest);
      return;
    case "mapping-accuracy":
      await mappingAccuracyCommand(rest);
      return;
    case "integrity":
      await integrityCommand(rest);
      return;
    case "migrate-executions":
      await migrateExecutionsCommand(rest);
      return;
    case "test-ai":
      await testAiCommand(rest);
      return;
    default:
      console.error(`Unknown command: ${command}\n`);
      console.error(USAGE);
      process.exitCode = 2;
  }
}

async function runDoctor(): Promise<void> {
  const info = await inspectEgoRuntime({ includeSkillGuide: true });
  console.log("Ego runtime diagnostics");
  console.log(`  installed: ${info.installed}`);
  if (info.executable) console.log(`  executable: ${info.executable}`);
  if (info.version) console.log(`  version: ${info.version}`);
  if (info.chromiumVersion) console.log(`  chromium: ${info.chromiumVersion}`);
  if (info.nodeVersion) console.log(`  node: ${info.nodeVersion}`);
  if (info.skillGuideVersion) console.log(`  skill guide: v${info.skillGuideVersion}`);
  console.log(`  checked at: ${info.checkedAt}`);
  if (info.notes.length > 0) {
    console.log("  notes:");
    for (const note of info.notes) console.log(`    - ${note}`);
  }
  if (!info.installed) process.exitCode = 1;
}

async function validateCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const file = parsed.positionals[0];
  if (!file) throw new Error("validate requires a test case JSON file");
  const filePath = path.resolve(process.cwd(), file);
  const raw: unknown = JSON.parse(await readFile(filePath, "utf8"));
  try {
    const testCase = validateTestCase(raw, filePath);
    if (parsed.values.json) {
      console.log(JSON.stringify({
        valid: true,
        file: filePath,
        id: testCase.id,
        steps: testCase.steps.length,
        assertions: testCase.assertions.length
      }, null, 2));
    } else {
      console.log(
        `Valid test case: ${testCase.id} (${testCase.steps.length} steps, ${testCase.assertions.length} assertions)`
      );
    }
  } catch (cause) {
    if (cause instanceof TestCaseValidationError && parsed.values.json) {
      console.log(JSON.stringify({ valid: false, file: filePath, errors: cause.errors }, null, 2));
      process.exitCode = 1;
      return;
    }
    throw cause;
  }
}

async function runCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "base-url": { type: "string" },
      "evidence-dir": { type: "string" },
      "mask-selector": { type: "string", multiple: true },
      "results-dir": { type: "string" },
      "batch-id": { type: "string" },
      "run-id": { type: "string" },
      "round-dir": { type: "string" },
      "reports-root": { type: "string" },
      "round-label": { type: "string" },
      requirement: { type: "string" },
      overview: { type: "string" },
      "allow-caution": { type: "boolean" },
      "allow-destructive": { type: "boolean" },
      "approval-id": { type: "string" },
      "approved-by": { type: "string" },
      "no-monitor": { type: "boolean" },
      "ignore-https-errors": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const file = parsed.positionals[0];
  if (!file) throw new Error("run requires a test case JSON file");
  if (parsed.values["approved-by"] !== undefined && parsed.values["approval-id"] === undefined) {
    throw new Error("--approved-by requires --approval-id");
  }
  let overviewFlag: "yes" | "no" | undefined;
  if (parsed.values.overview !== undefined) {
    overviewFlag = parseOverviewChoice(parsed.values.overview);
  }
  let roundDir: string | undefined;
  if (parsed.values["round-dir"] !== undefined) {
    roundDir = path.resolve(process.cwd(), parsed.values["round-dir"]);
    const roundStat = await stat(roundDir).catch(() => null);
    if (roundStat === null || !roundStat.isDirectory()) {
      throw new Error(
        `Round directory not found: ${roundDir}. Initialize it first with "autoqa workspace init --project <name> --feature <feature>".`
      );
    }
  }
  const filePath = path.resolve(process.cwd(), file);
  const raw: unknown = JSON.parse(await readFile(filePath, "utf8"));
  const testCase = validateTestCase(raw, filePath);
  const runId = parsed.values["run-id"] ?? createRunId(testCase.id);
  const json = parsed.values.json === true;

  const preflightOptions: CasePreflightOptions = {};
  if (parsed.values["allow-caution"]) preflightOptions.allowCaution = true;
  if (parsed.values["allow-destructive"]) preflightOptions.allowDestructive = true;
  const approvalId = parsed.values["approval-id"];
  if (approvalId !== undefined) {
    const approval: RiskApproval = { id: approvalId };
    if (parsed.values["approved-by"] !== undefined) {
      approval.approvedBy = parsed.values["approved-by"];
    }
    preflightOptions.approval = approval;
  }

  const resultsDir = parsed.values["results-dir"] !== undefined
    ? path.resolve(process.cwd(), parsed.values["results-dir"])
    : path.resolve(process.cwd(), "artifacts", "runs");
  const store = new FileResultStore(resultsDir);
  const saveOptions: { runId: string; batchId?: string } = { runId };
  const batchId = parsed.values["batch-id"];
  if (batchId !== undefined) saveOptions.batchId = batchId;

  const deliveryBase: Omit<RunDeliveryInput, "result" | "saved"> = {
    json,
    ...(roundDir !== undefined ? { roundDir } : {}),
    ...(parsed.values["reports-root"] !== undefined
      ? { reportsRoot: parsed.values["reports-root"] }
      : {}),
    ...(parsed.values["round-label"] !== undefined
      ? { roundLabel: parsed.values["round-label"] }
      : {}),
    ...(parsed.values.requirement !== undefined
      ? { requirementId: parsed.values.requirement }
      : {}),
    ...(overviewFlag !== undefined ? { overviewFlag } : {})
  };

  // Preflight before creating the Ego runtime: blocked cases never start a
  // browser bridge process or a TaskSpace.
  const preflight = evaluateCasePreconditions(testCase, preflightOptions);
  if (!preflight.allowed) {
    const clock = () => new Date();
    const started = clock();
    const blocked = createBlockedResult(
      testCase,
      preflight.riskDecision,
      preflight.reason,
      clock,
      started,
      { runId }
    );
    const saved = await store.save(blocked, saveOptions);
    if (json) {
      await finalizeRunDelivery({ ...deliveryBase, result: blocked, saved });
      console.log(JSON.stringify(blocked, null, 2));
    } else {
      printResult(blocked);
      printSavedRun(saved);
      await finalizeRunDelivery({ ...deliveryBase, result: blocked, saved });
    }
    process.exitCode = 1;
    return;
  }

  const runtime = await EgoLiveRuntime.create();
  try {
    const options: Parameters<typeof runCase>[1] = { runtime, runId, ...preflightOptions };
    if (parsed.values["base-url"] !== undefined) options.baseUrl = parsed.values["base-url"];
    if (parsed.values["evidence-dir"] !== undefined) {
      options.evidenceDir = path.resolve(process.cwd(), parsed.values["evidence-dir"]);
    } else if (roundDir !== undefined) {
      options.evidenceDir = path.join(roundDir, "证据", safeDirectorySegment(runId, "run"));
    }
    if (parsed.values["mask-selector"] !== undefined) {
      options.maskSelectors = parsed.values["mask-selector"];
    }
    if (parsed.values["no-monitor"]) options.monitor = false;
    if (parsed.values["ignore-https-errors"]) options.ignoreHTTPSErrors = true;
    const result = await runCase(testCase, options);
    const saved = await store.save(result, saveOptions);
    if (json) {
      await finalizeRunDelivery({ ...deliveryBase, result, saved });
      console.log(JSON.stringify(result, null, 2));
    } else {
      printResult(result);
      printSavedRun(saved);
      await finalizeRunDelivery({ ...deliveryBase, result, saved });
    }
    const deliveryFailed = process.exitCode === 1;
    process.exitCode = result.status === "passed" && !deliveryFailed ? 0 : 1;
  } finally {
    await runtime.close();
  }
}

interface RunDeliveryInput {
  result: TestResult;
  saved: SavedRun;
  roundDir?: string;
  reportsRoot?: string;
  roundLabel?: string;
  requirementId?: string;
  overviewFlag?: "yes" | "no";
  json: boolean;
}

function collectEvidencePaths(result: TestResult): string[] {
  const paths: string[] = [];
  for (const item of result.evidence ?? []) {
    if (typeof item.path === "string" && item.path.trim().length > 0) paths.push(item.path);
  }
  return paths;
}

function archiveRetryCommand(roundDir: string, runDir: string): string {
  return `autoqa workspace repair-archive --round-dir "${roundDir}" --run-dir "${runDir}"`;
}

async function finalizeRunDelivery(input: RunDeliveryInput): Promise<void> {
  const { result, saved, roundDir, json } = input;
  if (roundDir === undefined) return;
  const reportsRoot =
    input.reportsRoot !== undefined
      ? resolveReportsRoot(input.reportsRoot)
      : path.dirname(roundDir);
  let meta: RoundMeta | null = null;
  try {
    meta = await loadRoundMeta(roundDir);
  } catch (cause) {
    if (!json) {
      console.warn(`Warning: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  const parsedDir = parseRoundDirectoryName(path.basename(roundDir));
  const project = meta?.project ?? result.project;
  const roundLabel =
    input.roundLabel ??
    (meta !== null
      ? roundLabelFromMeta(meta)
      : parsedDir !== null
        ? `第${parsedDir.round}轮`
        : "第1轮");
  const feature = meta?.feature ?? parsedDir?.feature;
  const roundDate = meta?.date ?? parsedDir?.date;
  const env = meta !== null && meta.env !== "未登记" ? meta.env : result.environment;
  const projectDir = path.join(reportsRoot, safeDirectorySegment(project, "项目"));
  const matrixPath = path.join(projectDir, PROJECT_MATRIX_FILE);
  const relRoundDir = toPosixRelative(process.cwd(), roundDir);
  const retryCommand = archiveRetryCommand(roundDir, saved.directory);

  // Consistency strategy: archive first, then update the matrix under a
  // project-level file lock. If archiving fails the execution is NOT recorded
  // (the matrix never claims a run whose evidence is missing); the error is
  // traceable and `workspace repair-archive` can retry both steps safely.
  let archive: ArchivedRunArtifacts;
  try {
    const sourceFiles = [
      saved.resultPath,
      saved.evidenceIndexPath,
      ...(saved.eventsPath !== undefined ? [saved.eventsPath] : [])
    ];
    archive = await archiveRunToRound(roundDir, saved.runId, sourceFiles, {
      sourceDirectory: saved.directory,
      evidenceFiles: collectEvidencePaths(result),
      retryHint: retryCommand
    });
  } catch (cause) {
    const archiveError =
      cause instanceof RunArchiveError
        ? cause
        : new RunArchiveError({
            runId: saved.runId,
            roundDir,
            archiveDir: path.join(roundDir, "证据", safeDirectorySegment(saved.runId, "run")),
            reason: cause instanceof Error ? cause.message : String(cause),
            retryHint: retryCommand,
            cause
          });
    console.error(`Archive error: ${archiveError.message}`);
    console.error(`Archive run: ${saved.runId}`);
    console.error(`Round directory: ${roundDir}`);
    if (archiveError.missingFiles.length > 0) {
      console.error(`Missing files: ${archiveError.missingFiles.join(", ")}`);
    }
    console.error(
      `Test matrix: not updated (execution ${saved.runId} was not recorded because evidence archiving failed)`
    );
    console.error(`Retry: ${retryCommand}`);
    process.exitCode = 1;
    return;
  }

  let ingest: IngestRunsResult | null = null;
  const capturedIngest: IngestRunsResult[] = [];
  let delivery: Awaited<ReturnType<typeof updateTestMatrixFile>>;
  try {
    delivery = await updateTestMatrixFile(
      matrixPath,
      async (current) => {
        if (current !== null && current.project !== project) {
          throw new TestMatrixProjectMismatchError(project, current.project);
        }
        const base = current ?? createEmptyTestMatrix(project, env);
        const resultIngest = await ingestRunsIntoMatrix(base, {
          runsDir: saved.directory,
          resultFiles: [saved.resultPath],
          roundLabel,
          roundDir: relRoundDir,
          ...(feature !== undefined ? { feature } : {}),
          ...(roundDate !== undefined ? { roundDate } : {}),
          ...(input.requirementId !== undefined ? { requirementId: input.requirementId } : {})
        });
        capturedIngest.push(resultIngest);
        return { matrix: resultIngest.matrix, write: true };
      },
      { project, now: new Date() }
    );
  } catch (cause) {
    console.error(
      `Test matrix update error: ${cause instanceof Error ? cause.message : String(cause)}`
    );
    console.error(
      `Archive is complete: ${archive.archiveDir} (${archive.files.length} file(s), manifest: ${archive.manifestPath})`
    );
    console.error(`Test matrix: not updated; execution ${saved.runId} is missing from ${matrixPath}`);
    console.error(`Retry: ${retryCommand}`);
    process.exitCode = 1;
    return;
  }
  ingest = capturedIngest[0] ?? null;
  if (ingest === null) {
    throw new Error("Test matrix update did not run");
  }
  let decision: "yes" | "no" = input.overviewFlag ?? "no";
  if (json) {
    if (input.overviewFlag === "yes") {
      await renderOverviewForProject({ project, projectDir, roundDir });
    }
    return;
  }
  console.log(`Round archive: ${archive.archiveDir} (${archive.files.length} file(s))`);
  console.log(`Archive manifest: ${archive.manifestPath}`);
  console.log(
    `Test matrix: ${delivery.matrixPath} (+${ingest.addedExecutions} execution(s), +${ingest.addedCases} case(s))`
  );
  for (const warning of ingest.warnings) console.log(`Warning: ${warning}`);
  if (input.overviewFlag === undefined) {
    decision = await askOverviewQuestion({ isTTY: process.stdin.isTTY === true });
  }
  if (decision === "yes") {
    const overview = await renderOverviewForProject({ project, projectDir, roundDir });
    printOverviewResult(overview);
  } else {
    console.log(
      `Test overview: not rendered (test-matrix.json updated incrementally: ${delivery.matrixPath})`
    );
    console.log(`  To generate: autoqa overview --project "${project}" --round "${roundDir}"`);
  }
}

async function exploreCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      project: { type: "string" },
      "max-pages": { type: "string" },
      "max-depth": { type: "string" },
      "same-origin": { type: "string" },
      api: { type: "string" },
      "expand-menus": { type: "boolean" },
      "wait-ms": { type: "string" },
      "timeout-ms": { type: "string" },
      out: { type: "string" },
      "evidence-dir": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const startUrl = parsed.positionals[0];
  if (!startUrl) throw new Error("explore requires a start URL");
  const parsedUrl = new URL(startUrl);
  if (!/^https?:$/.test(parsedUrl.protocol)) {
    throw new Error(`explore start URL must use http or https: ${startUrl}`);
  }

  const runtime = await EgoLiveRuntime.create();
  try {
    const options: ExploreOptions = {
      runtime,
      startUrl,
      outPath:
        parsed.values.out !== undefined
          ? path.resolve(process.cwd(), parsed.values.out)
          : path.resolve(process.cwd(), "artifacts", "explorer", "feature-map.json")
    };
    if (parsed.values.project !== undefined) options.project = parsed.values.project;
    if (parsed.values["max-pages"] !== undefined) {
      options.maxPages = parseInteger(parsed.values["max-pages"], "max-pages", 1);
    }
    if (parsed.values["max-depth"] !== undefined) {
      options.maxDepth = parseInteger(parsed.values["max-depth"], "max-depth", 0);
    }
    if (parsed.values["same-origin"] !== undefined) {
      options.sameOriginOnly = parseBoolean(parsed.values["same-origin"], "same-origin");
    }
    if (parsed.values.api !== undefined) {
      options.collectApi = parseBoolean(parsed.values.api, "api");
    }
    if (parsed.values["expand-menus"]) options.expandMenus = true;
    if (parsed.values["wait-ms"] !== undefined) {
      options.waitMs = parseInteger(parsed.values["wait-ms"], "wait-ms", 0);
    }
    if (parsed.values["timeout-ms"] !== undefined) {
      options.timeoutMs = parseInteger(parsed.values["timeout-ms"], "timeout-ms", 1);
    }
    if (parsed.values["evidence-dir"] !== undefined) {
      options.snapshotDir = path.resolve(process.cwd(), parsed.values["evidence-dir"]);
    }
    const result = await exploreSite(options);
    if (parsed.values.json) {
      console.log(JSON.stringify(result.featureMap, null, 2));
    } else {
      printExploreSummary(result);
    }
  } finally {
    await runtime.close();
  }
}

async function reportCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      events: { type: "string" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const input = parsed.positionals[0];
  if (!input) throw new Error("report requires a run directory or result.json path");
  const resolvedInput = path.resolve(process.cwd(), input);
  const inputStat = await stat(resolvedInput);
  const runDir = inputStat.isDirectory() ? resolvedInput : path.dirname(resolvedInput);
  const resultPath = inputStat.isDirectory()
    ? path.join(resolvedInput, "result.json")
    : resolvedInput;

  const raw: unknown = JSON.parse(await readFile(resultPath, "utf8"));
  let result: TestResult;
  let batchId: string | undefined;
  if (raw && typeof raw === "object" && "result" in raw) {
    const persisted = raw as { result: TestResult; batchId?: string };
    result = persisted.result;
    if (persisted.batchId !== undefined) batchId = persisted.batchId;
  } else {
    result = raw as TestResult;
  }

  if (!Array.isArray(result.events) || result.events.length === 0) {
    const eventsPath = parsed.values.events !== undefined
      ? path.resolve(process.cwd(), parsed.values.events)
      : path.join(runDir, "events.json");
    try {
      const eventsRaw: unknown = JSON.parse(await readFile(eventsPath, "utf8"));
      const list = Array.isArray(eventsRaw)
        ? eventsRaw
        : eventsRaw && typeof eventsRaw === "object" && Array.isArray((eventsRaw as { events?: unknown }).events)
          ? (eventsRaw as { events: unknown[] }).events
          : undefined;
      if (list !== undefined) {
        result = { ...result, events: list as NonNullable<TestResult["events"]> };
      }
    } catch {
      // events.json is optional; the report still renders without events.
    }
  }

  const outPath = parsed.values.out !== undefined
    ? path.resolve(process.cwd(), parsed.values.out)
    : path.join(runDir, "report.html");
  await mkdir(path.dirname(outPath), { recursive: true });
  const reportOptions: { outputDir: string; batchId?: string } = {
    outputDir: path.dirname(outPath)
  };
  if (batchId !== undefined) reportOptions.batchId = batchId;
  const html = renderHtmlReport(result, reportOptions);
  await writeFile(outPath, html, "utf8");
  console.log(`Report: ${outPath}`);
  console.log(`Case: ${result.caseId} ${result.title}`);
  console.log(`Status: ${result.status}`);
  if (result.diagnosis) {
    console.log(`Diagnosis: [${result.diagnosis.category}] ${result.diagnosis.summary}`);
  }
}

async function workspaceCommand(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  if (
    subcommand === undefined ||
    subcommand === "-h" ||
    subcommand === "--help" ||
    subcommand === "help"
  ) {
    console.log(USAGE);
    return;
  }
  if (subcommand === "repair-archive") {
    await workspaceRepairArchiveCommand(rest);
    return;
  }
  if (subcommand !== "init") {
    throw new Error(`Unknown workspace subcommand: ${subcommand} (supported: init, repair-archive)`);
  }
  const parsed = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      project: { type: "string" },
      feature: { type: "string" },
      "reports-root": { type: "string" },
      round: { type: "string" },
      date: { type: "string" },
      author: { type: "string" },
      origin: { type: "string" },
      env: { type: "string" },
      commit: { type: "string" },
      "no-templates": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  if (parsed.positionals.length > 0) {
    throw new Error(`Unexpected argument: ${parsed.positionals[0]}`);
  }
  if (parsed.values.project === undefined || parsed.values.project.trim().length === 0) {
    throw new Error("workspace init requires --project <name>");
  }
  if (parsed.values.feature === undefined || parsed.values.feature.trim().length === 0) {
    throw new Error("workspace init requires --feature <feature>");
  }
  const options: InitReportRoundOptions = {
    project: parsed.values.project,
    feature: parsed.values.feature
  };
  if (parsed.values["reports-root"] !== undefined) {
    options.reportsRoot = path.resolve(process.cwd(), parsed.values["reports-root"]);
  }
  if (parsed.values.round !== undefined) {
    options.round = parseInteger(parsed.values.round, "round", 1);
  }
  if (parsed.values.date !== undefined) options.date = parsed.values.date;
  if (parsed.values.author !== undefined) options.author = parsed.values.author;
  if (parsed.values.origin !== undefined) options.origin = parsed.values.origin;
  if (parsed.values.env !== undefined) options.env = parsed.values.env;
  if (parsed.values.commit !== undefined) options.commit = parsed.values.commit;
  if (parsed.values["no-templates"]) options.createTemplates = false;

  const workspace = await initReportRound(options);
  if (parsed.values.json) {
    console.log(JSON.stringify(workspace, null, 2));
    return;
  }
  console.log(`Round workspace: ${workspace.roundDir}`);
  console.log(`Project dir: ${workspace.projectDir}`);
  console.log(`meta.json: ${workspace.metaPath}`);
  console.log(
    `Meta: project=${workspace.meta.project} feature=${workspace.meta.feature} round=${workspace.meta.round} date=${workspace.meta.date} author=${workspace.meta.author} origin=${workspace.meta.origin}`
  );
  console.log(`Templates: ${workspace.templateFiles.length} file(s)`);
  console.log(`Evidence dir: ${workspace.evidenceDir}`);
  console.log(`Scripts dir: ${workspace.scriptsDir}`);
  console.log("Next:");
  console.log(`  autoqa run <case.json> --round-dir "${workspace.roundDir}"`);
  console.log(
    `  autoqa overview --project "${workspace.meta.project}" --round "${workspace.roundDir}"`
  );
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

async function isFile(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function workspaceRepairArchiveCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "round-dir": { type: "string" },
      "run-dir": { type: "string" },
      "reports-root": { type: "string" },
      "round-label": { type: "string" },
      requirement: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  if (parsed.positionals.length > 0) {
    throw new Error(`Unexpected argument: ${parsed.positionals[0]}`);
  }
  if (parsed.values["round-dir"] === undefined) {
    throw new Error("workspace repair-archive requires --round-dir <dir>");
  }
  if (parsed.values["run-dir"] === undefined) {
    throw new Error("workspace repair-archive requires --run-dir <dir>");
  }
  const json = parsed.values.json === true;
  const roundDir = path.resolve(process.cwd(), parsed.values["round-dir"]);
  const runDir = path.resolve(process.cwd(), parsed.values["run-dir"]);
  if (!(await isDirectory(roundDir))) {
    throw new Error(`Round directory not found: ${roundDir}`);
  }
  if (!(await isDirectory(runDir))) {
    throw new Error(`Run directory not found: ${runDir}`);
  }
  const resultPath = path.join(runDir, "result.json");
  if (!(await isFile(resultPath))) {
    throw new Error(`Run result.json not found: ${resultPath}`);
  }
  const raw: unknown = JSON.parse(await readFile(resultPath, "utf8"));
  const wrapper = plainRecord(raw);
  const resultRecord = plainRecord(wrapper?.result) ?? wrapper;
  if (resultRecord === null) {
    throw new Error(`Invalid run result JSON: ${resultPath}`);
  }
  const runId =
    typeof wrapper?.runId === "string" && wrapper.runId.trim().length > 0
      ? wrapper.runId.trim()
      : typeof resultRecord.runId === "string" && resultRecord.runId.trim().length > 0
        ? resultRecord.runId.trim()
        : path.basename(runDir);

  let meta: RoundMeta | null = null;
  try {
    meta = await loadRoundMeta(roundDir);
  } catch {
    meta = null;
  }
  const parsedDir = parseRoundDirectoryName(path.basename(roundDir));
  const project =
    meta?.project ??
    (typeof resultRecord.project === "string" ? resultRecord.project.trim() : "");
  if (project.length === 0) {
    throw new Error(
      "Unable to determine the project for archive repair: round meta.json is missing and the run result has no project"
    );
  }
  const roundLabel =
    parsed.values["round-label"] ??
    (meta !== null
      ? roundLabelFromMeta(meta)
      : parsedDir !== null
        ? `第${parsedDir.round}轮`
        : "第1轮");
  const feature = meta?.feature ?? parsedDir?.feature;
  const roundDate = meta?.date ?? parsedDir?.date;
  const env =
    meta !== null && meta.env !== "未登记"
      ? meta.env
      : typeof resultRecord.environment === "string"
        ? resultRecord.environment
        : "";
  const reportsRoot =
    parsed.values["reports-root"] !== undefined
      ? resolveReportsRoot(path.resolve(process.cwd(), parsed.values["reports-root"]))
      : path.dirname(roundDir);
  const projectDir = path.join(reportsRoot, safeDirectorySegment(project, "项目"));
  const matrixPath = path.join(projectDir, PROJECT_MATRIX_FILE);
  const retryCommand = archiveRetryCommand(roundDir, runDir);

  const evidenceFiles: string[] = [];
  if (Array.isArray(resultRecord.evidence)) {
    for (const item of resultRecord.evidence) {
      const record = plainRecord(item);
      if (record !== null && typeof record.path === "string" && record.path.trim().length > 0) {
        evidenceFiles.push(record.path);
      }
    }
  }
  const sourceFiles = [resultPath];
  const evidenceIndexPath = path.join(runDir, "evidence-index.json");
  if (await isFile(evidenceIndexPath)) sourceFiles.push(evidenceIndexPath);
  const eventsPath = path.join(runDir, "events.json");
  if (await isFile(eventsPath)) sourceFiles.push(eventsPath);

  let archive: ArchivedRunArtifacts;
  try {
    archive = await archiveRunToRound(roundDir, runId, sourceFiles, {
      sourceDirectory: runDir,
      evidenceFiles,
      retryHint: retryCommand
    });
  } catch (cause) {
    const error =
      cause instanceof RunArchiveError
        ? cause
        : new RunArchiveError({
            runId,
            roundDir,
            archiveDir: path.join(roundDir, "证据", safeDirectorySegment(runId, "run")),
            reason: cause instanceof Error ? cause.message : String(cause),
            retryHint: retryCommand,
            cause
          });
    process.exitCode = 1;
    if (json) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            runId,
            roundDir,
            runDir,
            archiveDir: error.archiveDir,
            reason: error.reason,
            error: error.message,
            missingFiles: error.missingFiles,
            retryHint: error.retryHint ?? retryCommand
          },
          null,
          2
        )
      );
      return;
    }
    throw error;
  }

  const capturedIngest: IngestRunsResult[] = [];
  let delivery: Awaited<ReturnType<typeof updateTestMatrixFile>>;
  try {
    delivery = await updateTestMatrixFile(
      matrixPath,
      async (current) => {
        if (current !== null && current.project !== project) {
          throw new TestMatrixProjectMismatchError(project, current.project);
        }
        const base = current ?? createEmptyTestMatrix(project, env);
        const ingest = await ingestRunsIntoMatrix(base, {
          runsDir: runDir,
          resultFiles: [resultPath],
          roundLabel,
          roundDir: toPosixRelative(process.cwd(), roundDir),
          ...(feature !== undefined ? { feature } : {}),
          ...(roundDate !== undefined ? { roundDate } : {}),
          ...(parsed.values.requirement !== undefined
            ? { requirementId: parsed.values.requirement }
            : {})
        });
        capturedIngest.push(ingest);
        return { matrix: ingest.matrix, write: true };
      },
      { project, now: new Date() }
    );
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    process.exitCode = 1;
    if (json) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            runId,
            roundDir,
            runDir,
            archiveDir: archive.archiveDir,
            manifestPath: archive.manifestPath,
            error: `Run archive succeeded but test matrix update failed: ${message}`,
            retryHint: retryCommand
          },
          null,
          2
        )
      );
      return;
    }
    throw new Error(
      `Run archive succeeded (${archive.archiveDir}) but test matrix update failed: ${message}. Retry: ${retryCommand}`
    );
  }
  const ingest = capturedIngest[0];
  if (ingest === undefined) throw new Error("Test matrix update did not run");
  const summary = {
    ok: true,
    runId,
    roundDir,
    runDir,
    archiveDir: archive.archiveDir,
    manifestPath: archive.manifestPath,
    archivedFiles: archive.files,
    matrixPath: delivery.matrixPath,
    matrixWritten: delivery.written,
    addedCases: ingest.addedCases,
    addedExecutions: ingest.addedExecutions,
    warnings: ingest.warnings
  };
  if (json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  console.log(`Archive repaired: ${archive.archiveDir} (${archive.files.length} file(s))`);
  console.log(`Archive manifest: ${archive.manifestPath}`);
  console.log(
    `Test matrix: ${delivery.matrixPath} (+${ingest.addedExecutions} execution(s), +${ingest.addedCases} case(s))`
  );
  for (const warning of ingest.warnings) console.log(`Warning: ${warning}`);
}

async function overviewCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "reports-root": { type: "string" },
      project: { type: "string" },
      out: { type: "string" },
      matrix: { type: "string", multiple: true },
      cases: { type: "string", multiple: true },
      "runs-dir": { type: "string", multiple: true },
      "round-label": { type: "string" },
      round: { type: "string" },
      requirement: { type: "string" },
      env: { type: "string" },
      ask: { type: "boolean" },
      "no-render": { type: "boolean" },
      "zentao-base-url": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  if (parsed.positionals.length > 0) {
    throw new Error(`Unexpected argument: ${parsed.positionals[0]}`);
  }
  const json = parsed.values.json === true;
  const reportsRoot = resolveReportsRoot(
    parsed.values["reports-root"] !== undefined
      ? path.resolve(process.cwd(), parsed.values["reports-root"])
      : undefined
  );
  let project = parsed.values.project?.trim();
  let projectDir: string;
  if (parsed.values.out !== undefined) {
    projectDir = path.resolve(process.cwd(), parsed.values.out);
    if (project === undefined || project.length === 0) project = path.basename(projectDir);
  } else {
    if (project === undefined || project.length === 0) {
      throw new Error("overview requires --project <name> or --out <dir>");
    }
    projectDir = path.join(reportsRoot, safeDirectorySegment(project, "项目"));
  }
  if (project === undefined || project.length === 0) {
    throw new Error("overview requires a project name");
  }

  const now = new Date();
  const matrixPath = path.join(projectDir, PROJECT_MATRIX_FILE);
  const matrixExists = existsSync(matrixPath);
  const matrixFiles = parsed.values.matrix ?? [];
  const casePaths = parsed.values.cases ?? [];
  const runsDirs = parsed.values["runs-dir"] ?? [];
  const hasSources = matrixFiles.length > 0 || casePaths.length > 0 || runsDirs.length > 0;
  if (!matrixExists && !hasSources) {
    throw new Error(
      `Test matrix not found: ${matrixPath}. Provide --matrix <file>, --cases <path> or --runs-dir <dir> to build it.`
    );
  }
  if (matrixExists) {
    const existingMatrix = await loadTestMatrixFile(matrixPath);
    if (existingMatrix.project !== project) {
      if (parsed.values.project === undefined && parsed.values.out !== undefined) {
        project = existingMatrix.project;
      } else {
        throw new Error(
          `Test matrix project mismatch: ${matrixPath} belongs to "${existingMatrix.project}", expected "${project}"`
        );
      }
    }
  }

  let roundDir: string | undefined;
  if (parsed.values.round !== undefined) {
    roundDir = path.resolve(process.cwd(), parsed.values.round);
  }
  const warnings: string[] = [];
  let roundMeta: RoundMeta | null = null;
  if (roundDir !== undefined && existsSync(roundDir)) {
    try {
      roundMeta = await loadRoundMeta(roundDir);
    } catch (cause) {
      warnings.push(cause instanceof Error ? cause.message : String(cause));
    }
  }
  const parsedRoundDir = roundDir !== undefined
    ? parseRoundDirectoryName(path.basename(roundDir))
    : null;
  const roundLabel =
    parsed.values["round-label"] ??
    (roundMeta !== null
      ? roundLabelFromMeta(roundMeta)
      : parsedRoundDir !== null
        ? `第${parsedRoundDir.round}轮`
        : "第1轮");
  const roundDate = roundMeta?.date ?? parsedRoundDir?.date;
  const roundFeature = roundMeta?.feature ?? parsedRoundDir?.feature;

  interface OverviewSourceSummary {
    kind: "matrix" | "cases" | "runs";
    source: string;
    addedCases: number;
    addedExecutions: number;
    warnings: string[];
  }
  const sources: OverviewSourceSummary[] = [];
  let addedCases = 0;
  let addedExecutions = 0;

  // Read-modify-write happens inside a project-level file lock and the JSON is
  // published atomically, so concurrent overview/run deliveries never lose
  // each other's records.
  const capturedMatrix: TestMatrix[] = [];
  const update = await updateTestMatrixFile(
    matrixPath,
    async (current) => {
      let matrix: TestMatrix =
        current ?? createEmptyTestMatrix(project, parsed.values.env ?? "", now);
      if (matrix.project !== project) {
        throw new Error(
          `Test matrix project mismatch: ${matrixPath} belongs to "${matrix.project}", expected "${project}"`
        );
      }
      let matrixDirty = current === null;
      if (parsed.values.env !== undefined && matrix.env !== parsed.values.env) {
        matrix.env = parsed.values.env;
        matrixDirty = true;
      }

      for (const file of matrixFiles) {
        const resolved = path.resolve(process.cwd(), file);
        const incoming = await loadTestMatrixFile(resolved, { project });
        const beforeCases = matrix.cases.length;
        const beforeExecutions = matrixTotalExecutions(matrix);
        matrix = mergeTestMatrices(matrix, incoming, { now });
        const deltaCases = matrix.cases.length - beforeCases;
        const deltaExecutions = matrixTotalExecutions(matrix) - beforeExecutions;
        addedCases += deltaCases;
        addedExecutions += deltaExecutions;
        matrixDirty = true;
        sources.push({
          kind: "matrix",
          source: resolved,
          addedCases: deltaCases,
          addedExecutions: deltaExecutions,
          warnings: []
        });
      }

      for (const casePath of casePaths) {
        const resolved = path.resolve(process.cwd(), casePath);
        const ingest = await ingestCasesIntoMatrix(matrix, {
          casePaths: [resolved],
          roundLabel,
          now,
          ...(parsed.values.requirement !== undefined
            ? { requirementId: parsed.values.requirement }
            : {})
        });
        matrix = ingest.matrix;
        addedCases += ingest.addedCases;
        addedExecutions += ingest.addedExecutions;
        warnings.push(...ingest.warnings);
        matrixDirty = true;
        sources.push({
          kind: "cases",
          source: resolved,
          addedCases: ingest.addedCases,
          addedExecutions: ingest.addedExecutions,
          warnings: ingest.warnings
        });
      }

      for (const runsDir of runsDirs) {
        const resolved = path.resolve(process.cwd(), runsDir);
        const ingest = await ingestRunsIntoMatrix(matrix, {
          runsDir: resolved,
          project,
          roundLabel,
          now,
          ...(roundFeature !== undefined ? { feature: roundFeature } : {}),
          ...(roundDir !== undefined
            ? { roundDir: toPosixRelative(process.cwd(), roundDir) }
            : {}),
          ...(roundDate !== undefined ? { roundDate } : {}),
          ...(parsed.values.requirement !== undefined
            ? { requirementId: parsed.values.requirement }
            : {})
        });
        matrix = ingest.matrix;
        addedCases += ingest.addedCases;
        addedExecutions += ingest.addedExecutions;
        warnings.push(...ingest.warnings);
        matrixDirty = true;
        sources.push({
          kind: "runs",
          source: resolved,
          addedCases: ingest.addedCases,
          addedExecutions: ingest.addedExecutions,
          warnings: ingest.warnings
        });
      }

      capturedMatrix.push(matrix);
      return { matrix, write: matrixDirty };
    },
    { project, now }
  );
  const matrix = capturedMatrix[0];
  if (matrix === undefined) throw new Error("Test matrix update did not run");
  const matrixWritten = update.written;
  const stats = computeTestMatrixStats(matrix);

  let rendered = false;
  let overviewResult: ProjectOverviewResult | undefined;
  if (!parsed.values["no-render"]) {
    let decision: "yes" | "no" = "yes";
    if (parsed.values.ask) {
      decision = json
        ? "no"
        : await askOverviewQuestion({ isTTY: process.stdin.isTTY === true });
    }
    if (decision === "yes") {
      overviewResult = await renderOverviewForProject({
        project,
        projectDir,
        ...(roundDir !== undefined ? { roundDir } : {}),
        ...(parsed.values["zentao-base-url"] !== undefined
          ? { zentaoBaseUrl: parsed.values["zentao-base-url"] }
          : {})
      });
      rendered = true;
    }
  }

  const allWarnings = [...warnings, ...(overviewResult?.warnings ?? [])];
  const summary = {
    project,
    projectDir,
    matrixPath,
    matrixWritten,
    rendered,
    ...(overviewResult !== undefined
      ? {
          htmlPath: overviewResult.htmlPath,
          ...(overviewResult.snapshotPath !== undefined
            ? { snapshotPath: overviewResult.snapshotPath }
            : {})
        }
      : {}),
    addedCases,
    addedExecutions,
    stats,
    sources,
    warnings: allWarnings
  };
  if (json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  printOverviewSummary(summary, overviewResult);
}

interface OverviewSummary {
  project: string;
  projectDir: string;
  matrixPath: string;
  matrixWritten: boolean;
  rendered: boolean;
  htmlPath?: string;
  snapshotPath?: string;
  addedCases: number;
  addedExecutions: number;
  stats: TestMatrixStats;
  sources: Array<{
    kind: "matrix" | "cases" | "runs";
    source: string;
    addedCases: number;
    addedExecutions: number;
    warnings: string[];
  }>;
  warnings: string[];
}

function printOverviewSummary(
  summary: OverviewSummary,
  overviewResult: ProjectOverviewResult | undefined
): void {
  console.log(`Test matrix: ${summary.matrixPath} (${summary.matrixWritten ? "updated" : "unchanged"})`);
  const stats = summary.stats;
  console.log(
    `Counts: requirements=${stats.coveredRequirements}/${stats.requirements} cases=${stats.totalCases} executed=${stats.executedCases} notExecuted=${stats.notExecutedCases} executionRate=${stats.executionRateLabel}% lastPass=${stats.lastPass} bugs=${stats.bugs} (open=${stats.openBugs}, fixed=${stats.fixedBugs})`
  );
  if (summary.sources.length > 0) {
    console.log(
      `Sources: ${summary.sources.map((source) => `${source.kind}(${source.source}) +${source.addedCases} case(s)/+${source.addedExecutions} execution(s)`).join("; ")}`
    );
  }
  for (const warning of summary.warnings) console.log(`Warning: ${warning}`);
  if (overviewResult !== undefined) {
    printOverviewResult(overviewResult);
  } else {
    console.log(
      `Test overview: not rendered (test-matrix.json updated: ${summary.matrixPath})`
    );
    console.log(`  To generate: autoqa overview --project "${summary.project}"`);
  }
}

function matrixTotalExecutions(matrix: TestMatrix): number {
  return matrix.cases.reduce((sum, caseItem) => sum + caseItem.executions.length, 0);
}

function toPosixRelative(from: string, target: string): string {
  const rel = path.relative(from, target).replace(/\\/g, "/");
  return rel.startsWith("..") ? target.replace(/\\/g, "/") : rel;
}

async function renderOverviewForProject(params: {
  project: string;
  projectDir: string;
  roundDir?: string;
  zentaoBaseUrl?: string;
}): Promise<ProjectOverviewResult> {
  const matrixPath = path.join(params.projectDir, PROJECT_MATRIX_FILE);
  const dataSourceLabel = toPosixRelative(process.cwd(), matrixPath);
  const roundArg = params.roundDir !== undefined ? ` --round "${params.roundDir}"` : "";
  const renderCommand = `autoqa overview --project=${params.project}${roundArg}`;
  return renderProjectOverview({
    project: params.project,
    projectDir: params.projectDir,
    dataSourceLabel,
    renderCommand,
    ...(params.roundDir !== undefined ? { roundDir: params.roundDir } : {}),
    ...(params.zentaoBaseUrl !== undefined ? { zentaoBaseUrl: params.zentaoBaseUrl } : {})
  });
}

function printOverviewResult(result: ProjectOverviewResult): void {
  console.log(`Test overview: ${result.htmlPath}`);
  if (result.snapshotPath !== undefined) {
    console.log(`Round snapshot: ${result.snapshotPath}`);
  }
  for (const warning of result.warnings) console.log(`Warning: ${warning}`);
}

interface CoverageCliValues {
  "feature-map"?: string | undefined;
  requirements?: string | undefined;
  cases?: string[] | undefined;
  "alias-config"?: string | undefined;
  "semantic-suggestions"?: string | undefined;
  "semantic-threshold"?: string | undefined;
  policy?: string | undefined;
  mappings?: string | undefined;
  executions?: string[] | undefined;
  "runs-dir"?: string | undefined;
  "allow-text-similarity"?: string | undefined;
  "text-similarity-threshold"?: string | undefined;
  "allow-step-assertion"?: string | undefined;
  "step-assertion-threshold"?: string | undefined;
  "allow-legacy-executions"?: string | undefined;
  html?: string | undefined;
  "execution-strategy"?: string | undefined;
  "pass-strategy"?: string | undefined;
  "execution-denominator"?: string | undefined;
  "pass-denominator"?: string | undefined;
  exclude?: string[] | undefined;
  "include-noise"?: boolean | undefined;
  "covered-threshold"?: string | undefined;
  "mapped-threshold"?: string | undefined;
  "ambiguous-threshold"?: string | undefined;
  "requirement-threshold"?: string | undefined;
  project?: string | undefined;
  env?: string | undefined;
}

interface CoverageInputs {
  featureMapPath?: string;
  requirementsPath?: string;
  casePaths: string[];
  aliasConfigPath?: string;
  semanticSuggestionsPath?: string;
  semanticThreshold?: number;
  policyPath?: string;
  policyOverrides: Partial<CoveragePolicy>;
  mappingPath?: string;
  executionRecordPaths: string[];
  runsDir?: string;
  trustPolicyOverrides: Partial<CoverageTrustPolicy>;
  exclude: string[];
  includeNoise: boolean;
  thresholds: {
    covered?: number;
    mapped?: number;
    ambiguous?: number;
    requirement?: number;
  };
  project?: string;
  env?: string;
}

async function coverageCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "feature-map": { type: "string" },
      requirements: { type: "string" },
      cases: { type: "string", multiple: true },
      "alias-config": { type: "string" },
      "semantic-suggestions": { type: "string" },
      "semantic-threshold": { type: "string" },
      policy: { type: "string" },
      mappings: { type: "string" },
      executions: { type: "string", multiple: true },
      "runs-dir": { type: "string" },
      "allow-text-similarity": { type: "string" },
      "text-similarity-threshold": { type: "string" },
      "allow-step-assertion": { type: "string" },
      "step-assertion-threshold": { type: "string" },
      "allow-legacy-executions": { type: "string" },
      "execution-strategy": { type: "string" },
      "pass-strategy": { type: "string" },
      "execution-denominator": { type: "string" },
      "pass-denominator": { type: "string" },
      exclude: { type: "string", multiple: true },
      "include-noise": { type: "boolean" },
      "covered-threshold": { type: "string" },
      "mapped-threshold": { type: "string" },
      "ambiguous-threshold": { type: "string" },
      "requirement-threshold": { type: "string" },
      project: { type: "string" },
      env: { type: "string" },
      out: { type: "string" },
      md: { type: "string" },
      html: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const inputs = resolveCoverageInputs(parsed.values);
  if (
    inputs.featureMapPath === undefined &&
    inputs.requirementsPath === undefined &&
    inputs.casePaths.length === 0
  ) {
    throw new Error("coverage requires --feature-map, --requirements, or --cases");
  }
  const { report, warnings } = await loadCoverageContext(inputs);
  const { outPath, mdPath } = resolveOutputPair(
    parsed.values,
    path.join("artifacts", "coverage", "coverage-gap.json")
  );
  await mkdir(path.dirname(outPath), { recursive: true });
  await mkdir(path.dirname(mdPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(report, null, 2), "utf8");
  await writeFile(mdPath, renderCoverageGapMarkdown(report), "utf8");
  let htmlPath: string | undefined;
  if (parsed.values.html !== undefined) {
    htmlPath = path.resolve(process.cwd(), parsed.values.html);
    await mkdir(path.dirname(htmlPath), { recursive: true });
    await writeFile(htmlPath, renderCoverageGapHtml(report), "utf8");
  }
  for (const warning of warnings) console.error(`warn: ${warning}`);
  if (parsed.values.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  printCoverageSummary(report, outPath, mdPath, htmlPath);
}

async function supplementCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      gap: { type: "string" },
      "feature-map": { type: "string" },
      requirements: { type: "string" },
      cases: { type: "string", multiple: true },
      "alias-config": { type: "string" },
      "semantic-suggestions": { type: "string" },
      "semantic-threshold": { type: "string" },
      policy: { type: "string" },
      mappings: { type: "string" },
      executions: { type: "string", multiple: true },
      "runs-dir": { type: "string" },
      "allow-text-similarity": { type: "string" },
      "text-similarity-threshold": { type: "string" },
      "allow-step-assertion": { type: "string" },
      "step-assertion-threshold": { type: "string" },
      "allow-legacy-executions": { type: "string" },
      "execution-strategy": { type: "string" },
      "pass-strategy": { type: "string" },
      "execution-denominator": { type: "string" },
      "pass-denominator": { type: "string" },
      exclude: { type: "string", multiple: true },
      "include-noise": { type: "boolean" },
      "covered-threshold": { type: "string" },
      "mapped-threshold": { type: "string" },
      "ambiguous-threshold": { type: "string" },
      "requirement-threshold": { type: "string" },
      project: { type: "string" },
      env: { type: "string" },
      out: { type: "string" },
      md: { type: "string" },
      prefix: { type: "string" },
      "include-ambiguous": { type: "boolean" },
      max: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const warnings: string[] = [];
  const existingIds: string[] = [];
  let gapReport: CoverageReport;
  let sourceCoverage: string | null = null;
  if (parsed.values.gap !== undefined) {
    const gapPath = path.resolve(process.cwd(), parsed.values.gap);
    gapReport = await loadCoverageGapFile(gapPath);
    sourceCoverage = gapPath;
    if (parsed.values.requirements !== undefined) {
      const loaded = await loadRequirementsFile(
        path.resolve(process.cwd(), parsed.values.requirements)
      );
      warnings.push(...loaded.warnings);
      for (const item of loaded.cases) existingIds.push(item.id);
    }
    const casePaths = (parsed.values.cases ?? []).map((item) =>
      path.resolve(process.cwd(), item)
    );
    if (casePaths.length > 0) {
      const loaded = await loadCasesFromPaths(casePaths);
      warnings.push(...loaded.warnings);
      for (const item of loaded.cases) existingIds.push(item.id);
    }
  } else {
    const inputs = resolveCoverageInputs(parsed.values);
    if (
      inputs.featureMapPath === undefined &&
      inputs.requirementsPath === undefined &&
      inputs.casePaths.length === 0
    ) {
      throw new Error("supplement requires --gap or --feature-map/--requirements/--cases");
    }
    const context = await loadCoverageContext(inputs);
    gapReport = context.report;
    warnings.push(...context.warnings);
  }

  const supplementOptions: SupplementOptions = {
    prefix: parsed.values.prefix ?? "TC-SUP",
    includeAmbiguous: parsed.values["include-ambiguous"] ?? false,
    maxCases:
      parsed.values.max !== undefined ? parseInteger(parsed.values.max, "max", 0) : 0,
    existingCaseIds: existingIds,
    sourceCoverage
  };
  if (parsed.values.project !== undefined) {
    supplementOptions.project = parsed.values.project;
  } else if (gapReport.project) {
    supplementOptions.project = gapReport.project;
  }
  const result = generateSupplementalCases(gapReport, supplementOptions);
  const { outPath, mdPath } = resolveOutputPair(
    parsed.values,
    path.join("artifacts", "coverage", "supplemental-cases.json")
  );
  await mkdir(path.dirname(outPath), { recursive: true });
  await mkdir(path.dirname(mdPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(result, null, 2), "utf8");
  await writeFile(mdPath, renderSupplementalCasesMarkdown(result), "utf8");
  for (const warning of warnings) console.error(`warn: ${warning}`);
  if (parsed.values.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  printSupplementSummary(result, outPath, mdPath);
}

async function auditCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "report-dir": { type: "string" },
      baseline: { type: "string" },
      project: { type: "string" },
      out: { type: "string" },
      md: { type: "string" },
      "coverage-out": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const reportDir = resolveRealAuditReportDir({
    reportDir: parsed.values["report-dir"] ?? parsed.positionals[0]
  });
  const options: Parameters<typeof runRealProjectAudit>[0] = { reportDir };
  if (parsed.values.baseline !== undefined) {
    options.baseline = await loadRealAuditBaselineFile(
      path.resolve(process.cwd(), parsed.values.baseline)
    );
  }
  if (parsed.values.project !== undefined) options.project = parsed.values.project;
  let result: Awaited<ReturnType<typeof runRealProjectAudit>>;
  try {
    result = await runRealProjectAudit(options);
  } catch (cause) {
    if (cause instanceof RealAuditDataMissingError) {
      console.error(cause.message);
      process.exitCode = 2;
      return;
    }
    throw cause;
  }
  const { outPath, mdPath } = resolveOutputPair(
    parsed.values,
    path.join("artifacts", "p532-real", "audit.json")
  );
  await mkdir(path.dirname(outPath), { recursive: true });
  await mkdir(path.dirname(mdPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(result.report, null, 2)}\n`, "utf8");
  await writeFile(mdPath, `${renderRealProjectAuditMarkdown(result.report)}\n`, "utf8");
  const coverageOutDir =
    parsed.values["coverage-out"] !== undefined
      ? path.resolve(process.cwd(), parsed.values["coverage-out"])
      : path.join(path.dirname(outPath), "coverage");
  await mkdir(coverageOutDir, { recursive: true });
  const outputs = {
    trustedJson: path.join(coverageOutDir, "trusted-coverage-gap.json"),
    trustedMd: path.join(coverageOutDir, "trusted-coverage-gap.md"),
    trustedHtml: path.join(coverageOutDir, "trusted-coverage-gap.html"),
    rawJson: path.join(coverageOutDir, "raw-coverage-gap.json"),
    rawMd: path.join(coverageOutDir, "raw-coverage-gap.md"),
    rawHtml: path.join(coverageOutDir, "raw-coverage-gap.html")
  };
  await writeFile(outputs.trustedJson, `${JSON.stringify(result.trustedCoverage, null, 2)}\n`, "utf8");
  await writeFile(
    outputs.trustedMd,
    renderCoverageGapMarkdown(result.trustedCoverage),
    "utf8"
  );
  await writeFile(
    outputs.trustedHtml,
    renderCoverageGapHtml(result.trustedCoverage),
    "utf8"
  );
  await writeFile(outputs.rawJson, `${JSON.stringify(result.rawCoverage, null, 2)}\n`, "utf8");
  await writeFile(outputs.rawMd, renderCoverageGapMarkdown(result.rawCoverage), "utf8");
  await writeFile(outputs.rawHtml, renderCoverageGapHtml(result.rawCoverage), "utf8");
  if (parsed.values.json) {
    console.log(JSON.stringify(result.report, null, 2));
  } else {
    printRealAuditSummary(result.report, outPath, mdPath, coverageOutDir, outputs);
  }
  if (!result.report.acceptance.passed) process.exitCode = 1;
}

function printRealAuditSummary(
  report: Awaited<ReturnType<typeof runRealProjectAudit>>["report"],
  outPath: string,
  mdPath: string,
  coverageOutDir: string,
  outputs: Record<"trustedJson" | "rawJson", string>
): void {
  console.log(`Audit status: ${report.status}`);
  console.log(`Audit JSON: ${outPath}`);
  console.log(`Audit markdown: ${mdPath}`);
  console.log(`Trusted coverage JSON: ${outputs.trustedJson}`);
  console.log(`Raw coverage JSON: ${outputs.rawJson}`);
  console.log(`Coverage reports dir: ${coverageOutDir}`);
  console.log(`Project: ${report.project || "-"} · dataVersion: ${report.dataVersion}`);
  console.log(
    `Inputs: baselineFeatures=${report.inputs.counts.baselineFeatures} consideredFeatures=${report.inputs.counts.consideredFeatures} requirements=${report.inputs.counts.requirements} cases=${report.inputs.counts.cases} legacyExecutedCases=${report.inputs.counts.legacyExecutedCases}`
  );
  if (report.baselineComparison !== null) {
    console.log(
      `Baseline: ${report.baselineComparison.matchesAll ? "all metrics match" : `${report.baselineComparison.differences.length} difference(s)`}${report.baselineComparison.differences.length > 0 ? ` (${report.baselineComparison.differences.map((item) => `${item.key}:${item.baseline}->${item.actual}`).join(", ")})` : ""}`
    );
  } else {
    console.log("Baseline: not provided");
  }
  for (const [label, stats] of [
    ["Trusted stats", report.trustedStats],
    ["Raw stats", report.rawStats]
  ] as const) {
    const metricText = stats.metrics
      .map((metric) => `${metric.key}=${metric.value}% (${metric.numerator}/${metric.denominator})`)
      .join(" ");
    console.log(
      `${label}: ${metricText} · conclusion=${stats.conclusion.label}(${stats.conclusion.status}) · mappings total=${stats.mappingSummary.total} confirmed=${stats.mappingSummary.confirmed} pending=${stats.mappingSummary.pending} · legacy trusted=${stats.executionDataSummary.legacyTrustedCases}/${stats.executionDataSummary.legacyCases}`
    );
  }
  if (report.legacyReport !== null) {
    console.log(
      `Legacy tester-bak report: covered=${report.legacyReport.summary.covered ?? "n/a"} ambiguous=${report.legacyReport.summary.ambiguous ?? "n/a"} (raw covered=${report.legacyReport.comparison.newRawCovered} ambiguous=${report.legacyReport.comparison.newRawAmbiguous})`
    );
  }
  console.log(
    `Acceptance: ${report.acceptance.passed ? "passed" : `FAILED (${report.acceptance.failures.join("; ")})`}`
  );
  for (const warning of report.acceptance.warnings) console.log(`Warning: ${warning}`);
}

function parseListValues(values: string[] | undefined): string[] {
  return (values ?? [])
    .flatMap((item) => item.split(","))
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseEnumList<T extends string>(
  values: string[] | undefined,
  name: string,
  allowed: readonly T[]
): T[] {
  const result: T[] = [];
  for (const item of parseListValues(values)) {
    if (!(allowed as readonly string[]).includes(item)) {
      throw new Error(`--${name} must be one of ${allowed.join(", ")} (got "${item}")`);
    }
    const value = item as T;
    if (!result.includes(value)) result.push(value);
  }
  return result;
}

async function sampleMappingsCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "feature-map": { type: "string" },
      requirements: { type: "string" },
      cases: { type: "string", multiple: true },
      "alias-config": { type: "string" },
      "semantic-suggestions": { type: "string" },
      "semantic-threshold": { type: "string" },
      policy: { type: "string" },
      mappings: { type: "string" },
      executions: { type: "string", multiple: true },
      "runs-dir": { type: "string" },
      "allow-text-similarity": { type: "string" },
      "text-similarity-threshold": { type: "string" },
      "allow-step-assertion": { type: "string" },
      "step-assertion-threshold": { type: "string" },
      "allow-legacy-executions": { type: "string" },
      "execution-strategy": { type: "string" },
      "pass-strategy": { type: "string" },
      "execution-denominator": { type: "string" },
      "pass-denominator": { type: "string" },
      exclude: { type: "string", multiple: true },
      "include-noise": { type: "boolean" },
      "covered-threshold": { type: "string" },
      "mapped-threshold": { type: "string" },
      "ambiguous-threshold": { type: "string" },
      "requirement-threshold": { type: "string" },
      project: { type: "string" },
      env: { type: "string" },
      size: { type: "string" },
      seed: { type: "string" },
      "relation-type": { type: "string", multiple: true },
      "mapping-type": { type: "string", multiple: true },
      category: { type: "string", multiple: true },
      "confidence-bucket": { type: "string", multiple: true },
      "min-confidence": { type: "string" },
      "max-confidence": { type: "string" },
      "no-stratify": { type: "boolean" },
      "sample-out": { type: "string" },
      "checklist-md": { type: "string" },
      annotations: { type: "string" },
      annotate: { type: "string", multiple: true },
      note: { type: "string" },
      annotator: { type: "string" },
      "report-out": { type: "string" },
      "report-md": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const inputs = resolveCoverageInputs(parsed.values as CoverageCliValues);
  if (
    inputs.featureMapPath === undefined &&
    inputs.requirementsPath === undefined &&
    inputs.casePaths.length === 0
  ) {
    throw new Error("sample-mappings requires --feature-map, --requirements, or --cases");
  }
  const context = await loadCoverageContext(inputs);
  for (const warning of context.warnings) console.error(`warn: ${warning}`);
  const samplingOptions: MappingSamplingOptions = {
    sampleSize:
      parsed.values.size !== undefined
        ? parseInteger(parsed.values.size, "size", 0)
        : 50,
    seed: parsed.values.seed ?? "20261223",
    stratify: parsed.values["no-stratify"] !== true
  };
  const relationTypes = parseEnumList(
    parsed.values["relation-type"],
    "relation-type",
    MAPPING_RELATION_TYPES
  );
  if (relationTypes.length > 0) samplingOptions.relationTypes = relationTypes;
  const mappingTypes = parseListValues(parsed.values["mapping-type"]);
  if (mappingTypes.length > 0) samplingOptions.mappingTypes = mappingTypes;
  const categories = parseEnumList(
    parsed.values.category,
    "category",
    MAPPING_SAMPLE_CATEGORIES
  );
  if (categories.length > 0) samplingOptions.categories = categories;
  const buckets = parseEnumList(
    parsed.values["confidence-bucket"],
    "confidence-bucket",
    MAPPING_CONFIDENCE_BUCKETS
  );
  if (buckets.length > 0) samplingOptions.confidenceBuckets = buckets;
  if (parsed.values["min-confidence"] !== undefined) {
    samplingOptions.minConfidence = parseThreshold(
      parsed.values["min-confidence"],
      "min-confidence"
    );
  }
  if (parsed.values["max-confidence"] !== undefined) {
    samplingOptions.maxConfidence = parseThreshold(
      parsed.values["max-confidence"],
      "max-confidence"
    );
  }
  const sampleFile = generateMappingSampleFile(
    { report: context.report, featureMap: context.featureMap },
    samplingOptions
  );
  const sampleOut =
    parsed.values["sample-out"] !== undefined
      ? path.resolve(process.cwd(), parsed.values["sample-out"])
      : path.resolve(process.cwd(), "artifacts", "p532-sampling", "mapping-samples.json");
  const checklistMd =
    parsed.values["checklist-md"] !== undefined
      ? path.resolve(process.cwd(), parsed.values["checklist-md"])
      : /\.json$/i.test(sampleOut)
        ? sampleOut.replace(/\.json$/i, ".md")
        : `${sampleOut}.md`;
  await mkdir(path.dirname(sampleOut), { recursive: true });
  await mkdir(path.dirname(checklistMd), { recursive: true });
  await writeFile(sampleOut, `${JSON.stringify(sampleFile, null, 2)}\n`, "utf8");
  await writeFile(checklistMd, renderMappingSampleChecklistMarkdown(sampleFile), "utf8");

  const annotationsPath =
    parsed.values.annotations !== undefined
      ? path.resolve(process.cwd(), parsed.values.annotations)
      : path.resolve(process.cwd(), "artifacts", "p532-sampling", "annotations.json");
  await mkdir(path.dirname(annotationsPath), { recursive: true });
  let annotations = await loadMappingAnnotationsFile(annotationsPath);
  if (!existsSync(annotationsPath)) {
    annotations = { schemaVersion: 1, updatedAt: "", annotations: {} };
    await saveMappingAnnotationsFile(annotationsPath, annotations);
  }
  const annotateItems = parsed.values.annotate ?? [];
  for (const item of annotateItems) {
    const separator = item.indexOf("=");
    if (separator <= 0 || separator === item.length - 1) {
      throw new Error(
        `--annotate must be "<sampleId>=<correct|incorrect|unsure>" (got "${item}")`
      );
    }
    const sampleId = item.slice(0, separator).trim();
    const label = item.slice(separator + 1).trim();
    const annotationInput: Parameters<typeof recordSampleAnnotation>[0] = {
      sampleFile,
      annotationsPath,
      sampleId,
      label
    };
    if (parsed.values.note !== undefined) annotationInput.note = parsed.values.note;
    if (parsed.values.annotator !== undefined) {
      annotationInput.annotator = parsed.values.annotator;
    }
    const recorded = await recordSampleAnnotation(annotationInput);
    annotations = recorded.annotations;
  }
  const accuracyReport = buildMappingAccuracyReport(sampleFile, annotations, {
    warnings: context.warnings
  });
  const { outPath: reportOut, mdPath: reportMd } = resolveOutputPair(
    { out: parsed.values["report-out"], md: parsed.values["report-md"] },
    path.join("artifacts", "p532-sampling", "mapping-accuracy.json")
  );
  await mkdir(path.dirname(reportOut), { recursive: true });
  await mkdir(path.dirname(reportMd), { recursive: true });
  await writeFile(reportOut, `${JSON.stringify(accuracyReport, null, 2)}\n`, "utf8");
  await writeFile(reportMd, renderMappingAccuracyMarkdown(accuracyReport), "utf8");
  if (parsed.values.json) {
    console.log(JSON.stringify(accuracyReport, null, 2));
    return;
  }
  console.log(`Mapping samples: ${sampleFile.samples.length} / population ${sampleFile.totalPopulation} (seed=${sampleFile.seed})`);
  console.log(`Sample checklist JSON: ${sampleOut}`);
  console.log(`Sample checklist markdown: ${checklistMd}`);
  console.log(`Annotations file: ${annotationsPath}`);
  console.log(`Accuracy report JSON: ${reportOut}`);
  console.log(`Accuracy report markdown: ${reportMd}`);
  console.log(
    `Annotated: ${accuracyReport.annotatedCount}/${accuracyReport.sampleCount} (correct=${accuracyReport.correctCount}, incorrect=${accuracyReport.incorrectCount}, unsure=${accuracyReport.unsureCount}, unannotated=${accuracyReport.unannotatedCount})`
  );
  console.log(
    `Mapping accuracy: ${accuracyReport.accuracy === null ? "n/a" : `${accuracyReport.accuracy}%`} (correct/(correct+incorrect)) · strict=${accuracyReport.strictAccuracy === null ? "n/a" : `${accuracyReport.strictAccuracy}%`} · automatic=${accuracyReport.automatic.accuracy === null ? "n/a" : `${accuracyReport.automatic.accuracy}%`}`
  );
}

async function mappingAccuracyCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      samples: { type: "string" },
      annotations: { type: "string" },
      out: { type: "string" },
      md: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  if (parsed.values.samples === undefined || parsed.values.annotations === undefined) {
    throw new Error("mapping-accuracy requires --samples <file> and --annotations <file>");
  }
  const sampleFile = await loadMappingSampleFile(
    path.resolve(process.cwd(), parsed.values.samples)
  );
  const annotations = await loadMappingAnnotationsFile(
    path.resolve(process.cwd(), parsed.values.annotations)
  );
  const accuracyReport = buildMappingAccuracyReport(sampleFile, annotations);
  const { outPath, mdPath } = resolveOutputPair(
    parsed.values,
    path.join("artifacts", "p532-sampling", "mapping-accuracy.json")
  );
  await mkdir(path.dirname(outPath), { recursive: true });
  await mkdir(path.dirname(mdPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(accuracyReport, null, 2)}\n`, "utf8");
  await writeFile(mdPath, renderMappingAccuracyMarkdown(accuracyReport), "utf8");
  if (parsed.values.json) {
    console.log(JSON.stringify(accuracyReport, null, 2));
    return;
  }
  console.log(`Accuracy report JSON: ${outPath}`);
  console.log(`Accuracy report markdown: ${mdPath}`);
  console.log(
    `Annotated: ${accuracyReport.annotatedCount}/${accuracyReport.sampleCount} (correct=${accuracyReport.correctCount}, incorrect=${accuracyReport.incorrectCount}, unsure=${accuracyReport.unsureCount})`
  );
  console.log(
    `Mapping accuracy: ${accuracyReport.accuracy === null ? "n/a" : `${accuracyReport.accuracy}%`} · strict=${accuracyReport.strictAccuracy === null ? "n/a" : `${accuracyReport.strictAccuracy}%`} · automatic=${accuracyReport.automatic.accuracy === null ? "n/a" : `${accuracyReport.automatic.accuracy}%`}`
  );
}

async function integrityCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "store-dir": { type: "string" },
      "runs-dir": { type: "string" },
      matrix: { type: "string" },
      project: { type: "string" },
      out: { type: "string" },
      md: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const resolvePath = (value: string): string => path.resolve(process.cwd(), value);
  const options: ExecutionIntegrityOptions = {};
  if (parsed.values["store-dir"] !== undefined) {
    options.storeDir = resolvePath(parsed.values["store-dir"]);
  }
  if (parsed.values["runs-dir"] !== undefined) {
    options.runsDir = resolvePath(parsed.values["runs-dir"]);
  }
  if (parsed.values.matrix !== undefined) {
    options.matrixPath = resolvePath(parsed.values.matrix);
  }
  if (parsed.values.project !== undefined) options.project = parsed.values.project;
  if (
    options.storeDir === undefined &&
    options.runsDir === undefined &&
    options.matrixPath === undefined
  ) {
    throw new Error("integrity requires at least one of --store-dir, --runs-dir, --matrix");
  }
  const report = await auditExecutionHistory(options);
  const { outPath, mdPath } = resolveOutputPair(
    parsed.values,
    path.join("artifacts", "p532-integrity", "history-integrity.json")
  );
  await mkdir(path.dirname(outPath), { recursive: true });
  await mkdir(path.dirname(mdPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(mdPath, `${renderExecutionIntegrityMarkdown(report)}\n`, "utf8");
  if (parsed.values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printIntegritySummary(report, outPath, mdPath);
  }
  if (!report.summary.valid) process.exitCode = 1;
}

function printIntegritySummary(
  report: ExecutionIntegrityReport,
  outPath: string,
  mdPath: string
): void {
  console.log(`Integrity report JSON: ${outPath}`);
  console.log(`Integrity report markdown: ${mdPath}`);
  console.log(`Project: ${report.project || "-"} · valid=${report.summary.valid}`);
  console.log(
    `Records: total=${report.summary.totalRecords} uniqueRunIds=${report.summary.uniqueRunIds} duplicateRunIds=${report.summary.duplicateRunIds.length} cases=${report.summary.totalCases} legacyCases=${report.summary.legacyCases} invalidLegacyResults=${report.summary.invalidLegacyResults}`
  );
  console.log(
    `Issues: errors=${report.summary.errorCount} warnings=${report.summary.warningCount} info=${report.summary.infoCount} quarantined=${report.quarantined.length}`
  );
  for (const issue of report.issues.slice(0, 20)) {
    console.log(`  - [${issue.severity}] ${issue.code}: ${issue.message}`);
  }
}

async function migrateExecutionsCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "store-dir": { type: "string" },
      "runs-dir": { type: "string" },
      matrix: { type: "string" },
      "out-dir": { type: "string" },
      "dry-run": { type: "boolean" },
      "backup-dir": { type: "string" },
      "quarantine-dir": { type: "string" },
      project: { type: "string" },
      "report-out": { type: "string" },
      "report-md": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const resolvePath = (value: string): string => path.resolve(process.cwd(), value);
  if (
    parsed.values["store-dir"] === undefined &&
    parsed.values["runs-dir"] === undefined &&
    parsed.values.matrix === undefined
  ) {
    throw new Error(
      "migrate-executions requires at least one of --store-dir, --runs-dir, --matrix"
    );
  }
  const options: ExecutionMigrationOptions = {
    outDir: resolvePath(
      parsed.values["out-dir"] ?? path.join("artifacts", "p532-integrity", "migrated")
    )
  };
  if (parsed.values["store-dir"] !== undefined) {
    options.sourceStoreDir = resolvePath(parsed.values["store-dir"]);
  }
  if (parsed.values["runs-dir"] !== undefined) {
    options.sourceRunsDir = resolvePath(parsed.values["runs-dir"]);
  }
  if (parsed.values.matrix !== undefined) {
    options.matrixPath = resolvePath(parsed.values.matrix);
  }
  if (parsed.values["dry-run"]) options.dryRun = true;
  if (parsed.values["backup-dir"] !== undefined) {
    options.backupDir = resolvePath(parsed.values["backup-dir"]);
  }
  if (parsed.values["quarantine-dir"] !== undefined) {
    options.quarantineDir = resolvePath(parsed.values["quarantine-dir"]);
  }
  if (parsed.values.project !== undefined) options.project = parsed.values.project;
  const report = await migrateExecutionHistory(options);
  const { outPath, mdPath } = resolveOutputPair(
    {
      out: parsed.values["report-out"],
      md: parsed.values["report-md"]
    },
    path.join("artifacts", "p532-integrity", "migration.json")
  );
  await mkdir(path.dirname(outPath), { recursive: true });
  await mkdir(path.dirname(mdPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(mdPath, `${renderExecutionMigrationMarkdown(report)}\n`, "utf8");
  if (parsed.values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printMigrationSummary(report, outPath, mdPath);
  }
  if (!report.acceptance.passed) process.exitCode = 1;
}

function printMigrationSummary(
  report: ExecutionMigrationReport,
  outPath: string,
  mdPath: string
): void {
  console.log(`Migration report JSON: ${outPath}`);
  console.log(`Migration report markdown: ${mdPath}`);
  console.log(`Mode: ${report.dryRun ? "dry-run (no files written)" : "applied"}`);
  console.log(`Out dir: ${report.outDir}`);
  console.log(
    `Stats: candidates=${report.stats.candidates} plannedCreated=${report.stats.plannedCreated} created=${report.stats.created} unchanged=${report.stats.unchanged} conflicts=${report.stats.conflicts} failed=${report.stats.failed} skippedInvalid=${report.stats.skippedInvalid} skippedUnexecuted=${report.stats.skippedUnexecuted}`
  );
  if (report.backup.performed) {
    console.log(`Backup: ${report.backup.dir} (${report.backup.fileCount} file(s))`);
  }
  if (report.quarantine.items.length > 0) {
    console.log(
      `Quarantine: ${report.quarantine.dir ?? "-"} (${report.quarantine.items.length} item(s))`
    );
  }
  if (report.postIntegrity !== null) {
    console.log(
      `Post-migration integrity: valid=${report.postIntegrity.summary.valid} errors=${report.postIntegrity.summary.errorCount} warnings=${report.postIntegrity.summary.warningCount}`
    );
  }
  console.log(
    `Acceptance: ${report.acceptance.passed ? "passed" : `FAILED (${report.acceptance.reasons.join("; ")})`}`
  );
}

async function loadCoverageContext(
  inputs: CoverageInputs
): Promise<{
  report: CoverageReport;
  warnings: string[];
  featureMap: FeatureMapInput;
}> {
  const warnings: string[] = [];
  let featureMap: FeatureMapInput = { features: [] };
  if (inputs.featureMapPath !== undefined) {
    featureMap = await loadFeatureMapFile(inputs.featureMapPath);
  }
  const requirements: CoverageRequirement[] = [];
  const caseById = new Map<string, CoverageCase>();
  if (inputs.requirementsPath !== undefined) {
    const loaded = await loadRequirementsFile(inputs.requirementsPath);
    requirements.push(...loaded.requirements);
    warnings.push(...loaded.warnings);
    for (const item of loaded.cases) {
      if (!caseById.has(item.id)) caseById.set(item.id, item);
    }
  }
  if (inputs.casePaths.length > 0) {
    const loaded = await loadCasesFromPaths(inputs.casePaths);
    warnings.push(...loaded.warnings);
    for (const item of loaded.cases) {
      if (!caseById.has(item.id)) caseById.set(item.id, item);
    }
  }

  const aliases: Record<string, string[] | string> = {};
  const excludePatterns = [...inputs.exclude];
  if (inputs.aliasConfigPath !== undefined) {
    const loaded = await loadAliasConfigFile(inputs.aliasConfigPath);
    Object.assign(aliases, loaded.aliases);
    excludePatterns.push(...loaded.excludePatterns);
  }

  const options: CoverageOptions = {
    includeNoise: inputs.includeNoise,
    aliases,
    excludePatterns,
    featureMapPath: inputs.featureMapPath ?? null,
    requirementsPath: inputs.requirementsPath ?? null,
    casePaths: inputs.casePaths
  };
  if (inputs.semanticSuggestionsPath !== undefined) {
    const loaded = await loadSemanticSuggestionsFile(inputs.semanticSuggestionsPath);
    warnings.push(...loaded.warnings);
    options.semanticSuggestions = loaded.suggestions;
  }
  if (inputs.semanticThreshold !== undefined) {
    options.semanticThreshold = inputs.semanticThreshold;
  }
  const policy: Partial<CoveragePolicy> = {};
  if (inputs.policyPath !== undefined) {
    const loaded = await loadCoveragePolicyFile(inputs.policyPath);
    warnings.push(...loaded.warnings);
    Object.assign(policy, loaded.policy);
  }
  Object.assign(policy, inputs.policyOverrides);
  options.policy = policy;
  const mappings: CoverageMappingInput[] = [];
  if (inputs.mappingPath !== undefined) {
    const loaded = await loadMappingsFile(inputs.mappingPath);
    warnings.push(...loaded.warnings);
    mappings.push(...loaded.mappings);
  }
  options.mappings = mappings;
  options.mappingPath = inputs.mappingPath ?? null;
  const executionRecords: TestExecutionRecord[] = [];
  for (const recordPath of inputs.executionRecordPaths) {
    const loaded = await loadExecutionRecordsFile(recordPath);
    warnings.push(...loaded.warnings);
    executionRecords.push(...loaded.records);
  }
  if (inputs.runsDir !== undefined) {
    const loaded = await loadExecutionRecordsFromRunsDir(inputs.runsDir);
    warnings.push(...loaded.warnings);
    executionRecords.push(...loaded.records);
  }
  options.executionRecords = executionRecords;
  options.executionRecordPaths = inputs.executionRecordPaths;
  options.runsDir = inputs.runsDir ?? null;
  options.trustPolicy = inputs.trustPolicyOverrides;
  if (inputs.project !== undefined) options.project = inputs.project;
  if (inputs.env !== undefined) options.env = inputs.env;
  if (inputs.thresholds.covered !== undefined) {
    options.coveredThreshold = inputs.thresholds.covered;
  }
  if (inputs.thresholds.mapped !== undefined) {
    options.mappedThreshold = inputs.thresholds.mapped;
  }
  if (inputs.thresholds.ambiguous !== undefined) {
    options.ambiguousThreshold = inputs.thresholds.ambiguous;
  }
  if (inputs.thresholds.requirement !== undefined) {
    options.requirementThreshold = inputs.thresholds.requirement;
  }

  const report = analyzeCoverageGap({
    featureMap,
    requirements,
    cases: Array.from(caseById.values()),
    options
  });
  return { report, warnings, featureMap };
}

function resolveCoverageInputs(values: CoverageCliValues): CoverageInputs {
  const resolvePath = (value: string): string => path.resolve(process.cwd(), value);
  const exclude = (values.exclude ?? [])
    .flatMap((item) => item.split(","))
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const inputs: CoverageInputs = {
    casePaths: (values.cases ?? []).map(resolvePath),
    executionRecordPaths: (values.executions ?? []).map(resolvePath),
    trustPolicyOverrides: {},
    exclude,
    includeNoise: values["include-noise"] ?? false,
    thresholds: {},
    policyOverrides: {}
  };
  if (values["feature-map"] !== undefined) {
    inputs.featureMapPath = resolvePath(values["feature-map"]);
  }
  if (values.requirements !== undefined) {
    inputs.requirementsPath = resolvePath(values.requirements);
  }
  if (values["alias-config"] !== undefined) {
    inputs.aliasConfigPath = resolvePath(values["alias-config"]);
  }
  if (values["semantic-suggestions"] !== undefined) {
    inputs.semanticSuggestionsPath = resolvePath(values["semantic-suggestions"]);
  }
  if (values["semantic-threshold"] !== undefined) {
    inputs.semanticThreshold = parseThreshold(
      values["semantic-threshold"],
      "semantic-threshold"
    );
  }
  if (values["covered-threshold"] !== undefined) {
    inputs.thresholds.covered = parseThreshold(
      values["covered-threshold"],
      "covered-threshold"
    );
  }
  if (values["mapped-threshold"] !== undefined) {
    inputs.thresholds.mapped = parseThreshold(values["mapped-threshold"], "mapped-threshold");
  }
  if (values["ambiguous-threshold"] !== undefined) {
    inputs.thresholds.ambiguous = parseThreshold(
      values["ambiguous-threshold"],
      "ambiguous-threshold"
    );
  }
  if (values["requirement-threshold"] !== undefined) {
    inputs.thresholds.requirement = parseThreshold(
      values["requirement-threshold"],
      "requirement-threshold"
    );
  }
  if (values.policy !== undefined) {
    inputs.policyPath = resolvePath(values.policy);
  }
  if (values.mappings !== undefined) {
    inputs.mappingPath = resolvePath(values.mappings);
  }
  if (values["runs-dir"] !== undefined) {
    inputs.runsDir = resolvePath(values["runs-dir"]);
  }
  if (values["allow-text-similarity"] !== undefined) {
    inputs.trustPolicyOverrides.allowTextSimilarity = parseBoolean(
      values["allow-text-similarity"],
      "allow-text-similarity"
    );
  }
  if (values["text-similarity-threshold"] !== undefined) {
    inputs.trustPolicyOverrides.textSimilarityThreshold = parseThreshold(
      values["text-similarity-threshold"],
      "text-similarity-threshold"
    );
  }
  if (values["allow-step-assertion"] !== undefined) {
    inputs.trustPolicyOverrides.allowStepAssertion = parseBoolean(
      values["allow-step-assertion"],
      "allow-step-assertion"
    );
  }
  if (values["step-assertion-threshold"] !== undefined) {
    inputs.trustPolicyOverrides.stepAssertionThreshold = parseThreshold(
      values["step-assertion-threshold"],
      "step-assertion-threshold"
    );
  }
  if (values["allow-legacy-executions"] !== undefined) {
    inputs.trustPolicyOverrides.allowLegacyExecutions = parseBoolean(
      values["allow-legacy-executions"],
      "allow-legacy-executions"
    );
  }
  if (values["execution-strategy"] !== undefined) {
    inputs.policyOverrides.executionStrategy = parsePolicyValue<CoverageExecutionStrategy>(
      values["execution-strategy"],
      "execution-strategy",
      COVERAGE_EXECUTION_STRATEGIES
    );
  }
  if (values["pass-strategy"] !== undefined) {
    inputs.policyOverrides.passStrategy = parsePolicyValue<CoveragePassStrategy>(
      values["pass-strategy"],
      "pass-strategy",
      COVERAGE_PASS_STRATEGIES
    );
  }
  if (values["execution-denominator"] !== undefined) {
    inputs.policyOverrides.executionDenominator = parsePolicyValue<CoverageExecutionDenominator>(
      values["execution-denominator"],
      "execution-denominator",
      COVERAGE_EXECUTION_DENOMINATORS
    );
  }
  if (values["pass-denominator"] !== undefined) {
    inputs.policyOverrides.passDenominator = parsePolicyValue<CoveragePassDenominator>(
      values["pass-denominator"],
      "pass-denominator",
      COVERAGE_PASS_DENOMINATORS
    );
  }
  if (values.project !== undefined) inputs.project = values.project;
  if (values.env !== undefined) inputs.env = values.env;
  return inputs;
}

function parsePolicyValue<T extends string>(
  value: string,
  name: string,
  allowed: readonly T[]
): T {
  const normalized = value.trim();
  if ((allowed as readonly string[]).includes(normalized)) return normalized as T;
  throw new Error(`--${name} must be one of ${allowed.join(", ")}`);
}

function parseThreshold(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`--${name} must be a number between 0 and 1`);
  }
  return parsed;
}

function resolveOutputPair(
  values: { out?: string | undefined; md?: string | undefined },
  defaultBase: string
): { outPath: string; mdPath: string } {
  const outPath =
    values.out !== undefined
      ? path.resolve(process.cwd(), values.out)
      : path.resolve(process.cwd(), defaultBase);
  const derivedMd = /\.json$/i.test(outPath)
    ? outPath.replace(/\.json$/i, ".md")
    : `${outPath}.md`;
  const mdPath =
    values.md !== undefined ? path.resolve(process.cwd(), values.md) : derivedMd;
  return { outPath, mdPath };
}

function printCoverageSummary(
  report: CoverageReport,
  outPath: string,
  mdPath: string,
  htmlPath?: string
): void {
  const summary = report.summary;
  console.log(`Coverage report: ${outPath}`);
  console.log(`Coverage markdown: ${mdPath}`);
  if (htmlPath !== undefined) console.log(`Coverage html: ${htmlPath}`);
  console.log(`Project: ${report.project || "-"} (env: ${report.env || "-"})`);
  console.log(
    `Policy: executionStrategy=${report.policy.executionStrategy} passStrategy=${report.policy.passStrategy} executionDenominator=${report.policy.executionDenominator} passDenominator=${report.policy.passDenominator}`
  );
  console.log(
    `Trust policy: allowTextSimilarity=${report.trustPolicy.allowTextSimilarity} textSimilarityThreshold=${report.trustPolicy.textSimilarityThreshold} allowStepAssertion=${report.trustPolicy.allowStepAssertion} stepAssertionThreshold=${report.trustPolicy.stepAssertionThreshold} allowLegacyExecutions=${report.trustPolicy.allowLegacyExecutions}`
  );
  console.log(
    `Features: considered=${summary.consideredFeatures}/${summary.totalBaselineFeatures} covered=${summary.covered} mapped=${summary.mapped} ambiguous=${summary.ambiguous} gaps=${summary.gaps} (requirementWithoutCase=${summary.requirementWithoutCase})`
  );
  console.log(
    `Mapping coverage: ${summary.mappingRate}% (strict ${summary.strictMappingRate}%)`
  );
  console.log(
    `Execution coverage: ${summary.executionRate}% (executed=${summary.executedFeatures}, notExecuted=${summary.notExecutedFeatures}, denominator=${report.policy.executionDenominator})`
  );
  console.log(
    `Pass coverage: ${summary.passRate}% (passed=${summary.passedFeatures}, failed=${summary.failedFeatures}, denominator=${report.policy.passDenominator})`
  );
  console.log(
    `Trusted metrics: mappingCoverage=${summary.mappingCoverage}% (${summary.totals.mappedFeatures}/${summary.totals.totalFeatures}) executionCoverage=${summary.executionCoverage}% (${summary.totals.executedFeatures}/${summary.totals.totalFeatures}) featurePassCoverage=${summary.featurePassCoverage}% (${summary.totals.passedFeatures}/${summary.totals.totalFeatures}) executedCasePassRate=${summary.executedCasePassRate}% (${summary.totals.passedCases}/${summary.totals.executedCases}) caseExecutionCoverage=${summary.caseExecutionCoverage}% (${summary.totals.executedCases}/${summary.totals.totalCases})`
  );
  console.log(
    `Mappings: total=${report.mappingSummary.total} confirmed=${report.mappingSummary.confirmed} pending=${report.mappingSummary.pending} rejected=${report.mappingSummary.rejected} confirmedFeatures=${report.mappingSummary.confirmedFeatures} pendingFeatures=${report.mappingSummary.pendingFeatures}`
  );
  console.log(
    `Formal stats: ${report.formalStats.eligible ? "eligible" : `blocked (blockingIssueCount=${report.formalStats.blockingIssueCount})`}`
  );
  console.log(
    `Execution records: total=${report.executionDataSummary.totalRecords} trusted=${report.executionDataSummary.trustedRecords} untrusted=${report.executionDataSummary.untrustedRecords} legacyCases=${report.executionDataSummary.legacyCases} legacyTrustedCases=${report.executionDataSummary.legacyTrustedCases}`
  );
  console.log(
    `Requirements: total=${summary.requirementCount} withoutCases=${summary.requirementsWithoutCases} notObserved=${summary.requirementsNotObserved}`
  );
  console.log(
    `Data integrity: ${report.integrity.valid ? "valid" : `${report.integrity.issueCount} issue(s)`} · Semantic review: ${report.semantic.reviewQueue.length} pending, ${report.semantic.accepted.length} accepted`
  );
  if (report.integrity.issues.length > 0) {
    console.log("Integrity issues:");
    for (const issue of report.integrity.issues) {
      console.log(`  - [${issue.code}] ${issue.message}`);
    }
  }
  if (report.gaps.length > 0) {
    console.log("Gaps:");
    for (const gap of report.gaps) {
      console.log(`  - [${gap.id}] ${gap.label} (${gap.route || "-"}, ${gap.type})`);
    }
    console.log(`Next: autoqa supplement --gap ${outPath}`);
  }
}

function printSupplementSummary(
  report: {
    cases: Array<{
      id: string;
      priority: string;
      title: string;
      risk: string;
      dslRisk: string;
      requiresApproval: boolean;
    }>;
  },
  outPath: string,
  mdPath: string
): void {
  console.log(`Supplement candidates: ${report.cases.length} (dry-run, case files unchanged)`);
  console.log(`Candidate JSON: ${outPath}`);
  console.log(`Candidate markdown: ${mdPath}`);
  for (const candidate of report.cases) {
    const approval = candidate.requiresApproval ? ", requires approval" : "";
    console.log(
      `  - [${candidate.id}] ${candidate.priority} ${candidate.risk}/${candidate.dslRisk}${approval}: ${candidate.title}`
    );
  }
}

function parseInteger(value: string, name: string, min: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min) {
    throw new Error(`--${name} must be an integer >= ${min}`);
  }
  return parsed;
}

function parseBoolean(value: string, name: string): boolean {
  if (/^(1|true|yes|y|on)$/i.test(value.trim())) return true;
  if (/^(0|false|no|n|off)$/i.test(value.trim())) return false;
  throw new Error(`--${name} must be true or false`);
}

function printExploreSummary(result: ExploreResult): void {
  const map = result.featureMap;
  console.log(`Feature map: ${result.outPath}`);
  console.log(`Snapshots: ${result.snapshotDir}`);
  console.log(`Project: ${map.project}`);
  console.log(`Pages explored: ${map.pages.length}`);
  console.log(`Features: ${map.features.length}`);
  const byType: Record<string, number> = {};
  for (const feature of map.features) {
    byType[feature.type] = (byType[feature.type] ?? 0) + 1;
  }
  const summary = Object.entries(byType)
    .map(([type, count]) => `${type}=${count}`)
    .join(", ");
  console.log(`By type: ${summary || "none"}`);
  console.log("Pages:");
  for (const page of map.pages) {
    console.log(
      `  - [${page.route}] ${page.title || "(no title)"} (${page.features.length} features, ${page.apiEndpoints.length} APIs)`
    );
    for (const error of page.errors) console.log(`      ! ${error}`);
  }
}

function printSavedRun(saved: SavedRun): void {
  console.log(`Saved run: ${saved.resultPath}`);
  if (saved.eventsPath) console.log(`Events file: ${saved.eventsPath}`);
  console.log(`History: ${saved.historyPath}`);
}

function printResult(result: TestResult): void {
  const meta = result.runId
    ? ` [${result.runId}${result.caseVersion ? ` / v${result.caseVersion}` : ""}]`
    : "";
  console.log(`Case: ${result.caseId} ${result.title}${meta}`);
  console.log(`Status: ${result.status}`);
  console.log(`Duration: ${result.durationMs}ms`);
  if (result.riskDecision) {
    const decision = result.riskDecision;
    const approval = decision.approvalId ? `, approval=${decision.approvalId}` : "";
    const approver = decision.approvedBy ? `, approvedBy=${decision.approvedBy}` : "";
    console.log(
      `Risk: ${decision.risk} (${decision.allowed ? "allowed" : "blocked"}${approval}${approver}) - ${decision.reason}`
    );
  }
  if (result.error) console.log(`Error: ${result.error}`);
  if (result.diagnosis) {
    console.log(`Diagnosis: [${result.diagnosis.category}] ${result.diagnosis.summary}`);
  }
  if (result.events && result.events.length > 0) {
    const counts: Record<string, number> = {};
    for (const event of result.events) counts[event.type] = (counts[event.type] ?? 0) + 1;
    const detail = Object.entries(counts).map(([type, count]) => `${type}=${count}`).join(", ");
    console.log(`Events: ${result.events.length} (${detail})`);
  }
  console.log("Steps:");
  for (const step of result.steps) {
    const attempts = step.attempts && step.attempts > 1 ? ` (attempts: ${step.attempts})` : "";
    console.log(`  - [${step.status}] ${step.stepId}${attempts}${step.message ? `: ${step.message}` : ""}`);
  }
  console.log("Assertions:");
  for (const assertion of result.assertions) {
    console.log(`  - [${assertion.status}] ${assertion.assertion.type}: ${assertion.message}`);
  }
  if (result.evidence.length > 0) {
    console.log("Evidence:");
    for (const item of result.evidence) {
      console.log(`  - [${item.kind}] ${item.path ?? item.id}`);
    }
  }
}

main(process.argv.slice(2)).catch((cause) => {
  console.error(cause instanceof Error ? cause.message : String(cause));
  process.exitCode = 1;
});
