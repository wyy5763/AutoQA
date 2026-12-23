import { normalizeLabel } from "./matching.js";
import type {
  CoverageCaseMatch,
  CoverageMapping,
  CoverageMappingEvidence,
  CoverageMappingInput,
  CoverageMappingReviewStatus,
  CoverageMappingSource,
  CoverageMappingType,
  CoverageThresholds,
  CoverageTrustPolicy,
  NormalizedFeature
} from "./types.js";

export const COVERAGE_MAPPING_TYPES: readonly CoverageMappingType[] = [
  "requirement-id",
  "manual",
  "step-match",
  "assertion-match",
  "text-similarity",
  "semantic-suggestion"
];

export const COVERAGE_MAPPING_SOURCES: readonly CoverageMappingSource[] = [
  "system",
  "user",
  "ai",
  "import"
];

export const COVERAGE_MAPPING_REVIEW_STATUSES: readonly CoverageMappingReviewStatus[] = [
  "confirmed",
  "pending",
  "rejected"
];

/**
 * Conservative default trust policy (P5.3.1):
 * - plain title/tag text similarity is NOT trusted by default; it becomes
 *   `pending` review evidence unless explicitly enabled
 * - deterministic step/assertion matches require a higher threshold (0.65)
 * - legacy `lastResult` / `executions[]` fields are not counted as trusted
 *   execution evidence unless explicitly enabled for legacy projects
 * - pure generic labels (查看/详情/首页/1/...) are never trusted by text
 *   similarity, even when text similarity is enabled
 */
export const DEFAULT_TRUST_POLICY: CoverageTrustPolicy = {
  allowTextSimilarity: false,
  textSimilarityThreshold: 0.72,
  allowStepAssertion: true,
  stepAssertionThreshold: 0.65,
  allowLegacyExecutions: false
};

function validateThreshold(name: keyof CoverageTrustPolicy, value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`Invalid trust policy: ${name} must be a number between 0 and 1`);
  }
  return value;
}

function validateBoolean(name: keyof CoverageTrustPolicy, value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw new Error(`Invalid trust policy: ${name} must be a boolean`);
  }
  return value;
}

export function resolveTrustPolicy(
  input?: Partial<CoverageTrustPolicy> | null
): CoverageTrustPolicy {
  return {
    allowTextSimilarity: validateBoolean(
      "allowTextSimilarity",
      input?.allowTextSimilarity,
      DEFAULT_TRUST_POLICY.allowTextSimilarity
    ),
    textSimilarityThreshold: validateThreshold(
      "textSimilarityThreshold",
      input?.textSimilarityThreshold,
      DEFAULT_TRUST_POLICY.textSimilarityThreshold
    ),
    allowStepAssertion: validateBoolean(
      "allowStepAssertion",
      input?.allowStepAssertion,
      DEFAULT_TRUST_POLICY.allowStepAssertion
    ),
    stepAssertionThreshold: validateThreshold(
      "stepAssertionThreshold",
      input?.stepAssertionThreshold,
      DEFAULT_TRUST_POLICY.stepAssertionThreshold
    ),
    allowLegacyExecutions: validateBoolean(
      "allowLegacyExecutions",
      input?.allowLegacyExecutions,
      DEFAULT_TRUST_POLICY.allowLegacyExecutions
    )
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeSource(value: unknown): CoverageMappingSource {
  if (typeof value !== "string") return "user";
  const normalized = value.trim().toLowerCase();
  if (normalized === "system") return "system";
  if (normalized === "user" || normalized === "human" || normalized === "manual" || normalized === "reviewer") {
    return "user";
  }
  if (normalized === "ai" || normalized === "llm" || normalized === "model" || normalized === "semantic") {
    return "ai";
  }
  if (normalized === "import" || normalized === "imported" || normalized === "external") {
    return "import";
  }
  return "user";
}

function normalizeReviewStatus(value: unknown): CoverageMappingReviewStatus | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "confirmed" || normalized === "pending" || normalized === "rejected") {
    return normalized;
  }
  return null;
}

function normalizeNullableText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseEvidence(value: unknown): CoverageMappingEvidence[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const evidence: CoverageMappingEvidence[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const type = typeof item.type === "string" ? item.type.trim() : "";
    if (type.length === 0) continue;
    const description =
      typeof item.description === "string" && item.description.trim().length > 0
        ? item.description.trim()
        : type;
    const entry: CoverageMappingEvidence = { type, description };
    if (typeof item.source === "string" && item.source.trim().length > 0) {
      entry.source = item.source.trim();
    }
    if (typeof item.score === "number" && Number.isFinite(item.score)) {
      entry.score = item.score;
    }
    evidence.push(entry);
  }
  return evidence.length > 0 ? evidence : undefined;
}

