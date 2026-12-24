# P7 验收对照与验证记录

本文件对应 AutoQA P7 任务书 §12：把每个验收项映射到**可运行的测试文件与用例名**或**实际执行记录**，并明确尚未执行的部分（不伪造、不把未执行算通过）。

> 范围声明：本文件记录的是**离线/本地 fixture + 本机真实 Ego 冒烟**的验证结果。真实授权测试环境的 12 步端到端验收（§12.3）**尚未执行**，原因见 §4；`artifacts/`、`reports/` 为 `.gitignore` 忽略目录，测试产物与测试环境信息不入库。

## 1. 单元 / 集成测试总览

| 测试文件 | 覆盖对象 | 用例数 | 结果 |
| --- | --- | --- | --- |
| `tests/p7-ai.test.ts` | AI Provider 接入层：结构化输出修复/重试、超时不伪造、Schema 拒绝、降级、取消、预算、OpenAI 兼容协议、机密保护、环境变量配置 | 15 | 15/15 通过 |
| `tests/p7-agents-design.test.ts` | A1 需求分析、A2 页面探索、A3 测试设计（规则引擎、场景/用例生成、设计门禁、补测路由、预算截断、AI 建议合并且仅作补充、删除类功能不伪造输入场景、权限模板不重复进入安全维度、退出登录菜单不误判 AUTH、多输入框正确匹配关键词输入） | 15 | 15/15 通过 |
| `tests/p7-agents-execution.test.ts` | A4 测试执行（真实 Runner 调用链、风险阻断/审批、dryRun、失败诊断、`caseId + caseVersion` 内容哈希复用、变更风险用例重新审批、历史无 `caseVersion` 不复用）、A5 质量判断（独立复核、缺陷分类、自动化故障、覆盖缺口、补测计划）、A6 测试报告（六指标、报告工作区、未执行不算通过、高严重度阻断发布） | 14 | 14/14 通过 |
| `tests/p7-orchestrator.test.ts` | Orchestrator 端到端：六阶段完整流程、审批、分阶段、设计门禁重评、失败重试与恢复、NEEDS_INPUT、补测闭环与预算耗尽、用例/时长预算、项目隔离/并发锁/取消、AI 建议与降级/调用预算 | 10 | 10/10 通过 |
| **P7 合计** | | **54** | **54/54 通过** |
| `tests/p7.1-environment-fingerprint.test.ts` | P7.1 阶段 2：环境指纹归一化/确定性、A4 同环境复用回归、跨 environment/跨 baseUrl 不复用、旧摘要/旧记录缺指纹不复用、跨环境风险用例重新审批、Orchestrator 环境输入不一致 warning 且不覆盖持久化输入并禁止复用 | 4 | 4/4 通过 |
| `tests/p7.1-control-confidence.test.ts` | P7.1 阶段 3：控件匹配置信度（精确/包含/Token/短标签降级/歧义/无匹配不回退首个输入框）、破坏性按钮排除与通用按钮唯一回退、文本锚点低置信度标记、A3 低置信度不生成依赖控件用例并披露、标准夹具无回归 | 5 | 5/5 通过 |
| `tests/p7.1-dsl-v0.4.test.ts` | P7.1 阶段 4：DSL v0.4 Schema 与 v0.3 兼容路由、非法断言拒绝（正则/属性/目标/网络/响应字段）、`attribute`/`form-value`/regex 断言单元、`network-status`/`response-field` 事件上下文断言、Runner 集成（真实事件上下文、脱敏、响应体不落盘、caseVersion 变化、动作失败优先）、A3 生成 v0.4 用例与 `onlyStructuralAssertions` 标记 | 9 | 9/9 通过 |
| `tests/p7.1-a5-quality.test.ts` | P7.1 阶段 5/6：A5 断言强度（仅结构断言 → `unverified_business`、P0/P1 阻断/P2 披露、UX 结构断言允许、补测路由保留原始维度、`requiresBusinessAssertion`/风险与清理提示）、业务断言通过、证据审查（缺类型/缺文件/计数不一致）、缺陷分类矩阵（401/403、404、5xx、网络失败、console/page 错误）、设计缺口/覆盖矩阵/环境指纹披露、A6 报告不计未验证业务通过、执行缺口已映射请求后补测去重不重复请求 | 6 | 6/6 通过 |
| **P7.1 阶段 2–6 小计** | | **24** | **24/24 通过** |
| 全量回归 `npm test` | 原有 149 项 + P7 54 项 + P7.1 阶段 2–6 24 项 | **227** | **227/227 通过** |

运行方式：

```bash
npm run typecheck
npm test
```

## 2. 单 Agent 验收（§12.1：每个 Agent 8 项）

对照项：① 输入合法性 ② 输出 Schema ③ 非法模型输出 ④ AI 超时 ⑤ AI 不可用 ⑥ 缺失信息 ⑦ 任务取消 ⑧ 项目隔离。

> 说明：**A4 不调用 AI**（执行阶段全确定性），因此 ③④⑤ 对 A4 为“不适用（设计上不调用 AI）”，由 `TEST_EXECUTION_SYSTEM_PROMPT` 与实现约束保证；其余 Agent 的 AI 降级由 `p7-ai.test.ts` + 各 Agent 测试覆盖。

