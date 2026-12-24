import type { Priority } from "../base/types.js";
import type { TestCycle, TestDimension } from "../../knowledge/index.js";
import { loadKnowledge } from "../../knowledge/index.js";
import { CURRENT_DSL_LABEL } from "../../knowledge/dsl-capabilities.js";
import { normalizeText, padNumber, uniqueStrings } from "../base/text.js";
import { decideAutomatable } from "./case-generator.js";
import {
  featurePageMap,
  featureText,
  findDownload,
  findUpload,
  flattenFeatures,
  hasLowConfidenceControl,
  isDeleteFeature,
  isWriteFeature,
  matchFeatureToPage,
  matchInput,
  matchPrimaryButton,
  matchTextAnchor,
  matchedSecurityCapabilities
} from "./rule-engine.js";
import type {
  ExploredPage,
  PageExploration,
  RequirementAnalysis,
  RequirementFeature,
  RequirementModule,
  RetestRequest,
  ScenarioExclusion,
  TestScenario
} from "./types.js";

export interface AiTestDesignSuggestion {
  scenarios: Array<{
    featureId: string;
    dimension: TestDimension;
    title: string;
    description: string;
    preconditions?: string[];
    stepsText?: string[];
    expectedResults: string[];
    priority?: Priority;
    risk?: "safe" | "caution" | "destructive";
  }>;
  exclusions: Array<{ featureId: string; dimension: TestDimension; reason: string }>;
  warnings: string[];
}

export interface GenerateScenariosInput {
  analysis: RequirementAnalysis;
  exploration: PageExploration;
  round: number;
  retestRequest?: RetestRequest;
  existingScenarios?: TestScenario[];
  existingExclusions?: ScenarioExclusion[];
  uploadFixturePaths?: string[];
  aiSuggestion?: AiTestDesignSuggestion;
}

export interface GenerateScenariosResult {
  scenarios: TestScenario[];
  exclusions: ScenarioExclusion[];
  warnings: string[];
  /** Low-confidence control matching disclosures, also surfaced in the design gate. */
  controlMatchingWarnings: string[];
  stats: {
    newScenarios: number;
    aiScenariosAdded: number;
    aiExclusionsAdded: number;
    retestScenariosAdded: number;
    existingScenarios: number;
  };
}

