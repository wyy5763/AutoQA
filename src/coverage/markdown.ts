import { TYPE_LABELS } from "./matching.js";
import type { CoverageReport, SupplementalCasesReport } from "./types.js";

function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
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
  lines.push(`- 已可靠覆盖：${summary.covered}（严格覆盖率 ${summary.strictCoverageRate}%）`);
  lines.push(`- 弱映射：${summary.mapped} · 待确认：${summary.ambiguous}`);
  lines.push(`- 缺口：${summary.gaps}（其中需求无用例 ${summary.requirementWithoutCase}）`);
  lines.push(`- 综合覆盖率：${summary.coverageRate}%`);
  lines.push(
    `- 需求无用例：${summary.requirementsWithoutCases} · 页面未观测需求：${summary.requirementsNotObserved}`
  );
  lines.push("");

  if (report.recommendations.length > 0) {
    lines.push("## 建议");
    lines.push("");
    for (const recommendation of report.recommendations) {
      lines.push(`- ${recommendation}`);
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
    lines.push("| ID | 类型 | 页面 | 功能 | 状态 | 原因 |");
    lines.push("|---|---|---|---|---|---|");
    for (const feature of gaps) {
      lines.push(
        `| ${feature.id} | ${typeLabel(feature.type)} | ${feature.route || "-"} | ${feature.label} | ${feature.status} | ${feature.reason} |`
      );
    }
    lines.push("");
  }

  const weak = (report.ambiguities ?? []).slice(0, 50);
  if (weak.length > 0) {
    lines.push("## 弱匹配/待确认");
    lines.push("");
    lines.push("| ID | 类型 | 页面 | 功能 | 最接近用例 | 分数 |");
    lines.push("|---|---|---|---|---|---:|");
    for (const feature of weak) {
      const bestCase = feature.bestCase;
      lines.push(
        `| ${feature.id} | ${typeLabel(feature.type)} | ${feature.route || "-"} | ${feature.label} | ${bestCase ? bestCase.id : "-"} | ${bestCase ? bestCase.score : 0} |`
      );
    }
    lines.push("");
  }

  const requirementIssues = (report.requirements ?? []).filter(
    (requirement) => requirement.withoutCases || requirement.notObserved
  );
  if (requirementIssues.length > 0) {
    lines.push("## 需求侧问题");
    lines.push("");
    lines.push("| 需求 | 标题 | 用例数 | 问题 | 最佳页面匹配分 |");
    lines.push("|---|---|---:|---|---:|");
    for (const requirement of requirementIssues) {
      const issues: string[] = [];
      if (requirement.withoutCases) issues.push("无用例");
      if (requirement.notObserved) issues.push("页面基线未观测");
      lines.push(
        `| ${requirement.id} | ${requirement.title} | ${requirement.caseCount} | ${issues.join("、")} | ${requirement.bestPageFeatureScore} |`
      );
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
  lines.push("");
  lines.push("## 一、候选总表");
  lines.push("");
  lines.push("| ID | 优先级 | 页面 | 来源功能 | 类型 | 风险 | DSL 风险建议 | 需求映射 |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const caseItem of report.cases) {
    lines.push(
      `| ${caseItem.id} | ${caseItem.priority} | ${caseItem.sourceRoute || "-"} | ${caseItem.title.replace(/^补测：/, "")} | ${typeLabel(caseItem.sourceType)} | ${caseItem.risk} | ${caseItem.dslRisk} | ${caseItem.requirementId ?? "待确认"} |`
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
    lines.push(`- **风险**：${caseItem.risk}（建议 DSL 风险：${caseItem.dslRisk}）`);
    lines.push(`- **可自动执行**：${caseItem.autoExecutable ? "是（只读）" : "否（需人工确认数据/环境）"}`);
    lines.push(`- **需求映射**：${caseItem.requirementId ?? "待人工确认"}`);
    lines.push("- **步骤**：");
    for (const step of caseItem.steps) {
      lines.push(`  ${step}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
