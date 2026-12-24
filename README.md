# AutoQA 2.0

AI-driven Web testing agent built around **Ego as the primary browser execution engine**.

> Status: P1 (live Ego integration), P2 (Intelligent Explorer), P3 + P3.1/P3.2/P3.2.2 (execution engine, safety foundations, execution hardening, diagnosis correlation, event attribution), P4 (network/console event capture + failure diagnosis), P4.1 (self-contained HTML report), P5 (coverage-gap analysis + dry-run supplemental cases), P5.1 (three coverage dimensions, step/assertion matching, integrity validation, advisory semantic matching, conservative risk policy), P5.2 (multi-case aggregation, latest-execution-record selection, configurable coverage policies, requirement→feature→case three-layer links), P5.3 (trusted mappings with human review queue, generalized-label protection, unified execution records + Run Store, five trusted coverage metrics, formal-stat gating, Markdown/HTML coverage reports), P5.3.1 (conservative default trust policy, non-overwriting Run Store history, broader generic/table-label protection, real tester-bak data audit), P5.3.2/P5.3.3 (coverage audit hardening, execution history integrity/migration, mapping sampling, tester-bak-compatible report workspace and test overview with locking/atomic publish/archive-first delivery), P7 (six fixed business agents A1–A6, orchestration state machine with budgets/resume/retest loop, AI provider layer with structured output/fallback/logging, knowledge base, `autoqa test-ai` CLI), P7.1 (environment fingerprint reuse guard, control-matching confidence, DSL v0.4 business-result assertions, A5 assertion-strength/evidence review, real-Ego end-to-end acceptance) and P7.2-1 (agent engineering: `blockers`/`evidenceRefs`/`artifactRefs` protocol, file-level artifact schemas, retest route classification, legacy tolerant reads, prompt versioning/truncation and prompt-doc consistency tests) are working. AutoQA can validate strict Test DSL v0.3 cases, apply risk policy and secret redaction, drive a real Ego browser through expanded actions, mask sensitive fields in screenshot evidence, read semantic snapshots, capture network/console events over CDP with accurate step attribution, diagnose failures deterministically, explore a multi-page site into a persisted feature map, persist run results/events/history, render a readable HTML report, analyze feature/requirement/case coverage gaps with auditable mapping/execution evidence and generate dry-run supplemental candidates, and run a six-stage requirement→exploration→design→execution→quality→report workflow with design/quality gates, retest loop, report workspace and advisory-only AI.

## Product principles

- Ego-first: new browser execution features target Ego; Playwright is not a new development path.
- Keep the test platform independent of Ego APIs through a narrow adapter boundary.
- A click is not a pass: business assertions and evidence determine outcomes.
- Deterministic rules first; AI judgment is an assistive layer, never the sole source of truth.
- Every run produces machine-readable JSON and human-readable artifacts.

## Architecture

```text
CLI: autoqa test-ai <init|run|stage|status|approve|cancel|report>
          │
AgentOrchestrator (P7, src/orchestrator/)          — scheduling infrastructure, not a seventh agent
  ├─ State machine: CREATED → REQUIREMENT_ANALYSIS → PAGE_EXPLORATION → TEST_DESIGN
  │                 → DESIGN_GATE → TEST_EXECUTION → QUALITY_ASSESSMENT
  │                 → (RETEST_REQUIRED → TEST_DESIGN loop) → TEST_REPORT → COMPLETED
  ├─ Budgets: maxRetestRounds / maxCasesPerTask / maxAICalls / stageTimeoutMs / maxTotalRunMs / maxStageRetries
  └─ Resume / cancellation / concurrent-run lock / approval gate / project isolation
          │
Six fixed business agents (src/agents/)
  ├─ A1 Requirement Analysis  (requirement-analysis/)  → modules, features, rules, roles, source refs, unknowns
  ├─ A2 Page Exploration      (page-exploration/)       → reuses src/explorer/, page prototypes, unexplored reasons
  ├─ A3 Test Design           (test-design/)            → 9 dimensions, scenarios, DSL v0.4 cases, design gate
  ├─ A4 Test Execution        (test-execution/)         → reuses core runner.ts → src/ego/ (Ego only, no AI)
  ├─ A5 Quality Assessment    (quality-assessment/)     → independent review, defects, gaps, retest request
  └─ A6 Test Report           (test-report/)            → 6 metrics, defects, coverage, tester-bak workspace
          │
AI assist layer (src/ai/)     — advisory only: provider, structured JSON, timeout/fallback, budget, logs, secrets guard
Knowledge base (knowledge/)   — versioned dimensions/pages/security/boundary/defect/gate rules + tester-bak methodology
          │
AutoQA Core
  ├─ Test DSL v0.4 (v0.3 compatible) + JSON Schema Validation (Ajv)
  ├─ Runner + Lifecycle + Retries + Cancellation
  ├─ Risk Policy (safe / caution / destructive + approvals)
  ├─ Secrets Resolver + Redaction
  ├─ Assertion Engine
  ├─ Evidence Manager (redacted screenshot with sensitive-field masking + snapshot)
  ├─ Event Bus + Network/Console Inspector (normalized CDP events)
  ├─ Failure Diagnosis (deterministic rule-based classification)
  ├─ Result Store (result.json + evidence-index.json + events.json + history.jsonl)
  ├─ HTML Report Generator (steps + assertions + evidence + events + diagnosis)
  ├─ Intelligent Explorer (feature map + snapshots + API capture)
  ├─ Coverage Gap Analyzer (requirements ↔ pages ↔ cases + dry-run supplement)
  ├─ Report Workspace + Test Overview (tester-bak compatible reports/, test-matrix.json)
  └─ Result Model
          │
Ego Adapter (only browser boundary)
  ├─ EgoLiveRuntime / EgoLiveTaskSpace / EgoLivePage
  ├─ ego-bridge.ts (runs inside `ego-browser nodejs`)
  ├─ TaskSpace / Page lifecycle
  ├─ Snapshot / semantic locators
  └─ DOM evaluation / CDP fallback
          │
Ego Runtime / Chromium (verified ego-browser 0.6.5.39, guide v2.3.1)
```

### How the live adapter talks to Ego

Ego's `createTaskSpace` / `page.*` APIs only exist inside the `ego-browser nodejs` runtime. AutoQA therefore launches one long-lived bridge process:

1. `EgoLiveRuntime.create()` spawns `ego-browser nodejs` and pipes the compiled `src/ego/ego-bridge.ts` as the script.
2. The bridge listens on a random `127.0.0.1` port and writes the port to a temp ready file.
3. AutoQA connects over a newline-delimited JSON RPC socket. Each TaskSpace/Page adapter method maps to one verified Ego API call.
4. `runtime.close()` finishes remaining TaskSpaces and shuts the bridge down.

## Repository layout

