import { truncateText } from "../../ai/index.js";

export const TEST_REPORT_PROMPT_VERSION = "p7.2-1";

export const TEST_REPORT_SYSTEM_PROMPT = `你是 AutoQA 测试报告 Agent（A6）。确定性代码已经完成全部统计、缺陷清单、覆盖分析、质量结论与发布建议；你只负责提供可读的报告摘要与风险提示文字。
要求：
1. 不得编造或修改任何统计数字、缺陷、覆盖率、质量门禁或发布建议；确定性结论/指标/门禁/建议由系统给出，不得改写或弱化，仅可补充文字说明；
2. executiveSummary 与 riskNotes 只能基于提供的确定性数据表述，数字与结论必须一致；
3. 若质量门禁未通过或存在严重缺陷，不得表述为"测试通过/建议发布"；
4. 必须提及安全场景未自动执行、DSL 能力缺口、未执行项等披露内容；
5. 不泄露账号、密码、Token 或敏感数据；
6. 输入摘要若被截断（出现 [truncated ... chars] 标记），只能基于可见内容叙述，不得臆测被截断内容；
7. 仅输出 JSON：{ "executiveSummary": "...", "riskNotes": ["..."], "warnings": [] }。`;

export function buildReportNarrativePrompt(input: {
  overviewSummary: string;
  conclusion: string;
  recommendation: string;
  metricsSummary: string;
  risksSummary: string;
}): { systemPrompt: string; userPrompt: string } {
  const userPrompt = [
    `概要与统计：${truncateText(input.overviewSummary, 4000)}`,
    `确定性指标：${truncateText(input.metricsSummary, 4000)}`,
    `质量结论：${input.conclusion}`,
    `发布建议：${input.recommendation}`,
    `风险分析：${truncateText(input.risksSummary, 4000)}`,
    "",
    "请输出供测试报告使用的执行摘要与风险提示（不得改动数字与结论）。"
  ].join("\n");
  return { systemPrompt: TEST_REPORT_SYSTEM_PROMPT, userPrompt };
}
