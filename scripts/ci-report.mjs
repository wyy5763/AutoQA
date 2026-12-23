#!/usr/bin/env node
// Summarizes Node TAP test output for GitHub Actions job summaries:
// passed/failed/skipped counts, skip reasons, whether the real-project audit
// actually executed, and whether Ego Live ran in this workflow.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      options[key] = next;
      index += 1;
    } else {
      options[key] = "true";
    }
  }
  return options;
}

function parseTap(content) {
  const results = [];
  const counts = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  const summaryPattern = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$/gm;
  for (const match of content.matchAll(summaryPattern)) {
    counts[match[1]] = Number(match[2]);
  }
  for (const rawLine of content.split(/\r?\n/)) {
    if (!/^(ok|not ok) \d+ - /.test(rawLine)) continue;
    const status = rawLine.startsWith("not ok ") ? "failed" : "passed";
    let name = rawLine.replace(/^(ok|not ok) \d+ - /, "");
    let directive = null;
    let reason = "";
    const skipIndex = name.indexOf(" # SKIP");
    const todoIndex = name.indexOf(" # TODO");
    const directiveIndex = skipIndex >= 0 ? skipIndex : todoIndex;
    if (directiveIndex >= 0) {
      directive = skipIndex >= 0 ? "SKIP" : "TODO";
      const rest = name.slice(directiveIndex + ` # ${directive}`.length).trim();
      reason = rest;
      name = name.slice(0, directiveIndex).trim();
    }
    results.push({ status, name, directive, reason });
  }
  const passed = results.filter((item) => item.status === "passed" && item.directive === null);
  const failed = results.filter((item) => item.status === "failed");
  const skipped = results.filter((item) => item.directive === "SKIP");
  return { counts, results, passed, failed, skipped };
}

