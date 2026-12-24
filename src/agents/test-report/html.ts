import type { TestReport } from "./types.js";

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function rec(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function arr(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    : [];
}

function pct(value: unknown): string {
  return typeof value === "number" ? `${(value * 100).toFixed(1)}%` : "-";
}

function tableHtml(headers: string[], rows: Array<Array<unknown>>, empty = "（无）"): string {
  if (rows.length === 0) return `<p class="muted">${esc(empty)}</p>`;
  const head = headers.map((header) => `<th>${esc(header)}</th>`).join("");
  const body = rows
    .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
    .join("\n");
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function badge(value: unknown, kind: "status" | "severity" | "priority" | "level" = "status"): string {
  const text = String(value ?? "-");
  const cls = `${kind}-${text.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return `<span class="badge ${esc(cls)}">${esc(text)}</span>`;
}

const DIMENSION_LABELS: Record<string, string> = {
  functional: "功能",
  exception: "异常",
  boundary: "边界",
  permission: "权限",
  security: "安全",
  business_logic: "业务逻辑",
  data_consistency: "数据一致性",
  compatibility: "兼容",
  ux: "UX"
};

const DIMENSIONS = Object.keys(DIMENSION_LABELS);
const STATUS_LABELS: Record<string, string> = { scenario: "场景", exclusion: "排除", missing: "缺失" };

export function renderReportHtml(report: TestReport): string {
  const overview = rec(report.overview);
  const metrics = rec(report.metrics);
  const counts = rec(metrics.counts);
  const coverage = rec(report.coverage);
  const qualityGate = rec(overview.qualityGate);
  const featureCoverage = rec(metrics.featureIdentificationCoverage);
  const designCoverage = rec(metrics.testDesignCoverage);
  const executionCoverage = rec(metrics.testExecutionCoverage);
  const passRate = rec(metrics.testPassRate);
  const exceptionCoverage = rec(metrics.exceptionScenarioCoverage);
  const securityCoverage = rec(metrics.securityScenarioCoverage);

  const metricCards = [
    { label: "功能识别覆盖率", value: pct(featureCoverage.rate), detail: `${String(featureCoverage.mappedFeatures ?? 0)}/${String(featureCoverage.totalFeatures ?? 0)} 功能已映射页面` },
    { label: "测试设计覆盖率", value: pct(designCoverage.rate), detail: `${String(designCoverage.featuresWithScenario ?? 0)}/${String(designCoverage.totalFeatures ?? 0)} 功能有场景` },
    { label: "测试执行覆盖率", value: pct(executionCoverage.rate), detail: `${String(executionCoverage.executedCases ?? 0)}/${String(executionCoverage.totalCases ?? 0)} 用例实际执行` },
    { label: "测试通过率", value: pct(passRate.rate), detail: `${String(passRate.passed ?? 0)}/${String(passRate.executed ?? 0)} 执行用例通过` },
    { label: "异常场景覆盖率", value: pct(exceptionCoverage.rate), detail: `${String(exceptionCoverage.featuresWithScenario ?? 0)}/${String(exceptionCoverage.totalFeatures ?? 0)} 功能有异常场景` },
    { label: "安全场景覆盖率", value: pct(securityCoverage.rate), detail: `${String(securityCoverage.featuresWithScenario ?? 0)}/${String(securityCoverage.applicableFeatures ?? 0)} 触达安全能力功能有安全场景` }
  ]
    .map(
      (card) =>
        `<div class="card"><div class="card-label">${esc(card.label)}</div><div class="card-value">${esc(card.value)}</div><div class="card-detail">${esc(card.detail)}</div></div>`
    )
    .join("\n");

  const defects = arr(report.defects);
  const defectsTable = tableHtml(
    ["缺陷ID", "分类", "严重度", "标题", "用例", "已确认", "证据", "修复建议"],
    defects.map((defect) => [
      esc(defect.defectId),
      esc(defect.category),
      badge(defect.severity, "severity"),
      esc(defect.title),
      esc(defect.caseId ?? "-"),
      defect.confirmed === true ? "是" : "待确认",
      esc(Array.isArray(defect.evidenceRefs) ? (defect.evidenceRefs as unknown[]).join(", ") : "-"),
      esc(defect.suggestion ?? "-")
    ]),
    "未识别到产品缺陷（自动化故障单独记录，不计入产品缺陷）"
  );
  const defectDetails = defects
    .map(
      (defect) =>
        `<details class="defect"><summary>${esc(defect.defectId)} · ${esc(defect.title)}</summary><p><strong>分类/严重度：</strong>${esc(defect.category)} / ${esc(defect.severity)}</p><p><strong>描述：</strong>${esc(defect.description ?? "")}</p><p><strong>来源引用：</strong>${esc(Array.isArray(defect.sourceRefs) ? (defect.sourceRefs as unknown[]).join(", ") : "-")}</p></details>`
    )
    .join("\n");

  const automationIssues = arr(overview.automationIssues);
  const automationTable = tableHtml(
    ["问题ID", "类别", "标题", "用例", "说明"],
    automationIssues.map((issue) => [
      esc(issue.issueId),
      esc(issue.category),
      esc(issue.title),
      esc(issue.caseId ?? "-"),
      esc(issue.description ?? "-")
    ])
  );

  const featureRows = arr(coverage.features);
  const matrixRows = featureRows.map((row) => {
    const cells = arr(row.cells);
    const dimCells = DIMENSIONS.map((dim) => {
      const cell = cells.find((item) => item.dimension === dim);
      if (!cell) return `<td class="cell-none">-</td>`;
      const status = String(cell.status);
      const label = STATUS_LABELS[status] ?? status;
      const detail =
        status === "scenario"
          ? `${label} · 自动 ${String(cell.automatableCount ?? 0)}/${String((cell.scenarioIds as unknown[] | undefined)?.length ?? 0)}`
          : label;
      const title = cell.exclusionReason ? ` title="${esc(cell.exclusionReason)}"` : "";
      return `<td class="cell-${esc(status)}"${title}>${esc(detail)}</td>`;
    });
    return `<tr><td>${esc(row.featureId)}</td><td>${esc(row.featureName)}</td><td>${badge(row.priority, "priority")}</td><td>${esc(row.pageType ? `${String(row.pageId ?? "")} ${String(row.pageType)}` : "-")}</td>${dimCells.join("")}</tr>`;
  });
  const matrix = `<div class="table-scroll"><table class="matrix"><thead><tr><th>功能ID</th><th>功能</th><th>优先级</th><th>页面</th>${DIMENSIONS.map((dim) => `<th>${esc(DIMENSION_LABELS[dim] ?? dim)}</th>`).join("")}</tr></thead><tbody>${matrixRows.join("\n")}</tbody></table></div>`;

  const gaps = arr(coverage.gaps);
  const gapsTable = tableHtml(
    ["缺口ID", "功能点", "维度", "缺失场景", "类别", "严重度", "可补测", "建议动作"],
    gaps.map((gap) => [
      esc(gap.gapId),
      esc(gap.featureId),
      esc(gap.dimension),
      esc(gap.missingScenario),
      esc(gap.category),
      badge(gap.severity, "severity"),
      gap.closable === false ? "否" : "是",
      esc(gap.suggestedAction ?? "-")
    ]),
    "无覆盖缺口"
  );
  const unsupported = arr(coverage.unsupportedCapabilities);
  const unsupportedTable = tableHtml(
    ["能力ID", "描述", "DSL 缺口", "建议扩展", "影响场景"],
    unsupported.map((item) => [
      esc(item.capabilityId),
      esc(item.description),
      esc(item.dslGap),
      esc(item.suggestedExtension),
      esc(Array.isArray(item.affectedScenarioIds) ? (item.affectedScenarioIds as unknown[]).join(", ") : "-")
    ]),
    "无 DSL 能力缺口记录"
  );

  const unexecutedTable = tableHtml(
    ["类型", "ID", "标题", "优先级", "状态", "原因"],
    report.unexecuted.map((item) => [
      esc(item.type),
      esc(item.caseId ?? item.scenarioId ?? "-"),
      esc(item.title),
      esc(item.priority ?? "-"),
      badge(item.status),
      esc(item.reason)
    ]),
    "所有生成用例均已执行"
  );

  const risks = arr(report.riskAnalysis);
  const riskTable = tableHtml(
    ["等级", "风险", "依据"],
    risks.map((risk) => [badge(risk.level, "level"), esc(risk.risk), esc(risk.basis)]),
    "未识别到附加风险"
  );

  const retestHistory = arr(report.retestHistory ?? overview.retestHistory);
  const retestTable = tableHtml(
    ["轮次", "补测请求", "缺口数", "开始", "结束", "原因"],
    retestHistory.map((item) => [
      esc(item.round ?? "-"),
      esc(item.requestId ?? "-"),
      esc(Array.isArray(item.gaps) ? (item.gaps as unknown[]).length : "-"),
      esc(item.startedAt ?? "-"),
      esc(item.finishedAt ?? "-"),
      esc(item.reason ?? "-")
    ]),
    "本次任务未触发补测轮次"
  );

  const aiNotes = rec(overview.aiAutomationNotes);
  const narrative = rec(overview.aiNarrative);
  const limitations = Array.isArray(aiNotes.limitations) ? (aiNotes.limitations as unknown[]) : [];

  const traceLinks = arr(overview.traceabilityLinks);
  const traceTable = tableHtml(
    ["需求", "功能", "场景", "场景标题", "维度", "用例", "运行ID", "状态", "结果文件"],
    traceLinks.slice(0, 300).map((link) => [
      esc(link.requirementId ?? "-"),
      esc(link.featureId ?? "-"),
      esc(link.scenarioId ?? "-"),
      esc(link.scenarioTitle ?? link.scenarioId ?? "-"),
      esc(link.dimension ?? "-"),
      esc(link.caseId ?? "-"),
      esc(link.runId ?? "-"),
      badge(link.status),
      esc(link.resultPath ?? "-")
    ]),
    "无追溯链数据"
  );
  const artifacts = arr(report.traceability).filter((entry) => entry.artifact !== "ai-suggestion");
  const artifactTable = tableHtml(
    ["产物", "来源引用", "说明"],
    artifacts.map((entry) => [
      esc(entry.artifact),
      esc(Array.isArray(entry.sourceRefs) ? (entry.sourceRefs as unknown[]).join(", ") : "-"),
      esc(entry.note ?? "")
    ])
  );

  const process = arr(overview.agentProcess);
  const processTable = tableHtml(
    ["阶段", "状态", "尝试", "摘要", "开始", "结束"],
    process.map((stage) => [
      esc(stage.stage),
      badge(stage.status),
      esc(stage.attempts ?? "-"),
      esc(stage.summary ?? "-"),
      esc(stage.startedAt ?? "-"),
      esc(stage.finishedAt ?? "-")
    ])
  );

  const blockerList = (Array.isArray(qualityGate.blockers) ? (qualityGate.blockers as unknown[]) : [])
    .map((item) => `<li class="blocker">${esc(item)}</li>`)
    .join("");
  const disclosureList = (Array.isArray(qualityGate.disclosures) ? (qualityGate.disclosures as unknown[]) : [])
    .map((item) => `<li class="disclosure">${esc(item)}</li>`)
    .join("");

  const scope = rec(overview.scope);
  const summaryTable = tableHtml(
    ["统计项", "数值"],
    [
      ["需求模块", esc(counts.requirements ?? 0)],
      ["功能点", esc(counts.features ?? 0)],
      ["页面（发现/已探索/未探索）", esc(`${String(scope.pagesDiscovered ?? 0)}/${String(scope.pagesExplored ?? 0)}/${String(scope.pagesUnexplored ?? 0)}`)],
      ["测试场景 / 可自动执行", esc(`${String(counts.scenarios ?? 0)} / ${String(counts.automatableScenarios ?? 0)}`)],
      ["排除项", esc(counts.exclusions ?? 0)],
      ["Test DSL 用例", esc(counts.cases ?? 0)],
      ["实际执行 / 通过 / 失败", esc(`${String(counts.executed ?? 0)} / ${String(counts.passed ?? 0)} / ${String(counts.failed ?? 0)}`)],
      ["阻塞 / 跳过 / 复用", esc(`${String(counts.blocked ?? 0)} / ${String(counts.skipped ?? 0)} / ${String(counts.reused ?? 0)}`)],
      ["产品缺陷 / 严重缺陷", esc(`${String(counts.defects ?? 0)} / ${String(counts.severeDefects ?? 0)}`)],
      ["自动化/环境问题", esc(counts.automationIssues ?? 0)],
      ["覆盖缺口", esc(counts.coverageGaps ?? 0)],
      ["返工/补测轮次", esc(overview.retestRounds ?? 0)]
    ]
  );

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AutoQA 测试报告 · ${esc(report.projectId)} / ${esc(report.taskId)}</title>
<style>
:root { --bg:#f5f7fb; --panel:#ffffff; --text:#1f2937; --muted:#6b7280; --line:#e5e7eb; --brand:#2563eb; --danger:#dc2626; --warn:#d97706; --ok:#059669; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; line-height:1.6; }
header.hero { background:linear-gradient(120deg,#1e3a8a,#2563eb); color:#fff; padding:28px 32px; }
header.hero h1 { margin:0 0 8px; font-size:24px; }
header.hero .meta { font-size:13px; opacity:.92; display:flex; flex-wrap:wrap; gap:8px 20px; }
main { max-width:1280px; margin:0 auto; padding:24px; }
section { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:20px 22px; margin-bottom:20px; }
h2 { margin:0 0 14px; font-size:18px; border-left:4px solid var(--brand); padding-left:10px; }
h3 { margin:18px 0 8px; font-size:15px; }
.cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:12px; }
.card { background:#f8fafc; border:1px solid var(--line); border-radius:8px; padding:14px; }
.card-label { font-size:12px; color:var(--muted); }
.card-value { font-size:26px; font-weight:700; margin:4px 0; color:#0f172a; }
.card-detail { font-size:12px; color:var(--muted); }
table { width:100%; border-collapse:collapse; font-size:13px; margin:8px 0 4px; }
th, td { border:1px solid var(--line); padding:7px 9px; text-align:left; vertical-align:top; word-break:break-word; }
th { background:#f1f5f9; font-weight:600; white-space:nowrap; }
.table-scroll { overflow-x:auto; }
.matrix th, .matrix td { white-space:nowrap; font-size:12px; }
.cell-scenario { background:#ecfdf5; color:#065f46; }
.cell-exclusion { background:#eff6ff; color:#1d4ed8; }
.cell-missing { background:#fee2e2; color:#991b1b; }
.cell-none { color:#9ca3af; }
.muted { color:var(--muted); }
.badge { display:inline-block; padding:1px 8px; border-radius:999px; font-size:12px; background:#e5e7eb; color:#374151; white-space:nowrap; }
.severity-critical { background:#fee2e2; color:#991b1b; }
.severity-high { background:#ffedd5; color:#9a3412; }
.severity-medium { background:#fef3c7; color:#92400e; }
.severity-low { background:#e0f2fe; color:#075985; }
.priority-p0 { background:#fee2e2; color:#991b1b; }
.priority-p1 { background:#ffedd5; color:#9a3412; }
.status-passed, .status-pass { background:#d1fae5; color:#065f46; }
.status-failed, .status-fail { background:#fee2e2; color:#991b1b; }
.status-blocked, .status-missing { background:#fef3c7; color:#92400e; }
.status-not-executed, .status-not-automatable, .status-unexecuted, .status-unverified { background:#e5e7eb; color:#374151; }
.level-high { background:#fee2e2; color:#991b1b; }
.level-medium { background:#fef3c7; color:#92400e; }
.level-low { background:#e0f2fe; color:#075985; }
ul.gate { margin:8px 0; padding-left:20px; }
ul.gate li { margin:2px 0; font-size:13px; }
ul.gate li.blocker { color:#991b1b; }
ul.gate li.disclosure { color:#92400e; }
.verdict { padding:14px 16px; border-radius:8px; margin-bottom:10px; font-weight:600; }
.verdict-pass { background:#ecfdf5; color:#065f46; border:1px solid #a7f3d0; }
.verdict-fail { background:#fef2f2; color:#991b1b; border:1px solid #fecaca; }
.recommend { font-size:15px; font-weight:700; }
details.defect { border:1px solid var(--line); border-radius:6px; padding:8px 10px; margin:6px 0; background:#fafafa; }
details.defect summary { cursor:pointer; font-size:13px; font-weight:600; }
footer { text-align:center; color:var(--muted); font-size:12px; padding:12px 0 28px; }
</style>
</head>
<body>
<header class="hero">
  <h1>AutoQA 智能测试报告</h1>
  <div class="meta">
    <span>项目：${esc(report.projectId)}</span>
    <span>任务：${esc(report.taskId)}</span>
    <span>功能：${esc(overview.feature ?? "-")}</span>
    <span>环境：${esc(overview.environment ?? "-")}</span>
    <span>轮次：第 ${esc(overview.round ?? 1)} 轮（补测 ${esc(overview.retestRounds ?? 0)} 轮）</span>
    <span>生成时间：${esc(report.generatedAt)}</span>
    <span>执行引擎：${esc(overview.engine ?? "Ego")}</span>
  </div>
</header>
<main>
  <section>
    <h2>质量结论与发布建议</h2>
    <div class="verdict ${qualityGate.passed === true && defects.filter((d) => d.severity === "critical" || d.severity === "high").length === 0 ? "verdict-pass" : "verdict-fail"}">${esc(report.qualityConclusion)}</div>
    <p class="recommend">发布建议：${esc(report.releaseRecommendation)}</p>
    <p><span class="badge ${qualityGate.passed === true ? "status-pass" : "status-fail"}">质量门禁${qualityGate.passed === true ? "通过" : "未通过"}</span></p>
    ${blockerList || disclosureList ? `<ul class="gate">${blockerList}${disclosureList}</ul>` : ""}
  </section>
  <section>
    <h2>核心指标（口径区分）</h2>
    <div class="cards">${metricCards}</div>
    <p class="muted">功能识别覆盖率 = 已映射页面功能点 / 功能点总数；测试设计覆盖率 = 有场景功能点 / 功能点总数；测试执行覆盖率 = 实际执行用例（通过+失败）/ 生成用例总数（生成用例数不等于执行覆盖率）；测试通过率 = 通过用例 / 实际执行用例（阻塞、跳过、未执行不计为通过）；异常/安全覆盖率按功能点维度统计。</p>
  </section>
  <section>
    <h2>测试概况</h2>
    ${summaryTable}
  </section>
  <section>
    <h2>缺陷清单（${defects.length}）</h2>
    ${defectsTable}
    ${defectDetails}
  </section>
  <section>
    <h2>自动化/环境问题（${automationIssues.length}，不计入产品缺陷）</h2>
    ${automationTable}
  </section>
  <section>
    <h2>覆盖情况</h2>
    ${matrix}
    <h3>覆盖缺口（${gaps.length}）</h3>
    ${gapsTable}
    <h3>DSL 能力缺口（${unsupported.length}）</h3>
    ${unsupportedTable}
  </section>
  <section>
    <h2>未执行清单（${report.unexecuted.length}）</h2>
    ${unexecutedTable}
  </section>
  <section>
    <h2>风险分析</h2>
    ${riskTable}
  </section>
  <section>
    <h2>返工/补测轮次</h2>
    ${retestTable}
  </section>
  <section>
    <h2>AI 自动化能力与局限</h2>
    <p>${esc(aiNotes.aiUsage ?? "-")}</p>
    <ul>${limitations.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>
    ${typeof narrative.executiveSummary === "string" ? `<p><strong>AI 建议摘要（模型生成，仅作参考，不改变统计数字与门禁）：</strong>${esc(narrative.executiveSummary)}</p>` : ""}
  </section>
  <section>
    <h2>追溯链</h2>
    ${traceTable}
    <h3>产物与来源</h3>
    ${artifactTable}
  </section>
  <section>
    <h2>Agent 工作过程</h2>
    ${processTable}
  </section>
</main>
<footer>AutoQA 2.0 P7 · 报告数据全部来自实际执行记录、证据与确定性计算，AI 仅提供建议性叙述</footer>
</body>
</html>
`;
}
