# P7 统一数据协议

P7 的阶段间数据只通过**带版本号的结构化 JSON 文件**传递，不允许自由文本作为唯一通信方式；大文件（截图、Snapshot、执行结果）通过文件路径引用。所有 Schema 位于 `schemas/`，使用 JSON Schema draft-07 且 `additionalProperties: false`。

## 1. Agent 任务/结果协议

### 1.1 `AgentTask`（`schemas/agent-task.schema.json`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schemaVersion` | `1` | 协议版本 |
| `taskId` / `projectId` | `string` | 任务与项目隔离标识 |
| `agentType` | `requirement_analysis \| page_exploration \| test_design \| test_execution \| quality_assessment \| test_report` | 固定六个 Agent |
| `stage` | `StageName \| "RETEST_REQUIRED" \| "COMPLETED"` | 阶段名 |
| `inputRefs` | `string[]` | 输入文件引用（相对任务目录或绝对路径/URL） |
| `artifactRefs` | `Array<{ name, ref, schema?, note? }>?` | 结构化输入产物引用（P7.2-1 新增，与 `inputRefs` 并存；由 Orchestrator `invokeAgent` 按各阶段输入填充，`schema` 指向对应 `schemas/*.schema.json`） |
| `outputRef` | `string \| null` | 主产物引用；运行中为 `null` |
| `status` | `pending \| running \| completed \| failed \| blocked \| cancelled \| waiting_approval \| needs_input` | 任务状态 |
| `priority` | `P0 \| P1 \| P2 \| P3` | 默认 `P2` |
| `createdAt` / `updatedAt` | ISO 时间 | 创建/更新时间 |
| `agentRunId` | `string` | `<taskId>-R<round>-<stage>-A<attempt>` |

Orchestrator 在调用 Agent 前写入 `running` 任务，结束后写入带 `outputRef` 与最终状态的任务，保存于 `agent-tasks/round-N-STAGE.json`。

### 1.2 `AgentResult`（`schemas/agent-result.schema.json`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schemaVersion` | `1` | 协议版本 |
| `agentType` | 六种 agentType | 产生该结果的 Agent |
| `status` | `completed \| failed \| blocked \| cancelled \| needs_input` | 阶段结果状态 |
| `summary` | `string` | 可读摘要（含确定性统计） |
| `outputRef` | `string \| null` | 主产物路径（相对 workspace 或任务目录） |
| `outputRefs` | `string[]?` | 其余产物路径 |
| `warnings` | `string[]` | 警告（AI 降级、预算截断、门禁重评不一致等） |
| `unknowns` | `string[]` | 未确认项 / 阻断项 |
| `blockers` | `Array<{ code, message, missingInputs? }>?` | 结构化阻断/失败原因（P7.2-1 新增；`needs_input` 时 `missingInputs` 可直接被上层消费；为空时不写入） |
| `evidenceRefs` | `string[]?` | 结果引用的证据/执行产物路径（P7.2-1 新增；A4 填充用例结果/证据索引/事件路径，A5 填充执行汇总与用例结果路径；为空时不写入） |
| `nextAction` | `string \| null` | 建议下一动作（如 `approval_required`、`test_execution`、`test_design`、`test_report`） |
| `traceability` | `TraceabilityEntry[]` | 来源追踪 |
| `createdAt` | ISO 时间 | 生成时间 |
| `metrics` | `object?` | 关键指标（缺陷数、门禁、轮次等） |

`TraceabilityEntry`：`{ artifact, sourceRefs?: string[], evidenceRefs?: string[], note?: string, aiUsed?: boolean, model?: string, agentType?: string, stage?: string }`。AI 建议追踪统一使用 `artifact: "ai-suggestion"` 并带 `agentType/stage/aiUsed/model/note`（A5/A6 的 `note` 记录 `promptVersion=<版本>`），不包含 Prompt 原文。

### 1.3 错误到 AgentResult 的映射（`BaseAgent`）

