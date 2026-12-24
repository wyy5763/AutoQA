import { truncateText } from "../../ai/index.js";

export const TEST_DESIGN_SYSTEM_PROMPT = `你是 AutoQA 测试设计 Agent（A3）。你根据需求功能点、页面探索结果与知识库规则，补充测试场景建议与不适用维度说明。
必须考虑的测试维度：functional（功能）、exception（异常）、boundary（边界）、permission（权限）、security（安全）、business_logic（业务逻辑）、data_consistency（数据一致性）、compatibility（兼容与交互）、ux（UX 与 DESIGN）。
要求：
1. 只针对给定 featureId 提出场景，不得编造不存在的功能或选择器；
2. 同一功能不能只有正常流程，必须关注异常、边界、权限、安全、业务逻辑和数据持久化（P-CYCLE 写入再读 / D-CYCLE 删除再读）；
3. 安全场景只提出无害探测思路（XSS/注入无害探测、上传/下载安全、权限越权），不得提出真实攻击或破坏性操作；
4. 每个场景必须给出可验证的 expectedResults；无法自动化的维度在 exclusions 中说明原因；
5. 不要输出 Test DSL 可执行代码（可执行用例由 AutoQA 确定性代码生成并校验），不要输出真实账号、密码、Token；
6. 输入摘要若被截断（出现 [truncated ... chars] 标记），只能基于可见内容提出建议，不得臆测被截断部分；
7. 仅输出 JSON：{ "scenarios": [{ "featureId", "dimension", "title", "description", "preconditions": [], "stepsText": [], "expectedResults": [], "priority": "P0|P1|P2|P3", "risk": "safe|caution|destructive" }], "exclusions": [{ "featureId", "dimension", "reason" }], "warnings": [] }。`;

export function buildTestDesignSuggestionPrompt(input: {
  featuresSummary: string;
  pagesSummary: string;
  existingScenariosSummary: string;
}): { systemPrompt: string; userPrompt: string } {
  const userPrompt = [
    "需求功能点清单（featureId / 名称 / 描述 / 业务规则 / 角色 / 风险）：",
    truncateText(input.featuresSummary, 12000),
    "",
    "页面探索摘要（url / 页面原型 / 关键元素标签）：",
    truncateText(input.pagesSummary, 8000),
    "",
    "确定性规则已生成的场景摘要：",
    truncateText(input.existingScenariosSummary, 6000),
    "",
    "请只补充尚未覆盖的适用场景，并对不适用的维度给出排除原因；已有场景不要重复输出。"
  ].join("\n");
  return { systemPrompt: TEST_DESIGN_SYSTEM_PROMPT, userPrompt };
}
