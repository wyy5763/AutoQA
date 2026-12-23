# Report workspace and test overview (tester-bak compatible)

AutoQA now keeps test deliverables in the same `reports/` workspace layout as tester-bak:

- round folders: `reports/{YYYY-MM-DD}-{功能}-第{N}轮/`
- project folder (SSOT): `reports/{项目名}/`
- `test-matrix.json` accumulates executions across rounds; unexecuted cases are always kept (`executions: []`, `lastResult: "NOT_EXECUTED"`).
- `test-overview.html` is the project-level latest overview; `测试总览.html` is the round delivery snapshot.
- When a run finishes, AutoQA asks **“是否生成测试总览？”** (or honours `--overview yes|no`). Answering “no” still updates `test-matrix.json` silently, so a later “yes” can summarize all history.

No browser runtime is required for workspace initialization, matrix merging or HTML rendering.

## Directory layout

```text
reports/
  {项目名}/                          # project-level directory (never a round folder)
    test-matrix.json                 # project SSOT: requirements/cases/rounds/bugs (merged across rounds)
    test-overview.html               # latest full view rendered from test-matrix.json
    page-baseline.json / coverage-gap.json / ...   # optional, existing AutoQA/tester-bak artifacts
  2026-12-23-登录-第1轮/             # one round folder per delivery
    01-快速评估.md
    02-测试点与用例清单.md
    03-执行日志.md
    04-缺陷清单.md
    05-测试交付报告.md
    06-会话工作记忆.md
    meta.json                        # round index used by downstream viewers
    证据/                            # screenshots/snapshots + archived run artifacts (<runId>/result.json ...)
    自动化脚本/                      # automation scripts/records for this round
    测试总览.html                    # round delivery snapshot (only written when overview is generated)
```

Round directory naming follows tester-bak exactly: `{date}-{feature}-第{round}轮`. When `--round` is omitted, AutoQA scans existing round folders for the same feature (across dates) and picks `max(N) + 1`; an existing round folder is **never overwritten** (`ReportRoundExistsError`).

`meta.json` fields (defaults applied when omitted):

| Field | Meaning |
| --- | --- |
| `project` | Project name (required) |
| `feature` | Feature name used in the round folder (required) |
| `round` | Positive integer round number |
| `date` | `YYYY-MM-DD` (local date by default) |
| `author` | Actual executor; defaults to `未登记` (never invented) |
| `origin` | `QA_TEST` (default), `DEV_SELFTEST` or `CI` |
| `createdAt` | Local `YYYY-MM-DD HH:MM` at init |
| `commit` | Optional commit SHA, otherwise `null` |
| `env` | Target environment/URL; defaults to `未登记` |
| `artifactVersion` | `1` |

## Quick start

```bash
# 1. Initialize a round workspace (auto round = max existing round for this feature + 1)
npm run cli -- workspace init \
  --project 习思三期 \
  --feature 登录 \
  --env https://test.example \
  --author 张三

# 2. Run a case and deliver into the round folder.
#    --round-dir archives result.json/evidence-index.json/events.json into 证据/<runId>/,
#    updates reports/习思三期/test-matrix.json, then asks “是否生成测试总览？”
npm run cli -- run cases/TC-LOGIN-01.json \
  --round-dir "reports/2026-12-23-登录-第1轮" \
  --requirement R-1

# 3. Or render/merge explicitly:
npm run cli -- overview --project 习思三期 --round "reports/2026-12-23-登录-第1轮"
```

`run` / `overview` only need Ego for actual browser execution. `workspace init` and `overview --matrix ...` work offline.

## Commands

### `autoqa workspace init`

```bash
npm run cli -- workspace init --project <项目> --feature <功能> [options]
```

| Option | Description |
| --- | --- |
| `--reports-root <dir>` | Workspace root (default `reports/` under the current directory) |
| `--project <name>` | Project name (required); project dir is `reports/{project}/` |
| `--feature <feature>` | Feature name for the round folder (required) |
| `--round <n>` | Explicit round number (default auto `max+1`) |
| `--date <YYYY-MM-DD>` | Round date (default today, local time) |
| `--author <name>` | Author (`未登记` when omitted) |
| `--origin <origin>` | `QA_TEST` / `DEV_SELFTEST` / `CI` |
| `--env <env>` | Target environment/URL |
| `--commit <sha>` | Optional commit |
| `--no-templates` | Skip the `01`~`06` markdown templates |
| `--json` | Print the workspace descriptor as JSON |