| 异常 | status | `blockers[]`（P7.2-1 新增） | 说明 |
| --- | --- | --- | --- |
| `AgentCancelledError` 或 `signal.aborted` | `cancelled` | 无 | warning `error: CANCELLED` |
| `AgentInputError` | `needs_input` | `{ code: "AGENT_INPUT_INVALID", message, missingInputs? }` | 输入缺失/格式非法/项目不一致 |
| `AgentValidationError` | `failed` | `{ code: "AGENT_OUTPUT_INVALID", message }` | 输出未通过 Schema 校验 |
| `AgentError("AGENT_BLOCKED")` | `blocked` | `{ code: "AGENT_BLOCKED", message, missingInputs? }` | 明确阻断 |
| 其他异常 | `failed` | `{ code: "AGENT_FAILED", message }` | `error: <message>` |

## 2. 工作流状态与事件

### 2.1 `WorkflowState`（`schemas/workflow-state.schema.json`）

必填：`schemaVersion(1)`、`taskId`、`projectId`、`status`、`currentStage`、`stages`、`createdAt`、`updatedAt`。

- `status`：`CREATED | RUNNING | RETEST_REQUIRED | WAITING_APPROVAL | NEEDS_INPUT | BLOCKED | FAILED | CANCELLED | COMPLETED`
- `currentStage`：七个阶段名或 `COMPLETED`
- `stages[]`：`{ stage, status, attempts, startedAt?, finishedAt?, artifacts: string[], agentResultRef?, error?, summary? }`
- 可选字段：`artifactsDir`、`projectUrl`、`requirementFile`、`featureMapFile`、`retestRounds`、`retestHistory[]`、`budgets`、`stats`、`inputs`、`error`、`startedAt`、`finishedAt`、`approvals[]`
- `approvals[]`：`{ caseId, approvalId, approvedBy?, approvedAt? }`
- `inputs` 经 `sanitizeInputs()` 过滤，只包含非敏感任务输入（环境标签、baseUrl、feature、author、origin、reportsRoot、uploadFixturePaths、allowCaution/allowDestructive、ignoreHTTPSErrors、maskSelectors、exploreOptions、dryRun），**绝不包含 env、密码、Token**。
- `stats` 在 Schema 中显式声明已知字段（`totalRunMs`、`aiCalls`、`requiresApproval`、`environmentMismatch`、`inputWarnings`、`retestBudgetExhausted`、`failedAt`），`additionalProperties: true` 保持扩展兼容（P7.2-1）；`inputs` 同样显式声明上述已知字段。
- **补测单一事实源**（P7.2-1）：以 `quality-assessment.json#retestRequested` 为唯一事实源；`retest-request.json` 仅在为 `true` 时写入；Orchestrator 仅读该字段决定是否进入 `RETEST_REQUIRED`（历史产物缺失该字段时兼容回退到 `nextAction === "test_design"`，一个版本后移除）。

### 2.2 事件（`events.jsonl`）

每行一个 `WorkflowEvent`：`{ type, taskId, stage?, detail?, at }`。主要事件：

- 任务级：`task:created`、`task:started`、`task:resumed`、`task:waiting_approval`、`task:approved`、`task:cancelled`、`task:completed`、`task:warning`（`kind: "environment_input_mismatch"`，恢复已有任务时环境输入与持久化输入不一致）、`state:reconciled`、`runtime:error`
- 阶段级：`stage:started`（attempt/round/timeoutMs）、`stage:finished`（status/attempt/round/durationMs/warnings/unknowns）、`stage:retry`、`stage:failed`、`stage:blocked`、`stage:needs_input`、`stage:advanced`
- 补测/预算：`retest:requested`、`retest:started`、`retest:budget_exhausted`、`budget:exceeded`（`kind: "maxTotalRunMs"`）
- Agent 日志透传：`artifact:written`、`case:reused`、`case:executed`、`runner:event` 等

## 3. 各阶段产物

### 3.1 A1 `requirement-analysis/requirement-analysis.json`（`requirement-analysis.schema.json`）

```json
{
  "schemaVersion": 1,
  "projectId": "demo",
  "generatedAt": "2026-...",
  "requirements": [
    {
      "requirementId": "REQ-001",
      "name": "任务管理",
      "priority": "P1",
      "description": "...",
      "sourceRefs": ["requirement.md"],
      "features": [
        {
          "featureId": "FEAT-001",
          "name": "新增任务",
          "description": "...",
          "businessRules": [{ "ruleId": "RULE-001", "description": "...", "sourceRefs": ["requirement.md#L4"] }],
          "roles": ["管理员"],
          "risk": "medium",
          "sourceRefs": ["requirement.md#L3"],
          "flow": ["打开页面", "填写任务名称", "点击新增任务"]
        }
      ]
    }
  ],
  "unknowns": [],
  "warnings": []
}
```

