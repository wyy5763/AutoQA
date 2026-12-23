# Test case DSL v0.3

A test case is portable JSON validated against `schemas/test-case.schema.json` by `src/core/schema.ts` (Ajv, `additionalProperties: false`, unique step ids). Browser-specific selectors are expressed as target strings and interpreted only by the Ego adapter (see `src/ego/targets.ts`). Ego is not Playwright, so only Ego locator forms are supported.

```json
{
  "id": "LOGIN-001",
  "title": "Valid user can sign in",
  "project": "demo",
  "environment": "test",
  "priority": "P0",
  "risk": "safe",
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
    { "type": "url", "expected": "/dashboard", "mode": "contains" },
    { "type": "text", "expected": "工作台", "mode": "contains" },
    { "type": "visible", "target": "css=#welcome" },
    { "type": "count", "target": "role:button", "expected": 2 }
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

## Assertions

- `text`: contains (default) or exact text comparison against page inner text.
- `url`: contains (default) or exact URL comparison.
- `visible`: target is visible.
- `not-visible`: target is not visible (hidden or absent).
- `count`: target count equals expected. Supported count locators: CSS, role (via accessibility tree, hidden nodes excluded), XPath, and text. Snapshot refs are rejected for counts; use a stable locator.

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
