# Migration inventory from tester-bak

This document records the first-pass migration boundary based on the accessible source files. It is not a claim that the complete source repository has been copied.

## Existing assets worth carrying forward

| Existing area | AutoQA destination | Migration approach |
|---|---|---|
| `tools/webcase/core.mjs` | `src/core/runner.ts` | Rebuild lifecycle around normalized TestCase/TestResult contracts |
| `tools/webcase/lib.mjs` | `src/ego/` + reusable domain actions | Keep browser-specific operations behind Ego adapter; replace machine-specific paths |
| `tools/gen-page-baseline-ego.js` | `src/explorer/` | Port baseline schema and exploration logic after validating Ego v2 APIs |
| `tools/lib/page-baseline-core.js` | `src/explorer/` | Preserve engine-independent baseline normalization |
| `tools/lib/coverage-core.js` | `src/coverage/{types,matching,engine,markdown}.ts` | Ported as TypeScript ESM: label normalization/token similarity (`matching.ts`), `analyzeCoverageGap` + `generateSupplementalCases` (`engine.ts`), Markdown renderers (`markdown.ts`), AutoQA `engine: "autoqa"` report fields and `requirementId`/`dslRisk`/`autoExecutable` candidate fields |
| `tools/coverage-gap.js` | `autoqa coverage` in `src/cli/index.ts` | CLI entry migrated with `node:util` `parseArgs`; accepts AutoQA feature maps and legacy `page-baseline.json`; defaults to `artifacts/coverage/coverage-gap.{json,md}` |
| `tools/supplement-cases.js` | `autoqa supplement` in `src/cli/index.ts` | Dry-run candidate generation (JSON + Markdown); intentionally does not include `--apply --yes` matrix backfill |
| `tools/selftest-coverage-gap.js` | `tests/coverage.test.ts` | Scenario ported and extended with bidirectional links, aliases/noise/thresholds, IO loaders and CLI end-to-end tests |
| `tools/coverage-automation.md` | `docs/coverage.md` | Rewritten for AutoQA commands, data model, thresholds and safety boundaries |
| `tools/gen-page-baseline-ego.js` + `tools/lib/page-baseline-core.js` | `src/explorer/` + `src/coverage/io.ts` | Explorer replaces baseline capture; coverage loaders normalize AutoQA feature maps and legacy baselines |
| `jev/` | `src/judgment/` (planned provider) | Planned P6; deterministic rule-based diagnosis already exists in `src/judgment/` |
| `reporters/` | `src/reporting/` | Self-contained HTML report renderer (`renderHtmlReport`, `autoqa report`); richer reporters planned |
| `.cursor/skills/` | `agents/skills/` (planned) | Convert workflow rules into tool-independent agent instructions |

## Risks identified in the current scripts

1. Browser runtime is accessed through a global/legacy helper (`taskSpace(1)`); this must not leak into AutoQA core.
2. Several paths and default project/round values are hard-coded to one Windows machine and one project.
3. Some interactions use direct DOM event dispatch. Those should be treated as fallback techniques and documented per control, not as default semantic interaction.
4. The current page baseline network collection needs accurate method/status capture; Resource Timing alone does not reliably provide response status or request method.
5. Existing scripts use fixed sleeps in places. New runner flows should prefer condition-based waits with bounded timeouts.
6. A browser action result is sometimes represented as a click result. AutoQA must require a business assertion before marking a case passed.

## Immediate next tasks

