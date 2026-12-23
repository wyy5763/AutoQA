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
    ["confirmed", "passed", "COVERED", "valid", "trusted", "pass"].includes(status)
      ? "ok"
      : ["rejected", "failed", "error", "GAP", "blocked", "untrusted", "fail"].includes(status)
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

  const audit = report.audit;
  let auditHeader = "";
  let auditDetails = "";
  if (audit !== undefined) {
    const conclusionCls =
      audit.conclusion.status === "pass"
        ? "ok"
        : audit.conclusion.status === "risk" || audit.conclusion.status === "insufficient"
          ? "warn"
          : "bad";
    const overviewRows = [
      ["项目", audit.overview.project || "-"],
      ["环境", audit.overview.env || "-"],
      ["审计时间", audit.overview.auditTime],
      ["数据版本/校验摘要", audit.overview.dataVersion],
      [
        "数据来源",
        audit.overview.dataSources
          .map(
            (source) =>
              `${source.role}: ${source.path}${source.sha256 ? ` (sha256:${source.sha256}${source.bytes !== undefined ? `, ${source.bytes} bytes` : ""})` : source.bytes !== undefined ? ` (${source.bytes} bytes)` : ""}`
          )
          .join("；") || "-"
      ],
      ["功能数量", `${audit.overview.featureCount}（基线 ${audit.overview.baselineFeatureCount}）`],
      ["需求数量", String(audit.overview.requirementCount)],
      ["测试用例数量", String(audit.overview.caseCount)],
      [
        "执行记录数量",
        `${audit.overview.executionRecordCount}（legacy 用例 ${audit.overview.legacyExecutionCaseCount}）`
      ],
      ["映射数量", String(audit.overview.mappingCount)]
    ]
      .map(
        ([label, value]) =>
          `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`
      )
      .join("");
    const metricRows = audit.metrics
      .map(
        (metric) =>
          `<tr><td>${escapeHtml(metric.label)}</td><td>${metric.numerator}</td><td>${metric.denominator}（${escapeHtml(metric.denominatorKey)}）</td><td>${metric.value}%</td><td>${escapeHtml(metric.formula)}</td><td>${badge(metric.integrityStatus === "valid" ? "valid" : "blocked")} ${escapeHtml(metric.integrityNote)}</td></tr>`
      )
      .join("");
    const reasonList = `<ul>${audit.conclusion.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>`;
    auditHeader = `<section><h2>审计结论</h2><p><span class="badge ${conclusionCls}">${escapeHtml(audit.conclusion.label)}</span> <span class="muted">${escapeHtml(audit.conclusion.status)}</span></p>${reasonList}<p class="muted">数据完整性：${audit.integrityStatus.valid ? "通过" : `存在问题（${audit.integrityStatus.issueCount}，阻塞 ${audit.integrityStatus.blockingIssueCount}）`} · 正式统计：${audit.integrityStatus.formalStatsEligible ? "可用" : "不可用"}</p></section>
<section><h2>项目概览</h2><table><tbody>${overviewRows}</tbody></table></section>
<section><h2>覆盖率指标（审计口径）</h2><table><thead><tr><th>指标</th><th>覆盖数量（分子）</th><th>总数量（分母）</th><th>覆盖率</th><th>计算口径</th><th>数据完整性状态</th></tr></thead><tbody>${metricRows}</tbody></table></section>`;

    const featureRows = (items: typeof audit.details.coveredFeatures, uncovered: boolean): string => {
      if (items.length === 0) return "";
      const rows = items
        .slice(0, 200)
        .map((feature) =>
          uncovered
            ? `<tr><td>${escapeHtml(feature.id)}</td><td>${escapeHtml(feature.label)}</td><td>${escapeHtml(typeLabel(feature.type))}</td><td>${escapeHtml(feature.route || "-")}</td><td>${badge(feature.status)}</td><td>${escapeHtml(feature.pendingCaseIds.join("、") || "-")}</td><td>${escapeHtml(feature.reason)}</td></tr>`
            : `<tr><td>${escapeHtml(feature.id)}</td><td>${escapeHtml(feature.label)}</td><td>${escapeHtml(typeLabel(feature.type))}</td><td>${escapeHtml(feature.route || "-")}</td><td>${badge(feature.status)}</td><td>${escapeHtml(feature.confirmedCaseIds.join("、") || "-")}</td><td>${escapeHtml(feature.executionStatus)}</td></tr>`
        )
        .join("");
      const rowsHtml =
        items.length > 200
          ? `${rows}<tr><td colspan="${uncovered ? 7 : 7}" class="muted">其余 ${items.length - 200} 项详见 JSON 报告</td></tr>`
          : rows;
      return uncovered
        ? `<h3>未覆盖功能（${items.length}）</h3><table><thead><tr><th>ID</th><th>功能</th><th>类型</th><th>页面</th><th>状态</th><th>待审核用例</th><th>原因</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
        : `<h3>已覆盖功能（${items.length}）</h3><table><thead><tr><th>ID</th><th>功能</th><th>类型</th><th>页面</th><th>状态</th><th>已确认映射用例</th><th>执行状态</th></tr></thead><tbody>${rowsHtml}</tbody></table>`;
    };
    const requirementRowsHtml = audit.details.coveredRequirements
      .slice(0, 200)
      .map(
        (requirement) =>
          `<tr><td>${escapeHtml(requirement.id)}</td><td>${escapeHtml(requirement.title)}</td><td>${escapeHtml(requirement.matchedFeatureIds.join("、") || "-")}</td><td>${requirement.caseCount}</td><td>${escapeHtml(requirement.executedCaseIds.join("、") || "-")}</td><td>${escapeHtml(requirement.passedCaseIds.join("、") || "-")}</td></tr>`
      )
      .join("");
    const uncoveredRequirementRows = audit.details.uncoveredRequirements
      .map(
        (requirement) =>
          `<tr><td>${escapeHtml(requirement.id)}</td><td>${escapeHtml(requirement.title)}</td><td>${requirement.caseCount}</td><td>${requirement.withoutCases ? "是" : "否"}</td><td>${requirement.notObserved ? "是" : "否"}</td></tr>`
      )
      .join("");
    const executedCaseRows = audit.details.executedCases
      .slice(0, 200)
      .map(
        (item) =>
          `<tr><td>${escapeHtml(item.id)}</td><td>${escapeHtml(item.title)}</td><td>${badge(item.status)}</td><td>${item.trusted ? "是" : "否"}</td><td>${escapeHtml(item.source ?? "-")}</td><td>${escapeHtml(item.runId ?? "-")}</td><td>${escapeHtml(item.linkedFeatureIds.join("、") || "-")}</td></tr>`
      )
      .join("");
    const notExecutedCaseRows = audit.details.notExecutedCases
      .slice(0, 200)
      .map(
        (item) =>
          `<tr><td>${escapeHtml(item.id)}</td><td>${escapeHtml(item.title)}</td><td>${escapeHtml(item.req ?? "-")}</td><td>${escapeHtml(item.status)}</td></tr>`
      )
      .join("");
    const untrustedFeatures = audit.details.untrustedMappingObjects.features
      .slice(0, 100)
      .map(
        (feature) =>
          `<li>${escapeHtml(feature.id)} ${escapeHtml(feature.label)}（${escapeHtml(feature.status)}）${feature.pendingCaseIds.length > 0 ? `，待审候选 ${escapeHtml(feature.pendingCaseIds.join("、"))}` : ""}</li>`
      )
      .join("");
    const untrustedCases = audit.details.untrustedMappingObjects.casesWithoutTrustedMapping;
    const mappingEvidenceRows = audit.mappingEvidence
      .slice(0, 200)
      .map(
        (item) =>
          `<tr><td>${escapeHtml(item.sourceObjectId)}</td><td>${escapeHtml(item.targetObjectId)}</td><td>${escapeHtml(item.mappingTypeLabel)}</td><td>${escapeHtml(item.method)}</td><td>${item.confidence}</td><td>${badge(item.trustStatus)}</td><td>${item.manuallyConfirmed ? `是${item.confirmedBy ? `（${escapeHtml(item.confirmedBy)}）` : ""}` : "否"}</td></tr>`
      )
      .join("");
    const anomalyRows = audit.anomalies
      .slice(0, 200)
      .map(
        (anomaly) =>
          `<tr><td>${escapeHtml(anomaly.category)}</td><td>${badge(anomaly.severity === "error" ? "error" : anomaly.severity === "warning" ? "warning" : "info")}</td><td>${escapeHtml(anomaly.code)}</td><td>${escapeHtml(anomaly.objectIds.join("、") || "-")}</td><td>${escapeHtml(anomaly.message)}</td></tr>`
      )
      .join("");
    auditDetails = `<section><h2>覆盖明细</h2>${featureRows(audit.details.coveredFeatures, false)}${featureRows(audit.details.uncoveredFeatures, true)}<h3>已覆盖需求（${audit.details.coveredRequirements.length}）</h3>${audit.details.coveredRequirements.length > 0 ? `<table><thead><tr><th>需求</th><th>标题</th><th>匹配功能</th><th>关联用例数</th><th>已执行</th><th>通过</th></tr></thead><tbody>${requirementRowsHtml}</tbody></table>` : `<p class="muted">无。</p>`}<h3>未覆盖需求（${audit.details.uncoveredRequirements.length}）</h3>${audit.details.uncoveredRequirements.length > 0 ? `<table><thead><tr><th>需求</th><th>标题</th><th>用例数</th><th>无用例</th><th>页面未观测</th></tr></thead><tbody>${uncoveredRequirementRows}</tbody></table>` : `<p class="muted">无。</p>`}<h3>已执行用例（${audit.details.executedCases.length}）</h3>${audit.details.executedCases.length > 0 ? `<table><thead><tr><th>用例</th><th>标题</th><th>状态</th><th>可信</th><th>来源</th><th>runId</th><th>关联功能</th></tr></thead><tbody>${executedCaseRows}</tbody></table>` : `<p class="muted">无。</p>`}<h3>未执行用例（${audit.details.notExecutedCases.length}）</h3>${audit.details.notExecutedCases.length > 0 ? `<table><thead><tr><th>用例</th><th>标题</th><th>需求</th><th>状态</th></tr></thead><tbody>${notExecutedCaseRows}</tbody></table>` : `<p class="muted">无。</p>`}<h3>未建立可信映射的对象</h3><p class="muted">未建立可信映射功能 ${audit.details.untrustedMappingObjects.features.length} 个；无已确认映射关联的用例 ${untrustedCases.length} 个${untrustedCases.length > 0 ? `（${escapeHtml(untrustedCases.slice(0, 100).join("、"))}${untrustedCases.length > 100 ? "…" : ""}）` : ""}</p><ul>${untrustedFeatures}</ul></section>
<section><h2>映射证据（${audit.mappingEvidence.length}）</h2>${mappingEvidenceRows.length > 0 ? `<table><thead><tr><th>源对象 ID</th><th>目标对象 ID</th><th>映射类型</th><th>映射方式</th><th>置信度</th><th>可信状态</th><th>人工确认</th></tr></thead><tbody>${mappingEvidenceRows}</tbody></table>${audit.mappingEvidence.length > 200 ? `<p class="muted">其余 ${audit.mappingEvidence.length - 200} 条详见 JSON 报告。</p>` : ""}` : `<p class="muted">无映射记录。</p>`}</section>
<section><h2>异常清单（${audit.anomalies.length}）</h2>${anomalyRows.length > 0 ? `<table><thead><tr><th>类别</th><th>级别</th><th>代码</th><th>对象</th><th>说明</th></tr></thead><tbody>${anomalyRows}</tbody></table>${audit.anomalies.length > 200 ? `<p class="muted">其余 ${audit.anomalies.length - 200} 条详见 JSON 报告。</p>` : ""}` : `<p class="muted">无异常。</p>`}</section>`;
  }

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
${auditHeader}
${recommendations}
${reviewSection}
${integritySection}
${gapSection}
${weakSection}
${evidenceSection}
${auditDetails}
${requirementSection}
</main>
</body>
</html>
`;
}
