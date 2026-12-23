# Architecture and migration boundaries

## Responsibility split

### Ego adapter
Owns browser-specific operations only: TaskSpace lifecycle, page access, navigation, snapshots, semantic/DOM interactions, screenshot capture, and optional CDP/network capabilities.

### AutoQA core
Owns test case schema, step orchestration, timeouts, retries (planned), deterministic assertions, result normalization, evidence metadata, reporting, and project knowledge.

### AI agents
Agents propose requirements, exploration paths, test cases, and explanations. They must return structured data validated against AutoQA schemas. The runner and assertion engine remain deterministic.

## Ego API compatibility policy

Ego is the only planned browser engine for new features. However, do not guess API names or copy Playwright APIs into the adapter. The live adapter was implemented after recording and verifying the local installation:

1. Installed Ego Lite version and executable path: `ego-browser 0.6.5.39`, `C:\Users\Administrator\.local\share\ego\active_version_dir\ego-browser.exe`, Chromium `158.0.8127.89`, embedded Node `v26.13.0`.
2. Matching local Ego Skill/API reference: `ego-browser skill` usage guide `v2.3.1`.
3. TaskSpace creation and restoration: `createTaskSpace(name)` / `useTaskSpace(nameOrId)` verified; `task.finish({ keep: [] })` verified as the goal-end release protocol.
4. Page API: `goto`, `snapshot`, `evaluate`, `click`, `fill`, `waitForSelector`, `selectOption`, `setInputFiles`, `cdp`, `close`, `url`, `title` are available. Not Playwright: no `locator()`, `getByRole()`, `context()`, `expect()`, or `route()`.
5. Smoke test against a non-production page: `examples/p1-smoke.ts` plus `tests/ego-live.test.ts`, both against a local HTTP fixture.
6. Supported version pinned in `src/ego/runtime-info.ts` (`VERIFIED_EGO_BROWSER_VERSION`, `VERIFIED_EGO_SKILL_GUIDE_VERSION`); `npm run doctor` reports mismatches.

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

## Phase gates

- P0: contracts, runtime adapter, runner, assertions, evidence, unit tests. (done)
- P1: verified Ego live adapter, runtime diagnostics, CLI smoke run. (done)
- P2: Intelligent Explorer and feature-map persistence. (done)
- P3: network/console evidence and failure triage.
- P4: agent orchestration, coverage analysis, HTML reporting.
