# P7 架构说明：六阶段智能体协作系统

AutoQA P7 在现有 AutoQA 2.0 能力之上增量构建了**六个固定业务 Agent + 调度基础设施（Orchestrator）+ AI 接入层 + 知识库**。本文件说明其职责边界、状态机、数据协议、复用关系与安全边界。

> 关键原则：AI 只提供结构化建议（advisory），执行结果、断言、证据、覆盖率、门禁与结论全部由确定性代码产生；Ego 是唯一主浏览器执行引擎；不新增 Playwright 路径；不重复实现已有 Runner / Explorer / 报告系统。

## 1. 总体架构

```text
CLI: autoqa test-ai <init|run|stage|status|approve|cancel|report>
        │
        ▼
AgentOrchestrator (src/orchestrator/)
  ├─ 任务创建 / 查询 / 取消 / 审批 / 并发锁 / 状态恢复
  ├─ 状态机：CREATED → REQUIREMENT_ANALYSIS → PAGE_EXPLORATION → TEST_DESIGN
  │         → DESIGN_GATE → TEST_EXECUTION → QUALITY_ASSESSMENT
  │         → (RETEST_REQUIRED → TEST_DESIGN 循环) → TEST_REPORT → COMPLETED
  ├─ 预算控制：补测轮次 / 用例数 / AI 调用次数 / 阶段超时 / 全流程时长 / 阶段重试
  └─ WorkflowStore：<workspace>/<projectId>/<taskId>/{workflow-state.json, events.jsonl, agent-tasks/, agent-results/, round-N/}
        │
        ├── A1 RequirementAnalysisAgent   (src/agents/requirement-analysis/)
        ├── A2 PageExplorationAgent       (src/agents/page-exploration/)  → 复用 src/explorer/
        ├── A3 TestDesignAgent            (src/agents/test-design/)       → 输出 Test DSL v0.4 并调用 validateTestCase
        ├── A4 TestExecutionAgent         (src/agents/test-execution/)    → 复用 src/core/runner.ts → src/ego/
        ├── A5 QualityAssessmentAgent     (src/agents/quality-assessment/)→ 仅复用 judgment 结果，独立复核
        └── A6 TestReportAgent            (src/agents/test-report/)       → 复用 src/reporting/ 工作区
        │
        ├── AI 接入层 (src/ai/)            → AIProvider / generateStructured / AIAssist / 日志 / 预算 / 降级
        └── 知识库 (knowledge/)            → 维度、页面原型、安全触发、边界、缺陷分类、门禁预算、tester-bak 方法论
```

Orchestrator 是**调度基础设施**，不是第七个业务 Agent：它不产生质量判断或业务结论，只负责阶段路由、状态持久化、输入输出传递、失败恢复、补测循环与预算。

## 2. 六个固定业务 Agent

| Agent | agentType | 输入 | 确定性输出产物 | AI 使用（仅建议） |
| --- | --- | --- | --- | --- |
| A1 需求分析 | `requirement_analysis` | 需求文件/文本（`.md/.markdown/.txt/.json`） | `requirement-analysis.json`（模块 `REQ-xxx`、功能 `FEAT-xxx`、业务规则、角色、风险、追踪 ID、`sourceRefs` 行号、`unknowns`） | 在确定性解析后补充遗漏功能点；缺失信息进 `unknowns` |
| A2 页面探索 | `page_exploration` | `projectUrl` + Ego runtime，或 `feature-map.json` | `page-exploration.json`（页面原型 `LIST/CRUD/CRUD_LIST/FORM/DETAIL/AUTH/UPLOAD/DOWNLOAD/DASHBOARD/WORKFLOW/UNKNOWN`、元素、API、链接、未探索原因） | 仅对确定性规则无法判断的 `UNKNOWN` 页面给出原型建议 |
| A3 测试设计 | `test_design` | A1/A2 产物、可选补测请求/上一轮场景与用例 | `test-scenarios.json`、`test-cases.json`（DSL v0.4，兼容 v0.3，逐条 `validateTestCase`）、`test-design-coverage.json`、`design-gaps.json` | 补充尚未覆盖的场景/排除项；不生成可执行 DSL 代码 |
| A4 测试执行 | `test_execution` | `test-cases.json`、Ego runtime、风险 opt-in、审批记录 | `execution-summary.json`、`runs/<runId>/result.json`、证据与事件 | **不调用 AI**；全确定性执行（`TEST_EXECUTION_SYSTEM_PROMPT` 记录执行红线） |
| A5 质量判断 | `quality_assessment` | A1/A2/A3 产物（含 `test-design-coverage.json`、`design-gaps.json`）、执行汇总、上一轮补测请求 | `quality-assessment.json`、可选 `retest-request.json`（独立复核、断言强度、证据审查、缺陷分类矩阵、自动化问题、覆盖缺口、质量门禁） | 仅写可读质量叙述与缺陷修复建议，不改门禁/缺陷/数字 |
| A6 测试报告 | `test_report` | 六阶段产物、历史轮次、Agent 追踪记录 | `test-report.json/.md/.html`、`defects.md`、`coverage-analysis.json`、`unexecuted.json`；可选 tester-bak 报告工作区 | 仅写摘要与风险提示，不改统计数字与发布建议 |