```text
src/
  core/          # test case model, strict schema validation, runner, lifecycle, result types, case version
  assertions/    # deterministic business assertions
  evidence/      # screenshot (masked) and redacted semantic snapshot evidence
  secrets/       # ${ENV} secret resolution and redaction
  policies/      # risk policy and approval decisions
  storage/       # run result, events, evidence-index and history persistence
  reporting/     # self-contained HTML run report + reports/ workspace, test-matrix merge and test-overview renderer
  events/        # TestEvent model, event bus, CDP inspector/collector session
  network/       # network request/response/failure collector
  console/       # console message / uncaught exception collector
  judgment/      # deterministic failure classification and diagnosis context
  ego/
    contracts.ts # AutoQA browser boundary (independent of Ego SDK)
    targets.ts   # target normalization and count selector parsing
    live-adapter.ts # live EgoRuntimeAdapter over the bridge
    ego-bridge.ts   # script executed inside `ego-browser nodejs`
    runtime-info.ts # installed Ego diagnostics
  explorer/
    explorer.ts  # Intelligent Explorer crawl + persistence
    browser-scripts.ts # self-contained in-page DOM/feature extraction
    core.ts      # URL normalization, link filtering, feature flattening
    types.ts     # feature map / baseline schema
  coverage/
    types.ts     # coverage report / supplemental candidate data model
    matching.ts  # label normalization, similarity, noise filter, feature flattening
    mapping.ts   # typed mappings, trust policy, generalized-label guard, merging
    engine.ts    # coverage-gap analysis, integrity validation, policy aggregation, trusted metrics, risk assessment, semantic gate
    semantic.ts  # advisory semantic matching prompt builder + suggestion validation
    execution/   # TestExecutionRecord normalization (recordFromTestResult) + ExecutionRecordStore (Run Store adapter)
    markdown.ts  # Chinese Markdown gap/candidate reports
    html.ts      # self-contained HTML coverage report
    io.ts        # feature map / requirements / case directory / alias / policy / semantic suggestion / mappings / execution record loaders
    index.ts     # public coverage module exports
  cli/           # `autoqa` CLI: doctor / validate / run / report / explore / coverage / supplement / test-ai
  ai/            # P7 AI provider layer: provider interface, mock + OpenAI-compatible, structured output, AIAssist, call logs
  agents/        # P7 six fixed business agents A1–A6 (base/ + requirement-analysis / page-exploration / test-design / test-execution / quality-assessment / test-report)
  orchestrator/  # P7 workflow state machine, task/retry/retest managers, workflow store
  knowledge/     # P7 knowledge loader (loadKnowledge, requiredDimensions, ...)
knowledge/       # P7 versioned rules (dimensions, tester-bak methodology, page types, security triggers, boundary rules, defect classification, design gate + budgets)
schemas/
  test-case.schema.json # Test DSL v0.3 JSON Schema
  test-case.v0.4.schema.json # Test DSL v0.4 JSON Schema (additive, v0.3 compatible)
  agent-task.schema.json / agent-result.schema.json / workflow-state.schema.json / ... # P7 agent protocol + stage output schemas (14 new)
examples/
  p1-smoke.ts    # live P1 acceptance flow against a local fixture
  p1-smoke/case.json / login.html
  p3-smoke.ts    # live P3 action + persistence acceptance flow
  p3-smoke/      # form/page2/upload fixture + local server helper
  p4-smoke.ts    # live P4 network/console/error event acceptance flow
  p4-smoke/      # events fixture (requests, HTTP 500, refused request, console + page errors)
  p5-smoke.ts    # live Ego explore -> coverage-gap analysis -> supplemental candidates
  p53-smoke.ts   # live Ego explore + execute -> Run Store -> trusted coverage report (JSON/MD/HTML)
  p531-real-audit.ts # tester-bak 习思三期 real-data migration/association audit (JSON/MD)
  explorer-smoke.ts # live P2 exploration against a multi-page fixture
  explorer-site/ # multi-page fixture site + local server helper
  p7-smoke.ts    # P7 offline six-agent workflow smoke (in-memory Ego stand-in + local fixture)
  p7-live-smoke.ts # P7 live six-agent workflow smoke with real Ego against a local fixture
  ai-provider.ts # AI layer demo: structured output repair, AIAssist budget/fallback, env config, call log
tests/           # unit tests + live Ego tests (auto-skip when Ego is absent); P7 tests: p7-ai / p7-agents-design / p7-agents-execution / p7-orchestrator
docs/            # architecture, DSL, coverage, report workspace, migration notes, P7 architecture/protocol/prompts/dsl-gaps/acceptance
```

## Requirements

- Node.js 20+ (verified with Node 24 locally)
- npm 10+
- Ego Lite installed and available in the execution environment for real browser runs
- Verified baseline: `ego-browser 0.6.5.39`, Chromium `158.0.8127.89`, embedded Node `v26.13.0`, `ego-browser skill` usage guide `v2.3.1`

## Setup

```bash
npm install
npm run typecheck
npm test
```

`npm test` runs the TypeScript build, unit tests, and the live Ego tests when `ego-browser` is in `PATH`. If Ego is not installed (for example on CI), live tests are skipped automatically; the real-project audit test (`tests/real-project-coverage.test.ts`) is likewise skipped when tester-bak 习思三期 report data is not available locally.

## Commands

