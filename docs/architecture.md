# Architecture and migration boundaries

## Responsibility split

### Ego adapter
Owns browser-specific operations only: TaskSpace lifecycle, page access, navigation, snapshots, semantic/DOM interactions, screenshot capture, and optional CDP/network capabilities.

### AutoQA core
Owns test case schema validation (Ajv), step orchestration, timeouts, retries, cancellation, deterministic assertions, risk policy, secret resolution/redaction, result normalization, result persistence, evidence metadata, reporting, and project knowledge.

### Safety modules
- `src/core/schema.ts` — strict Test DSL v0.3 validation against `schemas/test-case.schema.json`, plus duplicate step-id checks.
- `src/secrets/resolver.ts` — resolves `${ENV_NAME}` placeholders in step values before any browser opens; missing variables block the run.
- `src/secrets/redact.ts` — masks all resolved secret values from step messages, result errors, assertions, events and snapshot evidence.
- `src/policies/risk-policy.ts` — blocks `caution`/`destructive` cases unless explicitly opted in and accompanied by an approval id; unknown risks are always blocked.
- `src/storage/run-store.ts` — persists `result.json` (with `summary`), `evidence-index.json`, optional `events.json` and an append-only `history.jsonl` under `<resultsDir>/<project>/` with `schemaVersion: "autoqa.run.v1"`.
- `src/evidence/manager.ts` — masks sensitive regions (password/token inputs, `[data-autoqa-sensitive]`, `[data-sensitive]`, extra selectors) with an overlay before screenshots, removes it afterwards, and refuses capture when the adapter cannot mask.
- `src/core/case-version.ts` — stable content hash of a test case (`caseVersion`) attached to results and history entries.
- `src/core/schema.ts` — also enforces the retry policy: `wait`/`waitSelector`/`waitUrl`/`fill` are retryable by default; other actions require `retry.idempotent: true`; `retry.idempotent: false` always denies retries.
- `src/events/` — `TestEvent` model (`types.ts`), `EventBus`, event factory and `InspectorSession` that drains `page.events()` CDP buffers and normalizes them.
- `src/network/collector.ts`, `src/console/collector.ts` — normalize CDP network and console/page-error events into `TestEvent`s, ignoring explicitly canceled requests. Pending requests are keyed by `pageLabel:requestId` because CDP request ids are only unique per page/session.
- `src/judgment/` — deterministic rule-based failure classification (`FailureCategory`, `classifyFailure`, `DiagnosisConfidence`) and diagnosis context linking failed steps/assertions to related events. Events are associated by failed step id, page label and failed step time window; unrelated events are reported as secondary issues.

### AI agents
Agents propose requirements, exploration paths, test cases, and explanations. They must return structured data validated against AutoQA schemas. The runner and assertion engine remain deterministic.

## Ego API compatibility policy

Ego is the only planned browser engine for new features. However, do not guess API names or copy Playwright APIs into the adapter. The live adapter was implemented after recording and verifying the local installation:

1. Installed Ego Lite version and executable path: `ego-browser 0.6.5.39`, `C:\Users\Administrator\.local\share\ego\active_version_dir\ego-browser.exe`, Chromium `158.0.8127.89`, embedded Node `v26.13.0`.
2. Matching local Ego Skill/API reference: `ego-browser skill` usage guide `v2.3.1`.
3. TaskSpace creation and restoration: `createTaskSpace(name)` / `useTaskSpace(nameOrId)` verified; `task.finish({ keep: [] })` verified as the goal-end release protocol.
4. Page API: `goto`, `snapshot`, `evaluate`, `click`, `fill`, `waitForSelector`, `selectOption`, `setInputFiles`, `cdp`, `close`, `url`, `title` are available. Not Playwright: no `locator()`, `getByRole()`, `context()`, `expect()`, or `route()`.
5. Additional P3 actions verified against the same guide/runtime: `task.newPage()`, `page.selectOption(selector, value, { timeout })`, `page.setInputFiles(selector, paths)`, `page.waitForSelector(selector, { state, timeout })`, `page.acceptDialog(promptText?)`, `page.dismissDialog()`. Ego exposes no native `isChecked` or page scroll API, so the bridge derives checked state from the accessibility tree/CSS evaluation and scrolls with a self-contained `page.evaluate` call.
6. Smoke test against a non-production page: `examples/p1-smoke.ts` plus `tests/ego-live.test.ts`, both against a local HTTP fixture.
7. Supported version pinned in `src/ego/runtime-info.ts` (`VERIFIED_EGO_BROWSER_VERSION`, `VERIFIED_EGO_SKILL_GUIDE_VERSION`); `npm run doctor` reports mismatches.

