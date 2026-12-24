# Coverage gap analysis and supplemental cases (P5 / P5.1 / P5.2 / P5.3 / P5.3.1)

P5 migrates the tester-bak coverage workflow (`tools/lib/coverage-core.js`, `tools/coverage-gap.js`, `tools/supplement-cases.js`) into AutoQA as a pure, engine-independent module under `src/coverage/`. P5.1 upgrades the engine with three coverage dimensions, step/assertion-level matching, data-integrity validation, an advisory semantic-matching layer, and a conservative supplemental risk policy. P5.2 refines coverage accuracy with multi-case aggregation, latest-execution-record selection, configurable coverage policies (execution/pass strategies and denominators) and requirement→feature→case three-layer associations. P5.3 makes coverage **trustworthy and reviewable**: explicit trust policies, typed mappings with review status and evidence, generalized-label protection, a unified execution-record model + Run Store, five trusted metrics with fixed denominators, formal-statistic gating, and JSON/Markdown/HTML reports with a human review queue. P5.3.1 tightens the defaults and history guarantees: conservative default trust policy (text similarity and legacy execution fields are untrusted unless explicitly enabled), higher step/assertion threshold (`0.65`), broader generalized/table-label protection, and a Run Store that never overwrites an existing execution history record with a duplicate `runId`.

The analyzer consumes AutoQA feature maps produced by `autoqa explore` (or legacy tester-bak `page-baseline.json` files) plus requirements and test cases, and emits:

- a machine-readable coverage-gap report (`CoverageReport`), Chinese Markdown report and optional self-contained HTML report;
- dry-run supplemental test-case candidates (`SupplementalCasesReport`) and Markdown candidates.

No browser runtime is required for coverage analysis or candidate generation.

## Inputs

| Input | Accepted shapes |
| --- | --- |
| Feature map (`--feature-map`) | AutoQA `feature-map.json` (`{ project, env, pages, features }`) or tester-bak `page-baseline.json` (`{ project, env, features }`) |
| Requirements (`--requirements`) | `[{ id, title, source?, note?, cases? }]`, `{ project, env, requirements, cases? }`, or a tester-bak `test-matrix.json` (both `requirements` and `cases` are loaded) |
| Cases (`--cases`, repeatable, file or directory) | AutoQA Test DSL case JSON files (steps/assertions are extracted for matching), case arrays, tester-bak matrix files (`{ cases: [...] }`); directories are scanned recursively for `*.json` (skipping `node_modules` and dot directories) |
| Aliases (`--alias-config`) | `{ "aliases": { "批量审批": ["提交审核"] }, "excludePatterns": ["^忽略"] }` or a raw alias map |
| Semantic suggestions (`--semantic-suggestions`) | Advisory AI suggestions: `[{ featureId, caseId, confidence, reason?, source?, requirementId?, confirmed? }]`, or `{ suggestions: [...] }` / `{ matches: [...] }` |
| Coverage policy (`--policy`) | `{ policy: { executionStrategy, passStrategy, executionDenominator, passDenominator } }` or a bare policy object; invalid enum values throw, unknown keys warn |
| Mappings (`--mappings`) | Array of mapping inputs (`{ featureId, caseId, mappingType?, mappingConfidence?, mappingEvidence?, source?, reviewStatus?, confirmedBy?, confirmedAt?, reason? }`) or `{ mappings: [...] }`; invalid entries are skipped with a warning |
| Execution records (`--executions`, repeatable) | Array of `TestExecutionRecord` (`{ runId, caseId, status, startedAt, featureIds?, engine?, source?, evidence?, ... }`), or `{ records: [...] }` / `{ executions: [...] }`; invalid entries are skipped with a warning |
| Runs dir (`--runs-dir`) | AutoQA results directory (e.g. `artifacts/runs`) scanned recursively for `result.json` (persisted `{ result }` wrappers or raw results); each run is converted to an execution record with `source: "autoqa"` |

Case/requirement links are merged bidirectionally: `requirement.cases` and `case.req` both contribute to the same relationship. Only case ids that actually exist in the case library count as linked cases (see integrity validation below). Duplicate case ids are ignored with a warning.

## Commands

```bash
# Analyze coverage gaps from a feature map, requirements and/or cases
npm run cli -- coverage \
  --feature-map artifacts/explorer/feature-map.json \
  --requirements cases/test-matrix.json \
  --cases cases/ \
  --out artifacts/coverage/coverage-gap.json \
  --md artifacts/coverage/coverage-gap.md

# Show the full report JSON on stdout (files are still written)
npm run cli -- coverage --feature-map feature-map.json --requirements matrix.json --json

# Attach advisory AI semantic suggestions (unconfirmed suggestions only go to review queue)
npm run cli -- coverage \
  --feature-map feature-map.json \
  --requirements matrix.json \
  --semantic-suggestions semantic-suggestions.json \
  --out artifacts/coverage/coverage-gap.json

# Generate dry-run supplemental candidates from an existing gap report
npm run cli -- supplement \
  --gap artifacts/coverage/coverage-gap.json \
  --out artifacts/coverage/supplemental-cases.json \
  --md artifacts/coverage/supplemental-cases.md

# Apply a coverage policy file (CLI strategy flags override file values)
npm run cli -- coverage \
  --feature-map feature-map.json \
  --requirements matrix.json \
  --policy coverage-policy.json \
  --execution-strategy any \
  --pass-strategy all-executed \
  --execution-denominator mapped \
  --pass-denominator executed

# Or analyze + generate candidates in one step (same coverage inputs)
npm run cli -- supplement \
  --feature-map feature-map.json \
  --requirements test-matrix.json \
  --include-ambiguous \
  --max 10

# P5.3: trusted analysis with explicit mappings, execution records / Run Store
# and a self-contained HTML report
npm run cli -- coverage \
  --feature-map feature-map.json \
  --requirements test-matrix.json \
  --mappings mappings.json \
  --executions executions.json \
  --runs-dir artifacts/runs \
  --allow-text-similarity false \
  --allow-legacy-executions false \
  --out artifacts/coverage/coverage-gap.json \
  --md artifacts/coverage/coverage-gap.md \
  --html artifacts/coverage/coverage-gap.html
```

### `autoqa coverage` options

| Option | Description |
| --- | --- |
| `--feature-map <file>` | Feature map / page baseline JSON |
| `--requirements <file>` | Requirements JSON or tester-bak `test-matrix.json` |
| `--cases <path>` | Case file or directory (repeatable) |
| `--alias-config <file>` | Alias and exclusion pattern config |
| `--semantic-suggestions <file>` | Advisory semantic matching suggestions (never auto-accepted) |
| `--semantic-threshold <n>` | Confidence threshold for high-priority review items, default `0.8` |
| `--mappings <file>` | Explicit mapping inputs (human/import/AI review records); merged with deterministic mappings |
| `--executions <file>` | Execution record file (repeatable); takes precedence over legacy `lastResult`/`lastExecuted` |
| `--runs-dir <dir>` | AutoQA results directory whose runs are converted into execution records (`source: "autoqa"`) |
| `--allow-text-similarity <bool>` | Whether high-scoring text similarity may produce confirmed mappings, default `true` |
| `--text-similarity-threshold <n>` | Minimum text similarity for a confirmed mapping, default `0.72` |
| `--allow-step-assertion <bool>` | Whether step/assertion matches may produce confirmed mappings, default `true` |
| `--step-assertion-threshold <n>` | Minimum step/assertion score for a confirmed mapping, default `0.55` |
| `--allow-legacy-executions <bool>` | Whether legacy `lastResult`/`lastExecuted` counts as trusted execution evidence, default `true` |
| `--policy <file>` | Coverage policy JSON (strategies and denominators) |
| `--execution-strategy <s>` | Execution aggregation: `any` (default), `all`, `majority`, `primary` |
| `--pass-strategy <s>` | Pass aggregation: `any`, `all` (default), `all-executed`, `majority`, `primary` |
| `--execution-denominator <d>` | Execution rate denominator: `considered` (default), `mapped` |
| `--pass-denominator <d>` | Pass rate denominator: `considered` (default), `mapped`, `executed` |
| `--exclude <regex>` | Extra feature exclusion regex (repeatable, comma-separated allowed) |
| `--include-noise` | Include default noise features (logout, logo, pagination, ...) |
| `--covered-threshold <n>` | Covered threshold, default `0.72` |
| `--mapped-threshold <n>` | Mapped threshold, default `0.55` |
| `--ambiguous-threshold <n>` | Ambiguous threshold, default `0.45` |
| `--requirement-threshold <n>` | Requirement ↔ feature link threshold, default `0.6` |
| `--project <name>` / `--env <name>` | Metadata overrides |
| `--out <file>` / `--md <file>` | Outputs; default `artifacts/coverage/coverage-gap.{json,md}` |
| `--html <file>` | Optional self-contained HTML report (`coverage` only) |
| `--json` | Print the full coverage report JSON |

