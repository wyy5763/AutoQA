import { TYPE_LABELS } from "./matching.js";
import { mappingTypeLabel } from "./mapping.js";
import type {
  CoverageMapping,
  CoverageReport,
  FeatureExecutionSummary,
  RequirementLinkedCase,
  SupplementalCasesReport
} from "./types.js";

function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

function formatExecutionSummary(summary: FeatureExecutionSummary): string {
  return `linked=${summary.linkedCases}, executed=${summary.executedCases}, passed=${summary.passedCases}, failed=${summary.failedCases}, unknown=${summary.unknownCases}, notExecuted=${summary.notExecutedCases}`;
}

function formatLinkedCases(linkedCases: RequirementLinkedCase[]): string {
  if (linkedCases.length === 0) return "-";
  return linkedCases
    .map(
      (caseItem) =>
        `${caseItem.id}:${caseItem.executed ? caseItem.outcome ?? "unknown" : "not-executed"}`
    )
    .join("、");
}

function formatMappingEvidence(mapping: CoverageMapping): string {
  return mapping.mappingEvidence
    .map((item) => item.description)
    .join("；")
    .replace(/\|/g, "\\|");
}

function tableCell(value: unknown): string {
  return String(value ?? "-")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

function listWithLimit<T>(
  items: T[],
  limit: number,
  render: (item: T) => string
): string[] {
  const lines = items.slice(0, limit).map(render);
  if (items.length > limit) {
    lines.push(`- ... 其余 ${items.length - limit} 项详见 JSON 报告`);
  }
  return lines;
}

export function renderCoverageGapMarkdown(report: CoverageReport): string {
  const summary = report.summary;
  const lines: string[] = [];
  lines.push("# 覆盖缺口报告");
  lines.push("");
  lines.push(`- 项目：${report.project || "-"}`);
  lines.push(`- 环境：${report.env || "-"}`);
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 页面功能：考虑 ${summary.consideredFeatures} / 基线总数 ${summary.totalBaselineFeatures}`);
  lines.push(`- 已可靠覆盖：${summary.covered}（严格映射覆盖率 ${summary.strictMappingRate}%）`);
  lines.push(`- 弱映射：${summary.mapped} · 待确认：${summary.ambiguous}`);
  lines.push(`- 缺口：${summary.gaps}（其中需求无用例 ${summary.requirementWithoutCase}）`);
  lines.push(`- 功能映射覆盖率：${summary.mappingRate}%（covered + mapped / considered）`);
  lines.push(
    `- 测试执行覆盖率：${summary.executionRate}%（已执行 ${summary.executedFeatures} / 未执行 ${summary.notExecutedFeatures}）`
  );
  lines.push(
    `- 测试通过覆盖率：${summary.passRate}%（通过 ${summary.passedFeatures} / 失败或阻塞 ${summary.failedFeatures}）`
  );
  lines.push(
    `- 需求无用例：${summary.requirementsWithoutCases} · 页面未观测需求：${summary.requirementsNotObserved}`
  );
  lines.push(
    `- 数据完整性：${report.integrity.valid ? "通过" : `${report.integrity.issueCount} 个问题`} · 语义建议待审核：${report.semantic.reviewQueue.length}（已确认 ${report.semantic.accepted.length}）`
  );
  lines.push(
    `- 覆盖率策略：executionStrategy=${report.policy.executionStrategy} · passStrategy=${report.policy.passStrategy} · executionDenominator=${report.policy.executionDenominator} · passDenominator=${report.policy.passDenominator}`
  );
  lines.push(
    `- 五项可信指标：映射覆盖率 ${summary.mappingCoverage}% · 执行覆盖率 ${summary.executionCoverage}% · 功能通过覆盖率 ${summary.featurePassCoverage}% · 用例执行覆盖率 ${summary.caseExecutionCoverage}% · 已执行用例通过率 ${summary.executedCasePassRate}%`
  );
  lines.push(
    `- 映射审核：总 ${report.mappingSummary.total} · confirmed ${report.mappingSummary.confirmed} · pending ${report.mappingSummary.pending} · rejected ${report.mappingSummary.rejected} · 已确认功能 ${report.mappingSummary.confirmedFeatures} · 待审功能 ${report.mappingSummary.pendingFeatures}`
  );
  lines.push(
    `- 正式统计：${report.formalStats.eligible ? "可用" : `不可用（阻塞问题 ${report.formalStats.blockingIssueCount}）`}`
  );
  lines.push(
    `- 信任策略：textSimilarity=${report.trustPolicy.allowTextSimilarity}/${report.trustPolicy.textSimilarityThreshold} · stepAssertion=${report.trustPolicy.allowStepAssertion}/${report.trustPolicy.stepAssertionThreshold} · legacyExecutions=${report.trustPolicy.allowLegacyExecutions}`
  );
  lines.push(
    `- 执行证据：记录 ${report.executionDataSummary.totalRecords}（可信 ${report.executionDataSummary.trustedRecords}，未信任 ${report.executionDataSummary.untrustedRecords}，孤儿 ${report.executionDataSummary.orphanRecords}，时间异常 ${report.executionDataSummary.timeAnomalyRecords}）· legacy 用例 ${report.executionDataSummary.legacyCases}（信任 ${report.executionDataSummary.legacyTrustedCases}）`
  );
  lines.push("");
  const audit = report.audit;
  if (audit !== undefined) {
    lines.push("## 审计结论");
    lines.push("");
    lines.push(`- 结论：**${audit.conclusion.label}**（${audit.conclusion.status}）`);
    lines.push(
      `- 数据完整性：${audit.integrityStatus.valid ? "通过" : `存在问题（${audit.integrityStatus.issueCount}，阻塞 ${audit.integrityStatus.blockingIssueCount}）`} · 正式统计：${audit.integrityStatus.formalStatsEligible ? "可用" : "不可用"}`
    );
    lines.push("- 判定依据：");
    for (const reason of audit.conclusion.reasons) {
      lines.push(`  - ${reason}`);
    }
    lines.push("");
    lines.push("## 项目概览");
    lines.push("");
    lines.push("| 项目 | 值 |");
    lines.push("|---|---|");
    lines.push(`| 项目 | ${tableCell(audit.overview.project || "-")} |`);
    lines.push(`| 环境 | ${tableCell(audit.overview.env || "-")} |`);
    lines.push(`| 审计时间 | ${tableCell(audit.overview.auditTime)} |`);
    lines.push(`| 数据版本/校验摘要 | ${tableCell(audit.overview.dataVersion)} |`);
    lines.push(
      `| 数据来源 | ${tableCell(
        audit.overview.dataSources
          .map(
            (source) =>
              `${source.role}: ${source.path}${source.sha256 ? ` (sha256:${source.sha256}${source.bytes !== undefined ? `, ${source.bytes} bytes` : ""})` : source.bytes !== undefined ? ` (${source.bytes} bytes)` : ""}`
          )
          .join("；") || "-"
      )} |`
    );
    lines.push(`| 功能数量 | ${audit.overview.featureCount}（基线 ${audit.overview.baselineFeatureCount}） |`);
    lines.push(`| 需求数量 | ${audit.overview.requirementCount} |`);
    lines.push(`| 测试用例数量 | ${audit.overview.caseCount} |`);
    lines.push(
      `| 执行记录数量 | ${audit.overview.executionRecordCount}（legacy 用例 ${audit.overview.legacyExecutionCaseCount}） |`
    );
    lines.push(`| 映射数量 | ${audit.overview.mappingCount} |`);
    lines.push("");
    lines.push("## 覆盖率指标（审计口径）");
    lines.push("");
    lines.push("| 指标 | 覆盖数量（分子） | 总数量（分母） | 覆盖率 | 计算口径 | 数据完整性状态 |");
    lines.push("|---|---:|---:|---:|---|---|");
    for (const metric of audit.metrics) {
      lines.push(
        `| ${tableCell(metric.label)} | ${metric.numerator} | ${metric.denominator}（${tableCell(metric.denominatorKey)}） | ${metric.value}% | ${tableCell(metric.formula)} | ${tableCell(metric.integrityStatus === "valid" ? "有效" : "阻塞")}：${tableCell(metric.integrityNote)} |`
      );
    }
    lines.push("");
  }

  if (report.recommendations.length > 0) {
    lines.push("## 建议");
    lines.push("");
    for (const recommendation of report.recommendations) {
      lines.push(`- ${recommendation}`);
    }
    lines.push("");
  }

  if (report.integrity.issues.length > 0) {
    lines.push("## 数据完整性问题");
    lines.push("");
    lines.push("| 代码 | 级别 | 需求 | 用例 | 说明 |");
    lines.push("|---|---|---|---|---|");
    for (const issue of report.integrity.issues) {
      lines.push(
        `| ${issue.code} | ${issue.severity} | ${issue.requirementId ?? "-"} | ${issue.caseId ?? "-"} | ${issue.message} |`
      );
    }
    lines.push("");
  }

  if (report.semantic.reviewQueue.length > 0 || report.semantic.rejected.length > 0) {
    lines.push("## 语义匹配待审核/无效建议");
    lines.push("");
    lines.push("| 功能 | 当前状态 | 建议用例 | 置信度 | 决策 | 优先级 | 理由 |");
    lines.push("|---|---|---|---:|---|---|---|");
    for (const item of [...report.semantic.reviewQueue, ...report.semantic.rejected]) {
      lines.push(
        `| ${item.featureId} ${item.featureLabel} | ${item.featureStatus ?? "-"} | ${item.caseId} | ${item.confidence} | ${item.decision} | ${item.priority} | ${item.reason} |`
      );
    }
    lines.push("");
  }

  const reviewQueue = report.mappings.filter((mapping) => mapping.reviewStatus !== "confirmed");
  if (reviewQueue.length > 0) {
    lines.push("## 映射审核队列（待确认/已拒绝）");
    lines.push("");
    lines.push("| 功能 | 用例 | 映射类型 | 置信度 | 来源 | 审核状态 | 证据 |");
    lines.push("|---|---|---|---:|---|---|---|");
    for (const mapping of reviewQueue.slice(0, 100)) {
      lines.push(
        `| ${mapping.featureId} | ${mapping.caseId} | ${mappingTypeLabel(mapping.mappingType)} | ${mapping.mappingConfidence} | ${mapping.source} | ${mapping.reviewStatus} | ${formatMappingEvidence(mapping)} |`
      );
    }
    if (reviewQueue.length > 100) {
      lines.push(`| ... | 其余 ${reviewQueue.length - 100} 条 | - | - | - | - | 详见 JSON 报告 |`);
    }
    lines.push("");
  }

  const executedDetails = report.caseExecutions.filter(
    (item) => item.recordCount > 0 || item.status !== "not-executed"
  );
  if (executedDetails.length > 0) {
    lines.push("## 执行证据链");
    lines.push("");
    lines.push("| 用例 | 状态 | 可信 | 来源 | runId | 关联功能 | 时间 | 证据数 | 失败原因 |");
    lines.push("|---|---|---|---|---|---|---|---:|---|");
    for (const item of executedDetails) {
      const time = item.finishedAt ?? item.startedAt ?? "-";
      lines.push(
        `| ${item.id} ${item.title} | ${item.status} | ${item.trusted ? "是" : "否"} | ${item.source ?? "-"} | ${item.runId ?? "-"} | ${item.linkedFeatureIds.join("、") || "-"} | ${time} | ${item.evidence.length} | ${(item.failureReason ?? "-").replace(/\|/g, "\\|")} |`
      );
    }
    lines.push("");
  }

  lines.push("## 页面功能缺口");
  lines.push("");
  const gaps = report.gaps ?? [];
  if (gaps.length === 0) {
    lines.push("无。");
    lines.push("");
  } else {
    lines.push("| ID | 类型 | 页面 | 功能 | 状态 | 执行状态 | 需求关联 | 原因 |");
    lines.push("|---|---|---|---|---|---|---|---|");
    for (const feature of gaps) {
      lines.push(
        `| ${feature.id} | ${typeLabel(feature.type)} | ${feature.route || "-"} | ${feature.label} | ${feature.status} | ${feature.executionStatus} | ${feature.matchedRequirementIds.join("、") || "-"} | ${feature.reason} |`
      );
    }
    lines.push("");
  }

  const weak = (report.ambiguities ?? []).slice(0, 50);
  if (weak.length > 0) {
    lines.push("## 弱匹配/待确认");
    lines.push("");
    lines.push(
      "| ID | 类型 | 页面 | 功能 | 最接近用例 | 分数 | 匹配来源 | 执行状态 | 关联用例执行 | 需求关联 |"
    );
    lines.push("|---|---|---|---|---|---:|---|---|---|---|");
    for (const feature of weak) {
      const bestCase = feature.bestCase;
      lines.push(
        `| ${feature.id} | ${typeLabel(feature.type)} | ${feature.route || "-"} | ${feature.label} | ${bestCase ? bestCase.id : "-"} | ${bestCase ? bestCase.score : 0} | ${bestCase ? bestCase.matchSource : "-"} | ${feature.executionStatus} | ${formatExecutionSummary(feature.executionSummary)} | ${feature.matchedRequirementIds.join("、") || "-"} |`
      );
    }
    lines.push("");
  }

  const requirementIssues = (report.requirements ?? []).filter(
    (requirement) => requirement.withoutCases || requirement.notObserved || requirement.missingCaseIds.length > 0
  );
  if (requirementIssues.length > 0) {
    lines.push("## 需求侧问题");
    lines.push("");
    lines.push("| 需求 | 标题 | 有效用例数 | 缺失用例 | 问题 | 最佳页面匹配分 | 关联用例 |");
    lines.push("|---|---|---:|---|---|---:|---|");
    for (const requirement of requirementIssues) {
      const issues: string[] = [];
      if (requirement.withoutCases) issues.push("无用例");
      if (requirement.notObserved) issues.push("页面基线未观测");
      if (requirement.missingCaseIds.length > 0) issues.push("孤立用例关联");
      lines.push(
        `| ${requirement.id} | ${requirement.title} | ${requirement.caseCount} | ${requirement.missingCaseIds.join("、") || "-"} | ${issues.join("、")} | ${requirement.bestPageFeatureScore} | ${formatLinkedCases(requirement.linkedCases)} |`
      );
    }
    lines.push("");
  }

  if (audit !== undefined) {
    lines.push("## 覆盖明细");
    lines.push("");
    lines.push(`### 已覆盖功能（${audit.details.coveredFeatures.length}）`);
    lines.push("");
    if (audit.details.coveredFeatures.length === 0) {
      lines.push("无。");
    } else {
      lines.push("| ID | 功能 | 类型 | 页面 | 状态 | 已确认映射用例 | 执行状态 |");
      lines.push("|---|---|---|---|---|---|---|");
      for (const feature of audit.details.coveredFeatures.slice(0, 200)) {
        lines.push(
          `| ${tableCell(feature.id)} | ${tableCell(feature.label)} | ${tableCell(typeLabel(feature.type))} | ${tableCell(feature.route || "-")} | ${tableCell(feature.status)} | ${tableCell(feature.confirmedCaseIds.join("、") || "-")} | ${tableCell(feature.executionStatus)} |`
        );
      }
      if (audit.details.coveredFeatures.length > 200) {
        lines.push(`| ... | 其余 ${audit.details.coveredFeatures.length - 200} 项详见 JSON 报告 | - | - | - | - | - |`);
      }
    }
    lines.push("");
    lines.push(`### 未覆盖功能（${audit.details.uncoveredFeatures.length}）`);
    lines.push("");
    if (audit.details.uncoveredFeatures.length === 0) {
      lines.push("无。");
    } else {
      lines.push("| ID | 功能 | 类型 | 页面 | 状态 | 待审核用例 | 原因 |");
      lines.push("|---|---|---|---|---|---|---|");
      for (const feature of audit.details.uncoveredFeatures.slice(0, 200)) {
        lines.push(
          `| ${tableCell(feature.id)} | ${tableCell(feature.label)} | ${tableCell(typeLabel(feature.type))} | ${tableCell(feature.route || "-")} | ${tableCell(feature.status)} | ${tableCell(feature.pendingCaseIds.join("、") || "-")} | ${tableCell(feature.reason)} |`
        );
      }
      if (audit.details.uncoveredFeatures.length > 200) {
        lines.push(`| ... | 其余 ${audit.details.uncoveredFeatures.length - 200} 项详见 JSON 报告 | - | - | - | - | - |`);
      }
    }
    lines.push("");
    lines.push(`### 已覆盖需求（${audit.details.coveredRequirements.length}）`);
    lines.push("");
    lines.push("| 需求 | 标题 | 匹配功能 | 关联用例数 | 已执行 | 通过 |");
    lines.push("|---|---|---|---:|---|---|");
    for (const requirement of audit.details.coveredRequirements.slice(0, 200)) {
      lines.push(
        `| ${tableCell(requirement.id)} | ${tableCell(requirement.title)} | ${tableCell(requirement.matchedFeatureIds.join("、") || "-")} | ${requirement.caseCount} | ${tableCell(requirement.executedCaseIds.join("、") || "-")} | ${tableCell(requirement.passedCaseIds.join("、") || "-")} |`
      );
    }
    lines.push("");
    lines.push(`### 未覆盖需求（${audit.details.uncoveredRequirements.length}）`);
    lines.push("");
    if (audit.details.uncoveredRequirements.length === 0) {
      lines.push("无。");
    } else {
      lines.push("| 需求 | 标题 | 用例数 | 无用例 | 页面未观测 |");
      lines.push("|---|---|---:|---|---|");
      for (const requirement of audit.details.uncoveredRequirements) {
        lines.push(
          `| ${tableCell(requirement.id)} | ${tableCell(requirement.title)} | ${requirement.caseCount} | ${requirement.withoutCases ? "是" : "否"} | ${requirement.notObserved ? "是" : "否"} |`
        );
      }
    }
    lines.push("");
    lines.push(`### 已执行用例（${audit.details.executedCases.length}）`);
    lines.push("");
    if (audit.details.executedCases.length === 0) {
      lines.push("无。");
    } else {
      lines.push("| 用例 | 标题 | 状态 | 可信 | 来源 | runId | 关联功能 |");
      lines.push("|---|---|---|---|---|---|---|");
      for (const item of audit.details.executedCases.slice(0, 200)) {
        lines.push(
          `| ${tableCell(item.id)} | ${tableCell(item.title)} | ${tableCell(item.status)} | ${item.trusted ? "是" : "否"} | ${tableCell(item.source ?? "-")} | ${tableCell(item.runId ?? "-")} | ${tableCell(item.linkedFeatureIds.join("、") || "-")} |`
        );
      }
      if (audit.details.executedCases.length > 200) {
        lines.push(`| ... | 其余 ${audit.details.executedCases.length - 200} 项详见 JSON 报告 | - | - | - | - | - |`);
      }
    }
    lines.push("");
    lines.push(`### 未执行用例（${audit.details.notExecutedCases.length}）`);
    lines.push("");
    if (audit.details.notExecutedCases.length === 0) {
      lines.push("无。");
    } else {
      lines.push("| 用例 | 标题 | 需求 | 状态 |");
      lines.push("|---|---|---|---|");
      for (const item of audit.details.notExecutedCases.slice(0, 200)) {
        lines.push(
          `| ${tableCell(item.id)} | ${tableCell(item.title)} | ${tableCell(item.req ?? "-")} | ${tableCell(item.status)} |`
        );
      }
      if (audit.details.notExecutedCases.length > 200) {
        lines.push(`| ... | 其余 ${audit.details.notExecutedCases.length - 200} 项详见 JSON 报告 | - | - |`);
      }
    }
    lines.push("");
    lines.push("### 未建立可信映射的对象");
    lines.push("");
    lines.push(
      `- 未建立可信映射功能：${audit.details.untrustedMappingObjects.features.length} 个`
    );
    lines.push(...listWithLimit(audit.details.untrustedMappingObjects.features, 100, (feature) => `  - ${feature.id} ${feature.label}（${feature.status}）${feature.pendingCaseIds.length > 0 ? `，待审候选 ${feature.pendingCaseIds.join("、")}` : ""}`));
    lines.push(
      `- 无已确认映射关联的用例：${audit.details.untrustedMappingObjects.casesWithoutTrustedMapping.length} 个${audit.details.untrustedMappingObjects.casesWithoutTrustedMapping.length > 0 ? `（${audit.details.untrustedMappingObjects.casesWithoutTrustedMapping.slice(0, 100).join("、")}${audit.details.untrustedMappingObjects.casesWithoutTrustedMapping.length > 100 ? "…" : ""}）` : ""}`
    );
    lines.push("");

    lines.push("## 映射证据");
    lines.push("");
    if (audit.mappingEvidence.length === 0) {
      lines.push("无映射记录。");
    } else {
      lines.push("| 源对象 ID | 目标对象 ID | 映射类型 | 映射方式 | 置信度 | 可信状态 | 人工确认 |");
      lines.push("|---|---|---|---|---:|---|---|");
      for (const item of audit.mappingEvidence.slice(0, 200)) {
        lines.push(
          `| ${tableCell(item.sourceObjectId)} | ${tableCell(item.targetObjectId)} | ${tableCell(item.mappingTypeLabel)} | ${tableCell(item.method)} | ${item.confidence} | ${tableCell(item.trustStatus)} | ${item.manuallyConfirmed ? `是${item.confirmedBy ? `（${tableCell(item.confirmedBy)}）` : ""}` : "否"} |`
        );
      }
      if (audit.mappingEvidence.length > 200) {
        lines.push(`| ... | 其余 ${audit.mappingEvidence.length - 200} 条详见 JSON 报告 | - | - | - | - | - |`);
      }
    }
    lines.push("");

    lines.push("## 异常清单");
    lines.push("");
    if (audit.anomalies.length === 0) {
      lines.push("无异常。");
    } else {
      lines.push("| 类别 | 级别 | 代码 | 对象 | 说明 |");
      lines.push("|---|---|---|---|---|");
      for (const anomaly of audit.anomalies.slice(0, 200)) {
        lines.push(
          `| ${tableCell(anomaly.category)} | ${tableCell(anomaly.severity)} | ${tableCell(anomaly.code)} | ${tableCell(anomaly.objectIds.join("、") || "-")} | ${tableCell(anomaly.message)} |`
        );
      }
      if (audit.anomalies.length > 200) {
        lines.push(`| ... | 其余 ${audit.anomalies.length - 200} 条详见 JSON 报告 | - | - | - |`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

export function renderSupplementalCasesMarkdown(report: SupplementalCasesReport): string {
  const lines: string[] = [];
  lines.push("# 补充回归测试用例（自动生成候选）");
  lines.push("");
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 项目：${report.project || "-"}`);
  lines.push(`- 来源：${report.sourceCoverage || "coverage-gap"}`);
  lines.push(`- 候选数：${report.cases.length}`);
  lines.push("- 说明：候选状态均为 `CANDIDATE` / `PENDING`，未经人工审核与执行不得计入覆盖率。");
  lines.push("- 风险策略：未知操作默认 caution；写操作/高危操作/未知操作均需人工批准；仅明确只读且已验证的场景允许 autoExecutable。");
  lines.push("");
  lines.push("## 一、候选总表");
  lines.push("");
  lines.push("| ID | 优先级 | 页面 | 来源功能 | 类型 | 风险 | 需人工批准 | DSL 风险建议 | 需求映射 |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  for (const caseItem of report.cases) {
    lines.push(
      `| ${caseItem.id} | ${caseItem.priority} | ${caseItem.sourceRoute || "-"} | ${caseItem.title.replace(/^补测：/, "")} | ${typeLabel(caseItem.sourceType)} | ${caseItem.risk} | ${caseItem.requiresApproval ? "是" : "否"} | ${caseItem.dslRisk} | ${caseItem.requirementId ?? "待确认"} |`
    );
  }
  lines.push("");
  lines.push("## 二、编号步骤");
  lines.push("");
  for (const caseItem of report.cases) {
    lines.push(`### ${caseItem.id} ${caseItem.title}`);
    lines.push("");
    lines.push(`- **优先级**：${caseItem.priority}`);
    lines.push(`- **来源**：${caseItem.sourceFeature}｜${caseItem.sourceRoute || "-"}`);
    lines.push(`- **类型**：${typeLabel(caseItem.sourceType)}`);
    lines.push(
      `- **风险**：${caseItem.risk}（建议 DSL 风险：${caseItem.dslRisk}；需人工批准：${caseItem.requiresApproval ? "是" : "否"}）`
    );
    lines.push(`- **风险理由**：${caseItem.riskReason}`);
    lines.push(`- **可自动执行**：${caseItem.autoExecutable ? "是（已验证只读）" : "否（需人工确认数据/环境/操作后果）"}`);
    lines.push(`- **需求映射**：${caseItem.requirementId ?? "待人工确认"}`);
    lines.push("- **步骤**：");
    for (const step of caseItem.steps) {
      lines.push(`  ${step}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
