import { truncateText } from "../../ai/index.js";

export const PAGE_EXPLORATION_SYSTEM_PROMPT = `你是 AutoQA 页面探索 Agent（A2）。现有 Ego Explorer 已经完成页面抓取，你只负责为确定性规则无法判定的 UNKNOWN 页面提供页面原型建议。
可用页面原型：LIST、CRUD、CRUD_LIST、FORM、DETAIL、AUTH、UPLOAD、DOWNLOAD、DASHBOARD、WORKFLOW、UNKNOWN。
要求：
1. 仅根据提供的页面 URL、标题、元素标签判断，不得编造页面能力；
2. 无法判断时返回 UNKNOWN；
3. 不要建议执行任何删除、付款、审批、发布等不可逆操作；
4. 仅输出 JSON：{ "pageTypes": [{ "url": "/path", "pageType": "FORM", "confidence": "high|medium|low", "reason": "..." }], "warnings": [] }。`;

export function buildPageTypeSuggestionPrompt(pages: Array<{ url: string; name: string; labels: string[] }>): {
  systemPrompt: string;
  userPrompt: string;
} {
  const summary = pages
    .map((page) => `- url=${page.url} | name=${page.name} | labels=${page.labels.slice(0, 20).join(", ")}`)
    .join("\n");
  return {
    systemPrompt: PAGE_EXPLORATION_SYSTEM_PROMPT,
    userPrompt: `以下页面的确定性规则无法判断页面原型，请给出页面原型建议：\n${truncateText(summary, 12000)}`
  };
}
