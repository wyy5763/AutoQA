import type { TestReport } from "./types.js";

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null) : [];
}

function formatPercent(rate: unknown): string {
  return typeof rate === "number" ? `${(rate * 100).toFixed(1)}%` : "-";
}

function mdEscape(value: unknown): string {
  return String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

function table(headers: string[], rows: Array<Array<unknown>>): string {
  if (rows.length === 0) return "（无）\n";
  const lines: string[] = [];
  lines.push(`| ${headers.map(mdEscape).join(" | ")} |`);
  lines.push(`| ${headers.map(() => "---").join(" | ")} |`);
  for (const row of rows) {
    lines.push(`| ${row.map((cell) => mdEscape(cell)).join(" | ")} |`);
  }
  return `${lines.join("\n")}\n`;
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

const STATUS_LABELS: Record<string, string> = {
  scenario: "场景",
  exclusion: "排除",
  missing: "缺失"
};

export function renderDefectsMarkdown(report: TestReport): string {
  const defects = asArray(report.defects);
  const lines: string[] = [];
  lines.push(`# 缺陷清单 · ${report.projectId} / ${report.taskId}`);
  lines.push("");
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 缺陷总数：${defects.length}`);
  lines.push(`- 质量结论：${report.qualityConclusion}`);
  lines.push(`- 发布建议：${report.releaseRecommendation}`);
  lines.push("");
  if (defects.length === 0) {
    lines.push("未识别到产品缺陷（自动化故障单独记录在测试报告的自动化问题章节，不计入产品缺陷）。");
    lines.push("");
    return lines.join("\n");
  }
  lines.push(
    table(
      ["缺陷ID", "分类", "严重度", "标题", "用例", "运行ID", "已确认", "证据", "修复建议"],
      defects.map((defect) => [
        defect.defectId,
        defect.category,
        defect.severity,
        defect.title,
        defect.caseId ?? "-",
        defect.runId ?? "-",
        defect.confirmed === true ? "是" : "待确认",
        Array.isArray(defect.evidenceRefs) ? (defect.evidenceRefs as unknown[]).join("<br>") : "-",
        defect.suggestion ?? "-"
      ])
    )
  );
  for (const defect of defects) {
    lines.push(`## ${String(defect.defectId)} ${String(defect.title)}`);
    lines.push("");
    lines.push(`- 分类：${String(defect.category)} / 严重度：${String(defect.severity)}`);
    lines.push(`- 描述：${String(defect.description ?? "").replace(/\r?\n/g, " ")}`);
    const sourceRefs = Array.isArray(defect.sourceRefs) ? (defect.sourceRefs as unknown[]).join(", ") : "";
    lines.push(`- 来源引用：${sourceRefs || "-"}`);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export function renderReportMarkdown(report: TestReport): string {
  const overview = asRecord(report.overview);
  const metrics = asRecord(report.metrics);
  const counts = asRecord(metrics.counts);
  const coverage = asRecord(report.coverage);
  const lines: string[] = [];
  lines.push(`# AutoQA 测试报告 · ${report.projectId} / ${report.taskId}`);
  lines.push("");
  lines.push(`- 功能/项目：${String(overview.feature ?? report.projectId)}`);
  lines.push(`- 环境：${String(overview.environment ?? "-")}`);
  lines.push(`- 系统地址：${String(overview.projectUrl ?? "-")}`);
  lines.push(`- 轮次：第 ${String(overview.round ?? 1)} 轮，返工/补测 ${String(overview.retestRounds ?? 0)} 轮`);
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 执行引擎：${String(overview.engine ?? "Ego")}`);
  lines.push("");

  lines.push("## 1. 质量结论与发布建议");
  lines.push("");
  lines.push(`**质量结论**：${report.qualityConclusion}`);
  lines.push("");
  lines.push(`**发布建议**：${report.releaseRecommendation}`);
  lines.push("");
  const qualityGate = asRecord(overview.qualityGate);
  if (qualityGate.passed !== undefined) {
    lines.push(`- 质量门禁：${qualityGate.passed === true ? "通过" : "未通过"}`);
    for (const blocker of Array.isArray(qualityGate.blockers) ? (qualityGate.blockers as unknown[]) : []) {
      lines.push(`  - 阻断项：${String(blocker)}`);
    }
    for (const disclosure of Array.isArray(qualityGate.disclosures) ? (qualityGate.disclosures as unknown[]) : []) {
      lines.push(`  - 披露项：${String(disclosure)}`);
    }
    lines.push("");
  }

  lines.push("## 2. 核心指标（口径区分）");
  lines.push("");
  const featureCoverage = asRecord(metrics.featureIdentificationCoverage);
  const designCoverage = asRecord(metrics.testDesignCoverage);
  const executionCoverage = asRecord(metrics.testExecutionCoverage);
  const passRate = asRecord(metrics.testPassRate);
  const exceptionCoverage = asRecord(metrics.exceptionScenarioCoverage);
  const securityCoverage = asRecord(metrics.securityScenarioCoverage);
  lines.push(
    table(
      ["指标", "比率", "分子/分母", "口径说明"],
      [
        [
          "功能识别覆盖率",
          formatPercent(featureCoverage.rate),
          `${String(featureCoverage.mappedFeatures ?? 0)}/${String(featureCoverage.totalFeatures ?? 0)}`,
          "已与页面探索结果建立映射的功能点 / 需求功能点总数"
        ],
        [
          "测试设计覆盖率",
          formatPercent(designCoverage.rate),
          `${String(designCoverage.featuresWithScenario ?? 0)}/${String(designCoverage.totalFeatures ?? 0)}`,
          "至少有 1 条测试场景的功能点 / 功能点总数"
        ],
        [
          "测试执行覆盖率",
          formatPercent(executionCoverage.rate),
          `${String(executionCoverage.executedCases ?? 0)}/${String(executionCoverage.totalCases ?? 0)}`,
          "实际执行（通过+失败）用例 / 生成用例总数；生成用例数不等于执行覆盖率"
        ],
        [
          "测试通过率",
          formatPercent(passRate.rate),
          `${String(passRate.passed ?? 0)}/${String(passRate.executed ?? 0)}`,
          "通过用例 / 实际执行用例；未执行/阻塞/跳过不计为通过"
        ],
        [
          "异常场景覆盖率",
          formatPercent(exceptionCoverage.rate),
          `${String(exceptionCoverage.featuresWithScenario ?? 0)}/${String(exceptionCoverage.totalFeatures ?? 0)}`,
          "有异常场景的功能点 / 功能点总数（排除项单独统计）"
        ],
        [
          "安全场景覆盖率",
          formatPercent(securityCoverage.rate),
          `${String(securityCoverage.featuresWithScenario ?? 0)}/${String(securityCoverage.applicableFeatures ?? 0)}`,
          "有安全场景的功能点 / 触发安全能力的功能点"
        ]
      ]
    )
  );
  lines.push("");

  lines.push("## 3. 测试概况");
  lines.push("");
  const scope = asRecord(overview.scope);
  lines.push(
    table(
      ["统计项", "数量"],
      [
        ["需求模块", counts.requirements ?? scope.requirements ?? 0],
        ["功能点", counts.features ?? scope.features ?? 0],
        ["页面（发现/已探索/未探索）", `${String(scope.pagesDiscovered ?? 0)}/${String(scope.pagesExplored ?? 0)}/${String(scope.pagesUnexplored ?? 0)}`],
        ["测试场景（可自动/不可自动）", `${String(counts.scenarios ?? 0)}（${String(counts.automatableScenarios ?? 0)}/${String((counts.scenarios as number ?? 0) - (counts.automatableScenarios as number ?? 0))}）`],
        ["排除项", counts.exclusions ?? 0],
        ["Test DSL 用例", counts.cases ?? 0],
        ["实际执行（通过/失败）", `${String(counts.executed ?? 0)}（${String(counts.passed ?? 0)}/${String(counts.failed ?? 0)}）`],
        ["阻塞/跳过/复用", `${String(counts.blocked ?? 0)}/${String(counts.skipped ?? 0)}/${String(counts.reused ?? 0)}`],
        ["产品缺陷（严重）", `${String(counts.defects ?? 0)}（${String(counts.severeDefects ?? 0)}）`],
        ["自动化/环境问题", counts.automationIssues ?? 0],
        ["覆盖缺口", counts.coverageGaps ?? 0],
        ["未执行项", counts.unexecuted ?? report.unexecuted.length]
      ]
    )
  );
  lines.push("");

  lines.push("## 4. 缺陷清单");
  lines.push("");
  const defects = asArray(report.defects);
  lines.push(
    table(
      ["缺陷ID", "分类", "严重度", "标题", "用例", "已确认", "证据"],
      defects.map((defect) => [
        defect.defectId,
        defect.category,
        defect.severity,
        defect.title,
        defect.caseId ?? "-",
        defect.confirmed === true ? "是" : "待确认",
        Array.isArray(defect.evidenceRefs) ? (defect.evidenceRefs as unknown[]).join("<br>") : "-"
      ])
    )
  );
  for (const defect of defects) {
    lines.push(`### ${String(defect.defectId)} · ${String(defect.title)}`);
    lines.push("");
    lines.push(`- 分类：${String(defect.category)}；严重度：${String(defect.severity)}；确认：${defect.confirmed === true ? "是" : "待确认"}`);
    lines.push(`- 描述：${String(defect.description ?? "").replace(/\r?\n/g, " ")}`);
    if (defect.suggestion) lines.push(`- 修复建议：${String(defect.suggestion)}`);
    lines.push("");
  }

  lines.push("## 5. 自动化/环境问题（不计入产品缺陷）");
  lines.push("");
  const automationIssues = asArray(overview.automationIssues);
  lines.push(
    table(
      ["问题ID", "类别", "标题", "用例", "说明"],
      automationIssues.map((issue) => [
        issue.issueId,
        issue.category,
        issue.title,
        issue.caseId ?? "-",
        issue.description ?? "-"
      ])
    )
  );
  lines.push("");

  lines.push("## 6. 覆盖情况");
  lines.push("");
  const featureRows = asArray(coverage.features);
  if (featureRows.length === 0) {
    lines.push("（无功能覆盖矩阵数据）");
  } else {
    const dims = Object.keys(DIMENSION_LABELS);
    lines.push(
      table(
        ["功能ID", "功能", "优先级", "页面", ...dims.map((dim) => DIMENSION_LABELS[dim] ?? dim)],
        featureRows.map((row) => {
          const cells = asArray(row.cells);
          return [
            row.featureId,
            row.featureName,
            row.priority,
            row.pageType ? `${String(row.pageId ?? "")} ${String(row.pageType)}` : "-",
            ...dims.map((dim) => {
              const cell = cells.find((item) => item.dimension === dim);
              if (!cell) return "-";
              const base = STATUS_LABELS[String(cell.status)] ?? String(cell.status);
              return cell.status === "scenario"
                ? `${base}(${String(cell.automatableCount ?? 0)}/${String((cell.scenarioIds as unknown[] | undefined)?.length ?? 0)} 自动)`
                : base;
            })
          ];
        })
      )
    );
  }
  lines.push("");
  const gaps = asArray(coverage.gaps);
  if (gaps.length > 0) {
    lines.push("### 覆盖缺口");
    lines.push("");
    lines.push(
      table(
        ["缺口ID", "功能点", "维度", "缺失场景", "类别", "严重度", "可补测"],
        gaps.map((gap) => [
          gap.gapId,
          gap.featureId,
          gap.dimension,
          gap.missingScenario,
          gap.category,
          gap.severity,
          gap.closable === false ? "否" : "是"
        ])
      )
    );
    lines.push("");
  }
  const unsupported = asArray(coverage.unsupportedCapabilities);
  if (unsupported.length > 0) {
    lines.push("### DSL 能力缺口");
    lines.push("");
    lines.push(
      table(
        ["能力ID", "描述", "DSL 缺口", "建议扩展", "影响场景"],
        unsupported.map((item) => [
          item.capabilityId,
          item.description,
          item.dslGap,
          item.suggestedExtension,
          Array.isArray(item.affectedScenarioIds) ? (item.affectedScenarioIds as unknown[]).join(", ") : "-"
        ])
      )
    );
    lines.push("");
  }

  lines.push("## 7. 未执行清单");
  lines.push("");
  lines.push(
    table(
      ["类型", "ID", "标题", "优先级", "状态", "原因"],
      report.unexecuted.map((item) => [
        item.type,
        item.caseId ?? item.scenarioId ?? "-",
        item.title,
        item.priority ?? "-",
        item.status,
        item.reason
      ])
    )
  );
  lines.push("");

  lines.push("## 8. 风险分析");
  lines.push("");
  const risks = asArray(report.riskAnalysis);
  lines.push(
    table(
      ["等级", "风险", "依据"],
      risks.map((risk) => [risk.level, risk.risk, risk.basis])
    )
  );
  lines.push("");

  lines.push("## 9. 返工/补测轮次");
  lines.push("");
  const retestHistory = asArray(report.retestHistory ?? overview.retestHistory);
  if (retestHistory.length === 0) {
    lines.push("本次任务未触发补测轮次。");
  } else {
    lines.push(
      table(
        ["轮次", "补测请求", "缺口数", "开始", "结束"],
        retestHistory.map((item) => [
          item.round ?? "-",
          item.requestId ?? "-",
          Array.isArray(item.gaps) ? (item.gaps as unknown[]).length : "-",
          item.startedAt ?? "-",
          item.finishedAt ?? "-"
        ])
      )
    );
  }
  lines.push("");

  lines.push("## 10. AI 自动化能力与局限");
  lines.push("");
  const aiNotes = asRecord(overview.aiAutomationNotes);
  lines.push(`- AI 角色：${String(aiNotes.aiUsage ?? "-")}`);
  for (const limitation of Array.isArray(aiNotes.limitations) ? (aiNotes.limitations as unknown[]) : []) {
    lines.push(`- 局限：${String(limitation)}`);
  }
  const narrative = asRecord(overview.aiNarrative);
  if (typeof narrative.executiveSummary === "string") {
    lines.push(`- AI 建议摘要（模型生成，仅作参考，不改变统计数字与门禁）：${narrative.executiveSummary}`);
  }
  lines.push("");

  lines.push("## 11. 追溯链");
  lines.push("");
  const traceLinks = asArray(overview.traceabilityLinks);
  lines.push(
    table(
      ["需求", "功能", "场景", "场景标题", "维度", "用例", "运行ID", "状态", "结果文件"],
      traceLinks.slice(0, 200).map((link) => [
        link.requirementId ?? "-",
        link.featureId ?? "-",
        link.scenarioId ?? "-",
        link.scenarioTitle ?? link.scenarioId ?? "-",
        link.dimension ?? "-",
        link.caseId ?? "-",
        link.runId ?? "-",
        link.status ?? "-",
        link.resultPath ?? "-"
      ])
    )
  );
  const artifacts = asArray(report.traceability).filter((entry) => typeof entry.artifact === "string" && entry.artifact !== "ai-suggestion");
  if (artifacts.length > 0) {
    lines.push("### 产物与来源");
    lines.push("");
    lines.push(
      table(
        ["产物", "来源引用", "说明"],
        artifacts.map((entry) => [
          entry.artifact,
          Array.isArray(entry.sourceRefs) ? (entry.sourceRefs as unknown[]).join("<br>") : "-",
          entry.note ?? ""
        ])
      )
    );
    lines.push("");
  }

  lines.push("## 12. Agent 工作过程");
  lines.push("");
  const process = asArray(overview.agentProcess);
  lines.push(
    table(
      ["阶段", "状态", "尝试次数", "摘要", "开始", "结束"],
      process.map((stage) => [
        stage.stage,
        stage.status,
        stage.attempts ?? "-",
        stage.summary ?? "-",
        stage.startedAt ?? "-",
        stage.finishedAt ?? "-"
      ])
    )
  );
  lines.push("");
  return lines.join("\n");
}
