import type { TraceabilityEntry } from "../base/types.js";

export interface ReportRoundArtifacts {
  round: number;
  scenariosFile?: string;
  casesFile?: string;
  coverageFile?: string;
  gapsFile?: string;
  executionFile?: string;
  qualityFile?: string;
  retestRequestFile?: string;
}

export interface AgentProcessStage {
  stage: string;
  status: string;
  attempts?: number;
  summary?: string;
  startedAt?: string;
  finishedAt?: string;
  artifacts?: string[];
}

export interface TestReportAgentInput {
  requirementsFile: string;
  explorationFile: string;
  scenariosFile: string;
  casesFile: string;
  executionFile: string;
  qualityFile: string;
  coverageFile?: string;
  gapsFile?: string;
  retestRequestFile?: string;
  rounds?: ReportRoundArtifacts[];
  retestHistory?: Array<Record<string, unknown>>;
  traceability?: TraceabilityEntry[];
  agentProcess?: AgentProcessStage[];
  reportsRoot?: string;
  /** Directory to write report artifacts (default <artifactsDir>). */
  outputDir?: string;
  feature?: string;
  author?: string;
  origin?: string;
  env?: string;
  projectUrl?: string;
}

export interface TestReport {
  schemaVersion?: 1;
  projectId: string;
  taskId: string;
  generatedAt: string;
  overview: Record<string, unknown>;
  metrics: Record<string, unknown>;
  defects: Array<Record<string, unknown>>;
  coverage: Record<string, unknown>;
  unexecuted: Array<Record<string, unknown>>;
  qualityConclusion: string;
  releaseRecommendation: string;
  riskAnalysis?: Array<Record<string, unknown>>;
  retestHistory?: Array<Record<string, unknown>>;
  traceability: Array<Record<string, unknown>>;
}

export interface TestReportAgentOutput {
  reportFile: string;
  markdownFile: string;
  htmlFile: string;
  defectsFile: string;
  coverageFile: string;
  unexecutedFile: string;
  report: TestReport;
  reportsRoundDir?: string;
}
