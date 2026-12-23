# Coverage gap analysis and supplemental cases (P5 / P5.1 / P5.2)

P5 migrates the tester-bak coverage workflow (`tools/lib/coverage-core.js`, `tools/coverage-gap.js`, `tools/supplement-cases.js`) into AutoQA as a pure, engine-independent module under `src/coverage/`. P5.1 upgrades the engine with three coverage dimensions, step/assertion-level matching, data-integrity validation, an advisory semantic-matching layer, and a conservative supplemental risk policy. P5.2 refines coverage accuracy with multi-case aggregation, latest-execution-record selection, configurable coverage policies (execution/pass strategies and denominators) and requirement→feature→case three-layer associations.

The analyzer consumes AutoQA feature maps produced by `autoqa explore` (or legacy tester-bak `page-baseline.json` files) plus requirements and test cases, and emits:

- a machine-readable coverage-gap report (`CoverageReport`) and Chinese Markdown report;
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

## Markdown outputs

- `coverage-gap.md`: summary (mapping/execution/pass dimensions, integrity, semantic review, effective coverage policy), recommendations, integrity issue table, semantic review/rejected table, page-feature gap table (with execution status and matched requirements), weak-match table (with match source, execution status, linked-case execution summary and matched requirements), requirement-side issues (including missing case ids and linked cases with execution state).
- `supplemental-cases.md`: candidate summary table (priority, page, source feature, type, risk, requires-approval, DSL risk suggestion, requirement link), per-case metadata including risk reason and numbered steps, plus a note that candidates are `CANDIDATE` / `PENDING`.

## Compatibility with tester-bak

- `page-baseline.json` and `test-matrix.json` are accepted directly by `autoqa coverage` (verified against `reports/习思三期` data during migration).
- Feature ids (`PF-xxx`) and feature maps from tester-bak are preserved by `normalizeFeatures()`; AutoQA feature maps without explicit ids receive stable `u-<sha1-8>` ids.
- AutoQA deliberately does not provide the old `--apply --yes` matrix backfill: candidate generation is dry-run only. Migration of approved candidates into AutoQA Test DSL cases is part of the later agent workflow (P7).
- P5.1 differences from P5: summary/Markdown include three dimensions; requirement case counts ignore missing case ids; unknown risk is `unknown`/caution instead of read-only; supplemental cases include `requiresApproval` and `riskReason`.
- P5.2 differences from P5.1: execution/pass are aggregated over all linked cases per `policy` (defaults keep single-case behavior); execution records are selected by explicit time/runId instead of always preferring `lastResult`; `executionStatus` adds `partial`; execution/pass denominators are configurable; features expose `matchedRequirementIds`/`executionSummary`/`executionAt` and requirements expose `linkedCases`.

## Verification

```bash
npm test                     # includes tests/coverage.test.ts (ported tester-bak self-test, dimensions, steps/assertions, integrity, semantic gate, risk policy, P5.2 multi-case aggregation/policy/execution-record selection/three-layer links, IO/CLI tests)
npm run smoke:p5             # real Ego explore -> coverage analysis -> supplementary candidates
```
