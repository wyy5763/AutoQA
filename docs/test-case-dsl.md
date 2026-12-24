# Test case DSL（v0.3 / v0.4）

A test case is portable JSON validated by `src/core/schema.ts` (Ajv, `additionalProperties: false`, unique step ids). Browser-specific selectors are expressed as target strings and interpreted only by the Ego adapter (see `src/ego/targets.ts`). Ego is not Playwright, so only Ego locator forms are supported.

- **v0.3**（`schemas/test-case.schema.json`）：历史基线，本文档前部描述的动作与 5 类断言继续完全兼容。
- **v0.4**（`schemas/test-case.v0.4.schema.json`）：P7.1 阶段 4 新增的业务结果断言；用例顶层声明 `"dslVersion": "0.4"`。详见下文「DSL v0.4 业务结果断言」。

```json
{
  "id": "LOGIN-001",
  "title": "Valid user can sign in",
  "project": "demo",
  "environment": "test",
  "priority": "P0",
  "risk": "safe",
  "dslVersion": "0.4",
  "tags": ["auth", "smoke"],
  "preconditions": ["demo user exists"],
  "steps": [
    { "id": "S1", "action": "goto", "value": "/login" },
    { "id": "S2", "action": "fill", "target": "css=#username", "value": "qa-user" },
    { "id": "S3", "action": "fill", "target": "css=#password", "value": "${QA_PASSWORD}" },
    { "id": "S4", "action": "click", "target": "role:button[name=\"登录\"]", "retry": { "maxAttempts": 2, "delayMs": 500 } },
    { "id": "S5", "action": "waitUrl", "value": "/dashboard", "timeoutMs": 5000 },
    { "id": "S6", "action": "waitSelector", "target": "css=#welcome", "state": "visible", "timeoutMs": 5000 }
  ],
  "assertions": [
    { "type": "url", "expected": "/dashboard$", "mode": "regex" },
    { "type": "text", "expected": "工作台", "mode": "contains" },
    { "type": "form-value", "target": "css=#username", "expected": "qa-user", "mode": "equals" },
    { "type": "attribute", "target": "css=#welcome", "attribute": "hidden", "expected": false },
    { "type": "network-status", "urlContains": "/api/login", "method": "POST", "status": 200 },
    { "type": "response-field", "urlContains": "/api/login", "path": "data.userId", "mode": "type", "valueType": "number" }
  ]
}
```

Validate a file from the CLI:

```bash
npm run cli -- validate examples/p1-smoke/case.json
npm run cli -- validate cases/login.json --json
```

## Targets (Ego locators)

Native Ego locator forms are passed through:

| Form | Example |
| --- | --- |
| Snapshot ref | `@21`, `ref=21` |
| CSS | `css=#username`, `loc=css:#username`, raw `#username` |
| Role | `loc=role:button[name="登录"]` |
| Text | `text=登录`, `text="Save changes"` |
| XPath | `xpath=//button` |
| Locator | `loc=href:...`, `loc=role:textbox[name=用户名]` |

AutoQA shorthand aliases normalized by the adapter:

- `role:button[name="登录"]` → `loc=role:button[name="登录"]`
- `css:#username` → `loc=css:#username`
- `text:登录成功` → `text=登录成功`
- `xpath://button` → `xpath=//button`
- `ref:12` → `ref=12`

`label:` is **not supported** by Ego locators and is rejected with a clear error. Use a role, CSS, text, or xpath locator instead.

## Supported actions

| Action | Required fields | Value / behavior |
| --- | --- | --- |
| `goto` | `value` (URL or path) | Absolute URL, or a path resolved against runner `baseUrl`. Supports `timeoutMs` and `waitUntil` (`commit`, `domcontentloaded`, `load`, `networkidle`). `target` is forbidden. |
| `click` | `target` | Click through the adapter. |
| `fill` | `target`, `value` (string) | Replace the input value. |
| `select` | `target`, `value` | String (value or label), string array for multi-select, or `{ "value": ... }` / `{ "label": ... }` / `{ "index": 0 }`. |
| `check` / `uncheck` | `target` | Reads `isChecked` first and clicks only when the state differs. Works with CSS, XPath, or role locators. |
| `upload` | `target`, `value` (string or string[]) | Sets file input files. Relative paths are resolved from the runner process working directory. |
| `wait` | `target` (text) | Polls page inner text until it contains `target` (default 10s). |
| `waitSelector` | `target` | Waits for selector state: `attached` / `detached` / `visible` / `hidden` (default 10s). |
| `waitUrl` | `value` (substring) | Polls current URL until it contains the expected text (default 10s). |
| `scroll` | optional `value` | `{ "direction": "up" | "down" | "top" | "bottom", "amount": number }`; default direction is `down`, amount 600. |
| `acceptDialog` | optional `value` (prompt text) | Accepts a pending JavaScript dialog. Fails if no dialog is pending. |
| `dismissDialog` | none | Dismisses a pending JavaScript dialog. Fails if no dialog is pending. |
| `newPage` | none | Creates an agent-owned Ego page via `task.newPage()` and switches the current page to it. |
| `switchPage` | `value` (label, e.g. `p1`) | Switches the current page to a page handle from the TaskSpace. |

