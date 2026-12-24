import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { exploreSite } from "../src/explorer/explorer.js";
import {
  analyzeCoverageGap,
  generateSupplementalCases,
  renderCoverageGapMarkdown,
  renderSupplementalCasesMarkdown
} from "../src/coverage/index.js";
import type { CoverageCase, CoverageRequirement } from "../src/coverage/index.js";
import { startExplorerFixtureServer } from "./explorer-site/serve.js";
import { createRunLayout } from "../src/reporting/run-layout.js";

/**
 * P5 acceptance smoke:
 * explore the fixture site with real Ego into a feature map, analyze
 * requirement/page/case coverage gaps, generate dry-run supplemental
 * candidates and persist JSON + Markdown outputs.
 */
async function main(): Promise<void> {
  const info = await inspectEgoRuntime();
  console.log(`Ego: ${info.installed ? `ego-browser ${info.version ?? "unknown"}` : "not installed"}`);
  const fixture = await startExplorerFixtureServer();
  const runtime = await EgoLiveRuntime.create({ runtimeVersion: info.version ?? "unknown" });
  const outDir = createRunLayout({ name: "p5-smoke" }).runRoot;
  try {
    await mkdir(outDir, { recursive: true });
    const featureMapPath = path.join(outDir, "feature-map.json");
    const explored = await exploreSite({
      runtime,
      startUrl: `${fixture.baseUrl}/index.html`,
      project: "explorer-demo",
      maxPages: 10,
      maxDepth: 1,
      sameOriginOnly: true,
      collectApi: true,
      expandMenus: true,
      waitMs: 400,
      timeoutMs: 15_000,
      outPath: featureMapPath,
      snapshotDir: path.join(outDir, "snapshots")
    });
    const map = explored.featureMap;
    console.log(`Feature map: ${explored.outPath}`);
    console.log(`Pages: ${map.pages.length}, Features: ${map.features.length}`);

    const requirementsPath = path.join(outDir, "requirements.json");
    const requirements: CoverageRequirement[] = [
      { id: "R1", title: "功能特性页面浏览", source: "PRD §1", cases: ["TC-001"] },
      { id: "R2", title: "导出报表", source: "PRD §2", cases: [] },
      { id: "R3", title: "数据刷新", source: "PRD §3", cases: [] }
    ];
    const cases: CoverageCase[] = [
      {
        id: "TC-001",
        title: "功能特性页面浏览",
        priority: "P0",
        req: "R1",
        executions: [{ round: "第1轮", date: "2026-12-02", result: "PASS" }],
        lastResult: "PASS"
      }
    ];
    await writeFile(
      requirementsPath,
      JSON.stringify({ project: "explorer-demo", env: fixture.baseUrl, requirements, cases }, null, 2),
      "utf8"
    );

    const report = analyzeCoverageGap({
      featureMap: map,
      requirements,
      cases,
      options: {
        featureMapPath: featureMapPath,
        requirementsPath,
        project: "explorer-demo",
        env: fixture.baseUrl
      }
    });
    const gapPath = path.join(outDir, "coverage-gap.json");
    const gapMdPath = path.join(outDir, "coverage-gap.md");
    await writeFile(gapPath, JSON.stringify(report, null, 2), "utf8");
    await writeFile(gapMdPath, renderCoverageGapMarkdown(report), "utf8");

    const summary = report.summary;
    console.log(
      `Coverage: considered=${summary.consideredFeatures}/${summary.totalBaselineFeatures} covered=${summary.covered} mapped=${summary.mapped} ambiguous=${summary.ambiguous} gaps=${summary.gaps}`
    );
    console.log(
      `Mapping coverage: ${summary.mappingRate}% (strict ${summary.strictMappingRate}%) · Execution coverage: ${summary.executionRate}% (executed=${summary.executedFeatures}, notExecuted=${summary.notExecutedFeatures}) · Pass coverage: ${summary.passRate}% (passed=${summary.passedFeatures}, failed=${summary.failedFeatures})`
    );
    console.log(
      `Integrity: ${report.integrity.valid ? "valid" : `${report.integrity.issueCount} issue(s)`} · Semantic review pending: ${report.semantic.reviewQueue.length}`
    );
    console.log(
      `Policy: executionStrategy=${report.policy.executionStrategy} · passStrategy=${report.policy.passStrategy} · executionDenominator=${report.policy.executionDenominator} · passDenominator=${report.policy.passDenominator}`
    );
    const summarizedFeature = report.features.find(
      (feature) => feature.executionSummary.linkedCases > 0
    );
    if (summarizedFeature) {
      const linked = summarizedFeature.executionSummary;
      console.log(
        `Feature ${summarizedFeature.id} ${summarizedFeature.label}: linkedCases=${linked.linkedCases} executed=${linked.executedCases} passed=${linked.passedCases} failed=${linked.failedCases} unknown=${linked.unknownCases} notExecuted=${linked.notExecutedCases}`
      );
    }
    console.log("Gaps:");
    for (const gap of report.gaps.slice(0, 10)) {
      console.log(`  - [${gap.id}] ${gap.label} (${gap.type}, ${gap.status})`);
    }

    const supplement = generateSupplementalCases(report, {
      prefix: "TC-SUP",
      sourceCoverage: gapPath,
      project: "explorer-demo"
    });
    const supplementPath = path.join(outDir, "supplemental-cases.json");
    const supplementMdPath = path.join(outDir, "supplemental-cases.md");
    await writeFile(supplementPath, JSON.stringify(supplement, null, 2), "utf8");
    await writeFile(supplementMdPath, renderSupplementalCasesMarkdown(supplement), "utf8");
    console.log(`Supplement candidates: ${supplement.cases.length} (dry-run)`);
    for (const candidate of supplement.cases.slice(0, 10)) {
      console.log(
        `  - [${candidate.id}] ${candidate.priority} ${candidate.risk}/${candidate.dslRisk}${candidate.requiresApproval ? " (needs approval)" : ""}: ${candidate.title}`
      );
    }
    console.log(`Coverage report: ${gapPath}`);
    console.log(`Coverage markdown: ${gapMdPath}`);
    console.log(`Candidate JSON: ${supplementPath}`);
    console.log(`Candidate markdown: ${supplementMdPath}`);

    const hasErrors = map.pages.some((page) => page.errors.length > 0);
    if (map.pages.length === 0 || map.features.length === 0 || hasErrors) {
      console.error("explore failed or collected no features");
      process.exitCode = 1;
    }
    if (summary.consideredFeatures === 0 || summary.gaps === 0) {
      console.error("coverage analysis produced no considered features or gaps");
      process.exitCode = 1;
    }
    if (supplement.cases.length === 0) {
      console.error("supplement generation produced no candidates");
      process.exitCode = 1;
    }
  } finally {
    await runtime.close();
    await fixture.close();
  }
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.stack ?? cause.message : String(cause));
  process.exitCode = 1;
});