### 3.2 A2 `page-exploration/page-exploration.json`（`page-exploration.schema.json`）

- `pages[]`：`pageId`（`PAGE-001`）、`name`、`url`（路由或完整 URL）、`pageType`、`features[]`（`featureId: PAGE-001-F01`、`name`、`type`、`selector?`、`risk?`）、`elements[]`（`elementId: ELEM-001`、`type`、`label`、`selector?`、`disabled?`）、`businessFlows[]`、`apiObservations[]`、`explorationStatus`（`completed | partial | failed | unexplored`）、`unexploredReason?`
- `coverage`：`{ discoveredPages, exploredPages, unexploredPages }`；`source` 记录探索来源与参数；`warnings[]`。
- 未探索页面必须给出 `unexploredReason`；AI 页面原型建议只允许修改 `UNKNOWN` 且非 `unexplored` 的页面。

### 3.3 A3 测试设计产物

- `test-scenarios.json`（`test-scenario.schema.json` 约束单条场景）：

```json
{
  "schemaVersion": 1,
  "projectId": "demo",
  "round": 1,
  "generatedAt": "...",
  "scenarios": [
    {
      "scenarioId": "SC-001",
      "featureId": "FEAT-001",
      "requirementId": "REQ-001",
      "pageId": "PAGE-001",
      "dimension": "functional",
      "title": "...",
      "description": "...",
      "preconditions": [],
      "stepsText": ["打开页面", "填写任务名称", "点击新增任务"],
      "expectedResults": ["列表出现新任务"],
      "priority": "P1",
      "risk": "caution",
      "automatable": true,
      "sourceRefs": ["requirement-analysis/...", "page-exploration/..."],
      "cycle": "N/A | P-CYCLE | R-CYCLE | D-CYCLE",
      "source": "requirement | page | retest | knowledge | ai",
      "requiresBusinessAssertion": false,
      "caseId": "TC-FEAT-001-01"
    }
  ],
  "exclusions": [{ "featureId": "FEAT-001", "dimension": "compatibility", "reason": "...", "source": "knowledge" }]
}
```

- 文件级 Schema（P7.2-1）：`test-scenarios.json`（`test-scenarios.schema.json`）、`test-cases.json`（`test-cases.schema.json`）、`test-design-coverage.json`（`test-design-coverage.schema.json`，可选 `selfCheck: { budgetTruncated, controlMatchingDisclosures }`）、`design-gaps.json`（`design-gaps.schema.json`）。A3 写文件前必须通过上述 Schema 校验；AI 建议场景 `source: "ai"`、`sourceRefs: ["ai:test-design"]`。
- `test-cases.json`：`{ schemaVersion, projectId, round, generatedAt, cases: TestCase[], caseScenarioMap: { [caseId]: scenarioId } }`。每个 `TestCase` 必须通过 `validateTestCase()`（Test DSL v0.4，兼容 v0.3；A3 新用例带 `dslVersion: "0.4"`，非 UX 且仅含结构断言的用例带 `onlyStructuralAssertions` 标签）；不支持的场景必须 `automatable: false` + `unsupportedReason`，不得生成伪装可执行用例。
- `test-design-coverage.json`：`{ schemaVersion, projectId, round, generatedAt, features: FeatureCoverageRow[], gate: { passed, blockers, disclosures }, stats }`；`stats` 含 `features/scenarios/automatableScenarios/nonAutomatableScenarios/cases/exclusions/missingCells/dimensionCoverage/requiredDimensionCoverageRate/scenarioAutomatableRate`。
- `design-gaps.json`：`{ schemaVersion, projectId, round, generatedAt, gaps: DesignGap[], unsupportedCapabilities: UnsupportedCapability[] }`。
- 设计门禁（`knowledge/workflow-rules/coverage-gate.json`）：每功能有正常场景、必需维度（functional/exception/boundary/permission/security/data_consistency）有场景或排除原因、写操作考虑持久化（P-CYCLE/R-CYCLE/D-CYCLE）、自动场景有可执行用例与明确断言、不支持场景有原因、排除原因非空。
- 控件匹配置信度（`controlMatching`，同文件）：`{ highThreshold: 0.8, mediumThreshold: 0.5, ambiguityGap: 0.1, allowGenericButtonFallback: true }`。输入框/按钮/文本锚点的匹配结果包含 `score/confidence/code/reason`；低置信度或歧义时不自动选择控件、不回退首个输入框，依赖该控件的场景为 `automatable: false` + `unsupportedReason`（或排除原因），并写入 `coverage.gate.disclosures` 与 Agent `warnings`。