| 验收项 | A1 需求分析 | A2 页面探索 | A3 测试设计 | A4 测试执行 | A5 质量判断 | A6 测试报告 |
| --- | --- | --- | --- | --- | --- | --- |
| ① 输入合法性 | `A1 agent produces schema-valid requirement-analysis.json and reports missing input as needs_input`；`A1 parses markdown requirements…` | `A2 rejects project mismatch, missing inputs and missing runtime`；`A2 builds schema-valid page exploration…` | `A3 generates schema-valid scenarios and executable DSL cases with a passing design gate` | `A4 dryRun validates without browser, blocks invalid DSL/project cases, and isolates projects` | `A5 detects silently unexecuted cases, keeps AI narrative advisory, and enforces project isolation/cancellation`（项目不一致） | `A6 keeps AI narrative advisory, isolates projects and respects cancellation`（项目不一致） |
| ② 输出 Schema | 同上（`schema-valid requirement-analysis.json`） | 同上（`schema-valid page exploration`） | 同上（schemas + 每条用例 `validateTestCase` 通过） | `A4 executes validated DSL cases through the existing runner…`（`execution-summary.json`，记录 `caseVersion`） | `A5 independently reviews real execution results…`（`quality-assessment.json`） | `A6 produces traceable JSON/Markdown/HTML reports…` |
| ③ 非法模型输出 | `A1 degrades when AI is unavailable and merges valid AI requirement suggestions only as additions` | `A2 uses AI page-type suggestions only for UNKNOWN pages and degrades on AI failure` | `A3 merges AI advisory suggestions, degrades on AI timeout/invalid output, and isolates projects` | 不适用（A4 不调用 AI） | `A5 detects silently unexecuted cases, keeps AI narrative advisory…` + `p7-ai.test.ts`（Schema 不符拒绝） | `A6 keeps AI narrative advisory, isolates projects and respects cancellation` + `p7-ai.test.ts` |
| ④ AI 超时 | `p7-ai.test.ts`：`AIAssist returns unavailable with TIMEOUT on AI timeout without throwing`、`OpenAICompatibleProvider reports TIMEOUT and CANCELLED without fabricating output` | 同左（`AIAssist` 统一降级），见 `A2 uses AI page-type suggestions…` | `A3 merges AI advisory suggestions, degrades on AI timeout/invalid output…` | 不适用 | 同 `p7-ai.test.ts` 超时降级 + A5 测试 | 同 `p7-ai.test.ts` 超时降级 + A6 测试 |
| ⑤ AI 不可用 | `A1 degrades when AI is unavailable…` | `A2 uses AI page-type suggestions only for UNKNOWN pages and degrades on AI failure` | `A3 merges AI advisory suggestions, degrades on AI timeout/invalid output…` | 不适用（确定性执行） | `p7-ai.test.ts` `AIAssist degrades gracefully when AI is unavailable…` + A5 测试 | `p7-ai.test.ts` + A6 测试 + `P7 orchestrator keeps AI advisory, degrades when AI is unavailable…` |
| ⑥ 缺失信息 | `A1 agent produces… reports missing input as needs_input`；`.docx/.pdf` 不伪造解析（warnings/unknowns） | `A2 rejects project mismatch, missing inputs and missing runtime` | `A3 design gate blocks missing scenarios/exclusions, missing cases, missing assertions and missing reasons` | `A4 dryRun validates… blocks invalid DSL/project cases` | `A5 detects silently unexecuted cases…`（覆盖缺口）+ `retest-request` | `A6 keeps AI narrative advisory…` + 缺输入文件→`needs_input`（`A6` 中缺 `execution-summary.json` 路径） |
| ⑦ 任务取消 | `A1 respects task cancellation` | 由 `BaseAgent` 统一检查 `AbortSignal`（未单独断言，见 `src/agents/base/agent.ts`） | `A3 merges AI advisory suggestions…`（取消） | `A4 dryRun validates without browser…`（取消分支 `exec-cancelled`） | `A5 detects silently unexecuted cases…`（`quality-cancelled`） | `A6 keeps AI narrative advisory…`（`report-cancelled`） |
| ⑧ 项目隔离 | `A1` 测试中的 `projectId` 不一致→`needs_input` | `A2 rejects project mismatch…` | `A3 merges AI advisory suggestions, degrades… and isolates projects` | `A4 dryRun validates… and isolates projects` | `A5 detects silently unexecuted cases… and enforces project isolation/cancellation` | `A6 keeps AI narrative advisory, isolates projects…` |

补充：`p7-ai.test.ts` 另有 `generateStructured repairs invalid JSON and returns validated data`、`generateStructured refuses to fabricate success when repair attempts are exhausted`、`generateStructured rejects schema-invalid model output after limited repairs`、`AIAssist respects maxCalls budget and skips when no provider is configured`、`OpenAICompatibleProvider refuses prompts containing configured secrets`、`OpenAICompatibleProvider retries 429/5xx but not 4xx`、`createAIProviderFromEnv supports none/mock/openai-compatible and validates configuration`，共同覆盖 AI 接入层的通用 8 项要求。

## 3. 协作验收（§12.2）