### Bridge design

Ego browser APIs are only available inside the `ego-browser nodejs` runtime, while AutoQA's runner is a normal Node process. `EgoLiveRuntime` spawns one `ego-browser nodejs` process, feeds it the compiled `ego-bridge.ts`, and communicates over a `127.0.0.1` TCP JSON-lines channel. The bridge keeps Ego TaskSpace/Page handles alive for the duration of the run and calls `task.finish` on every created space during cleanup.

### Lifecycle and evidence decisions

- `EgoTaskSpaceAdapter.finish({ keep })` maps directly to Ego `task.finish({ keep })`. The runner calls it in `finally`; `page.close()` only closes a tab and is not equivalent to finishing a goal.
- Evidence (screenshot + full-page semantic snapshot) is captured before `page.close()` / `task.finish()`.
- Ego 0.6.5.39 `page.screenshot()` and `Page.captureScreenshot` can block 15s waiting for a compositor frame when the browser window is occluded. The adapter uses bounded CDP retries with `fromSurface: true`. `fromSurface: false` is rejected because it captures the whole browser window and may leak unrelated user tabs into evidence.
- The adapter contract in `src/ego/contracts.ts` stays independent of the Ego SDK surface; `src/ego/targets.ts` translates AutoQA shorthand (`role:`, `css:`, `text:`, `xpath:`, `ref:`) into native Ego locator forms.

## Migration from tester-bak

Reuse concepts and domain logic, not hard-coded machine paths or browser-specific implementations.

- Keep report layout and test artifact conventions as product requirements.
- Port test flow definitions into the JSON test DSL incrementally.
- Reuse coverage-gap and supplemental-case logic after removing assumptions tied to Playwright.
- Rebuild network inspection around verified Ego events/CDP capabilities.
- Preserve Jev judgment prompts/rules behind a provider interface; never make external AI availability block deterministic execution.
- Archive Playwright scripts as reference material; do not make them a runtime dependency of AutoQA 2.0.

## Intelligent Explorer (P2)

`src/explorer/` owns page discovery and feature-map persistence:

- `explorer.ts` — BFS over same-origin links using only `EgoRuntimeAdapter` / `EgoPageAdapter`; captures page baselines, semantic snapshots, errors, and the flattened feature map.
- `browser-scripts.ts` — self-contained functions passed to `page.evaluate()` (`extractDomFeatures`, `collectDomLinks`, `ensureExpanded`, `collectPerfApis`). They must not reference module-level closures because Ego serializes function sources into the page.
- `core.ts` — pure URL normalization, link safety filtering, feature normalization, API request dedupe, and `PF-xxx` / FNV-1a feature-key flattening.
- `types.ts` — `FeatureMap` schema (kept close to legacy `page-baseline.json`) plus explorer options/results.

Feature types: `menu`, `tab`, `button`, `link`, `input`, `upload`, `download`, `api`. API capture uses `performance.getEntriesByType("resource")` because Ego has no requestfinished event; methods are recorded as `GET` and statuses as `null`. Destructive/logout/asset links are excluded from crawling but still appear in the page's feature list as evidence of what the UI exposes.

## Test execution engine and safety (P3)

`src/core/runner.ts` now owns the full P3 execution pipeline:

1. Validate the case with `validateTestCase()` (strict JSON schema + unique step ids) before any runtime call.
2. Evaluate the risk policy; blocked cases return `status: "blocked"` with `riskDecision` and never create a TaskSpace.
3. Resolve `${ENV}` secrets from `options.env`/`process.env`; missing secrets block the case before the browser opens, and resolved values build a redactor used for events, errors, assertions and snapshot evidence.
4. Execute steps through the adapter with per-step retries (`maxAttempts`, `delayMs`), timeout handling, `AbortSignal` cancellation checks, and multi-page tracking (`newPage` / `switchPage`).
5. Evaluate assertions on the current page, then capture redacted evidence, close every opened page and finish the TaskSpace.
6. Return a normalized result with `riskDecision`, `attempts`, redacted errors and evidence records; the CLI persists it via `FileResultStore`.

The P3 action dispatch covers `select`, `check`/`uncheck`, `upload`, `waitSelector`, `waitUrl`, `scroll`, `acceptDialog`, `dismissDialog`, `newPage` and `switchPage`, in addition to the P1 `goto`/`click`/`fill`/`wait` actions. Ego's `isChecked` is implemented in the bridge because Ego has no native checked-state API (accessibility tree for role locators, CSS/XPath evaluation otherwise).

## Execution hardening (P3.1)

- **Preflight**: `evaluateCasePreconditions()` runs validation, risk policy and secret resolution without a runtime; the CLI calls it before spawning the Ego bridge, and blocked cases are persisted as `status: "blocked"` results.
- **Retry policy**: enforced in `validateTestCase()`; `retry.idempotent` overrides the action default, and cancellation is never retried.
- **Screenshot masking**: `EgoPageAdapter.maskSensitive/unmaskSensitive` overlay sensitive elements; `FileEvidenceManager` merges `DEFAULT_MASK_SELECTORS` with `maskSelectors` from options/`--mask-selector`. Capture fails closed if masking is unsupported.
- **Two-level cancellation**: soft cancel checks the `AbortSignal` between actions, assertions, retries and polling iterations and still runs evidence/pages/`task.finish` cleanup. If the in-flight action exceeds `cancelGraceMs` (default 5s), the runner calls `runtime.forceClose()`, which closes the bridge transport/child process because Ego cannot interrupt an in-flight action. `EgoLiveTaskSpace.newPage` labels are cached by the adapter so multi-page tests can `switchPage` to them.
- **Result metadata**: `TestResult` carries `runId`, `caseVersion`, `priority`, `tags`; `FileResultStore` writes `summary` (counts + diagnosis category) into `result.json` and appends it to `<project>/history.jsonl`. `createRunId()` produces `<timestamp>-<caseId>-<random>` ids that are path-safe.

## Network / Console Inspector and failure diagnosis (P4)

