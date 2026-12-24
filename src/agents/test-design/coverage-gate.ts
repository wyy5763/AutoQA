import type { TestCase } from "../../core/types.js";
import { loadKnowledge, type TestDimension } from "../../knowledge/index.js";
import { CURRENT_DSL_LABEL } from "../../knowledge/dsl-capabilities.js";
import { padNumber, uniqueStrings } from "../base/text.js";
import { featurePageMap, flattenFeatures, isWriteFeature } from "./rule-engine.js";
import type {
  DesignCoverageStats,
  DesignGap,
  DesignGateSummary,
  DesignGapsFile,
  DimensionCoverageCell,
  FeatureCoverageRow,
  PageExploration,
  RequirementAnalysis,
  ScenarioExclusion,
  TestDesignCoverageFile,
  TestScenario,
  UnsupportedCapability
} from "./types.js";

export interface EvaluateDesignGateInput {
  projectId: string;
  round: number;
  generatedAt: string;
  analysis: RequirementAnalysis;
  exploration: PageExploration;
  scenarios: TestScenario[];
  exclusions: ScenarioExclusion[];
  cases: TestCase[];
  caseScenarioMap: Record<string, string>;
  /** Number of automatable scenarios whose case was cut by the max-cases budget. */
  budgetTruncated?: number;
  /** Low-confidence control matching disclosures surfaced from scenario generation. */
  controlMatchingDisclosures?: string[];
}

export interface EvaluateDesignGateResult {
  coverage: TestDesignCoverageFile;
  gaps: DesignGapsFile;
}

interface CapabilityRule {
  capabilityId: string;
  description: string;
  dslGap: string;
  suggestedExtension: string;
  matcher: RegExp;
}

const CAPABILITY_RULES: CapabilityRule[] = [
  {
    capabilityId: "CAP-ACCOUNT-CONTEXT",
    description: "账号角色与会话上下文",
    dslGap: "DSL v0.4 不支持多账号/多角色会话切换、未登录会话与专用 A/B 账号凭据变量注入",
    suggestedExtension: "扩展账号/角色上下文与凭据占位符变量（${ACCOUNT_A_USER} 等，运行时从环境解析且不写入用例/日志）",
    matcher: /账号|会话|角色|凭据|未登录/
  },
  {
    capabilityId: "CAP-UPLOAD-ASSERTION",
    description: "上传文件类型/大小/名称安全校验断言",
    dslGap: "DSL v0.4 不支持上传响应校验、文件类型/大小限制断言与服务端安全策略断言",
    suggestedExtension: "扩展上传断言（文件类型/大小/名称限制、无害夹具文件声明）与响应状态断言",
    matcher: /上传/
  },
  {
    capabilityId: "CAP-DOWNLOAD-ASSERTION",
    description: "文件下载完成与授权校验",
    dslGap: "DSL v0.4 不支持等待下载完成、下载文件校验与下载授权断言",
    suggestedExtension: "扩展下载等待与下载内容/状态断言能力",
    matcher: /下载/
  },
  {
    capabilityId: "CAP-CONTENT-SECURITY-ASSERTION",
    description: "XSS/注入等内容安全断言",
    dslGap: "DSL v0.4 支持 text/url/attribute/form-value/network-status/response-field 断言，但仍不支持脚本执行检测、HTML 转义判定与内容安全语义断言",
    suggestedExtension: "扩展 HTML 转义/脚本执行检测断言与响应体字段断言（无害探测数据）",
    matcher: /内容安全|XSS|注入|转义|响应内容/
  },
  {
    capabilityId: "CAP-NETWORK-ASSERTION",
    description: "网络响应状态/API 业务码/响应体字段断言",
    dslGap: "DSL v0.4 已支持 network-status 与 response-field（受限 path/mode），但仍不支持 API 业务码专用断言、JSON Schema 断言与响应体 Schema 校验",
    suggestedExtension: "扩展网络响应状态断言、API 业务码与响应体字段/正则/Schema 断言",
    matcher: /网络|接口|令牌|响应状态|业务码/
  },
  {
    capabilityId: "CAP-DATA-ASSERTION",
    description: "数据层持久化与幂等性断言",
    dslGap: "DSL v0.4 支持 form-value/attribute/network-status/response-field/text 与页面级 P-CYCLE 文本再读，但仍缺少数据层主键再读、Fixture 与测试数据清理能力",
    suggestedExtension: "扩展数据再读断言、测试数据 Fixture 与清理动作、API 业务码断言",
    matcher: /数据层|幂等|数据核对|数据清理|重复/
  },
  {
    capabilityId: "CAP-TEXT-RULE-ASSERTION",
    description: "业务规则提示文案/数据清洗断言",
    dslGap: "DSL v0.4 已支持 text/url regex、form-value 与 attribute，但需求未提供明确提示文案时无法自动生成业务文案断言",
    suggestedExtension: "扩展正则断言、表单值断言与属性值断言",
    matcher: /文案|提示|清洗|规则校验|业务规则|校验断言/
  }
];

