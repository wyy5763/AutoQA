# Migration inventory from tester-bak

This document records the first-pass migration boundary based on the accessible source files. It is not a claim that the complete source repository has been copied.

## Existing assets worth carrying forward

| Existing area | AutoQA destination | Migration approach |
|---|---|---|
| `tools/webcase/core.mjs` | `src/core/runner.ts` | Rebuild lifecycle around normalized TestCase/TestResult contracts |
| `tools/webcase/lib.mjs` | `src/ego/` + reusable domain actions | Keep browser-specific operations behind Ego adapter; replace machine-specific paths |
| `tools/gen-page-baseline-ego.js` | `src/explorer/` | Port baseline schema and exploration logic after validating Ego v2 APIs |
| `tools/lib/page-baseline-core.js` | `src/explorer/` | Preserve engine-independent baseline normalization |
| `tools/coverage-gap.js` | `src/coverage/` (planned) | Reuse requirements/page/case mapping and gap calculations |
| `tools/supplement-cases.js` | `src/coverage/` (planned) | Keep dry-run default and explicit apply gate |
| `jev/` | `src/judgment/` (planned) | Wrap failure triage, evidence admission, and priority suggestions behind provider interface |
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
8. Port coverage-gap and supplemental-case generation.
