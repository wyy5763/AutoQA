import type { Priority } from "../base/types.js";

export type FeatureRisk = "low" | "medium" | "high";

export interface BusinessRule {
  ruleId: string;
  description: string;
  sourceRefs?: string[];
}

export interface RequirementFeature {
  featureId: string;
  name: string;
  description: string;
  businessRules: BusinessRule[];
  roles: string[];
  risk: FeatureRisk;
  sourceRefs: string[];
  flow?: string[];
}

export interface RequirementModule {
  requirementId: string;
  name: string;
  priority: Priority;
  description?: string;
  sourceRefs?: string[];
  features: RequirementFeature[];
}

export interface RequirementAnalysis {
  schemaVersion?: 1;
  projectId: string;
  generatedAt?: string;
  requirements: RequirementModule[];
  unknowns: string[];
  warnings: string[];
}

export interface RequirementSourceInput {
  /** Path to .md/.markdown/.txt/.json (docx/pdf are reported as unsupported). */
  filePath?: string;
  /** Raw requirement / business description text. */
  text?: string;
  /** Label used in sourceRefs for inline text (default "input"). */
  label?: string;
}

export interface RequirementAnalysisAgentInput {
  sources: RequirementSourceInput[];
  /** Optional requirement priority override for implicit single module. */
  defaultPriority?: Priority;
}

export interface RequirementAnalysisAgentOutput {
  filePath: string;
  analysis: RequirementAnalysis;
}