const GENERIC_CAPABILITY: CapabilityRule = {
  capabilityId: "CAP-ADVANCED-ASSERTION",
  description: "高级断言/测试数据能力",
  dslGap: `${CURRENT_DSL_LABEL} 不支持该场景所需的高级断言或测试数据能力`,
  suggestedExtension: "按 docs/p7-dsl-gaps.md 扩展断言与 Fixture/清理能力",
  matcher: /.*/
};

function severityForPriority(priority: string): "critical" | "high" | "medium" | "low" {
  switch (priority) {
    case "P0":
      return "critical";
    case "P1":
      return "high";
    case "P2":
      return "medium";
    default:
      return "low";
  }
}

function dimensionLabel(dimension: TestDimension): string {
  const found = loadKnowledge().dimensions.dimensions.find((item) => item.dimension === dimension);
  return found?.label ?? dimension;
}

export function evaluateDesignGate(input: EvaluateDesignGateInput): EvaluateDesignGateResult {
  const knowledge = loadKnowledge();
  const rules = knowledge.workflow.designGate;
  const allDimensions = knowledge.dimensions.dimensions.map((item) => item.dimension);
  const requiredSet = new Set(rules.requireDimensionChecked);
  const scenariosByFeature = new Map<string, TestScenario[]>();
  for (const scenario of input.scenarios) {
    const list = scenariosByFeature.get(scenario.featureId) ?? [];
    list.push(scenario);
    scenariosByFeature.set(scenario.featureId, list);
  }
  const casesById = new Map(input.cases.map((testCase) => [testCase.id, testCase]));
  const featurePages = featurePageMap(input.analysis, input.exploration);
  const rows: FeatureCoverageRow[] = [];
  const blockers: string[] = [];
  const disclosures: string[] = [];
  const gaps: DesignGap[] = [];

  const addGap = (gap: Omit<DesignGap, "gapId">): void => {
    if (gaps.some((item) => item.featureId === gap.featureId && item.dimension === gap.dimension)) return;
    gaps.push({ gapId: `GAP-${padNumber(gaps.length + 1)}`, ...gap });
  };

  for (const { requirement, feature } of flattenFeatures(input.analysis)) {
    const page = featurePages.get(feature.featureId);
    const featureScenarios = scenariosByFeature.get(feature.featureId) ?? [];
    const cells: DimensionCoverageCell[] = [];
    const missingDimensions: TestDimension[] = [];
    for (const dimension of allDimensions) {
      const dimensionScenarios = featureScenarios.filter((scenario) => scenario.dimension === dimension);
      const exclusion = input.exclusions.find(
        (item) => item.featureId === feature.featureId && item.dimension === dimension
      );
      const cell: DimensionCoverageCell = {
        featureId: feature.featureId,
        featureName: feature.name,
        dimension,
        required: requiredSet.has(dimension),
        status: dimensionScenarios.length > 0 ? "scenario" : exclusion ? "exclusion" : "missing",
        scenarioIds: dimensionScenarios.map((scenario) => scenario.scenarioId),
        automatableCount: dimensionScenarios.filter((scenario) => scenario.automatable).length,
        caseIds: dimensionScenarios
          .map((scenario) => scenario.caseId)
          .filter((caseId): caseId is string => typeof caseId === "string" && caseId.length > 0)
      };
      if (exclusion) cell.exclusionReason = exclusion.reason;
      cells.push(cell);
      if (cell.status === "missing" && requiredSet.has(dimension)) missingDimensions.push(dimension);
    }
    rows.push({
      featureId: feature.featureId,
      featureName: feature.name,
      requirementId: requirement.requirementId,
      priority: requirement.priority,
      risk: feature.risk,
      ...(page !== undefined ? { pageId: page.pageId, pageType: page.pageType } : {}),
      cells
    });

    const functionalCell = cells.find((cell) => cell.dimension === "functional");
    if (rules.requireFunctionalScenario && (functionalCell?.status !== "scenario" || functionalCell.scenarioIds.length === 0)) {
      const message = `FEATURE ${feature.featureId}「${feature.name}」缺少功能（正常流程）场景`;
      blockers.push(message);
      addGap({
        featureId: feature.featureId,
        dimension: "functional",
        missingScenario: "缺少正常流程场景",
        category: "design",
        severity: severityForPriority(requirement.priority),
        suggestedAction: "补充该功能的正常流程测试场景",
        closable: true
      });
      missingDimensions.splice(missingDimensions.indexOf("functional"), 1);
    }
    for (const dimension of missingDimensions) {
      blockers.push(
        `FEATURE ${feature.featureId}「${feature.name}」缺少维度 ${dimension}（${dimensionLabel(dimension)}）的测试场景或排除原因`
      );
      addGap({
        featureId: feature.featureId,
        dimension,
        missingScenario: `缺少${dimensionLabel(dimension)}场景`,
        category: "design",
        severity: severityForPriority(requirement.priority),
        suggestedAction: `补充${dimensionLabel(dimension)}场景或给出不适用的排除原因`,
        closable: true
      });
    }

    if (rules.requireP0P1Scenario && (requirement.priority === "P0" || requirement.priority === "P1") && featureScenarios.length === 0) {
      const message = `P0/P1 FEATURE ${feature.featureId}「${feature.name}」没有任何测试场景`;
      if (!blockers.some((item) => item.includes(feature.featureId) && item.includes("没有任何测试场景"))) blockers.push(message);
    }

    if (rules.requireDataPersistenceForWrite && isWriteFeature(feature)) {
      const dataCell = cells.find((cell) => cell.dimension === "data_consistency");
      const persistenceScenarios = featureScenarios.filter(
        (scenario) =>
          scenario.dimension === "data_consistency" &&
          (scenario.cycle === "P-CYCLE" || scenario.cycle === "R-CYCLE" || scenario.cycle === "D-CYCLE")
      );
      const uploadExcluded = dataCell?.status === "exclusion" && dataCell.exclusionReason?.includes("上传") === true;
      if (uploadExcluded) {
        // Upload features are covered by the upload security dimension.
      } else if (dataCell?.status !== "scenario") {
        blockers.push(
          `写操作功能 FEATURE ${feature.featureId}「${feature.name}」未考虑数据持久化验证（P-CYCLE/R-CYCLE/D-CYCLE）`
        );
        addGap({
          featureId: feature.featureId,
          dimension: "data_consistency",
          missingScenario: "写入后持久化再读验证（P-CYCLE）",
          category: "design",
          severity: severityForPriority(requirement.priority),
          suggestedAction: "补充写入后重新读取的数据持久化验证场景",
          closable: true
        });
      } else if (persistenceScenarios.length === 0) {
        blockers.push(
          `写操作功能 FEATURE ${feature.featureId}「${feature.name}」的 data_consistency 场景未使用 P-CYCLE/R-CYCLE/D-CYCLE 循环`
        );
      }
    }
  }

  // Scenario ↔ case checks
  const linkedCaseIds = new Set<string>();
  for (const scenario of input.scenarios) {
    if (scenario.automatable) {
      const testCase = scenario.caseId ? casesById.get(scenario.caseId) : undefined;
      if (!testCase || testCase.assertions.length === 0) {
        blockers.push(
          `场景 ${scenario.scenarioId}「${scenario.title}」标记为可自动执行，但缺少可执行用例或明确断言`
        );
        addGap({
          featureId: scenario.featureId,
          dimension: scenario.dimension,
          missingScenario: `场景「${scenario.title}」未生成可执行用例或缺少断言`,
          category: "execution",
          severity: scenario.priority === "P0" || scenario.priority === "P1" ? "high" : "medium",
          suggestedAction: "补充该场景的可执行 Test DSL 用例并确保至少一条断言",
          closable: true
        });
      } else {
        linkedCaseIds.add(testCase.id);
      }
    } else if (rules.requireUnsupportedReason && (!scenario.unsupportedReason || scenario.unsupportedReason.trim().length === 0)) {
      blockers.push(`场景 ${scenario.scenarioId}「${scenario.title}」标记为不可自动执行但缺少 unsupportedReason`);
      addGap({
        featureId: scenario.featureId,
        dimension: scenario.dimension,
        missingScenario: scenario.title,
        category: "design",
        severity: "medium",
        suggestedAction: "说明不可自动执行的原因或补充可执行步骤",
        closable: true
      });
    }
  }
  for (const testCase of input.cases) {
    if (rules.requireAssertionsForAutomatableCase && testCase.assertions.length === 0) {
      blockers.push(`用例 ${testCase.id} 缺少明确断言`);
    }
    const scenarioId = input.caseScenarioMap[testCase.id];
    if (!scenarioId || !input.scenarios.some((scenario) => scenario.scenarioId === scenarioId)) {
      blockers.push(`用例 ${testCase.id} 未关联到有效测试场景`);
    }
    if (!linkedCaseIds.has(testCase.id)) {
      // Cases without scenario link are already reported above.
    }
  }
  for (const exclusion of input.exclusions) {
    if (!exclusion.reason || exclusion.reason.trim().length === 0) {
      blockers.push(`功能 FEATURE ${exclusion.featureId} 的 ${exclusion.dimension} 排除原因不能为空`);
    }
  }

  // Capability gaps from non-automatable scenarios
  const unsupported = input.scenarios.filter((scenario) => !scenario.automatable);
  const capabilityMap = new Map<string, UnsupportedCapability>();
  for (const scenario of unsupported) {
    const reason = scenario.unsupportedReason ?? "";
    const rule = CAPABILITY_RULES.find((item) => item.matcher.test(reason)) ?? GENERIC_CAPABILITY;
    const existing = capabilityMap.get(rule.capabilityId);
    if (existing) {
      existing.affectedScenarioIds.push(scenario.scenarioId);
    } else {
      capabilityMap.set(rule.capabilityId, {
        capabilityId: rule.capabilityId,
        description: rule.description,
        dslGap: rule.dslGap,
        suggestedExtension: rule.suggestedExtension,
        affectedScenarioIds: [scenario.scenarioId]
      });
    }
  }
  const unsupportedCapabilities = Array.from(capabilityMap.values());
  const securityUnsupported = unsupported.filter((scenario) => scenario.dimension === "security").length;
  const exceptionUnsupported = unsupported.filter((scenario) => scenario.dimension === "exception").length;
  if (securityUnsupported > 0) {
    disclosures.push(`安全场景共 ${securityUnsupported} 条因 DSL 能力限制需人工执行或扩展 DSL 后执行`);
  }
  if (exceptionUnsupported > 0) {
    disclosures.push(`异常场景共 ${exceptionUnsupported} 条不可自动执行，需要人工执行或补充 DSL 能力`);
  }
  if ((input.budgetTruncated ?? 0) > 0) {
    disclosures.push(`有 ${input.budgetTruncated} 条可自动场景因超过单次任务最大用例数预算未生成用例`);
  }
  if (unsupportedCapabilities.length > 0) {
    disclosures.push(`存在 ${unsupportedCapabilities.length} 类 DSL 能力缺口：${unsupportedCapabilities.map((item) => item.capabilityId).join(", ")}`);
  }
  if (input.controlMatchingDisclosures && input.controlMatchingDisclosures.length > 0) {
    disclosures.push(...input.controlMatchingDisclosures);
  }

  const gate: DesignGateSummary = {
    passed: blockers.length === 0,
    blockers: uniqueStrings(blockers),
    disclosures: uniqueStrings(disclosures)
  };
  const stats = buildStats(rows, input.scenarios, input.cases, input.exclusions, requiredSet);
  const coverage: TestDesignCoverageFile = {
    schemaVersion: 1,
    projectId: input.projectId,
    round: input.round,
    generatedAt: input.generatedAt,
    features: rows,
    gate,
    stats,
    selfCheck: {
      budgetTruncated: input.budgetTruncated ?? 0,
      controlMatchingDisclosures: [...(input.controlMatchingDisclosures ?? [])]
    }
  };
  const gapsFile: DesignGapsFile = {
    schemaVersion: 1,
    projectId: input.projectId,
    round: input.round,
    generatedAt: input.generatedAt,
    gaps,
    unsupportedCapabilities
  };
  return { coverage, gaps: gapsFile };
}