export function generateScenarios(input: GenerateScenariosInput): GenerateScenariosResult {
  const knowledge = loadKnowledge();
  const { analysis, exploration, round } = input;
  const uploadFixturePaths = input.uploadFixturePaths ?? [];
  const warnings: string[] = [];
  const controlMatchingWarnings: string[] = [];
  const scenarios: TestScenario[] = (input.existingScenarios ?? []).map((scenario) => ({ ...scenario }));
  const exclusions: ScenarioExclusion[] = (input.existingExclusions ?? []).map((item) => ({ ...item }));
  const existingScenarioKeys = new Set(scenarios.map((item) => scenarioDedupeKey(item.featureId, item.dimension, item.title)));
  const existingExclusionKeys = new Set(exclusions.map((item) => `${item.featureId}|${item.dimension}`));
  const existingIds = new Set(scenarios.map((item) => item.scenarioId).filter((id) => id.length > 0));
  const featurePages = featurePageMap(analysis, exploration);
  const featuresById = new Map(flattenFeatures(analysis).map((item) => [item.feature.featureId, item]));
  const existingCount = scenarios.length;
  let newScenarios = 0;
  let aiScenariosAdded = 0;
  let aiExclusionsAdded = 0;
  let retestScenariosAdded = 0;

  const priorityOf = (feature: RequirementFeature, requirement: RequirementModule): Priority => requirement.priority;
  const baseDslRisk = (feature: RequirementFeature): "safe" | "caution" | "destructive" => {
    if (isDeleteFeature(feature)) return "destructive";
    if (isWriteFeature(feature)) return "caution";
    return "safe";
  };

  const hasScenario = (featureId: string, dimension: TestDimension): boolean =>
    scenarios.some((item) => item.featureId === featureId && item.dimension === dimension);
  const hasExclusion = (featureId: string, dimension: TestDimension): boolean =>
    exclusions.some((item) => item.featureId === featureId && item.dimension === dimension);

  const addExclusion = (
    featureId: string,
    dimension: TestDimension,
    reason: string,
    source: ScenarioExclusion["source"] = "knowledge"
  ): void => {
    const key = `${featureId}|${dimension}`;
    if (existingExclusionKeys.has(key) || hasScenario(featureId, dimension)) return;
    existingExclusionKeys.add(key);
    exclusions.push({ featureId, dimension, reason, ...(source !== undefined ? { source } : {}) });
  };

  interface AddScenarioInput {
    feature: RequirementFeature;
    requirement: RequirementModule;
    page?: ExploredPage;
    dimension: TestDimension;
    title: string;
    description: string;
    priority?: Priority;
    risk?: "safe" | "caution" | "destructive";
    cycle?: TestCycle;
    source?: TestScenario["source"];
    sourceRefs?: string[];
    stepsText?: string[];
    expectedResults?: string[];
    preconditions?: string[];
    /** Explicit unsupported decision from knowledge templates. */
    automatable?: boolean;
    unsupportedReason?: string;
    /** Retest gap requires business-level assertions on the generated case. */
    requiresBusinessAssertion?: boolean;
    preferPage?: boolean;
    countAs?: "normal" | "ai" | "retest";
  }

  const addScenario = (item: AddScenarioInput): boolean => {
    const key = scenarioDedupeKey(item.feature.featureId, item.dimension, item.title);
    if (existingScenarioKeys.has(key)) return false;
    const cycle: TestCycle = item.cycle ?? "N/A";
    const risk = item.risk ?? baseDslRisk(item.feature);
    const priority = item.priority ?? priorityOf(item.feature, item.requirement);
    let automatable: boolean;
    let unsupportedReason: string | undefined;
    if (item.automatable === false) {
      automatable = false;
      unsupportedReason = item.unsupportedReason ?? `当前 ${CURRENT_DSL_LABEL} 不支持该场景自动执行`;
    } else {
      const decision = decideAutomatable({
        dimension: item.dimension,
        cycle,
        title: item.title,
        risk,
        feature: item.feature,
        requirement: item.requirement,
        ...(item.page !== undefined ? { page: item.page } : {}),
        uploadFixturePaths
      });
      automatable = decision.automatable;
      if (decision.unsupportedReason !== undefined) unsupportedReason = decision.unsupportedReason;
    }
    const scenario: TestScenario = {
      scenarioId: "",
      featureId: item.feature.featureId,
      requirementId: item.requirement.requirementId,
      ...(item.page !== undefined ? { pageId: item.page.pageId } : {}),
      dimension: item.dimension,
      title: item.title,
      description: item.description,
      priority,
      risk,
      automatable,
      cycle,
      source: item.source ?? "requirement"
    };
    if (item.sourceRefs && item.sourceRefs.length > 0) scenario.sourceRefs = uniqueStrings(item.sourceRefs);
    if (item.preconditions && item.preconditions.length > 0) scenario.preconditions = [...item.preconditions];
    if (item.stepsText && item.stepsText.length > 0) scenario.stepsText = [...item.stepsText];
    if (item.expectedResults && item.expectedResults.length > 0) scenario.expectedResults = [...item.expectedResults];
    if (unsupportedReason !== undefined) scenario.unsupportedReason = unsupportedReason;
    if (item.requiresBusinessAssertion === true) scenario.requiresBusinessAssertion = true;
    scenarios.push(scenario);
    existingScenarioKeys.add(key);
    if (item.countAs === "ai") aiScenariosAdded += 1;
    else if (item.countAs === "retest") retestScenariosAdded += 1;
    else newScenarios += 1;
    return true;
  };

  // Retest gaps from the quality agent: add missing scenarios for the gaps.
  if (input.retestRequest) {
    for (const gap of input.retestRequest.gaps) {
      const flat = featuresById.get(gap.featureId);
      if (!flat) {
        warnings.push(`补测请求 ${input.retestRequest.requestId} 引用了不存在的功能点 ${gap.featureId}，已忽略该缺口`);
        continue;
      }
      const route =
        gap.route !== undefined
          ? gap.route
          : gap.requiresBusinessAssertion === true
            ? "assertion_upgrade"
            : "design";
      if (route === "reexecute" || route === "manual") {
        warnings.push(
          `补测请求 ${input.retestRequest.requestId} 的缺口「${gap.missingScenario}」路由为 ${route}，需重新执行或人工处理，不在测试设计阶段生成新场景`
        );
        continue;
      }
      const dimension: TestDimension =
        gap.category === "execution" ? gap.sourceDimension ?? "functional" : gap.category;
      const assertionUpgrade = route === "assertion_upgrade" || gap.requiresBusinessAssertion === true;
      if (!assertionUpgrade && (hasScenario(gap.featureId, dimension) || hasExclusion(gap.featureId, dimension))) {
        warnings.push(
          `补测请求 ${input.retestRequest.requestId} 的缺口「${gap.missingScenario}」对应功能点 ${gap.featureId} 的 ${dimension} 维度已有场景或排除项，未重复生成场景`
        );
        continue;
      }
      if (assertionUpgrade && hasExclusion(gap.featureId, dimension)) {
        warnings.push(
          `补测请求 ${input.retestRequest.requestId} 的缺口「${gap.missingScenario}」对应功能点 ${gap.featureId} 的 ${dimension} 维度已有排除项，无法生成断言增强场景`
        );
        continue;
      }
      const page = featurePages.get(gap.featureId);
      const { requirement, feature } = flat;
      const cycle: TestCycle =
        dimension === "data_consistency" ? (isDeleteFeature(feature) ? "D-CYCLE" : "P-CYCLE") : "N/A";
      addScenario({
        feature,
        requirement,
        ...(page !== undefined ? { page } : {}),
        dimension,
        title: gap.missingScenario,
        description: `补测请求 ${input.retestRequest.requestId}：${gap.missingScenario}`,
        priority: gap.priority ?? requirement.priority,
        risk: baseDslRisk(feature),
        cycle,
        source: "retest",
        sourceRefs: [`retest:${input.retestRequest.requestId}`],
        expectedResults: [`${gap.missingScenario} 符合预期`],
        ...(assertionUpgrade ? { requiresBusinessAssertion: true } : {}),
        countAs: "retest"
      });
    }
  }

  for (const { requirement, feature } of flattenFeatures(analysis)) {
    const page = featurePages.get(feature.featureId);
    const matched = matchFeatureToPage(requirement, feature, exploration.pages);
    const caps = matchedSecurityCapabilities(requirement, feature, page);
    const text = featureText(requirement, feature);
    const inputMatch = matchInput(page, text);
    const buttonMatch = matchPrimaryButton(page, text);
    const anchorMatch = matchTextAnchor(page, text);
    const uploadElement = findUpload(page);
    const downloadElement = findDownload(page);
    const isUploadFeature = uploadElement !== undefined && caps.some((rule) => rule.capability === "upload");
    const isDownloadFeature = downloadElement !== undefined;
    const isDelete = isDeleteFeature(feature);
    // Delete features share the page with other controls; never borrow another
    // feature's input/button to fabricate exception/boundary scenarios for them.
    const shareControls = !(isUploadFeature || isDownloadFeature || isDelete);
    const inputElement = shareControls ? inputMatch.element : undefined;
    const button = shareControls ? buttonMatch.element : undefined;
    const hasPermissionTrigger = feature.roles.length > 0 || caps.some((rule) => rule.capability === "permission");
    const pageLabel = page ? `页面 ${page.name}` : "未匹配页面";
    const deleteExclusionReason = "删除类高风险功能默认不生成异常/边界输入自动场景，需单独审批与人工设计";
    const lowConfidenceNotes: string[] = [];
    if (shareControls) {
      if (hasLowConfidenceControl(inputMatch) && (isWriteFeature(feature) || inputMatch.code !== "no_match")) {
        lowConfidenceNotes.push(`输入框：${inputMatch.reason}`);
      }
      if (hasLowConfidenceControl(buttonMatch)) {
        lowConfidenceNotes.push(`主操作按钮：${buttonMatch.reason}`);
      }
      if (lowConfidenceNotes.length > 0) {
        const message = `功能「${feature.name}」控件匹配置信度不足，未自动选择低置信度控件（${lowConfidenceNotes.join("；")}）`;
        warnings.push(message);
        controlMatchingWarnings.push(message);
      }
    }
    const lowConfidenceControlReason =
      lowConfidenceNotes.length > 0 ? `控件匹配置信度不足，未自动选择控件（${lowConfidenceNotes.join("；")}）` : undefined;

    // 1. functional (normal flow)
    addScenario({
      feature,
      requirement,
      ...(page !== undefined ? { page } : {}),
      dimension: "functional",
      title: `${feature.name} - 正常流程`,
      description: feature.description || `验证「${feature.name}」正常业务流程可完成并给出预期反馈`,
      risk: baseDslRisk(feature),
      source: "requirement",
      sourceRefs: feature.sourceRefs,
      stepsText: [`打开${pageLabel}`, `执行「${feature.name}」的正常操作`, "观察页面反馈"],
      expectedResults: [`「${feature.name}」操作完成且页面反馈符合预期`]
    });

    // 2. exception (empty submit keeps page usable)
    if (inputElement && button) {
      for (const rule of knowledge.boundary.rules.filter((item) => item.dimension === "exception")) {
        addScenario({
          feature,
          requirement,
          ...(page !== undefined ? { page } : {}),
          dimension: "exception",
          title: rule.title,
          description: rule.description,
          risk: "safe",
          source: "knowledge",
          sourceRefs: [`knowledge:boundary-rules#${rule.id}`],
          stepsText: [`打开${pageLabel}`, `不填写「${inputElement.label}」直接触发「${button.label}」`, "观察页面反馈"],
          expectedResults: [rule.description],
          ...(rule.automatable ? {} : { automatable: false, unsupportedReason: rule.unsupportedReason ?? "需要业务文案断言" })
        });
      }
    } else {
      addExclusion(
        feature.featureId,
        "exception",
        isDelete
          ? deleteExclusionReason
          : isUploadFeature
            ? knowledge.boundary.exclusions.uploadOnly ?? knowledge.boundary.exclusions.noInput ?? "不涉及文本输入"
            : lowConfidenceControlReason ??
                knowledge.boundary.exclusions.noInput ??
                "该功能不涉及文本输入，异常输入场景不适用"
      );
    }

    // 3. boundary (long input + special characters)
    if (inputElement && button) {
      for (const rule of knowledge.boundary.rules.filter((item) => item.dimension === "boundary")) {
        addScenario({
          feature,
          requirement,
          ...(page !== undefined ? { page } : {}),
          dimension: "boundary",
          title: rule.title,
          description: rule.description,
          risk: "safe",
          source: "knowledge",
          sourceRefs: [`knowledge:boundary-rules#${rule.id}`],
          stepsText: [`打开${pageLabel}`, `在「${inputElement.label}」输入边界数据`, `触发「${button.label}」`, "观察页面反馈"],
          expectedResults: [rule.description],
          ...(rule.automatable ? {} : { automatable: false, unsupportedReason: rule.unsupportedReason ?? "需要业务文案断言" })
        });
      }
    } else {
      addExclusion(
        feature.featureId,
        "boundary",
        isDelete
          ? deleteExclusionReason
          : isUploadFeature
            ? knowledge.boundary.exclusions.uploadOnly ?? knowledge.boundary.exclusions.noInput ?? "不涉及文本输入"
            : lowConfidenceControlReason ??
                knowledge.boundary.exclusions.noInput ??
                "该功能不涉及文本输入，边界输入场景不适用"
      );
    }

    // 4. permission
    if (hasPermissionTrigger) {
      const permissionRule = knowledge.securityTriggers.capabilities.find((rule) => rule.capability === "permission");
      for (const template of permissionRule?.scenarios ?? []) {
        addScenario({
          feature,
          requirement,
          ...(page !== undefined ? { page } : {}),
          dimension: "permission",
          title: template.title,
          description: template.description,
          risk: "safe",
          source: "knowledge",
          sourceRefs: ["knowledge:security-rules#permission"],
          expectedResults: [template.description],
          automatable: false,
          unsupportedReason: template.unsupportedReason ?? "需要独立测试账号与角色上下文"
        });
      }
    } else {
      addExclusion(feature.featureId, "permission", "需求未声明角色/权限差异，页面未发现权限入口");
    }

    // 5. security (triggered by page capability; permission templates belong to the permission dimension only)
    const securityCaps = caps.filter((capability) => capability.capability !== "permission");
    if (securityCaps.length > 0) {
      for (const capability of securityCaps) {
        for (const template of capability.scenarios) {
          addScenario({
            feature,
            requirement,
            ...(page !== undefined ? { page } : {}),
            dimension: "security",
            title: template.title,
            description: template.description,
            risk: "safe",
            source: "knowledge",
            sourceRefs: [`knowledge:security-rules#${capability.capability}`],
            expectedResults: [template.description],
            automatable: template.automatable,
            unsupportedReason: template.unsupportedReason ?? "需要安全断言能力"
          });
        }
      }
    } else if (hasPermissionTrigger) {
      addExclusion(feature.featureId, "security", "角色权限/越权安全场景已在 permission 维度覆盖，避免重复场景");
    } else {
      addExclusion(feature.featureId, "security", "功能与页面未触发登录、权限、上传、下载、输入或数据操作等安全检查能力");
    }

    // 6. business_logic (rules and flows)
    let businessLogicAdded = false;
    if (feature.flow && feature.flow.length > 0) {
      businessLogicAdded =
        addScenario({
          feature,
          requirement,
          ...(page !== undefined ? { page } : {}),
          dimension: "business_logic",
          title: `${feature.name} - 业务流程顺序（${feature.flow.join(" → ")}）`,
          description: `验证业务流程按顺序流转：${feature.flow.join(" → ")}`,
          risk: baseDslRisk(feature),
          source: "requirement",
          sourceRefs: feature.sourceRefs,
          expectedResults: ["流程按定义顺序流转，跳步或逆序操作被拒绝"],
          automatable: false,
          unsupportedReason: "多步流程状态流转断言需要数据/接口级核对，DSL v0.4 暂不支持"
        }) || businessLogicAdded;
    }
    for (const rule of feature.businessRules.slice(0, 2)) {
      businessLogicAdded =
        addScenario({
          feature,
          requirement,
          ...(page !== undefined ? { page } : {}),
          dimension: "business_logic",
          title: `违反业务规则：${rule.description}`,
          description: `验证未满足业务规则「${rule.description}」时系统拒绝操作并给出合理提示`,
          risk: baseDslRisk(feature),
          source: "requirement",
          sourceRefs: rule.sourceRefs ?? feature.sourceRefs,
          expectedResults: [`系统拒绝违反规则「${rule.description}」的操作并给出提示`],
          automatable: false,
          unsupportedReason: "业务规则校验断言需要明确提示文案或数据核对，DSL v0.4 暂不支持"
        }) || businessLogicAdded;
    }
    if (!businessLogicAdded && !hasScenario(feature.featureId, "business_logic")) {
      addExclusion(feature.featureId, "business_logic", "需求未定义业务规则或业务流程");
    }

    // 7. data_consistency (P-CYCLE / D-CYCLE)
    const uploadCapability = isUploadFeature;
    if (isDeleteFeature(feature)) {
      addScenario({
        feature,
        requirement,
        ...(page !== undefined ? { page } : {}),
        dimension: "data_consistency",
        title: `${feature.name} - 删除后重新读取（D-CYCLE）`,
        description: "删除数据后重新进入页面，验证数据不再出现",
        risk: "destructive",
        cycle: "D-CYCLE",
        source: "knowledge",
        sourceRefs: ["knowledge:test-patterns#cycles"],
        expectedResults: ["删除后重新读取列表/详情，目标数据不再出现"],
        automatable: false,
        unsupportedReason: "删除后校验（D-CYCLE）需要审批与数据清理策略，不生成默认自动用例"
      });
    } else if (isWriteFeature(feature) && !uploadCapability) {
      addScenario({
        feature,
        requirement,
        ...(page !== undefined ? { page } : {}),
        dimension: "data_consistency",
        title: `${feature.name} - 写入后重新读取（P-CYCLE）`,
        description: "写入数据后重新进入页面，验证数据已持久化且读取一致",
        risk: baseDslRisk(feature),
        cycle: "P-CYCLE",
        source: "knowledge",
        sourceRefs: ["knowledge:test-patterns#cycles"],
        stepsText: [`打开${pageLabel}`, "填写并提交数据", "重新进入页面读取写入结果"],
        expectedResults: ["重新进入页面后可读取到刚写入的数据"]
      });
    } else if (uploadCapability) {
      addExclusion(feature.featureId, "data_consistency", "上传类功能无文本字段写入点，文件落盘与校验场景由安全维度覆盖");
    } else {
      addExclusion(feature.featureId, "data_consistency", "只读功能不涉及写入后持久化验证");
    }

    // 8. compatibility (not applicable without multi-browser environment)
    addExclusion(feature.featureId, "compatibility", "未配置多浏览器/分辨率兼容性执行环境，DSL v0.4 不支持兼容性矩阵");

    // 9. ux (key control visible)
    if (page && (button || anchorMatch.element)) {
      addScenario({
        feature,
        requirement,
        page,
        dimension: "ux",
        title: "关键操作控件可见且文案可识别",
        description: `页面「${page.name}」加载后关键交互控件可见且文案清晰`,
        risk: "safe",
        source: "knowledge",
        sourceRefs: ["knowledge:page-patterns#templates"],
        expectedResults: ["关键操作控件在页面上可见"]
      });
    } else {
      addExclusion(
        feature.featureId,
        "ux",
        page && hasLowConfidenceControl(buttonMatch)
          ? `未发现与功能匹配的关键操作控件（${buttonMatch.reason}），低置信度不自动选择控件`
          : "未匹配到页面或页面未发现可检查的关键交互控件"
      );
    }
  }

  // AI suggestions: advisory, validated and merged after deterministic scenarios.
  if (input.aiSuggestion) {
    for (const suggestion of input.aiSuggestion.scenarios) {
      const flat = featuresById.get(suggestion.featureId);
      if (!flat) {
        warnings.push(`AI 建议场景引用了不存在的功能点 ${suggestion.featureId}，已忽略`);
        continue;
      }
      const page = featurePages.get(suggestion.featureId);
      const { requirement, feature } = flat;
      addScenario({
        feature,
        requirement,
        ...(page !== undefined ? { page } : {}),
        dimension: suggestion.dimension,
        title: suggestion.title,
        description: suggestion.description,
        ...(suggestion.priority !== undefined ? { priority: suggestion.priority } : {}),
        ...(suggestion.risk !== undefined ? { risk: suggestion.risk } : {}),
        ...(suggestion.preconditions !== undefined ? { preconditions: suggestion.preconditions } : {}),
        ...(suggestion.stepsText !== undefined ? { stepsText: suggestion.stepsText } : {}),
        ...(suggestion.expectedResults.length > 0 ? { expectedResults: suggestion.expectedResults } : {}),
        source: "ai",
        sourceRefs: ["ai:test-design"],
        countAs: "ai"
      });
    }
    for (const exclusion of input.aiSuggestion.exclusions) {
      if (!featuresById.has(exclusion.featureId)) continue;
      if (hasScenario(exclusion.featureId, exclusion.dimension)) continue;
      const key = `${exclusion.featureId}|${exclusion.dimension}`;
      if (existingExclusionKeys.has(key)) continue;
      existingExclusionKeys.add(key);
      exclusions.push({
        featureId: exclusion.featureId,
        dimension: exclusion.dimension,
        reason: exclusion.reason,
        source: "knowledge"
      });
      aiExclusionsAdded += 1;
    }
    warnings.push(...input.aiSuggestion.warnings);
    if (aiScenariosAdded > 0 || aiExclusionsAdded > 0) {
      warnings.push(
        `AI 测试设计建议补充了 ${aiScenariosAdded} 条测试场景、${aiExclusionsAdded} 条排除原因，属于模型建议，需人工确认`
      );
    }
  }

  // Assign deterministic scenario ids to new scenarios (existing ids stay stable).
  let maxId = 0;
  for (const id of existingIds) {
    const match = /^SC-(\d+)$/.exec(id);
    if (match?.[1]) maxId = Math.max(maxId, Number(match[1]));
  }
  let nextId = maxId;
  for (const scenario of scenarios) {
    if (scenario.scenarioId.length === 0 || (!existingIds.has(scenario.scenarioId) && scenario.scenarioId.startsWith("SC-TMP"))) {
      nextId += 1;
      scenario.scenarioId = `SC-${padNumber(nextId)}`;
    }
  }
  // Ensure every scenario has a unique id even if previous artifacts were malformed.
  const seenIds = new Set<string>();
  for (const scenario of scenarios) {
    if (scenario.scenarioId.length === 0 || seenIds.has(scenario.scenarioId)) {
      nextId += 1;
      scenario.scenarioId = `SC-${padNumber(nextId)}`;
    }
    seenIds.add(scenario.scenarioId);
  }
  if (scenarios.length === existingCount) {
    // no new scenarios
  }

  return {
    scenarios,
    exclusions,
    warnings: uniqueStrings(warnings),
    controlMatchingWarnings: uniqueStrings(controlMatchingWarnings),
    stats: {
      newScenarios,
      aiScenariosAdded,
      aiExclusionsAdded,
      retestScenariosAdded,
      existingScenarios: existingCount
    }
  };
}

function scenarioDedupeKey(featureId: string, dimension: string, title: string): string {
  return `${featureId}|${dimension}|${normalizeText(title)}`;
}
