import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { mappingTypeLabel } from "./mapping.js";
import { normalizeFeatures } from "./matching.js";
import type {
  CoverageCaseExecutionDetail,
  CoverageReport,
  FeatureMapInput,
  NormalizedFeature
} from "./types.js";

export const MAPPING_RELATION_TYPES = [
  "requirement-feature",
  "case-requirement",
  "feature-case",
  "step-assertion-feature",
  "execution-case"
] as const;
export type MappingRelationType = (typeof MAPPING_RELATION_TYPES)[number];

export const MAPPING_SAMPLE_CATEGORIES = [
  "manual-confirmed",
  "auto-confirmed",
  "pending",
  "rejected",
  "unmapped",
  "ambiguous"
] as const;
export type MappingSampleCategory = (typeof MAPPING_SAMPLE_CATEGORIES)[number];

export const MAPPING_CONFIDENCE_BUCKETS = ["high", "medium", "low", "none"] as const;
export type MappingConfidenceBucket = (typeof MAPPING_CONFIDENCE_BUCKETS)[number];

export const CONFIDENCE_HIGH_THRESHOLD = 0.85;
export const CONFIDENCE_MEDIUM_THRESHOLD = 0.72;

export type MappingReviewStatus =
  | "confirmed"
  | "pending"
  | "rejected"
  | "unmapped"
  | "ambiguous";

export interface MappingSample {
  sampleId: string;
  relationType: MappingRelationType;
  sourceObjectId: string;
  sourceObjectType: "requirement" | "case" | "feature" | "execution" | "step-assertion";
  targetObjectId: string | null;
  targetObjectType: "requirement" | "case" | "feature" | null;
  candidateObjectIds: string[];
  mappingType: string;
  mappingTypeLabel: string;
  source: string;
  confidence: number | null;
  confidenceBucket: MappingConfidenceBucket;
  reviewStatus: MappingReviewStatus;
  category: MappingSampleCategory;
  manuallyConfirmed: boolean;
  evidence: string[];
  context: Record<string, string | number | boolean | null>;
}

export interface MappingSampleFilters {
  relationTypes?: MappingRelationType[];
  mappingTypes?: string[];
  categories?: MappingSampleCategory[];
  confidenceBuckets?: MappingConfidenceBucket[];
  minConfidence?: number;
  maxConfidence?: number;
}

export interface MappingSamplingOptions extends MappingSampleFilters {
  sampleSize?: number;
  seed?: string | number;
  stratify?: boolean;
  now?: () => Date;
}

export interface MappingSampleFile {
  schemaVersion: 1;
  generatedAt: string;
  project: string;
  seed: string;
  seedNumeric: number;
  requestedSampleSize: number;
  filters: MappingSampleFilters;
  totalPopulation: number;
  populationByRelationType: Record<string, number>;
  populationByCategory: Record<string, number>;
  populationByConfidenceBucket: Record<string, number>;
  samples: MappingSample[];
}

export const MAPPING_ANNOTATION_LABELS = ["correct", "incorrect", "unsure"] as const;
export type MappingAnnotationLabel = (typeof MAPPING_ANNOTATION_LABELS)[number];

export interface MappingAnnotationEntry {
  sampleId: string;
  label: MappingAnnotationLabel;
  note?: string;
  annotator?: string;
  annotatedAt: string;
  relationType?: string;
  sourceObjectId?: string;
  targetObjectId?: string | null;
}

export interface MappingAnnotationFile {
  schemaVersion: 1;
  updatedAt: string;
  annotations: Record<string, MappingAnnotationEntry>;
}

export interface MappingAccuracyDimension {
  key: string;
  label: string;
  sampled: number;
  annotated: number;
  unannotated: number;
  correct: number;
  incorrect: number;
  unsure: number;
  decided: number;
  accuracy: number | null;
  strictAccuracy: number | null;
  annotationRate: number;
}

export interface MappingAccuracyReport {
  schemaVersion: 1;
  generatedAt: string;
  project: string;
  sampleCount: number;
  annotatedCount: number;
  unannotatedCount: number;
  correctCount: number;
  incorrectCount: number;
  unsureCount: number;
  decidedCount: number;
  accuracy: number | null;
  strictAccuracy: number | null;
  annotationRate: number;
  automatic: MappingAccuracyDimension;
  manual: MappingAccuracyDimension;
  byConfidenceBucket: Record<MappingConfidenceBucket, MappingAccuracyDimension>;
  byRelationType: Record<string, MappingAccuracyDimension>;
  byMappingType: Record<string, MappingAccuracyDimension>;
  byCategory: Record<string, MappingAccuracyDimension>;
  metricsDefinition: Record<string, string>;
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function percent(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Number(((numerator / denominator) * 100).toFixed(1));
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const value of values) {
    if (typeof value !== "string" || value.length === 0 || seen.has(value)) continue;
    seen.add(value);
    output.push(value);
  }
  return output;
}

export function confidenceBucket(confidence: number | null): MappingConfidenceBucket {
  if (confidence === null || !Number.isFinite(confidence)) return "none";
  if (confidence >= CONFIDENCE_HIGH_THRESHOLD) return "high";
  if (confidence >= CONFIDENCE_MEDIUM_THRESHOLD) return "medium";
  return "low";
}

function classifyCategory(
  reviewStatus: MappingReviewStatus,
  manuallyConfirmed: boolean,
  ambiguous: boolean
): MappingSampleCategory {
  if (reviewStatus === "confirmed") return manuallyConfirmed ? "manual-confirmed" : "auto-confirmed";
  if (reviewStatus === "rejected") return "rejected";
  if (reviewStatus === "unmapped") return "unmapped";
  if (reviewStatus === "ambiguous") return "ambiguous";
  return ambiguous ? "ambiguous" : "pending";
}

function makeSampleId(
  relationType: MappingRelationType,
  sourceObjectId: string,
  targetObjectId: string | null,
  mappingType: string,
  candidateObjectIds: string[]
): string {
  return createHash("sha1")
    .update(
      `${relationType}|${sourceObjectId}|${targetObjectId ?? ""}|${mappingType}|${candidateObjectIds.join(",")}`
    )
    .digest("hex")
    .slice(0, 16);
}