P7.2-1 工程化补充：六个 Agent 均通过 `BaseAgent` 输出统一协议（`AgentResult.blockers/evidenceRefs`、`AgentTask.artifactRefs`）；A3 写盘前校验四份文件级 Schema，A4 校验 `execution-summary.json`，A6 校验 `coverage-analysis.json`/`unexecuted.json`，Orchestrator 校验 `design-gate-result.json`；缺失输入返回 `needs_input` + `blockers[].missingInputs`；A5/A6 读取历史 `test-scenarios/test-cases/execution-summary` 时 Schema 不通过降级 warning；A5/A6 Prompt 增加截断声明与“不得改写/弱化确定性结论”约束，Prompt 版本写入 `ai-suggestion.note`（`promptVersion=...`）；DSL 版本文案统一引用 `src/knowledge/dsl-capabilities.ts` 的 `CURRENT_DSL_LABEL`。

### 2.1 各 Agent 的关键确定性规则

- **A1**：解析 Markdown 标题/列表/规则行，生成稳定 `REQ/FEAT` 编号与 `文件#L行号` 来源引用；`待确认/TBD` 进入 `unknowns`；`.docx/.doc/.pdf` 不伪造解析结果，仅输出 warning/unknown。
- **A2**：直接复用 `exploreSite()`；未访问同源链接列为 `explorationStatus: "unexplored"` 并记录 `unexploredReason`；页面原型由知识库 `page-patterns/page-types.json` 分类（匹配标签时忽略“退出登录/注销/logout”等退出类标签，避免普通页面被误判为 `AUTH`）；错误→`failed/partial`；全部页面未访问→`failed`。
- **A3**：9 维度（`functional/exception/boundary/permission/security/business_logic/data_consistency/compatibility/ux`）；P-CYCLE/R-CYCLE/D-CYCLE 持久化模板；删除类功能不借用同页共享输入/按钮伪造异常/边界场景（记为排除原因），权限模板只在 permission 维度生成（不重复进入 security），输入/按钮匹配使用功能名称+规则+流程文本（多输入框页面选择匹配输入而非首个无关控件）；控件匹配统一经 `matchInput/matchPrimaryButton/matchTextAnchor` 计算显式置信度（`high/medium/low`，阈值来自知识库 `coverage-gate.json` 的 `controlMatching`：高置信度 ≥0.8、中置信度 ≥0.5、候选分差 <0.1 视为歧义；评分规则：标签完全一致 1.0、标签包含于功能文本 0.85、Token 重叠 0–0.8 且单字标签降级；破坏性按钮永不选中；通用提交按钮回退仅在唯一候选且功能文本无删除/退出语义时返回 `medium`）；低置信度或歧义时不自动选择控件、不回退首个输入框，依赖该控件的场景标记 `automatable: false`（`unsupportedReason` 说明置信度与原因）或写入排除原因，并把低置信度信息写入 A3 `warnings` 与设计门禁 `disclosures`；`labelScore` 与 `matchFeatureToPage` 保持原语义不变；删除类 `DELETE_UNSUPPORTED`、下载类 `DOWNLOAD_UNSUPPORTED` 等不被伪装为可执行；DSL 能力不足的场景标记 `automatable: false` + `unsupportedReason` 并写入 `design-gaps.json` 的 `unsupportedCapabilities`；设计门禁阻断项见 `knowledge/workflow-rules/coverage-gate.json`。P7.1 阶段 4 起新生成用例统一带 `dslVersion: "0.4"`：写入类功能用例生成 `form-value`（输入回填）业务断言，空提交/超长输入用例生成 `form-value`（输入清空/保留）业务断言，P-CYCLE 用例保留写入后文本再读，UX 用例保留 `visible`；非 UX 维度用例若仅含结构断言（`visible`/`not-visible`/`count`）则追加 `onlyStructuralAssertions` 标签，供 A5 识别“仅结构通过、业务未验证”。
- **A4**：写 `execution-summary.json` 前通过 `execution-summary.schema.json` 校验；待审批用例额外输出结构化 `approvalRequests[]`（`caseId/risk/title/stepsSummary/approvalId`，`stepsSummary` 仅包含前 6 步 `action(target)`，不含 `value`/密钥），并在 `AgentResult.evidenceRefs` 中引用本次用例结果/证据索引/事件/证据路径。逐条 `validateTestCase` + 项目隔离（`project === projectId`）+ `evaluateCasePreconditions`；未 opt-in 的 caution/destructive 按风险策略阻断；已 opt-in 但缺审批进入 `requiresApproval` 并返回 `nextAction: "approval_required"`；跨轮/恢复复用同时校验 `caseId`、用例内容哈希 `caseVersion`（`computeCaseVersion`）与执行环境指纹 `environmentFingerprint`（`projectId + environment + 规范化 baseUrl` 的 SHA-256 前 16 位，见 `src/agents/test-execution/environment-fingerprint.ts`，每个摘要与记录均写入；`runtimeName/runtimeVersion` 仅作为 `environmentMetadata` 记录、不参与指纹以免 Ego 升级导致全部结果失效）——内容变化或环境指纹不一致/缺失时不复用旧结果：安全用例重新执行，caution/destructive 用例必须重新审批（旧审批不作数，仅接受 `approvedAt` 晚于本次变更审批请求的新审批），缺少 `caseVersion` 或 `environmentFingerprint` 的历史摘要/记录不复用；`dryRun` 不启动浏览器。P7.1 阶段 4 起断言阶段使用 `evaluateAssertionWithContext()`：执行前先 `collect()` 缓冲事件，再 `captureResponseBodies()` 读取 XHR/Fetch/JSON 响应体（仅内存、脱敏、上限 50 个/65,536 字符），将 `events` 与 `responseBodies` 传入断言上下文以支持 `network-status`/`response-field`；`TestResult` 记录可选 `dslVersion`，持久化前 `stripResponseBodies()` 剥离响应体（`result.json`/`events.json` 不含响应体）。
- **A5**：不信任 `passed`——缺少断言/证据判 `unverified`；`locator_failure/timeout/step_failure/unknown` 归为自动化故障（不计产品缺陷，`falsePositiveRisk: true`）；缺陷分类含 `FUNC/LOGIC/SECURITY/DATA/DESIGN/UX/COMPATIBILITY/ENVIRONMENT/AUTOMATION`；仅可设计修复的缺口（`closable !== false`）触发 `retest-request.json`；P0/P1 未执行/阻断缺口、严重缺陷、证据不足、补测预算耗尽进入 `gate.blockers`。P7.1 阶段 5 起：
  - **断言强度**（`knowledge/quality-rules/defect-classification.json` 的 `assertionStrength`）：`business: [text,url,form-value,attribute,network-status,response-field]`、`structural: [visible,not-visible,count]`、`structuralAllowedDimensions: [ux]`。通过用例仅有结构断言（或带 `onlyStructuralAssertions` 标签的旧摘要）且非 ux 维度时判为 `verdict: "unverified_business"`，不计为通过；同时写入 `automationIssues`（`category: "weak_assertion_pass"`，`falsePositiveRisk: true`）与可补测缺口（`closable: true`、`requiresBusinessAssertion: true`、`suggestedAction` 指向补充 DSL v0.4 业务断言或人工验证）；P0/P1 进入 `blockers`，其他优先级进入 `disclosures`。
  - **证据审查**：对照 `result.json` 校验必需证据类型（截图/Snapshot 是否存在、路径文件是否存在）与摘要计数/状态一致性（`assertionCount`/`failedAssertionCount`/`evidenceCount`/`status`）；缺失判 `evidence_missing`（`closable: false`，阻断），不一致判 `result_inconsistency`（`closable: false`，阻断）；`result.json` 不可用的历史摘要退化为 `evidenceCount > 0`。
  - **缺陷分类矩阵**（`defectClassification`）：401/403 → `SECURITY`；404 → `FUNC`；5xx/网络失败 → `ENVIRONMENT`（`data_consistency` 维度 → `DATA`）；console/page 错误 → `FUNC`（`ux` 维度 → `UX`）；断言失败按场景维度映射（`business_logic→LOGIC`、`data_consistency→DATA`、`security/permission→SECURITY`、`ux→UX`、`compatibility→COMPATIBILITY`、默认 `FUNC`）；通过用例的页面/网络错误信号缺陷同样按场景维度区分 `FUNC/UX/ENVIRONMENT/DATA`。
  - **漏测识别与补测**：实际加载 `design-gaps.json`（`unsupportedCapabilities` 只披露为能力缺口，不计为可补测设计缺口）与 `test-design-coverage.json`（缺口单元格/设计门禁未通过一并披露）；执行摘要中的环境指纹告警与记录指纹不一致写入披露；缺口保留 `sourceDimension`，补测路由优先使用原始场景维度；写/删缺口附带 `riskNotes` 与 `dataCleanupPlan`，补测请求缺口新增可选 `suggestedAction/requiresBusinessAssertion/riskNotes/dataCleanupPlan/sourceDimension`（Schema 向后兼容）。
  - **补测四分类路由（P7.2-1）**：`classifyRetestRoute()` 将每个可补测缺口归为 `assertion_upgrade`（仅结构断言通过，需补充业务断言）/ `reexecute`（执行环境/未执行类缺口）/ `manual`（`closable: false`，不可通过补测关闭）/ `design`（缺场景或排除项），写入 `quality-assessment.json#coverageGaps[].route` 与 `retest-request.json#gaps[].route`。A3 按路由处理：`assertion_upgrade` 生成带 `requiresBusinessAssertion: true` 的补测场景并生成含 `form-value` 等业务断言的用例；`reexecute/manual` 跳过并告警；`design` 在已有同维度场景/排除项时不重复生成。上一轮去重键复用 `retestGapKey()`（按映射后的场景维度对齐）。A5 读取 `test-scenarios/test-cases/execution-summary` 使用宽容校验（Schema 不通过写 warning 并按兼容模式读取），并在 `AgentResult.evidenceRefs` 引用执行汇总与用例结果路径。
  - **报告联动**：A6 统计使用 A5 判定，`unverified_business` 用例不计入 `passed` 与 `testPassRate`，`overview.execution.unverifiedBusiness` 披露数量。