1. ~~Verify installed Ego version and current TaskSpace/Page API.~~ (done: ego-browser 0.6.5.39 / guide v2.3.1)
2. ~~Implement and smoke-test `EgoRuntimeAdapter` using that exact API.~~ (done)
3. ~~Add adapter contract tests and a non-production live smoke test.~~ (done)
4. ~~Port baseline schema and menu expansion into Intelligent Explorer.~~ (done: `src/explorer/`, `autoqa explore`, `smoke:p2`)
5. ~~Build the execution engine and safety foundations.~~ (done: strict DSL v0.3 schema, secrets resolver/redaction, risk policy, P3 actions, retries/cancellation, result store, CLI `validate`/policy flags, `smoke:p3`)
6. ~~Add normalized network events and extend evidence capture.~~ (done: `src/events/`, `src/network/`, `src/console/`, `src/judgment/`, masked screenshots, `events.json` + `history.jsonl`, `examples/p4-smoke.ts` / `smoke:p4`)
7. ~~Report layout and artifact conventions.~~ (done: `src/reporting/html-report.ts`, `autoqa report`, `tests/html-report.test.ts`)
8. ~~Port coverage-gap and supplemental-case generation.~~ (done: `src/coverage/`, `autoqa coverage`, `autoqa supplement`, `tests/coverage.test.ts`, `examples/p5-smoke.ts` / `smoke:p5`)
9. ~~P5.1 coverage accuracy upgrade.~~ (done: three coverage dimensions, step/assertion matching, integrity validation, advisory semantic matching with human confirmation gate, conservative risk policy; `src/coverage/semantic.ts`, extended `tests/coverage.test.ts`)
10. ~~P5.2 coverage engine refinement.~~ (done: multi-case aggregation, latest execution record selection by explicit time/runId, configurable coverage policy via `--policy`/strategy flags and denominators, requirement→feature→case links; extended `src/coverage/{types,engine,io,markdown}.ts`, `src/cli/index.ts`, `tests/coverage.test.ts`, `docs/coverage.md`)
11. ~~P5.3 coverage trust and auditability.~~ (done: typed mappings with review status/evidence and generalized-label guard (`src/coverage/mapping.ts`), trust policy and formal-stat gating, unified execution records + `ExecutionRecordStore` and `loadExecutionRecordsFromRunsDir()` (`src/coverage/execution/`), five trusted metrics, mapping review queue and execution evidence chain in Markdown, self-contained HTML report (`src/coverage/html.ts`), `--mappings`/`--executions`/`--runs-dir`/`--html`, `tests/coverage-p53.test.ts`, `examples/p53-smoke.ts` / `smoke:p53`, `docs/coverage.md`)
12. ~~P5.3.1 trust hardening and real-data acceptance.~~ (done: conservative default trust policy with explicit legacy opt-in, step/assertion threshold 0.65, generic table/column label protection, Run Store non-overwriting/idempotent save and duplicate visibility, tester-bak 习思三期 migration audit (`examples/p531-real-audit.ts` / `audit:p531`, `tests/real-project-coverage.test.ts`); audit results: conservative mappings confirmed=0/pending=1715, legacy opt-in confirmed=1171/pending=544, mapping/execution/feature-pass 61.4%/61.4%/21.4%, 0 generalized confirmed mappings, 34 requirements/287 cases/217 legacy results migrated with 0 integrity issues)
13. ~~P5.3.2 coverage audit hardening and execution-history migration.~~ (done: atomic/exclusive Run Store with `scan`/`preview` diagnostics and concurrency safety (`src/coverage/execution/run-store.ts`, `tests/coverage-p532.test.ts`), `CoverageReport.audit` layer with four-state conclusion/details/evidence/anomalies (`src/coverage/audit.ts`, Markdown/HTML sections), real-project audit CLI (`autoqa audit` / `audit:p532`, `src/coverage/real-audit.ts`, missing data => exit 2 NOT executed, baseline 140/34/287/217/206/9/2/1715 verified with 0 differences), seeded mapping sampling/annotation/accuracy (`src/coverage/sampling.ts`, `autoqa sample-mappings`, `autoqa mapping-accuracy`, real population 2355), execution integrity/migration (`src/coverage/execution/integrity.ts`, `autoqa integrity`, `autoqa migrate-executions`, real matrix 217 legacy cases / 216 migrated / 1 missing-timestamp failure TC-RES-15 / idempotent re-run), CI TAP summaries (`scripts/ci-report.mjs`, `.github/workflows/{ci,ego-live}.yml`) explicitly marking real-audit/Ego Live execution status)

## Assets not migrated yet

- `tools/explore-deep.js` and `tools/lib/page-baseline-core.js` explorer helpers beyond schema compatibility — AutoQA's Intelligent Explorer (`src/explorer/`) is the replacement, deep-exploration depth is configurable via `--max-pages`/`--max-depth`.
- `jev/` (`judgments.py`, `jev_client.py`, `triage_cli.py`) — planned P6 behind a provider interface; AutoQA already provides deterministic `src/judgment/` classification and `confidence`.
- `tools/build-overview.js`, `reporters/*.ts` overview layouts — partially replaced by `autoqa report` / `renderHtmlReport`; richer multi-run reporting is planned.
- `page-objects/` — to be expressed as AutoQA Test DSL cases or project knowledge in P7/P8 rather than Playwright page objects.
- `tools/supplement-cases.js --apply --yes` matrix backfill — intentionally not migrated; candidates are dry-run only, approved cases are expected to be converted into AutoQA Test DSL cases in the P7 workflow.
- `.cursor/skills/` six-stage workflow gates (`web-test-advanced-agent/feature-coverage-gate.md`, etc.) — to be converted into AutoQA workflow/agent instructions in P7.