```bash
# Inspect the installed Ego runtime and API guide version
npm run doctor

# P1 acceptance smoke: real Ego browser opens a local web page,
# fills a login form, clicks, waits, asserts, and saves evidence
npm run smoke:p1

# P2 acceptance smoke: explore a multi-page fixture, expand a collapsed menu,
# collect DOM features + Resource Timing APIs + snapshots, persist feature map
npm run smoke:p2

# P3 acceptance smoke: select/check/upload/scroll/dialog/newPage actions,
# assertions, evidence and run result persistence
npm run smoke:p3

# P4 acceptance smoke: collect real CDP network/console/page-error events,
# normalize them into TestEvent records, diagnose failures and persist the run
npm run smoke:p4

# P5 acceptance smoke: real Ego explore -> coverage-gap analysis -> dry-run
# supplemental candidates (JSON + Markdown)
npm run smoke:p5

# P5.3 acceptance smoke: real Ego explore -> execute case -> Run Store ->
# trusted coverage analysis with explicit mapping (JSON + Markdown + HTML)
npm run smoke:p53

# P5.3.1 real-project audit against tester-bak 习思三期 historical data
# (auto-skips in tests when tester-bak data is absent)
npm run audit:p531

# Validate a test case against Test DSL v0.4 (v0.3 compatible)
npm run cli -- validate examples/p1-smoke/case.json

# Explore any real site into a persisted feature map
npm run cli -- explore https://your-site.example/ \
  --project my-project \
  --max-pages 10 \
  --max-depth 1 \
  --expand-menus \
  --out artifacts/explorer/feature-map.json \
  --evidence-dir artifacts/explorer/snapshots

# Run any JSON test case from the CLI (persists result to artifacts/runs by default).
# Additional flags: --mask-selector <css> (repeatable), --batch-id, --run-id,
# --no-monitor (disable CDP event monitoring)
npm run cli -- run examples/p1-smoke/case.json \
  --base-url http://127.0.0.1:4173 \
  --evidence-dir artifacts/p1-smoke-cli \
  --results-dir artifacts/runs

# Render a self-contained HTML report from a persisted run directory or result.json
npm run cli -- report artifacts/runs/autoqa/<run-id>
npm run cli -- report artifacts/runs/autoqa/<run-id>/result.json --out artifacts/reports/<run-id>.html

# Report workspace (tester-bak compatible): create reports/{date}-{feature}-第{N}轮/
# with meta.json, 01~06 templates, 证据/ and 自动化脚本/ (round auto = max+1, never overwritten)
npm run cli -- workspace init \
  --project 习思三期 --feature 登录 --env https://test.example --author 张三

# Run a case into that round: archives 证据/<runId>/, updates reports/{project}/test-matrix.json,
# then asks “是否生成测试总览？” (--overview yes|no for non-interactive; default no still updates JSON)
npm run cli -- run cases/TC-LOGIN-01.json \
  --round-dir "reports/2026-12-23-登录-第1轮" --requirement R-1

# Merge matrices / runs / unexecuted case files and render the overview.
# Writes reports/{project}/test-matrix.json + test-overview.html and, with --round,
# the round snapshot <round>/测试总览.html. --ask prompts; --no-render updates JSON only.
npm run cli -- overview \
  --project 习思三期 \
  --matrix ../tester-bak/reports/习思三期/test-matrix.json \
  --round "reports/2026-12-23-登录-第1轮"
npm run cli -- overview --project 习思三期 --runs-dir artifacts/runs --cases cases/

# Retry a failed archive/repair delivery for one persisted run (archive first,
# then locked matrix update); idempotent when the archive already exists
npm run cli -- workspace repair-archive \
  --round-dir "reports/2026-12-23-登录-第1轮" \
  --run-dir artifacts/runs/习思三期/<run-id>

# Analyze coverage gaps between feature map, requirements and cases (tester-bak
# test-matrix.json / page-baseline.json are accepted directly)
npm run cli -- coverage \
  --feature-map artifacts/explorer/feature-map.json \
  --requirements cases/test-matrix.json \
  --cases cases/ \
  --out artifacts/coverage/coverage-gap.json

# Generate dry-run supplemental candidates from coverage-gap.json
npm run cli -- supplement \
  --gap artifacts/coverage/coverage-gap.json \
  --out artifacts/coverage/supplemental-cases.json

# P5.3: trusted coverage with explicit mappings, execution records / Run Store
# and a self-contained HTML report. Defaults are conservative (text similarity
# and legacy lastResult/executions are untrusted); legacy projects may opt in
# with --allow-text-similarity true --allow-legacy-executions true.
npm run cli -- coverage \
  --feature-map artifacts/explorer/feature-map.json \
  --requirements cases/test-matrix.json \
  --cases cases/ \
  --mappings artifacts/coverage/mappings.json \
  --executions artifacts/coverage/executions.json \
  --runs-dir artifacts/runs \
  --out artifacts/coverage/coverage-gap.json \
  --md artifacts/coverage/coverage-gap.md \
  --html artifacts/coverage/coverage-gap.html

# P5.3.2: real-project coverage audit (trusted vs raw, baseline check, checksums).
# Missing real data exits 2 and is reported as NOT executed (no fabricated data).
npm run audit:p532

# P5.3.2: mapping accuracy sampling + annotation + accuracy report
npm run cli -- sample-mappings \
  --feature-map ../tester-bak/reports/习思三期/page-baseline.json \
  --requirements ../tester-bak/reports/习思三期/test-matrix.json \
  --allow-text-similarity true --allow-legacy-executions true \
  --size 20 --seed 20261223
npm run cli -- sample-mappings \
  --feature-map ../tester-bak/reports/习思三期/page-baseline.json \
  --requirements ../tester-bak/reports/习思三期/test-matrix.json \
  --size 20 --seed 20261223 \
  --annotate <sampleId>=正确 --annotate <sampleId>=错误 --note "人工复核"
npm run cli -- mapping-accuracy

# P5.3.2: execution history integrity audit and migration (dry-run first)
npm run cli -- integrity \
  --matrix ../tester-bak/reports/习思三期/test-matrix.json
npm run cli -- migrate-executions \
  --matrix ../tester-bak/reports/习思三期/test-matrix.json \
  --out-dir artifacts/p532-integrity/migrated --dry-run
npm run cli -- migrate-executions \
  --matrix ../tester-bak/reports/习思三期/test-matrix.json \
  --out-dir artifacts/p532-integrity/migrated

# Caution/destructive cases require explicit opt-in plus an approval id
npm run cli -- run cases/cleanup.json \
  --base-url https://staging.example \
  --allow-destructive \
  --approval-id CHG-2042 \
  --approved-by qa-lead

# P7 six-agent workflow smoke (offline in-memory Ego stand-in + local fixture)
npm run smoke:p7

# P7 six-agent workflow smoke with real Ego against a local fixture (no production site)
npm run smoke:p7-live

# P7.1 real-Ego end-to-end acceptance against a local controllable fixture site
# (7 stages + approval + retest round + preset defects + data cleanup; non-production)
npm run smoke:p71

# Output layout (all under the git-ignored reports/ tree):
#   reports/<date>-<feature>-第N轮/     human-facing deliverable round (A6 report workspace)
#   reports/_runs/<runId>/              per-run raw data: workspace/, inputs/, probes/, logs/, acceptance summaries
# Historical runs archived under artifacts/_archive/ are local-only and never committed.

# P7 AI layer demo (mock/scripted provider; no real API key required)
npm run example:ai-provider
```

### P7: `autoqa test-ai` (six-agent workflow)

```bash
# Create a task from a requirement file (or --requirement-text) and run the full workflow
npm run cli -- test-ai init --project p7-demo --task T-001 \
  --requirement requirements.md \
  --project-url http://127.0.0.1:4173/index.html \
  --environment test --feature 示例系统 --author qa

# Run / resume (idempotent; completed stages are kept, unexecuted cases are reused by runId/caseId)
npm run cli -- test-ai run --project p7-demo --task T-001
npm run cli -- test-ai resume --project p7-demo --task T-001

# Run a single stage, inspect status, approve waiting caution cases, cancel, list report files
npm run cli -- test-ai stage --project p7-demo --task T-001 --stage TEST_DESIGN
npm run cli -- test-ai status --project p7-demo --task T-001 --json
npm run cli -- test-ai approve --project p7-demo --task T-001 --all --continue
npm run cli -- test-ai cancel --project p7-demo --task T-001
npm run cli -- test-ai report --project p7-demo --task T-001
```