- **A6**：读取历史 `test-scenarios/test-cases/execution-summary` 使用宽容校验（不通过写 warning）；写出 `coverage-analysis.json`/`unexecuted.json` 前分别通过 `coverage-analysis.schema.json`/`unexecuted.schema.json` 校验；报告工作区轮次目录已存在时不覆盖历史并写入 warning。六指标口径区分功能识别覆盖率、测试设计覆盖率、测试执行覆盖率、测试通过率、异常场景覆盖率、安全场景覆盖率；生成用例数不等于执行覆盖率；阻塞/跳过/未执行不计通过；质量门禁未通过或存在 critical/high 缺陷时发布建议为“不建议发布”；报告与执行记录/证据可追溯；支持 tester-bak 兼容的 `reports/{date}-{feature}-第{N}轮/`（`meta.json`、`05-测试交付报告.md`、`04-缺陷清单.md`、`测试报告.html`、`test-report.json`）。

## 3. Orchestrator 状态机

### 3.1 任务状态

`CREATED / RUNNING / RETEST_REQUIRED / WAITING_APPROVAL / NEEDS_INPUT / BLOCKED / FAILED / CANCELLED / COMPLETED`

阶段状态：`pending / running / completed / failed / blocked / cancelled / skipped`。

阶段顺序固定：

