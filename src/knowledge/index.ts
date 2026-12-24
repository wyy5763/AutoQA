import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export * from "./dsl-capabilities.js";

export const TEST_DIMENSIONS = [
  "functional",
  "exception",
  "boundary",
  "permission",
  "security",
  "business_logic",
  "data_consistency",
  "compatibility",
  "ux"
] as const;

export type TestDimension = (typeof TEST_DIMENSIONS)[number];

export const TEST_CYCLES = ["P-CYCLE", "R-CYCLE", "D-CYCLE", "N/A"] as const;
export type TestCycle = (typeof TEST_CYCLES)[number];

export interface KnowledgeDimension {
  dimension: TestDimension;
  label: string;
  required: boolean;
  priority: "P0" | "P1" | "P2" | "P3";
  guide: string;
}

export interface DimensionsKnowledge {
  version: number;
  source: string;
  dimensions: KnowledgeDimension[];
  cycles: Record<string, string>;
}

export interface PageTypeDetectionRule {
  pageType: string;
  urlPatterns?: string[];
  labelPatterns?: string[];
  actionPatterns?: string[];
  minActionHits?: number;
  capabilities?: string[];
}

export interface PageTypeTemplate {
  description: string;
  dimensions?: string[];
  sampleScenarios?: string[];
}

export interface PageTypesKnowledge {
  version: number;
  types: string[];
  detection: PageTypeDetectionRule[];
  templates: Record<string, PageTypeTemplate>;
}

export interface SecurityScenarioTemplate {
  title: string;
  description: string;
  automatable: boolean;
  unsupportedReason?: string;
}

export interface SecurityCapabilityRule {
  capability: string;
  pageTypes?: string[];
  elementTypes?: string[];
  keywords?: string[];
  label?: string;
  scenarios: SecurityScenarioTemplate[];
}

export interface SecurityTriggersKnowledge {
  version: number;
  capabilities: SecurityCapabilityRule[];
}

export interface BoundaryRule {
  id: string;
  dimension: TestDimension;
  title: string;
  description: string;
  applicability: string;
  automatable: boolean;
  value?: string;
  valueLength?: number;
  fillCharacter?: string;
  unsupportedReason?: string;
}

export interface BoundaryKnowledge {
  version: number;
  rules: BoundaryRule[];
  exclusions: Record<string, string>;
}

export type DefectCategory =
  | "FUNC"
  | "LOGIC"
  | "SECURITY"
  | "DATA"
  | "DESIGN"
  | "UX"
  | "COMPATIBILITY"
  | "ENVIRONMENT"
  | "AUTOMATION";

export interface FailureClassificationRule {
  target: "defect" | "automation";
  category: DefectCategory;
  maxSeverity?: "critical" | "high" | "medium" | "low";
  falsePositiveRisk?: boolean;
  blocked?: boolean;
}

export interface AssertionStrengthRules {
  business: string[];
  structural: string[];
  structuralAllowedDimensions: string[];
  note?: string;
}

export interface DefectClassificationRules {
  httpStatusSecurity: number[];
  serverErrorMin: number;
  serverErrorCategory: DefectCategory;
  networkFailureCategory: DefectCategory;
  notFoundCategory: DefectCategory;
  uxConsoleCategory: DefectCategory;
  dimensionCategory: Record<string, DefectCategory>;
  note?: string;
}

export interface EvidenceRequirements {
  requireScreenshot: boolean;
  requireSnapshot: boolean;
  requireResultFile: boolean;
  note?: string;
}

export interface QualityRulesKnowledge {
  version: number;
  categories: Record<string, string>;
  failureMapping: Record<string, FailureClassificationRule>;
  severityByPriority: Record<string, "critical" | "high" | "medium" | "low">;
  severityRank: Record<string, number>;
  assertionStrength: AssertionStrengthRules;
  defectClassification: DefectClassificationRules;
  evidenceRequirements: EvidenceRequirements;
  writeRiskNotes?: string;
  dataCleanupPlan?: string;
  independentReview: {
    requireAssertionsForPassed: boolean;
    requireEvidenceForPassed: boolean;
    note?: string;
  };
}

export interface WorkflowDefaults {
  maxRetestRounds: number;
  maxCasesPerTask: number;
  maxAICalls: number;
  stageTimeoutMs: number;
  maxTotalRunMs: number;
  maxStageRetries: number;
}

export interface DesignGateRules {
  requireFunctionalScenario: boolean;
  requireDimensionChecked: TestDimension[];
  requireDataPersistenceForWrite: boolean;
  requireAssertionsForAutomatableCase: boolean;
  requireUnsupportedReason: boolean;
  requireP0P1Scenario: boolean;
}

export interface ControlMatchingRules {
  highThreshold: number;
  mediumThreshold: number;
  ambiguityGap: number;
  allowGenericButtonFallback: boolean;
}

export interface WorkflowRulesKnowledge {
  version: number;
  defaults: WorkflowDefaults;
  designGate: DesignGateRules;
  controlMatching: ControlMatchingRules;
  writeKeywords: string[];
  deleteKeywords: string[];
  primaryActionKeywords: string[];
  cautionKeywords: string[];
  destructiveKeywords: string[];
}

export interface KnowledgeBase {
  dimensions: DimensionsKnowledge;
  pageTypes: PageTypesKnowledge;
  securityTriggers: SecurityTriggersKnowledge;
  boundary: BoundaryKnowledge;
  quality: QualityRulesKnowledge;
  workflow: WorkflowRulesKnowledge;
}

const KNOWLEDGE_DIR = new URL("../../../knowledge/", import.meta.url);

function readKnowledgeJson<T>(relativePath: string): T {
  const filePath = fileURLToPath(new URL(relativePath, KNOWLEDGE_DIR));
  return JSON.parse(readFileSync(filePath, "utf8")) as T;
}

let cached: KnowledgeBase | undefined;

export function loadKnowledge(): KnowledgeBase {
  if (!cached) {
    cached = {
      dimensions: readKnowledgeJson<DimensionsKnowledge>("test-patterns/dimensions.json"),
      pageTypes: readKnowledgeJson<PageTypesKnowledge>("page-patterns/page-types.json"),
      securityTriggers: readKnowledgeJson<SecurityTriggersKnowledge>("security-rules/security-triggers.json"),
      boundary: readKnowledgeJson<BoundaryKnowledge>("boundary-rules/boundary-rules.json"),
      quality: readKnowledgeJson<QualityRulesKnowledge>("quality-rules/defect-classification.json"),
      workflow: readKnowledgeJson<WorkflowRulesKnowledge>("workflow-rules/coverage-gate.json")
    };
  }
  return cached;
}

export function getDimension(dimension: TestDimension): KnowledgeDimension {
  const knowledge = loadKnowledge();
  const found = knowledge.dimensions.dimensions.find((item) => item.dimension === dimension);
  if (found) return found;
  return { dimension, label: dimension, required: false, priority: "P2", guide: "" };
}

export function requiredDimensions(): KnowledgeDimension[] {
  return loadKnowledge().dimensions.dimensions.filter((item) => item.required);
}
