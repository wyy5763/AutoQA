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

const USAGE = `AutoQA 2.0 CLI

Usage:
  autoqa doctor
  autoqa validate <case.json> [--json]
  autoqa run <case.json> [options]
  autoqa report <run-dir|result.json> [options]
  autoqa explore <start-url> [options]
  autoqa --help

Commands:
  doctor    Inspect the installed Ego Lite runtime and API guide version
  validate  Validate a test case JSON file against Test DSL v0.3
  run       Execute a JSON test case against the real Ego browser
  report    Render a self-contained HTML report from a persisted run
  explore   Explore a real site into a persisted feature map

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