```text
REQUIREMENT_ANALYSIS → PAGE_EXPLORATION → TEST_DESIGN → DESIGN_GATE
→ TEST_EXECUTION → QUALITY_ASSESSMENT → (RETEST_REQUIRED → TEST_DESIGN …) → TEST_REPORT → COMPLETED
```

- `RETEST_REQUIRED`：A5 生成 `retest-request.json` 且预算允许时，以 `quality-assessment.json#retestRequested` 为唯一事实源（历史产物缺失该字段时兼容回退到 `nextAction === "test_design"`），`retestRounds += 1`、`retestHistory` 记录本轮请求，重置 `TEST_DESIGN…TEST_REPORT` 为 `pending`，第 N+1 轮从 `TEST_DESIGN` 开始；A1/A2 产物跨轮复用。`invokeAgent` 写入 `AgentTask.artifactRefs`（结构化输入产物引用 + Schema 名）。
- 补测预算（`maxRetestRounds`，默认 3）用尽时不再请求补测，剩余缺口通过质量门禁、`stats.retestBudgetExhausted`/报告风险分析保留。
- `WAITING_APPROVAL`：`TEST_EXECUTION` 返回 `approval_required` 时暂停；`approve()` 校验 Risk Policy 后记录 `approvals`（含 `approvedAt`）并将 `TEST_EXECUTION` 重置为 `pending`；再次运行从 `TEST_EXECUTION` 继续，内容与环境未变（`caseId + caseVersion + environmentFingerprint` 一致）的已执行用例直接复用（包括跨轮），内容或环境变化的危险用例必须重新审批，避免恢复后重复执行危险操作。
- 环境输入不一致：再次 `createTask` 打开已有任务时，若传入的 `environment/baseUrl` 与持久化输入不一致，不覆盖持久化输入、不静默改变执行环境，返回 `warnings` 并在 `state.stats.inputWarnings` / `state.stats.environmentMismatch` 与事件 `task:warning`（`kind: "environment_input_mismatch"`）中披露；此后 `TEST_EXECUTION` 禁止复用历史结果（`disableReuse`），本轮重新执行全部用例；如需切换环境应新建任务。
- `NEEDS_INPUT`：缺少需求文件、缺少 Ego runtime、项目不一致等输入缺失；修复输入后 `resume`。
- `BLOCKED`：设计门禁未通过或不可恢复的策略阻断；修复产物后 `resume`。
- `FAILED`：阶段失败（重试 `maxStageRetries` 次后）或预算耗尽；`stats.failedAt` / `stats.remainingStages` 记录精确位置。
- `CANCELLED`：`cancelTask()`（运行中中止）或 `AbortSignal` 触发；写入事件 `task:cancelled`。

