# Test case DSL v0.1

A test case is portable JSON. Browser-specific selectors are expressed as target strings and interpreted only by the Ego adapter.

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
    { "id": "S2", "action": "fill", "target": "label:用户名", "value": "qa-user" },
    { "id": "S3", "action": "fill", "target": "label:密码", "value": "${QA_PASSWORD}" },
    { "id": "S4", "action": "click", "target": "role:button[name=登录]" }
  ],
  "assertions": [
    { "type": "url", "expected": "/dashboard", "mode": "contains" },
    { "type": "text", "expected": "工作台", "mode": "contains" }
  ]
}
```

## Initial supported actions

- `goto`: navigate to an absolute URL or a path resolved against runner baseUrl.
- `click`: click a target through the adapter.
- `fill`: fill a target with a string value.
- `wait`: wait until page text contains the target.

## Initial assertions

- `text`: contains (default) or exact text comparison.
- `url`: contains (default) or exact URL comparison.
- `visible`: target is visible.
- `not-visible`: target is not visible.
- `count`: target count equals expected.

## Rules

- Never store real passwords or tokens in case JSON. Resolve secrets from environment variables in a later secrets module.
- Destructive actions must be explicitly marked with `risk: destructive` and require an execution policy approval.
- A successful browser action is not a successful test; assertions are required for meaningful pass/fail outcomes.