### 3.4 Orchestrator `design-gate/design-gate-result.json`

Orchestrator 不信任 A3 存储的 `gate.passed`，在 `DESIGN_GATE` 阶段重新执行 `evaluateDesignGate()` 并写入：

```json
{
  "schemaVersion": 1,
  "projectId": "demo",
  "taskId": "task-1",
  "round": 1,
  "checkedAt": "...",
  "passed": true,
  "blockers": [],
  "disclosures": [],
  "storedGatePassed": true,
  "matchesStoredGate": true,
  "statsMatch": true,
  "stats": {},
  "gaps": [],
  "unsupportedCapabilities": ["CAP-..."]
}
```

`statsMatch`（P7.2-1）表示重新评估的 `stats` 与 A3 `test-design-coverage.json` 记录的 `stats` 是否一致；不一致时写入 warning 并通过门禁 `disclosures` 披露。`design-gate-result.json` 写入前通过 `design-gate-result.schema.json` 校验，校验失败该阶段 `failed`。

未通过时阶段 `blocked`，任务状态 `BLOCKED`，不会进入 `TEST_EXECUTION`。

### 3.5 A4 `test-execution/execution-summary.json`

```json
{
  "schemaVersion": 1,
  "projectId": "demo",
  "taskId": "task-1",
  "round": 1,
  "generatedAt": "...",
  "environment": "test",
  "baseUrl": "http://127.0.0.1:4173",
  "environmentFingerprint": "9f1c2d3e4f5a6b7c",
  "environmentMetadata": { "environment": "test", "baseUrl": "http://127.0.0.1:4173", "runtimeName": "ego", "runtimeVersion": "0.6.5" },
  "counts": { "total": 5, "passed": 5, "failed": 0, "blocked": 0, "skipped": 0, "executed": 5, "reused": 0 },
  "requiresApproval": [],
  "approvalRequests": [
    { "caseId": "TC-FEAT-001-01", "risk": "caution", "title": "...", "stepsSummary": "goto(...) -> fill(css:input#task-name) -> click(css:button#add-task)", "approvalId": "TC-FEAT-001-01-9f1c2d3e" }
  ],
  "results": [
    {
      "caseId": "TC-FEAT-001-01",
      "caseVersion": "a1b2c3d4e5f60718",
      "environmentFingerprint": "9f1c2d3e4f5a6b7c",
      "title": "...",
      "priority": "P1",
      "risk": "caution",
      "scenarioId": "SC-001",
      "runId": "task-1-R1-TC-FEAT-001-01",
      "status": "passed",
      "environment": "test",
      "startedAt": "...",
      "finishedAt": "...",
      "durationMs": 120,
      "evidenceCount": 2,
      "assertionCount": 1,
      "failedAssertionCount": 0,
      "resultPath": ".../runs/<runId>/result.json",
      "evidenceIndexPath": ".../runs/<runId>/evidence-index.json",
      "eventsPath": ".../runs/<runId>/events.json",
      "evidencePaths": [".../screenshot.png", ".../snapshot.md"],
      "blockedByApproval": false,
      "blockedStage": "risk | secrets | dsl",
      "reused": false,
      "reusedFromRound": 1,
      "diagnosisCategory": "assertion_failure",
      "error": "..."
    }
  ],
  "warnings": [],
  "unknowns": [],
  "cancelled": false
}
```