### 3.2 预算

预算来自 `knowledge/workflow-rules/coverage-gate.json`，可全局（`OrchestratorOptions.budgets`）与按任务（`createTask({ budgets })` / CLI 选项）覆盖：

| 预算 | 默认值 | 行为 |
| --- | --- | --- |
| `maxRetestRounds` | 3 | 允许的最大补测轮次；A5 与 Orchestrator 双重防护 |
| `maxCasesPerTask` | 50 | A3 超出时截断，被截断场景改为 `automatable: false` 并记录预算原因 |
| `maxAICalls` | 20 | `AIAssist` 超出后返回 `status: "budget"`，确定性流程继续 |
| `stageTimeoutMs` | 120000 | 单阶段超时，阶段结果标记失败并写入超时原因 |
| `maxTotalRunMs` | 900000 | 全流程累计时长（跨恢复累计），超限停止并输出 `remainingStages` |
| `maxStageRetries` | 1 | 失败阶段自动重试次数（1 = 最多 2 次尝试） |

### 3.3 恢复与一致性

- `createTask` 对同一 `(projectId, taskId)` 已存在任务直接加载并返回 `resumed: true`，不重复创建；需求输入与批准记录合并规则不变。
- 每次 `openTask/runTask/runStage` 先执行 `reconcileWorkflowState()`：
  - 遗留 `running` 阶段重置为 `pending`（记录 issue）；
  - `completed` 阶段产物缺失时重置该阶段及后续所有阶段；
  - 任务标记 `COMPLETED` 但阶段未完成时回到可恢复状态并告警；
  - 重新计算 `currentStage = firstPendingStage()`。