| 验收项 | 测试用例（`tests/p7-orchestrator.test.ts`） | 断言要点 |
| --- | --- | --- |
| 六个 Agent 按顺序协作 | `P7 orchestrator runs the six-agent workflow to completion with approval gating, persistence and report workspace` | 7 个阶段状态依次 `completed`，事件包含 `task:created/task:started/stage:started/stage:finished/stage:advanced/task:waiting_approval/task:approved/task:completed` |
| 阶段结果持久化 | 同上；`P7 orchestrator supports staged execution, enforces stage order, and bounds maxStages` | `workflow-state.json`、`events.jsonl`、`agent-tasks/`、`agent-results/`、`round-1/*` 产物存在；重复 `runTask` 幂等；分阶段 `maxStages` 生效 |
| 阶段失败精确恢复 | `P7 orchestrator retries failed stages up to maxStageRetries and recovers from FAILED`；`P7 orchestrator re-evaluates the design gate, blocks before execution, and resumes precisely after fixing input`；`P7 orchestrator reports NEEDS_INPUT for missing requirement input, resumes after restore, and never duplicates a task` | 失败阶段重试 `attempts=2` 后 `FAILED`；`BLOCKED` 时 `stats.blockedAt.stage=DESIGN_GATE` 且不进入 `TEST_EXECUTION`；修复后 `resumeTask` 仅重跑未完成阶段（`attempts` 重置为 1）；`NEEDS_INPUT` 恢复后 `COMPLETED`；重复 `createTask` 返回 `resumed:true` 同一目录 |
| 补测请求正确路由 | `P7 orchestrator runs a retest loop back to TEST_DESIGN while preserving scenario/case ids` | 删除 `FEAT-001` 的 `business_logic` 场景后 A5 生成 `RETEST-002`，`retestRounds=1`，进入 `round-2/test-design`，新场景 `source:"retest"`，原有 `SC-001/SC-018/TC-FEAT-001-01` 保留，事件 `retest:requested`/`retest:started`，报告 `counts.retestRounds=1` |
| 补测次数受限 | `P7 orchestrator stops retesting when the retest budget is exhausted and keeps remaining gaps in the report` | `maxRetestRounds:0` 时不产生 `round-2`，质量门禁/报告保留可补测缺口与预算耗尽说明（含 `maxRounds=0`/补测轮次已用尽） |
| 最终报告使用真实数据 | 上述各测试的 A6 断言 + `A6 produces traceable JSON/Markdown/HTML reports…` | `test-report.json` 的 `metrics.counts` 与真实执行记录一致；未执行用例不计入通过；报告工作区 `meta.json/05-测试交付报告.md/04-缺陷清单.md/测试报告.html` 与 `reports/{project}/…` 生成 |
| 预算控制 | `P7 orchestrator enforces maxCasesPerTask and maxTotalRunMs budgets`；`P7 orchestrator keeps AI advisory, degrades when AI is unavailable, and enforces maxAICalls` | `maxCasesPerTask:2` 截断并披露；`maxTotalRunMs:0` → `FAILED` 且 `stats.remainingStages` 保留 7 阶段与事件 `budget:exceeded`；`maxAICalls:1` 只调用一次、流程仍 `COMPLETED`、告警含预算；`maxRetestRounds`/`maxStageRetries` 见上 |
| 补充用例内容变化场景 | `A4 reuses only unchanged case content (caseVersion) and requires re-approval for changed risky cases`、`A4 never reuses legacy summaries whose records have no caseVersion` | 同内容跨轮复用不启动浏览器；安全用例步骤变化后重新执行；caution 用例步骤变化后旧结果不复用、旧审批不作数并进入 `requiresApproval`，仅 `approvedAt` 晚于本次审批请求的新审批可执行；缺少 `caseVersion` 的历史记录不复用 |
| 补充 A3 设计质量 | `A3 does not fabricate input scenarios for delete features and does not duplicate permission templates into security` | 删除类功能不再借用共享输入/按钮伪造异常/边界场景（记录为排除原因）；权限模板只出现在 permission 维度，security 维度保留 XSS/注入/重复提交等自身模板 |
| 补充数据隔离与并发 | `P7 orchestrator isolates projects, handles ambiguous/missing tasks, and rejects concurrent runs of the same task` | 同 `taskId` 跨项目目录隔离；`getStatus` 跨项目返回 `TASK_AMBIGUOUS`、不存在返回 `TASK_NOT_FOUND`；并发 `runTask` 返回 `TASK_BUSY`；`cancelTask` → `CANCELLED` 且不产生 `round-1`；`AbortSignal` 预取消 → `CANCELLED` + `task:cancelled` |
| 补充 A2/A3 页面原型与输入匹配 | `A2 does not classify pages with a logout menu as AUTH, and A3 selects the matching keyword input` | 含“退出登录”菜单的普通页面不再被误判为 `AUTH`（分类为 `FORM`），功能场景可自动生成；多输入框页面选中 `css:input#kw` 而非无关的 `textarea#note`，按钮选中 `css:button#search` |
| AI 仅建议、确定性结论不变 | `P7 orchestrator keeps AI advisory, degrades when AI is unavailable, and enforces maxAICalls` | 启用 AI 与 baseline 的 `report.metrics.counts`/质量门禁/缺陷/补测判定深等；AI 叙述仅出现在可读摘要字段；`alwaysFails("UNAVAILABLE")` 全部阶段仍 `completed`、统计与 baseline 相同、无 AI 叙述 |

## 4. 真实项目验收（§12.3，**尚未执行**）

任务书要求的真实项目验收为：在**已授权测试环境**中，选择包含「用户管理 / 列表查询 / 新增编辑 / 删除 / 角色权限 / 文件上传或下载」的模块，预置人工核对功能清单与可控缺陷，执行 12 步流程（需求分析 → 页面探索 → 测试设计 → 设计门禁 → 执行 → 质量判断 → 补测 → 报告 → 人工核对等），并核对最终指标。

**当前状态**：未执行。原因：
1. 该验收需要用户提供**授权测试环境**与项目资料（需求文档、预置功能清单、可控缺陷说明、测试账号），本会话中未收到这些资料；
2. 明确约束：不使用生产环境测试；不把真实测试环境地址、账号、测试产物写入仓库。

**已完成的本地等价验证**（作为真实环境验收前的可运行证据）：

