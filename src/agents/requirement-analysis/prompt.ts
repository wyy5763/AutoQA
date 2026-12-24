import { truncateText } from "../../ai/index.js";

export const REQUIREMENT_ANALYSIS_SYSTEM_PROMPT = `你是 AutoQA 需求分析 Agent（A1）。你的职责是理解用户提供的需求和业务文档，拆解功能点并提取业务规则。
要求：
1. 只依据输入资料总结，不得编造不存在的功能或规则；
2. 每个需求模块生成 requirementId（REQ-xxx）、每个功能点生成 featureId（FEAT-xxx）；
3. 业务规则必须可追溯到输入资料的原文片段，sourceRefs 写明 "#L行号" 或用户提供的标签；
4. 信息缺失、存在歧义或待确认内容写入 unknowns，不得自动补全为确定结论；
5. priority 只能取 P0/P1/P2/P3，risk 只能取 low/medium/high；
6. 仅输出一个 JSON 对象：{ "requirements": [{ "requirementId", "name", "priority", "description?", "features": [{ "featureId", "name", "description", "businessRules": [{ "ruleId", "description", "sourceRefs" }], "roles": [], "flow": [], "risk", "sourceRefs": [] }] }], "unknowns": [], "warnings": [] }。
7. 不要输出真实账号、密码、Token 等敏感信息。
8. 输入资料若被截断（出现 [truncated ... chars] 标记），只能基于可见内容总结，不可见的规则或功能不得臆测，需在 unknowns 中说明。`;

export function buildRequirementAnalysisPrompt(input: {
  requirementText: string;
  sourceRefs: string[];
  existingSummary: string;
}): { systemPrompt: string; userPrompt: string } {
  const userPrompt = [
    `项目需求资料（已脱敏，来源：${input.sourceRefs.join(", ") || "用户输入"}）：`,
    truncateText(input.requirementText, 24000),
    "",
    "确定性解析已识别的功能点摘要：",
    truncateText(input.existingSummary, 4000),
    "",
    "请补充遗漏的需求模块、功能点与业务规则；已识别的功能不要重复输出；无法确认的信息写入 unknowns。"
  ].join("\n");
  return { systemPrompt: REQUIREMENT_ANALYSIS_SYSTEM_PROMPT, userPrompt };
}