说明：`executed` 统计 `passed + failed` 记录（包含被复用的、已经真实执行过的结果），`reused` 单独标记本轮未重复执行；`requiresApproval` 仅列出已 opt-in 但缺少审批 ID 的用例。`approvalRequests[]`（P7.2-1，`execution-summary.schema.json` 校验）仅包含需要审批的用例，`stepsSummary` 只列前 6 步 `action(target)`，不包含 `value`/密钥/敏感数据；`approvalId` 为 `${caseId}-${environmentFingerprint.slice(0,8)}`。A4 写 `execution-summary.json` 前必须通过 Schema 校验；`AgentResult.evidenceRefs` 列出本次用例结果/证据索引/事件/证据文件路径。`caseVersion` 是 `computeCaseVersion(testCase)`（对用例内容做规范化后的 SHA-256 前 16 位）。`environmentFingerprint` 是 `sha256(JSON({ projectId, environment, baseUrl: normalizeBaseUrl(baseUrl) }))` 的前 16 位（`normalizeBaseUrl` 取 URL origin，空值/非法值归一为 null 或小写原串；`runtimeName/runtimeVersion` 仅写入 `environmentMetadata`，不参与指纹）。跨轮/恢复复用必须同时满足 `caseId`、`caseVersion` 与 `environmentFingerprint` 一致（摘要级与记录级都要一致）；内容变化或环境指纹不一致时旧结果不复用（安全用例重新执行），caution/destructive 用例必须重新审批（只有审批记录 `approvedAt` 晚于该 `caseVersion + environmentFingerprint` 的重新审批请求时才会执行），缺少 `caseVersion` 或 `environmentFingerprint` 的历史摘要/记录一律不复用。恢复已有任务时（`createTask` 传入已存在的 `taskId`）若 `environment/baseUrl` 与持久化输入不一致：返回 `CreateTaskResult.warnings`，写入 `state.stats.inputWarnings`、`state.stats.environmentMismatch` 与事件 `task:warning`，不覆盖持久化输入；此后 `TEST_EXECUTION` 以 `disableReuse: true` 禁止复用历史结果并在摘要 `warnings` 中披露。

### 3.6 A5 `quality-assessment/quality-assessment.json`（`quality-assessment.schema.json`）

```json
{
  "schemaVersion": 1,
  "projectId": "demo",
  "taskId": "task-1",
  "generatedAt": "...",
  "defects": [
    {
      "defectId": "DEF-001",
      "category": "FUNC | LOGIC | SECURITY | DATA | DESIGN | UX | COMPATIBILITY | ENVIRONMENT | AUTOMATION",
      "severity": "critical | high | medium | low",
      "title": "...",
      "description": "...",
      "caseId": "TC-...",
      "runId": "...",
      "scenarioId": "SC-...",
      "evidenceRefs": ["..."],
      "sourceRefs": ["case:TC-...", "scenario:SC-...", "run:...", "result:..."],
      "suggestion": "...",
      "confirmed": true
    }
  ],
  "automationIssues": [
    { "issueId": "AI-001", "category": "AUTOMATION | assertion_missing | evidence_missing | approval_required | blocked", "title": "...", "description": "...", "caseId": "...", "runId": "...", "diagnosisCategory": "...", "falsePositiveRisk": true }
  ],
  "coverageGaps": [
    { "gapId": "GAP-001", "featureId": "FEAT-001", "dimension": "business_logic", "missingScenario": "...", "category": "business_logic | execution", "severity": "high", "suggestedAction": "...", "closable": true, "sourceDimension": "business_logic", "requiresBusinessAssertion": false, "riskNotes": "...", "dataCleanupPlan": "...", "route": "assertion_upgrade" }
  ],
  "gate": { "passed": false, "blockers": ["..."], "disclosures": ["..."] },
  "summary": { "round": 1, "maxRounds": 3, "...counts": 0, "unverifiedBusiness": 0, "weakAssertionPasses": 0, "unverifiedBusinessCaseIds": [], "evidenceIssues": 0, "resultInconsistencies": 0, "unsupportedCapabilities": ["CAP-ACCOUNT-CONTEXT"], "aiNarrative": { "qualityConclusion": "...", "defectSuggestionsApplied": [], "model": "..." } },
  "qualityConclusion": "...",
  "retestRequested": true,
  "retestRequestRef": "quality-assessment/retest-request.json"
}
```

`retest-request.json`（`retest-request.schema.json`）：

```json
{
  "schemaVersion": 1,
  "requestId": "RETEST-002",
  "round": 2,
  "reason": "质量判断发现 1 项可补测覆盖缺口：...",
  "gaps": [{ "featureId": "FEAT-001", "category": "business_logic", "missingScenario": "缺少业务逻辑测试场景（维度 business_logic）", "priority": "P1", "sourceDimension": "business_logic", "suggestedAction": "...", "requiresBusinessAssertion": false, "riskNotes": "...", "dataCleanupPlan": "...", "route": "design" }],
  "requiredAction": "test_design",
  "priority": "P1"
}
```