It creates the round folder, `meta.json`, `证据/`, `自动化脚本/`, the project folder, and `01`~`06` markdown templates.

### `autoqa run --round-dir <dir>`

Adds the following options to `run`:

| Option | Description |
| --- | --- |
| `--round-dir <dir>` | Existing round workspace folder. Run artifacts are archived to `<roundDir>/证据/<runId>/` and `test-matrix.json` is updated incrementally. When `--evidence-dir` is omitted, new evidence is written to the same folder. |
| `--reports-root <dir>` | Reports root (default: parent of `--round-dir`, i.e. `reports/`) |
| `--round-label <label>` | Matrix round label (default `第{N}轮` from `meta.json`) |
| `--requirement <id>` | Default requirement id when the case has no `req:` tag |
| `--overview <yes\|no>` | `yes` renders `test-overview.html` + `测试总览.html`; `no` updates JSON only; omitted asks on an interactive terminal |

Matrix project/feature/round metadata comes from the round `meta.json` (falling back to the result project and folder name when `meta.json` is missing). Execution fields use the persisted run's `startedAt` in local time, minute precision (`date: "YYYY-MM-DD"`, `time: "HH:MM"`, `lastExecuted: "YYYY-MM-DD HH:MM"`). Invalid timestamps never get a fabricated time: the run is recorded with the round date only (`--round-label`/meta date) or skipped with a warning.

Prompt rules:

- Interactive terminal and no `--overview`: prints `是否生成测试总览？(y/N)` and waits; `y/yes/是/1/true` generates, anything else means no.
- Non-interactive terminal (CI/pipe) and no `--overview`: prints the question plus the default-safe explanation and treats it as **no** — `test-matrix.json` is still updated.
- `--json`: stdout stays pure JSON; delivery still archives and updates the matrix; rendering happens only with `--overview yes`.

### `autoqa overview`

```bash
npm run cli -- overview --project <项目> [options]
```

| Option | Description |
| --- | --- |
| `--project <name>` | Project name; project dir `reports/{project}/` |
| `--out <dir>` | Project directory override (like tester-bak `--out`); `--project` optional and defaults to folder name / existing matrix project |
| `--reports-root <dir>` | Reports root (default `reports`) |
| `--matrix <file>` | Merge a `test-matrix.json` (tester-bak or AutoQA schema; repeatable) |
| `--cases <path>` | Add Test DSL / case JSON files or directories as unexecuted cases (`executions: []`, `NOT_EXECUTED`; repeatable) |
| `--runs-dir <dir>` | Ingest persisted AutoQA runs (`result.json`) into the matrix (repeatable) |
| `--round-label <label>` | Round label for ingested runs (default from `--round` meta or `第1轮`) |
| `--requirement <id>` | Default requirement id for cases without `req` |
| `--round <dir>` | Round directory; after rendering also writes `<roundDir>/测试总览.html` |
| `--env <env>` | Set matrix `env` when creating/updating |
| `--ask` | Ask `是否生成测试总览？` before rendering (non-interactive defaults to no; JSON data layer is always written) |
| `--no-render` | Update `test-matrix.json` only, skip HTML |
| `--zentao-base-url <url>` | Zentao base URL for bug links (default `http://10.10.30.122:81`) |
| `--json` | Print a summary JSON |

Behaviour:

1. Load existing `reports/{project}/test-matrix.json` or create an empty matrix (when sources are supplied).
2. Merge sources in order (`--matrix`, `--cases`, `--runs-dir`):
   - `--matrix`: requirements/cases/bugs/rounds are merged by id; executions are de-duplicated so re-importing the same file is idempotent. Incoming confirmed `time` enriches an existing untimed execution instead of creating a duplicate.
   - `--cases`: every case file is added even when it has no execution records, so unexecuted cases are always listed.
   - `--runs-dir`: maps `passed/failed/skipped/blocked` to `PASS/FAIL/SKIP/BLOCKED`; round/date/time come from `startedAt` (or `finishedAt`); case `tags` of `req:R-1` / `requirement=R-1` provide the requirement link.