/**
 * Runtime parser for explicit mappings loaded from JSON or passed via API.
 * Returns null for entries missing featureId/caseId or carrying invalid enums.
 */
export function parseMappingInput(value: unknown): CoverageMappingInput | null {
  if (!isRecord(value)) return null;
  const featureId =
    typeof value.featureId === "string" && value.featureId.trim().length > 0
      ? value.featureId.trim()
      : undefined;
  const caseId =
    typeof value.caseId === "string" && value.caseId.trim().length > 0
      ? value.caseId.trim()
      : undefined;
  if (featureId === undefined || caseId === undefined) return null;
  const input: CoverageMappingInput = { featureId, caseId };
  if (value.mappingType !== undefined && value.mappingType !== null) {
    if (
      typeof value.mappingType !== "string" ||
      !(COVERAGE_MAPPING_TYPES as readonly string[]).includes(value.mappingType.trim())
    ) {
      return null;
    }
    input.mappingType = value.mappingType.trim() as CoverageMappingType;
  }
  if (value.mappingConfidence !== undefined && value.mappingConfidence !== null) {
    const confidence =
      typeof value.mappingConfidence === "number"
        ? value.mappingConfidence
        : typeof value.mappingConfidence === "string" && value.mappingConfidence.trim().length > 0
          ? Number(value.mappingConfidence)
          : NaN;
    if (!Number.isFinite(confidence)) return null;
    input.mappingConfidence = Math.min(1, Math.max(0, confidence));
  }
  if (typeof value.source === "string" && value.source.trim().length > 0) {
    input.source = value.source.trim();
  }
  if (value.reviewStatus !== undefined && value.reviewStatus !== null) {
    const status = normalizeReviewStatus(value.reviewStatus);
    if (!status) return null;
    input.reviewStatus = status;
  }
  if (value.confirmedBy === null) input.confirmedBy = null;
  else if (typeof value.confirmedBy === "string") {
    input.confirmedBy = normalizeNullableText(value.confirmedBy);
  }
  if (value.confirmedAt === null) input.confirmedAt = null;
  else if (typeof value.confirmedAt === "string") {
    input.confirmedAt = normalizeNullableText(value.confirmedAt);
  }
  if (typeof value.reason === "string" && value.reason.trim().length > 0) {
    input.reason = value.reason.trim();
  }
  const evidence = parseEvidence(value.mappingEvidence);
  if (evidence) input.mappingEvidence = evidence;
  return input;
}

export function normalizeMapping(input: CoverageMappingInput): CoverageMapping {
  const source = normalizeSource(input.source);
  const mappingType = input.mappingType ?? "manual";
  const reviewStatus =
    normalizeReviewStatus(input.reviewStatus) ?? (source === "ai" ? "pending" : "confirmed");
  const confidence =
    typeof input.mappingConfidence === "number" && Number.isFinite(input.mappingConfidence)
      ? Math.min(1, Math.max(0, input.mappingConfidence))
      : 1;
  const evidence: CoverageMappingEvidence[] =
    input.mappingEvidence && input.mappingEvidence.length > 0
      ? input.mappingEvidence.map((item) => ({ ...item }))
      : [
          {
            type: "manual",
            description:
              input.reason ??
              `显式声明映射：${input.featureId} ↔ ${input.caseId}（未确认的 AI 映射不会计入正式统计）`,
            source
          }
        ];
  return {
    featureId: input.featureId.trim(),
    caseId: input.caseId.trim(),
    mappingType,
    mappingConfidence: Number(confidence.toFixed(3)),
    mappingEvidence: evidence,
    source,
    reviewStatus,
    confirmedBy: reviewStatus === "confirmed" ? normalizeNullableText(input.confirmedBy) : normalizeNullableText(input.confirmedBy),
    confirmedAt: reviewStatus === "confirmed" ? normalizeNullableText(input.confirmedAt) : normalizeNullableText(input.confirmedAt)
  };
}

