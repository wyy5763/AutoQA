import type { AssertionSpec, TestCase, TestStep } from "../../core/types.js";
import { CURRENT_DSL_LABEL } from "../../knowledge/dsl-capabilities.js";
import type { TestCycle, TestDimension } from "../../knowledge/index.js";
import type { ExploredPage, PageElement, RequirementFeature, RequirementModule } from "./types.js";
import {
  cssTarget,
  featureText,
  findDownload,
  findUpload,
  hasLowConfidenceControl,
  isDeleteFeature,
  isWriteFeature,
  matchInput,
  matchPrimaryButton,
  matchTextAnchor,
  matchedSecurityCapabilities,
  textAnchor,
  type ControlMatch
} from "./rule-engine.js";
import { padNumber, uniqueStrings } from "../base/text.js";

export interface CasePlanInput {
  dimension: TestDimension;
  cycle: TestCycle;
  title: string;
  risk: "safe" | "caution" | "destructive";
  feature: RequirementFeature;
  requirement: RequirementModule;
  page?: ExploredPage;
  uploadFixturePaths?: string[];
  /** Retest gap asks for a business-level assertion on this case. */
  requiresBusinessAssertion?: boolean;
}

type CaseTemplate =
  | { kind: "click-submit"; route: string; input?: PageElement; button: PageElement }
  | { kind: "empty-submit"; route: string; input: PageElement; button: PageElement }
  | { kind: "long-input"; route: string; input: PageElement; button: PageElement }
  | { kind: "persistence"; route: string; input: PageElement; button: PageElement; value: string }
  | { kind: "upload"; route: string; upload: PageElement; button?: PageElement; fixture: string }
  | { kind: "visible"; route: string; target: string }
  | { kind: "unsupported"; reason: string };

const DELETE_UNSUPPORTED = "删除类功能属于高风险操作，需要风险审批与数据清理策略，默认不生成自动执行用例";
const DOWNLOAD_UNSUPPORTED = `${CURRENT_DSL_LABEL} 不支持等待下载完成与下载文件校验（需扩展下载断言能力）`;
const SECURITY_UNSUPPORTED = `安全/权限/业务规则类断言（内容安全/XSS、接口业务码、多账号越权）超出 ${CURRENT_DSL_LABEL} 能力，需人工或扩展 DSL 后执行`;
const STRUCTURAL_ONLY_TAG = "onlyStructuralAssertions";

function hasAuthCapability(requirement: RequirementModule, feature: RequirementFeature, page: ExploredPage | undefined): boolean {
  return matchedSecurityCapabilities(requirement, feature, page).some((rule) => rule.capability === "auth");
}

function lowConfidenceReason(role: string, match: ControlMatch): string {
  return `控件匹配置信度不足（${role}：${match.reason}），未自动选择该控件`;
}

function featureNeedsInput(input: CasePlanInput): boolean {
  if (isWriteFeature(input.feature)) return true;
  return /输入|填写|录入/.test(featureText(input.requirement, input.feature));
}

