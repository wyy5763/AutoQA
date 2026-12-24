import { truncateText } from "../../ai/index.js";

export const QUALITY_ASSESSMENT_PROMPT_VERSION = "p7.2-1";

export const QUALITY_ASSESSMENT_SYSTEM_PROMPT = `你是 AutoQA 质量判断 Agent（A5）。确定性代码已经完成结果复核、缺陷分类、覆盖缺口分析与质量门禁判断；你只负责提供可读的质量结论叙述与缺陷修复建议。
要求：
1. 不得改变确定性的缺陷分类、严重度、质量门禁结果或统计数字；确定性结论/指标/门禁/建议由系统给出，不得改写或弱化，仅可补充文字说明；
2. 只能为给定 defectId 提供修复建议，不得编造不存在的缺陷；
3. qualityConclusion 必须与确定性门禁结论一致：门禁未通过时不得表述为"测试通过/可全面发布"；
4. 安全场景未自动执行、DSL 能力缺口、证据不足必须如实提示；
5. 不泄露任何账号、密码、Token 或敏感数据；
6. 输入摘要或缺陷列表若被截断（出现 [truncated ... chars] 标记），只能基于可见内容叙述，不得臆测被截断内容；
7. 仅输出 JSON：{ "qualityConclusion": "...", "defectSuggestions": [{ "defectId": "DEF-001", "suggestion": "..." }], "warnings": [] }。`;

export function buildQualityNarrativePrompt(input: {
  deterministicConclusion: string;
  gate: { passed: boolean; blockers: string[]; disclosures: string[] };
  summary: Record<string, unknown>;
  defectsSummary: string;
}): { systemPrompt: string; userPrompt: string } {
  const userPrompt = [
    `确定性质量结论：${input.deterministicConclusion}`,
    `质量门禁：${input.gate.passed ? "通过" : "未通过"}`,
    `阻断项：${input.gate.blockers.join("；") || "无"}`,
    `披露项：${input.gate.disclosures.join("；") || "无"}`,
    `统计摘要：${truncateText(JSON.stringify(input.summary), 4000)}`,
    "缺陷列表（defectId / 分类 / 严重度 / 标题 / 描述）：",
    truncateText(input.defectsSummary || "无", 8000),
    "",
    "请输出与确定性结论一致的质量结论叙述与缺陷修复建议。"
  ].join("\n");
  return { systemPrompt: QUALITY_ASSESSMENT_SYSTEM_PROMPT, userPrompt };
}