| 验证 | 命令 | 结果 |
| --- | --- | --- |
| 离线全流程冒烟（内存 Ego 替身 + 本地 fixture） | `npm run smoke:p7` | `run#1 WAITING_APPROVAL`（需审批 `TC-FEAT-001-01, TC-FEAT-001-04`）→ `run#2 COMPLETED`，7 阶段全部 `completed(1)`，报告写入 `artifacts/p7-smoke/workspace/.../round-1/test-report` 与 `artifacts/p7-smoke/reports/任务管理-P7冒烟` |
| 真实 Ego 全流程冒烟（本机 ego-browser 0.6.5.39 + 本地 fixture，非生产） | `npm run smoke:p7-live` | `COMPLETED`，7 阶段 `completed(1)`；页面探索 `{discoveredPages:5, exploredPages:4, unexploredPages:1}`（未探索 `/logout:UNKNOWN` 有原因记录；`/index.html:UPLOAD`，不再因“退出登录”菜单误判为 AUTH）；用例 4 条 `TC-FEAT-001-01~04`（功能/异常/边界/UX），执行 `counts {total:4,passed:4,failed:0,blocked:0,skipped:0,executed:4,reused:0}`（每条证据 2、断言 1；功能用例步骤为 `goto:/index.html → fill:css:input#kw:nth-of-type(1) → click:css:button#search`）；报告 `counts {requirements:1,features:1,scenarios:12,exclusions:2,automatableScenarios:4,cases:4,executed:4,passed:4,failed:0,blocked:0,skipped:0,reused:0,defects:0,severeDefects:0,automationIssues:0,coverageGaps:0,unexecuted:8,retestRounds:0}`；`testExecutionCoverage {totalCases:4, executedCases:4, rate:1}`；发布建议「有条件发布（需修复中低缺陷并披露残余风险）」（因 8 条未自动执行项如实披露） |
| P7.1 本地可控站点端到端验收（本机 ego-browser 0.6.5.39 + 真实 `EgoLiveRuntime` + Orchestrator，非生产） | `npm run smoke:p71` | `COMPLETED`，`retestRounds=1`；7 阶段 `completed`；6 功能 / 8 页 8/8 探索；设计门禁通过（72 场景、16 排除、15 条 DSL v0.4 用例、9 维度覆盖率 100%）；首轮 `WAITING_APPROVAL`（`TC-FEAT-001-01, TC-FEAT-001-04`）→ 审批后执行完成（15 条：13 passed / 2 failed，每用例 2 份真实证据）；A5 识别预置缺陷 4/4（自动断言：持久化缺失 → `DEF-004 [DATA]`、超长截断 → `DEF-003 [FUNC]`；真实 Ego/接口探测：越权 200 → 确认、未转义 HTML → 确认），披露 `unverified_business=1` 与 7 类 `CAP-*`；补测 `RETEST-002` → 第 2 轮重评后去重不重复请求 → 报告；报告计数 `passed 12 = 13 − 1`、`failed 2`、`unexecuted 57`，发布建议「不建议发布」；数据清理 `cleaned=true`；详见 [docs/p7.1-real-acceptance.md](p7.1-real-acceptance.md) |
| AI 接入层演示 | `npm run example:ai-provider` | 非法 JSON 第 2 次修复成功；自定义 Provider 正常；`AIAssist` 状态 `used,budget`；`AUTOQA_AI_PROVIDER=none` 不启用；缺 API Key 报 `NOT_CONFIGURED`；调用日志写入 `artifacts/ai-provider-demo/ai-calls.jsonl`（不含 Prompt 原文/密钥） |
| CLI 全子命令手测（`autoqa test-ai`） | `init / run / approve --all --continue / status --json / report / status --task missing-task / stage TEST_REPORT` | `init` exit 0（`CREATED`，7 阶段 `pending`）；`run` exit 3（`WAITING_APPROVAL`，`requires: ["TC-FEAT-001-01","TC-FEAT-001-04"]`）；`approve --all --continue` exit 0 → `COMPLETED`；`status --json` exit 0；`report` exit 0 列出 6 个报告文件（`test-report.json/.md/.html`、`defects.md`、`coverage-analysis.json`、`unexecuted.json`）及报告工作区目录（`自动化脚本/ 证据/ 01~06 md meta.json test-report.json 测试报告.html`）；未知任务 `[TASK_NOT_FOUND]` exit 1；已完成任务再执行单阶段 `[STAGE_ORDER]` exit 1；未知参数 exit 1 |

## 5. 最终指标对照（§12.4）

| 最终指标 | 状态 | 证据 |
| --- | --- | --- |
| 需求识别逐项核对 | 已实现并有测试 | A1 解析模块/功能/规则/角色/流程/风险/来源行号 + `unknowns`；`p7-agents-design.test.ts` A1 两项测试 |
| 页面探索有记录 | 已实现并有测试/真实 Ego 冒烟 | A2 `page-exploration.json`、未探索页面原因；`smoke:p7-live` 4/5 页探索、1 页 `unexplored` 有原因 |
| 测试设计各维度有场景或排除 | 已实现并有测试 | A3 9 维度 + 排除原因 + 设计门禁；`A3 design gate blocks missing scenarios/exclusions…` |
| 用例 100% DSL 校验通过 | 已实现并有测试 | A3 每条用例调用 `validateTestCase`；`A3 generates schema-valid scenarios and executable DSL cases…` |
| 执行可追踪 | 已实现并有测试/真实 Ego 冒烟 | `execution-summary.json` + `runs/<runId>/result.json` + 证据 + `agent-results`；`smoke:p7-live` 3 条用例 `ev=2, assert=1` |
| 关键结论有证据 | 已实现并有测试 | A5 独立复核要求断言与证据；`A5 does not trust passed blindly…`、`A5 classifies automation failures as automation issues… and blocks missing evidence` |
| 能识别预置缺陷 | 已实现并有本地真实 Ego 验收（4/4）；真实授权环境预置缺陷待验证 | `A5 turns assertion failures into confirmed product defects, fails the gate and references evidence`；`A6 reports… high-severity defects block release`；`smoke:p71` 自动断言捕获持久化（DATA）与超长截断（FUNC），真实 Ego/接口探测确认权限越权与内容未转义 |
| 能发现预置覆盖缺口 | 已实现并有测试 | A3 `design-gaps.json` + A5 `coverageGaps` + 补测闭环测试；`smoke:p7-live` 15 条未自动执行项如实披露；`smoke:p71` 覆盖缺口 1 项 + 7 类 DSL 能力缺口披露 |
| 至少完成一次完整补测闭环 | 已实现并有离线集成测试与本地真实 Ego 验收 | `P7 orchestrator runs a retest loop back to TEST_DESIGN while preserving scenario/case ids`；`smoke:p71` `retestRounds=1`（`RETEST-002` → 第 2 轮重评 → 去重收敛 → 报告） |
| 报告与执行记录一致 | 已实现并有测试 | `A6 produces traceable…`；`P7 orchestrator keeps AI advisory…`（AI 开启/关闭统计深等）；`smoke:p71` 报告 `passed 12 = 执行 13 − 未验证 1`、`failed 2`、`unverifiedBusiness 1` |
| 真实项目 12 步验收 | **未执行**（本地可控站点 + 真实 Ego 验收已完成，见 `docs/p7.1-real-acceptance.md`） | 需用户授权测试环境与预置缺陷资料（见 §4） |

## 6. 已知限制与未完成项