- **Options**: `--workspace <dir>` (default `reports/_runs/test-ai`), `--reports-root <dir>` (default `reports`), `--base-url`, `--allow-caution`, `--allow-destructive`, `--approval-id`, `--approved-by`, `--max-cases`, `--max-retest-rounds`, `--max-ai-calls`, `--max-stages`, `--budgets <file>`, `--json`.
- **Exit codes**: `0` COMPLETED/RUNNING/CREATED/RETEST_REQUIRED, `2` BLOCKED/FAILED, `3` WAITING_APPROVAL, `4` NEEDS_INPUT, `5` CANCELLED, `1` argument/config/task errors.
- **Task layout**: `<workspace>/<projectId>/<taskId>/{workflow-state.json, events.jsonl, agent-tasks/, agent-results/, round-N/...}`. Task artifacts, `artifacts/` and `reports/` are git-ignored and never committed.
- **AI configuration** (all optional; environment variables only, never stored in cases/results/state): `AUTOQA_AI_PROVIDER=none|mock|openai-compatible|openai` (default `none`), `AUTOQA_AI_API_KEY`, `AUTOQA_AI_MODEL`, `AUTOQA_AI_BASE_URL`, `AUTOQA_AI_TIMEOUT_MS`, `AUTOQA_AI_MAX_RETRIES`. Without AI, the workflow still runs fully deterministically; AI only contributes advisory structured suggestions.
- **Safety**: test only within authorization; production destructive/attack testing is forbidden by default; `caution`/`destructive` cases require explicit opt-in **and** approval (approval cannot bypass risk switches); prompts never contain real passwords/tokens; the report and cases never write credentials.
- **P7.2-1 agent engineering**: every `AgentResult` may carry structured `blockers` (`code/message/missingInputs`) and `evidenceRefs`; `AgentTask.artifactRefs` records structured input artifact refs + schema names; A3/A4/Orchestrator/A6 validate newly written `test-scenarios`/`test-cases`/`test-design-coverage`/`design-gaps`/`execution-summary`/`design-gate-result`/`coverage-analysis`/`unexecuted` artifacts against `schemas/*.schema.json`; A5 classifies coverage gaps into `design | assertion_upgrade | reexecute | manual` routes consumed by A3; legacy artifacts failing file-level schema validation degrade to warnings; A5/A6 prompt versions are recorded in `ai-suggestion.note` (`promptVersion=...`) and AI prompts declare truncation semantics. Details: `docs/p7-agent-protocol.md`, `docs/p7-agent-architecture.md`, `docs/p7.2-code-audit.md`.

For the CLI examples above, serve `examples/p1-smoke/` with any static server on port 4173 (the page has no external dependencies).

## Verified Ego API mapping (0.6.5.39 / guide v2.3.1)

| AutoQA contract | Verified Ego API |
| --- | --- |
| `runtime.createTaskSpace(name)` | `createTaskSpace(name)` |
| `runtime.useTaskSpace(name)` | `useTaskSpace(nameOrId)` |
| `task.finish({ keep })` | `task.finish({ keep })` — closes agent Pages and releases the space |
| `page.goto(url, opts)` | `page.goto(url, { timeout, waitUntil })` |
| `page.snapshot(opts)` | `page.snapshot({ scope, root, includeActionMarks, includeStableLocator })` |
| `page.getText()` | `page.evaluate(() => document.body.innerText)` |
| `page.click(target)` | `page.click(selector, { timeout })` |
| `page.fill(target, value)` | `page.fill(selector, value, { timeout })` |
| `page.select(target, value)` | `page.selectOption(selector, value, { timeout })` |
| `page.setInputFiles(target, paths)` | `page.setInputFiles(selector, paths)` |
| `page.isChecked(target)` | Accessibility tree (`Accessibility.getFullAXTree`) for role locators, CSS/XPath evaluation otherwise |
| `page.waitForSelector(target, opts)` | `page.waitForSelector(selector, { state, timeout })` |
| `page.scroll(opts)` | `page.evaluate(() => window.scrollTo/scrollBy(...))` (Ego has no native page scroll API) |
| `page.acceptDialog(prompt?)` / `dismissDialog()` | `page.acceptDialog(promptText?)` / `page.dismissDialog()` |
| `task.newPage()` | `task.newPage()` → adapter caches the returned page label |
| `page.isVisible(target)` | `page.waitForSelector(selector, { state: "visible", timeout })` with timeout → `false` |
| `page.count(css/xpath/text)` | `page.evaluate(...)` |
| `page.count(role)` | `page.cdp("Accessibility.getFullAXTree")` role/name matching |
| `page.evaluate(script, arg)` | `page.evaluate(fnOrString, arg)` (bridge rebuilds self-contained function sources) |
| `page.currentUrl()` / `title()` | `page.url()` / `page.title()` |
| `page.screenshot(path)` | `page.cdp("Page.captureScreenshot", { format: "png", fromSurface: true }, { timeout })` with bounded retries |
| `page.close()` | `page.close()` |

### Lifecycle notes

- `page.close()` only closes one tab. Ego's goal-end protocol is `task.finish({ keep: [] })`, which the runner calls in `finally` after capturing evidence.
- `task.finish({ keep: [] })` is mandatory in Ego even if the Page was closed first; closing a Page is not equivalent to finishing a TaskSpace.

### Known Ego 0.6.5.39 behavior handled by the adapter

- `page.screenshot()` and `Page.captureScreenshot` can wait 15s for a fresh compositor frame when the browser window is occluded, especially with no new visual activity. The adapter uses short bounded CDP timeouts and retries from the Page surface.
- Do **not** use `fromSurface: false`: it captures the whole browser window, which can include unrelated user tabs. Only `fromSurface: true` is used so evidence belongs to the test Page.
- `label:` is not an Ego locator form. Use Ego selector forms such as `role:`, `css:`, `text:`, `xpath:`, `ref:`, `@ref`, `loc=...`, or raw CSS.

## Intelligent Explorer (P2)

`exploreSite()` (and `autoqa explore`) drives the live Ego adapter to:

- Walk the entry URL and same-origin links (BFS, bounded by `--max-pages` and `--max-depth`).
- Extract visible interactive features via `page.evaluate()`: `menu`, `tab`, `button`, `link`, `input`, `upload`, `download`.
- Optionally expand collapsed menus (`aria-expanded="false"` non-link controls) before extraction.
- Capture occurred fetch/XHR calls from Resource Timing as `api` features.
- Save a full-page Ego snapshot with stable locators per visited page.
- Persist `feature-map.json` with legacy-compatible `schemaVersion: 1`, `pages`, API endpoints, and flattened `PF-xxx` features with stable FNV-1a `featureKey`.

Safety filters skip non-HTTP links, asset/download extensions, and destructive/logout routes (`logout`, `signout`, `delete`, `download`, `export`, `退出`, `删除`, etc.) while still allowing normal GET navigation. A failed `goto` is recorded as a page error with empty features instead of leaking the previous page's data.

## Test execution engine and safety (P3)

- **Strict DSL validation**: cases are validated against `schemas/test-case.schema.json` (Ajv, `additionalProperties: false`, unique step ids) by `autoqa validate` and again before execution.
- **Expanded actions**: `select`, `check`, `uncheck`, `upload`, `waitSelector`, `waitUrl`, `scroll`, `acceptDialog`, `dismissDialog`, `newPage`, `switchPage` in addition to P1 `goto`/`click`/`fill`/`wait`.
- **Retries**: per-step `retry: { maxAttempts, delayMs }`; failed attempts are recorded in `StepResult.attempts` and `step:retry` events.
- **Cancellation**: `runCase(..., { signal })` stops between actions/waits and still captures cleanup and `task.finish`.
- **Risk policy**: `safe` runs by default; `caution` requires `--allow-caution` + approval id; `destructive` requires `--allow-destructive` + approval id. Blocked cases return `status: "blocked"` without opening a browser.
- **Secrets**: `${ENV_NAME}` placeholders in step values are resolved from `options.env`/`process.env`; missing variables block the run before the browser opens, and resolved values are masked as `***` in events, errors, results and snapshot evidence.
- **Result persistence**: `autoqa run` stores `artifacts/runs/<project>/<runId>/result.json`, `evidence-index.json`, optional `events.json`, and appends one summary line to `<project>/history.jsonl` (`schemaVersion: "autoqa.run.v1"`); override the root with `--results-dir`.