function planTemplate(input: CasePlanInput): CaseTemplate {
  const page = input.page;
  if (!page) {
    return { kind: "unsupported", reason: "未找到与功能名称匹配的页面，无法生成可执行选择器" };
  }
  const route = page.url;
  if (input.risk === "destructive" || isDeleteFeature(input.feature)) {
    return { kind: "unsupported", reason: DELETE_UNSUPPORTED };
  }
  const featureName = featureText(input.requirement, input.feature);
  const uploadCaps = matchedSecurityCapabilities(input.requirement, input.feature, page).some((rule) => rule.capability === "upload");
  const downloadElement = findDownload(page);
  const uploadElement = findUpload(page);
  const inputMatch = matchInput(page, featureName);
  const buttonMatch = matchPrimaryButton(page, featureName);
  const inputElement = inputMatch.element;
  const button = buttonMatch.element;
  const missingInputReason = hasLowConfidenceControl(inputMatch)
    ? lowConfidenceReason("输入框", inputMatch)
    : "未找到与功能匹配的输入框选择器";
  const missingButtonReason = hasLowConfidenceControl(buttonMatch)
    ? lowConfidenceReason("主操作按钮", buttonMatch)
    : "未找到与功能匹配的主操作按钮选择器，无法完成提交动作";

  if (input.dimension === "functional") {
    if (input.risk !== "safe" && input.cycle === "D-CYCLE") {
      return { kind: "unsupported", reason: DELETE_UNSUPPORTED };
    }
    if (uploadElement && uploadCaps) {
      const fixture = input.uploadFixturePaths?.find((item) => item.trim().length > 0);
      if (!fixture) {
        return { kind: "unsupported", reason: "上传功能需要提供无害上传测试夹具文件（通过 uploadFixturePaths 配置）" };
      }
      return { kind: "upload", route, upload: uploadElement, ...(button !== undefined ? { button } : {}), fixture };
    }
    if (downloadElement) {
      return { kind: "unsupported", reason: DOWNLOAD_UNSUPPORTED };
    }
    if (hasAuthCapability(input.requirement, input.feature, page)) {
      return { kind: "unsupported", reason: `登录认证用例需要专用测试账号与会话上下文（禁止在用例中写入真实密码），${CURRENT_DSL_LABEL} 暂不支持` };
    }
    if (!button) {
      if (hasLowConfidenceControl(buttonMatch)) {
        return { kind: "unsupported", reason: `${missingButtonReason}，无法完成提交动作` };
      }
      if (inputElement) {
        return { kind: "unsupported", reason: "未找到与功能匹配的主操作按钮选择器，无法完成提交动作" };
      }
      return { kind: "unsupported", reason: "页面未发现可执行的主操作控件选择器" };
    }
    if (!inputElement && featureNeedsInput(input) && inputMatch.code !== "no_element") {
      return { kind: "unsupported", reason: `${missingInputReason}，无法生成可靠的功能用例` };
    }
    return {
      kind: "click-submit",
      route,
      ...(inputElement !== undefined ? { input: inputElement } : {}),
      button
    };
  }

  if (input.dimension === "exception") {
    if (!inputElement || !button) {
      const reasons: string[] = [];
      if (!inputElement && hasLowConfidenceControl(inputMatch)) reasons.push(lowConfidenceReason("输入框", inputMatch));
      if (!button && hasLowConfidenceControl(buttonMatch)) reasons.push(lowConfidenceReason("主操作按钮", buttonMatch));
      return {
        kind: "unsupported",
        reason:
          reasons.length > 0
            ? `${reasons.join("；")}，异常输入场景无法自动执行`
            : "该功能不涉及文本输入与提交控件，异常输入场景不适用"
      };
    }
    return { kind: "empty-submit", route, input: inputElement, button };
  }

  if (input.dimension === "boundary") {
    const isLongInput = /超长|长度|256/.test(input.title);
    if (!isLongInput) {
      return { kind: "unsupported", reason: `需求未给出可确定的业务提示文案，${CURRENT_DSL_LABEL} 无法自动生成该边界场景的业务文案断言` };
    }
    if (!inputElement || !button) {
      const reasons: string[] = [];
      if (!inputElement && hasLowConfidenceControl(inputMatch)) reasons.push(lowConfidenceReason("输入框", inputMatch));
      if (!button && hasLowConfidenceControl(buttonMatch)) reasons.push(lowConfidenceReason("主操作按钮", buttonMatch));
      return {
        kind: "unsupported",
        reason:
          reasons.length > 0
            ? `${reasons.join("；")}，边界输入场景无法自动执行`
            : "该功能不涉及文本输入与提交控件，边界输入场景不适用"
      };
    }
    return { kind: "long-input", route, input: inputElement, button };
  }

  if (input.dimension === "data_consistency") {
    if (input.cycle === "D-CYCLE") {
      return { kind: "unsupported", reason: "删除后校验（D-CYCLE）需要审批与数据清理策略，不生成默认自动用例" };
    }
    if (input.cycle === "P-CYCLE" || input.cycle === "R-CYCLE") {
      if (!inputElement || !button) {
        const reasons: string[] = [];
        if (!inputElement && hasLowConfidenceControl(inputMatch)) reasons.push(lowConfidenceReason("输入框", inputMatch));
        if (!button && hasLowConfidenceControl(buttonMatch)) reasons.push(lowConfidenceReason("主操作按钮", buttonMatch));
        return {
          kind: "unsupported",
          reason:
            reasons.length > 0
              ? `${reasons.join("；")}，无法生成持久化再读断言`
              : "未找到写入所需的输入框与保存按钮选择器，无法生成持久化再读断言"
        };
      }
      return { kind: "persistence", route, input: inputElement, button, value: "autoqa_persist" };
    }
    return { kind: "unsupported", reason: "只读功能不涉及写入后持久化验证" };
  }

  if (input.dimension === "ux") {
    const anchorMatch = matchTextAnchor(page, featureName);
    const targetElement = button ?? anchorMatch.element;
    if (!targetElement?.selector) {
      return {
        kind: "unsupported",
        reason: hasLowConfidenceControl(buttonMatch)
          ? `${lowConfidenceReason("主操作按钮", buttonMatch)}，且页面未发现可检查的安全文本锚点`
          : "页面未发现可检查的关键交互控件"
      };
    }
    return { kind: "visible", route, target: cssTarget(targetElement.selector) };
  }

  if (input.dimension === "security" || input.dimension === "permission" || input.dimension === "business_logic") {
    return { kind: "unsupported", reason: SECURITY_UNSUPPORTED };
  }
  if (input.dimension === "compatibility") {
    return { kind: "unsupported", reason: `未配置多浏览器/分辨率兼容性执行环境，${CURRENT_DSL_LABEL} 不支持兼容性矩阵` };
  }
  return { kind: "unsupported", reason: `当前 ${CURRENT_DSL_LABEL} 不支持该场景类型的自动执行` };
}

