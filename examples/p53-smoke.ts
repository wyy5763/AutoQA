import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runCase } from "../src/core/runner.js";
import type { TestCase } from "../src/core/types.js";
import { EgoLiveRuntime } from "../src/ego/live-adapter.js";
import { inspectEgoRuntime } from "../src/ego/runtime-info.js";
import { exploreSite } from "../src/explorer/explorer.js";
import { FileResultStore } from "../src/storage/run-store.js";
import {
  analyzeCoverageGap,
  listExecutionRecords,
  loadExecutionRecordsFromRunsDir,
  recordFromTestResult,
  renderCoverageGapHtml,
  renderCoverageGapMarkdown,
  saveExecutionRecords
} from "../src/coverage/index.js";
import type {
  CoverageCase,
  CoverageRequirement,
  FeatureMapInput
} from "../src/coverage/index.js";
import { startExplorerFixtureServer } from "./explorer-site/serve.js";
import { createRunLayout } from "../src/reporting/run-layout.js";

/**
 * P5.3 acceptance smoke:
 * explore the fixture site with real Ego, execute a real test case, persist
 * the run through FileResultStore and the unified execution-record store,
 * then produce trusted coverage JSON/Markdown/HTML reports with the five
 * trusted metrics.
 */
async function main(): Promise<void> {
  const info = await inspectEgoRuntime();
  console.log(`Ego: ${info.installed ? `ego-browser ${info.version ?? "unknown"}` : "not installed"}`);
  const fixture = await startExplorerFixtureServer();
  const runtime = await EgoLiveRuntime.create({ runtimeVersion: info.version ?? "unknown" });
  const outDir = createRunLayout({ name: "p53-smoke" }).runRoot;
  let exitCode = 0;
  try {
    await mkdir(outDir, { recursive: true });
    const featureMapPath = path.join(outDir, "feature-map.json");
    const explored = await exploreSite({
      runtime,
      startUrl: `${fixture.baseUrl}/features.html`,
      project: "p53-smoke",
      maxPages: 3,
      maxDepth: 1,
      sameOriginOnly: true,
      collectApi: true,
      expandMenus: true,
      waitMs: 300,
      timeoutMs: 15_000,
      outPath: featureMapPath,
      snapshotDir: path.join(outDir, "snapshots")
    });
    const map = explored.featureMap;
    console.log(`Feature map: ${explored.outPath}`);
    console.log(`Pages: ${map.pages.length}, Features: ${map.features.length}`);
    if (map.pages.length === 0 || map.features.length === 0) {
      throw new Error("explore collected no pages or features");
    }

    const testCase: TestCase = {
      id: "TC-P53-001",
      title: "功能特性页面查看价格入口冒烟",
      project: "p53-smoke",
      environment: "local-fixture",
      priority: "P1",
      risk: "safe",
      steps: [
        { id: "S1", action: "goto", value: "/features.html" },
        { id: "S2", action: "wait", target: "功能特性", timeoutMs: 5_000 },
        { id: "S3", action: "click", target: "css=button", timeoutMs: 5_000 },
        { id: "S4", action: "wait", target: "查看价格", timeoutMs: 5_000 }
      ],
      assertions: [
        { type: "text", expected: "功能特性", mode: "contains" },
        { type: "text", expected: "查看价格", mode: "contains" }
      ]
    };
    const evidenceDir = path.join(outDir, "evidence");
    await mkdir(evidenceDir, { recursive: true });
    const result = await runCase(testCase, { runtime, baseUrl: fixture.baseUrl, evidenceDir });
    console.log(`\nExecuted ${result.caseId}: ${result.status} (${result.durationMs}ms)`);
    for (const step of result.steps) {
      console.log(`  - [${step.status}] ${step.stepId}${step.message ? `: ${step.message}` : ""}`);
    }
    if (result.status !== "passed") {
      throw new Error(`smoke case failed: ${result.error ?? result.status}`);
    }

    const runsDir = path.join(outDir, "runs");
    const saved = await new FileResultStore(runsDir).save(result, { batchId: "p53-smoke" });
    console.log(`\nSaved run: ${saved.resultPath} (runId=${saved.runId})`);

    const executionRecord = recordFromTestResult(result, {
      runId: saved.runId,
      batchId: "p53-smoke",
      project: "p53-smoke",
      title: testCase.title,
      featureIds: [],
      source: "autoqa"
    });
    if (saved.eventsPath !== undefined) executionRecord.evidence.push({
      type: "log",
      uri: saved.eventsPath,
      description: "normalized test events"
    });
    const executionStoreDir = path.join(outDir, "execution-records");
    const savedRecords = await saveExecutionRecords([executionRecord], executionStoreDir);
    const storedRecords = await listExecutionRecords(executionStoreDir, { caseId: testCase.id });
    const runsDirLoaded = await loadExecutionRecordsFromRunsDir(runsDir);
    const currentRecords = storedRecords.filter((record) => record.runId === saved.runId);
    const runsDirCurrent = runsDirLoaded.records.filter((record) => record.runId === saved.runId);
    console.log(
      `Execution records: stored=${savedRecords.saved.length}, queried=${storedRecords.length} (current=${currentRecords.length}), fromRunsDir=${runsDirLoaded.records.length} (current=${runsDirCurrent.length})`
    );
    if (currentRecords.length !== 1 || runsDirCurrent.length !== 1) {
      throw new Error("execution record store did not persist or reload the run");
    }

    const target =
      map.features.find(
        (feature) => feature.type === "button" && feature.label.includes("查看价格")
      ) ??
      map.features.find((feature) => feature.type === "button") ??
      map.features[0];
    if (!target) throw new Error("no feature available for coverage mapping");
    const coverageMap: FeatureMapInput = {
      project: "p53-smoke",
      env: fixture.baseUrl,
      features: map.features.map((feature) => ({
        id: feature.id,
        label: feature.label,
        type: feature.type,
        route: feature.route ?? "",
        selector: feature.selector ?? "",
        href: feature.href ?? "",
        method: feature.method ?? null,
        source: feature.source,
        featureKey: feature.featureKey,
        ...(feature.id === target.id ? { requirementId: "R1" } : {})
      }))
    };
    const requirements: CoverageRequirement[] = [
      {
        id: "R1",
        title: "功能特性页面查看价格按钮",
        source: "P5.3 smoke",
        cases: [testCase.id]
      }
    ];
    const cases: CoverageCase[] = [
      {
        id: testCase.id,
        title: testCase.title,
        priority: "P1",
        req: "R1",
        stepTexts: testCase.steps.map((step) => `${step.id} ${step.action} ${String(step.target ?? step.value ?? "")}`),
        assertionTexts: testCase.assertions.map((assertion) => `${assertion.type} ${"expected" in assertion ? assertion.expected : ""}`)
      }
    ];
    const requirementsPath = path.join(outDir, "requirements.json");
    const mappingsPath = path.join(outDir, "mappings.json");
    await writeFile(
      requirementsPath,
      JSON.stringify({ project: "p53-smoke", env: fixture.baseUrl, requirements, cases }, null, 2),
      "utf8"
    );
    await writeFile(
      mappingsPath,
      JSON.stringify(
        [
          {
            featureId: target.id,
            caseId: testCase.id,
            mappingType: "manual",
            mappingConfidence: 0.95,
            source: "user",
            reviewStatus: "confirmed",
            confirmedBy: "p53-smoke",
            confirmedAt: new Date().toISOString(),
            reason: "真实执行用例覆盖功能特性页面查看价格按钮",
            mappingEvidence: [
              {
                type: "manual",
                description: `真实 Ego 用例 ${testCase.id} 覆盖探索功能 ${target.id}「${target.label}」`,
                source: "smoke"
              }
            ]
          }
        ],
        null,
        2
      ),
      "utf8"
    );

    const report = analyzeCoverageGap({
      featureMap: coverageMap,
      requirements,
      cases,
      options: {
        featureMapPath,
        requirementsPath,
        mappingPath: mappingsPath,
        mappings: [
          {
            featureId: target.id,
            caseId: testCase.id,
            mappingType: "manual",
            mappingConfidence: 0.95,
            source: "user",
            reviewStatus: "confirmed",
            confirmedBy: "p53-smoke",
            reason: "真实执行用例覆盖功能特性页面查看价格按钮"
          }
        ],
        executionRecords: currentRecords,
        executionRecordPaths: savedRecords.saved.map((item) => item.recordPath),
        runsDir,
        project: "p53-smoke",
        env: fixture.baseUrl
      }
    });
    const jsonPath = path.join(outDir, "coverage-gap.json");
    const mdPath = path.join(outDir, "coverage-gap.md");
    const htmlPath = path.join(outDir, "coverage-gap.html");
    await writeFile(jsonPath, JSON.stringify(report, null, 2), "utf8");
    await writeFile(mdPath, renderCoverageGapMarkdown(report), "utf8");
    await writeFile(htmlPath, renderCoverageGapHtml(report), "utf8");

    const summary = report.summary;
    console.log("\nTrusted metrics:");
    console.log(
      `  mappingCoverage=${summary.mappingCoverage}% (${summary.totals.mappedFeatures}/${summary.totals.totalFeatures}) · executionCoverage=${summary.executionCoverage}% (${summary.totals.executedFeatures}/${summary.totals.totalFeatures}) · featurePassCoverage=${summary.featurePassCoverage}% (${summary.totals.passedFeatures}/${summary.totals.totalFeatures})`
    );
    console.log(
      `  executedCasePassRate=${summary.executedCasePassRate}% (${summary.totals.passedCases}/${summary.totals.executedCases}) · caseExecutionCoverage=${summary.caseExecutionCoverage}% (${summary.totals.executedCases}/${summary.totals.totalCases})`
    );
    console.log(
      `Mappings: total=${report.mappingSummary.total} confirmed=${report.mappingSummary.confirmed} pending=${report.mappingSummary.pending} rejected=${report.mappingSummary.rejected} · Formal stats eligible=${report.formalStats.eligible}`
    );
    console.log(
      `Execution records: total=${report.executionDataSummary.totalRecords} trusted=${report.executionDataSummary.trustedRecords} untrusted=${report.executionDataSummary.untrustedRecords} legacyCases=${report.executionDataSummary.legacyCases}`
    );
    const targetFeature = report.features.find((feature) => feature.id === target.id);
    console.log(
      `Target ${target.id} ${target.label}: status=${targetFeature?.status} trustedMapped=${targetFeature?.trust.mapped} trustedPassed=${targetFeature?.trust.passed} executionStatus=${targetFeature?.trust.executionStatus}`
    );
    const targetCase = report.caseExecutions.find((item) => item.id === testCase.id);
    console.log(
      `Case ${testCase.id}: status=${targetCase?.status} trusted=${targetCase?.trusted} source=${targetCase?.source} runId=${targetCase?.runId}`
    );
    console.log(`Coverage JSON: ${jsonPath}`);
    console.log(`Coverage Markdown: ${mdPath}`);
    console.log(`Coverage HTML: ${htmlPath}`);

    if (!report.formalStats.eligible) {
      console.error("formal stats are blocked by integrity errors");
      exitCode = 1;
    }
    if (!targetFeature?.trust.mapped || !targetFeature.trust.passed) {
      console.error("target feature was not trusted as mapped and passed");
      exitCode = 1;
    }
    if (summary.totals.executedFeatures < 1 || summary.totals.passedFeatures < 1) {
      console.error("trusted execution coverage produced no executed/passed features");
      exitCode = 1;
    }
  } finally {
    await runtime.close();
    await fixture.close();
  }
  process.exitCode = exitCode;
}

main().catch((cause) => {
  console.error(cause instanceof Error ? cause.stack ?? cause.message : String(cause));
  process.exitCode = 1;
});
