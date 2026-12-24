import { PageExplorationAgent } from "./page-exploration/agent.js";
import { QualityAssessmentAgent } from "./quality-assessment/agent.js";
import { RequirementAnalysisAgent } from "./requirement-analysis/agent.js";
import { TestDesignAgent } from "./test-design/agent.js";
import { TestExecutionAgent } from "./test-execution/agent.js";
import { TestReportAgent } from "./test-report/agent.js";

export * from "./base/index.js";

export * from "./requirement-analysis/types.js";
export { RequirementAnalysisAgent } from "./requirement-analysis/agent.js";
export { REQUIREMENT_ANALYSIS_SYSTEM_PROMPT, buildRequirementAnalysisPrompt } from "./requirement-analysis/prompt.js";

export * from "./page-exploration/types.js";
export { PageExplorationAgent } from "./page-exploration/agent.js";
export { PAGE_EXPLORATION_SYSTEM_PROMPT, buildPageTypeSuggestionPrompt } from "./page-exploration/prompt.js";

export * from "./test-design/types.js";
export { TestDesignAgent } from "./test-design/agent.js";
export { TEST_DESIGN_SYSTEM_PROMPT, buildTestDesignSuggestionPrompt } from "./test-design/prompt.js";
export { evaluateDesignGate } from "./test-design/coverage-gate.js";

export * from "./test-execution/types.js";
export { TestExecutionAgent } from "./test-execution/agent.js";
export { TEST_EXECUTION_SYSTEM_PROMPT } from "./test-execution/prompt.js";

export * from "./quality-assessment/types.js";
export { QualityAssessmentAgent } from "./quality-assessment/agent.js";
export {
  QUALITY_ASSESSMENT_PROMPT_VERSION,
  QUALITY_ASSESSMENT_SYSTEM_PROMPT,
  buildQualityNarrativePrompt
} from "./quality-assessment/prompt.js";

export * from "./test-report/types.js";
export { TestReportAgent } from "./test-report/agent.js";
export { TEST_REPORT_PROMPT_VERSION, TEST_REPORT_SYSTEM_PROMPT, buildReportNarrativePrompt } from "./test-report/prompt.js";

export interface AgentInstances {
  requirement_analysis: RequirementAnalysisAgent;
  page_exploration: PageExplorationAgent;
  test_design: TestDesignAgent;
  test_execution: TestExecutionAgent;
  quality_assessment: QualityAssessmentAgent;
  test_report: TestReportAgent;
}

export function createAgentInstances(): AgentInstances {
  return {
    requirement_analysis: new RequirementAnalysisAgent(),
    page_exploration: new PageExplorationAgent(),
    test_design: new TestDesignAgent(),
    test_execution: new TestExecutionAgent(),
    quality_assessment: new QualityAssessmentAgent(),
    test_report: new TestReportAgent()
  };
}