### Execution hardening (P3.1)

- **Retry policy**: only `wait`, `waitSelector`, `waitUrl` and `fill` are retryable by default; side-effecting actions (`click`, `upload`, `goto`, dialog actions, ...) require `retry.idempotent: true`, and `retry.idempotent: false` explicitly denies retries. The policy is enforced at validation time before any runtime is created.
- **Screenshot masking**: before every screenshot, sensitive regions (`password`/`token` inputs, `[data-autoqa-sensitive]`, `[data-sensitive]`, plus `--mask-selector` extras) are covered by an opaque overlay and removed afterwards. If the adapter cannot mask, capture is refused instead of leaking an unmasked screenshot.
- **CLI preflight**: risk policy and secret resolution are evaluated before the CLI spawns the Ego bridge; blocked runs are persisted as results without opening a browser.
- **Two-level cancellation**: soft cancel (AbortSignal) stops between actions/waits and still runs cleanup; if an in-flight action exceeds the grace period (`cancelGraceMs`, default 5s), the runner force-closes the bridge transport (`runtime.forceClose()`), since Ego has no API to interrupt an in-flight action.
- **Result metadata and history**: results record `runId`, `caseVersion` (stable hash of case content), priority, tags and optional `batchId`; `history.jsonl` is append-only and `result.json` carries a `summary` with step/assertion/evidence/event/error counts and diagnosis category.
- **Secret redaction** also applies to collected events (`events.json` never contains resolved secret values).

## Event monitoring and failure diagnosis (P4)

- **Event model**: `TestEvent` (`src/events/types.ts`) covers `network.request`, `network.response`, `network.failed`, `console.log/info/warning/error` and `page.error`, with `runId`, `caseId`, step scope, timestamp, URL/method/status/message and optional evidence links.
- **Inspector**: `InspectorSession` drains page CDP buffers before each step starts (leftover events stay unassigned) and after it finishes with the step's time window; events are labelled with that `stepId` only when their own timestamp is `>= startedAt` and `<= finishedAt + 250ms` (trailing tolerance only, no lookback before the step starts), so a late async error from an earlier step is never mislabelled as the current step even when steps run within 500ms of each other. Raw CDP events are normalized through `NetworkCollector` / `ConsoleCollector`, redacted and pushed onto the `EventBus`. Monitoring is enabled by default and can be disabled with `monitor: false` / `--no-monitor`. Pending requests are keyed by `pageLabel + requestId` so identical CDP request ids on different pages never mix URLs, methods or timings, and `network.failed` events use the original CDP wall-clock time (request `wallTime` + duration) when available.
- **Failure diagnosis**: non-passed results get a deterministic `diagnosis` (`category`, `summary`, `failedStepId`, `primaryEventId`, `relatedEventIds`, `secondaryEventIds`, `secondaryIssues`, `indicators`, `confidence`) from `src/judgment/`. Events are correlated with the failed step id, the active page label and the failed step's time window (strict start boundary, no lookback); events from other steps/pages are demoted to secondary issues instead of overriding a direct locator/timeout failure. Categories include policy/secret/cancellation blocks, browser `page.error`, `network_failure`, `http_error`, `console_error`, `timeout`, `locator_failure`, `assertion_failure` and `step_failure`; explicit request cancellations are ignored as network failures.
- **Persistence**: collected events are written to `events.json` next to `result.json`; summary counts (`eventCount`, `networkErrorCount`, `consoleErrorCount`, `pageErrorCount`, `diagnosisCategory`) are stored in `summary` and `history.jsonl`.

## HTML test report (P4.1)

`autoqa report <run-dir|result.json> [--out <file>] [--events <file>]` renders one self-contained HTML file (`renderHtmlReport()` in `src/reporting/html-report.ts`) with inline CSS and no external dependencies:

- Header metadata: case id/version, run id, batch id, status, project/environment/priority/tags, risk decision, timestamps and duration.
- Summary cards: steps passed/total, assertions passed/total, event counts (network failures, HTTP errors, console errors, page errors) and evidence count.
- Diagnosis panel: category, confidence, summary, failed step, primary event, related/secondary event ids and secondary issues (or a pass callout when the case passed).
- Tables for steps (status, page label, duration, attempts, message), assertions (type, status, message, expected/target) and evidence.
- Evidence gallery with screenshots embedded via relative paths from the report directory (remaining valid when the run directory is archived) and links for snapshots.
- Network/console section: type counts, significant events table (`network.failed`, HTTP 4xx/5xx, `console.error`/`warning`, `page.error`) and a collapsible full event table.
- All dynamic content is HTML-escaped; default output is `<run-dir>/report.html`; `events.json` is merged automatically when `result.json` has no embedded events.

See [docs/test-case-dsl.md](docs/test-case-dsl.md) for the full DSL v0.4/v0.3 reference.

## Coverage gap analysis and supplemental cases (P5 / P5.1 / P5.2 / P5.3 / P5.3.1 / P5.3.2)

`src/coverage/` ports tester-bak's coverage workflow into AutoQA without browser dependencies:

- **`autoqa coverage`** compares a feature map (from `autoqa explore` or legacy `page-baseline.json`), requirements (`test-matrix.json` or requirements JSON) and test cases (AutoQA DSL JSON, matrix files, or recursive case directories). It normalizes labels, applies token similarity with aliases/exclusions, extracts case step/assertion texts (`stepTexts`/`assertionTexts`), filters noise features, and classifies every feature as `COVERED`, `MAPPED`, `AMBIGUOUS`, `GAP`, or `REQUIREMENT_WITHOUT_CASE`. Requirement links from `requirement.cases` and `case.req` are merged bidirectionally, and requirement-side flags `withoutCases` / `notObserved` are reported.
- **Three coverage dimensions (P5.1)**: the report separates feature **mapping** coverage (`mappingRate`/`strictMappingRate`), test **execution** coverage (`executionRate`, `executedFeatures`, `notExecutedFeatures`) and test **pass** coverage (`passRate`, `passedFeatures`, `failedFeatures`) based on matched case `lastResult`/`executions[]`; each feature exposes `executed`, `passed`, `executionStatus` and `matchedCaseIds`.
- **Multi-case aggregation and configurable policy (P5.2)**: a feature links to all matching cases (`matchedCaseIds`); execution/pass are aggregated via `report.policy` (`executionStrategy` `any`/`all`/`majority`/`primary`, default `any`; `passStrategy` `any`/`all`/`all-executed`/`majority`/`primary`, default `all`; `executionDenominator` `considered`/`mapped`; `passDenominator` `considered`/`mapped`/`executed`), configurable via `--policy <file>` and per-flag overrides. Each feature reports `executionSummary` (`linkedCases`/`executedCases`/`passedCases`/`failedCases`/`unknownCases`/`notExecutedCases`), `executionAt` and `executionStatus` (including `partial`); requirement results expose `linkedCases` and features expose `matchedRequirementIds` for requirement→feature→case linkage. Execution records are selected by explicit time (`executedAt`/`date`/`lastExecuted`), then natural `runId` ordering, then array order, with legacy `lastResult` only as a compatibility candidate.
- **Integrity validation (P5.1)**: detects orphan requirement→case links, missing requirement ids from `case.req`, duplicate requirement/case ids (`integrity.issues` with stable codes); missing case ids no longer count toward a requirement's `caseCount`/`withoutCases`, preventing inflated coverage.
- **Advisory semantic matching (P5.1)**: `--semantic-suggestions <file>` (or `CoverageOptions.semanticSuggestions`) accepts structured AI suggestions with confidence/reason; unconfirmed suggestions only enter `semantic.reviewQueue` (high priority when `confidence >= semanticThreshold`, default `0.8`) and never change coverage, while `confirmed: true` human-approved suggestions promote a feature to `MAPPED` (never directly `COVERED`) with `matchSource: "semantic"`. `renderSemanticMatchingPrompt()` builds the AI prompt and `SemanticMatcher` is the provider interface.
- **`autoqa supplement`** consumes a `coverage-gap.json` (or runs the analysis directly) and generates `CANDIDATE` / `PENDING` cases with `TC-SUP-xxx` ids, priority, requirement link, risk (`read-only` / `write` / `high-write` / `unknown`), DSL risk suggestion (`safe` / `caution` / `destructive`), `autoExecutable`, `requiresApproval`, `riskReason` and 3–5 numbered steps (including upload security probes and download auth checks). Unknown operations default to `unknown`/caution; only verified read-only patterns are auto-executable; write/high-write/unknown require human approval.
- Outputs are JSON + Chinese Markdown (`coverage-gap.{json,md}`, `supplemental-cases.{json,md}`). Default thresholds: covered `0.72`, mapped `0.55`, ambiguous `0.45`, requirement `0.6`.
- **Trusted mappings and review (P5.3 / P5.3.1)**: every feature↔case link is a typed mapping (`requirement-id` / `manual` / `step-match` / `assertion-match` / `text-similarity` / `semantic-suggestion`) with confidence, evidence, source and review status (`confirmed` / `pending` / `rejected`). The conservative default trust policy keeps plain text similarity **off** (`--allow-text-similarity` default `false`, threshold `0.72`), trusts step/assertion matches only at `>= 0.65` (`--allow-step-assertion` default `true`, `--step-assertion-threshold` default `0.65`) and treats legacy execution fields as untrusted (`--allow-legacy-executions` default `false`); legacy projects can opt in explicitly. Weaker candidates become `pending` review items, and generalized/table labels (`查看`, `详情`, `1`, `状态`, `作品名称`, `评分`, `往期活动`, ...) never produce trusted text mappings (downgraded to `AMBIGUOUS`/`GAP`). Explicit mappings come from `--mappings <file>` (`{ featureId, caseId, mappingType?, source?, reviewStatus?, confirmedBy?, reason? }`); confirmed mappings drive coverage, pending/rejected entries are listed in the review queue.
- **Unified execution records and Run Store (P5.3 / P5.3.1)**: engine-independent `TestExecutionRecord` (`runId`, `caseId`, `status`, `startedAt`, `finishedAt`, `engine`, `source`, `evidence`, environment...) with normalized status/source, `recordFromTestResult()` conversion from AutoQA results, and `ExecutionRecordStore` (mirrors `FileResultStore`: `<runsDir>/<project>/<runId>/execution-record.json`, filterable by project/batch/case/feature/status/source/time). `save()` refuses to overwrite an existing `runId` (identical saves are idempotent; conflicting records throw `Duplicate execution runId ...`), preserving execution history. `--executions <file>` (repeatable) and `--runs-dir <dir>` feed records into analysis; trusted records override legacy `lastResult`/`lastExecuted`.
- **Five trusted metrics and formal statistics (P5.3)**: `mappingCoverage`, `executionCoverage`, `featurePassCoverage` (denominator `consideredFeatures`), `caseExecutionCoverage` (denominator `totalCases`) and `executedCasePassRate` (denominator `executedCases`), plus `summary.totals`, `metricDenominators`, per-feature `trust`, per-case `caseExecutions`, `mappingSummary`, `executionDataSummary`, `lineage` and `formalStats` (`eligible` only when no error-level integrity issues, i.e. `blockingIssueCount === 0`). New integrity codes cover duplicate/conflicting mappings, unknown mapping/execution targets, untrusted execution sources, time anomalies and duplicate run ids.
- **Markdown/HTML reports (P5.3)**: `coverage-gap.md` adds the mapping review queue (pending/rejected) and execution evidence chain; `--html <file>` renders a self-contained HTML report with five metric cards, review queue, integrity issues, gaps, weak matches, evidence chain and requirement issues.
- **Audit hardening (P5.3.2)**:
  - Run Store writes are atomic and exclusive (`writeFileExclusiveAtomic`: temp + `link` publish), concurrent saves of the same `runId` yield at most one record, identical re-saves are idempotent, conflicting content is refused, corrupt/unsupported records fail explicitly, and `scanExecutionRecords()` reports structured issues/duplicates without dropping history.
  - Every `CoverageReport` now carries an `audit` layer: `overview` (data sources with SHA-256, data version), five metrics with numerator/denominator/formula/integrity status, coverage details, mapping evidence, anomaly inventory (duplicate execution, missing object, invalid/ambiguous mapping, corrupt record, unknown result, data inconsistency) and a four-state conclusion (`pass`/`risk`/`fail`/`insufficient`, never based on coverage percentage alone). Markdown/HTML render the corresponding audit sections.
  - `autoqa audit` (and `npm run audit:p532`) runs the real-project coverage audit: configurable report dir (`--report-dir` / `AUTOQA_TESTER_BAK_REPORT` / `AUTOQA_REAL_AUDIT_REPORT`), explicit failure (`exit 2`, NOT executed) when real data is missing, trusted vs raw statistics, P5.3.1 baseline comparison and legacy-report difference notes without altering computed results.
  - `autoqa sample-mappings` / `autoqa mapping-accuracy` generate reproducible stratified mapping samples across requirement/feature/case/step-assertion/execution relations, persist human annotations (`correct`/`incorrect`/`unsure`) separately and compute accuracy without counting unannotated samples as correct or promoting untrusted mappings.
  - `autoqa integrity` / `autoqa migrate-executions` check and migrate legacy matrix / runs-dir / Run Store history: duplicate `runId`, missing objects, invalid results/timestamps, unknown fields, project cross-talk, corrupt records quarantined (never deleted), backup, dry-run, before/after stats, idempotent re-runs, conflict refusal and post-migration integrity re-check.
  - CI (`ci.yml` / `ego-live.yml`) publishes TAP-based job summaries with Passed/Failed/Skipped counts, skip reasons, explicit real-project-audit execution status (marked NOT executed when real data is absent) and explicit Ego Live execution status.