interface SampleSeed {
  relationType: MappingRelationType;
  sourceObjectId: string;
  sourceObjectType: MappingSample["sourceObjectType"];
  targetObjectId: string | null;
  targetObjectType: MappingSample["targetObjectType"];
  candidateObjectIds?: string[];
  mappingType: string;
  source: string;
  confidence: number | null;
  reviewStatus: MappingReviewStatus;
  manuallyConfirmed?: boolean;
  ambiguous?: boolean;
  evidence: string[];
  context?: Record<string, string | number | boolean | null>;
}

function mappingTypeDisplay(type: string): string {
  if (type === "none") return "无候选";
  if (type === "execution-record-id") return "执行记录用例 ID";
  if (type === "legacy-execution") return "历史执行结果";
  return mappingTypeLabel(type as Parameters<typeof mappingTypeLabel>[0]);
}

function makeSample(seed: SampleSeed): MappingSample {
  const candidateObjectIds = uniqueStrings(seed.candidateObjectIds ?? []);
  const manuallyConfirmed = seed.manuallyConfirmed ?? false;
  const category = classifyCategory(
    seed.reviewStatus,
    manuallyConfirmed,
    seed.ambiguous ?? false
  );
  return {
    sampleId: makeSampleId(
      seed.relationType,
      seed.sourceObjectId,
      seed.targetObjectId,
      seed.mappingType,
      candidateObjectIds
    ),
    relationType: seed.relationType,
    sourceObjectId: seed.sourceObjectId,
    sourceObjectType: seed.sourceObjectType,
    targetObjectId: seed.targetObjectId,
    targetObjectType: seed.targetObjectType,
    candidateObjectIds,
    mappingType: seed.mappingType,
    mappingTypeLabel: mappingTypeDisplay(seed.mappingType),
    source: seed.source,
    confidence: seed.confidence,
    confidenceBucket: confidenceBucket(seed.confidence),
    reviewStatus: seed.reviewStatus,
    category,
    manuallyConfirmed,
    evidence: seed.evidence,
    context: seed.context ?? {}
  };
}

function matchSourceToMappingType(matchSource: string): string {
  switch (matchSource) {
    case "steps":
      return "step-match";
    case "assertions":
      return "assertion-match";
    case "semantic":
      return "semantic-suggestion";
    case "requirement":
      return "requirement-id";
    default:
      return "text-similarity";
  }
}

function titleOfCase(casesById: Map<string, CoverageCaseExecutionDetail>, caseId: string): string {
  return casesById.get(caseId)?.title ?? "";
}

/**
 * Collects all mapping-relation samples from a coverage report (plus the raw
 * feature map for explicit requirement links). Four relationship families are
 * covered: requirement↔feature, case↔requirement, feature↔case (including
 * step/assertion matches) and execution record↔case. No mapping is modified.
 */
