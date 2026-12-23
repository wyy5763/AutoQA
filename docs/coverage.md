# Coverage gap analysis and supplemental cases (P5)

P5 migrates the tester-bak coverage workflow (`tools/lib/coverage-core.js`, `tools/coverage-gap.js`, `tools/supplement-cases.js`) into AutoQA as a pure, engine-independent module under `src/coverage/`. The analyzer consumes AutoQA feature maps produced by `autoqa explore` (or legacy tester-bak `page-baseline.json` files) plus requirements and test cases, and emits:

- a machine-readable coverage-gap report (`CoverageReport`) and Chinese Markdown report;
- dry-run supplemental test-case candidates (`SupplementalCasesReport`) and Markdown candidates.

No browser runtime is required for coverage analysis or candidate generation.

## Inputs

| Input | Accepted shapes |
| --- | --- |
| Feature map (`--feature-map`) | AutoQA `feature-map.json` (`{ project, env, pages, features }`) or tester-bak `page-baseline.json` (`{ project, env, features }`) |
| Requirements (`--requirements`) | `[{ id, title, source?, note?, cases? }]`, `{ project, env, requirements, cases? }`, or a tester-bak `test-matrix.json` (both `requirements` and `cases` are loaded) |
| Cases (`--cases`, repeatable, file or directory) | AutoQA Test DSL case JSON files, case arrays, tester-bak matrix files (`{ cases: [...] }`); directories are scanned recursively for `*.json` (skipping `node_modules` and dot directories) |
| Aliases (`--alias-config`) | `{ "aliases": { "批量审批": ["提交审核"] }, "excludePatterns": ["^忽略"] }` or a raw alias map |

Case/requirement links are merged bidirectionally: `requirement.cases` and `case.req` both contribute to the same relationship. Duplicate case ids are ignored with a warning.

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

# Generate dry-run supplemental candidates from an existing gap report
npm run cli -- supplement \
  --gap artifacts/coverage/coverage-gap.json \
  --out artifacts/coverage/supplemental-cases.json \
  --md artifacts/coverage/supplemental-cases.md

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

## Status model and thresholds

| Status | Meaning | Default handling |
| --- | --- | --- |
| `COVERED` | Feature strongly matches an existing case | No supplement |
| `MAPPED` | Weak case match; needs human confirmation | Not auto-supplemented |
| `AMBIGUOUS` | Score below mapped threshold; risk of wrong mapping | Human review; optional candidate via `--include-ambiguous` |
| `GAP` | Feature exists but neither requirement nor case matches | Candidate generated |
| `REQUIREMENT_WITHOUT_CASE` | Feature matches a requirement that has no linked case | Candidate generated |

Requirement-side results also flag:

- `withoutCases`: the requirement has no linked case;
- `notObserved`: the requirement is not observed in the feature baseline (possible collapsed entry, permission, unvisited route, or backend-only capability).

### Matching rules

- Labels are normalized (Unicode zero-width removal, lowercase, whitespace/punctuation removal).
- Token similarity combines a 0.7 asymmetric overlap term and 0.3 Jaccard term; substring containment (`>= 2` chars) is boosted to `0.93`.
- A feature's case score is the maximum of `case title/id/tags` (weight 1.0), linked requirement text (`× 0.82`) and execution notes (`× 0.78`).
- A feature's requirement score is the requirement text similarity; if a linked case already matches (`>= mapped`), a bonus of up to `0.14` is added.
- Noise features (empty labels, `text`/`unknown` types, default chrome labels such as 更多/返回/退出登录/Logo/刷新/上一页/下一页, download/logout links) are filtered unless `--include-noise` is set; extra regexes come from `--exclude` or `--alias-config`.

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
    "requirementCount": 3,
    "requirementsWithoutCases": 2,
    "requirementsNotObserved": 0
  },
  "features": [],
  "gaps": [],
  "ambiguities": [],
  "requirements": [],
  "recommendations": [],
  "existingCaseIds": ["TC-001"]
}
```

`coverageRate = (covered + mapped) / consideredFeatures`, `strictCoverageRate = covered / consideredFeatures`.

### `SupplementalCase`

| Field | Description |
| --- | --- |
| `id` | `TC-SUP-001`, ... skipping ids already present in existing cases or `gapReport.existingCaseIds` |
| `title` | `补测：<label>（<type label>）` |
| `priority` | `P0`–`P3` inferred from feature type |
| `requirementId` | Best requirement id when score `>= requirementThreshold`, else `null` |
| `status` | Always `CANDIDATE` |
| `source` | `feature-map-gap` |
| `sourceFeature` / `sourceRoute` / `sourceType` | Origin feature metadata |
| `risk` | `read-only`, `write` or `high-write` |
| `dslRisk` | `safe` / `caution` / `destructive` mapping of `risk` |
| `autoExecutable` | `true` only for `read-only` candidates |
| `steps` | 3–5 numbered steps (object, action, expectation), including upload security probes and download auth checks |
| `lastResult` | `PENDING` |

Candidates are **not** counted as coverage; only existing cases contribute to matching. Write and high-write candidates (`删除/移除/清空/下架/取消/delete/remove/reset` → `high-write`; `提交/审批/发布/保存/新增/编辑/导入/上传/创建/...` → `write`) are never auto-executed and require human confirmation of data and environment.

## Markdown outputs

- `coverage-gap.md`: summary, recommendations, page-feature gap table, weak-match/ambiguous table, requirement-side issues.
- `supplemental-cases.md`: candidate summary table (priority, page, source feature, type, risk, DSL risk suggestion, requirement link), per-case metadata and numbered steps, plus a note that candidates are `CANDIDATE` / `PENDING`.

## Compatibility with tester-bak

- `page-baseline.json` and `test-matrix.json` are accepted directly by `autoqa coverage` (verified against `reports/习思三期` data during migration).
- Feature ids (`PF-xxx`) and feature maps from tester-bak are preserved by `normalizeFeatures()`; AutoQA feature maps without explicit ids receive stable `u-<sha1-8>` ids.
- AutoQA deliberately does not provide the old `--apply --yes` matrix backfill: candidate generation is dry-run only. Migration of approved candidates into AutoQA Test DSL cases is part of the later agent workflow (P7).

## Verification

```bash
npm test                     # includes tests/coverage.test.ts (ported tester-bak self-test + IO/CLI tests)
npm run smoke:p5             # real Ego explore -> coverage analysis -> supplementary candidates
```