1. **真实授权测试环境 12 步验收未执行**：需用户提供测试环境地址、需求文档、预置功能清单/可控缺陷、专用测试账号（建议只提供 B 类测试账号与无害数据），并确认该环境为测试环境、非生产环境。
2. **AI 真实供应商联调未做**：仅通过 `MockAIProvider`、脚本化 Provider 与本地 HTTP 模拟服务器验证协议、重试、超时、降级与预算；未使用真实云端 API Key 发起调用（符合“Key 只从环境变量读取、不写入仓库”的要求）。若需联调，请在本地设置环境变量后通过 `autoqa test-ai` 验证。
3. **DSL 扩展**：P7.1 阶段 4 已实施 DSL v0.4（`schemas/test-case.v0.4.schema.json`，兼容 v0.3）：新增 `attribute`、`form-value`、`network-status`、`response-field` 断言与 `text/url` 的 `regex` 模式，`schemas/test-case.schema.json`（v0.3）保持不变；仍缺 G6 数据层按主键再读、G8 JSON Schema 断言、G9 Fixture、G10 清理钩子、G11 多账号上下文等（详见 `docs/p7-dsl-gaps.md` §6），相关场景继续按 `CAP-*` 披露为不可自动执行。
4. **A2 任务取消未单独测试**：由 `BaseAgent` 统一状态映射保证，A1/A3/A4/A5/A6 与 Orchestrator 均有取消测试。
5. **A5 对 P0/P1 被审批阻断场景的处理**：作为 `automationIssues`/`blockers`/`disclosures` 记录，不伪造产品缺陷，也不计为通过。
6. **测试产物与真实环境信息**：`artifacts/`、`reports/` 已被 `.gitignore` 忽略；`workflow-state.json` 不写入 `env`/凭据；报告与用例不回写敏感值。
7. **A3 自动用例断言强度**：P7.1 阶段 4 的 DSL v0.4 已为自动用例补充 `form-value`（输入回填/清空/保留）等业务结果断言，P-CYCLE 用例保留写入后文本再读；P7.1 阶段 5 的 A5 进一步将仅含结构断言（`visible`/`not-visible`/`count`）通过的非 UX 用例判为 `unverified_business`（P0/P1 阻断、其他披露、不计入 A6 通过数与通过率，并生成可补测缺口请求业务断言）。自动用例仍不能替代真实项目的人工业务核对。
8. **A1 需求文档格式**：当前确定性解析支持 `.md/.markdown/.txt/.json`；`.docx/.doc/.pdf` 不做伪造解析，只产生 warnings/unknowns（已在 A1 中显式披露）。

## 7. P7 评审问题复核记录

针对 P7 提交后的代码评审意见，本轮完成了逐项复核与可修复缺陷的处理（均未增加新功能、未改动 DSL v0.3）：

| 评审关注点 | 复核结论 | 处理与证据 |
| --- | --- | --- |
| A4 跨轮按 `caseId` 复用未校验用例内容变化 | **确认为真实缺陷**：注释声称含步骤哈希，实际仅按 `caseId` 复用 | 已修复：执行记录写入 `caseVersion = computeCaseVersion(testCase)`，复用要求 `caseId + caseVersion` 一致；安全用例内容变更后重新执行；caution/destructive 用例内容变更后旧结果与旧审批均失效，必须重新审批（仅接受 `approvedAt` 晚于本次重新审批请求的审批）；缺少 `caseVersion` 的历史记录不复用。测试：`A4 reuses only unchanged case content…`、`A4 never reuses legacy summaries…` |
| A3 生成模板化/噪声场景 | **部分确认**：删除类功能借用同页共享输入/按钮生成“空输入/超长输入”伪场景；权限模板被同时复制进 security 维度 | 已修复：删除类功能异常/边界改为诚实排除原因；security 维度跳过 permission 模板并保留 XSS/注入/重复提交等自身模板。测试：`A3 does not fabricate input scenarios…` |
| A2/A3 页面原型与控件匹配 | **确认为真实缺陷**：含“退出登录”菜单的页面被 `AUTH` 的“登录”子串误判，导致功能用例无法生成；多输入框页面回退到首个无关输入框 | 已修复：页面原型分类忽略退出/注销类标签；输入/按钮匹配使用功能名称+规则+流程文本，选中关键词输入框与搜索按钮。真实 Ego 冒烟功能用例由“被排除”变为可执行并通过（4/4） |
| A3 自动用例断言强度 | **确认存在局限**：`functional/exception/boundary` 用例当前只能断言页面文本/控件可见性，无法证明业务结果正确 | 已在 `docs/p7-dsl-gaps.md` 记录为属性值/表单值/网络/响应体断言缺口，并写入已知限制；P-CYCLE 用例提供写入后文本再读断言；需真实项目人工核对，不得仅凭 `passed` 判定业务通过 |
| A1 PDF/DOCX 解析 | **确认为已知限制**：当前只解析 md/txt/json，PDF/DOCX 不伪造结果 | 已在 A1 行为与文档中披露，待后续版本引入解析器后扩展 |
| A2 复杂弹窗/动态 Tab/深层流程 | **需真实项目验证**：当前复用既有 Explorer，本地 fixture 无法覆盖 | 待用户提供授权测试环境后执行 §12.3 的 12 步验收 |
| A5 真实缺陷识别质量 | 离线 fixture 已覆盖断言失败→产品缺陷、自动化故障不计缺陷、未执行/证据不足阻断；真实缺陷样本待验证 | 待授权测试环境注入预置缺陷后验证 |
| AI 真实模型效果 | 仅 Mock/脚本化 Provider 与本地 HTTP 模拟验证协议、修复重试、超时、降级与预算 | 待本地配置真实 API Key 后联调 |

## 8. P7.1 质量加固阶段验证记录

对应实施计划：`docs/p7.1-implementation-plan.md`；代码审查：`docs/p7.1-code-audit.md`。