- 阶段执行前持久化 `running` 状态与开始事件，结束后持久化 attempts/artifacts/错误/耗时；每个阶段保存 `AgentTask`（`agent-tasks/round-N-STAGE.json`）与 `AgentResult`（`agent-results/round-N-STAGE.json`）。
- 取消/超时通过 `AbortSignal` 传递到 Agent 与 Runner；已执行且未审批的用例通过 `execution-summary.json` 复用（要求 `caseId + caseVersion + environmentFingerprint` 一致），避免恢复后重复执行危险操作；用例内容变化或环境指纹不一致时旧结果失效并重新校验/审批；缺少环境指纹的历史摘要/记录不复用。

## 4. 任务目录与数据隔离

```text
<workspaceRoot>/<safe(projectId)>/<safe(taskId)>/
  workflow-state.json          # 工作流状态（schema/workflow-state.schema.json，绝不写 env/密钥）
  events.jsonl                 # 追加式事件流（task:*/stage:*/retest:*/budget:*）
  inputs/requirement.md        # 通过 requirementText 创建任务时保存
  agent-tasks/round-N-STAGE.json
  agent-results/round-N-STAGE.json
  round-N/
    requirement-analysis/requirement-analysis.json
    page-exploration/{feature-map.json, page-exploration.json, snapshots/...}
    test-design/{test-scenarios.json, test-cases.json, test-design-coverage.json, design-gaps.json}
    design-gate/design-gate-result.json
    test-execution/{execution-summary.json, runs/<runId>/..., evidence/<runId>/...}
    quality-assessment/{quality-assessment.json, retest-request.json?}
    test-report/{test-report.json, test-report.md, test-report.html, defects.md, coverage-analysis.json, unexecuted.json}
```

- `projectId/taskId/round/stage` 贯穿所有产物与 Agent 上下文；Agent 输入会校验 `projectId` 一致（项目数据隔离）。
- `taskId` 在同项目内唯一；跨项目查找同一 `taskId` 会返回 `TASK_AMBIGUOUS`，必须指定 `projectId`。
- 默认 workspace 为 `reports/_runs/test-ai`（`.gitignore` 忽略）；每次冒烟/验收脚本运行使用 `reports/_runs/<runId>/`（`workspace/`、`inputs/`、`probes/`、`logs/`），人类可读的轮次交付物在 `reports/<date>-<feature>-第N轮/`，两者都不入库。

## 5. AI 接入层（`src/ai/`）

- **接口**：`AIProvider { name, generate(input) }`，输入包含 `systemPrompt/userPrompt/responseSchema/temperature/signal/agentType/stage/callId`。
- **供应商**：
  - `MockAIProvider`（测试/离线演示）；
  - `OpenAICompatibleProvider`（`POST ${baseUrl}/chat/completions`、Bearer Key、`response_format: json_object`、429/5xx 有限重试、4xx 不重试、超时/取消/HTTP/响应异常映射为 `AIProviderError`）；
  - `createAIProviderFromEnv()` 从环境变量读取（`AUTOQA_AI_PROVIDER=none|mock|openai-compatible|openai`、`AUTOQA_AI_API_KEY`、`AUTOQA_AI_MODEL`、`AUTOQA_AI_BASE_URL`、`AUTOQA_AI_TIMEOUT_MS`、`AUTOQA_AI_MAX_RETRIES`）；默认 `none`（不启用 AI）。
- **结构化输出**：`generateStructured()` 对非法 JSON / Schema 不符做有限修复重试（默认 2 次，上限 5），失败返回 `AIStructuredOutputError`，绝不伪造成功；Schema 不符的结果不会进入下一阶段。
- **AIAssist**：统一包装 `suggest()`，返回 `used/skipped/unavailable/budget/cancelled`，任何失败都不抛出（`cancelled` 由 Agent 转为任务取消）；记录 `trace` 条目 `{ artifact: "ai-suggestion", agentType, stage, aiUsed, model?, note }`（A5/A6 传入 `promptVersion`，写入 `note` 的 `promptVersion=<版本>`）；`maxCalls` 预算由 Orchestrator 按任务剩余额度注入。各角色 Prompt 在输入截断时向模型声明 `[truncated ... chars]` 语义（`docs/p7-agent-prompts.md` 与代码导出由单测校验一致性）。
- **机密保护**：`forbiddenSecrets`/`assertNoSecrets` 在调用前检查 Prompt，包含密钥即抛 `SECRET_DETECTED`；Prompt 只发送脱敏后的需求文本/功能摘要/场景摘要/确定性统计，不发送真实账号、密码、Token；报告与用例不写入凭据。
- **调用日志**：`AICallLogger` 记录 callId/序号/供应商/模型/阶段/耗时/状态/字符数/token 计数到内存与可选 JSONL，不记录 Prompt 原文或敏感内容；`state.stats.aiCalls` 累计任务级 AI 调用次数。