Step-level options shared by actions: `timeoutMs` (1–600000), `description`, and `retry`.

### Retries

```json
{
  "id": "S4",
  "action": "click",
  "target": "css=#submit",
  "retry": { "maxAttempts": 3, "delayMs": 500 }
}
```

`maxAttempts` is 1–5 (default 1), `delayMs` is 0–60000 (default 0). Only failed steps are retried; the result records `attempts` and emits `step:retry` events. Cancellation is never retried.

`retry.idempotent` (optional boolean) controls the retry policy validated before execution:

- Default retryable actions: `wait`, `waitSelector`, `waitUrl`, `fill`.
- Default non-retryable actions (`goto`, `click`, `check`, `uncheck`, `select`, `upload`, `scroll`, `acceptDialog`, `dismissDialog`, `newPage`, `switchPage`): setting `maxAttempts > 1` is rejected by validation with message `... is not retryable by default; set retry.idempotent=true to allow retries`.
- `idempotent: true` explicitly allows retries for any action; `idempotent: false` explicitly denies retries (`... retry denied by retry.idempotent=false`).

```json
{
  "id": "S5",
  "action": "click",
  "target": "css=#submit",
  "retry": { "maxAttempts": 2, "delayMs": 300, "idempotent": true }
}
```

### Multi-page flows

- The runner starts on page `p1`.
- `newPage` creates a fresh agent-owned page and makes it current for all following steps and evidence capture.
- `switchPage` selects an existing page label (`p1`, `p2`, ...).
- The runner closes every page it opened and then calls `task.finish({ keep: [] })` during cleanup.

### Cancellation

`runCase(testCase, { signal })` accepts an `AbortSignal`. The runner checks it before actions, assertions, retries, and between text/URL polling iterations. A cancelled case returns status `blocked` with `Run cancelled by signal`, and cleanup (evidence, page close, `task.finish`) still runs.

Cancellation is two-level:

- **Soft cancel**: the `AbortSignal` stops between actions/waits and cleanup still runs gracefully.
- **Hard cancel**: if an in-flight action does not settle within `cancelGraceMs` (runner option, default `5000` ms, exported as `DEFAULT_HARD_CANCEL_GRACE_MS`), the runner calls `runtime.forceClose()` to drop the bridge transport/process, because Ego has no API to cancel an in-flight action. The result is still `blocked` with `Run cancelled by signal`.

## Events and artifacts

By default `runCase` enables CDP monitoring (`monitor: true`) and records normalized `TestEvent`s for network requests/responses/failures, console messages and page errors. Disable with `monitor: false` (CLI `--no-monitor`). Events are redacted like other outputs, saved to `events.json` when present, and summarized in `history.jsonl`. Pending network requests are isolated per page (`pageLabel + requestId`) so identical CDP request ids on different pages do not mix.

Non-passed results include a deterministic `diagnosis`:

- `category`, `summary`, `failedStepId`
- `primaryEventId` when the primary cause is event-based
- `relatedEventIds` (correlated error events) and `secondaryEventIds` (other observed error events)
- `secondaryIssues` (human-readable secondary findings, e.g. an earlier-step JS exception)
- `indicators` and `confidence` (`high` / `medium` / `low`)

Events are correlated with the failed step id, the active page label (`StepResult.pageLabel`) and the failed step's time window; events from other steps or pages are reported as secondary issues instead of overriding a direct locator/timeout failure. Assertion failures are case-level and consider events from the page being asserted.

Step attribution is timestamp-based: the runner drains leftover events before each step (keeping them unassigned), then collects events after the step with the step's time window; events whose own timestamp is before the step's start or later than its end plus 250ms (for example an async JS error from S1 that only becomes readable during S2, or an error 500ms before S2 starts) keep `stepId` unset instead of being labelled S2. `network.failed` events use the request's CDP wall-clock time plus duration when available.

Options that affect artifacts: `maskSelectors` (CLI `--mask-selector`, repeatable) adds CSS selectors masked in screenshots; `runId` and `batchId` (CLI `--run-id`, `--batch-id`) are recorded in results and history.

## Risk policy