### 阶段 2：A4 执行环境指纹

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | **207/207 通过**（原 149 + P7 54 + P7.1 阶段 2 新增 4） |
| 真实 Ego 冒烟 `npm run smoke:p7-live`（ego-browser 0.6.5.39） | 7 阶段全部 `completed(1)`；4/4 用例 passed；`execution-summary.json` 写入 `environmentFingerprint` 与 `environmentMetadata {environment:"test", baseUrl:"http://127.0.0.1:<本地端口>", runtimeName:"ego", runtimeVersion:"0.6.5.39"}`，所有记录携带同一指纹；`warnings: []` |
| 复用规则 | 复用要求 `caseId + caseVersion + environmentFingerprint` 同时一致（摘要级与记录级均校验）；跨 `environment` 或跨 `baseUrl` 不复用；缺少指纹的历史摘要/记录不复用；caution/destructive 跨环境或内容变化后必须重新审批 |
| 恢复已有任务的环境输入不一致 | `createTask` 返回 `warnings`，写入 `state.stats.inputWarnings`、`state.stats.environmentMismatch` 与事件 `task:warning`，不覆盖持久化输入；此后 `TEST_EXECUTION` 以 `disableReuse` 禁止复用历史结果 |
| 兼容性 | 不修改 `schemas/test-case.schema.json`（DSL v0.3）与历史 `result.json` 结构；旧摘要缺少指纹时安全降级为“不复用、重新执行/重新审批” |

### 阶段 3：A3 控件匹配置信度

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | **212/212 通过**（原 149 + P7 54 + P7.1 9） |
| 真实 Ego 冒烟 `npm run smoke:p7-live`（ego-browser 0.6.5.39） | 7 阶段全部 `completed(1)`；4/4 用例 passed；功能/异常/边界用例仍选中 `input#kw` 与 `button#search`（`goto → fill(css:input#kw) → click(css:button#search)` 等），ux 用例保持可见性检查；`warnings: []`，门禁披露未新增低置信度项 |
| 匹配规则 | 阈值来自 `knowledge/workflow-rules/coverage-gate.json` 的 `controlMatching`（high 0.8 / medium 0.5 / ambiguityGap 0.1 / allowGenericButtonFallback true）；标签完全一致 1.0、包含 0.85、Token 重叠 `min(0.8, shared/min(labelTokens, featureTokens))`、单字标签降级；破坏性按钮永不选中；通用提交按钮仅在唯一候选且功能文本无删除/退出语义时回退为 `medium` |
| 低置信度行为 | `matchInput` 不回退 `inputs[0]`；歧义/低于阈值/无匹配时 `element` 为空；依赖该控件的场景 `automatable: false` + `unsupportedReason`，或无场景时写入排除原因；低置信度信息进入 A3 `warnings` 与设计门禁 `disclosures` |
| 兼容性 | `labelScore` 与 `matchFeatureToPage` 语义不变；旧函数 `findInput/findPrimaryButton/textAnchor` 保留为兼容封装（不再回退首个输入框）；DSL v0.3 未改动 |

### 阶段 4：DSL v0.4 业务结果断言

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | **221/221 通过**（原 149 + P7 54 + P7.1 阶段 2–4 18） |
| 新增断言能力 | `text`/`url` 增加 `regex`；新增 `attribute`、`form-value`、`network-status`、`response-field`（`equals/contains/regex/exists/type`，受限 JSON path）共 9 类断言，每类独立子 schema `additionalProperties: false` |
| Schema 兼容 | `schemas/test-case.schema.json`（v0.3）未改动；`dslVersion: "0.3"` 与未声明版本的 v0.3 用例行为及错误消息不变；无 `dslVersion` 但含新断言类型时路由到 v0.4 并报缺少 `dslVersion`；未知版本被明确拒绝 |
| 语义校验 | 正则 ≤ 200 字符且校验期编译；`statusRange.min <= max`；`stepId` 必须存在；`attribute` 禁止 `on*` 与原型链属性名；`attribute`/`form-value` 仅允许 CSS 目标；`response-field` 的 `mode: type` 必填 `valueType`、其他模式必填 `expected`（`contains/regex` 需字符串） |
| 断言求值 | `attribute`/`form-value` 通过固定自包含 `page.evaluate` 函数读取（不接收用户脚本）；`network-status` 读取本次运行 `network.response` 事件并区分无事件/无匹配/状态不符/`monitor=false`；`response-field` 读取本次 CDP 捕获的响应体并区分无响应体/非 JSON/字段缺失 |
| 响应体捕获与脱敏 | Runner 在断言前 `collect()` + `captureResponseBodies()`；仅 XHR/Fetch/JSON，上限 50 个/65,536 字符；`redactUnknown` 脱敏；持久化前 `stripResponseBodies()` 剥离，`result.json`/`events.json` 不含 `responseBody` |
| Runner 集成 | 新断言在 `runCase` 中通过/失败并写入 `AssertionResult`（脱敏后 actual/expected）；`TestResult.dslVersion` 记录；动作失败仍优先于断言（断言不执行）；`caseVersion` 纳入 `dslVersion` 与断言内容 |
| A3 生成 | 新用例 `dslVersion: "0.4"`；写入类/空提交/超长输入用例生成 `form-value` 断言，P-CYCLE 保留文本再读，UX 保留 `visible`；非 UX 且仅含结构断言的用例带 `onlyStructuralAssertions` 标签；设计门禁与 `CAP-*` 文案按 v0.4 现状更新 |
| 真实 Ego 探针（ego-browser 0.6.5.39） | `page.evaluate` 自包含函数读取属性与表单值可用；`Network.getResponseBody` 可读取 XHR/Fetch 响应体（重复读取仍返回同一响应体）→ `response-field` 纳入 v0.4 正式交付 |
| 真实 Ego 冒烟 `npm run smoke:p7-live`（ego-browser 0.6.5.39） | 7 阶段全部 `completed(1)`；4/4 用例 passed（`TC-FEAT-001-01` 文本断言；`TC-FEAT-001-02` 空提交表单值断言+文本；`TC-FEAT-001-03` 超长输入表单值断言+文本；`TC-FEAT-001-04` 可见性断言）；`result.json` 中无 `responseBody` 字段；`environmentFingerprint` 按本次 `baseUrl` 端口重新计算并在全部记录一致；`warnings: []` |
| 兼容性 | 不修改历史测试结果与 v0.3 用例/报告；临时探针未入库；`dist/`、`artifacts/`、`reports/` 均被 `.gitignore` 忽略 |

