#!/usr/bin/env node
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { runCase, createBlockedResult, evaluateCasePreconditions, type CasePreflightOptions } from "../core/runner.js";
import { TestCaseValidationError, validateTestCase } from "../core/schema.js";
import type { RiskApproval } from "../policies/risk-policy.js";
import type { TestResult } from "../core/types.js";
import { EgoLiveRuntime } from "../ego/live-adapter.js";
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
  generateSupplementalCases,
  loadAliasConfigFile,
  loadCasesFromPaths,
  loadCoverageGapFile,
  loadCoveragePolicyFile,
  loadExecutionRecordsFile,
  loadExecutionRecordsFromRunsDir,
  loadFeatureMapFile,
  loadMappingsFile,
  loadRequirementsFile,
  loadSemanticSuggestionsFile,
  renderCoverageGapHtml,
  renderCoverageGapMarkdown,
  renderSupplementalCasesMarkdown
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
  FeatureMapInput,
  SupplementOptions,
  TestExecutionRecord
} from "../coverage/index.js";

const USAGE = `AutoQA 2.0 CLI

Usage:
  autoqa doctor
  autoqa validate <case.json> [--json]
  autoqa run <case.json> [options]
  autoqa report <run-dir|result.json> [options]
  autoqa explore <start-url> [options]
  autoqa coverage [options]
  autoqa supplement [options]
  autoqa --help

Commands:
  doctor    Inspect the installed Ego Lite runtime and API guide version
  validate  Validate a test case JSON file against Test DSL v0.3
  run       Execute a JSON test case against the real Ego browser
  report    Render a self-contained HTML report from a persisted run
  explore   Explore a real site into a persisted feature map
  coverage  Analyze requirement/page/case coverage gaps from a feature map
  supplement Generate candidate supplemental test cases for coverage gaps

Run options:
  --base-url <url>         Base URL for relative goto steps
  --evidence-dir <dir>     Evidence output directory (screenshots/snapshots)
  --mask-selector <css>    Extra sensitive CSS selector to mask in screenshots (repeatable)
  --results-dir <dir>      Run result store directory (default artifacts/runs)
  --batch-id <id>          Batch identifier stored in result/history summaries
  --run-id <id>            Explicit run identifier (default generated)
  --allow-caution          Allow risk=caution cases (requires --approval-id)
  --allow-destructive      Allow risk=destructive cases (requires --approval-id)
  --approval-id <id>       Approval identifier recorded in the result audit trail
  --approved-by <name>     Optional approver recorded with the approval id
  --no-monitor             Disable CDP network/console event monitoring
  --json                   Print the full test result JSON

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
    case "explore":
      await exploreCommand(rest);
      return;
    case "coverage":
      await coverageCommand(rest);
      return;
    case "supplement":
      await supplementCommand(rest);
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
      "allow-caution": { type: "boolean" },
      "allow-destructive": { type: "boolean" },
      "approval-id": { type: "string" },
      "approved-by": { type: "string" },
      "no-monitor": { type: "boolean" },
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
  const filePath = path.resolve(process.cwd(), file);
  const raw: unknown = JSON.parse(await readFile(filePath, "utf8"));
  const testCase = validateTestCase(raw, filePath);
  const runId = parsed.values["run-id"] ?? createRunId(testCase.id);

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
    if (parsed.values.json) {
      console.log(JSON.stringify(blocked, null, 2));
    } else {
      printResult(blocked);
      printSavedRun(saved);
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
    }
    if (parsed.values["mask-selector"] !== undefined) {
      options.maskSelectors = parsed.values["mask-selector"];
    }
    if (parsed.values["no-monitor"]) options.monitor = false;
    const result = await runCase(testCase, options);
    const saved = await store.save(result, saveOptions);
    if (parsed.values.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printResult(result);
      printSavedRun(saved);
    }
    process.exitCode = result.status === "passed" ? 0 : 1;
  } finally {
    await runtime.close();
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

async function loadCoverageContext(
  inputs: CoverageInputs
): Promise<{ report: CoverageReport; warnings: string[] }> {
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
  return { report, warnings };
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