- **Collection path**: `runCase()` enables monitoring by default (`monitor: true`) via `page.startMonitoring({ network: true, console: true })`. Ego exposes buffered CDP events through `page.events()`; the bridge buffers network events by default and requires disabling `egoAutomated` before `Runtime.enable` to receive console events (handled in the bridge). `InspectorSession` is drained (1) before each step starts without a step id, so leftover events stay unassigned, and (2) after the step finishes with the step's `[startedAt, finishedAt]` window. Normalized events are labelled with that `stepId` only when their own timestamp is `>= startedAt` and `<= finishedAt + 250ms` (trailing tolerance only; no lookback before the step start), so events from an earlier step stay unassigned even when the next step starts within 500ms. Unassigned events are correlated by diagnosis time window and page label. Events are normalized with `NetworkCollector`/`ConsoleCollector`, redacted and attached to `TestResult.events` (and published to an `EventBus` when supplied). Monitoring problems are surfaced as `monitor:warning` run events without failing the case.
- **Normalization**: `network.request/response/failed`, `console.log/info/warning/error`, `page.error`. Failed requests with `metadata.canceled === true` are excluded from network error counts. HTTP 4xx/5xx remain `network.response` with their status and are surfaced as `http_error` when diagnosing. Pending requests use `pageLabel:requestId` keys so multi-page flows with identical request ids resolve to the right URL/method/timing. `network.failed` timestamps use the original CDP wall-clock time (`request.wallTime` + monotonic duration) when available, falling back to collection time only for orphan events.
- **Diagnosis**: after assertions/cleanup, non-passed results are classified deterministically by `buildFailureContext()` → `classifyFailure()`. P3.2/P3.2.2 correlation rules: events matching the failed step id are primary candidates; otherwise events without a step id are matched against the failed step's `[startedAt, finishedAt]` window with a strict start boundary (no lookback) and a 1s trailing tolerance only. Events whose `metadata.pageLabel` differs from the failed page are excluded from the primary diagnosis, as are events from other steps. Explicit locator failures take precedence over event-based categories, so an unrelated earlier JS exception becomes a `secondaryIssues` entry instead of the root cause. Precedence otherwise: policy/secret/cancel blocks, then browser `page.error`, `network_failure`, `http_error`, `console_error`, `timeout`, `locator_failure`, `assertion_failure`, `step_failure`, `unknown`. Diagnosis includes `primaryEventId`, `relatedEventIds`, `secondaryEventIds`, `secondaryIssues` and `confidence` (`high` for step-scoped/direct signals, `medium` for assertion-level or window-correlated events, `low` for unknown). `StepResult.pageLabel` records the active page for each step.

## Reporting (P4.1)

`src/reporting/html-report.ts` exposes `renderHtmlReport(result, { outputDir, batchId, generatedAt })`, a pure renderer producing one self-contained HTML document (inline CSS, no external assets) from `TestResult` + `events` + `diagnosis`. Evidence screenshot links are relativized against the report directory so screenshots remain viewable when artifacts are archived together. All dynamic text is HTML-escaped. The CLI `autoqa report` command loads `<run-dir>/result.json` (persisted wrapper or raw result), merges sibling `events.json` when embedded events are absent, and writes `<run-dir>/report.html` by default (`--out` overrides, `--events` supplies a custom events file).
- **Persistence**: `events.json` is written only when events exist; `history.jsonl` lines are one `RunSummary` per run, including `eventCount`, `networkErrorCount`, `consoleErrorCount`, `pageErrorCount` and `diagnosisCategory`.

### Report workspace and test overview (tester-bak compatible)

`src/reporting/workspace.ts` owns the tester-bak delivery layout under `reports/`: round directories `{YYYY-MM-DD}-{feature}-第{N}轮` (auto `max+1`, never overwritten) with `meta.json`, `01`~`06` templates, `证据/` and `自动化脚本/`, plus run artifact archiving into `证据/<runId>/`. `src/reporting/test-matrix.ts` defines the project-level `test-matrix.json` SSOT (`requirements → cases → executions[] → bugs`), normalization (unexecuted cases forced to `NOT_EXECUTED`, `UNMAPPED` requirement for cases without `req`, orphan attaching, derived `lastExecuted`/`lastResult`), idempotent incremental merging, run ingestion (minute-level local timestamps, no fabricated time) and Test DSL case ingestion. `src/reporting/test-overview.ts` renders the self-contained `test-overview.html` (stat cards incl. 已执行/未执行/执行率, filters incl. 仅未执行, collapsible requirement tree, round chips, bug lifecycle badges, HTML escaping). `overview-service.ts` writes project-level HTML + round `测试总览.html` snapshots and implements the interactive/non-interactive “是否生成测试总览？” decision. CLI: `workspace init`, `workspace repair-archive`, `overview`, and `run --round-dir` (archives artifacts, updates the matrix and prompts).

P5.3.3 reliability hardening:

- `matrix-lock.ts` — `writeFileAtomic()` (temp file + `fsync` + `rename`), `withFileLock()` (`open("wx")` exclusive lock with `pid/token/createdAt` owner, polling retry, stale-lock recovery for dead PIDs or malformed locks older than `staleMs`, token-checked release), `isProcessAlive()` and `FileLockTimeoutError`.
- Matrix concurrency — `updateTestMatrixFile(filePath, updater, options)` serializes read-modify-write under `<matrixPath>.lock`, publishes JSON atomically and skips writing when the updater returns `write: false`; `overview`, `run --round-dir` delivery and `workspace repair-archive` all use it.
- Cross-project isolation and runId dedupe — `overview --runs-dir` passes the target `project` to `ingestRunsIntoMatrix()`, which skips other projects' runs and emits an explicit skip warning; `MatrixExecution.runId` is the primary dedupe key (same `runId` is idempotent, different `runId`s are distinct executions even with identical round/date/time/result); legacy records without `runId` keep the previous round/date/time/result compatibility merging; multiple runs for the same case inside one `--runs-dir` ingest are aggregated instead of overwritten.
- Round directory exclusivity — `initReportRound()` creates the round directory with non-recursive exclusive `mkdir()`; concurrent initializers race atomically, exactly one succeeds and losers (including `workspace init` processes) throw `ReportRoundExistsError` before touching `meta.json` or templates.
- Archive consistency — `run --round-dir` archives first (`archiveRunToRound()` requires all source/evidence files, copies via temp+rename, writes `archive-manifest.json` with bytes/SHA-256) and only then locks and updates the matrix. Archive failure throws/reports `RunArchiveError` (runId, roundDir, archiveDir, reason, missingFiles, retry hint), exits non-zero and leaves the matrix without the execution; matrix-update failure after a successful archive reports the archive location and retry hint. `autoqa workspace repair-archive --round-dir <dir> --run-dir <dir>` re-runs archive + locked matrix ingestion idempotently, and `ingestRunsIntoMatrix` accepts explicit `resultFiles` so a repair ingests only that run.

Details: [report-workspace.md](report-workspace.md).

## Coverage gap analysis (P5 / P5.1 / P5.2 / P5.3 / P5.3.1 / P5.3.2)

`src/coverage/` owns requirement/page/case coverage comparison and supplemental candidate generation, migrated from tester-bak's `coverage-core.js` without browser or Playwright dependencies:

- `types.ts` — `CoverageReport`, `CoverageFeatureResult` (mapping/execution/pass/trust fields), `RequirementCoverageResult`, `CoverageIntegrity`, `CoverageSemanticSummary`, `SupplementalCase` (risk/approval fields), P5.3 `CoverageMapping`/`CoverageTrustPolicy`/`TestExecutionRecord`/`CoverageCaseExecutionDetail`/`CoverageTotals`/`CoverageMetricDenominators`/`CoverageLineage`, thresholds and option types (`schemaVersion: 1`, `engine: "autoqa"`).
- `matching.ts` — `normalizeLabel()`, `tokenize()`, `similarity()` (0.7 asymmetric overlap + 0.3 Jaccard, 0.93 substring boost), `maxSimilarityToParts()`, `isNoiseFeature()`, `normalizeFeatures()` (flattens AutoQA feature maps or legacy `page-baseline.json` into stable `PF-xxx` or `u-<sha1-8>` ids, extracting `requirementIds`) and `findDuplicateFeatureIds()`.
- `mapping.ts` — `DEFAULT_TRUST_POLICY`/`resolveTrustPolicy()` (P5.3.1 conservative defaults: text similarity `false` at `0.72`, step/assertion `true` at `0.65`, legacy executions `false`), `parseMappingInput()`/`normalizeMapping()` (source and review-status defaults, confidence clamp), `isGeneralizedLabel()` (generic labels, table/column headers such as `状态`/`名称`/`评分`, and type-suffix stripping), `mappingTypePriority()`/`mappingTypeLabel()`, `compareMappingPreference()`/`mergeFeatureMappings()` (confirmed > pending > rejected, then type priority, then confidence) and `buildDeterministicMappings()` (requirement-id links, step/assertion matches gated by trust thresholds, text similarity gated by threshold and generalized-label guard; untrusted candidates recorded as `pending`).
- `engine.ts` — `analyzeCoverageGap()` merges `requirement.cases` and `case.req` links, validates integrity (orphan requirement cases, missing requirement refs, duplicate requirement/case ids, duplicate/conflicting mappings, unknown mapping/execution targets, untrusted execution sources, execution time anomalies and duplicate run ids; `blockingIssueCount` gates `formalStats`) and counts only existing linked cases; scores cases by max of title/tags (1.0), `stepTexts` (×0.95), `assertionTexts` (×0.9), linked requirement text (×0.82) and execution notes (×0.78), recording `matchSource`; classifies features as `COVERED`/`MAPPED`/`AMBIGUOUS`/`GAP`/`REQUIREMENT_WITHOUT_CASE`, downgrading generalized labels to `AMBIGUOUS` and promoting features with confirmed mappings to `MAPPED`. `resolveCoveragePolicy()` normalizes `executionStrategy` (`any`/`all`/`majority`/`primary`, default `any`), `passStrategy` (`any`/`all`/`all-executed`/`majority`/`primary`, default `all`) and `executionDenominator`/`passDenominator`; `buildEffectiveExecutions()` selects the latest trusted `TestExecutionRecord` per case (excluding unknown/untrusted sources and time anomalies) and falls back to legacy `lastResult`/`lastExecuted` only when `allowLegacyExecutions` is enabled; `applyExecutionEvaluation()` aggregates execution/pass over every linked case (`matchedCaseIds`, including confirmed mappings) and fills `executionSummary`, `executionStatus` (incl. `partial`), `executionAt` and `matchedRequirementIds`; `applyTrustEvaluation()` computes per-feature `trust` over confirmed mappings; `buildMappingSummary()`, `buildCaseExecutionDetails()` and `buildExecutionDataSummary()` feed the five trusted metrics, `totals`, `metricDenominators`, `mappingSummary`, `caseExecutions` and `executionDataSummary`. `selectLatestExecution()` keeps the P5.2 legacy-snapshot ordering. Requirement results include `linkedCases` with per-case execution state. `applySemanticPass()` applies advisory semantic suggestions: unconfirmed ones only enter `semantic.reviewQueue` and a pending semantic mapping; only `confirmed: true` suggestions promote a non-COVERED feature to `MAPPED` with `matchSource: "semantic"` and a confirmed semantic mapping. `assessRisk()` implements the conservative supplement risk policy (`read-only`/`write`/`high-write`/`unknown`, unknown defaults to caution, `requiresApproval`, `autoExecutable` only for verified read-only). `generateSupplementalCases()` produces `CANDIDATE` / `PENDING` cases (`TC-SUP-xxx`, skipping existing ids) with risk reason and numbered steps.
- `execution/execution-normalizer.ts` — `normalizeExecutionRecord()`, status/source normalization, timestamp parsing, `recordFromTestResult()` (TestResult → `TestExecutionRecord` with diagnosis/assertion evidence, failing network/console events and events log) and `compareExecutionRecords()`/`selectLatestExecutionRecord()` (explicit time → source priority → natural runId).
- `execution/run-store.ts` — `ExecutionRecordStore` (same layout pattern as `FileResultStore`: `<runsDir>/<project>/<runId>/execution-record.json`; P5.3.2 `save()` is atomic and exclusive via temp file + `link()` publish with an `open("wx")` fallback, identical re-saves are idempotent, conflicting content throws `Duplicate execution runId ...` instead of overwriting, corrupt/unsupported existing files fail explicitly; `scan()`/`preview()` return non-throwing structured issues/actions and keep duplicate-`runId` records visible; recursive `list()` with project/batch/case/feature/status/source/since/until filters), `saveExecutionRecords()`, `scanExecutionRecords()`, `listExecutionRecords()` and `loadExecutionRecordsFromRunsDir()` (persisted `{ result }` wrappers or raw `TestResult`s, sibling `events.json` conversion, warnings and structured diagnostics for skipped/duplicate files).
- `semantic.ts` — `normalizeSemanticSuggestion()` validation, `renderSemanticMatchingPrompt()` prompt builder and `DEFAULT_SEMANTIC_THRESHOLD` (`0.8`); the `SemanticMatcher` provider interface is declared in `types.ts`.
- `markdown.ts` — Chinese Markdown renderers for gap reports (three dimensions, five trusted metrics, mapping review queue, formal stats, trust policy, execution evidence chain, integrity issues, semantic review, gaps/weak matches with execution status/linked-case summary/matched requirements, requirement issues with linked cases) and candidate cases (risk/approval/risk reason).
- `html.ts` — `renderCoverageGapHtml()` self-contained HTML coverage report (inline CSS, five metric cards, review queue, integrity, gaps, weak matches, evidence chain, requirement issues).
- `io.ts` — file loaders for feature maps, requirements (including tester-bak `test-matrix.json`), case files/directories (recursive `*.json`, extracting `stepTexts`/`assertionTexts` from AutoQA DSL steps/assertions and parsing `executedAt`/`runId`/`lastExecuted`), existing coverage-gap reports, alias configs (`aliases`, `excludePatterns`), coverage policy files, semantic suggestions, explicit mappings and execution records, returning warnings for skipped/duplicate entries.
- `audit.ts` (P5.3.2) — `buildCoverageAudit()`/`buildCoverageAuditMetrics()` build `CoverageReport.audit`: overview/data sources/dataVersion, five metric numerator/denominator/formula/integrity rows, coverage details, mapping evidence, anomaly inventory and four-state conclusion (`pass`/`risk`/`fail`/`insufficient`); rendered by `markdown.ts`/`html.ts`.
- `real-audit.ts` (P5.3.2) — `resolveRealAuditReportDir()`, `loadRealAuditBaselineFile()`, `runRealProjectAudit()` and `renderRealProjectAuditMarkdown()`: real-input SHA-256/bytes capture, `RealAuditDataMissingError` (missing real data => NOT executed, CLI exit 2), trusted vs raw statistics, P5.3.1 baseline recomputation/comparison, legacy-report difference notes and generalized-label checks.
- `sampling.ts` (P5.3.2) — `collectMappingSamples()`, `sampleMappingRelations()` (seeded deterministic hash + stratified round-robin by relation/bucket/category), `generateMappingSampleFile()`, annotation persistence (`recordSampleAnnotation()`, `loadMappingAnnotationsFile()`), `buildMappingAccuracyReport()` (unannotated never correct; accuracy `correct/(correct+incorrect)`, strict accuracy `correct/annotated`, automatic/manual and per-dimension breakdowns) and Markdown renderers.
- `execution/integrity.ts` (P5.3.2) — `auditExecutionHistory()` validates legacy matrix, Run Store, runs-dir and explicit records (duplicates, missing objects, invalid results/timestamps, unknown fields, project cross-talk, corrupt records with quarantine list) and `migrateExecutionHistory()` migrates into a Run Store with backup, quarantine copies/manifest, dry-run planning, idempotent unchanged detection, conflict refusal, failure records and post-migration integrity audit.
- `index.ts` — public exports.