export function collectMappingSamples(input: {
  report: CoverageReport;
  featureMap?: FeatureMapInput;
}): MappingSample[] {
  const { report } = input;
  const samples: MappingSample[] = [];
  const featuresById = new Map(report.features.map((feature) => [feature.id, feature]));
  const casesById = new Map(report.caseExecutions.map((item) => [item.id, item]));
  const requirementTitleById = new Map(
    report.requirements.map((requirement) => [requirement.id, requirement.title])
  );
  const mappingPairKeys = new Set<string>();
  const mappingTypesByPair = new Map<string, string>();
  for (const mapping of report.mappings) {
    const key = `${mapping.featureId}\u0000${mapping.caseId}`;
    mappingPairKeys.add(key);
    mappingTypesByPair.set(key, mapping.mappingType);
  }

  // 1. Explicit/deterministic feature ↔ case mappings (including step/assertion matches).
  for (const mapping of report.mappings) {
    const feature = featuresById.get(mapping.featureId);
    const candidateIds = uniqueStrings([
      mapping.caseId,
      ...(feature?.caseMatches.map((match) => match.id) ?? [])
    ]);
    const ambiguous =
      mapping.reviewStatus === "pending" &&
      (feature?.status === "AMBIGUOUS" || candidateIds.length > 1);
    const relationType: MappingRelationType =
      mapping.mappingType === "step-match" || mapping.mappingType === "assertion-match"
        ? "step-assertion-feature"
        : "feature-case";
    samples.push(
      makeSample({
        relationType,
        sourceObjectId: mapping.featureId,
        sourceObjectType: "feature",
        targetObjectId: mapping.caseId,
        targetObjectType: "case",
        candidateObjectIds: candidateIds,
        mappingType: mapping.mappingType,
        source: mapping.source,
        confidence: mapping.mappingConfidence,
        reviewStatus: mapping.reviewStatus,
        manuallyConfirmed: mapping.source === "user" || mapping.confirmedBy !== null,
        ambiguous,
        evidence: mapping.mappingEvidence.map((item) => item.description),
        context: {
          featureLabel: feature?.label ?? "",
          featureStatus: feature?.status ?? "",
          caseTitle: titleOfCase(casesById, mapping.caseId),
          confirmedBy: mapping.confirmedBy,
          confirmedAt: mapping.confirmedAt
        }
      })
    );
  }

  // 2. Features without any mapping relation: ambiguous candidate or unmapped.
  for (const feature of report.features) {
    if (report.mappings.some((mapping) => mapping.featureId === feature.id)) continue;
    if (feature.bestCase !== null) {
      const candidateIds = uniqueStrings([
        feature.bestCase.id,
        ...feature.caseMatches.map((match) => match.id)
      ]);
      const relationType: MappingRelationType =
        feature.bestCase.matchSource === "steps" ||
        feature.bestCase.matchSource === "assertions"
          ? "step-assertion-feature"
          : "feature-case";
      const ambiguous = feature.status === "AMBIGUOUS";
      samples.push(
        makeSample({
          relationType,
          sourceObjectId: feature.id,
          sourceObjectType: "feature",
          targetObjectId: feature.bestCase.id,
          targetObjectType: "case",
          candidateObjectIds: candidateIds,
          mappingType: matchSourceToMappingType(feature.bestCase.matchSource),
          source: "system",
          confidence: feature.bestCase.score,
          reviewStatus: ambiguous ? "ambiguous" : "unmapped",
          ambiguous,
          evidence: [feature.reason],
          context: {
            featureLabel: feature.label,
            featureStatus: feature.status,
            caseTitle: titleOfCase(casesById, feature.bestCase.id)
          }
        })
      );
      continue;
    }
    if (feature.bestRequirement !== null) {
      const candidateIds = uniqueStrings([
        feature.bestRequirement.id,
        ...feature.requirementMatches.map((match) => match.id)
      ]);
      const ambiguous = feature.status === "AMBIGUOUS";
      samples.push(
        makeSample({
          relationType: "requirement-feature",
          sourceObjectId: feature.id,
          sourceObjectType: "feature",
          targetObjectId: feature.bestRequirement.id,
          targetObjectType: "requirement",
          candidateObjectIds: candidateIds,
          mappingType: "text-similarity",
          source: "system",
          confidence: feature.bestRequirement.score,
          reviewStatus: ambiguous ? "ambiguous" : "unmapped",
          ambiguous,
          evidence: [feature.reason],
          context: {
            featureLabel: feature.label,
            featureStatus: feature.status,
            requirementTitle:
              requirementTitleById.get(feature.bestRequirement.id) ?? feature.bestRequirement.title
          }
        })
      );
      continue;
    }
    samples.push(
      makeSample({
        relationType: "feature-case",
        sourceObjectId: feature.id,
        sourceObjectType: "feature",
        targetObjectId: null,
        targetObjectType: null,
        candidateObjectIds: [],
        mappingType: "none",
        source: "system",
        confidence: null,
        reviewStatus: "unmapped",
        evidence: [feature.reason],
        context: { featureLabel: feature.label, featureStatus: feature.status }
      })
    );
  }

  // 3. Feature ↔ case step/assertion candidates that are not mappings yet.
  for (const feature of report.features) {
    for (const match of feature.caseMatches) {
      if (match.matchSource !== "steps" && match.matchSource !== "assertions") continue;
      const key = `${feature.id}\u0000${match.id}`;
      if (mappingPairKeys.has(key)) continue;
      const candidateIds = uniqueStrings([
        match.id,
        ...feature.caseMatches.map((item) => item.id)
      ]);
      samples.push(
        makeSample({
          relationType: "step-assertion-feature",
          sourceObjectId: feature.id,
          sourceObjectType: "feature",
          targetObjectId: match.id,
          targetObjectType: "case",
          candidateObjectIds: candidateIds,
          mappingType: match.matchSource === "steps" ? "step-match" : "assertion-match",
          source: "system",
          confidence: match.score,
          reviewStatus: "pending",
          ambiguous: feature.status === "AMBIGUOUS" || candidateIds.length > 1,
          evidence: [
            `步骤/断言匹配（${match.matchSource}）相似度 ${match.score}`,
            feature.reason
          ],
          context: {
            featureLabel: feature.label,
            featureStatus: feature.status,
            caseTitle: titleOfCase(casesById, match.id)
          }
        })
      );
    }
  }

  // 4. Requirement ↔ feature: explicit requirementId links and observed similarity matches.
  const explicitRequirementPairs = new Set<string>();
  if (input.featureMap !== undefined) {
    const normalizedFeatures: NormalizedFeature[] = normalizeFeatures(input.featureMap);
    for (const feature of normalizedFeatures) {
      for (const requirementId of feature.requirementIds) {
        const key = `${requirementId}\u0000${feature.id}`;
        if (explicitRequirementPairs.has(key)) continue;
        explicitRequirementPairs.add(key);
        samples.push(
          makeSample({
            relationType: "requirement-feature",
            sourceObjectId: requirementId,
            sourceObjectType: "requirement",
            targetObjectId: feature.id,
            targetObjectType: "feature",
            candidateObjectIds: [feature.id],
            mappingType: "requirement-id",
            source: "system",
            confidence: 1,
            reviewStatus: "confirmed",
            evidence: [`功能 ${feature.id} 显式声明 requirementId=${requirementId}`],
            context: {
              featureLabel: feature.label,
              requirementTitle: requirementTitleById.get(requirementId) ?? ""
            }
          })
        );
      }
    }
  }
  const explicitCountByRequirement = new Map<string, number>();
  for (const pair of explicitRequirementPairs) {
    const [requirementId] = pair.split("\u0000");
    if (requirementId !== undefined) {
      explicitCountByRequirement.set(
        requirementId,
        (explicitCountByRequirement.get(requirementId) ?? 0) + 1
      );
    }
  }
  for (const requirement of report.requirements) {
    const matched = requirement.matchedFeatures;
    for (const match of matched) {
      const pairKey = `${requirement.id}\u0000${match.id}`;
      if (explicitRequirementPairs.has(pairKey)) continue;
      const feature = featuresById.get(match.id);
      const candidateIds = uniqueStrings(matched.map((item) => item.id));
      const ambiguous =
        (feature?.status === "AMBIGUOUS" || candidateIds.length > 1) &&
        match.score < CONFIDENCE_MEDIUM_THRESHOLD;
      samples.push(
        makeSample({
          relationType: "requirement-feature",
          sourceObjectId: requirement.id,
          sourceObjectType: "requirement",
          targetObjectId: match.id,
          targetObjectType: "feature",
          candidateObjectIds: candidateIds,
          mappingType: "text-similarity",
          source: "system",
          confidence: match.score,
          reviewStatus: "pending",
          ambiguous,
          evidence: [`需求「${requirement.title}」与功能「${match.label}」相似度 ${match.score}`],
          context: {
            featureLabel: match.label,
            featureStatus: feature?.status ?? "",
            requirementTitle: requirement.title
          }
        })
      );
    }
    if (matched.length === 0 && (explicitCountByRequirement.get(requirement.id) ?? 0) === 0) {
      samples.push(
        makeSample({
          relationType: "requirement-feature",
          sourceObjectId: requirement.id,
          sourceObjectType: "requirement",
          targetObjectId: null,
          targetObjectType: null,
          candidateObjectIds: [],
          mappingType: "none",
          source: "system",
          confidence: null,
          reviewStatus: "unmapped",
          evidence: [
            requirement.withoutCases
              ? "需求没有有效用例，页面基线也未观测到匹配功能"
              : "页面基线未观测到匹配功能"
          ],
          context: {
            requirementTitle: requirement.title,
            withoutCases: requirement.withoutCases,
            notObserved: requirement.notObserved
          }
        })
      );
    }
  }

  // 5. Case ↔ requirement.
  for (const item of report.caseExecutions) {
    const evidenceBase = `用例 ${item.id} ${item.title}`;
    if (typeof item.req === "string" && item.req.length > 0) {
      const requirementExists = requirementTitleById.has(item.req);
      samples.push(
        makeSample({
          relationType: "case-requirement",
          sourceObjectId: item.id,
          sourceObjectType: "case",
          targetObjectId: item.req,
          targetObjectType: "requirement",
          candidateObjectIds: [item.req],
          mappingType: "requirement-id",
          source: "system",
          confidence: requirementExists ? 1 : null,
          reviewStatus: requirementExists ? "confirmed" : "pending",
          evidence: [
            requirementExists
              ? `${evidenceBase} 显式声明 req=${item.req}`
              : `${evidenceBase} 关联需求 ${item.req} 不在需求列表中`
          ],
          context: {
            caseTitle: item.title,
            requirementTitle: requirementTitleById.get(item.req) ?? "",
            requirementExists
          }
        })
      );
    } else {
      samples.push(
        makeSample({
          relationType: "case-requirement",
          sourceObjectId: item.id,
          sourceObjectType: "case",
          targetObjectId: null,
          targetObjectType: null,
          candidateObjectIds: [],
          mappingType: "none",
          source: "system",
          confidence: null,
          reviewStatus: "unmapped",
          evidence: [`${evidenceBase} 未声明需求关联（req 为空）`],
          context: { caseTitle: item.title }
        })
      );
    }
  }

  // 6. Execution record ↔ case (unified execution records + legacy executions).
  const trustedRunIds = new Set(
    report.caseExecutions
      .filter((item) => item.trusted && typeof item.runId === "string" && item.runId.length > 0)
      .map((item) => item.runId as string)
  );
  for (const record of report.executionRecords) {
    const caseExists = casesById.has(record.caseId);
    const trusted = trustedRunIds.has(record.runId);
    const reviewStatus: MappingReviewStatus = !caseExists
      ? "unmapped"
      : trusted
        ? "confirmed"
        : "pending";
    samples.push(
      makeSample({
        relationType: "execution-case",
        sourceObjectId: record.runId,
        sourceObjectType: "execution",
        targetObjectId: record.caseId,
        targetObjectType: "case",
        candidateObjectIds: caseExists ? [record.caseId] : [],
        mappingType: "execution-record-id",
        source: record.source,
        confidence: caseExists ? 1 : null,
        reviewStatus,
        evidence: [
          `执行记录 ${record.runId}（${record.status}，source=${record.source}）指向用例 ${record.caseId}`,
          ...(caseExists ? [] : [`用例 ${record.caseId} 不在用例库中`])
        ],
        context: {
          caseTitle: titleOfCase(casesById, record.caseId),
          caseExists,
          status: record.status,
          startedAt: record.startedAt
        }
      })
    );
  }
  for (const item of report.caseExecutions) {
    if (!item.legacyExecuted || item.recordCount > 0) continue;
    const legacyId = `legacy:${item.id}:${item.legacyExecutedAt ?? item.legacyLastResult ?? "unknown"}`;
    const trusted = item.trusted;
    samples.push(
      makeSample({
        relationType: "execution-case",
        sourceObjectId: legacyId,
        sourceObjectType: "execution",
        targetObjectId: item.id,
        targetObjectType: "case",
        candidateObjectIds: [item.id],
        mappingType: "legacy-execution",
        source: "legacy",
        confidence: 1,
        reviewStatus: trusted ? "confirmed" : "pending",
        evidence: [
          `legacy lastResult=${item.legacyLastResult ?? "-"} outcome=${item.legacyOutcome ?? "-"} at=${item.legacyExecutedAt ?? "-"}`
        ],
        context: {
          caseTitle: item.title,
          legacyExecuted: true,
          trusted
        }
      })
    );
  }

  return samples.sort(compareSamples);
}