const GENERALIZED_LABELS = new Set([
  "查看",
  "查看详情",
  "详情",
  "首页",
  "主页",
  "返回",
  "更多",
  "按钮",
  "操作",
  "编辑",
  "删除",
  "移除",
  "新增",
  "添加",
  "修改",
  "更新",
  "保存",
  "提交",
  "取消",
  "确认",
  "确定",
  "查询",
  "搜索",
  "筛选",
  "重置",
  "刷新",
  "导出",
  "导入",
  "下载",
  "上传",
  "登录",
  "退出",
  "退出登录",
  "登出",
  "关闭",
  "打开",
  "展开",
  "折叠",
  "新建",
  "复制",
  "全选",
  "列表",
  "表格",
  "菜单",
  "页签",
  "链接",
  "输入",
  "输入框",
  "接口",
  "是",
  "否",
  "好",
  "上一页",
  "下一页",
  "状态",
  "类型",
  "名称",
  "标题",
  "时间",
  "日期",
  "排序",
  "序号",
  "编号",
  "备注",
  "描述",
  "内容",
  "结果",
  "原因",
  "上传者",
  "上传时间",
  "创建时间",
  "更新时间",
  "操作人",
  "作品名称",
  "评分",
  "票数",
  "view",
  "detail",
  "details",
  "home",
  "index",
  "button",
  "btn",
  "menu",
  "link",
  "tab",
  "input",
  "ok",
  "confirm",
  "cancel",
  "save",
  "submit",
  "delete",
  "remove",
  "edit",
  "add",
  "create",
  "update",
  "search",
  "query",
  "filter",
  "reset",
  "refresh",
  "export",
  "import",
  "download",
  "upload",
  "login",
  "logout",
  "close",
  "open",
  "yes",
  "no",
  "action",
  "more",
  "back",
  "previous",
  "next",
  "page",
  "list",
  "table",
  "form",
  "id",
  "name",
  "title",
  "type",
  "status",
  "time",
  "date",
  "remark",
  "description",
  "result",
  "reason"
]);

/**
 * Pure type / generic labels (查看/详情/首页/按钮/数字/...): their text
 * similarity to case titles is not evidence of coverage and must be reviewed.
 */
export function isGeneralizedLabel(label: unknown): boolean {
  const normalized = normalizeLabel(label);
  if (normalized.length === 0) return true;
  if (/^\d+$/.test(normalized)) return true;
  if (normalized.length <= 1) return true;
  if (GENERALIZED_LABELS.has(normalized)) return true;
  const stripped = normalized.replace(
    /(按钮|菜单|链接|页签|输入框|控件|button|btn|menu|link|tab|input)$/i,
    ""
  );
  return stripped.length > 0 && stripped !== normalized && GENERALIZED_LABELS.has(stripped);
}

export function mappingTypePriority(type: CoverageMappingType): number {
  switch (type) {
    case "requirement-id":
      return 6;
    case "manual":
      return 5;
    case "step-match":
      return 4;
    case "assertion-match":
      return 3;
    case "text-similarity":
      return 2;
    case "semantic-suggestion":
    default:
      return 1;
  }
}

export function mappingTypeLabel(type: CoverageMappingType): string {
  switch (type) {
    case "requirement-id":
      return "需求关联";
    case "manual":
      return "人工映射";
    case "step-match":
      return "步骤匹配";
    case "assertion-match":
      return "断言匹配";
    case "text-similarity":
      return "文本相似";
    case "semantic-suggestion":
      return "语义建议";
    default:
      return type;
  }
}

function reviewRank(status: CoverageMappingReviewStatus): number {
  if (status === "confirmed") return 3;
  if (status === "pending") return 2;
  return 1;
}

/**
 * Positive when `candidate` should replace `current` for the same
 * featureId + caseId pair: confirmed > pending > rejected first, then
 * mapping type priority, then confidence.
 */
export function compareMappingPreference(
  candidate: CoverageMapping,
  current: CoverageMapping
): number {
  const rankDiff = reviewRank(candidate.reviewStatus) - reviewRank(current.reviewStatus);
  if (rankDiff !== 0) return rankDiff;
  const priorityDiff = mappingTypePriority(candidate.mappingType) - mappingTypePriority(current.mappingType);
  if (priorityDiff !== 0) return priorityDiff;
  const confidenceDiff = candidate.mappingConfidence - current.mappingConfidence;
  if (confidenceDiff !== 0) return confidenceDiff;
  return 0;
}

export function mergeFeatureMappings(
  existing: CoverageMapping[],
  additions: CoverageMapping[]
): CoverageMapping[] {
  const byKey = new Map<string, CoverageMapping>();
  const order: string[] = [];
  const add = (mapping: CoverageMapping): void => {
    const key = `${mapping.featureId}\u0000${mapping.caseId}`;
    const current = byKey.get(key);
    if (!current) {
      byKey.set(key, mapping);
      order.push(key);
      return;
    }
    if (compareMappingPreference(mapping, current) > 0) {
      byKey.set(key, mapping);
    }
  };
  for (const mapping of existing) add(mapping);
  for (const mapping of additions) add(mapping);
  return order
    .map((key) => byKey.get(key) as CoverageMapping)
    .sort((left, right) => {
      const rankDiff = reviewRank(right.reviewStatus) - reviewRank(left.reviewStatus);
      if (rankDiff !== 0) return rankDiff;
      const priorityDiff = mappingTypePriority(right.mappingType) - mappingTypePriority(left.mappingType);
      if (priorityDiff !== 0) return priorityDiff;
      const confidenceDiff = right.mappingConfidence - left.mappingConfidence;
      if (confidenceDiff !== 0) return confidenceDiff;
      return left.caseId.localeCompare(right.caseId);
    });
}

