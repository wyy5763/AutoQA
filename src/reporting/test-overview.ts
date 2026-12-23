import {
  MATRIX_RESULT_STYLES,
  computeTestMatrixStats,
  normalizeMatrixResult
} from "./test-matrix.js";
import type {
  MatrixBug,
  MatrixCase,
  MatrixExecution,
  MatrixRequirement,
  MatrixResult,
  TestMatrix
} from "./test-matrix.js";

export const DEFAULT_ZENTAO_BASE_URL = "http://10.10.30.122:81";

export interface TestOverviewRenderOptions {
  /** Data source label rendered in the header, e.g. reports/项目/test-matrix.json. */
  dataSourceLabel?: string;
  /** Command hint rendered in header/footer for re-rendering. */
  renderCommand?: string;
  /** Zentao bug view base URL (default http://10.10.30.122:81). */
  zentaoBaseUrl?: string;
}

function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function effectiveLastResult(caseItem: MatrixCase): MatrixResult {
  if (caseItem.executions.length === 0) return "NOT_EXECUTED";
  return normalizeMatrixResult(caseItem.lastResult);
}

function bugStatusClass(status: MatrixBug["status"]): string {
  if (status === "FIXED_VERIFIED") return "st-ok";
  if (status === "OPEN_CANDIDATE") return "st-open";
  return "st-closed";
}

function renderChip(result: MatrixResult, label?: string): string {
  const style = MATRIX_RESULT_STYLES[result] ?? MATRIX_RESULT_STYLES.UNKNOWN;
  return `<span class="chip" style="${style.style}">${esc(label ?? style.label)}</span>`;
}

function renderExecutionChip(execution: MatrixExecution): string {
  const result = normalizeMatrixResult(execution.result);
  const roundLabel = execution.round.replace("修复验证", "复测");
  const datePart = execution.date.length >= 10 ? execution.date.slice(5) : execution.date;
  const timePart = execution.time !== undefined ? ` ${execution.time}` : "";
  return renderChip(result, `${roundLabel} ${datePart}${timePart}`);
}