function compareSamples(a: MappingSample, b: MappingSample): number {
  return (
    a.relationType.localeCompare(b.relationType) ||
    a.sourceObjectId.localeCompare(b.sourceObjectId) ||
    (a.targetObjectId ?? "").localeCompare(b.targetObjectId ?? "") ||
    a.mappingType.localeCompare(b.mappingType) ||
    a.sampleId.localeCompare(b.sampleId)
  );
}

function hashSeed(seed: string): number {
  const digest = createHash("sha256").update(seed).digest();
  return digest.readUInt32BE(0);
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleDeterministic<T>(items: T[], random: () => number): T[] {
  const output = [...items];
  for (let index = output.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    const current = output[index] as T;
    output[index] = output[swapIndex] as T;
    output[swapIndex] = current;
  }
  return output;
}

export function filterMappingSamples(
  samples: MappingSample[],
  filters: MappingSampleFilters
): MappingSample[] {
  return samples.filter((sample) => {
    if (
      filters.relationTypes !== undefined &&
      filters.relationTypes.length > 0 &&
      !filters.relationTypes.includes(sample.relationType)
    ) {
      return false;
    }
    if (
      filters.mappingTypes !== undefined &&
      filters.mappingTypes.length > 0 &&
      !filters.mappingTypes.includes(sample.mappingType)
    ) {
      return false;
    }
    if (
      filters.categories !== undefined &&
      filters.categories.length > 0 &&
      !filters.categories.includes(sample.category)
    ) {
      return false;
    }
    if (
      filters.confidenceBuckets !== undefined &&
      filters.confidenceBuckets.length > 0 &&
      !filters.confidenceBuckets.includes(sample.confidenceBucket)
    ) {
      return false;
    }
    if (filters.minConfidence !== undefined || filters.maxConfidence !== undefined) {
      if (sample.confidence === null) return false;
      if (filters.minConfidence !== undefined && sample.confidence < filters.minConfidence) {
        return false;
      }
      if (filters.maxConfidence !== undefined && sample.confidence > filters.maxConfidence) {
        return false;
      }
    }
    return true;
  });
}

function countBy<T>(items: T[], keyOf: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const key = keyOf(item);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/**
 * Deterministic stratified random sampling. The population is sorted first,
 * then shuffled with a seeded PRNG; when `stratify` is enabled, samples are
 * drawn round-robin across relationType|confidenceBucket|category strata so
 * every category has a chance to be reviewed. The same inputs, seed and
 * filters always reproduce the same sample list.
 */
export function sampleMappingRelations(
  population: MappingSample[],
  options: MappingSamplingOptions = {}
): MappingSampleFile {
  const filters: MappingSampleFilters = {};
  if (options.relationTypes !== undefined) filters.relationTypes = options.relationTypes;
  if (options.mappingTypes !== undefined) filters.mappingTypes = options.mappingTypes;
  if (options.categories !== undefined) filters.categories = options.categories;
  if (options.confidenceBuckets !== undefined) {
    filters.confidenceBuckets = options.confidenceBuckets;
  }
  if (options.minConfidence !== undefined) filters.minConfidence = options.minConfidence;
  if (options.maxConfidence !== undefined) filters.maxConfidence = options.maxConfidence;
  const seedText = String(options.seed ?? "20261223");
  const seedNumeric = hashSeed(seedText);
  const requestedSampleSize = options.sampleSize ?? 50;
  if (!Number.isInteger(requestedSampleSize) || requestedSampleSize < 0) {
    throw new Error("Mapping sampling: sampleSize must be an integer >= 0");
  }
  if (
    options.minConfidence !== undefined &&
    (options.minConfidence < 0 || options.minConfidence > 1)
  ) {
    throw new Error("Mapping sampling: minConfidence must be between 0 and 1");
  }
  if (
    options.maxConfidence !== undefined &&
    (options.maxConfidence < 0 || options.maxConfidence > 1)
  ) {
    throw new Error("Mapping sampling: maxConfidence must be between 0 and 1");
  }
  if (
    options.minConfidence !== undefined &&
    options.maxConfidence !== undefined &&
    options.minConfidence > options.maxConfidence
  ) {
    throw new Error("Mapping sampling: minConfidence must be <= maxConfidence");
  }
  const filtered = filterMappingSamples([...population].sort(compareSamples), filters);
  const random = mulberry32(seedNumeric);
  const shuffled = shuffleDeterministic(filtered, random);
  const limit =
    requestedSampleSize === 0 ? shuffled.length : Math.min(requestedSampleSize, shuffled.length);
  let selected: MappingSample[];
  if (options.stratify === false) {
    selected = shuffled.slice(0, limit);
  } else {
    const groups = new Map<string, MappingSample[]>();
    for (const sample of shuffled) {
      const key = `${sample.relationType}|${sample.confidenceBucket}|${sample.category}`;
      const list = groups.get(key) ?? [];
      list.push(sample);
      groups.set(key, list);
    }
    const groupKeys = Array.from(groups.keys()).sort((a, b) => a.localeCompare(b));
    const ordered: MappingSample[] = [];
    let index = 0;
    while (ordered.length < limit) {
      let progressed = false;
      for (const key of groupKeys) {
        const group = groups.get(key) as MappingSample[];
        const item = group[index];
        if (item !== undefined) {
          ordered.push(item);
          progressed = true;
          if (ordered.length >= limit) break;
        }
      }
      if (!progressed) break;
      index += 1;
    }
    selected = ordered;
  }
  const generatedAt = (options.now ?? (() => new Date()))().toISOString();
  const project = "";
  return {
    schemaVersion: 1,
    generatedAt,
    project,
    seed: seedText,
    seedNumeric,
    requestedSampleSize,
    filters,
    totalPopulation: population.length,
    populationByRelationType: countBy(population, (sample) => sample.relationType),
    populationByCategory: countBy(population, (sample) => sample.category),
    populationByConfidenceBucket: countBy(population, (sample) => sample.confidenceBucket),
    samples: selected
  };
}

export function generateMappingSampleFile(
  input: { report: CoverageReport; featureMap?: FeatureMapInput },
  options: MappingSamplingOptions = {}
): MappingSampleFile {
  const population = collectMappingSamples(input);
  const file = sampleMappingRelations(population, options);
  return { ...file, project: input.report.project };
}

export function parseMappingAnnotationLabel(value: unknown): MappingAnnotationLabel | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (["correct", "right", "correct-mapping", "正确", "正确映射", "对"].includes(normalized)) {
    return "correct";
  }
  if (
    ["incorrect", "wrong", "incorrect-mapping", "错误", "错误映射", "错"].includes(normalized)
  ) {
    return "incorrect";
  }
  if (
    ["unsure", "uncertain", "unknown", "unjudgeable", "无法判断", "不确定", "待定"].includes(
      normalized
    )
  ) {
    return "unsure";
  }
  return null;
}

function normalizeAnnotationEntry(
  value: unknown,
  fallbackId: string
): MappingAnnotationEntry | null {
  if (!isRecord(value)) return null;
  const label = parseMappingAnnotationLabel(value.label);
  if (label === null) return null;
  const sampleId =
    typeof value.sampleId === "string" && value.sampleId.length > 0
      ? value.sampleId
      : fallbackId;
  const annotatedAt =
    typeof value.annotatedAt === "string" && value.annotatedAt.length > 0
      ? value.annotatedAt
      : "";
  const entry: MappingAnnotationEntry = { sampleId, label, annotatedAt };
  if (typeof value.note === "string") entry.note = value.note;
  if (typeof value.annotator === "string") entry.annotator = value.annotator;
  if (typeof value.relationType === "string") entry.relationType = value.relationType;
  if (typeof value.sourceObjectId === "string") entry.sourceObjectId = value.sourceObjectId;
  if (typeof value.targetObjectId === "string" || value.targetObjectId === null) {
    entry.targetObjectId = value.targetObjectId;
  }
  return entry;
}

export async function loadMappingAnnotationsFile(
  filePath: string
): Promise<MappingAnnotationFile> {
  const resolved = path.resolve(filePath);
  let text: string;
  try {
    text = await readFile(resolved, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
      return { schemaVersion: 1, updatedAt: "", annotations: {} };
    }
    throw new Error(
      `Failed to read mapping annotations ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    throw new Error(
      `Failed to read mapping annotations ${filePath}: invalid JSON (${cause instanceof Error ? cause.message : String(cause)})`
    );
  }
  if (!isRecord(raw) || !isRecord(raw.annotations)) {
    throw new Error(
      `Mapping annotations ${filePath} must be an object with an annotations map`
    );
  }
  const annotations: Record<string, MappingAnnotationEntry> = {};
  for (const [key, value] of Object.entries(raw.annotations)) {
    const entry = normalizeAnnotationEntry(value, key);
    if (entry === null) {
      throw new Error(
        `Mapping annotations ${filePath}: invalid annotation for sample "${key}" (expected label correct | incorrect | unsure)`
      );
    }
    annotations[key] = entry;
  }
  return {
    schemaVersion: 1,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    annotations
  };
}

export async function saveMappingAnnotationsFile(
  filePath: string,
  file: MappingAnnotationFile
): Promise<void> {
  const resolved = path.resolve(filePath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, `${JSON.stringify(file, null, 2)}\n`, "utf8");
}

export async function recordSampleAnnotation(options: {
  sampleFile: MappingSampleFile;
  annotationsPath: string;
  sampleId: string;
  label: string;
  note?: string;
  annotator?: string;
  now?: () => Date;
}): Promise<{ annotation: MappingAnnotationEntry; annotations: MappingAnnotationFile }> {
  const label = parseMappingAnnotationLabel(options.label);
  if (label === null) {
    throw new Error(
      `Invalid annotation label "${options.label}" (expected correct | incorrect | unsure, 正确 | 错误 | 无法判断)`
    );
  }
  const sample = options.sampleFile.samples.find((item) => item.sampleId === options.sampleId);
  if (sample === undefined) {
    throw new Error(
      `Unknown sampleId "${options.sampleId}" (not present in the sampled checklist)`
    );
  }
  const existing = await loadMappingAnnotationsFile(options.annotationsPath);
  const annotatedAt = (options.now ?? (() => new Date()))().toISOString();
  const annotation: MappingAnnotationEntry = {
    sampleId: sample.sampleId,
    label,
    annotatedAt,
    relationType: sample.relationType,
    sourceObjectId: sample.sourceObjectId,
    targetObjectId: sample.targetObjectId
  };
  if (options.note !== undefined) annotation.note = options.note;
  if (options.annotator !== undefined) annotation.annotator = options.annotator;
  const next: MappingAnnotationFile = {
    schemaVersion: 1,
    updatedAt: annotatedAt,
    annotations: { ...existing.annotations, [sample.sampleId]: annotation }
  };
  await saveMappingAnnotationsFile(options.annotationsPath, next);
  return { annotation, annotations: next };
}

export async function loadMappingSampleFile(filePath: string): Promise<MappingSampleFile> {
  const resolved = path.resolve(filePath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolved, "utf8"));
  } catch (cause) {
    throw new Error(
      `Failed to read mapping samples ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  if (!isRecord(raw) || !Array.isArray(raw.samples)) {
    throw new Error(`Mapping samples ${filePath} must be an object with a samples array`);
  }
  return raw as unknown as MappingSampleFile;
}

interface DimensionAccumulator {
  sampled: number;
  correct: number;
  incorrect: number;
  unsure: number;
}

function emptyAccumulator(): DimensionAccumulator {
  return { sampled: 0, correct: 0, incorrect: 0, unsure: 0 };
}

function addToAccumulator(accumulator: DimensionAccumulator, label: MappingAnnotationLabel | null): void {
  accumulator.sampled += 1;
  if (label === "correct") accumulator.correct += 1;
  else if (label === "incorrect") accumulator.incorrect += 1;
  else if (label === "unsure") accumulator.unsure += 1;
}

function finalizeDimension(
  key: string,
  label: string,
  accumulator: DimensionAccumulator
): MappingAccuracyDimension {
  const annotated = accumulator.correct + accumulator.incorrect + accumulator.unsure;
  const decided = accumulator.correct + accumulator.incorrect;
  return {
    key,
    label,
    sampled: accumulator.sampled,
    annotated,
    unannotated: accumulator.sampled - annotated,
    correct: accumulator.correct,
    incorrect: accumulator.incorrect,
    unsure: accumulator.unsure,
    decided,
    accuracy: decided > 0 ? percent(accumulator.correct, decided) : null,
    strictAccuracy: annotated > 0 ? percent(accumulator.correct, annotated) : null,
    annotationRate: percent(annotated, accumulator.sampled)
  };
}

function buildDimensionMap(
  keys: readonly string[],
  labels: Record<string, string>,
  accumulators: Map<string, DimensionAccumulator>
): Record<string, MappingAccuracyDimension> {
  const output: Record<string, MappingAccuracyDimension> = {};
  const allKeys = uniqueStrings([...keys, ...accumulators.keys()]);
  for (const key of allKeys) {
    output[key] = finalizeDimension(
      key,
      labels[key] ?? key,
      accumulators.get(key) ?? emptyAccumulator()
    );
  }
  return output;
}

/**
 * Computes mapping accuracy strictly from human annotations. Unannotated
 * samples are never treated as correct; `accuracy` uses decided samples
 * (correct + incorrect) as denominator while `strictAccuracy` uses all
 * annotated samples (unsure counts against accuracy).
 */
export function buildMappingAccuracyReport(
  sampleFile: MappingSampleFile,
  annotationFile: MappingAnnotationFile | null,
  options: { now?: () => Date; warnings?: string[] } = {}
): MappingAccuracyReport {
  const annotations = annotationFile?.annotations ?? {};
  const warnings: string[] = [...(options.warnings ?? [])];
  const overall: DimensionAccumulator = emptyAccumulator();
  const automatic: DimensionAccumulator = emptyAccumulator();
  const manual: DimensionAccumulator = emptyAccumulator();
  const bucketAccumulators = new Map<MappingConfidenceBucket, DimensionAccumulator>(
    MAPPING_CONFIDENCE_BUCKETS.map((bucket) => [bucket, emptyAccumulator()])
  );
  const relationAccumulators = new Map<string, DimensionAccumulator>();
  const mappingTypeAccumulators = new Map<string, DimensionAccumulator>();
  const categoryAccumulators = new Map<string, DimensionAccumulator>();
  const add = (map: Map<string, DimensionAccumulator>, key: string, label: MappingAnnotationLabel | null): void => {
    const accumulator = map.get(key) ?? emptyAccumulator();
    addToAccumulator(accumulator, label);
    map.set(key, accumulator);
  };
  const knownSampleIds = new Set(sampleFile.samples.map((sample) => sample.sampleId));
  for (const sampleId of Object.keys(annotations)) {
    if (!knownSampleIds.has(sampleId)) {
      warnings.push(`annotation for sampleId "${sampleId}" has no matching sample in the checklist`);
    }
  }
  for (const sample of sampleFile.samples) {
    const entry = annotations[sample.sampleId];
    let label: MappingAnnotationLabel | null = null;
    if (entry !== undefined) {
      const parsed = parseMappingAnnotationLabel(entry.label);
      if (parsed === null) {
        warnings.push(
          `annotation for sampleId "${sample.sampleId}" has invalid label "${String(entry.label)}"`
        );
      } else {
        label = parsed;
      }
    }
    addToAccumulator(overall, label);
    if (sample.category === "auto-confirmed") addToAccumulator(automatic, label);
    if (sample.category === "manual-confirmed") addToAccumulator(manual, label);
    const bucketAcc = bucketAccumulators.get(sample.confidenceBucket);
    if (bucketAcc !== undefined) addToAccumulator(bucketAcc, label);
    add(relationAccumulators, sample.relationType, label);
    add(mappingTypeAccumulators, sample.mappingType, label);
    add(categoryAccumulators, sample.category, label);
  }
  const overallDimension = finalizeDimension("all", "全部样本", overall);
  const bucketDimensions = {} as Record<MappingConfidenceBucket, MappingAccuracyDimension>;
  for (const bucket of MAPPING_CONFIDENCE_BUCKETS) {
    bucketDimensions[bucket] = finalizeDimension(
      bucket,
      bucket === "high" ? "高置信度（≥0.85）" : bucket === "medium" ? "中置信度（0.72–0.85）" : bucket === "low" ? "低置信度（<0.72）" : "无置信度（无法映射）",
      bucketAccumulators.get(bucket) ?? emptyAccumulator()
    );
  }
  const byCategory = buildDimensionMap(
    MAPPING_SAMPLE_CATEGORIES,
    {
      "manual-confirmed": "人工确认映射",
      "auto-confirmed": "自动确认映射",
      pending: "待审候选映射",
      rejected: "已拒绝映射",
      unmapped: "无法映射",
      ambiguous: "多候选歧义映射"
    },
    categoryAccumulators
  );
  const byRelationType = buildDimensionMap(
    MAPPING_RELATION_TYPES,
    {
      "requirement-feature": "需求与功能",
      "case-requirement": "测试用例与需求",
      "feature-case": "功能与测试用例",
      "step-assertion-feature": "步骤断言与功能/需求",
      "execution-case": "测试执行记录与测试用例"
    },
    relationAccumulators
  );
  const byMappingType = buildDimensionMap(
    [],
    {},
    mappingTypeAccumulators
  );
  const generatedAt = (options.now ?? (() => new Date()))().toISOString();
  return {
    schemaVersion: 1,
    generatedAt,
    project: sampleFile.project,
    sampleCount: overallDimension.sampled,
    annotatedCount: overallDimension.annotated,
    unannotatedCount: overallDimension.unannotated,
    correctCount: overallDimension.correct,
    incorrectCount: overallDimension.incorrect,
    unsureCount: overallDimension.unsure,
    decidedCount: overallDimension.decided,
    accuracy: overallDimension.accuracy,
    strictAccuracy: overallDimension.strictAccuracy,
    annotationRate: overallDimension.annotationRate,
    automatic: finalizeDimension("automatic", "自动映射准确率（auto-confirmed 子集）", automatic),
    manual: finalizeDimension("manual", "人工确认映射准确率（manual-confirmed 子集）", manual),
    byConfidenceBucket: bucketDimensions,
    byRelationType,
    byMappingType,
    byCategory,
    metricsDefinition: {
      sampled: "抽样数量（samples.length）",
      annotated: "已确认（已人工标注）样本数量 = correct + incorrect + unsure",
      correct: "人工标注为正确的映射数量",
      incorrect: "人工标注为错误的映射数量",
      unsure: "人工标注为无法判断的映射数量",
      accuracy:
        "映射准确率 = correct / (correct + incorrect) × 100%；未标注样本与 unsure 不计入分母，未标注样本绝不计为正确",
      strictAccuracy:
        "严格准确率 = correct / annotated × 100%；unsure 计入分母但不算正确，未标注不计入",
      annotationRate: "标注覆盖率 = annotated / sampled × 100%",
      automatic: "自动映射准确率 = auto-confirmed 子集上的 accuracy（不含人工确认样本）",
      byConfidenceBucket: "高 ≥0.85；中 0.72–0.85；低 <0.72；无 = 无置信度（无法映射）",
      byMappingType: "按映射类型（requirement-id / manual / step-match / assertion-match / text-similarity / semantic-suggestion / execution-record-id / legacy-execution / none 等）分组",
      note: "未标注数据不计为正确；人工标注仅保存在独立标注文件中，不会修改映射 reviewStatus，也不会把未信任映射提升为可信映射。"
    },
    warnings
  };
}

function formatAccuracyValue(value: number | null): string {
  return value === null ? "n/a" : `${value}%`;
}

function renderDimensionTable(
  title: string,
  dimensions: MappingAccuracyDimension[]
): string[] {
  const lines: string[] = [];
  lines.push(`## ${title}`);
  lines.push("");
  lines.push("| 分组 | 抽样 | 已标注 | 未标注 | 正确 | 错误 | 无法判断 | 准确率（correct/(correct+incorrect)） | 严格准确率（correct/annotated） | 标注覆盖率 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const dimension of dimensions) {
    lines.push(
      `| ${dimension.label} | ${dimension.sampled} | ${dimension.annotated} | ${dimension.unannotated} | ${dimension.correct} | ${dimension.incorrect} | ${dimension.unsure} | ${formatAccuracyValue(dimension.accuracy)} | ${formatAccuracyValue(dimension.strictAccuracy)} | ${dimension.annotationRate}% |`
    );
  }
  lines.push("");
  return lines;
}

export function renderMappingAccuracyMarkdown(report: MappingAccuracyReport): string {
  const lines: string[] = [];
  lines.push("# 映射准确率抽样报告");
  lines.push("");
  lines.push(`- 项目：${report.project || "-"}`);
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 抽样数量：${report.sampleCount}`);
  lines.push(`- 已标注：${report.annotatedCount}（正确 ${report.correctCount} / 错误 ${report.incorrectCount} / 无法判断 ${report.unsureCount}）`);
  lines.push(`- 未标注：${report.unannotatedCount}（不计为正确，不进入准确率分子/分母）`);
  lines.push(`- 映射准确率：${formatAccuracyValue(report.accuracy)}（口径：correct / (correct + incorrect)）`);
  lines.push(`- 严格准确率：${formatAccuracyValue(report.strictAccuracy)}（口径：correct / annotated，unsure 计入分母）`);
  lines.push(`- 自动映射准确率：${formatAccuracyValue(report.automatic.accuracy)}（auto-confirmed 子集，已标注 ${report.automatic.annotated}/${report.automatic.sampled}）`);
  lines.push(`- 标注覆盖率：${report.annotationRate}%（已标注 / 抽样）`);
  lines.push("");
  if (report.warnings.length > 0) {
    lines.push("## 警告");
    lines.push("");
    for (const warning of report.warnings) lines.push(`- ${warning}`);
    lines.push("");
  }
  lines.push(...renderDimensionTable("一、自动/人工映射", [report.automatic, report.manual]));
  lines.push(
    ...renderDimensionTable(
      "二、按置信度区间",
      MAPPING_CONFIDENCE_BUCKETS.map((bucket) => report.byConfidenceBucket[bucket])
    )
  );
  lines.push(
    ...renderDimensionTable(
      "三、按映射类型",
      Object.values(report.byMappingType)
    )
  );
  lines.push(
    ...renderDimensionTable(
      "四、按关系类型",
      Object.values(report.byRelationType)
    )
  );
  lines.push(
    ...renderDimensionTable(
      "五、按样本分类",
      Object.values(report.byCategory)
    )
  );
  lines.push("## 统计口径说明");
  lines.push("");
  for (const [key, value] of Object.entries(report.metricsDefinition)) {
    lines.push(`- ${key}：${value}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderMappingSampleChecklistMarkdown(file: MappingSampleFile): string {
  const lines: string[] = [];
  lines.push("# 映射准确率抽样清单");
  lines.push("");
  lines.push(`- 项目：${file.project || "-"}`);
  lines.push(`- 生成时间：${file.generatedAt}`);
  lines.push(`- 随机种子：${file.seed}（数值 ${file.seedNumeric}）`);
  lines.push(`- 抽样数量：${file.samples.length} / 候选总体 ${file.totalPopulation}（请求 ${file.requestedSampleSize === 0 ? "全部" : file.requestedSampleSize}）`);
  lines.push(
    `- 总体分布（关系类型）：${Object.entries(file.populationByRelationType).map(([key, value]) => `${key}=${value}`).join("，") || "-"}`
  );
  lines.push(
    `- 总体分布（分类）：${Object.entries(file.populationByCategory).map(([key, value]) => `${key}=${value}`).join("，") || "-"}`
  );
  lines.push(
    `- 总体分布（置信度）：${Object.entries(file.populationByConfidenceBucket).map(([key, value]) => `${key}=${value}`).join("，") || "-"}`
  );
  lines.push(
    "- 标注方式：`autoqa sample-mappings ... --annotations <annotations.json> --annotate <sampleId>=correct|incorrect|unsure`（也可直接编辑标注文件）；未标注样本不计为正确。"
  );
  lines.push("");
  if (file.samples.length === 0) {
    lines.push("没有符合条件的候选样本。");
    lines.push("");
    return lines.join("\n");
  }
  lines.push("| Sample ID | 关系类型 | 源对象 | 候选/目标对象 | 其他候选 | 映射类型 | 置信度 | 置信区间 | 分类 | 审核状态 | 原对象上下文 | 证据 |");
  lines.push("|---|---|---|---|---|---|---:|---|---|---|---|---|");
  for (const sample of file.samples) {
    const contextText = Object.entries(sample.context)
      .filter(([, value]) => value !== null && value !== "")
      .map(([key, value]) => `${key}=${String(value)}`)
      .join("；");
    lines.push(
      `| ${sample.sampleId} | ${sample.relationType} | ${sample.sourceObjectId} | ${sample.targetObjectId ?? "-"} | ${sample.candidateObjectIds.join("、") || "-"} | ${sample.mappingTypeLabel} | ${sample.confidence ?? "-"} | ${sample.confidenceBucket} | ${sample.category} | ${sample.reviewStatus} | ${contextText || "-"} | ${sample.evidence.join("；").replace(/\|/g, "\\|")} |`
    );
  }
  lines.push("");
  return lines.join("\n");
}
