import type {
  SemanticMatchInput,
  SemanticMatchSuggestion
} from "./types.js";

export const DEFAULT_SEMANTIC_THRESHOLD = 0.8;

export function normalizeSemanticSuggestion(
  value: unknown
): SemanticMatchSuggestion | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const featureId =
    typeof record.featureId === "string" && record.featureId.trim().length > 0
      ? record.featureId.trim()
      : undefined;
  const caseId =
    typeof record.caseId === "string" && record.caseId.trim().length > 0
      ? record.caseId.trim()
      : undefined;
  const confidence =
    typeof record.confidence === "number" && Number.isFinite(record.confidence)
      ? record.confidence
      : typeof record.confidence === "string" && record.confidence.trim().length > 0
        ? Number(record.confidence)
        : NaN;
  if (
    featureId === undefined ||
    caseId === undefined ||
    !Number.isFinite(confidence) ||
    confidence < 0 ||
    confidence > 1
  ) {
    return null;
  }
  const suggestion: SemanticMatchSuggestion = {
    featureId,
    caseId,
    confidence: Number(confidence.toFixed(3))
  };
  if (typeof record.requirementId === "string" && record.requirementId.length > 0) {
    suggestion.requirementId = record.requirementId;
  } else if (record.requirementId === null) {
    suggestion.requirementId = null;
  }
  if (typeof record.reason === "string" && record.reason.trim().length > 0) {
    suggestion.reason = record.reason.trim();
  }
  if (typeof record.source === "string" && record.source.trim().length > 0) {
    suggestion.source = record.source.trim();
  }
  if (record.confirmed === true) suggestion.confirmed = true;
  else if (record.confirmed === false) suggestion.confirmed = false;
  if (typeof record.confirmedBy === "string" && record.confirmedBy.trim().length > 0) {
    suggestion.confirmedBy = record.confirmedBy.trim();
  } else if (record.confirmedBy === null) {
    suggestion.confirmedBy = null;
  }
  if (typeof record.confirmedAt === "string" && record.confirmedAt.trim().length > 0) {
    suggestion.confirmedAt = record.confirmedAt.trim();
  } else if (record.confirmedAt === null) {
    suggestion.confirmedAt = null;
  }
  return suggestion;
}

/**
 * Builds a deterministic prompt for an external AI model or agent to suggest
 * feature <-> case mappings. Output suggestions are advisory only: callers must
 * validate them with `normalizeSemanticSuggestion` and review unconfirmed items.
 */
export function renderSemanticMatchingPrompt(input: SemanticMatchInput): string {
  const lines: string[] = [];
  lines.push("你是 Web 测试覆盖分析助手。请仅基于给定数据判断页面功能与现有测试用例的语义匹配关系。");
  lines.push("要求：");
  lines.push("1. 只能引用输入中存在的 featureId 和 caseId，不得编造。");
  lines.push("2. 每条建议必须输出 confidence（0-1）和 reason（说明功能、需求、用例步骤/断言之间的对应依据）。");
  lines.push("3. 只输出 JSON：{\"suggestions\":[{\"featureId\":\"PF-001\",\"caseId\":\"TC-001\",\"requirementId\":\"R1\",\"confidence\":0.85,\"reason\":\"...\"}]}");
  lines.push("4. 不要输出 confirmed 字段；你的建议不会直接决定覆盖率，必须由人工确认。");
  lines.push("5. 功能描述可能仅来自控件名称，若信息不足应降低 confidence 或省略该条。");
  lines.push("");
  lines.push("输入数据：");
  lines.push(JSON.stringify(input, null, 2));
  return lines.join("\n");
}
