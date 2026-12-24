# P7 验收对照与验证记录

本文件对应 AutoQA P7 任务书 §12：把每个验收项映射到**可运行的测试文件与用例名**或**实际执行记录**，并明确尚未执行的部分（不伪造、不把未执行算通过）。

> 范围声明：本文件记录的是**离线/本地 fixture + 本机真实 Ego 冒烟**的验证结果。真实授权测试环境的 12 步端到端验收（§12.3）**尚未执行**，原因见 §4；`artifacts/`、`reports/` 为 `.gitignore` 忽略目录，测试产物与测试环境信息不入库。

## 1. 单元 / 集成测试总览

| 测试文件 | 覆盖对象 | 用例数 | 结果 |
| --- | --- | --- | --- |
| `tests/p7-ai.test.ts` | AI Provider 接入层：结构化输出修复/重试、超时不伪造、Schema 拒绝、降级、取消、预算、OpenAI 兼容协议、机密保护、环境变量配置 | 15 | 15/15 通过 |
| `tests/p7-agents-design.test.ts` | A1 需求分析、A2 页面探索、A3 测试设计（规则引擎、场景/用例生成、设计门禁、补测路由、预算截断、AI 建议合并且仅作补充） | 13 | 13/13 通过 |
| `tests/p7-agents-execution.test.ts` | A4 测试执行（真实 Runner 调用链、风险阻断/审批、dryRun、失败诊断）、A5 质量判断（独立复核、缺陷分类、自动化故障、覆盖缺口、补测计划）、A6 测试报告（六指标、报告工作区、未执行不算通过、高严重度阻断发布） | 12 | 12/12 通过 |
| `tests/p7-orchestrator.test.ts` | Orchestrator 端到端：六阶段完整流程、审批、分阶段、设计门禁重评、失败重试与恢复、NEEDS_INPUT、补测闭环与预算耗尽、用例/时长预算、项目隔离/并发锁/取消、AI 建议与降级/调用预算 | 10 | 10/10 通过 |
| **P7 合计** | | **50** | **50/50 通过** |
| 全量回归 `npm test` | 原有 149 项 + P7 50 项 | **199** | **199/199 通过** |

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
| ② 输出 Schema | 同上（`schema-valid requirement-analysis.json`） | 同上（`schema-valid page exploration`） | 同上（schemas + 每条用例 `validateTestCase` 通过） | `A4 executes validated DSL cases through the existing runner…`（`execution-summary.json`） | `A5 independently reviews real execution results…`（`quality-assessment.json`） | `A6 produces traceable JSON/Markdown/HTML reports…` |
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
| 数据隔离与并发 | `P7 orchestrator isolates projects, handles ambiguous/missing tasks, and rejects concurrent runs of the same task` | 同 `taskId` 跨项目目录隔离；`getStatus` 跨项目返回 `TASK_AMBIGUOUS`、不存在返回 `TASK_NOT_FOUND`；并发 `runTask` 返回 `TASK_BUSY`；`cancelTask` → `CANCELLED` 且不产生 `round-1`；`AbortSignal` 预取消 → `CANCELLED` + `task:cancelled` |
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
| 真实 Ego 全流程冒烟（本机 ego-browser 0.6.5.39 + 本地 fixture，非生产） | `npm run smoke:p7-live` | `COMPLETED`，7 阶段 `completed(1)`；页面探索 `{discoveredPages:5, exploredPages:4, unexploredPages:1}`（未探索 `/logout:UNKNOWN` 有原因记录）；用例 `TC-FEAT-001-01/02/03` 3/3 `passed`（每条证据 2、断言 1）；执行 `counts {total:3,passed:3,failed:0,blocked:0,skipped:0,executed:3,reused:0}`；报告 `counts {requirements:1,features:1,scenarios:18,exclusions:2,automatableScenarios:3,cases:3,executed:3,passed:3,failed:0,blocked:0,skipped:0,reused:0,defects:0,severeDefects:0,automationIssues:0,coverageGaps:0,unexecuted:15,retestRounds:0}`；`testExecutionCoverage {totalCases:3, executedCases:3, rate:1}`；发布建议「有条件发布（需修复中低缺陷并披露残余风险）」（因 15 条未自动执行项如实披露） |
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
| 能识别预置缺陷 | 已实现（离线 fixture 验证）；真实环境预置缺陷待授权验证 | `A5 turns assertion failures into confirmed product defects, fails the gate and references evidence`；`A6 reports… high-severity defects block release` |
| 能发现预置覆盖缺口 | 已实现并有测试 | A3 `design-gaps.json` + A5 `coverageGaps` + 补测闭环测试；`smoke:p7-live` 15 条未自动执行项如实披露 |
| 至少完成一次完整补测闭环 | 已实现并有离线集成测试；真实环境待验证 | `P7 orchestrator runs a retest loop back to TEST_DESIGN while preserving scenario/case ids` |
| 报告与执行记录一致 | 已实现并有测试 | `A6 produces traceable…`；`P7 orchestrator keeps AI advisory…`（AI 开启/关闭统计深等） |
| 真实项目 12 步验收 | **未执行** | 需用户授权测试环境与预置缺陷资料（见 §4） |

## 6. 已知限制与未完成项

1. **真实授权测试环境 12 步验收未执行**：需用户提供测试环境地址、需求文档、预置功能清单/可控缺陷、专用测试账号（建议只提供 B 类测试账号与无害数据），并确认该环境为测试环境、非生产环境。
2. **AI 真实供应商联调未做**：仅通过 `MockAIProvider`、脚本化 Provider 与本地 HTTP 模拟服务器验证协议、重试、超时、降级与预算；未使用真实云端 API Key 发起调用（符合“Key 只从环境变量读取、不写入仓库”的要求）。若需联调，请在本地设置环境变量后通过 `autoqa test-ai` 验证。
3. **DSL 扩展未实施**：仅建立 `docs/p7-dsl-gaps.md` 能力差距清单与 `CAP-*` 分类；`schemas/test-case.schema.json` 与 Runner 保持 v0.3 未改动，扩展建议待后续版本评审。
4. **A2 任务取消未单独测试**：由 `BaseAgent` 统一状态映射保证，A1/A3/A4/A5/A6 与 Orchestrator 均有取消测试。
5. **A5 对 P0/P1 被审批阻断场景的处理**：作为 `automationIssues`/`blockers`/`disclosures` 记录，不伪造产品缺陷，也不计为通过。
6. **测试产物与真实环境信息**：`artifacts/`、`reports/` 已被 `.gitignore` 忽略；`workflow-state.json` 不写入 `env`/凭据；报告与用例不回写敏感值。
