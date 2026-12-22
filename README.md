# AutoQA 2.0

AI-driven Web testing agent built around **Ego as the primary browser execution engine**.

> Status: Phase 1 foundation. The project deliberately separates browser automation from test orchestration, assertions, evidence, and AI decisions.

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
  └─ Report Agent
          │
AutoQA Core
  ├─ Test DSL / Case Model
  ├─ Runner + Lifecycle
  ├─ Assertion Engine
  ├─ Evidence Manager
  ├─ Result Model
  └─ Project Knowledge
          │
Ego Adapter (only browser boundary)
  ├─ TaskSpace / Page lifecycle
  ├─ Snapshot / semantic locators
  ├─ DOM evaluation
  ├─ Mouse / keyboard
  ├─ Network / CDP (capability-gated)
  └─ Screenshots
          │
Ego Runtime / Chromium
```

## Repository layout

```text
src/
  core/          # test case model, runner, lifecycle, result types
  assertions/    # deterministic business assertions
  evidence/      # artifact and evidence management
  ego/           # Ego adapter boundary and capability checks
  explorer/      # page exploration and feature-map model
  network/       # network event normalization (next phase)
  reporting/     # report generation (next phase)
  cli/           # command line entrypoints (next phase)
tests/           # unit tests for platform-independent core
docs/            # architecture, DSL, migration notes
examples/        # sample cases
```

## Requirements

- Node.js 20+
- npm 10+
- Ego Lite installed and available in the execution environment for real browser runs

## Setup

```bash
npm install
npm run typecheck
npm test
```

The initial foundation can be type-checked and unit-tested without launching a browser. Real Ego integration is enabled only after the installed Ego version and its actual runtime API have been verified.

## Current implementation status

- [x] Initial architecture and project conventions
- [x] Platform-independent test case/result contracts
- [x] Deterministic assertion primitives
- [x] Runner lifecycle and evidence interfaces
- [x] Ego adapter boundary with runtime capability validation
- [ ] Verify Ego v2 API against the installed Ego Lite version
- [ ] Implement live TaskSpace/Page adapter
- [ ] Intelligent Explorer
- [ ] Network and Console Inspector
- [ ] HTML report and coverage-gap engine
- [ ] Agent orchestration

## Safety and correctness

Do not run destructive actions against production systems. Mark test cases with an explicit environment and risk level. Secrets must be injected through environment variables and must never be written into reports or evidence metadata.

See [docs/architecture.md](docs/architecture.md) and [docs/test-case-dsl.md](docs/test-case-dsl.md).
