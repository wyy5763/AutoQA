import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  RealAuditDataMissingError,
  loadRealAuditBaselineFile,
  renderCoverageGapHtml,
  renderCoverageGapMarkdown,
  renderRealProjectAuditMarkdown,
  resolveRealAuditReportDir,
  runRealProjectAudit
} from "../src/coverage/index.js";
import { createRunLayout } from "../src/reporting/run-layout.js";

/**
 * Real-project coverage audit entry point (P5.3.2).
 * Usage:
 *   npm run audit:p531
 *   npm run audit:p531 -- <path/to/tester-bak/reports/习思三期> [--baseline <file>]
 * Data directory resolution: CLI arg > AUTOQA_TESTER_BAK_REPORT > AUTOQA_REAL_AUDIT_REPORT
 * > ../tester-bak/reports/习思三期. Missing data exits with code 2 (NOT executed).
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let reportDirArg: string | undefined;
  let baselinePath: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--baseline") {
      baselinePath = args[index + 1];
      index += 1;
    } else if (arg !== undefined && !arg.startsWith("--")) {
      reportDirArg = arg;
    }
  }
  const reportDir = resolveRealAuditReportDir({ reportDir: reportDirArg });
  const options: Parameters<typeof runRealProjectAudit>[0] = { reportDir };
  if (baselinePath !== undefined) {
    options.baseline = await loadRealAuditBaselineFile(path.resolve(process.cwd(), baselinePath));
  }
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
  const outDir = createRunLayout({ name: "p531-real-audit" }).runRoot;
  await mkdir(outDir, { recursive: true });
  const jsonPath = path.join(outDir, "audit.json");
  const mdPath = path.join(outDir, "audit.md");
  await writeFile(jsonPath, `${JSON.stringify(result.report, null, 2)}\n`, "utf8");
  await writeFile(mdPath, `${renderRealProjectAuditMarkdown(result.report)}\n`, "utf8");
  const coverageDir = path.join(outDir, "coverage");
  await mkdir(coverageDir, { recursive: true });
  await writeFile(
    path.join(coverageDir, "trusted-coverage-gap.json"),
    `${JSON.stringify(result.trustedCoverage, null, 2)}\n`,
    "utf8"
  );
  await writeFile(
    path.join(coverageDir, "trusted-coverage-gap.md"),
    renderCoverageGapMarkdown(result.trustedCoverage),
    "utf8"
  );
  await writeFile(
    path.join(coverageDir, "trusted-coverage-gap.html"),
    renderCoverageGapHtml(result.trustedCoverage),
    "utf8"
  );
  await writeFile(
    path.join(coverageDir, "raw-coverage-gap.json"),
    `${JSON.stringify(result.rawCoverage, null, 2)}\n`,
    "utf8"
  );
  await writeFile(
    path.join(coverageDir, "raw-coverage-gap.md"),
    renderCoverageGapMarkdown(result.rawCoverage),
    "utf8"
  );
  await writeFile(
    path.join(coverageDir, "raw-coverage-gap.html"),
    renderCoverageGapHtml(result.rawCoverage),
    "utf8"
  );
  console.log(`Audit JSON: ${jsonPath}`);
  console.log(`Audit Markdown: ${mdPath}`);
  console.log(`Trusted coverage: ${path.join(coverageDir, "trusted-coverage-gap.json")}`);
  console.log(`Raw coverage: ${path.join(coverageDir, "raw-coverage-gap.json")}`);
  const report = result.report;
  console.log(
    `Trusted (conservative): mappingCoverage=${report.trustedStats.summary.mappingCoverage}% executionCoverage=${report.trustedStats.summary.executionCoverage}% featurePassCoverage=${report.trustedStats.summary.featurePassCoverage}% conclusion=${report.trustedStats.conclusion.label}(${report.trustedStats.conclusion.status})`
  );
  console.log(
    `Raw (text-similarity + legacy opt-in): mappingCoverage=${report.rawStats.summary.mappingCoverage}% executionCoverage=${report.rawStats.summary.executionCoverage}% featurePassCoverage=${report.rawStats.summary.featurePassCoverage}% caseExecutionCoverage=${report.rawStats.summary.caseExecutionCoverage}% executedCasePassRate=${report.rawStats.summary.executedCasePassRate}% conclusion=${report.rawStats.conclusion.label}(${report.rawStats.conclusion.status})`
  );
  if (report.baselineComparison !== null) {
    console.log(
      `Baseline: ${report.baselineComparison.matchesAll ? "all metrics match" : `${report.baselineComparison.differences.length} difference(s)`}`
    );
  }
  console.log(`Acceptance: ${report.acceptance.passed ? "passed" : `FAILED (${report.acceptance.failures.join("; ")})`}`);
  for (const warning of report.acceptance.warnings) console.log(`Warning: ${warning}`);
  if (!report.acceptance.passed) process.exitCode = 1;
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.stack ?? cause.message : String(cause));
  process.exitCode = 1;
});