| Risk | Default | Required to execute |
| --- | --- | --- |
| `safe` | allowed | — |
| `caution` | blocked | `allowCaution: true` (CLI `--allow-caution`) **and** an approval id |
| `destructive` | blocked | `allowDestructive: true` (CLI `--allow-destructive`) **and** an approval id |

Unknown risk values are always blocked. Blocked cases return `status: "blocked"` with `riskDecision` and never open a browser/TaskSpace. Allowed caution/destructive cases record `approvalId` (and optional `approvedBy`) in `riskDecision`.

```bash
npm run cli -- run cases/cleanup.json \
  --base-url https://staging.example \
  --allow-destructive \
  --approval-id CHG-2042 \
  --approved-by qa-lead
```

## Secrets

- Write `${ENV_NAME}` placeholders in step `value` strings (including inside arrays and objects).
- Placeholders are resolved from `options.env` (default `process.env`) before any browser opens.
- Missing variables block the whole case with `status: "blocked"` and list every missing variable and step id.
- Every resolved secret value is redacted as `***` from step messages, result errors, assertion actual/expected values, runner events, and snapshot evidence files.
- Never store real passwords or tokens in case JSON.

## Assertions（v0.3 基线）

- `text`: contains (default) or exact text comparison against page inner text.
- `url`: contains (default) or exact URL comparison.
- `visible`: target is visible.
- `not-visible`: target is not visible (hidden or absent).
- `count`: target count equals expected. Supported count locators: CSS, role (via accessibility tree, hidden nodes excluded), XPath, and text. Snapshot refs are rejected for counts; use a stable locator.

## DSL v0.4 业务结果断言

新增用例顶层 `dslVersion: "0.4"`，Schema 为 `schemas/test-case.v0.4.schema.json`。动作（15 个）与 v0.3 完全一致；断言扩展为 9 类，每类子 schema `additionalProperties: false`。

| 断言 | 字段 | 说明 |
| --- | --- | --- |
| `text` | `expected`, `mode?: contains\|equals\|regex` | 页面 innerText；`regex` 时 `expected` 为 1–200 字符有效正则 |
| `url` | `expected`, `mode?: contains\|equals\|regex` | 当前 URL；`regex` 约束同上 |
| `visible` / `not-visible` | `target` | 与 v0.3 一致（v0.4 不允许额外 `expected`/`mode` 字段） |
| `count` | `target`, `expected` | 与 v0.3 一致（v0.4 不允许 `mode` 字段） |
| `attribute` | `target`, `attribute`(1–64，`^[A-Za-z_][A-Za-z0-9_.:-]*$`), `expected: string\|number\|boolean`, `mode?: equals\|contains\|regex` | 通过 `page.evaluate` 读取 DOM 属性：`checked/selected` 返回布尔，`disabled/readonly/required/hidden/multiple/autofocus/open/async/defer/novalidate/autoplay/controls/loop/muted/default` 用 `hasAttribute` 返回布尔，其余 `getAttribute`（不存在为 `null`）；`target` 仅接受 `css:` 前缀或原始 CSS；属性名禁止 `on*` 事件属性与 `__proto__/prototype/constructor` |
| `form-value` | `target`, `expected: string\|string[]\|boolean\|number`, `mode?: equals\|contains\|regex` | 通过 `page.evaluate` 读取表单值：`input`（checkbox/radio 读 `checked` 布尔，其他读 `value`）、`textarea`（`value`）、`select`（单选 `value`，多选 `selectedOptions` 数组）；`target` 仅接受 CSS；元素缺失或不支持的表单元素明确失败 |
| `network-status` | `urlContains?`, `urlPattern?`, `method?`, `status?`(100–599), `statusRange?: {min,max}`, `stepId?` | 至少一个 URL 过滤条件、至少一个状态条件；数据来自本次执行已采集的 `network.response` 事件，可按 `method`（大小写不敏感）与 `stepId` 过滤；无匹配/状态不符/`monitor=false` 均判定失败并说明原因，不静默通过 |
| `response-field` | `urlContains?`, `urlPattern?`, `method?`, `path`(1–200，`^[A-Za-z0-9_$.\[\]]+$`), `expected?`, `mode?: equals\|contains\|regex\|exists\|type`, `valueType?: string\|number\|boolean\|object\|array` | 至少一个 URL 过滤条件；从本次执行 CDP 捕获的响应体解析 JSON，按受限 path（`data.items[0].name`）读取；`type` 需 `valueType`，其余需 `expected`（`contains/regex` 需字符串）；path 拒绝 `__proto__/prototype/constructor`；缺失字段、非 JSON、未捕获到响应体均明确失败 |

语义校验补充（`src/core/schema.ts`）：

