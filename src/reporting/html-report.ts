import path from "node:path";
import type { AssertionResult, EvidenceRecord, StepResult, TestResult } from "../core/types.js";
import type { TestEvent } from "../events/types.js";

export interface HtmlReportOptions {
  /** Directory the report file is written to; used to build relative evidence links. */
  outputDir?: string;
  /** Batch identifier from the persisted run, shown in the report metadata. */
  batchId?: string;
  /** Override report generation time (defaults to now). */
  generatedAt?: Date;
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return "-";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function statusLabel(status: string): string {
  switch (status) {
    case "passed":
      return "通过";
    case "failed":
      return "失败";
    case "blocked":
      return "阻塞";
    case "skipped":
      return "跳过";
    default:
      return status;
  }
}

function statusClass(status: string): string {
  return `status-${status}`;
}

function evidenceHref(evidencePath: string, outputDir?: string): string {
  if (!outputDir) return evidencePath.replace(/\\/g, "/");
  let relative = path.relative(outputDir, evidencePath).replace(/\\/g, "/");
  if (relative.length === 0) relative = path.basename(evidencePath);
  return relative;
}

function eventSeverity(event: TestEvent): "error" | "warning" | "info" {
  if (event.type === "page.error" || event.type === "network.failed") return "error";
  if (event.type === "console.error") return "error";
  if (event.type === "console.warning") return "warning";
  if (event.type === "network.response" && typeof event.status === "number") {
    if (event.status >= 500) return "error";
    if (event.status >= 400) return "warning";
  }
  return "info";
}

function isSignificantEvent(event: TestEvent): boolean {
  if (event.type === "page.error" || event.type === "network.failed") return true;
  if (event.type === "console.error" || event.type === "console.warning") return true;
  return event.type === "network.response" && typeof event.status === "number" && event.status >= 400;
}

function eventDetail(event: TestEvent): string {
  const parts: string[] = [];
  const requestLine = [event.method, event.url].filter((part) => part !== undefined && part !== "").join(" ");
  if (requestLine) parts.push(requestLine);
  if (typeof event.status === "number") parts.push(`status=${event.status}`);
  if (event.durationMs !== undefined) parts.push(`${event.durationMs}ms`);
  if (event.resourceType !== undefined) parts.push(event.resourceType);
  if (event.message) parts.push(event.message);
  return parts.join(" · ") || "-";
}

function eventPageLabel(event: TestEvent): string {
  const label = event.metadata?.pageLabel;
  return typeof label === "string" ? label : "-";
}

function renderStepRows(steps: StepResult[]): string {
  if (steps.length === 0) {
    return `<tr><td colspan="6" class="empty">无步骤记录</td></tr>`;
  }
  return steps
    .map((step) => {
      const attempts = step.attempts !== undefined ? String(step.attempts) : "1";
      return `<tr>
        <td><code>${esc(step.stepId)}</code></td>
        <td><span class="badge ${statusClass(step.status)}">${esc(statusLabel(step.status))}</span></td>
        <td>${esc(step.pageLabel ?? "-")}</td>
        <td>${esc(formatDuration(step.durationMs))}</td>
        <td>${esc(attempts)}</td>
        <td class="message-cell">${step.message ? esc(step.message) : "-"}</td>
      </tr>`;
    })
    .join("\n");
}

function renderAssertionRows(assertions: AssertionResult[]): string {
  if (assertions.length === 0) {
    return `<tr><td colspan="4" class="empty">无断言记录</td></tr>`;
  }
  return assertions
    .map((assertion) => {
      const spec = assertion.assertion;
      const expected =
        "expected" in spec && spec.expected !== undefined
          ? String(spec.expected)
          : "target" in spec && spec.target !== undefined
            ? String(spec.target)
            : "-";
      return `<tr>
        <td><code>${esc(spec.type)}</code></td>
        <td><span class="badge ${statusClass(assertion.status)}">${esc(statusLabel(assertion.status))}</span></td>
        <td class="message-cell">${esc(assertion.message)}</td>
        <td class="message-cell">${esc(expected)}</td>
      </tr>`;
    })
    .join("\n");
}

function renderEvidenceItems(evidence: EvidenceRecord[], outputDir?: string): string {
  if (evidence.length === 0) return `<p class="empty">无证据文件</p>`;
  return evidence
    .map((record) => {
      const caption = [record.kind, record.description ?? "", record.capturedAt].filter(Boolean).join(" · ");
      if (!record.path) {
        return `<div class="evidence-item"><div class="evidence-caption">${esc(caption)}</div></div>`;
      }
      const href = evidenceHref(record.path, outputDir);
      if (record.kind === "screenshot") {
        return `<figure class="evidence-item">
          <a href="${esc(href)}" target="_blank" rel="noopener"><img src="${esc(href)}" alt="${esc(record.description ?? record.id)}" loading="lazy" /></a>
          <figcaption>${esc(caption)}<br /><span class="path">${esc(record.path)}</span></figcaption>
        </figure>`;
      }
      return `<div class="evidence-item">
        <div class="evidence-caption">${esc(caption)}</div>
        <div class="path">${esc(record.path)}</div>
        <a href="${esc(href)}" target="_blank" rel="noopener">打开文件</a>
      </div>`;
    })
    .join("\n");
}

function renderEventRows(events: TestEvent[]): string {
  if (events.length === 0) {
    return `<tr><td colspan="5" class="empty">无事件记录</td></tr>`;
  }
  return events
    .map((event) => {
      const severity = eventSeverity(event);
      return `<tr>
        <td class="time-cell">${esc(event.timestamp)}</td>
        <td>${event.stepId !== undefined ? `<code>${esc(event.stepId)}</code>` : "-"}</td>
        <td>${esc(eventPageLabel(event))}</td>
        <td><span class="badge event-${severity}">${esc(event.type)}</span></td>
        <td class="message-cell">${esc(eventDetail(event))}</td>
      </tr>`;
    })
    .join("\n");
}

function renderEventTypeCounts(events: TestEvent[]): string {
  if (events.length === 0) return "";
  const counts = new Map<string, number>();
  for (const event of events) {
    counts.set(event.type, (counts.get(event.type) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([type, count]) => `<span class="pill">${esc(type)}: ${count}</span>`)
    .join(" ");
}

function renderDiagnosis(result: TestResult): string {
  const diagnosis = result.diagnosis;
  if (!diagnosis) {
    if (result.status === "passed") {
      return `<div class="callout callout-pass">所有步骤与断言均已通过，无失败诊断。</div>`;
    }
    if (result.error) {
      return `<div class="callout callout-fail"><strong>错误：</strong>${esc(result.error)}</div>`;
    }
    return "";
  }
  const relatedIds =
    diagnosis.relatedEventIds.length > 0
      ? diagnosis.relatedEventIds.map((id) => `<code>${esc(id)}</code>`).join(" ")
      : "-";
  const secondaryIds =
    diagnosis.secondaryEventIds && diagnosis.secondaryEventIds.length > 0
      ? diagnosis.secondaryEventIds.map((id) => `<code>${esc(id)}</code>`).join(" ")
      : "-";
  const secondaryIssues =
    diagnosis.secondaryIssues && diagnosis.secondaryIssues.length > 0
      ? `<h3>次要问题 / 相关异常</h3><ul class="issues">${diagnosis.secondaryIssues
          .map((issue) => `<li>${esc(issue)}</li>`)
          .join("")}</ul>`
      : "";
  const indicators =
    diagnosis.indicators.length > 0
      ? diagnosis.indicators.map((item) => `<span class="pill">${esc(item)}</span>`).join(" ")
      : "-";
  return `<section class="card diagnosis-card" id="diagnosis">
    <h2>失败诊断</h2>
    <div class="diag-head">
      <span class="badge ${statusClass(result.status)}">${esc(diagnosis.category)}</span>
      <span class="badge confidence-${esc(diagnosis.confidence)}">置信度: ${esc(diagnosis.confidence)}</span>
    </div>
    <p class="diag-summary">${esc(diagnosis.summary)}</p>
    <dl class="meta-grid">
      <div><dt>失败步骤</dt><dd>${diagnosis.failedStepId ? `<code>${esc(diagnosis.failedStepId)}</code>` : "-"}</dd></div>
      <div><dt>主要事件</dt><dd>${diagnosis.primaryEventId ? `<code>${esc(diagnosis.primaryEventId)}</code>` : "-"}</dd></div>
      <div><dt>相关事件 ID</dt><dd>${relatedIds}</dd></div>
      <div><dt>次要事件 ID</dt><dd>${secondaryIds}</dd></div>
      <div><dt>指标</dt><dd>${indicators}</dd></div>
    </dl>
    ${secondaryIssues}
    ${result.error ? `<pre class="error-block">${esc(result.error)}</pre>` : ""}
  </section>`;
}

const REPORT_CSS = `
:root { color-scheme: light; --bg:#f5f7fb; --card:#ffffff; --text:#1c2430; --muted:#647083; --line:#dde3ec;
  --pass:#15803d; --pass-bg:#dcfce7; --fail:#b91c1c; --fail-bg:#fee2e2; --blocked:#92400e; --blocked-bg:#fef3c7;
  --skip:#475569; --skip-bg:#e2e8f0; --accent:#2563eb; }
* { box-sizing: border-box; }
body { margin:0; padding:24px; background:var(--bg); color:var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; font-size:14px; line-height:1.55; }
main { max-width:1120px; margin:0 auto; }
header.report-header { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:22px 24px; margin-bottom:16px; }
h1 { margin:0 0 6px; font-size:22px; }
h2 { margin:0 0 12px; font-size:16px; }
h3 { margin:16px 0 8px; font-size:14px; }
.subtitle { color:var(--muted); margin:0 0 14px; }
.subtitle code { margin-right:8px; }
.header-row { display:flex; gap:12px; align-items:center; flex-wrap:wrap; margin-bottom:14px; }
.badge { display:inline-block; padding:2px 10px; border-radius:999px; font-size:12px; font-weight:600; white-space:nowrap; }
.status-passed { background:var(--pass-bg); color:var(--pass); }
.status-failed { background:var(--fail-bg); color:var(--fail); }
.status-blocked { background:var(--blocked-bg); color:var(--blocked); }
.status-skipped { background:var(--skip-bg); color:var(--skip); }
.status-big { padding:6px 16px; font-size:15px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:20px 24px; margin-bottom:16px; }
.meta-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px 18px; margin:0; }
.meta-grid dt { color:var(--muted); font-size:12px; }
.meta-grid dd { margin:2px 0 0; word-break:break-all; }
.summary-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(170px, 1fr)); gap:12px; margin-bottom:16px; }
.summary-card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 18px; }
.summary-card .label { color:var(--muted); font-size:12px; }
.summary-card .value { font-size:22px; font-weight:700; margin-top:2px; }
.summary-card .sub { color:var(--muted); font-size:12px; margin-top:2px; }
table { width:100%; border-collapse:collapse; }
th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
th { font-size:12px; color:var(--muted); font-weight:600; background:#fafbfd; }
tr:last-child td { border-bottom:none; }
td.empty { color:var(--muted); text-align:center; padding:16px; }
.message-cell { word-break:break-word; }
.time-cell { white-space:nowrap; font-size:12px; color:var(--muted); }
code { background:#eef2f8; border-radius:4px; padding:1px 5px; font-size:12px; }
.callout { border-radius:8px; padding:12px 16px; margin-bottom:16px; border:1px solid transparent; }
.callout-pass { background:var(--pass-bg); color:var(--pass); border-color:#bbf7d0; }
.callout-fail { background:var(--fail-bg); color:var(--fail); border-color:#fecaca; }
.diag-head { display:flex; gap:8px; margin-bottom:10px; }
.diag-summary { font-size:15px; margin:0 0 14px; }
.confidence-high { background:var(--pass-bg); color:var(--pass); }
.confidence-medium { background:var(--blocked-bg); color:var(--blocked); }
.confidence-low { background:var(--skip-bg); color:var(--skip); }
.issues { margin:4px 0 0; padding-left:20px; }
.issues li { margin-bottom:4px; }
.error-block { background:#1f2937; color:#f9fafb; border-radius:8px; padding:12px 14px; overflow:auto; white-space:pre-wrap; word-break:break-word; margin:14px 0 0; font-size:12px; }
.evidence-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:16px; }
.evidence-item { border:1px solid var(--line); border-radius:8px; padding:12px; margin:0; background:#fbfcfe; }
.evidence-item img { width:100%; height:auto; border:1px solid var(--line); border-radius:6px; display:block; margin-bottom:8px; }
.evidence-caption { font-size:12px; color:var(--muted); margin-bottom:4px; }
.path { font-size:12px; color:var(--muted); word-break:break-all; }
.event-error { background:var(--fail-bg); color:var(--fail); }
.event-warning { background:var(--blocked-bg); color:var(--blocked); }
.event-info { background:#e0eafc; color:#1d4ed8; }
.pill { display:inline-block; background:#eef2f8; color:#334155; border-radius:999px; padding:2px 10px; font-size:12px; margin:0 4px 4px 0; }
details { margin-top:16px; }
summary { cursor:pointer; font-weight:600; color:var(--accent); }
.table-wrap { overflow-x:auto; }
footer { color:var(--muted); font-size:12px; text-align:center; padding:8px 0 24px; }
@media print { body { padding:0; background:#fff; } .card, header.report-header, .summary-card { break-inside:avoid; } }
`;

export function renderHtmlReport(result: TestResult, options: HtmlReportOptions = {}): string {
  const events = result.events ?? [];
  const generatedAt = (options.generatedAt ?? new Date()).toISOString();
  const stepsPassed = result.steps.filter((step) => step.status === "passed").length;
  const assertionsPassed = result.assertions.filter((assertion) => assertion.status === "passed").length;
  const networkErrorCount = events.filter(
    (event) => event.type === "network.failed" && event.metadata?.canceled !== true
  ).length;
  const httpErrorCount = events.filter(
    (event) =>
      event.type === "network.response" &&
      typeof event.status === "number" &&
      event.status >= 400
  ).length;
  const consoleErrorCount = events.filter((event) => event.type === "console.error").length;
  const pageErrorCount = events.filter((event) => event.type === "page.error").length;
  const significantEvents = events.filter(isSignificantEvent);
  const eventSubline = [
    `网络失败 ${networkErrorCount}`,
    httpErrorCount > 0 ? `HTTP 错误 ${httpErrorCount}` : "",
    `控制台错误 ${consoleErrorCount}`,
    `页面异常 ${pageErrorCount}`
  ]
    .filter(Boolean)
    .join(" · ");

  const riskText = result.riskDecision
    ? `${result.riskDecision.risk} / ${result.riskDecision.allowed ? "允许" : "阻止"}${
        result.riskDecision.approvalId ? ` / 审批 ${result.riskDecision.approvalId}` : ""
      }`
    : "-";

  const title = `${result.caseId} ${result.title}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>AutoQA 测试报告 - ${esc(title)}</title>
<style>${REPORT_CSS}</style>
</head>
<body>
<main>
<header class="report-header">
  <div class="header-row">
    <h1>${esc(result.title)}</h1>
    <span class="badge status-big ${statusClass(result.status)}">${esc(statusLabel(result.status))} · ${esc(result.status)}</span>
  </div>
  <p class="subtitle"><code>${esc(result.caseId)}</code>${
    result.caseVersion ? `<code>v${esc(result.caseVersion)}</code>` : ""
  }${result.runId ? `<code>${esc(result.runId)}</code>` : ""}</p>
  <dl class="meta-grid">
    <div><dt>项目</dt><dd>${esc(result.project)}</dd></div>
    <div><dt>环境</dt><dd>${esc(result.environment)}</dd></div>
    <div><dt>优先级</dt><dd>${esc(result.priority ?? "-")}</dd></div>
    <div><dt>标签</dt><dd>${result.tags && result.tags.length > 0 ? result.tags.map((tag) => `<span class="pill">${esc(tag)}</span>`).join("") : "-"}</dd></div>
    <div><dt>风险策略</dt><dd>${esc(riskText)}</dd></div>
    <div><dt>批次</dt><dd>${esc(options.batchId ?? "-")}</dd></div>
    <div><dt>开始时间</dt><dd>${esc(result.startedAt)}</dd></div>
    <div><dt>结束时间</dt><dd>${esc(result.finishedAt)}</dd></div>
    <div><dt>总耗时</dt><dd>${esc(formatDuration(result.durationMs))}</dd></div>
    <div><dt>报告生成时间</dt><dd>${esc(generatedAt)}</dd></div>
  </dl>
</header>

<section class="summary-grid" aria-label="执行摘要">
  <div class="summary-card">
    <div class="label">步骤</div>
    <div class="value">${stepsPassed} / ${result.steps.length}</div>
    <div class="sub">通过 / 总数</div>
  </div>
  <div class="summary-card">
    <div class="label">断言</div>
    <div class="value">${assertionsPassed} / ${result.assertions.length}</div>
    <div class="sub">通过 / 总数</div>
  </div>
  <div class="summary-card">
    <div class="label">事件</div>
    <div class="value">${events.length}</div>
    <div class="sub">${esc(eventSubline)}</div>
  </div>
  <div class="summary-card">
    <div class="label">证据</div>
    <div class="value">${result.evidence.length}</div>
    <div class="sub">截图 / 快照 / 其他</div>
  </div>
</section>

${renderDiagnosis(result)}

<section class="card">
  <h2>执行步骤</h2>
  <div class="table-wrap"><table>
    <thead><tr><th>步骤</th><th>状态</th><th>页面</th><th>耗时</th><th>尝试次数</th><th>消息</th></tr></thead>
    <tbody>
${renderStepRows(result.steps)}
    </tbody>
  </table></div>
</section>

<section class="card">
  <h2>断言结果</h2>
  <div class="table-wrap"><table>
    <thead><tr><th>类型</th><th>状态</th><th>消息</th><th>期望 / 目标</th></tr></thead>
    <tbody>
${renderAssertionRows(result.assertions)}
    </tbody>
  </table></div>
</section>

<section class="card">
  <h2>测试证据</h2>
  <div class="evidence-grid">
${renderEvidenceItems(result.evidence, options.outputDir)}
  </div>
</section>

<section class="card">
  <h2>网络与控制台事件</h2>
  <div class="event-counts">${renderEventTypeCounts(events)}</div>
  <h3>关键事件（${significantEvents.length}）</h3>
  <div class="table-wrap"><table>
    <thead><tr><th>时间</th><th>步骤</th><th>页面</th><th>类型</th><th>详情</th></tr></thead>
    <tbody>
${renderEventRows(significantEvents)}
    </tbody>
  </table></div>
  <details>
    <summary>全部事件（${events.length}）</summary>
    <div class="table-wrap"><table>
      <thead><tr><th>时间</th><th>步骤</th><th>页面</th><th>类型</th><th>详情</th></tr></thead>
      <tbody>
${renderEventRows(events)}
      </tbody>
    </table></div>
  </details>
</section>

<footer>AutoQA 2.0 · 报告由确定性执行结果生成，证据与事件已脱敏</footer>
</main>
</body>
</html>
`;
}