function escapeCell(value) {
  return String(value).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function describeRealAudit(parsed, realAuditDir) {
  const related = parsed.results.filter((item) => item.name.includes("习思三期"));
  const dataDir = path.resolve(realAuditDir);
  const hasData =
    existsSync(path.join(dataDir, "page-baseline.json")) &&
    existsSync(path.join(dataDir, "test-matrix.json"));
  const dataNote = `数据目录 ${dataDir}（${hasData ? "存在必要文件" : "缺少 page-baseline.json 或 test-matrix.json"}）`;
  if (related.length === 0) {
    return {
      executed: false,
      text: `未执行 — 未发现真实项目审计测试（${dataNote}）`
    };
  }
  const skipped = related.filter((item) => item.directive === "SKIP");
  const failed = related.filter((item) => item.status === "failed");
  const passed = related.filter((item) => item.status === "passed" && item.directive === null);
  if (skipped.length > 0 && passed.length === 0) {
    const reasons = Array.from(new Set(skipped.map((item) => item.reason || "未提供跳过原因")));
    return {
      executed: false,
      text: `未执行 — 真实数据缺失，测试跳过（原因：${reasons.join("；")}；${dataNote}）`
    };
  }
  if (failed.length > 0) {
    return {
      executed: true,
      text: `已执行 — 存在失败（失败 ${failed.length} 项；${dataNote}）`
    };
  }
  if (skipped.length > 0) {
    return {
      executed: true,
      text: `部分执行 — ${passed.length} 项通过，${skipped.length} 项跳过（${dataNote}）`
    };
  }
  return {
    executed: true,
    text: `已执行 — ${passed.length} 项真实项目审计测试通过（${dataNote}）`
  };
}

function describeEgoLive(parsed, options) {
  const liveRelated = parsed.results.filter((item) => /^live |Ego|ego-browser/.test(item.name));
  const liveSkipped = liveRelated.filter((item) => item.directive === "SKIP");
  const workflow = options.workflow ?? "unit";
  if (workflow === "unit") {
    return {
      executed: false,
      text:
        options["ego-live"] ??
        "未执行 — 本 workflow 仅运行单元测试；真实 Ego Live 在 ego-live.yml 单独执行"
    };
  }
  const available = String(options["ego-available"] ?? "").toLowerCase() === "true";
  const p53 = options["smoke-p53-outcome"] ?? "unknown";
  const p5 = options["smoke-p5-outcome"] ?? "unknown";
  const liveNote =
    liveRelated.length > 0
      ? `，live 相关测试 ${liveRelated.length} 项（跳过 ${liveSkipped.length} 项）`
      : "";
  if (!available) {
    return {
      executed: false,
      text: `未执行 — ego-browser 未安装，live 测试自动跳过，smoke:p53=${p53}，smoke:p5=${p5}${liveNote}`
    };
  }
  if (p53 === "success" && p5 === "success") {
    return { executed: true, text: `已执行 — smoke:p53 与 smoke:p5 均通过${liveNote}` };
  }
  if (p53 === "skipped" && p5 === "skipped") {
    return {
      executed: false,
      text: `未执行 — Ego 可用但 smoke 被跳过（run_smoke 关闭或条件未满足）${liveNote}`
    };
  }
  if (p53 === "success" || p5 === "success") {
    return {
      executed: true,
      text: `部分执行 — smoke:p53=${p53}，smoke:p5=${p5}${liveNote}`
    };
  }
  if (p53 === "failure" || p5 === "failure") {
    return {
      executed: true,
      text: `已执行但存在失败 — smoke:p53=${p53}，smoke:p5=${p5}${liveNote}`
    };
  }
  return {
    executed: false,
    text: `未执行 — Ego 可用但未确认 smoke 执行状态（smoke:p53=${p53}，smoke:p5=${p5}）${liveNote}`
  };
}

function renderSummary(parsed, options) {
  const counts = parsed.counts;
  const testOutcome = options["tests-outcome"] ?? "unknown";
  const realAudit = describeRealAudit(parsed, options["real-audit-dir"] ?? "../tester-bak/reports/习思三期");
  const egoLive = describeEgoLive(parsed, options);
  const lines = [];
  lines.push("## AutoQA 测试与审计摘要");
  lines.push("");
  lines.push("| 项目 | 结果 |");
  lines.push("|---|---|");
  lines.push(`| Workflow | ${escapeCell(options.workflow ?? "unit")} |`);
  lines.push(`| 测试步骤结果 | ${escapeCell(testOutcome)} |`);
  lines.push(`| 测试用例总数 | ${counts.tests} |`);
  lines.push(`| Passed | ${counts.pass} |`);
  lines.push(`| Failed | ${counts.fail} |`);
  lines.push(`| Skipped | ${counts.skipped} |`);
  lines.push(`| Cancelled / Todo | ${counts.cancelled} / ${counts.todo} |`);
  lines.push(`| 真实项目审计 | ${escapeCell(realAudit.text)} |`);
  lines.push(`| Ego Live | ${escapeCell(egoLive.text)} |`);
  lines.push("");
  lines.push("### Failed 明细");
  lines.push("");
  if (parsed.failed.length === 0) {
    lines.push("无。");
  } else {
    lines.push("| 用例 | 说明 |");
    lines.push("|---|---|");
    for (const item of parsed.failed.slice(0, 50)) {
      lines.push(`| ${escapeCell(item.name)} | 失败 |`);
    }
    if (parsed.failed.length > 50) {
      lines.push(`| ... | 其余 ${parsed.failed.length - 50} 项详见日志 |`);
    }
  }
  lines.push("");
  lines.push("### Skipped 明细与原因");
  lines.push("");
  if (parsed.skipped.length === 0) {
    lines.push("无。");
  } else {
    lines.push("| 用例 | 原因 |");
    lines.push("|---|---|");
    for (const item of parsed.skipped) {
      lines.push(
        `| ${escapeCell(item.name)} | ${escapeCell(item.reason || (item.directive === "TODO" ? "TODO" : "未提供原因"))} |`
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

const options = parseArgs(process.argv.slice(2));
const tapFile = options["tap-file"] ?? "test-output.tap";
let content = "";
if (existsSync(tapFile)) {
  content = readFileSync(tapFile, "utf8");
} else {
  content = `# tap file missing: ${tapFile}\n`;
}
const parsed = parseTap(content);
if (parsed.results.length === 0 && content.includes("tap file missing")) {
  parsed.counts.tests = 0;
}
const summary = renderSummary(parsed, options);
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`, "utf8");
}