- 正则长度 ≤ 200 且在 `validateTestCase()` 时编译，非法正则直接拒绝（不是执行期才报错）。
- `network-status` 缺少 URL 过滤条件或状态条件时由 schema `anyOf` 拒绝；`statusRange.min <= max`；`stepId` 必须引用已存在的步骤 ID。
- `response-field` 缺少 URL 过滤条件时由 schema `anyOf` 拒绝。
- `attribute` / `form-value` 的 `target` 仅支持 CSS：`role:`、`text:`/`text=`、`loc:`/`loc=`、`ref:`/`ref=`、`@`、`xpath:`/`xpath=`、`label:` 等在验证期直接报错，执行期也不会静默通过。

兼容性：

- `schemas/test-case.schema.json`（v0.3）保持不变；`dslVersion: "0.3"` 的用例按 v0.3 校验（v0.3 自身不允许 `dslVersion` 字段，校验器会先剥离该字段再校验并保留到结果中）。
- 未声明 `dslVersion` 的历史 v0.3 用例行为与错误消息保持不变；若断言中出现 v0.4 新增类型（`attribute`/`form-value`/`network-status`/`response-field`），校验器路由到 v0.4 并报 `must have required property 'dslVersion'`。
- v0.3 拒绝 `mode: "regex"` 与新增断言类型；其他 `dslVersion` 值报错 `dslVersion must be equal to one of the allowed values (allowed: 0.3, 0.4)`。
- `TestCase` 与 `TestResult` 增加可选 `dslVersion`；`computeCaseVersion()` 纳入该字段，v0.4 用例内容/断言变化会使 `caseVersion` 变化并触发 A4 重新执行/重新审批。

### 响应体捕获（仅内存，不落盘）

- Runner 在断言阶段前先调用 `inspector.collect()` 捕获断言前缓冲事件，再调用 `inspector.captureResponseBodies()`：对 `network.response` 事件（`resourceType` 为 `xhr`/`fetch` 或 `mimeType` 含 `json`）通过 `page.cdp("Network.getResponseBody", { requestId })` 读取响应体。
- 单次运行最多捕获 50 个响应体、每个最多 65,536 字符（超限截断并标记 `responseBodyTruncated`，不再 JSON 解析）；非字符串或 `base64Encoded: true` 跳过；解析后的对象仍经 `redactUnknown()` 脱敏。
- 捕获的响应体只存在于本次运行的 `AssertionContext.responseBodies`（断言可见）；在 `TestResult.events` 持久化/返回前由 `stripResponseBodies()` 剥离 `metadata.responseBody`/`responseBodyTruncated`，因此 `result.json`/`events.json` 不包含原始响应体。
- 读取失败不阻断执行，错误记录到监控错误（`page <label>: failed to read response body: ...`）。
- 真实 Ego 验证：本机 ego-browser 0.6.5.39 下 `page.evaluate` 自包含函数（属性/表单值读取）与 `Network.getResponseBody` 均可用（同一请求可重复读取响应体），`response-field` 已纳入 v0.4 交付；`smoke:p7-live` 生成的 v0.4 用例（含 `form-value` 断言）4/4 通过。

### A3 用例生成与断言强度标记

- A3 生成的新用例统一带 `dslVersion: "0.4"`：写入类功能用例生成 `form-value`（回填输入值）断言，空提交/超长输入异常与边界用例生成 `form-value`（输入清空/保留）断言，P-CYCLE 用例保留写入后文本再读 `text` 断言，UX 用例保留 `visible`。
- 非 UX 维度用例若所有断言均为结构断言（`visible`/`not-visible`/`count`），用例标签追加 `onlyStructuralAssertions`；A5（P7.1 阶段 5）据此（或依据 `result.json` 断言类型）判定 `unverified_business`，此类用例不被当作业务通过，P0/P1 阻断、其他披露并生成可补测缺口请求补充业务断言。

## Result persistence

`FileResultStore` (`src/storage/run-store.ts`) writes one directory per run:

```text
artifacts/runs/<project>/<runId>/
  result.json          # { schemaVersion: "autoqa.run.v1", runId, savedAt, result }
  evidence-index.json  # { schemaVersion: "autoqa.run.v1", runId, caseId, savedAt, evidence }
```

`autoqa run` persists to `artifacts/runs` by default; use `--results-dir <dir>` to change the root. Results stored by the runner are already redacted.

## Rules

- Destructive actions must be explicitly marked with `risk: destructive` and require an execution policy approval.
- A successful browser action is not a successful test; assertions are required for meaningful pass/fail outcomes.
- Evidence (screenshot and semantic snapshot) is captured by the runner when `evidenceDir` is provided.