## 6. 知识库（`knowledge/`）

所有规则以版本化 JSON/Markdown 存放并通过 `loadKnowledge()`（`src/knowledge/index.ts`）读取，不写死在 System Prompt：

| 文件 | 内容 |
| --- | --- |
| `test-patterns/dimensions.json` | 9 个测试维度、标签、是否必需、优先级、P-CYCLE/R-CYCLE/D-CYCLE |
| `test-patterns/tester-bak-methodology.md` | 从 tester-bak 迁移的方法论（参考规则） |
| `page-patterns/page-types.json` | 11 种页面原型与 URL/标签/动作/能力判定规则 |
| `security-rules/security-triggers.json` | 6 类安全能力（auth/permission/upload/download/input/data_operation）触发规则 |
| `boundary-rules/boundary-rules.json` | 边界值规则 |
| `quality-rules/defect-classification.json` | 缺陷分类、失败分类→缺陷/自动化映射、严重度映射、断言强度（business/structural）、缺陷分类矩阵（HTTP 状态/诊断/维度）、证据完整性要求、写/删缺口风险与数据清理提示、独立复核规则 |
| `workflow-rules/coverage-gate.json` | 默认预算、设计门禁规则、写/删除/主操作/风险关键词 |

DSL 能力摘要单一事实源：`src/knowledge/dsl-capabilities.ts`（`CURRENT_DSL_VERSION` / `CURRENT_DSL_LABEL` / 断言类型 / 不支持能力清单），Prompt 与确定性兜底文案引用 `CURRENT_DSL_LABEL`，升级 DSL 版本时优先修改此处。

## 7. 与现有能力的复用关系

| 复用模块 | 在 P7 中的用途 |
| --- | --- |
| `src/core/runner.ts`、`src/core/schema.ts` | A4 执行用例：`validateTestCase`、`evaluateCasePreconditions`、`runCase`；不新增执行器 |
| `src/ego/` | 唯一浏览器执行引擎（`EgoLiveRuntime` / `EgoLivePage`），由 orchestrator 注入，Agent 不自行启动浏览器 |
| `src/explorer/` | A2 页面探索 `exploreSite()` 与 `FeatureMap` |
| `src/judgment/` | 失败诊断分类作为 A5 缺陷/自动化问题判定输入 |
| `src/coverage/` | 覆盖缺口口径参考；P7 覆盖统计在 A6 中重新定义六指标 |
| `src/events/`、`src/evidence/`、`src/storage/` | Runner 执行过程中的事件、证据采集与 `FileResultStore` 落盘 |
| `src/policies/risk-policy.ts` | A4 与审批环节沿用同一 Risk Policy；审批不能绕过 `allowCaution/allowDestructive` |
| `src/reporting/` | A6 复用 `initReportRound()` 生成 tester-bak 兼容报告工作区与模板 |
| `src/cli/` | 新增 `test-ai` 子命令（`src/cli/test-ai-command.ts`） |

## 8. 安全边界

- 仅在授权范围内测试；生产环境默认禁止破坏性和攻击性测试；`caution/destructive` 需显式 opt-in 与审批 ID，审批不能绕过项目级风险开关。
- 上传安全测试使用无害夹具；XSS/注入使用无害探测；越权使用专用 A/B 测试账号与自有数据（`uploadFixturePaths` 仅声明夹具文件）。
- 真实账号密码/Token 不进入 Prompt、用例、workflow-state 或报告；任务只持久化非敏感输入（`sanitizeInputs`）。
- 未执行用例不算通过；未自动执行的安全场景、DSL 能力缺口、证据不足均在质量门禁/报告/未执行清单中如实披露。
- 已执行过的危险操作通过 `caseId + caseVersion + environmentFingerprint` 复用，不在恢复/审批后自动重复执行；用例内容变化或执行环境变化时旧审批与旧结果不再适用，必须重新审批。