function buildStats(
  rows: FeatureCoverageRow[],
  scenarios: TestScenario[],
  cases: TestCase[],
  exclusions: ScenarioExclusion[],
  requiredSet: Set<TestDimension>
): DesignCoverageStats {
  const dimensions = loadKnowledge().dimensions.dimensions.map((item) => item.dimension);
  const dimensionCoverage: DesignCoverageStats["dimensionCoverage"] = {};
  let missingCells = 0;
  let requiredCells = 0;
  let requiredCovered = 0;
  for (const dimension of dimensions) {
    const includesDimension = rows.some((row) => row.cells.some((cell) => cell.dimension === dimension));
    if (!includesDimension) continue;
    const covered = rows.filter((row) => {
      const cell = row.cells.find((item) => item.dimension === dimension);
      return cell !== undefined && cell.status !== "missing";
    }).length;
    const required = requiredSet.has(dimension);
    if (required) {
      requiredCells += rows.length;
      requiredCovered += covered;
    }
    dimensionCoverage[dimension] = {
      featuresWithScenario: covered,
      requiredFeatures: rows.length,
      rate: rows.length > 0 ? covered / rows.length : 1
    };
  }
  for (const row of rows) {
    missingCells += row.cells.filter((cell) => cell.status === "missing").length;
  }
  const automatableScenarios = scenarios.filter((scenario) => scenario.automatable).length;
  return {
    features: rows.length,
    scenarios: scenarios.length,
    automatableScenarios,
    nonAutomatableScenarios: scenarios.length - automatableScenarios,
    cases: cases.length,
    exclusions: exclusions.length,
    missingCells,
    dimensionCoverage,
    requiredDimensionCoverageRate: requiredCells > 0 ? requiredCovered / requiredCells : 1,
    scenarioAutomatableRate: scenarios.length > 0 ? automatableScenarios / scenarios.length : 0
  };
}