- **补测四分类路由**（P7.2-1）：`coverageGaps[].route` 与 `retest-request.json#gaps[].route` 取 `design | assertion_upgrade | reexecute | manual`，由 `classifyRetestRoute()` 确定性分类：`closable === false` → `manual`；`requiresBusinessAssertion === true` → `assertion_upgrade`；`category === "execution"` 且缺口描述匹配 `未执行|执行环境|环境指纹|执行摘要|执行记录` → `reexecute`；否则 `design`。A3 消费补测请求时：`reexecute/manual` 跳过并写 warning；`assertion_upgrade` 生成带 `requiresBusinessAssertion: true` 的补测场景并由用例生成器补充业务断言；`design` 在已有同维度场景或排除项时不重复生成。
- **读取兼容**（P7.2-1）：A5/A6 对 `test-scenarios.json`/`test-cases.json`/`execution-summary.json` 做文件级 Schema 校验，历史产物不通过时写入 warning 并降级按兼容模式读取（不中断流程）；对新写入产物严格校验。

规则：仅 `closable !== false` 且未在上一轮请求中提出的缺口会生成新请求；同一缺口不重复请求；轮次预算用尽时 `retestRequested: false` 并在门禁阻断/披露中说明；AI 仅写 `summary.aiNarrative` 与空 `defect.suggestion`。

A5 复核规则（P7.1 阶段 5，阈值来自 `knowledge/quality-rules/defect-classification.json`）：

- **断言强度**：`passed` 还需至少一条业务断言（`text/url/form-value/attribute/network-status/response-field`）且证据审查通过；非 `ux` 维度仅通过结构断言（`visible/not-visible/count`）判 `unverified_business`（summary 的 `unverifiedBusiness`/`weakAssertionPasses`/`unverifiedBusinessCaseIds` 记录，自动问题 `weak_assertion_pass`），P0/P1 进入 `blockers`、其他进入 `disclosures`；缺口 `closable: true` + `requiresBusinessAssertion: true` 进入补测请求。
- **证据审查**：校验 screenshot/snapshot 类型、路径文件存在性以及摘要与 `result.json` 的 `status/assertionCount/failedAssertionCount/evidenceCount` 一致性；缺失 → `evidence_missing`，不一致 → `result_inconsistency`，均 `closable: false` 并阻断；`result.json` 不可用时退化为 `evidenceCount > 0`。
- **缺陷分类矩阵**：401/403 → `SECURITY`；404 → `FUNC`；5xx/网络失败 → `ENVIRONMENT`（`data_consistency` → `DATA`）；console/page 错误 → `FUNC`（`ux` → `UX`）；断言失败按维度映射。通过用例的页面/网络错误信号同样按维度分类。
- **设计缺口/覆盖矩阵**：加载 `design-gaps.json` 的 `unsupportedCapabilities` 仅披露（不计可补测缺口）；加载 `test-design-coverage.json` 的缺口单元格/设计门禁结果一并披露；执行摘要里的环境指纹不一致/未复用告警写入 `disclosures`。
- **补测字段**：`RetestRequestGap` 可选 `sourceDimension`（execution 缺口优先按原始维度路由）、`suggestedAction`、`requiresBusinessAssertion`、`riskNotes`、`dataCleanupPlan`（仅写入时设置，由既有风险策略与审批执行）；`quality-assessment.schema.json` 的 `coverageGaps` 同步支持 `sourceDimension/requiresBusinessAssertion/riskNotes/dataCleanupPlan`。
- **A6 联动**：报告 `metrics.counts.passed`/`testPassRate` 与 `overview.execution.passed` 不计 `unverified_business`，`overview.execution.unverifiedBusiness` 披露数量；其余报告结构不变。

### 3.7 A6 `test-report/test-report.json`（`test-report.schema.json`）

顶层：`{ schemaVersion, projectId, taskId, generatedAt, overview, metrics, defects, coverage, unexecuted, qualityConclusion, releaseRecommendation, riskAnalysis?, retestHistory?, traceability }`。

`metrics`：