### 阶段 5：A5 缺陷分类、证据审查、漏测识别与补测建议

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | **226/226 通过**（原 149 + P7 54 + P7.1 阶段 2–5 23） |
| 断言强度 | `knowledge/quality-rules/defect-classification.json` 定义 `assertionStrength`（business：text/url/form-value/attribute/network-status/response-field；structural：visible/not-visible/count；仅 `ux` 允许结构断言）；非 UX 仅结构断言通过判 `unverified_business`，写 `weak_assertion_pass` 自动化问题（`falsePositiveRisk: true`）与可补测缺口（`closable: true`、`requiresBusinessAssertion: true`）；P0/P1 进 `blockers`，其他进 `disclosures` |
| 证据审查 | 对照 `result.json` 校验 screenshot/snapshot 存在性、路径文件存在性、`status/assertionCount/failedAssertionCount/evidenceCount` 与摘要一致；缺失 → `evidence_missing`（`closable: false`），不一致 → `result_inconsistency`（`closable: false`），均阻断；历史摘要无 `result.json` 时退化为 `evidenceCount > 0` |
| 缺陷分类矩阵 | 401/403 → `SECURITY`；404 → `FUNC`；5xx/网络失败 → `ENVIRONMENT`（`data_consistency` → `DATA`）；console/page 错误 → `FUNC`（`ux` → `UX`）；断言失败按场景维度映射；通过用例的页面/网络错误信号同样按维度分类（`FUNC/UX/ENVIRONMENT/DATA`） |
| 漏测识别与补测 | 实际加载 `design-gaps.json`（能力缺口只披露、不计可补测缺口）与 `test-design-coverage.json`（缺口单元格/设计门禁未通过披露）；执行摘要环境指纹告警与记录指纹不一致披露；缺口保留 `sourceDimension`，补测路由优先原始维度；写/删缺口附带 `riskNotes`/`dataCleanupPlan`；`RetestRequestGap` 与 `quality-assessment.schema.json` 的 `coverageGaps` 仅新增可选字段 |
| A6 报告联动 | `metrics.counts.passed`、`testPassRate`、`overview.execution.passed` 不计 `unverified_business`，`overview.execution.unverifiedBusiness` 披露数量；既有报告结构不变 |
| 真实 Ego 冒烟 `npm run smoke:p7-live`（ego-browser 0.6.5.39） | 7 阶段全部 `completed(1)`；4/4 用例 passed；A5 `gate.passed=true`、`blockers=[]`、`unverifiedBusiness=0`、`evidenceIssues=0`、`resultInconsistencies=0`；真实截图 `.png` 与 Snapshot `.txt` 证据文件均存在并通过审查；`disclosures` 含安全场景未自动执行与 5 类 DSL 能力缺口（`CAP-TEXT-RULE-ASSERTION/CAP-ACCOUNT-CONTEXT/CAP-NETWORK-ASSERTION/CAP-CONTENT-SECURITY-ASSERTION/CAP-DATA-ASSERTION`）；报告 `counts.passed=4`、`overview.execution.unverifiedBusiness=0` |
| 兼容性 | `DefectCategory` 枚举、`quality-assessment.schema.json`/`retest-request.schema.json` 仅新增可选字段；历史无 `result.json` 的摘要记录行为不变；不修改 v0.3 用例与历史测试结果 |

### 阶段 6：真实 Web 端到端验收（本地可控站点 + 真实 Ego）

完整报告见 [docs/p7.1-real-acceptance.md](p7.1-real-acceptance.md)。以下为验证记录摘要：

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | **227/227 通过**（原 149 + P7 54 + P7.1 阶段 2–6 24；阶段 6 新增 1 项补测去重测试） |
| 真实 Ego 端到端验收 `npm run smoke:p71`（ego-browser 0.6.5.39，`127.0.0.1` 本地 fixture，非生产） | `COMPLETED`、`retestRounds=1`；首轮 `WAITING_APPROVAL`（`TC-FEAT-001-01, TC-FEAT-001-04`）→ 审批 → 完成；7 阶段全部 `completed`；A1 6 功能 / A2 8/8 页；A3 设计门禁通过（72 场景、16 排除、15 条 DSL v0.4 用例、9 维度覆盖率 1）；A4 第 1 轮 15 条（13 passed / 2 failed，每用例 2 份真实证据）与第 2 轮复用 15 条，DSL 阻断 0；A5 缺陷 `DEF-003 [FUNC/high]`、`DEF-004 [DATA/high]`，`unverified_business=1`（`TC-FEAT-004-01` 仅结构断言），`evidenceIssues=0`、`resultInconsistencies=0`；预置缺陷 4/4 识别（自动断言 2 + 真实 Ego/接口探测 2）；`RETEST-002` → 第 2 轮重评后去重不重复请求（`retestRequested=false`）→ A6 报告 `passed 12 = 13 − 1`、`failed 2`、`unexecuted 57`、不建议发布；数据清理 `cleaned=true`；`completion` 全部 `true`（退出码 0） |
| 补测去重修复 | `retest-planner.ts` 新增 `requestCategoryFor`/`retestGapKey`：去重键由 `gap.category`（execution 缺口为 `"execution"`）改为映射后的场景维度，与上一轮 `retest-request.json` 的 `category` 对齐，避免同一执行缺口每轮重复请求直至预算耗尽；测试 `P7.1 A5 retest planner does not re-request an execution gap already mapped and requested in the previous round` |
| 真实 Ego 冒烟回归 `npm run smoke:p7-live` | 7 阶段 `completed(1)`；4/4 用例 passed；A5 门禁通过、`unverifiedBusiness=0`、`evidenceIssues=0`、`resultInconsistencies=0`；报告 `counts.passed=4` |
| 补测闭环说明（如实记录） | 第 2 轮新增补测场景 0 条：本轮可补测缺口是既有 `functional` 用例断言强度不足（非缺场景），A3 不会覆盖已存在同维度场景，也未自动改写既有断言；补测闭环验证的是“请求 → 路由回设计 → 门禁 → 复用执行 → A5 去重收敛 → 报告”，不产生死循环 |
| 真实授权项目 12 步验收 | **未执行**：需用户提供授权测试环境（非生产）、需求文档、预置功能清单/可控缺陷说明与专用测试账号；本地 fixture 验收不等同真实项目验收 |
| 兼容性与安全 | 未修改 DSL v0.3 schema/历史结果/六 Agent 架构；验收全部在 `127.0.0.1` 内存 fixture 上执行，运行前后 `fixture.reset()`，测试前缀 `autoqa_`；`artifacts/`、`reports/`、`dist/` 不入库 |