The CLI exposes `autoqa coverage` (including `--semantic-suggestions`/`--semantic-threshold`, `--policy <file>` and `--execution-strategy`/`--pass-strategy`/`--execution-denominator`/`--pass-denominator` overrides, P5.3 `--mappings`/`--executions`/`--runs-dir`, trust-policy flags and `--html`), `autoqa supplement`, P5.3.2 `autoqa audit`, `autoqa sample-mappings`, `autoqa mapping-accuracy`, `autoqa integrity` and `autoqa migrate-executions`; candidate generation is dry-run only and never edits case files or matrices. Write/high-write/unknown candidates are not auto-executed and require approval, and candidates do not count toward coverage. AI semantic matching is advisory only: unconfirmed suggestions never change coverage status/rates.

CI report script `scripts/ci-report.mjs` parses Node TAP output and writes a GitHub step summary with pass/fail/skip counts, skip reasons, explicit real-project audit execution status (missing data => NOT executed) and Ego Live execution status.

## Phase gates

- P0: contracts, runtime adapter, runner, assertions, evidence, unit tests. (done)
- P1: verified Ego live adapter, runtime diagnostics, CLI smoke run. (done)
- P2: Intelligent Explorer and feature-map persistence. (done)
- P3: execution engine and safety foundations: strict DSL v0.3 schema, secret resolution/redaction, risk policy with approvals, expanded actions, retries/cancellation, run result persistence, CLI `validate` and policy flags. (done)
- P3.1: retry idempotency policy, screenshot masking, CLI preflight before runtime creation, two-level cancellation, run metadata and append-only history. (done)
- P3.2: multi-page network request isolation and correlated failure diagnosis (step/page/time-window association, confidence, secondary issues). (done)
- P3.2.1: accurate event attribution (pre-step drain, step-window stepId gating, CDP wall-clock failure timestamps). (done)
- P3.2.2: attribution boundary (strict step start boundary without lookback, adjacent-step boundary regression test). (done)
- P4: network/console event capture, normalized TestEvent model, deterministic failure diagnosis and event persistence. (done)
- P4.1: self-contained HTML report covering steps, assertions, evidence, events and diagnosis. (done)
- P5: coverage-gap analysis and dry-run supplemental case generation (`src/coverage/`, `autoqa coverage`, `autoqa supplement`, `smoke:p5`). (done)
- P5.1: three coverage dimensions (mapping/execution/pass), step/assertion matching, requirement/case integrity validation, advisory semantic matching with human confirmation gate, conservative risk policy for supplemental candidates. (done)
- P5.2: multi-case execution/pass aggregation, latest execution record selection by explicit time/runId, configurable coverage policy (`--policy` and strategy/denominator flags), requirement→feature→case three-layer links (`matchedRequirementIds`, `linkedCases`). (done)
- P5.3: trusted coverage mappings (`requirement-id`/`manual`/`step-match`/`assertion-match`/`text-similarity`/`semantic-suggestion`) with evidence, source and review status, trust policy and generalized-label protection, unified `TestExecutionRecord` + `ExecutionRecordStore` and runs-dir conversion, five trusted metrics with fixed denominators, formal-stat gating on blocking integrity issues, mapping review queue and execution evidence chain in Markdown, self-contained HTML coverage report, `smoke:p53`. (done)
- P5.3.1: conservative default trust policy (text similarity and legacy execution untrusted unless opted in, step/assertion threshold `0.65`), broader generic/table-label protection, Run Store history protection (idempotent identical save, reject duplicate-`runId` overwrite, duplicates remain visible for integrity errors), real tester-bak 习思三期 migration audit (`audit:p531`, auto-skipping `tests/real-project-coverage.test.ts`). (done)
- P5.3.2: atomic/exclusive Run Store writes and corruption/duplicate diagnostics, `CoverageReport.audit` layer (overview, metrics numerator/denominator/formula, details, mapping evidence, anomalies, four-state conclusion), real-project audit CLI (`autoqa audit`, missing data exit 2, baseline comparison with SHA-256 inputs), seeded stratified mapping sampling + human annotation accuracy, execution history integrity/migration (`autoqa integrity`, `autoqa migrate-executions`, dry-run/backup/quarantine/idempotency/post-integrity), TAP-based CI summaries with explicit real-audit and Ego Live status. (done)
- Report workspace & test overview (tester-bak compatible `reports/` round folders, `meta.json`, `test-matrix.json` SSOT with unexecuted-case visibility, `test-overview.html` + round `测试总览.html`, post-run overview prompt, `workspace init` / `overview`), hardened in P5.3.3: cross-project `runs-dir` isolation with warnings, `runId`-based execution dedupe with legacy fallback, project-level file lock + atomic JSON publish, exclusive round directory creation, archive-first delivery with `archive-manifest.json`/`RunArchiveError` and `workspace repair-archive` recovery. (done)
- P6–P8: Jev judgment integration, six-stage workflow orchestration and knowledge base. (planned)