export interface DeterministicMappingInput {
  feature: NormalizedFeature;
  caseMatches: CoverageCaseMatch[];
  caseTitles: Map<string, { title: string; req: string | null }>;
  requirements: Array<{ id: string; title: string; cases: string[] }>;
  trustPolicy: CoverageTrustPolicy;
  thresholds: CoverageThresholds;
}

/**
 * Builds per-feature mappings from deterministic evidence:
 * requirement-id > step-match > assertion-match > text-similarity.
 * Text similarity is trusted only above the trust threshold and never for
 * generic labels; weaker candidates are recorded as `pending` for review.
 */
export function buildDeterministicMappings(
  input: DeterministicMappingInput
): CoverageMapping[] {
  const { feature, caseMatches, caseTitles, requirements, trustPolicy, thresholds } = input;
  const requirementById = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  const mappings: CoverageMapping[] = [];
  const usedCaseIds = new Set<string>();

  for (const requirementId of feature.requirementIds) {
    const requirement = requirementById.get(requirementId);
    if (!requirement) continue;
    for (const caseId of requirement.cases) {
      if (!caseTitles.has(caseId) || usedCaseIds.has(caseId)) continue;
      usedCaseIds.add(caseId);
      mappings.push({
        featureId: feature.id,
        caseId,
        mappingType: "requirement-id",
        mappingConfidence: 1,
        mappingEvidence: [
          {
            type: "requirement-link",
            description: `功能显式关联需求 ${requirement.id}「${requirement.title}」，需求关联用例 ${caseId}`,
            source: "requirement",
            score: 1
          }
        ],
        source: "system",
        reviewStatus: "confirmed",
        confirmedBy: null,
        confirmedAt: null
      });
    }
  }

  for (const match of caseMatches) {
    if (usedCaseIds.has(match.id)) continue;
    const caseInfo = caseTitles.get(match.id);
    if (!caseInfo) continue;
    const isStep = match.matchSource === "steps";
    const isAssertion = match.matchSource === "assertions";
    if (isStep || isAssertion) {
      const mappingType: CoverageMappingType = isStep ? "step-match" : "assertion-match";
      const trusted =
        trustPolicy.allowStepAssertion &&
        match.score >= trustPolicy.stepAssertionThreshold &&
        match.score >= thresholds.mapped;
      if (!trusted && match.score < thresholds.mapped) continue;
      usedCaseIds.add(match.id);
      const suffix = trusted
        ? ""
        : trustPolicy.allowStepAssertion
          ? "（低于可信阈值，待人工确认）"
          : "（信任策略禁用步骤/断言自动映射，待人工确认）";
      mappings.push({
        featureId: feature.id,
        caseId: match.id,
        mappingType,
        mappingConfidence: match.score,
        mappingEvidence: [
          {
            type: mappingType,
            description: `${isStep ? "步骤" : "断言"}确定性匹配「${feature.label}」↔「${caseInfo.title}」，分数 ${match.score.toFixed(2)}${suffix}`,
            source: "case",
            score: match.score
          }
        ],
        source: "system",
        reviewStatus: trusted ? "confirmed" : "pending",
        confirmedBy: null,
        confirmedAt: null
      });
      continue;
    }
    const generalized = isGeneralizedLabel(feature.label);
    const trusted =
      !generalized &&
      trustPolicy.allowTextSimilarity &&
      match.score >= trustPolicy.textSimilarityThreshold &&
      match.score >= thresholds.mapped;
    if (!trusted && match.score < thresholds.mapped) continue;
    usedCaseIds.add(match.id);
    const description = generalized
      ? `功能标签「${feature.label}」为泛化标签，文本相似度 ${match.score.toFixed(2)} 不作为可信映射`
      : `文本相似度「${feature.label}」↔「${caseInfo.title}」，分数 ${match.score.toFixed(2)}${trusted ? "" : "（低于可信阈值，待人工确认）"}`;
    mappings.push({
      featureId: feature.id,
      caseId: match.id,
      mappingType: "text-similarity",
      mappingConfidence: match.score,
      mappingEvidence: [
        {
          type: generalized ? "generalized-label" : "text-similarity",
          description,
          source: "case",
          score: match.score
        }
      ],
      source: "system",
      reviewStatus: trusted ? "confirmed" : "pending",
      confirmedBy: null,
      confirmedAt: null
    });
  }
  return mappings;
}