```json
{
  "featureIdentificationCoverage": { "totalFeatures": 1, "mappedFeatures": 1, "rate": 1 },
  "testDesignCoverage": { "totalFeatures": 1, "featuresWithScenario": 1, "featuresChecked": 1, "rate": 1 },
  "testExecutionCoverage": { "totalCases": 3, "executedCases": 3, "rate": 1, "totalFeatures": 1, "executedFeatures": 1, "featureRate": 1 },
  "testPassRate": { "executed": 3, "passed": 3, "rate": 1 },
  "exceptionScenarioCoverage": { "totalFeatures": 1, "featuresWithScenario": 1, "featuresWithExclusion": 0, "rate": 1 },
  "securityScenarioCoverage": { "applicableFeatures": 1, "featuresWithScenario": 1, "rate": 1 },
  "counts": { "requirements": 1, "features": 1, "scenarios": 18, "exclusions": 2, "automatableScenarios": 3, "cases": 3, "executed": 3, "passed": 3, "failed": 0, "blocked": 0, "skipped": 0, "reused": 0, "defects": 0, "severeDefects": 0, "automationIssues": 0, "coverageGaps": 0, "unexecuted": 15, "retestRounds": 0 },
  "defectsByCategory": {},
  "defectsBySeverity": {},
  "dimensionCoverage": {}
}
```

- `coverage.metrics.definitions` 给出六指标的中文定义（执行覆盖率分母为生成用例数；通过率分母为实际执行数；阻塞/跳过/未执行不计通过）。
- `unexecuted[]`：`{ type: "case" | "scenario", caseId/scenarioId, featureId, title, status, reason, round }`；未执行用例、不可自动执行场景都保留。
- `overview`：包含 `environment/projectUrl/round/scope/execution/qualityGate/designGate/defectsByCategory/automationIssues/unsupportedCapabilities/retestRounds/traceabilityLinks/agentProcess/aiAutomationNotes`，可选 `aiNarrative` 与 `retestHistory`。
- 同目录产出：`test-report.md`、`test-report.html`（自包含）、`defects.md`、`coverage-analysis.json`（`coverage-analysis.schema.json` 校验）、`unexecuted.json`（`unexecuted.schema.json` 校验，`{ projectId, taskId, generatedAt, unexecuted }`）。
- 指定 `reportsRoot` 时额外复用 `src/reporting/workspace.ts` 的 `initReportRound()` 写入 `reports/{date}-{feature}-第{N}轮/`（`meta.json`、`05-测试交付报告.md`、`04-缺陷清单.md`、`测试报告.html`、`test-report.json`），不覆盖已存在历史轮次。

## 4. 追踪与可追溯

- 每条产物通过 `TraceabilityEntry.artifact/sourceRefs` 关联上游文件；A6 合并所有 AgentResult 的 `traceability`，并补充执行结果文件、证据路径与 `overview.traceabilityLinks`（需求→功能→场景→用例→runId/结果/证据→缺陷）。
- 报告中的缺陷、覆盖缺口、未执行清单均引用真实文件/记录，不编造执行结果；`aiNarrative` 明确标注为模型建议且不改变数字与结论。

## 5. Schema 清单

`agent-task`、`agent-result`、`requirement-analysis`、`page-exploration`、`test-scenario`、`test-scenarios`、`test-cases`、`execution-summary`、`design-gaps`、`test-design-coverage`、`design-gate-result`、`coverage-analysis`、`unexecuted`、`quality-assessment`、`workflow-state`、`retest-request`、`test-report`、`ai-requirement-analysis`、`ai-page-type-suggestion`、`ai-test-design`、`ai-quality-narrative`、`ai-report-narrative`、未改动的 `test-case.schema.json`（Test DSL v0.3）与新增的 `test-case.v0.4.schema.json`（Test DSL v0.4）。所有校验通过 `getSchemaValidator()` / `validateAgainstSchema()`（`src/agents/base/schema-validator.ts`）使用 Ajv 执行。

说明：`TestResult` 增加可选 `dslVersion: "0.3" | "0.4"`（仅在用例声明时写入，历史结果不受影响）；v0.4 断言的 `form-value`/`attribute` 通过固定内部 `page.evaluate` 函数读取，`network-status`/`response-field` 读取本次运行采集的 `TestEvent[]` 与内存响应体；响应体在结果持久化前被剥离，不进入 `result.json`/`events.json`。