export interface CaseDecision {
  automatable: boolean;
  unsupportedReason?: string;
}

export function decideAutomatable(input: CasePlanInput): CaseDecision {
  const plan = planTemplate(input);
  if (plan.kind === "unsupported") return { automatable: false, unsupportedReason: plan.reason };
  return { automatable: true };
}

function defaultAssertions(page: ExploredPage, route: string, override?: AssertionSpec[]): AssertionSpec[] {
  if (override && override.length > 0) return override;
  const anchor = textAnchor(page);
  if (anchor) return [{ type: "text", expected: anchor.label, mode: "contains" }];
  const element = page.elements.find((item) => item.selector !== undefined && item.risk !== "destructive");
  if (element?.selector) return [{ type: "visible", target: cssTarget(element.selector) }];
  return [{ type: "url", expected: route, mode: "contains" }];
}

export interface BuildCaseInput extends CasePlanInput {
  scenarioId: string;
  caseId: string;
  priority: "P0" | "P1" | "P2" | "P3";
  projectId: string;
  environment: string;
  description?: string;
}

export function buildCase(input: BuildCaseInput): { testCase?: TestCase; unsupportedReason?: string } {
  if (!input.page) return { unsupportedReason: "未找到与功能名称匹配的页面，无法生成可执行选择器" };
  const page = input.page;
  const plan = planTemplate(input);
  if (plan.kind === "unsupported") return { unsupportedReason: plan.reason };
  const steps: TestStep[] = [];
  let assertions: AssertionSpec[];
  const pushStep = (step: Omit<TestStep, "id">): void => {
    steps.push({ id: `S${steps.length + 1}`, ...step });
  };
  switch (plan.kind) {
    case "click-submit": {
      pushStep({ action: "goto", value: plan.route, description: "打开页面" });
      if (plan.input?.selector) {
        pushStep({
          action: "fill",
          target: cssTarget(plan.input.selector),
          value: "autoqa_input",
          description: `填写输入项：${plan.input.label}`
        });
      }
      if (plan.button.selector) {
        pushStep({ action: "click", target: cssTarget(plan.button.selector), description: `点击主操作：${plan.button.label}` });
      }
      assertions = defaultAssertions(page, plan.route);
      if (plan.input?.selector && (isWriteFeature(input.feature) || input.requiresBusinessAssertion === true)) {
        assertions = [
          {
            type: "form-value",
            target: cssTarget(plan.input.selector),
            expected: "autoqa_input",
            mode: "equals"
          },
          ...assertions
        ];
      }
      break;
    }
    case "empty-submit": {
      pushStep({ action: "goto", value: plan.route, description: "打开页面" });
      if (plan.button.selector) {
        pushStep({ action: "click", target: cssTarget(plan.button.selector), description: "不输入内容直接提交" });
      }
      assertions = defaultAssertions(page, plan.route);
      if (plan.input.selector) {
        assertions = [
          { type: "form-value", target: cssTarget(plan.input.selector), expected: "", mode: "equals" },
          ...assertions
        ];
      }
      break;
    }
    case "long-input": {
      pushStep({ action: "goto", value: plan.route, description: "打开页面" });
      if (plan.input.selector) {
        pushStep({
          action: "fill",
          target: cssTarget(plan.input.selector),
          value: "A".repeat(256),
          description: "填写 256 字符超长文本"
        });
      }
      if (plan.button.selector) {
        pushStep({ action: "click", target: cssTarget(plan.button.selector), description: "提交超长输入" });
      }
      assertions = defaultAssertions(page, plan.route);
      if (plan.input.selector) {
        assertions = [
          {
            type: "form-value",
            target: cssTarget(plan.input.selector),
            expected: "A".repeat(256),
            mode: "equals"
          },
          ...assertions
        ];
      }
      break;
    }
    case "persistence": {
      pushStep({ action: "goto", value: plan.route, description: "打开页面" });
      if (plan.input.selector) {
        pushStep({ action: "fill", target: cssTarget(plan.input.selector), value: plan.value, description: "填写持久化测试值" });
      }
      if (plan.button.selector) {
        pushStep({ action: "click", target: cssTarget(plan.button.selector), description: "提交保存" });
      }
      pushStep({ action: "goto", value: plan.route, description: "重新进入页面读取写入结果（P-CYCLE）" });
      assertions = [{ type: "text", expected: plan.value, mode: "contains" }];
      break;
    }
    case "upload": {
      pushStep({ action: "goto", value: plan.route, description: "打开页面" });
      if (plan.upload.selector) {
        pushStep({ action: "upload", target: cssTarget(plan.upload.selector), value: plan.fixture, description: "上传无害测试夹具文件" });
      }
      if (plan.button?.selector) {
        pushStep({ action: "click", target: cssTarget(plan.button.selector), description: `点击提交：${plan.button.label}` });
      }
      assertions = defaultAssertions(page, plan.route);
      if (input.requiresBusinessAssertion === true && plan.upload.selector) {
        assertions = [
          {
            type: "form-value",
            target: cssTarget(plan.upload.selector),
            expected: fixtureBasename(plan.fixture),
            mode: "contains"
          },
          ...assertions
        ];
      }
      break;
    }
    case "visible": {
      pushStep({ action: "goto", value: plan.route, description: "打开页面" });
      assertions = [{ type: "visible", target: plan.target }];
      break;
    }
  }
  const risk = input.risk;
  const structuralOnly =
    input.dimension !== "ux" && assertions.every((assertion) => isStructuralAssertion(assertion));
  const tags = uniqueStrings([
    input.dimension,
    input.cycle !== "N/A" ? input.cycle : "",
    input.feature.featureId,
    input.scenarioId,
    ...(structuralOnly ? [STRUCTURAL_ONLY_TAG] : [])
  ]);
  const testCase: TestCase = {
    dslVersion: "0.4",
    id: input.caseId,
    title: input.title,
    project: input.projectId,
    environment: input.environment,
    priority: input.priority,
    risk,
    tags,
    steps,
    assertions
  };
  return { testCase };
}

function isStructuralAssertion(assertion: AssertionSpec): boolean {
  return assertion.type === "visible" || assertion.type === "not-visible" || assertion.type === "count";
}

function fixtureBasename(fixturePath: string): string {
  const parts = fixturePath.split(/[\\/]/).filter((item) => item.length > 0);
  return parts[parts.length - 1] ?? fixturePath;
}

export function makeCaseId(featureId: string, sequence: number): string {
  return `TC-${featureId.replace(/[^A-Za-z0-9-]/g, "-")}-${padNumber(sequence, 2)}`;
}
