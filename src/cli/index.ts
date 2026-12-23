#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { runCase } from "../core/runner.js";
import type { AssertionSpec, TestCase, TestResult, TestStep } from "../core/types.js";
import { EgoLiveRuntime } from "../ego/live-adapter.js";
import { inspectEgoRuntime } from "../ego/runtime-info.js";
import { exploreSite } from "../explorer/explorer.js";
import type { ExploreOptions, ExploreResult } from "../explorer/types.js";

const USAGE = `AutoQA 2.0 CLI

Usage:
  autoqa doctor
  autoqa run <case.json> [--base-url <url>] [--evidence-dir <dir>] [--json]
  autoqa explore <start-url> [options]
  autoqa --help

Commands:
  doctor   Inspect the installed Ego Lite runtime and API guide version
  run      Execute a JSON test case against the real Ego browser
  explore  Explore a real site into a persisted feature map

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
    case "run":
      await runCommand(rest);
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

async function runCommand(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "base-url": { type: "string" },
      "evidence-dir": { type: "string" },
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
  const filePath = path.resolve(process.cwd(), file);
  const raw: unknown = JSON.parse(await readFile(filePath, "utf8"));
  const testCase = validateTestCase(raw, filePath);

  const runtime = await EgoLiveRuntime.create();
  try {
    const options: Parameters<typeof runCase>[1] = { runtime };
    if (parsed.values["base-url"] !== undefined) options.baseUrl = parsed.values["base-url"];
    if (parsed.values["evidence-dir"] !== undefined) {
      options.evidenceDir = path.resolve(process.cwd(), parsed.values["evidence-dir"]);
    }
    const result = await runCase(testCase, options);
    if (parsed.values.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printResult(result);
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

export function validateTestCase(raw: unknown, source: string): TestCase {
  if (!raw || typeof raw !== "object") {
    throw new Error(`Invalid test case in ${source}: expected a JSON object`);
  }
  const value = raw as Record<string, unknown>;
  for (const field of ["id", "title", "project", "environment"] as const) {
    if (typeof value[field] !== "string" || !value[field]) {
      throw new Error(`Invalid test case in ${source}: "${field}" must be a non-empty string`);
    }
  }
  if (!["P0", "P1", "P2", "P3"].includes(String(value.priority))) {
    throw new Error(`Invalid test case in ${source}: "priority" must be P0/P1/P2/P3`);
  }
  if (!["safe", "caution", "destructive"].includes(String(value.risk))) {
    throw new Error(`Invalid test case in ${source}: "risk" must be safe/caution/destructive`);
  }
  if (!Array.isArray(value.steps) || value.steps.length === 0) {
    throw new Error(`Invalid test case in ${source}: "steps" must be a non-empty array`);
  }
  if (!Array.isArray(value.assertions) || value.assertions.length === 0) {
    throw new Error(`Invalid test case in ${source}: "assertions" must be a non-empty array`);
  }
  for (const step of value.steps as TestStep[]) {
    if (!step || typeof step !== "object" || typeof step.id !== "string" || typeof step.action !== "string") {
      throw new Error(`Invalid test case in ${source}: every step needs string "id" and "action"`);
    }
  }
  for (const assertion of value.assertions as AssertionSpec[]) {
    if (!assertion || typeof assertion !== "object" || typeof assertion.type !== "string") {
      throw new Error(`Invalid test case in ${source}: every assertion needs a string "type"`);
    }
  }
  return raw as TestCase;
}

function printResult(result: TestResult): void {
  console.log(`Case: ${result.caseId} ${result.title}`);
  console.log(`Status: ${result.status}`);
  console.log(`Duration: ${result.durationMs}ms`);
  if (result.error) console.log(`Error: ${result.error}`);
  console.log("Steps:");
  for (const step of result.steps) {
    console.log(`  - [${step.status}] ${step.stepId}${step.message ? `: ${step.message}` : ""}`);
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
