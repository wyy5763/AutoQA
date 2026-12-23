import { mappingTypeLabel } from "./mapping.js";
import { TYPE_LABELS } from "./matching.js";
import type { CoverageReport } from "./types.js";

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

function metricCard(label: string, value: string, detail: string): string {
  return `<div class="card"><div class="card-label">${escapeHtml(label)}</div><div class="card-value">${escapeHtml(value)}</div><div class="card-detail">${escapeHtml(detail)}</div></div>`;
}

function badge(status: string): string {
  const cls =
    status === "confirmed" || status === "passed" || status === "COVERED"
      ? "ok"
      : status === "rejected" || status === "failed" || status === "error" || status === "GAP"
        ? "bad"
        : "warn";
  return `<span class="badge ${cls}">${escapeHtml(status)}</span>`;
}

/**
 * Renders a dependency-free, self-contained HTML coverage report with the
 * five trusted metrics, review queue, integrity issues, gaps and evidence.
 */
export function renderCoverageGapHtml(report: CoverageReport): string {
  const summary = report.summary;
  const totals = summary.totals;
  const cards = [
    metricCard(
      "映射覆盖率",
      `${summary.mappingCoverage}%`,
      `${totals.mappedFeatures}/${totals.totalFeatures} 功能已确认映射（pending ${report.mappingSummary.pending}）`
    ),
    metricCard(
      "执行覆盖率",
      `${summary.executionCoverage}%`,
      `${totals.executedFeatures}/${totals.totalFeatures} 功能已执行`
    ),
    metricCard(
      "功能通过覆盖率",
      `${summary.featurePassCoverage}%`,
      `${totals.passedFeatures}/${totals.totalFeatures} 功能通过`
    ),
    metricCard(
      "用例执行覆盖率",
      `${summary.caseExecutionCoverage}%`,
      `${totals.executedCases}/${totals.totalCases} 用例已执行`
    ),
    metricCard(
      "已执行用例通过率",
      `${summary.executedCasePassRate}%`,
      `${totals.passedCases}/${totals.executedCases} 通过，失败 ${totals.failedCases}，错误 ${totals.errorCases}`
    )
  ].join("");

  const recommendations =
    report.recommendations.length > 0
      ? `<section><h2>建议</h2><ul>${report.recommendations
          .map((item) => `<li>${escapeHtml(item)}</li>`)
          .join("")}</ul></section>`
      : "";

  const reviewRows = report.mappings
    .filter((mapping) => mapping.reviewStatus !== "confirmed")
    .slice(0, 200)
    .map(
      (mapping) =>
        `<tr><td>${escapeHtml(mapping.featureId)}</td><td>${escapeHtml(mapping.caseId)}</td><td>${escapeHtml(mappingTypeLabel(mapping.mappingType))}</td><td>${escapeHtml(mapping.mappingConfidence)}</td><td>${escapeHtml(mapping.source)}</td><td>${badge(mapping.reviewStatus)}</td><td>${escapeHtml(mapping.mappingEvidence.map((item) => item.description).join("；"))}</td></tr>`
    )
    .join("");
  const reviewSection =
    reviewRows.length > 0
      ? `<section><h2>映射审核队列</h2><table><thead><tr><th>功能</th><th>用例</th><th>类型</th><th>置信度</th><th>来源</th><th>状态</th><th>证据</th></tr></thead><tbody>${reviewRows}</tbody></table></section>`
      : `<section><h2>映射审核队列</h2><p class="muted">无待确认或已拒绝映射。</p></section>`;

  const integrityRows = report.integrity.issues
    .map(
      (issue) =>
        `<tr><td>${escapeHtml(issue.code)}</td><td>${badge(issue.severity === "error" ? "error" : "warning")}</td><td>${escapeHtml(issue.requirementId ?? "-")}</td><td>${escapeHtml(issue.caseId ?? "-")}</td><td>${escapeHtml(issue.message)}</td></tr>`
    )
    .join("");
  const integritySection =
    report.integrity.issues.length > 0
      ? `<section><h2>数据完整性问题（${report.integrity.issueCount}，阻塞 ${report.integrity.blockingIssueCount}）</h2><table><thead><tr><th>代码</th><th>级别</th><th>需求</th><th>用例</th><th>说明</th></tr></thead><tbody>${integrityRows}</tbody></table></section>`
      : `<section><h2>数据完整性</h2><p class="muted">通过，无完整性问题。</p></section>`;

  const gapRows = (report.gaps ?? [])
    .map(
      (feature) =>
        `<tr><td>${escapeHtml(feature.id)}</td><td>${escapeHtml(typeLabel(feature.type))}</td><td>${escapeHtml(feature.route || "-")}</td><td>${escapeHtml(feature.label)}</td><td>${badge(feature.status)}</td><td>${escapeHtml(feature.executionStatus)}</td><td>${escapeHtml(feature.trust.pendingReview ? "是" : "否")}</td><td>${escapeHtml(feature.reason)}</td></tr>`
    )
    .join("");
  const gapSection = `<section><h2>页面功能缺口（${report.gaps.length}）</h2>${
    gapRows.length > 0
      ? `<table><thead><tr><th>ID</th><th>类型</th><th>页面</th><th>功能</th><th>状态</th><th>执行状态</th><th>待审核</th><th>原因</th></tr></thead><tbody>${gapRows}</tbody></table>`
      : `<p class="muted">无缺口。</p>`
  }</section>`;

  const weakRows = (report.ambiguities ?? [])
    .slice(0, 100)
    .map((feature) => {
      const bestCase = feature.bestCase;
      return `<tr><td>${escapeHtml(feature.id)}</td><td>${escapeHtml(feature.label)}</td><td>${escapeHtml(bestCase ? bestCase.id : "-")}</td><td>${escapeHtml(bestCase ? bestCase.score : 0)}</td><td>${escapeHtml(bestCase ? bestCase.matchSource : "-")}</td><td>${escapeHtml(feature.status)}</td><td>${escapeHtml(feature.trust.executionStatus)}</td></tr>`;
    })
    .join("");
  const weakSection =
    weakRows.length > 0
      ? `<section><h2>弱匹配 / 待人工确认</h2><table><thead><tr><th>ID</th><th>功能</th><th>最接近用例</th><th>分数</th><th>来源</th><th>映射状态</th><th>可信执行状态</th></tr></thead><tbody>${weakRows}</tbody></table></section>`
      : "";

  const evidenceRows = report.caseExecutions
    .filter((item) => item.recordCount > 0 || item.status !== "not-executed")
    .map(
      (item) =>
        `<tr><td>${escapeHtml(item.id)}</td><td>${escapeHtml(item.title)}</td><td>${badge(item.status)}</td><td>${item.trusted ? "是" : "否"}</td><td>${escapeHtml(item.source ?? "-")}</td><td>${escapeHtml(item.runId ?? "-")}</td><td>${escapeHtml(item.linkedFeatureIds.join("、") || "-")}</td><td>${escapeHtml(item.finishedAt ?? item.startedAt ?? "-")}</td><td>${escapeHtml(item.failureReason ?? "-")}</td></tr>`
    )
    .join("");
  const evidenceSection =
    evidenceRows.length > 0
      ? `<section><h2>执行证据链</h2><table><thead><tr><th>用例</th><th>标题</th><th>状态</th><th>可信</th><th>来源</th><th>runId</th><th>关联功能</th><th>时间</th><th>失败原因</th></tr></thead><tbody>${evidenceRows}</tbody></table></section>`
      : "";

  const requirementRows = (report.requirements ?? [])
    .filter((requirement) => requirement.withoutCases || requirement.notObserved || requirement.missingCaseIds.length > 0)
    .map(
      (requirement) =>
        `<tr><td>${escapeHtml(requirement.id)}</td><td>${escapeHtml(requirement.title)}</td><td>${requirement.caseCount}</td><td>${escapeHtml(requirement.missingCaseIds.join("、") || "-")}</td><td>${requirement.withoutCases ? "无用例" : requirement.notObserved ? "页面基线未观测" : "孤立用例关联"}</td><td>${escapeHtml(requirement.linkedCases.map((item) => `${item.id}:${item.executed ? item.outcome ?? "unknown" : "not-executed"}`).join("、") || "-")}</td></tr>`
    )
    .join("");
  const requirementSection =
    requirementRows.length > 0
      ? `<section><h2>需求侧问题</h2><table><thead><tr><th>需求</th><th>标题</th><th>有效用例数</th><th>缺失用例</th><th>问题</th><th>关联用例</th></tr></thead><tbody>${requirementRows}</tbody></table></section>`
      : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>覆盖缺口报告 - ${escapeHtml(report.project || "AutoQA")}</title>
<style>
:root { color-scheme: light; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: #f5f7fb; color: #1f2933; }
main { max-width: 1180px; margin: 0 auto; padding: 24px; }
h1 { margin: 0 0 8px; font-size: 26px; }
h2 { margin: 28px 0 12px; font-size: 18px; }
.meta { color: #52606d; font-size: 13px; line-height: 1.7; margin-bottom: 16px; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; }
.card { background: #fff; border-radius: 10px; padding: 14px 16px; box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08); }
.card-label { font-size: 12px; color: #52606d; }
.card-value { font-size: 26px; font-weight: 700; margin: 4px 0; color: #0b4f9c; }
.card-detail { font-size: 12px; color: #52606d; }
section { background: #fff; border-radius: 10px; padding: 14px 16px; margin-top: 16px; box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08); }
section h2 { margin-top: 0; }
table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #e4e7eb; vertical-align: top; word-break: break-word; }
th { color: #52606d; font-weight: 600; background: #f8fafc; }
.badge { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; }
.badge.ok { background: #e3f9e5; color: #1b7a3a; }
.badge.warn { background: #fff4e5; color: #9a5b00; }
.badge.bad { background: #fde8e8; color: #a61b1b; }
.muted { color: #7b8794; font-size: 13px; }
ul { margin: 8px 0 0; padding-left: 20px; }
li { margin: 4px 0; font-size: 13px; }
</style>
</head>
<body>
<main>
<h1>覆盖缺口报告</h1>
<div class="meta">
<div>项目：${escapeHtml(report.project || "-")} · 环境：${escapeHtml(report.env || "-")} · 生成时间：${escapeHtml(report.generatedAt)}</div>
<div>考虑功能 ${summary.consideredFeatures} / 基线 ${summary.totalBaselineFeatures} · 已覆盖 ${summary.covered} · 弱映射 ${summary.mapped} · 待确认 ${summary.ambiguous} · 缺口 ${summary.gaps}</div>
<div>策略：executionStrategy=${escapeHtml(report.policy.executionStrategy)} · passStrategy=${escapeHtml(report.policy.passStrategy)} · executionDenominator=${escapeHtml(report.policy.executionDenominator)} · passDenominator=${escapeHtml(report.policy.passDenominator)}</div>
<div>正式统计：${report.formalStats.eligible ? "可用" : `不可用（阻塞问题 ${report.formalStats.blockingIssueCount}）`} · 执行记录：总 ${report.executionDataSummary.totalRecords} / 可信 ${report.executionDataSummary.trustedRecords} / 未信任 ${report.executionDataSummary.untrustedRecords} · legacy 用例 ${report.executionDataSummary.legacyCases}</div>
<div>信任策略：textSimilarity=${report.trustPolicy.allowTextSimilarity}/${report.trustPolicy.textSimilarityThreshold} · stepAssertion=${report.trustPolicy.allowStepAssertion}/${report.trustPolicy.stepAssertionThreshold} · legacyExecutions=${report.trustPolicy.allowLegacyExecutions}</div>
</div>
<div class="cards">${cards}</div>
${recommendations}
${reviewSection}
${integritySection}
${gapSection}
${weakSection}
${evidenceSection}
${requirementSection}
</main>
</body>
</html>
`;
}