At least one of `--feature-map`, `--requirements`, `--cases` is required. Thresholds must be between `0` and `1`.

### `autoqa supplement` options

| Option | Description |
| --- | --- |
| `--gap <file>` | Existing `coverage-gap.json` (skip analysis) |
| `--feature-map` / `--requirements` / `--cases` etc. | Direct analysis mode; same options as `coverage` |
| `--prefix <prefix>` | Candidate id prefix, default `TC-SUP` |
| `--include-ambiguous` | Also generate candidates for `AMBIGUOUS` / `MAPPED` features |
| `--max <n>` | Limit candidate count (`0` = unlimited) |
| `--out <file>` / `--md <file>` | Outputs; default `artifacts/coverage/supplemental-cases.{json,md}` |
| `--json` | Print the candidate report JSON |

Candidate generation is **dry-run only**: it writes candidate JSON/Markdown and never modifies existing case files or matrices.

## Coverage status model and thresholds

| Status | Meaning | Default handling |
| --- | --- | --- |
| `COVERED` | Feature strongly matches an existing case | No supplement |
| `MAPPED` | Weak case match; needs human confirmation | Not auto-supplemented |
| `AMBIGUOUS` | Score below mapped threshold; risk of wrong mapping | Human review; optional candidate via `--include-ambiguous` |
| `GAP` | Feature exists but neither requirement nor case matches | Candidate generated |
| `REQUIREMENT_WITHOUT_CASE` | Feature matches a requirement that has no linked case | Candidate generated |

Requirement-side results also flag:

- `withoutCases`: the requirement has no existing linked case (ids listed in `requirement.cases` that do not exist in the case library do not count);
- `notObserved`: the requirement is not observed in the feature baseline (possible collapsed entry, permission, unvisited route, or backend-only capability);
- `missingCaseIds`: declared case ids that are not present in the case library.

## Three coverage dimensions (P5.1 / P5.2)

Text similarity alone is a **mapping** signal, not proof of test execution or success. Reports keep the three dimensions separate:

| Dimension | Definition | Summary fields |
| --- | --- | --- |
| Feature mapping coverage | Features matched to existing cases (`COVERED + MAPPED`) / considered features | `mappingRate` (`coverageRate` kept for compatibility), `strictMappingRate` (`strictCoverageRate`) |
| Test execution coverage | Mapped features satisfying `executionStrategy` over all linked cases / denominator per `executionDenominator` (`considered` default, or `mapped`) | `executionRate`, `executedFeatures`, `notExecutedFeatures` |
| Test pass coverage | Mapped features satisfying `executionStrategy` and `passStrategy` over all linked cases / denominator per `passDenominator` (`considered` default, `mapped` or `executed`) | `passRate`, `passedFeatures`, `failedFeatures` |

Per-feature fields: `executed`, `passed`, `executionResult`, `executionAt`, `executionStatus` (`passed` / `failed` / `unknown` / `not-executed` / `partial` / `not-mapped`), `matchedCaseIds`, `matchedRequirementIds`, and `executionSummary`.

- Execution data is selected from `executions[]` / legacy `lastResult`/`lastExecuted` using the latest-record rules in P5.2 below; non-empty `executions` without any result counts as executed with outcome `unknown`.
- Pass/fail normalization accepts `PASS`/`PASSED`/`SUCCESS`/`OK`/`通过`/`成功` as passed and `FAIL`/`FAILED`/`ERROR`/`BLOCKED`/`BROKEN`/`不通过`/`失败`/`阻塞` as failed; other values are `unknown`.
- Only mapped features (`COVERED` / `MAPPED`) can be executed/passed; unmapped features report `executionStatus: "not-mapped"`.

## Coverage policy and multi-case aggregation (P5.2)

A feature can be linked to **multiple cases** (many-to-many). Linked cases are `matchedCaseIds`: the primary `bestCase`, every `caseMatches` entry with `score >= mappedThreshold`, and confirmed semantic mappings (`matchSource: "semantic"`). Execution and pass dimensions are aggregated over all linked cases according to `report.policy`:

```json
{
  "executionStrategy": "any",
  "passStrategy": "all",
  "executionDenominator": "considered",
  "passDenominator": "considered"
}
```

These defaults preserve P5.1 single-case semantics. Policy values are resolved by `resolveCoveragePolicy(options.policy)`; invalid values throw `Invalid coverage policy: ... must be one of ...`. The policy comes from `--policy <file>` and/or CLI flags; CLI flags override file values.

### Execution strategies (`executionStrategy`)

Let `N = linkedCases`, `E = executedCases` (cases with any execution record), `P = passedCases`, `F = failedCases`, `U = unknownCases`, `NE = notExecutedCases = N - E`, and `primary` = the `bestCase` record (or first linked case).

| Value | `executed = true` when |
| --- | --- |
| `any` (default) | `E > 0` |
| `all` | `E === N` |
| `majority` | `E * 2 > N` (strict majority of all linked cases) |
| `primary` | the primary case has execution data |

### Pass strategies (`passStrategy`)

`passed` is always `executed && passSatisfied`, so pass coverage can never exceed execution coverage.

| Value | `passSatisfied = true` when |
| --- | --- |
| `any` | `P > 0` |
| `all` (default) | `E === N && P === N` (all linked cases executed and passed) |
| `all-executed` | `E > 0 && F === 0 && U === 0` (all executed cases passed; unexecuted linked cases are allowed) |
| `majority` | `P * 2 > N` (strict majority of all linked cases passed) |
| `primary` | the primary case is executed and passed |

### `executionStatus`

| Status | Condition |
| --- | --- |
| `not-mapped` | Feature is not `COVERED`/`MAPPED`, or has no linked existing case |
| `not-executed` | Mapped, `executed = false`, `E === 0` |
| `partial` | Not `executed` but `E > 0` (strategy requires more coverage), or `executed` but not `passed` with no failed/unknown case due to unexecuted linked cases (`NE > 0`) |
| `passed` | `executed && passed` |
| `failed` | `executed && !passed && F > 0` |
| `unknown` | `executed && !passed`, no failed case, `U > 0` |

`executionSummary` on each feature: `{ linkedCases, executedCases, passedCases, failedCases, unknownCases, notExecutedCases, executionStrategy, passStrategy }`. `executionResult` is the primary case's latest result (falling back to the first linked case with a result); `executionAt` is the latest valid execution timestamp among linked cases. `notExecutedFeatures` counts mapped features with `executed = false` (including `partial`), so `executedFeatures + notExecutedFeatures = mapped feature count`; `failedFeatures` counts `executionStatus = "failed"`.

### Denominators

`mappingRate`/`strictMappingRate` always use `consideredFeatures` as denominator (`coverageRate`/`strictCoverageRate` remain compatibility aliases).

| Policy | Denominator |
| --- | --- |
| `executionDenominator: "considered"` (default) | `consideredFeatures` |
| `executionDenominator: "mapped"` | `COVERED + MAPPED` features |
| `passDenominator: "considered"` (default) | `consideredFeatures` |
| `passDenominator: "mapped"` | `COVERED + MAPPED` features |
| `passDenominator: "executed"` | `executedFeatures` (pass rate among executed features) |

Rates are `0` when the denominator is `0`.

### Latest execution record selection

When a case has multiple execution records, the analyzer picks one record from `executions[]` plus the legacy `lastResult`/`lastExecuted` pair:

1. **Explicit time wins**: records with a valid timestamp (`executions[].executedAt`, else `executions[].date`, or case-level `lastExecuted` for the legacy record) are compared by timestamp; the newest wins. Dates accept `YYYY-MM-DD`/`YYYY/MM/DD` or ISO-like timestamps.
2. **Execution ID breaks ties / orders undated records**: a non-null `executions[].runId` beats records without one; run ids are compared naturally (e.g. `run-10` > `run-2`).
3. **Array order is the last fallback**: later `executions[]` entries win; the legacy `lastResult` candidate uses index `-1`, so a dated or `runId`-bearing execution record always beats stale `lastResult`.