## P7.2-1 Agent 工程化

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | **237/237 通过**（原 227 + P7.2-1 新增 10：`p7.2-agent-engineering.test.ts` 8、`p7.2-report-consistency.test.ts` 2） |
| 统一协议 | `AgentResult.blockers`（`code/message/missingInputs`）、`AgentResult.evidenceRefs`、`AgentTask.artifactRefs` 写入 Schema 与 `BaseAgent`/`buildAgentResult`；`BaseAgent` 把 `AgentInputError/AgentValidationError/AgentBlockedError/未知异常` 映射为结构化 `blockers`，缺失输入返回 `needs_input` + `missingInputs` |
| 文件级 Schema | 新增 `test-scenarios/test-cases/execution-summary/design-gaps/test-design-coverage/design-gate-result/coverage-analysis/unexecuted.schema.json`；A3 写盘前校验四类设计产物，A4 校验 `execution-summary.json`，Orchestrator 校验 `design-gate-result.json`，A6 校验 `coverage-analysis.json`/`unexecuted.json` |
| 证据引用 | A4 输出用例结果/证据索引/事件/证据路径到 `evidenceRefs`；A5 输出执行汇总与用例结果路径到 `evidenceRefs` |
| 补测路由 | A5 `classifyRetestRoute()` 四分类（`design/assertion_upgrade/reexecute/manual`）写入 `coverageGaps[].route` 与 `retest-request.json#gaps[].route`；A3 消费：`assertion_upgrade` 生成 `requiresBusinessAssertion: true` 场景与含 `form-value` 业务断言的用例，`reexecute/manual` 跳过并告警，`design` 已有同维度场景/排除项时不重复；上一轮去重键复用 `retestGapKey()` |
| 审批与报告 | A4 `approvalRequests[]`（`caseId/risk/title/stepsSummary/approvalId`，不含步骤值/密钥）；A6 报告工作区轮次冲突不覆盖历史并写 warning；A6 确定性指标与 A5/A4 产物一致，AI 叙述不改变 metrics/结论/发布建议 |
| 历史兼容 | A5/A6 读取 `test-scenarios/test-cases/execution-summary` 校验失败时写 warning 并按兼容模式读取；`retestRequested` 以 `quality-assessment.json` 为唯一事实源（缺失时兼容回退 `nextAction`）；历史产物结构与 v0.3 用例/结果不变 |
| Prompt 工程 | A5/A6 Prompt 增加截断声明与“确定性结论/指标/门禁/建议由系统给出，不得改写或弱化”；A5/A6 `PROMPT_VERSION="p7.2-1"` 经 `AIAssist` 写入 `ai-suggestion.note`（`promptVersion=...`）；`tests/p7.2-agent-engineering.test.ts` 校验 `docs/p7-agent-prompts.md` 与代码导出 Prompt 完全一致；DSL 版本文案统一引用 `src/knowledge/dsl-capabilities.ts` |
| 文档 | 更新 `docs/p7-agent-protocol.md`、`docs/p7-agent-architecture.md`、`docs/p7-agent-prompts.md`、`docs/p7-acceptance.md`、`README.md` |
| 未包含（留待后续阶段） | `workflow-state.schema.json` 的 `stats/inputs` 字段已显式声明（`WorkflowStats` 类型）；`environmentKind/requiredEnvVars/accounts` 预检与生产阻断、DSL v0.5 能力、真实授权项目 12 步验收按 P7.2-2/P7.2-3/P7.2-4 执行 |

## 输出目录规范与历史归档（2026-12-24）

| 检查项 | 结果 |
| --- | --- |
| 目录约定 | 交付物：`reports/<日期>-<功能>-第N轮/`（A6 报告工作区，含 `01`–`06` 文档、`测试报告.html`、`meta.json`、`证据/`）；过程数据：`reports/_runs/<runId>/{workspace,inputs,probes,logs}/`（`runId = <日期>_<时分秒>_<脚本名>`，同秒重复自动追加 `-2`/`-3`）；两者均在 `.gitignore` 的 `reports/` 下，不入库 |
| 新增模块 | `src/reporting/run-layout.ts`：`createRunLayout()`（按 `reportsRoot/_runs/<runId>` 分配不覆盖的运行目录，含 workSpace/inputs/probes/logs 路径）、`ensureRunLayout()`、`REPORTS_RUNS_DIR`、`DEFAULT_TEST_AI_WORKSPACE`；`src/reporting/index.ts` 导出 |
| 脚本改造 | `examples/p7.1-e2e.ts`（过程数据进 `reports/_runs/<runId>/`，交付轮次仍在 `reports/<日期>-<功能>-第N轮/`）、`p7-smoke.ts` / `p7-live-smoke.ts`（workspace/inputs/run 报告工作区全部在 `reports/_runs/<runId>/`）、`p1/p3/p4/p5/p53-smoke.ts`、`p531-real-audit.ts`、`explorer-smoke.ts`、`ai-provider.ts` 均不再硬编码写入 `artifacts/<名字>` |
| CLI/默认工作区 | `autoqa test-ai` 与 `AgentOrchestrator` 默认 workspace 改为 `reports/_runs/test-ai`（README/架构文档/`TEST_AI_USAGE` 同步） |
| 历史归档 | `artifacts/` 根下 34 项历史产物（P1–P5 冒烟、真实环境探索截图/产物、探针脚本与日志、旧 `runs/`）已移动到 `artifacts/_archive/2026-12-24/`（仅移动，未删除）；空目录 `reports/p7.1-e2e/` 已移除；`reports/` 中真实/验收轮次交付物保持原样 |
| 验证 | `npm run typecheck` 通过；`npm test` **239/239 通过**（新增 `tests/report-run-layout.test.ts` 2 项）；`npm run smoke:p7` 成功，产物写入 `reports/_runs/<runId>/workspace/...` 与 `reports/_runs/<runId>/report-workspace/...` |