- **Safety**: candidate generation is dry-run only and never modifies case files or matrices; write/high-write/unknown candidates are not auto-executed; candidates are never counted as coverage and need human review.

See [docs/coverage.md](docs/coverage.md) for the full data model, options and matching rules.

## Report workspace and test overview (tester-bak compatible)

`src/reporting/` also provides the tester-bak delivery workspace:

- `autoqa workspace init --project <name> --feature <feature>` creates `reports/{YYYY-MM-DD}-{feature}-第{N}轮/` (auto `max+1`, never overwrites) with `meta.json` (`project/feature/round/date/author/origin/createdAt/commit/env/artifactVersion`, `author` defaults to `未登记`), `01`~`06` markdown templates, `证据/` and `自动化脚本/`, plus the project folder `reports/{project}/`. The round directory is created exclusively: concurrent initializations for the same round have exactly one winner and losers never touch `meta.json` or templates.
- `autoqa run <case.json> --round-dir <dir>` archives `result.json`/`evidence-index.json`/`events.json` plus referenced evidence into `<roundDir>/证据/<runId>/` with an `archive-manifest.json` (bytes + SHA-256), then incrementally updates `reports/{project}/test-matrix.json` under a project-level file lock (`test-matrix.json.lock`) with atomic JSON publishing (execution `round/date/time` from real timestamps, minute precision, nothing fabricated). Archive comes first: if archiving fails the run exits non-zero with a traceable `RunArchiveError` (missing files, target, retry hint), the matrix does not record the execution, and `autoqa workspace repair-archive --round-dir <dir> --run-dir <dir>` retries archive + matrix update idempotently. After a successful delivery it asks **“是否生成测试总览？”**; `--overview yes|no` controls non-interactive runs and answering no still maintains the JSON data layer.
- `runId` dedupe: every AutoQA execution records its `runId`; re-importing the same run is idempotent while two real runs with different `runId`s stay distinct even when round/date/time/result are identical (same-minute repeated runs). Legacy tester-bak records without `runId` keep compatibility round/date/time/result matching.
- `autoqa overview --project <name>` loads/merges `reports/{project}/test-matrix.json` from `--matrix <file>` (tester-bak or AutoQA schema, repeatable, idempotent), `--runs-dir <dir>` (persisted AutoQA runs; only runs whose `project` matches the target project are ingested and skipped cross-project runs are reported as explicit warnings) and `--cases <path>` (Test DSL cases added as `NOT_EXECUTED`), then renders `reports/{project}/test-overview.html` and, with `--round <dir>`, the round snapshot `<roundDir>/测试总览.html`. `--ask` asks before rendering; `--no-render` updates JSON only; `--json` prints a summary. Merges are serialized by the matrix lock so concurrent `run`/`overview` deliveries never overwrite each other.
- `test-matrix.json` is the project-level SSOT with `requirements → cases → executions[] → bugs`; unexecuted cases always remain visible (`executions: []`, `lastResult: "NOT_EXECUTED"`), cases missing a requirement are placed under `UNMAPPED` (`未映射需求`), and inferred requirement placeholders never overwrite real titles. Bug lifecycle uses the six tester-bak states (`OPEN_CANDIDATE`/`SUBMITTED`/`FIXED_VERIFIED`/`NOT_FIXED`/`CLOSED_NOT_BUG`/`WONT_FIX`) with Zentao links or a `未提交` badge.
- The self-contained HTML matches tester-bak `build-overview.js --render`: stat cards (需求覆盖/用例总数/已执行/未执行/执行率/末轮通过/缺陷), filters including **仅未执行**, expand/collapse tree, round chips, last execution time, bug badges and escaping.

See [docs/report-workspace.md](docs/report-workspace.md) for the full layout, options, schema, real-data drill (习思三期: 287 cases / 217 executed / 70 unexecuted / 75.6%) and tester-bak comparison.

## Six-agent workflow (P7)

P7 adds a six-stage agent workflow on top of the existing deterministic engine (no new execution engine, no Playwright path, no duplicated explorer/reporting):

- **Six fixed business agents**: A1 requirement analysis (`requirement-analysis.json` with modules/features/rules/roles/source refs/unknowns), A2 page exploration (reuses `src/explorer/`, page prototypes, unexplored reasons), A3 test design (9 dimensions, `test-scenarios.json`, DSL v0.4 `test-cases.json` with v0.3 fallback validated by `validateTestCase`, `test-design-coverage.json`, `design-gaps.json`, design gate), A4 test execution (reuses `runCase` → Ego only; risk preflight/approval gating; environment fingerprint; evidence; no AI calls), A5 quality assessment (independent review with assertion strength (`unverified_business` for structural-only passes), evidence integrity and result-consistency audit, defect classification matrix, automation-fault separation, coverage gaps, quality gate, `retest-request.json` with action/risk/cleanup metadata), A6 test report (six distinguished coverage metrics excluding unverified business passes, defects, unexecuted list, HTML/Markdown/JSON, tester-bak workspace).
- **Orchestrator** (`src/orchestrator/`): state machine `CREATED → REQUIREMENT_ANALYSIS → PAGE_EXPLORATION → TEST_DESIGN → DESIGN_GATE → TEST_EXECUTION → QUALITY_ASSESSMENT → (RETEST_REQUIRED → TEST_DESIGN loop) → TEST_REPORT → COMPLETED`, plus `WAITING_APPROVAL / NEEDS_INPUT / BLOCKED / FAILED / CANCELLED`; budgets (`maxRetestRounds=3`, `maxCasesPerTask=50`, `maxAICalls=20`, `stageTimeoutMs=120000`, `maxTotalRunMs=900000`, `maxStageRetries=1`); resume/consistency checks, completed stages preserved, unexecuted results reused by `runId/caseId`, project/task/run isolation, concurrent-run lock, approval gate, staged execution.
- **AI layer** (`src/ai/`): `AIProvider` interface, `MockAIProvider`, `OpenAICompatibleProvider`, `generateStructured` with bounded JSON repair and strict Schema validation, `AIAssist` with timeout/cancel/fallback/budget, call logger with token counts (no prompt text/secrets), secret guard; default disabled (`AUTOQA_AI_PROVIDER=none`).
- **Knowledge base** (`knowledge/`): versioned JSON/Markdown rules (dimensions, tester-bak methodology, page types, security triggers, boundary rules, defect classification, design gate + budgets) loaded through `src/knowledge/`.
- **DSL capability gaps**: `docs/p7-dsl-gaps.md` records the 11 capability gaps (attribute/form-value/network-status/api-code/response-field/data-reread/regex/schema assertions, fixtures, cleanup, account context) and their `CAP-*` IDs. DSL v0.4 (P7.1 stage 4) adds `attribute`, `form-value`, `network-status`, `response-field` and `regex` modes while keeping v0.3 cases/schema unchanged; remaining gaps (data re-read, schema assertion, fixtures, cleanup, account context) are still disclosed instead of being disguised as executable.
- **Verification**: `npm test` (227 tests incl. 54 P7 tests and 24 P7.1 tests), `npm run smoke:p7` (offline), `npm run smoke:p7-live` (real Ego against a local fixture, 4/4 v0.4 cases passed), `npm run smoke:p71` (real Ego end-to-end acceptance on the local P7.1 fixture site: 7 stages completed, approval + retest round, 4/4 preset defects detected, report ↔ execution consistent, data cleaned), `autoqa test-ai` CLI; see [docs/p7-acceptance.md](docs/p7-acceptance.md) and [docs/p7.1-real-acceptance.md](docs/p7.1-real-acceptance.md). The real authorized test-environment 12-step acceptance has **not** been executed yet (requires user-provided authorized test environment and seeded defect data).