The selected record supplies `lastResult`/`outcome`/`executedAt`/`runId` (exposed on `CoverageCaseMatch`). If the selected execution record has no `result`, the legacy `lastResult` is used as a compatibility fallback; if neither has a result, the case is `executed` with outcome `unknown`. A non-empty `executions[]` or `lastExecuted` marks the case as executed. `parseCoverageCase()` parses `executions[].executedAt`, `executions[].runId` and case-level `lastExecuted` alongside the legacy fields.

### Requirement → feature → case three-layer links

- `feature.matchedRequirementIds`: requirement ids whose direct requirement score `>= requirementThreshold`, plus requirements referenced by any linked case (`case.req` of a case in `matchedCaseIds`) that exists in the requirements list.
- `requirement.linkedCases`: `{ id, title, executed, outcome, passed, lastResult, executedAt }[]` for every existing case linked via `requirement.cases` or `case.req` (merged, deduplicated).
- `requirement.matchedFeatures`: features whose `matchedRequirementIds` contains the requirement, sorted by requirement score (top 5).
- A requirement counts as `observedInBaseline` when `matchedFeatures` is non-empty (direct score `>= requirementThreshold` or linked via a mapped feature's matched case); `notObserved = !withoutCases && !observedInBaseline`; `bestPageFeatureScore` is the best direct requirement score.

## Trusted mappings and human review (P5.3)

Coverage is only as trustworthy as the feature↔case links behind it. P5.3 replaces implicit text matching with **typed mappings** that carry evidence, source and review status:

| `mappingType` | Priority | Default source | Description |
| --- | --- | --- | --- |
| `requirement-id` | 6 | `system` | Feature explicitly links a requirement (`requirementIds` / `requirementId`); every existing case in `requirement.cases` becomes a **confirmed** mapping with confidence `1` (`requirement-link` evidence) |
| `manual` | 5 | `user` | Human/imported mapping from `--mappings` |
| `step-match` | 4 | `system` | Deterministic match whose winning source is case `stepTexts` |
| `assertion-match` | 3 | `system` | Deterministic match whose winning source is case `assertionTexts` |
| `text-similarity` | 2 | `system` | Deterministic match from case id/title/tags/requirement/execution text |
| `semantic-suggestion` | 1 | `ai` | Advisory semantic suggestion (pending unless explicitly confirmed) |

`source` is normalized (`system` / `user` / `ai` / `import`; aliases `human`/`manual`/`reviewer` → `user`, `llm`/`model`/`semantic` → `ai`, `imported`/`external` → `import`, default `user`). `reviewStatus` is `confirmed` / `pending` / `rejected`; when omitted it defaults to `pending` for `source: "ai"` and `confirmed` otherwise. `mappingConfidence` defaults to `1`, is clamped to `[0, 1]` and stored with 3 decimals. `confirmedBy`/`confirmedAt` are trimmed strings or `null`.

### Trust policy

Reports embed `trustPolicy` and `lineage`. P5.3.1 conservative defaults:

```json
{
  "allowTextSimilarity": false,
  "textSimilarityThreshold": 0.72,
  "allowStepAssertion": true,
  "stepAssertionThreshold": 0.65,
  "allowLegacyExecutions": false
}
```

Plain title/tag text similarity is **not trusted by default**; legacy `lastResult`/`executions[]` fields are **not counted as trusted execution evidence by default**. Legacy projects can opt in explicitly with `--allow-text-similarity true` and/or `--allow-legacy-executions true` (or `CoverageOptions.trustPolicy`). Step/assertion matching stays enabled by default but requires a stricter `0.65` threshold.

`resolveTrustPolicy()` validates booleans and `0..1` thresholds and throws `Invalid trust policy: <key> must be ...`.

Deterministic mappings are built per feature:

1. `requirement-id` links from explicit `feature.requirementIds` (see feature normalization) are always confirmed.
2. `step-match` / `assertion-match` are **confirmed** only when `allowStepAssertion` is true, `score >= stepAssertionThreshold` and `score >= mappedThreshold`; otherwise they become **pending** when `score >= mappedThreshold` (the evidence description notes "低于可信阈值，待人工确认" or that the trust policy disabled step/assertion auto-mapping) and are dropped below `mappedThreshold`.
3. All other deterministic matches are `text-similarity` and are **confirmed** only when the feature label is not generalized, `allowTextSimilarity` is true, `score >= textSimilarityThreshold` and `score >= mappedThreshold`; otherwise they are **pending** (or dropped below `mappedThreshold`). For generalized labels the evidence type is `generalized-label` with description "功能标签「X」为泛化标签，文本相似度 0.xx 不作为可信映射".
4. Explicit mappings (`--mappings`) are validated (`featureId`/`caseId` required, unknown feature/case ids raise integrity errors, invalid entries are skipped with warnings) and merged with deterministic mappings for the same feature.

### Generalized-label protection

`isGeneralizedLabel(label)` returns true for: empty labels, pure digits, labels of length ≤ 1, a built-in generic vocabulary (`查看`/`查看详情`/`详情`/`首页`/`主页`/`返回`/`更多`/`按钮`/`操作`/`编辑`/`删除`/`新增`/`保存`/`提交`/`确认`/`查询`/`搜索`/`筛选`/`导出`/`导入`/`下载`/`上传`/`登录`/`退出`/`关闭`/`新建`/`列表`/`表格`/`菜单`/`页签`/`链接`/`输入`/`输入框`/`接口`/`是`/`否`/`上一页`/`下一页`, generic table/column labels `状态`/`类型`/`名称`/`标题`/`时间`/`日期`/`排序`/`序号`/`编号`/`备注`/`描述`/`内容`/`结果`/`原因`/`上传者`/`上传时间`/`创建时间`/`更新时间`/`操作人`/`作品名称`/`评分`/`票数`, and English equivalents such as `view`/`detail`/`home`/`index`/`button`/`btn`/`menu`/`link`/`tab`/`input`/`ok`/`confirm`/`save`/`submit`/`delete`/`search`/`export`/`login`/`logout`/`id`/`name`/`title`/`type`/`status`/`time`/`date`/`remark`/`description`/`result`/`reason`...), or a generic word followed by a control-type suffix (`按钮`/`菜单`/`链接`/`页签`/`输入框`/`控件`/`button`/`btn`/`menu`/`link`/`tab`/`input`). A feature whose label is generalized cannot be classified `COVERED`/`MAPPED` from text similarity alone: if it would otherwise be mapped it is downgraded to `AMBIGUOUS` (reason explains the generalized label and candidate cases), and `trust` only becomes mapped through a confirmed explicit mapping (or requirement link).

### Merging and precedence

For the same `featureId` + `caseId`, `mergeFeatureMappings()` keeps the best mapping: `confirmed` > `pending` > `rejected`, then mapping-type priority, then confidence. Mappings are emitted sorted by the same order and case id. A feature with any **confirmed** mapping that is not already `COVERED`/`MAPPED` is promoted to `MAPPED` (reason `已确认映射到用例 <caseId>（<type label>）`); confirmed mapping case ids are added to `matchedCaseIds`, and confirmed mappings drive the trusted execution evaluation. Semantic suggestions write `semantic-suggestion` mappings: `pending` by default, `confirmed` only with `confirmed: true`.

`mappingSummary` aggregates all feature mappings: `{ total, confirmed, pending, rejected, confirmedFeatures, pendingFeatures, byType, bySource }`.

## Unified execution records and Run Store (P5.3)

P5.3 introduces an engine-independent execution record:

```json
{
  "runId": "2026-12-23T02-00-00-000Z-TC-001-ab12",
  "caseId": "TC-001",
  "featureIds": [],
  "status": "passed",
  "startedAt": "2026-12-23T02:00:00.000Z",
  "finishedAt": "2026-12-23T02:00:02.000Z",
  "durationMs": 2000,
  "engine": "ego",
  "source": "autoqa",
  "evidence": [{ "type": "screenshot", "uri": "artifacts/..." }],
  "batchId": "nightly",
  "project": "my-project",
  "title": "Login smoke",
  "failureReason": "[root-cause] ...",
  "environment": { "baseUrl": "https://staging.example", "browser": "chromium" }
}
```

- **Status normalization**: `pass`/`passed`/`passes`/`success`/`succeeded`/`ok`/`通过`/`成功` → `passed`; `fail`/`failed`/`failure`/`blocked`/`broken`/`不通过`/`失败`/`阻塞` → `failed`; `error`/`errored`/`exception`/`crash`/`异常`/`错误` → `error`; `skip`/`skipped`/`ignored`/`跳过`/`忽略` → `skipped`; any other non-empty value → `unknown`. Invalid records (missing `runId`/`caseId`/`startedAt`/`status`) are rejected.
- **Source normalization**: `autoqa`, `import` (`imported`/`external`), `legacy`, everything else `unknown`. `engine` defaults to `ego`.
- **Evidence types**: `screenshot`, `console`, `network`, `log` (`snapshot` → `log`), `video` (`trace` → `video`).
- **`recordFromTestResult(result, options)`** converts an AutoQA `TestResult`: `passed` → `passed`; `skipped`/`blocked` → `skipped`; failures with an `error` and no failed assertion/diagnosis → `error`; otherwise `failed`. `failureReason` prefers `diagnosis` (`[category] summary`), then `error`, then the first failed assertion message, then the first failed/blocked step message. Evidence includes result evidence (snapshot → `log`, trace → `video`), the first 5 failing/HTTP ≥ 400 network events, the first 5 console/page errors, and an events log entry when events exist and `eventsUri` is supplied. `source` defaults to `autoqa`.
- **Latest record ordering**: `compareExecutionRecords()` compares explicit timestamps (`finishedAt`, else `startedAt`), then source priority `autoqa` > `import` > `legacy` > `unknown`, then natural `runId` order. `parseExecutionTimestamp()` accepts `YYYY-MM-DD`, `YYYY/MM/DD` and ISO-like timestamps.

### Run Store

`ExecutionRecordStore` (in `src/coverage/execution/run-store.ts`) mirrors `FileResultStore` conventions and persists one record per run:

```text
<runsDir>/
  <project | "default">/
    <runId>/
      execution-record.json   # { schemaVersion: "autoqa.execution-record.v1", savedAt, record }
```

- `save(record)` normalizes/validates the record (invalid input throws), then **protects execution history**:
  - if `execution-record.json` already exists for the same project + `runId` with an identical normalized record and schema version, the save is idempotent and returns the existing path without rewriting the file (preserving original `savedAt`);
  - if an existing record differs (status, case, evidence, timestamps...), it throws `Duplicate execution runId "<runId>": refusing to overwrite existing execution record at <path>` and leaves the file untouched;
  - otherwise it writes `execution-record.json` and returns `{ runId, caseId, project, recordPath, record }`.
- `list(filter)` scans recursively for `execution-record.json` (skipping `node_modules` and dot directories), does **not** silently drop duplicate `runId` files (so cross-project/manual duplicates remain visible and trigger `DUPLICATE_EXECUTION_RUN_ID` in integrity validation), supports `project`, `batchId`, `caseId`, `featureId` (matches `featureIds`), `status`, `source`, `since`/`until` (compared against `startedAt ?? finishedAt`; invalid filter timestamps throw), and returns records sorted by `compareExecutionRecords()`. Helpers: `saveExecutionRecords(records, baseDir, options?)`, `listExecutionRecords(baseDir, filter?)`.
- `loadExecutionRecordsFromRunsDir(runsDir)` is the bridge from existing AutoQA runs: it scans `result.json` files, accepts persisted `{ result }` wrappers or bare `TestResult`s, takes `runId` from the record, `result.runId` or the run directory name, attaches sibling `events.json` as `eventsUri`, and converts each run via `recordFromTestResult(..., { source: "autoqa" })`. Unparseable files/non-run entries are skipped and reported in `warnings`. When two persisted runs share a `runId`, it adds a warning (`duplicate runId ...; keeping both for integrity validation`) and returns both records so formal statistics are blocked by `DUPLICATE_EXECUTION_RUN_ID`.

### Effective execution and legacy fallback

For each case, execution evidence is evaluated in this order:

1. Records from `executionRecords`/`--executions`/`--runs-dir` are grouped by `caseId`; records from `source: "unknown"`, untrusted sources (see below), or with time anomalies (`startedAt`/`finishedAt` unparseable or `finishedAt < startedAt`) are excluded. The latest valid record becomes the case's effective execution.
2. `legacy` records coming from case `executions[]` / `lastResult` / `lastExecuted`:

| `source` | Trusted when |
| --- | --- |
| `autoqa` / `import` supplied as `--executions` | time must be valid (not a time anomaly) |
| `legacy` supplied as `--executions` | `allowLegacyExecutions === true` and time must be valid |
| implicit legacy fallback (`executions[]`/`lastResult`/`lastExecuted` from case files) | `allowLegacyExecutions === true` and the legacy snapshot is executed |

`source: "unknown"`, untrusted `legacy` records and time anomalies are excluded from effective execution and reported under `UNTRUSTED_EXECUTION_SOURCE` / `EXECUTION_TIME_ANOMALY`. When `--allow-legacy-executions false`, cases without trusted records are treated as `not-executed` (not trusted), while `legacyCases`/`legacyTrustedCases` in `executionDataSummary` still report how many cases carry legacy results. Any valid trusted record overrides the legacy fallback. The original legacy snapshot remains available on `caseExecutions[]` (`legacyExecuted`, `legacyOutcome`, `legacyLastResult`, `legacyExecutedAt`).

`executionDataSummary`: `{ totalRecords, trustedRecords, untrustedRecords, bySource, legacyCases, legacyTrustedCases, orphanRecords, timeAnomalyRecords }`.

## Five trusted coverage metrics (P5.3)

P5.3 reports five metrics with fixed denominators (`report.summary.metricDenominators`) so numbers are comparable across runs:

| Metric | Summary field | Formula | Denominator |
| --- | --- | --- | --- |
| Mapping coverage | `mappingCoverage` | `trust.mapped` features / considered features | `consideredFeatures` |
| Execution coverage | `executionCoverage` | features with `trust.executed` / considered features | `consideredFeatures` |
| Feature pass coverage | `featurePassCoverage` | features with `trust.passed` / considered features | `consideredFeatures` |
| Case execution coverage | `caseExecutionCoverage` | executed cases (`passed + failed + error + unknown`) / all cases | `totalCases` |
| Executed case pass rate | `executedCasePassRate` | passed cases / executed cases | `executedCases` |

- A feature is **trusted-mapped** (`trust.mapped`) when it has at least one confirmed mapping to an existing case; trusted execution/pass are aggregated over those confirmed cases only, using `policy.executionStrategy`/`policy.passStrategy` (defaults `any`/`all`).
- `feature.trust`: `{ mapped, confirmedCaseIds, pendingCaseIds, rejectedCaseIds, executed, passed, executionStatus, executionSummary, failingCaseIds, unknownCaseIds, skippedCaseIds, pendingReview }`; `executionStatus` is one of `passed`/`failed`/`error`/`unknown`/`skipped`/`partial`/`not-executed`/`not-mapped`.
- Case status comes from the effective execution (`passed`/`failed`/`error`/`skipped`/`unknown`/`not-executed`); `skipped` cases are not counted as executed (`executed = status !== "skipped"`), and per-case totals are in `summary.totals`.
- `summary.totals`: `{ totalFeatures, mappedFeatures, unmappedFeatures, executedFeatures, passedFeatures, failedFeatures, errorFeatures, notExecutedFeatures, pendingMappingFeatures, totalCases, mappedCases, executedCases, passedCases, failedCases, errorCases, skippedCases, unknownCases, notExecutedCases }` (feature execution/pass/notExecuted use the trusted evaluation). Legacy compatibility fields (`mappingRate`/`strictMappingRate`/`coverageRate`/`strictCoverageRate`/`executionRate`/`passRate`/`executedFeatures`/`notExecutedFeatures`/`failedFeatures`/`passedFeatures`) are kept on their P5.2 semantics.
- `summary.pendingMappingCount` counts pending mappings; `summary.pendingMappingFeatures` is in `totals`. `summary.formalStatsEligible` and `report.formalStats = { eligible, blockingIssueCount }` indicate whether the report may be used for formal statistics: **eligible only when there are no `error`-severity integrity issues** (`blockingIssueCount === 0`).

## P5.3 integrity codes

`integrity.issues` adds:

| Issue code | Severity | Meaning |
| --- | --- | --- |
| `DUPLICATE_FEATURE_ID` | warning | duplicate feature id in the feature map |
| `DUPLICATE_MAPPING` | warning | identical mapping (same type/status/source) repeated for a feature↔case pair; duplicates are collapsed (`duplicateMappingCount`) |
| `CONFLICTING_MAPPING` | warning | mappings for the same pair differ; the preferred one is kept (`conflictingMappingCount`) |
| `MAPPING_UNKNOWN_FEATURE` | error | explicit mapping references a feature not in the considered feature set |
| `MAPPING_UNKNOWN_CASE` | error | explicit mapping references a case not present in the case library |
| `EXECUTION_UNKNOWN_CASE` | warning | execution record references a case not in the case library (`orphanRecords`, `orphanExecutionRunIds`) |
| `UNTRUSTED_EXECUTION_SOURCE` | warning | `source: "unknown"`, or `source: "legacy"` while `allowLegacyExecutions` is false (`untrustedExecutionRunIds`) |
| `EXECUTION_TIME_ANOMALY` | error | `startedAt`/`finishedAt` cannot be parsed or `finishedAt < startedAt` (`timeAnomalyRunIds`) |
| `DUPLICATE_EXECUTION_RUN_ID` | error | the same `runId` appears more than once; only the first record is kept |

`integrity.blockingIssueCount` counts `error` issues; `formalStatsEligible` is `blockingIssueCount === 0`. New recommendations cover blocking issues, pending mappings (review then set `reviewStatus: "confirmed"` in `--mappings`), untrusted/time-anomalous execution records, and executed-case pass rate with failure/error counts.

## Matching rules

- Labels are normalized (Unicode zero-width removal, lowercase, whitespace/punctuation removal).
- Token similarity combines a 0.7 asymmetric overlap term and 0.3 Jaccard term; substring containment (`>= 2` chars) is boosted to `0.93`.
- A feature's case score is the maximum of: case id/title/tags (weight 1.0), case **step texts** (`× 0.95`), case **assertion texts** (`× 0.9`), linked requirement text (`× 0.82`) and execution notes (`× 0.78`). The winning source is recorded as `bestCase.matchSource` (`case` / `steps` / `assertions` / `requirement` / `execution` / `semantic`) and reflected in `reason` (e.g. `用例步骤相似度 0.88`).
- AutoQA Test DSL JSON cases expose `stepTexts` / `assertionTexts` (stringified step/assertion fields) through `parseCoverageCase()`; requirement/case JSON may also supply `stepTexts` / `assertionTexts` directly.
- A feature's requirement score is requirement text similarity; if a linked case already matches (`>= mapped`), a bonus of up to `0.14` is added.
- Noise features (empty labels, `text`/`unknown` types, default chrome labels such as 更多/返回/退出登录/Logo/刷新/上一页/下一页, download/logout links) are filtered unless `--include-noise` is set; extra regexes come from `--exclude` or `--alias-config`.

## Data integrity validation (P5.1)

Every report includes `integrity`:

```json
{
  "valid": false,
  "issueCount": 5,
  "issues": [
    { "code": "ORPHAN_REQUIREMENT_CASE", "severity": "error", "message": "...", "requirementId": "R1", "caseId": "TC-404", "path": "requirements[0].cases" }
  ],
  "duplicateRequirementIds": ["R1"],
  "duplicateCaseIds": ["TC-001"],
  "missingRequirementIds": ["R-UNKNOWN"],
  "orphanCaseIds": ["TC-404"],
  "requirementsWithMissingCases": [{ "requirementId": "R1", "missingCaseIds": ["TC-404"] }]
}
```

| Issue code | Severity | Meaning |
| --- | --- | --- |
| `ORPHAN_REQUIREMENT_CASE` | error | `requirement.cases` references a case id that does not exist in the case library |
| `MISSING_REQUIREMENT` | error | `case.req` references a requirement id that does not exist |
| `DUPLICATE_REQUIREMENT_ID` | warning | duplicate requirement id (first definition kept, later ones ignored) |
| `DUPLICATE_CASE_ID` | warning | duplicate case id (first occurrence kept, later ones ignored) |

Only existing linked cases count in `RequirementCoverageResult.caseCount` and `withoutCases`; a requirement that lists missing case ids is flagged as `withoutCases` plus `missingCaseIds` / integrity issues, so coverage cannot be inflated by stale links.

## Advisory semantic matching (P5.1)

AI/semantic matching is an assistive layer, never the decision maker:

1. The deterministic engine runs first and produces statuses, scores and match sources.
2. An external model/agent may analyze feature labels/types/routes, requirement text and case steps/assertions and return structured suggestions (`featureId`, `caseId`, `confidence`, `reason`, optionally `source`).
3. `renderSemanticMatchingPrompt()` (exported from `src/coverage/semantic.ts`) builds a deterministic prompt that requires JSON output and explicitly forbids `confirmed`; a `SemanticMatcher` provider interface is defined for integration.
4. Suggestions are supplied via `--semantic-suggestions <file>` or `CoverageOptions.semanticSuggestions`.
5. **Unconfirmed suggestions never change status or coverage rates.** They are written to `semantic.reviewQueue` with `decision: "review"` and `priority: "high"` when `confidence >= semanticThreshold` (default `0.8`) else `"low"`.
6. A suggestion only changes a feature to `MAPPED` (never directly to `COVERED`) when it carries `confirmed: true` (human confirmation), references an existing considered feature and an existing case, and the feature is not already `COVERED`. Accepted mappings are recorded in `semantic.accepted`, set `bestCase.matchSource: "semantic"` and recompute execution/pass dimensions.
7. Suggestions referencing unknown feature/case ids, or invalid confidence/format, are recorded as `semantic.rejected` (malformed entries are skipped with CLI warnings).

Report fields: `summary.semanticReviewCount`, `summary.semanticAcceptedCount`, `semantic.{suggestionCount, acceptedCount, reviewCount, rejectedCount, accepted, reviewQueue, rejected}`.

## Supplemental case risk policy (P5.1)

`assessRisk()` is conservative and does not rely solely on a button label:

| Risk | Trigger examples | DSL risk (`dslRisk`) | `autoExecutable` | `requiresApproval` |
| --- | --- | --- | --- | --- |
| `high-write` | 删除/移除/清空/下架/取消/注销/作废/撤销, `delete`/`remove`/`reset`, HTTP `DELETE` | `destructive` | `false` | `true` |
| `write` | 提交/审批/发布/保存/新增/编辑/修改/导入/上传/创建/启用/停用/绑定/授权..., `submit`/`save`/`upload`, upload type, HTTP `POST`/`PUT`/`PATCH` | `caution` | `false` | `true` |
| `unknown` | 确认/执行/同步/发送/处理/运行/开始/完成, unrecognized button/input/other types, API without known method | `caution` | `false` | `true` |
| `read-only` | explicit read verbs (查询/搜索/筛选/查看/详情/预览/导出/下载/刷新/展开/折叠/切换/打开/返回...), navigation types (`menu`/`tab`/`link`), `download`, HTTP `GET`/`HEAD`/`OPTIONS` | `safe` | `true` | `false` |

- Unknown operations default to `unknown` → `dslRisk: "caution"`, never auto-executable.
- Every write / high-write / unknown candidate requires human approval (`requiresApproval: true`).
- `autoExecutable` is `true` only for verified read-only patterns; `riskReason` explains the decision.
- Supplemental steps for non-read-only/unknown buttons explicitly state the risk and that human approval is required before execution.

## Data structures

### `CoverageReport` (`schemaVersion: 1`, `engine: "autoqa"`)

```json
{
  "schemaVersion": 1,
  "engine": "autoqa",
  "generatedAt": "2026-12-23T00:00:00.000Z",
  "project": "my-project",
  "env": "https://staging.example",
  "sources": { "featureMap": "...", "requirements": "...", "cases": ["..."] },
  "thresholds": { "covered": 0.72, "mapped": 0.55, "ambiguous": 0.45, "requirement": 0.6 },
  "policy": { "executionStrategy": "any", "passStrategy": "all", "executionDenominator": "considered", "passDenominator": "considered" },
  "summary": {
    "totalBaselineFeatures": 28,
    "consideredFeatures": 26,
    "covered": 2,
    "mapped": 0,
    "ambiguous": 1,
    "requirementWithoutCase": 0,
    "gaps": 23,
    "coverageRate": 7.7,
    "strictCoverageRate": 7.7,
    "mappingRate": 7.7,
    "strictMappingRate": 7.7,
    "executedFeatures": 2,
    "notExecutedFeatures": 0,
    "failedFeatures": 0,
    "passedFeatures": 2,
    "executionRate": 7.7,
    "passRate": 7.7,
    "requirementCount": 3,
    "requirementsWithoutCases": 2,
    "requirementsNotObserved": 0,
    "integrityIssues": 0,
    "semanticReviewCount": 0,
    "semanticAcceptedCount": 0
  },
  "features": [],
  "gaps": [],
  "ambiguities": [],
  "requirements": [],
  "integrity": { "valid": true, "issueCount": 0, "issues": [] },
  "semantic": { "suggestionCount": 0, "acceptedCount": 0, "reviewCount": 0, "rejectedCount": 0, "accepted": [], "reviewQueue": [], "rejected": [] },
  "recommendations": [],
  "existingCaseIds": ["TC-001"]
}
```

Per-feature results also include `matchedRequirementIds`, `executionAt`, `executionSummary` (`linkedCases`/`executedCases`/`passedCases`/`failedCases`/`unknownCases`/`notExecutedCases`/strategies); `bestCase` and `caseMatches` entries include `executedAt` and `runId`. Requirement results include `linkedCases` with per-case execution state.

P5.3 adds to `CoverageReport`:

| Field | Description |
| --- | --- |
| `trustPolicy` | Effective trust policy (see above) |
| `lineage` | `{ mappingPath, executionRecordPaths, runsDir, trustPolicy }` — input files that produced the report |
| `mappings` | All feature mappings (flattened from `features[].mappings`) with evidence, source, review status and confirmer |
| `mappingSummary` | `{ total, confirmed, pending, rejected, confirmedFeatures, pendingFeatures, byType, bySource }` |
| `caseExecutions` | Per-case effective execution detail: `linkedFeatureIds`, `executed`, `status`, `trusted`, `source`, `runId`, `batchId`, `startedAt`, `finishedAt`, `durationMs`, `result`, `failureReason`, `evidence`, `recordCount`, plus legacy snapshot fields |
| `executionRecords` | Normalized execution records used for analysis (deduplicated, unknown-case records included but not effective) |
| `executionDataSummary` | `{ totalRecords, trustedRecords, untrustedRecords, bySource, legacyCases, legacyTrustedCases, orphanRecords, timeAnomalyRecords }` |
| `formalStats` | `{ eligible, blockingIssueCount }` |
| `summary` additions | `mappingCoverage`, `executionCoverage`, `featurePassCoverage`, `caseExecutionCoverage`, `executedCasePassRate`, `totals`, `metricDenominators`, `pendingMappingCount`, `formalStatsEligible` |
| `features[]` additions | `mappings` (`CoverageMapping[]`), `trust` (`FeatureTrustSummary`) |
| `integrity` additions | `duplicateFeatureIds`, `orphanExecutionRunIds`, `untrustedExecutionRunIds`, `executionTimeAnomalyRunIds`, `duplicateMappingCount`, `conflictingMappingCount`, `blockingIssueCount` |

### `SupplementalCase`

| Field | Description |
| --- | --- |
| `id` | `TC-SUP-001`, ... skipping ids already present in existing cases or `gapReport.existingCaseIds` |
| `title` | `补测：<label>（<type label>）` |
| `priority` | `P0`–`P3` inferred from feature type |
| `requirementId` | Best requirement id when score `>= requirementThreshold` and the requirement has existing cases, else `null` |
| `status` | Always `CANDIDATE` |
| `source` | `feature-map-gap` |
| `sourceFeature` / `sourceRoute` / `sourceType` | Origin feature metadata |
| `risk` | `read-only`, `write`, `high-write` or `unknown` |
| `dslRisk` | `safe` / `caution` / `destructive` |
| `autoExecutable` | `true` only for verified `read-only` candidates |
| `requiresApproval` | `true` for write/high-write/unknown |
| `riskReason` | Human-readable reason for the risk assessment |
| `steps` | 3–5 numbered steps (object, action, expectation), including upload security probes and download auth checks |
| `lastResult` | `PENDING` |

Candidates are **not** counted as coverage; only existing cases contribute to matching. Write and high-write candidates are never auto-executed and require human confirmation of data and environment.

## Markdown and HTML outputs

- `coverage-gap.md`: summary (mapping/execution/pass dimensions, five trusted metrics, mapping review counts, formal-stat availability, trust policy, execution-evidence summary, integrity, semantic review, effective coverage policy), recommendations, integrity issue table, semantic review/rejected table, **映射审核队列（待确认/已拒绝）** (feature, case, mapping type, confidence, source, review status, evidence; pending/rejected only, capped with an omission row), page-feature gap table (with execution status, matched requirements and pending-review info), weak-match table (with match source, execution status, linked-case execution summary, matched requirements and pending review), **执行证据链** (case, status, trusted, source, runId, linked features, time, evidence count, failure reason; cases with records or non-`not-executed` status), requirement-side issues (including missing case ids and linked cases with execution state).
- `coverage-gap.html` (`--html <file>`, `renderCoverageGapHtml()` in `src/coverage/html.ts`): one self-contained, HTML-escaped HTML document with inline CSS, five metric cards (mapping coverage, execution coverage, feature pass coverage, case execution coverage, executed-case pass rate), recommendations, mapping review queue (non-confirmed, up to 200 rows), integrity table with blocking count, page-feature gap table (with pending-review column), weak matches / pending manual confirmation, execution evidence chain, and requirement-side issues.
- `supplemental-cases.md`: candidate summary table (priority, page, source feature, type, risk, requires-approval, DSL risk suggestion, requirement link), per-case metadata including risk reason and numbered steps, plus a note that candidates are `CANDIDATE` / `PENDING`.

## Compatibility with tester-bak

- `page-baseline.json` and `test-matrix.json` are accepted directly by `autoqa coverage` (verified against `reports/习思三期` data during migration).
- Feature ids (`PF-xxx`) and feature maps from tester-bak are preserved by `normalizeFeatures()`; AutoQA feature maps without explicit ids receive stable `u-<sha1-8>` ids.
- AutoQA deliberately does not provide the old `--apply --yes` matrix backfill: candidate generation is dry-run only. Migration of approved candidates into AutoQA Test DSL cases is part of the later agent workflow (P7).
- P5.1 differences from P5: summary/Markdown include three dimensions; requirement case counts ignore missing case ids; unknown risk is `unknown`/caution instead of read-only; supplemental cases include `requiresApproval` and `riskReason`.
- P5.2 differences from P5.1: execution/pass are aggregated over all linked cases per `policy` (defaults keep single-case behavior); execution records are selected by explicit time/runId instead of always preferring `lastResult`; `executionStatus` adds `partial`; execution/pass denominators are configurable; features expose `matchedRequirementIds`/`executionSummary`/`executionAt` and requirements expose `linkedCases`.
- P5.3 differences from P5.2:
  - Text/step/assertion matches below the trust thresholds now become **pending** mappings instead of trusted links, and generalized labels (`1`/`2`/`往期活动`/`AI问答`/`查看` ...) are downgraded to `AMBIGUOUS` instead of being counted `COVERED` from label similarity. The drop is intentional — those features now require a confirmed mapping or real requirement link.
  - Summary adds the five trusted metrics (`mappingCoverage`, `executionCoverage`, `featurePassCoverage`, `caseExecutionCoverage`, `executedCasePassRate`) with fixed denominators, `totals`, `metricDenominators`, `pendingMappingCount`, `formalStatsEligible`; legacy P5.2 rates remain for compatibility.
  - Explicit `--mappings`, `--executions`/`--runs-dir` and the trust policy are new inputs; `allowLegacyExecutions: false` turns legacy `lastResult`/`lastExecuted` into untrusted evidence.
  - Markdown gains mapping review queue and execution evidence sections; `--html` writes a self-contained HTML report.
  - New integrity codes (`DUPLICATE_FEATURE_ID`, `DUPLICATE_MAPPING`, `CONFLICTING_MAPPING`, `MAPPING_UNKNOWN_FEATURE`, `MAPPING_UNKNOWN_CASE`, `EXECUTION_UNKNOWN_CASE`, `UNTRUSTED_EXECUTION_SOURCE`, `EXECUTION_TIME_ANOMALY`, `DUPLICATE_EXECUTION_RUN_ID`) and `blockingIssueCount`/`formalStats`.
- P5.3.1 differences from P5.3:
  - Default trust policy is conservative: `allowTextSimilarity: false`, `stepAssertionThreshold: 0.65`, `allowLegacyExecutions: false`. Legacy projects must opt in explicitly (`--allow-text-similarity true`, `--allow-legacy-executions true`, or `--step-assertion-threshold 0.55`).
  - Generic table/column labels (`状态`/`类型`/`名称`/`时间`/`上传者`/`票数`/`作品名称`/`评分` ...) are now treated as generalized labels and never produce confirmed text-similarity mappings. On `reports/习思三期` this removes false confirmations such as `状态` → 86 cases and lowers legacy-opt-in `covered` from 94 to 86 (`ambiguous` 22 → 30).
  - `ExecutionRecordStore.save()` no longer overwrites an existing `runId` file: identical saves are idempotent, conflicting records throw `Duplicate execution runId ...`. `list()` keeps duplicate-`runId` entries visible for integrity validation, and `loadExecutionRecordsFromRunsDir()` warns on duplicates.
  - Added real-project audit (`npm run audit:p531`, `tests/real-project-coverage.test.ts`, auto-skipped when tester-bak data is unavailable).

### Real-data drill (P5.3.1, 习思三期)

`npm run audit:p531` verifies `reports/习思三期/{page-baseline.json,test-matrix.json}` (34 requirements, 287 historical cases, 140 considered features; 217 cases carry legacy results: 206 passed / 9 failed / 2 unknown):

- **Conservative defaults** (no opt-in): formal stats `eligible`, integrity `valid` (0 issues, 0 orphan requirement links, 0 missing requirements); mappings `total=1715 confirmed=0 pending=1715`; all five trusted metrics are `0%`; `legacyCases=217`, `legacyTrustedCases=0`.
- **Legacy opt-in** (`--allow-text-similarity true --allow-legacy-executions true`): formal stats `eligible`, integrity `valid`; mapping coverage `61.4%` (86/140), execution coverage `61.4%` (86/140), feature pass coverage `21.4%` (30/140), executed-case pass rate `94.9%` (206/217), case execution coverage `75.6%` (217/287); mappings `total=1715 confirmed=1171 pending=544 rejected=0`; `legacyTrustedCases=217`; mapped cases `158`.
- **Accuracy checks**: 0 generalized-label confirmed mappings; `状态` features (`PF-100`, `PF-131`), numeric labels (`1`/`2`/`3`), and table columns (`作品名称`/`评分`/`上传时间`) are never trusted by text similarity; all confirmed mappings have confidence in `[0.725, 0.93]`; every requirement has existing linked cases (`withoutCases=0`).
- **Comparison with the old tester-bak report**: old `coverage-gap.json` reported `covered=112`, `ambiguous=4`; P5.3.1 opt-in reports `covered=86`, `ambiguous=30` because 26 generalized/table-label features are now protected instead of counted as covered.

## P5.3.2 coverage audit hardening

P5.3.2 adds traceability, sampling, execution-history integrity/migration and CI reporting without changing the five trusted metric definitions or the P5.3.1 conservative defaults.

### Run Store atomic writes and diagnostics (`src/coverage/execution/run-store.ts`)

- `writeFileExclusiveAtomic(filePath, content, hooks?)` writes to a dot-prefixed `.tmp` file (`open(..., "wx")` → write → `sync` → close), then publishes with `link()` so creation is exclusive; `EEXIST` reports `"exists"`, and filesystems without hard links fall back to `open(filePath, "wx")` only after successful temp writing. Temp files are always removed in `finally`, and interrupted/failed writes leave no target file and no `.tmp` leftovers.
- `ExecutionRecordStore.save()` uses the exclusive write: identical content for an existing `runId` is idempotent (`"unchanged"`), different content throws `Duplicate execution runId ...` without overwriting, and corrupt/unsupported-schema existing records throw explicit errors instead of being replaced. Concurrent processes saving the same `runId` produce at most one valid record; different `runId`s never share files.
- `ExecutionRecordStore.scan(filter?)` / `scanExecutionRecords(baseDir, filter?)` return `{ files, records, issues, duplicateRunIds }` without throwing; issue codes include `invalid-json`, `invalid-record`, `unsupported-schema`, `unreadable`, `not-a-run`, `conversion-failed`, `duplicate-run-id`. Duplicate `runId` records are kept and reported per file rather than silently dropped. `preview(record)` returns non-destructive `create` / `unchanged` / `conflict` / `invalid` actions used by migration dry-run.
- `loadExecutionRecordsFromRunsDir()` keeps all records, preserves its warning wording and also emits structured `diagnostics` (including both duplicate files for a repeated `runId`).

### Coverage audit report layer (`src/coverage/audit.ts`)

`CoverageReport.audit` is built by `buildCoverageAudit()` and rendered into Markdown/HTML alongside the existing sections:

| Field | Content |
| --- | --- |
| `overview` | project, env, auditTime, dataVersion (`sha256:<16 hex>`), data sources (role/path/optional sha256/bytes), feature/requirement/case/execution/mapping counts |
| `metrics` | Five trusted metrics with `numerator`, `denominator`, `value`, `formula`, `denominatorKey`, `integrityStatus` (`valid`/`blocked`) and `integrityNote` |
| `integrityStatus` | `{ valid, issueCount, blockingIssueCount, formalStatsEligible }` |
| `details` | covered/uncovered features, covered/uncovered requirements, executed/not-executed cases, untrusted mapping objects (features without trusted mapping, cases without linked feature) |
| `mappingEvidence` | One row per mapping: source/target ids and types, mapping type, method, confidence, review status, trust status (`trusted`/`untrusted`/`rejected`), manual confirmation metadata, evidence descriptions |
| `anomalies` | Categories: `duplicate-execution`, `missing-object`, `invalid-mapping`, `ambiguous-mapping`, `corrupt-record`, `unknown-execution-result`, `data-inconsistency` |
| `conclusion` | `status` + `label` + `reasons` + `criteria`; four states: `pass` (通过), `risk` (有风险), `fail` (不通过), `insufficient` (数据不足，无法判断) |

The conclusion never relies on coverage percentage alone: blocking integrity issues or corrupt-record errors yield `fail`; empty data or zero confirmed mappings/trusted evidence yield `insufficient`; any pending mappings, ambiguous mappings, untrusted/legacy-untrusted records, unmapped features, unexecuted cases, failed/error/unknown cases or warnings yield `risk`; only clean verified data yields `pass`. Markdown gains `## 审计结论`, `## 项目概览`, `## 覆盖率指标（审计口径）`, `## 覆盖明细`, `## 映射证据`, `## 异常清单`; HTML gains matching sections. Reports without `audit` (hand-written JSON) remain renderable.

### Real-project coverage audit CLI (`autoqa audit`)

- Report directory resolution: `--report-dir` (or positional) → `AUTOQA_TESTER_BAK_REPORT` → `AUTOQA_REAL_AUDIT_REPORT` → `../tester-bak/reports/习思三期`.
- Reads real `page-baseline.json` and `test-matrix.json` (plus optional `coverage-gap.json`), records each input's path/bytes/sha256/mtime and a data version derived from those hashes. Missing required files throw `RealAuditDataMissingError`/exit code `2` and are explicitly reported as **NOT executed**; no simulated data is produced.
- Computes trusted stats (P5.3.1 conservative defaults) and raw stats (explicit `allowTextSimilarity: true`, `allowLegacyExecutions: true`) from the real inputs, verifies generalized labels stay unconfirmed/untrusted, and recomputes the eight P5.3.1 baseline metrics (`featureCount`, `requirementCount`, `caseCount`, `legacyExecutedCases`, `legacyPassedCases`, `legacyFailedCases`, `legacyUnknownCases`, `rawMappingCandidates`). Baseline or legacy-report differences are surfaced as warnings/explanations and never modify computed results.
- Outputs (default `artifacts/p532-real/`): `audit.json`, `audit.md` (7 sections) and `coverage/{trusted,raw}-coverage-gap.{json,md,html}`. `--baseline <file>` supplies a custom baseline; `--out`, `--md`, `--coverage-out`, `--json` control outputs. Acceptance failures exit `1`.

### Mapping accuracy sampling (`autoqa sample-mappings`, `autoqa mapping-accuracy`)

- Relationship families sampled (`MappingSample`): `requirement-feature`, `case-requirement`, `feature-case`, `step-assertion-feature`, `execution-case` (both unified execution records and legacy execution snapshots). Categories: `manual-confirmed`, `auto-confirmed`, `pending`, `rejected`, `unmapped`, `ambiguous`. Confidence buckets: `high` (≥0.85), `medium` (0.72–0.85), `low` (<0.72), `none` (no confidence/unmapped).
- `sampleMappingRelations()` uses a deterministic string-seed hash (`sha256` → first 4 bytes → `mulberry32`) and round-robin stratification by `relationType|confidenceBucket|category`; the same seed, filters and size reproduce identical samples. Supports `--size` (`0` = all), `--seed`, `--relation-type`, `--mapping-type`, `--category`, `--confidence-bucket`, `--min-confidence`, `--max-confidence`, `--no-stratify`. Every sample keeps original object ids (`sourceObjectId`/`targetObjectId`), candidate ids and context. Invalid size or confidence ranges throw.
- Human labels (`correct`/`incorrect`/`unsure`, also `正确`/`错误`/`无法判断`) are persisted to `annotations.json` via `recordSampleAnnotation()`; unknown sample ids and invalid labels are rejected. Annotations are stored separately and never mutate mappings or promote pending/untrusted mappings to confirmed.
- Accuracy definitions: `accuracy = correct / (correct + incorrect)` (unsure excluded from denominator), `strictAccuracy = correct / annotated` (unsure counts against), `annotationRate = annotated / sampled`. Unannotated samples are never counted as correct; with no annotations `accuracy`/`strictAccuracy` are `null`. Reports include overall counts, `automatic` (`auto-confirmed` subset), `manual` (`manual-confirmed` subset) and per-bucket/per-relation-type/per-mapping-type/per-category dimensions. Default outputs live under `artifacts/p532-sampling/`.

### Execution history integrity and migration (`autoqa integrity`, `autoqa migrate-executions`)

`src/coverage/execution/integrity.ts` provides `auditExecutionHistory()` and `migrateExecutionHistory()`:

- Integrity checks: legacy matrix readability/schema, duplicate requirement/case ids, case→missing requirement, requirement→missing case, unrecognized legacy result tokens (`legacy-unknown-result`), invalid/missing timestamps, `lastResult` vs latest `executions[]` mismatches, store corrupt records (`store-invalid-json` etc.), unknown persisted/record fields, invalid status, store project/runId path mismatches, runs-dir diagnostics, explicit record timestamp/duration/status/source/project/case/feature issues, duplicate `runId` and cross-project `runId` reuse. Unrecognized/corrupt data is listed in `quarantined` and never deleted; `summary.valid` is false when any error exists (`autoqa integrity` exits `1`; warnings/info do not fail).
- Migration: sources are `--store-dir`, `--runs-dir` and/or `--matrix`; destination `--out-dir` (default `artifacts/p532-integrity/migrated`). Supports `--dry-run` (plans only; no files, backups or quarantine copies written), backups of existing destination files into `.backups/<timestamp>` (`--backup-dir` override), quarantine copies plus `quarantine.json` under `.quarantine/<timestamp>` (`--quarantine-dir` override), before/after statistics (`stats`, `outcomes`, `failures`), idempotent re-runs (`unchanged`), conflict refusal without overwriting existing records, and `postIntegrity` re-audit of the destination store. Source data (matrix/runs/store) is never modified. Legacy executions are only migrated when an execution timestamp is available; otherwise they are recorded in `failures` (e.g. `TC-RES-15` has no timestamp). Reports include per-project/per-status counts, failure/conflict table, quarantine manifest and acceptance result (`conflicts`, `failed` or invalid `postIntegrity` fail acceptance; exit code `1`).

### CI test and audit reporting

`.github/workflows/ci.yml` runs typecheck, build and the full unit suite with TAP output, then `scripts/ci-report.mjs` publishes `GITHUB_STEP_SUMMARY` with Passed/Failed/Skipped/Cancelled/Todo counts, failed names, skipped tests and exact skip reasons, whether the real-project audit executed (GitHub-hosted runners lack tester-bak data, so it is explicitly reported as **未执行** with the missing-data reason), and that Ego Live is not executed by that workflow. `.github/workflows/ego-live.yml` uses the same summary and reports Ego availability and `smoke:p53`/`smoke:p5` outcomes so Ego Live execution status is explicit.

### P5.3.2 real-data drill (习思三期)

- `npm run audit:p531` / `autoqa audit`: all 8 baseline metrics match (140/34/287/217/206/9/2/1715, 0 differences, acceptance passed). Trusted stats: `mappingCoverage=0%`, `executionCoverage=0%`, `featurePassCoverage=0%`, conclusion **数据不足，无法判断** (0 confirmed mappings, 1715 pending, no trusted executions). Raw stats: `mappingCoverage=61.4%`, `executionCoverage=61.4%`, `featurePassCoverage=21.4%`, `executedCasePassRate=94.9%`, `caseExecutionCoverage=75.6%`, conclusion **有风险** (pending mappings, 30 ambiguous, unexecuted cases etc.). Legacy tester-bak report warning: `covered Δ-26` (旧口径差异，仅展示，不修改结果). Input files are pinned by SHA-256 and `dataVersion`.
- `autoqa integrity --matrix .../test-matrix.json`: `valid=true`, 287 cases, 217 legacy cases, 0 errors, 2 warnings (`TC-PC11` unrecognized `NOT_EXECUTED` result, `TC-RES-15` missing timestamp), 5 info `lastResult` mismatches (`PARTIAL` vs latest `BLOCKED`).
- `autoqa migrate-executions --matrix .../test-matrix.json`: dry-run plans 216 records (no files written); run 1 creates 216 records, skips 70 unexecuted cases, records 1 failure (`TC-RES-15` missing timestamp) and passes post-integrity (`valid=true`, 2 unknown-result warnings for `TC-PC11`/`TC-XPT-02`); run 2 is idempotent (`unchanged=216`, backs up 216 existing files). Source matrix untouched.
- `autoqa sample-mappings` on the real data: population 2355 samples (relation types: case-requirement 287, execution-case 217, feature-case 1743, requirement-feature 108; categories: auto-confirmed 261, pending 320, ambiguous 1713, unmapped 61; buckets: high 765, medium 1515, low 14, none 61). With `--seed 20261223 --size 12` the sample is reproducible across runs and, without annotations, accuracy is `null` (unannotated samples never counted).

## Verification

```bash
npm test                     # includes tests/coverage.test.ts (ported tester-bak self-test, dimensions, steps/assertions, integrity, semantic gate, risk policy, P5.2 multi-case aggregation/policy/execution-record selection/three-layer links, IO/CLI tests), tests/coverage-p53.test.ts (trusted mappings/review, integrity blocking, execution-record precedence/legacy gate, trust-policy metrics and P5.3.1 conservative defaults/history protection, Run Store queries, loaders, CLI), tests/coverage-p532.test.ts (P5.3.2 atomic Run Store/concurrency/corruption diagnostics, audit report four-state conclusion, real-project audit missing/checksum/baseline behavior, mapping sampling/annotation accuracy, execution integrity and migration dry-run/backup/quarantine/idempotency/conflicts) and tests/real-project-coverage.test.ts (real 习思三期 audit; auto-skips when tester-bak data is absent)
npm run smoke:p5             # real Ego explore -> coverage analysis -> supplementary candidates
npm run smoke:p53            # real Ego explore -> execute case -> Run Store -> trusted coverage report (JSON/MD/HTML)
npm run audit:p531           # real tester-bak 习思三期 migration/association audit -> reports/_runs/<runId>/audit.{json,md}
npm run audit:p532           # autoqa audit (same real audit through the CLI, exit code 2 when data missing)
npm run integrity:p532       # autoqa integrity on the real 习思三期 matrix
npm run migrate:p532         # autoqa migrate-executions into artifacts/p532-integrity/migrated
```

`smoke:p53` (`examples/p53-smoke.ts`) explores `examples/explorer-site/features.html` with the live Ego adapter, executes a real DSL case, saves the run through `FileResultStore`/`ExecutionRecordStore`, loads it back with `loadExecutionRecordsFromRunsDir()`, runs `analyzeCoverageGap()` with an explicit mapping and writes `coverage-gap.{json,md,html}` under `reports/_runs/<runId>/`; it requires `ego-browser` in `PATH`. With P5.3.1 defaults only the explicit mapping/requirement link is trusted (observed: `mappingCoverage=4.3% (1/23)`, 2 textual candidates pending), while the target feature remains trusted-mapped and passed via its real `autoqa` execution record.