export function renderTestOverviewHtml(
  matrix: TestMatrix,
  options: TestOverviewRenderOptions = {}
): string {
  const stats = computeTestMatrixStats(matrix);
  const zentaoBase = (options.zentaoBaseUrl ?? DEFAULT_ZENTAO_BASE_URL).replace(/\/+$/, "");
  const dataSourceLabel =
    options.dataSourceLabel ?? `reports/${matrix.project}/test-matrix.json`;
  const renderCommand =
    options.renderCommand ?? `autoqa overview --project=${matrix.project}`;

  const bugByCase = new Map<string, MatrixBug[]>();
  for (const bug of matrix.bugs) {
    for (const caseId of bug.cases) {
      const list = bugByCase.get(caseId);
      if (list === undefined) bugByCase.set(caseId, [bug]);
      else list.push(bug);
    }
  }
  const caseById = new Map(matrix.cases.map((caseItem) => [caseItem.id, caseItem]));
  const bugsByReq = new Map<string, string[]>();
  for (const requirement of matrix.requirements) {
    const ids = new Set<string>();
    for (const caseId of requirement.cases) {
      for (const bug of bugByCase.get(caseId) ?? []) ids.add(bug.id);
    }
    bugsByReq.set(requirement.id, Array.from(ids));
  }

  const renderCase = (caseItem: MatrixCase): string => {
    const lastRes = effectiveLastResult(caseItem);
    const chips =
      caseItem.executions.length > 0
        ? caseItem.executions.map(renderExecutionChip).join(" ")
        : renderChip("NOT_EXECUTED");
    const bugRows = (bugByCase.get(caseItem.id) ?? [])
      .map((bug) => {
        const zentao =
          bug.zentaoId !== null
            ? `<a class="zlink" href="${esc(`${zentaoBase}/bug-view-${bug.zentaoId}.html`)}" target="_blank">禅道 ${esc(bug.zentaoId)} ↗</a>`
            : `<span class="nozen">未提交</span>`;
        const statusClass = bugStatusClass(bug.status);
        return `<div class="bugrow"><span class="bugid">${esc(bug.id)}</span>${zentao}<span class="chip ${statusClass}">${esc(bug.statusLabel)}</span><span class="bugtitle">${esc(bug.title)}</span><span class="verify">${esc(bug.verify)}</span></div>`;
      })
      .join("");
    const lastText =
      caseItem.lastExecuted !== null && caseItem.lastExecuted.length > 0
        ? `末次 ${esc(caseItem.lastExecuted)}`
        : "";
    return `<li class="case" data-res="${lastRes}">
      <div class="crow"><span class="cid">${esc(caseItem.id)}</span><span class="ctitle">${esc(caseItem.title)}</span><span class="cprio">${esc(caseItem.priority ?? "")}</span>${chips}<span class="last">${lastText}</span></div>
      ${bugRows.length > 0 ? `<div class="bugbox">${bugRows}</div>` : ""}
    </li>`;
  };

  const renderRequirement = (requirement: MatrixRequirement, index: number): string => {
    const cases = requirement.cases
      .map((id) => caseById.get(id))
      .filter((item): item is MatrixCase => item !== undefined)
      .sort((a, b) => a.id.localeCompare(b.id));
    const bugCount = bugsByReq.get(requirement.id)?.length ?? 0;
    const lastExecuted = cases
      .map((caseItem) => caseItem.lastExecuted)
      .filter((value): value is string => value !== null && value.length > 0)
      .sort()
      .pop();
    const hasBad = cases.some((caseItem) => {
      const result = effectiveLastResult(caseItem);
      return result === "FAIL" || result === "WARN";
    });
    const notExecuted = cases.filter((caseItem) => caseItem.executions.length === 0).length;
    const cls = cases.length === 0 ? "req-none" : hasBad ? "req-bad" : "req-ok";
    const moduleChip =
      requirement.module !== undefined && requirement.module.length > 0
        ? `<span class="rmod">${esc(requirement.module)}</span>`
        : "";
    const metaParts = [
      `用例 ${cases.length}`,
      `已执行 ${cases.length - notExecuted}`,
      `未执行 ${notExecuted}`,
      `缺陷 ${bugCount}`
    ];
    if (lastExecuted !== undefined) metaParts.push(`末次 ${lastExecuted}`);
    if (cases.length === 0) metaParts.push("未覆盖");
    return `<details class="req ${cls}" data-module="${esc(requirement.module ?? "")}" ${index === 0 ? "open" : ""}>
      <summary><span class="rid">${esc(requirement.id)}</span>${moduleChip}<span class="rtitle">${esc(requirement.title)}</span>
        <span class="rmeta">${esc(metaParts.join(" · "))}</span></summary>
      ${requirement.note !== undefined && requirement.note.length > 0 ? `<div class="reqnote">${esc(requirement.note)}</div>` : ""}
      <ul class="caselist">${cases.map(renderCase).join("") || '<li class="case none">（本轮无用例挂载）</li>'}</ul>
    </details>`;
  };

  const reqOptions = matrix.requirements
    .map(
      (requirement) =>
        `<option value="${esc(requirement.id)}">${esc(requirement.id)} ${esc(requirement.title.slice(0, 18))}</option>`
    )
    .join("");
  const modules = Array.from(
    new Set(
      matrix.requirements
        .map((requirement) => requirement.module)
        .filter((value): value is string => value !== undefined && value.length > 0)
    )
  );
  const moduleOptions = modules
    .map((moduleName) => `<option value="${esc(moduleName)}">${esc(moduleName)}</option>`)
    .join("");
  const rateColor =
    stats.executionRate >= 90 ? "#3b6d11" : stats.executionRate >= 50 ? "#854f0b" : "#a32d2d";

  return `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><title>测试总览 · ${esc(matrix.project)}</title>
<style>
*{box-sizing:border-box} body{font-family:"Segoe UI","Microsoft YaHei",sans-serif;margin:0;background:#f7f7f4;color:#222;font-size:13px}
.wrap{max-width:1080px;margin:0 auto;padding:16px}
h1{font-size:18px;margin:8px 0 2px} .sub{color:#777;font-size:12px;margin-bottom:14px}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px}
.stat{background:#fff;border:0.5px solid #e2e0da;border-radius:10px;padding:10px 16px;min-width:130px}
.stat .l{font-size:11px;color:#888} .stat .v{font-size:20px;font-weight:600;margin-top:2px}
.filters{margin-bottom:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.filters select,.filters button{font-size:12px;padding:4px 8px;border:0.5px solid #ccc;border-radius:6px;background:#fff}
details.req{background:#fff;border:0.5px solid #e2e0da;border-radius:10px;margin-bottom:8px;overflow:hidden}
details.req summary{cursor:pointer;padding:10px 14px;list-style:none;display:flex;align-items:center;gap:10px;border-left:4px solid #ccc}
details.req summary::-webkit-details-marker{display:none}
details.req-ok summary{border-left-color:#639922} details.req-bad summary{border-left-color:#e24b4a} details.req-none summary{border-left-color:#b4b2a9}
details.req[open] summary{background:#fafaf7}
.rid{font-weight:600;color:#185fa5;min-width:36px} .rmod{font-size:11px;font-weight:500;color:#7a5c00;background:#fff4d6;border:0.5px solid #e8d38a;border-radius:4px;padding:1px 7px;white-space:nowrap} .rtitle{flex:1;font-weight:500}
.reqnote{background:#fdf9ec;border-left:3px solid #e0c86a;color:#7a6420;font-size:12px;padding:6px 14px;margin:0;line-height:1.6}
.rmeta{color:#888;font-size:12px;white-space:nowrap}
ul.caselist{list-style:none;margin:0;padding:4px 14px 10px 30px}
li.case{border-bottom:0.5px dashed #e5e3dd;padding:6px 0}
li.case.none{color:#999;border:none}
li.case[data-res="FAIL"] .cid{color:#a32d2d} li.case[data-res="WARN"] .cid{color:#854f0b}
.crow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cid{font-family:Consolas,monospace;color:#555;min-width:96px}
.ctitle{flex:1;min-width:200px} .cprio{color:#999;font-size:11px}
.chip{font-size:11px;border-radius:4px;padding:1px 7px;white-space:nowrap}
.last{color:#aaa;font-size:11px;white-space:nowrap}
.bugbox{margin:4px 0 0 96px;display:flex;flex-direction:column;gap:3px}
.bugrow{display:flex;align-items:center;gap:8px;background:#faf9f6;border:0.5px solid #eee8df;border-radius:6px;padding:3px 8px;flex-wrap:wrap}
.bugid{font-weight:600;color:#a32d2d;font-size:12px}
a.zlink{color:#185fa5;font-size:12px;text-decoration:none} .nozen{color:#b4762a;font-size:11px;border:0.5px solid #e8c98a;border-radius:4px;padding:0 5px}
.st-ok{background:#eaf3de;color:#3b6d11} .st-open{background:#fcebeb;color:#a32d2d} .st-closed{background:#f1efe8;color:#5f5e5a}
.bugtitle{color:#444;font-size:12px;flex:1;min-width:160px} .verify{color:#888;font-size:11px}
.hidden{display:none!important}
.footer{color:#999;font-size:11px;margin-top:16px}
</style></head><body><div class="wrap">
<h1>测试总览 · ${esc(matrix.project)}</h1>
<div class="sub">环境 ${esc(matrix.env)} ｜ 生成时间 ${esc(matrix.generatedAt)} ｜ 数据源 ${esc(dataSourceLabel)}（${esc(renderCommand)} 重渲染）</div>
<div class="stats">
<div class="stat"><div class="l">需求覆盖</div><div class="v">${stats.coveredRequirements} / ${stats.requirements}</div></div>
<div class="stat"><div class="l">用例总数</div><div class="v">${stats.totalCases}</div></div>
<div class="stat"><div class="l">已执行</div><div class="v" style="color:#3b6d11">${stats.executedCases}</div></div>
<div class="stat"><div class="l">未执行</div><div class="v" style="color:#a32d2d">${stats.notExecutedCases}</div></div>
<div class="stat"><div class="l">执行率</div><div class="v" style="color:${rateColor}">${esc(stats.executionRateLabel)}%</div></div>
<div class="stat"><div class="l">末轮通过</div><div class="v" style="color:#3b6d11">${stats.lastPass}</div></div>
<div class="stat"><div class="l">缺陷 ${stats.bugs}（待评审 ${stats.openBugs}）</div><div class="v" style="color:#a32d2d">${stats.fixedBugs} 已闭环</div></div>
</div>
<div class="filters">
筛选：<select id="fRes"><option value="">全部结果</option><option value="PASS">仅通过</option><option value="FAIL">仅失败</option><option value="NOT_EXECUTED">仅未执行</option><option value="WARN">仅缺陷/弱通过</option><option value="SKIP">仅未测</option><option value="BLOCKED">仅阻塞</option><option value="PENDING">仅待补测</option></select>
<select id="fReq"><option value="">全部需求</option>${reqOptions}</select>
<select id="fMod"><option value="">全部模块</option>${moduleOptions}</select>
<button id="expAll">全部展开</button><button id="colAll">全部收起</button>
<span id="count" style="color:#888;font-size:12px"></span>
</div>
<div id="tree">
${matrix.requirements.map(renderRequirement).join("\n")}
</div>
<div class="footer">黄条=该用例发现过缺陷（展开看 Bug 生命周期）· 灰条=需求无用例挂载 · 修改 JSON 后执行 ${esc(renderCommand)} 更新本页</div>
</div>
<script>
const tree=document.getElementById('tree');
function apply(){const res=document.getElementById('fRes').value,req=document.getElementById('fReq').value,mod=document.getElementById('fMod').value;let n=0;
tree.querySelectorAll('details.req').forEach(d=>{const rid=d.querySelector('.rid').textContent;let show=(!req||rid===req)&&(!mod||d.dataset.module===mod);let cn=0;
d.querySelectorAll('li.case').forEach(li=>{const ok=(!res||li.dataset.res===res);li.classList.toggle('hidden',!ok);if(ok)cn++;});
if(res&&cn===0)show=false; d.classList.toggle('hidden',!show); if(show)n+=cn;});
document.getElementById('count').textContent='显示 '+n+' 条用例';}
document.getElementById('fRes').onchange=apply;document.getElementById('fReq').onchange=apply;document.getElementById('fMod').onchange=apply;
document.getElementById('expAll').onclick=()=>tree.querySelectorAll('details').forEach(d=>d.open=true);
document.getElementById('colAll').onclick=()=>tree.querySelectorAll('details').forEach(d=>d.open=false);
apply();
</script></body></html>`;
}
