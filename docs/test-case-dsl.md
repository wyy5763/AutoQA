# Test case DSL v0.2

A test case is portable JSON. Browser-specific selectors are expressed as target strings and interpreted only by the Ego adapter (see `src/ego/targets.ts`). Ego is not Playwright, so only Ego locator forms are supported.

```json
{
  "id": "LOGIN-001",
  "title": "Valid user can sign in",
  "project": "demo",
  "environment": "test",
  "priority": "P0",
  "risk": "safe",
  "steps": [
    { "id": "S1", "action": "goto", "value": "/login" },
    { "id": "S2", "action": "fill", "target": "css=#username", "value": "qa-user" },
    { "id": "S3", "action": "fill", "target": "css=#password", "value": "${QA_PASSWORD}" },
    { "id": "S4", "action": "click", "target": "role:button[name=\"登录\"]" }
  ],
  "assertions": [
    { "type": "url", "expected": "/dashboard", "mode": "contains" },
    { "type": "text", "expected": "工作台", "mode": "contains" },
    { "type": "visible", "target": "css=#welcome" },
    { "type": "count", "target": "role:button", "expected": 2 }
  ]
}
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

- `goto`: navigate to an absolute URL or a path resolved against runner `baseUrl`.
- `click`: click a target through the adapter.
- `fill`: fill a target with a string value.
- `wait`: poll page text until it contains the target (bounded by `timeoutMs`, default 10s).

## Assertions

- `text`: contains (default) or exact text comparison against page inner text.
- `url`: contains (default) or exact URL comparison.
- `visible`: target is visible.
- `not-visible`: target is not visible (hidden or absent).
- `count`: target count equals expected. Supported count locators: CSS, role (via accessibility tree, hidden nodes excluded), XPath, and text. Snapshot refs are rejected for counts; use a stable locator.

## Rules

- Never store real passwords or tokens in case JSON. `${ENV_NAME}` placeholders are documented for a future secrets module and are not resolved yet.
- Destructive actions must be explicitly marked with `risk: destructive` and require an execution policy approval.
- A successful browser action is not a successful test; assertions are required for meaningful pass/fail outcomes.
- Evidence (screenshot and semantic snapshot) is captured by the runner when `evidenceDir` is provided.
