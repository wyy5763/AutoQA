import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  analyzeCoverageGap,
  isGeneralizedLabel,
  loadFeatureMapFile,
  loadRequirementsFile
} from "../src/coverage/index.js";

const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const REAL_REPORT_DIR =
  process.env.AUTOQA_TESTER_BAK_REPORT ??
  path.resolve(PROJECT_ROOT, "..", "tester-bak", "reports", "习思三期");
const FEATURE_MAP_PATH = path.join(REAL_REPORT_DIR, "page-baseline.json");
const MATRIX_PATH = path.join(REAL_REPORT_DIR, "test-matrix.json");
const LEGACY_REPORT_PATH = path.join(REAL_REPORT_DIR, "coverage-gap.json");
const MISSING =
  !existsSync(FEATURE_MAP_PATH) || !existsSync(MATRIX_PATH)
    ? `tester-bak 习思三期 report data not found under ${REAL_REPORT_DIR}`
    : false;

/**
 * Real-project acceptance audit (P5.3.1): verifies that historical tester-bak
 * matrix cases/requirements migrate cleanly, that conservative defaults trust
 * nothing implicitly, and that legacy opt-in text mappings never trust
 * generalized labels.
 */
test(
  "real tester-bak project data (习思三期) migrates with accurate trusted associations",
  { skip: MISSING },
  async () => {
    const featureMap = await loadFeatureMapFile(FEATURE_MAP_PATH);
    const loaded = await loadRequirementsFile(MATRIX_PATH);
    assert.equal(loaded.requirements.length, 34);
    assert.equal(loaded.cases.length, 287);
    const input = {
      featureMap,
      requirements: loaded.requirements,
      cases: loaded.cases
    };

    const conservative = analyzeCoverageGap(input);
    assert.equal(conservative.project, "习思三期");
    assert.equal(conservative.summary.consideredFeatures, 140);
    assert.equal(conservative.summary.totals.totalFeatures, 140);
    assert.equal(conservative.integrity.valid, true);
    assert.equal(conservative.integrity.issueCount, 0);
    assert.equal(conservative.formalStats.eligible, true);
    assert.equal(conservative.mappingSummary.total, 1715);
    assert.equal(conservative.mappingSummary.confirmed, 0);
    assert.equal(conservative.mappingSummary.pending, 1715);
    assert.equal(conservative.summary.mappingCoverage, 0);
    assert.equal(conservative.summary.executionCoverage, 0);
    assert.equal(conservative.summary.featurePassCoverage, 0);
    assert.equal(conservative.summary.caseExecutionCoverage, 0);
    assert.equal(conservative.executionDataSummary.legacyCases, 217);
    assert.equal(conservative.executionDataSummary.legacyTrustedCases, 0);
    assert.equal(conservative.features.every((feature) => feature.trust.mapped === false), true);
    assert.equal(conservative.requirements.every((item) => item.withoutCases === false), true);

    const statusFeatures = conservative.features.filter((item) => item.label === "状态");
    assert.equal(statusFeatures.length, 2);
    for (const feature of statusFeatures) {
      assert.equal(isGeneralizedLabel(feature.label), true);
      assert.equal(feature.status, "AMBIGUOUS");
      assert.equal(feature.trust.mapped, false);
      assert.equal(feature.trust.pendingReview, true);
      assert.ok(feature.mappings.length > 0);
      assert.equal(
        feature.mappings.every(
          (mapping) =>
            mapping.reviewStatus === "pending" &&
            mapping.mappingEvidence.every((evidence) => evidence.type === "generalized-label")
        ),
        true
      );
    }
    const numericFeature = conservative.features.find((item) => item.id === "PF-002");
    assert.equal(numericFeature?.label, "1");
    assert.equal(isGeneralizedLabel(numericFeature?.label ?? ""), true);
    assert.equal(numericFeature?.trust.mapped, false);
    assert.ok(
      ["GAP", "AMBIGUOUS", "REQUIREMENT_WITHOUT_CASE"].includes(numericFeature?.status ?? ""),
      "generic numeric feature must not be counted as covered"
    );

    const compat = analyzeCoverageGap({
      ...input,
      options: { trustPolicy: { allowTextSimilarity: true, allowLegacyExecutions: true } }
    });
    assert.equal(compat.integrity.valid, true);
    assert.equal(compat.integrity.issueCount, 0);
    assert.equal(compat.formalStats.eligible, true);
    assert.equal(compat.summary.mappingCoverage, 61.4);
    assert.equal(compat.summary.executionCoverage, 61.4);
    assert.equal(compat.summary.featurePassCoverage, 21.4);
    assert.equal(compat.summary.executedCasePassRate, 94.9);
    assert.equal(compat.summary.caseExecutionCoverage, 75.6);
    assert.equal(compat.summary.totals.mappedFeatures, 86);
    assert.equal(compat.summary.totals.mappedCases, 158);
    assert.equal(compat.summary.totals.executedCases, 217);
    assert.equal(compat.summary.totals.passedCases, 206);
    assert.equal(compat.summary.totals.failedCases, 9);
    assert.equal(compat.summary.totals.unknownCases, 2);
    assert.equal(compat.mappingSummary.total, 1715);
    assert.equal(compat.mappingSummary.confirmed, 1171);
    assert.equal(compat.mappingSummary.pending, 544);
    assert.deepEqual(compat.mappingSummary.byType, { "text-similarity": 1715 });
    assert.equal(compat.executionDataSummary.legacyCases, 217);
    assert.equal(compat.executionDataSummary.legacyTrustedCases, 217);
    assert.equal(compat.executionDataSummary.totalRecords, 0);

    const confirmedMappings = compat.mappings.filter(
      (mapping) => mapping.reviewStatus === "confirmed"
    );
    assert.equal(confirmedMappings.length, 1171);
    assert.equal(
      confirmedMappings.every(
        (mapping) =>
          mapping.mappingConfidence >= 0.72 &&
          mapping.mappingEvidence.every((evidence) => evidence.type !== "generalized-label")
      ),
      true
    );
    assert.equal(
      confirmedMappings.some(
        (mapping) =>
          mapping.featureId === "PF-100" ||
          mapping.featureId === "PF-131" ||
          mapping.featureId === "PF-096" ||
          mapping.featureId === "PF-099"
      ),
      false,
      "generic column labels must never produce confirmed mappings"
    );
    const compatibleStatusFeatures = compat.features.filter((item) => item.label === "状态");
    assert.equal(
      compatibleStatusFeatures.every(
        (feature) => feature.status === "AMBIGUOUS" && feature.trust.mapped === false
      ),
      true
    );
    const mayMapping = confirmedMappings.find(
      (mapping) => mapping.featureId === "PF-008" && mapping.caseId === "TC-MAY-01"
    );
    assert.equal(mayMapping?.mappingType, "text-similarity");
    assert.equal(mayMapping?.mappingConfidence, 0.763);

    assert.equal(
      compat.requirements.every((item) => item.caseCount > 0 && !item.withoutCases),
      true
    );
    assert.equal(
      compat.requirements.every((item) => item.linkedCases.length > 0),
      true
    );
    const legacyCases = compat.caseExecutions.filter((item) => item.legacyExecuted);
    assert.equal(legacyCases.length, 217);
    assert.equal(legacyCases.filter((item) => item.legacyOutcome === "passed").length, 206);
    assert.equal(legacyCases.filter((item) => item.legacyOutcome === "failed").length, 9);
    assert.equal(legacyCases.filter((item) => item.legacyOutcome === "unknown").length, 2);

    if (existsSync(LEGACY_REPORT_PATH)) {
      const legacyReport = JSON.parse(readFileSync(LEGACY_REPORT_PATH, "utf8")) as {
        summary: { covered: number; ambiguous: number };
      };
      assert.equal(legacyReport.summary.covered, 112);
      assert.equal(legacyReport.summary.ambiguous, 4);
      assert.equal(legacyReport.summary.covered > compat.summary.covered, true);
      assert.equal(legacyReport.summary.ambiguous < compat.summary.ambiguous, true);
    }
  }
);
