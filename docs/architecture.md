# Architecture and migration boundaries

## Responsibility split

### Ego adapter
Owns browser-specific operations only: TaskSpace lifecycle, page access, navigation, snapshots, semantic/DOM interactions, screenshot capture, and optional CDP/network capabilities.

### AutoQA core
Owns test case schema, step orchestration, timeouts, retries (planned), deterministic assertions, result normalization, evidence metadata, reporting, and project knowledge.

### AI agents
Agents propose requirements, exploration paths, test cases, and explanations. They must return structured data validated against AutoQA schemas. The runner and assertion engine remain deterministic.

## Ego API compatibility policy

Ego is the only planned browser engine for new features. However, do not guess API names or copy Playwright APIs into the adapter. Before implementing the live adapter:

1. Record the installed Ego Lite version and executable path.
2. Read the matching local Ego Skill/API reference.
3. Verify TaskSpace creation and restoration.
4. Verify snapshot, locator, click, fill, evaluate, screenshot, and close behavior.
5. Add a small smoke test against a non-production page.
6. Implement the adapter and pin/document the supported version range.

The adapter contract in `src/ego/contracts.ts` is intentionally independent of the current Ego SDK surface.

## Migration from tester-bak

Reuse concepts and domain logic, not hard-coded machine paths or browser-specific implementations.

- Keep report layout and test artifact conventions as product requirements.
- Port test flow definitions into the JSON test DSL incrementally.
- Reuse coverage-gap and supplemental-case logic after removing assumptions tied to Playwright.
- Rebuild network inspection around verified Ego events/CDP capabilities.
- Preserve Jev judgment prompts/rules behind a provider interface; never make external AI availability block deterministic execution.
- Archive Playwright scripts as reference material; do not make them a runtime dependency of AutoQA 2.0.

## Phase gates

- P0: contracts, runtime adapter, runner, assertions, evidence, unit tests.
- P1: verified Ego live adapter, runtime diagnostics, CLI smoke run.
- P2: Intelligent Explorer and feature-map persistence.
- P3: network/console evidence and failure triage.
- P4: agent orchestration, coverage analysis, HTML reporting.
