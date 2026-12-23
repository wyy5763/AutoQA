# AutoQA 2.0

AI-driven Web testing agent built around **Ego as the primary browser execution engine**.

> Status: P1 (live Ego integration) and P2 (Intelligent Explorer) are working. AutoQA can drive a real Ego browser, fill forms, click, read semantic snapshots, capture evidence, decide pass/fail with its deterministic assertion engine, and explore a multi-page site into a persisted feature map.

## Product principles

- Ego-first: new browser execution features target Ego; Playwright is not a new development path.
- Keep the test platform independent of Ego APIs through a narrow adapter boundary.
- A click is not a pass: business assertions and evidence determine outcomes.
- Deterministic rules first; AI judgment is an assistive layer, never the sole source of truth.
- Every run produces machine-readable JSON and human-readable artifacts.

## Architecture

```text
AI Agent Orchestrator
  ├─ Requirement Analyst
  ├─ Intelligent Explorer
  ├─ Test Designer
  ├─ Smart Test Runner
  ├─ Quality Judge
  └─ Report Agent          (planned)
          │
AutoQA Core
  ├─ Test DSL / Case Model
  ├─ Runner + Lifecycle (page.close + task.finish)
  ├─ Assertion Engine
  ├─ Evidence Manager (screenshot + semantic snapshot)
  ├─ Intelligent Explorer (feature map + snapshots + API capture)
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
  core/          # test case model, runner, lifecycle, result types
  assertions/    # deterministic business assertions
  evidence/      # screenshot and semantic snapshot evidence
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
  cli/           # `autoqa doctor` / `autoqa run` / `autoqa explore`
examples/
  p1-smoke.ts    # live P1 acceptance flow against a local fixture
  p1-smoke/case.json / login.html
  explorer-smoke.ts # live P2 exploration against a multi-page fixture
  explorer-site/ # multi-page fixture site + local server helper
tests/           # unit tests + live Ego tests (auto-skip when Ego is absent)
docs/            # architecture, DSL, migration notes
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

`npm test` runs the TypeScript build, unit tests, and the live Ego tests when `ego-browser` is in `PATH`. If Ego is not installed (for example on CI), live tests are skipped automatically.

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

# Explore any real site into a persisted feature map
npm run cli -- explore https://your-site.example/ \
  --project my-project \
  --max-pages 10 \
  --max-depth 1 \
  --expand-menus \
  --out artifacts/explorer/feature-map.json \
  --evidence-dir artifacts/explorer/snapshots

# Run any JSON test case from the CLI
npm run cli -- run examples/p1-smoke/case.json \
  --base-url http://127.0.0.1:4173 \
  --evidence-dir artifacts/p1-smoke-cli
```

For the CLI example above, serve `examples/p1-smoke/` with any static server on port 4173 (the page has no external dependencies).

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
- [ ] Network and Console Inspector
- [ ] HTML report and coverage-gap engine
- [ ] Agent orchestration

## Safety and correctness

Do not run destructive actions against production systems. Mark test cases with an explicit environment and risk level. Secrets must be injected through environment variables and must never be written into reports or evidence metadata.

See [docs/architecture.md](docs/architecture.md) and [docs/test-case-dsl.md](docs/test-case-dsl.md).