3. **Always save `test-matrix.json`** (silent data-layer maintenance), even with `--ask` (no) or `--no-render`.
4. Render `reports/{project}/test-overview.html` unless `--no-render` or `--ask` answered no. With `--round <dir>`, copy the same HTML to `<roundDir>/测试总览.html`; a missing round directory produces a warning and exit code 0.

If neither an existing matrix nor any source is provided, `overview` fails with `Test matrix not found` (same as tester-bak refusing to render without a JSON file). Merging a matrix whose `project` differs from the target project fails with `Test matrix project mismatch`.

## `test-matrix.json` schema (project SSOT)

```jsonc
{
  "schemaVersion": 1,
  "project": "习思三期",
  "env": "https://test.example",
  "generatedAt": "2026-12-23 10:00:00",
  "rounds": [{ "key": "第1轮", "date": "2026-12-23", "feature": "登录", "dir": "reports/2026-12-23-登录-第1轮" }],
  "requirements": [
    { "id": "R-1", "title": "账号登录", "source": "PRD", "note": "...", "module": "认证", "cases": ["TC-1", "TC-2"] }
  ],
  "cases": [
    {
      "id": "TC-1",
      "title": "正确账号密码登录",
      "priority": "P0",
      "req": "R-1",
      "executions": [
        { "round": "第1轮", "date": "2026-12-23", "time": "09:30", "result": "PASS", "note": "..." }
      ],
      "lastExecuted": "2026-12-23 09:30",
      "lastResult": "PASS"
    },
    { "id": "TC-2", "title": "错误密码提示", "priority": "P1", "req": "R-1", "executions": [], "lastExecuted": null, "lastResult": "NOT_EXECUTED" }
  ],
  "bugs": [
    {
      "id": "BUG-1",
      "zentaoId": 30847,
      "severity": 2,
      "type": "LOGIC",
      "title": "登录按钮点击无效",
      "foundRound": "第1轮",
      "cases": ["TC-1"],
      "status": "SUBMITTED",
      "statusLabel": "已提交禅道",
      "verify": "待复测"
    }
  ]
}
```

- `lastExecuted` / `lastResult` are always derived from `executions[]` (latest by `date` + `time`). Cases with no executions are forced to `lastExecuted: null`, `lastResult: "NOT_EXECUTED"` even if a stale value existed in the source file.
- Unknown `req` values create an inferred requirement `（未登记需求 <id>）`; inferred placeholders never overwrite a real requirement title on merge.
- Cases without `req` are placed under `UNMAPPED` (`未映射需求`) so they still appear in the tree and statistics.
- Case ids referenced by a requirement that do not exist are dropped from `requirement.cases`; cases that point to an existing requirement are added to it if the source forgot to list them (this is how the real tester-bak 习思三期 matrix ends up showing all 287 cases instead of only the 184 explicitly listed in `requirements[].cases`).
- Result enum: `PASS` / `FAIL` / `WARN` / `SKIP` / `PARTIAL` / `BLOCKED` / `PENDING` / `NOT_EXECUTED` / `UNKNOWN`.
- Bug status enum (labels): `OPEN_CANDIDATE` (待评审·未提交) / `SUBMITTED` (已提交禅道) / `FIXED_VERIFIED` (已解决·复测通过) / `NOT_FIXED` (未修复) / `CLOSED_NOT_BUG` (非缺陷关闭) / `WONT_FIX` (不修复).
- Execution time rule: `time` is `HH:MM` from a real timestamp; historical records without a confirmed time keep date only (`lastExecuted: "YYYY-MM-DD"`). Nothing is invented.

## Overview HTML (`test-overview.html` / `测试总览.html`)

Self-contained HTML (inline CSS + vanilla JS, no network requests by default) matching tester-bak `tools/build-overview.js --render`:

- Header: `测试总览 · {project}`, env, generated time, data source and re-render command.
- Stat cards: **需求覆盖 / 用例总数 / 已执行 / 未执行 / 执行率 / 末轮通过 / 缺陷（待评审 N）· N 已闭环**.
- Filters: result (`仅通过 / 仅失败 / 仅未执行 / 仅缺陷/弱通过 / 仅未测 / 仅阻塞 / 仅待补测`), requirement, module, `全部展开`, `全部收起`, live case count.
- Tree: requirement `<details>` (first open, left border green/red/gray; summary shows `用例 N · 已执行 X · 未执行 Y · 缺陷 Z · 末次 ... · 未覆盖`) → cases with `data-res` (including `NOT_EXECUTED`), round chips (`round date time`, `修复验证` abbreviated to `复测`), `末次 YYYY-MM-DD HH:MM` and bug rows.
- Bug rows: `禅道 {zentaoId} ↗` linking to `{zentaoBaseUrl}/bug-view-{id}.html`, or `未提交` badge; status chip colored by lifecycle (`FIXED_VERIFIED` green, `OPEN_CANDIDATE` red, others gray).
- All titles/notes/fields are HTML-escaped.

Round snapshot: when `--round <dir>` is given, the exact same HTML is written to `<roundDir>/测试总览.html`, alongside `证据/` and `自动化脚本/`.

## Relationship with tester-bak

| tester-bak | AutoQA |
| --- | --- |
| `reports/{日期}-{功能}-第{N}轮/` + auto round `max+1` | `autoqa workspace init` (same naming, never overwrites) |
| `meta.json` (`project/feature/round/date/author/origin/createdAt/commit/env/artifactVersion`) | same fields, defaults `author: 未登记`, `origin: QA_TEST` |
| `node tools/build-overview.js --render --project=X --round=reports/...` | `autoqa overview --project X --round "reports/..."` |
| `test-matrix.json` schema (requirements/cases/executions/bugs/rounds) | same schema; re-importable in both directions |
| Ask `是否生成测试总览？` at delivery; “no” still maintains JSON | `run --round-dir` / `overview --ask` prompt (interactive), `--overview yes\|no` for scripts; JSON always updated |
| Hand-written/copied `test-matrix.json` or project-specific `--import` | `overview --matrix <file>` merges tester-bak/AutoQA matrices; `--runs-dir` builds executions from AutoQA runs; `--cases` adds unexecuted cases |
| Unexecuted cases must be listed (`executions: []`, `NOT_EXECUTED`) | enforced during normalization and in the renderer/filters |
| Product-center upload (`deploy/upload.mjs`) | not included; `reports/` can be committed/uploaded by your own pipeline (default root is git-ignored in AutoQA) |

## Real-data drill (习思三期)

```bash
npm run cli -- workspace init \
  --project 习思三期 \
  --feature 回归验证 \
  --date 2026-12-23 \
  --env https://101.200.38.132

npm run cli -- overview \
  --project 习思三期 \
  --matrix ../tester-bak/reports/习思三期/test-matrix.json \
  --round "reports/2026-12-23-回归验证-第1轮"
```

Expected result: `requirements=35/35 cases=287 executed=217 notExecuted=70 executionRate=75.6% lastPass=206 bugs=6`; both `reports/习思三期/test-overview.html` and the round `测试总览.html` contain 287 case rows and 70 `data-res="NOT_EXECUTED"` rows. (34 requirements come from the source; the 35th is `UNMAPPED` for 26 cases whose `req` is `null` in the source matrix.)

## Verification

```bash
npm run typecheck
npm test          # includes tests/report-workspace.test.ts (11 tests; real-data test auto-skips when tester-bak data is absent)
```

`tests/report-workspace.test.ts` covers round initialization/increment/no-overwrite, `meta.json` defaults, directory parsing/listing, normalization of unexecuted cases, incremental/idempotent merging, bug lifecycle updates, time enrichment, run/case ingestion with minute-level timestamps, renderer stats/filters/bug badges/escaping, project HTML + round snapshot, CLI prompt/`--ask`/`--no-render`/errors, `run --round-dir` delivery (including `--json` purity), and the real tester-bak 习思三期 matrix drill.