## Current implementation status

- [x] Initial architecture and project conventions
- [x] Platform-independent test case/result contracts
- [x] Deterministic assertion primitives
- [x] Runner lifecycle and evidence interfaces
- [x] Ego adapter boundary with runtime capability validation
- [x] Verify Ego v2 API against the installed Ego Lite version
- [x] Implement live TaskSpace/Page adapter
- [x] CLI smoke run and runtime diagnostics
- [x] P1 acceptance: real page open + structure snapshot + fill/click + deterministic assertions
- [x] Intelligent Explorer and feature-map persistence (P2)
- [x] P3 execution engine and safety foundations (DSL v0.3 schema, secrets, risk policy, expanded actions, retries/cancellation, result store, CLI `validate`)
- [x] P3.1 execution hardening (idempotent retry policy, screenshot masking, CLI preflight, two-level cancellation, run metadata/history)
- [x] P3.2 diagnosis correlation (multi-page request ID isolation, step/page/time-window event association, diagnosis confidence and secondary issues)
- [x] P3.2.1 event attribution (pre-step drain, step-window stepId gating, CDP wall-clock timestamps for network failures)
- [x] P3.2.2 attribution boundary (strict step start boundary with no lookback, adjacent-step boundary test)
- [x] P4 Network/Console Inspector, normalized TestEvent model and deterministic failure diagnosis
- [x] P4.1 HTML test report (`autoqa report`, steps/assertions/evidence/events/diagnosis)
- [x] P5 Coverage-gap analysis and dry-run supplemental candidates (`autoqa coverage`, `autoqa supplement`, `src/coverage/`)
- [x] P5.1 Coverage accuracy upgrade (mapping/execution/pass dimensions, step/assertion matching, integrity validation, advisory semantic matching with human confirmation gate, conservative risk policy)
- [x] P5.2 Coverage engine refinement (multi-case aggregation, latest execution record priority, configurable coverage policy with `--policy`/strategy flags and denominators, requirement→feature→case three-layer links)
- [x] P5.3 Coverage trust and auditability (typed mappings with review status/evidence, trust policy and generalized-label protection, unified execution records + `ExecutionRecordStore`, five trusted metrics with fixed denominators, formal-stat gating, mapping review queue, execution evidence chain, self-contained HTML report)
- [x] P5.3.1 Trust hardening (conservative default trust policy with explicit legacy opt-in, higher step/assertion threshold, non-overwriting Run Store history with idempotent saves and duplicate visibility, broader generic/table-label protection, real tester-bak 习思三期 migration audit via `audit:p531` / `tests/real-project-coverage.test.ts`)
- [x] P5.3.2 Coverage audit hardening (atomic Run Store writes/concurrency/corruption diagnostics, coverage audit report layer with four-state conclusion and details/evidence/anomalies, real-project audit CLI with missing-data failure and baseline comparison, seeded mapping sampling + human annotation accuracy, execution history integrity/migration with dry-run/backup/quarantine/idempotency/post-integrity, CI TAP summaries with explicit real-audit and Ego Live status)
- [x] Report workspace and test overview (tester-bak-compatible `reports/` round folders, `meta.json`, `test-matrix.json` incremental merge, `test-overview.html` + round `测试总览.html`, unexecuted-case visibility, post-run overview prompt, `workspace init` / `overview` CLI)
- [x] P5.3.3 report workspace reliability (cross-project `runs-dir` isolation with warnings, `runId` execution dedupe + same-minute multi-run retention + legacy compatibility, project-level file lock + atomic matrix publish + stale lock recovery, exclusive round directory creation, archive-first delivery with `archive-manifest.json`/`RunArchiveError` and retryable `workspace repair-archive`)
- [x] P7 six-stage agent collaboration (six fixed business agents A1–A6, Orchestrator state machine/budgets/resume/retest loop/approval gate/project isolation, AI provider layer with structured output/fallback/budget/logs/secret guard, versioned knowledge base, 14 new JSON Schemas, six System Prompts, `autoqa test-ai` CLI, `smoke:p7` + `smoke:p7-live` + `example:ai-provider`, DSL capability-gap inventory `docs/p7-dsl-gaps.md`, docs/acceptance)
- [x] P7 review hardening: A4 cross-round/resume reuse now requires matching `caseId + caseVersion` (content hash) — changed safe cases re-execute, changed caution/destructive cases require fresh approval (stale approval ignored), legacy records without `caseVersion` are never reused; A3 no longer fabricates input scenarios for delete features, no longer duplicates permission templates under the security dimension, and matches the keyword input/button instead of the first unrelated control; A2 no longer misclassifies pages with a logout menu as `AUTH`
- [x] P7.1 quality hardening: A4 execution environment fingerprint (reuse requires environment/baseUrl match), A3 control-matching confidence with low-confidence disclosure, DSL v0.4 business-result assertions (`attribute`/`form-value`/`network-status`/`response-field`/regex, v0.3 compatible), A5 assertion-strength review (`unverified_business`), evidence/result-consistency audit, defect classification matrix, design-gap/environment disclosure, retest planning with mapped-dimension dedupe, A6 report exclusion of unverified business passes, and real-Ego end-to-end acceptance on a local controllable fixture site (`npm run smoke:p71`, 4/4 preset defects, retest round, data cleanup); see `docs/p7.1-code-audit.md`, `docs/p7.1-implementation-plan.md`, `docs/p7.1-real-acceptance.md`
- [ ] Real authorized test-environment 12-step acceptance (requires user-authorized test environment, seeded defects and test accounts)
- [ ] P8+ planned: DSL capability extensions from `docs/p7-dsl-gaps.md`, real AI provider integration test, further workflow hardening

## Safety and correctness

Do not run destructive actions against production systems. Mark test cases with an explicit environment and risk level; caution/destructive cases are blocked unless explicitly opted in with an approval id. Secrets are injected through environment variables, resolved before execution, and masked from results, events and snapshot evidence.

See [docs/architecture.md](docs/architecture.md), [docs/test-case-dsl.md](docs/test-case-dsl.md), [docs/coverage.md](docs/coverage.md), [docs/report-workspace.md](docs/report-workspace.md), [docs/p7-agent-architecture.md](docs/p7-agent-architecture.md), [docs/p7-agent-protocol.md](docs/p7-agent-protocol.md), [docs/p7-agent-prompts.md](docs/p7-agent-prompts.md), [docs/p7-dsl-gaps.md](docs/p7-dsl-gaps.md) and [docs/p7-acceptance.md](docs/p7-acceptance.md).
