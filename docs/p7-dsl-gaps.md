# P7 DSL 能力差距清单与扩展说明

本文件对应 AutoQA P7 任务书 §10：先建立 **Test DSL v0.3 → 自动测试需求** 的能力差距清单，再决定扩展。

> 结论先行：P7 的 A3 测试设计 Agent 遇到 DSL v0.3 无法可靠表达的场景时，必须标记 `automatable: false` 并填写 `unsupportedReason`，同步写入 `design-gaps.json` 的 `unsupportedCapabilities`（能力缺口 ID 见 §3）和 `coverage-gate` 披露项，**绝不把不可执行场景伪装成可执行用例**。这些场景在 A5/A6 中计为“未自动执行/未覆盖”，不参与通过率与执行覆盖率分子。
>
> **P7.1 阶段 4 更新**：已实施 **Test DSL v0.4**（`schemas/test-case.v0.4.schema.json`，`dslVersion: "0.4"`），v0.3 用例与 Schema 保持不变、向后兼容。已支持项为 G1 `attribute`、G2 `form-value`、G3 `network-status`、G4/G5 `response-field`（含 `exists`/`type`/`equals`/`contains`/`regex` 模式，可覆盖常见 HTTP 200 + 业务码形态）、G7 `text`/`url`/`attribute`/`form-value`/`response-field` 的 `regex` 模式；**仍未支持**：G6 数据层按主键再读、G8 JSON Schema 模式断言、G9 Fixture、G10 清理钩子、G11 多账号上下文，以及 `api-code` 独立断言与响应 Schema 校验。剩余缺口继续按 `CAP-*` 披露（各 `CAP-*` 的 `dslGap` 文案已按 v0.4 现状更新）。详见 §6。

## 1. Test DSL v0.3 现状（基线）

- **动作（14 个）**：`goto`、`click`、`fill`、`select`、`check`、`uncheck`、`upload`、`wait`、`waitSelector`、`waitUrl`、`scroll`、`acceptDialog`、`dismissDialog`、`newPage`、`switchPage`。
- **断言（5 类）**：`text`（contains/exact，页面 innerText）、`url`（contains/exact）、`visible`、`not-visible`、`count`（CSS/role/xpath/text，精确数量）。
- **风险与凭据**：`risk`（safe/caution/destructive）+ 审批 ID；`${ENV_NAME}` 占位符在运行前解析并全局脱敏。
- **执行器能力**：通过 `EgoLiveRuntime` 调用真实 Ego；CDP 事件/诊断/证据由 Runner 采集，但**事件只用于失败诊断，不能作为用例断言对象**。
- **Schema**：`schemas/test-case.schema.json`，Ajv 严格校验（`additionalProperties: false`、步骤 ID 唯一、重试策略前置校验）。

因此 DSL v0.3 强于“页面级可见文本/URL/可见性/数量”的确定性断言，弱于“值、网络、数据、规则文本、多账号、数据生命周期”类断言与编排。

## 2. 能力差距清单（11 项）

| # | 能力 | 当前 DSL v0.3 状态 | 差距说明 | 影响的测试维度 | 关联能力缺口 ID | 建议扩展方向 |
| --- | --- | --- | --- | --- | --- | --- |
| G1 | **属性值断言** | 不支持 | 只能断言可见文本/可见性/数量，无法断言元素属性（`value`、`checked`、`disabled`、`selected`、`aria-*`、`href`、`src`、`data-*`） | functional / boundary / permission / ux | `CAP-TEXT-RULE-ASSERTION`（通用 `CAP-ADVANCED-ASSERTION`） | 新增断言 `attribute`：`{ type: "attribute", target, attribute, expected, mode?: "equals"\|"contains"\|"regex" }` |
| G2 | **表单值断言** | 不支持 | `fill/select/check` 只能写入，不能回读输入框/下拉/复选当前值；无法验证输入回填、长度截断、非法输入被拒绝后表单状态 | functional / boundary / exception | `CAP-TEXT-RULE-ASSERTION` | 新增断言 `form-value`（或 `value`）：按 `target` 读取 `value/checked/selectedOptions` 并断言；可与 G1 合并为一个 `dom-property` 断言族 |
| G3 | **网络响应状态断言** | 不支持 | CDP 事件已采集（`network.response` 含 status），但事件不进入断言引擎，无法断言“提交后返回 200/201/4xx/5xx” | functional / exception / security / data_consistency | `CAP-NETWORK-ASSERTION` | 新增断言 `network-status`：`{ type: "network-status", urlContains?\|urlPattern?, method?, status?, minStatus?, maxStatus?, withinStepId? }`，数据来自 `InspectorSession`/`TestResult.events`（同一执行内、按步骤时间窗归因） |
| G4 | **API 业务码断言** | 不支持 | 业务系统常见 HTTP 200 + `{ code: 0 }` / `{ success: false }` 形态，现有断言无法读取业务码 | functional / exception / permission / business_logic | `CAP-NETWORK-ASSERTION` / `CAP-DATA-ASSERTION` | 新增断言 `api-code`：`{ type: "api-code", urlContains, jsonPath: "code", expected }`，依赖 G5 的响应体读取能力 |
| G5 | **响应体字段断言** | 不支持 | 无法对接口响应 JSON 的字段/数组长度/类型做断言（仅能断言页面文本） | functional / data_consistency / security / business_logic | `CAP-NETWORK-ASSERTION` | 新增断言 `response-field`：`{ type: "response-field", urlContains, path: "data.items[0].name", expected, mode?: "equals"\|"contains"\|"exists"\|"type"\|"length"\|"regex"\|"schema" }`；响应体来源限定为本次执行 CDP 捕获或显式白名单 URL，不发起额外任意请求 |
| G6 | **数据再读断言** | 部分（仅页面级） | 写入后只能通过 `text` 在页面上粗验证持久化；无法按业务主键重新读取列表/详情/接口确认数据一致（P-CYCLE/R-CYCLE 只能写成“刷新页面 + 文本断言”的近似） | data_consistency / business_logic / functional | `CAP-DATA-ASSERTION` | 组合能力：`goto` 列表/详情页（已有）+ G5/G6 的 `response-field`/`text`；进一步引入数据定位器（按主键定位行）与 `data-reread` 断言（重新导航/重新请求后按主键校验字段） |
| G7 | **正则断言** | 不支持 | `text`/`url` 仅 `contains`/`exact`；无法断言“提示必须以‘请输入’开头”“错误信息包含 11 位手机号”“下载链接匹配 uuid” | boundary / exception / business_logic / security | `CAP-TEXT-RULE-ASSERTION` / `CAP-NETWORK-ASSERTION` | 给 `text`/`url` 增加 `mode: "regex"`（要求 RE2 兼容子集、长度上限、禁止回溯爆炸），或在 G5 的 `mode` 中统一支持 `regex` |
| G8 | **Schema 断言** | 不支持 | 无法校验接口响应体结构（必填字段、类型、枚举、额外字段） | data_consistency / functional / security | `CAP-NETWORK-ASSERTION` / `CAP-DATA-ASSERTION` | 在 G5 的 `response-field` 中增加 `mode: "schema"`，引用受控的 JSON Schema 文件（本地路径白名单），运行时用 Ajv 校验；禁止内联任意脚本 |
| G9 | **Fixture（测试数据夹具）** | 弱（仅 `upload` 路径与 `${ENV}`） | 无法声明“本用例需要的前置测试数据/夹具文件/初始化状态”，用例可移植性与可重复执行差；上传夹具只能写绝对/相对路径 | 全部维度（前置条件） | `CAP-DATA-ASSERTION` / `CAP-UPLOAD-ASSERTION` | 新增用例级 `fixtures`：`{ id, kind: "file"\|"env"\|"data", path?, schema? }` 与 `${FIXTURE_xxx}` 占位符（由运行环境解析，路径限定在工作区/白名单目录）；夹具文件声明必须无害 |
| G10 | **测试数据清理** | 不支持 | 用例无 `finally`/清理钩子，写入或创建的数据只能靠额外用例手动删除，失败后可能残留脏数据 | data_consistency（写操作） | `CAP-DATA-ASSERTION` | 新增用例级 `cleanup` 步骤数组（仅在用例 `risk` 允许与审批覆盖时执行；`destructive` 清理必须独立审批）；或提供 `teardown` 声明并沿用 Risk Policy（禁止默认自动执行删除） |
| G11 | **账号角色上下文** | 弱（单会话 + `${ENV}`） | 仅支持单次登录会话；不支持多账号/多角色会话切换（A/B 账号越权验证）、未登录会话隔离、角色上下文声明；凭据只能通过环境变量间接传入 | permission / security | `CAP-ACCOUNT-CONTEXT` | 新增用例级 `accounts` 声明与步骤级 `as: "<accountId>"`（运行时从环境变量读取凭据，绝不写入用例/日志/结果）；派生“未登录上下文”作为显式账号 `anonymous`；仍禁止明文凭据 |

补充说明（不在 11 项之内，但与缺口归并相关）：

- **文件上传安全断言**：`upload` 动作已存在，但无法断言服务端类型/大小/名称校验结果 → 归并到 `CAP-UPLOAD-ASSERTION`，可由 G3/G5/G7 组合覆盖（响应状态 + 错误文案 + 正则）。
- **文件下载校验**：DSL 无等待下载完成与下载内容/授权校验动作与断言 → `CAP-DOWNLOAD-ASSERTION`（A3 中标记为不可自动执行，需人工执行）。
- **内容安全断言（XSS/注入）**：DSL 无法检测脚本是否被执行、HTML 是否被转义、错误信息是否泄露敏感细节 → `CAP-CONTENT-SECURITY-ASSERTION`（仅使用无害探测数据，需人工复核或扩展后执行）。

补充说明（P7.1 控件匹配置信度，不改变 DSL v0.3 断言能力）：

- A3 的输入框/按钮/文本锚点选择已纳入确定性匹配与显式置信度（`matchInput/matchPrimaryButton/matchTextAnchor` + `knowledge/workflow-rules/coverage-gate.json` 的 `controlMatching` 阈值）；低置信度或歧义时不自动选择控件、不回退首个输入框，场景标记 `automatable: false` + `unsupportedReason` 或写入排除原因，并在 `warnings` / 设计门禁 `disclosures` 中披露。该能力解决“选对控件”的前置问题，不替代对属性/表单值/网络/响应的断言扩展（见 §2、§4）。

## 3. 能力缺口 ID 映射（与 `coverage-gate.ts` 一致）

A3 的 `evaluateDesignGate()` 会根据不可自动场景的 `unsupportedReason` 文本匹配 `CAPABILITY_RULES`，汇总到 `design-gaps.json` 的 `unsupportedCapabilities`：

| 能力缺口 ID | 描述 | 匹配 `unsupportedReason` 关键词 | 覆盖上方差距项 |
| --- | --- | --- | --- |
| `CAP-ACCOUNT-CONTEXT` | 账号角色与会话上下文 | 账号、会话、角色、凭据、未登录 | G11 |
| `CAP-UPLOAD-ASSERTION` | 上传文件类型/大小/名称安全校验断言 | 上传 | G9（夹具）/ 上传安全 |
| `CAP-DOWNLOAD-ASSERTION` | 文件下载完成与授权校验 | 下载 | 补充项：下载 |
| `CAP-CONTENT-SECURITY-ASSERTION` | XSS/注入等内容安全断言 | 内容安全、XSS、注入、转义、响应内容 | 补充项：内容安全 |
| `CAP-NETWORK-ASSERTION` | 网络响应状态/API 业务码/响应体字段断言 | 网络、接口、令牌、响应状态、业务码 | G3、G4、G5、G7、G8 |
| `CAP-DATA-ASSERTION` | 数据层持久化与幂等性断言 | 数据层、幂等、数据核对、数据清理、重复 | G4、G6、G8、G9、G10 |
| `CAP-TEXT-RULE-ASSERTION` | 业务规则提示文案/数据清洗断言 | 文案、提示、清洗、规则校验、业务规则、校验断言 | G1、G2、G7 |
| `CAP-ADVANCED-ASSERTION` | 通用后备：高级断言/测试数据能力 | 未匹配以上任何规则 | 兜底 |

设计门禁（`knowledge/workflow-rules/coverage-gate.json`）要求：
1. 每个功能必须对 6 个必需维度（`functional/exception/boundary/permission/security/data_consistency`）给出场景或排除原因；
2. 标记 `automatable: true` 的场景必须关联到通过 `validateTestCase` 且至少有一条断言的用例；
3. 标记 `automatable: false` 的场景必须给出 `unsupportedReason`；
4. 不可自动场景不会进入 `test-cases.json`，只在 `test-scenarios.json`/`design-gaps.json`/`unexecuted.json` 中保留。

## 4. 扩展决策与优先级（阶段 4 已实现高优先级项，其余待后续版本评审）

以下优先级表保留为原始评估；其中高优先级三项（`regex`、`attribute`/`form-value`、`network-status` + `response-field`）已在 P7.1 阶段 4 以 DSL v0.4 实现，`schemas/test-case.schema.json`（v0.3）保持不变，历史用例继续兼容。实施状态与剩余缺口见 §6。

| 优先级 | 建议扩展 | 对应差距项 | 价值 | 风险/约束 |
| --- | --- | --- | --- | --- |
| 高 | 断言 `mode` 统一支持 `regex`（RE2 子集、长度上限） | G7 | 覆盖文案/校验规则/URL/错误提示，成本最低 | 禁止回溯爆炸；超长/非法正则在验证期拒绝 |
| 高 | `attribute` / `form-value` 断言 | G1、G2 | 表单/权限（disabled/readonly）/选中态可被确定性验证 | 仅读取、无副作用；Ego 用既有 `page.evaluate` 实现 |
| 高 | `network-status` + `response-field`（含 `api-code`/`schema` 模式） | G3、G4、G5、G8 | 接口级业务正确性与异常/权限验证 | 响应体来源仅限本次执行 CDP 捕获或白名单 URL；不新增任意请求；响应体体积上限；敏感字段沿用脱敏 |
| 中 | `accounts` 多账号/会话上下文（`as` 步骤） | G11 | 越权/角色权限可使用专用 A/B 测试账号验证 | 凭据只从环境变量解析；禁止写入用例/日志/报告；未登录场景显式声明 |
| 中 | `fixtures` 夹具声明 + `${FIXTURE_xxx}` 解析 | G9 | 用例可移植、可重复；上传安全使用无害夹具 | 路径限定工作区/白名单；夹具无害；缺失夹具时执行前阻断而非跳过 |
| 低 | `cleanup` / `teardown` 与数据再读断言 | G6、G10 | 写操作后的数据闭环与幂等 | 清理涉及删除/写操作，必须沿用 Risk Policy 与审批，默认不自动执行；生产环境禁止 |

## 5. DSL 扩展的强制约束（后续实现必须遵守）

1. **向后兼容**：只能新增可选字段/动作/断言类型；不得移除或改变 v0.3 既有字段语义；`schemas/test-case.schema.json` 继续 `additionalProperties: false`；现有 199 项测试与 v0.3 用例必须继续通过。
2. **严格 Schema**：所有扩展必须在 JSON Schema 中显式声明类型、枚举、长度/数量/路径上限；运行时 `validateTestCase()` 先校验再执行；未知/未声明字段直接拒绝。
3. **明确 Ego 实现能力**：每个新动作/断言必须先核对本机 Ego 0.6.5.39 / guide v2.3.1 的 API 并在适配器/桥接层实现；无法用 Ego 现有能力（如 CDP `Network.getResponseBody`、`page.evaluate`、`Accessibility.getFullAXTree`）可靠实现的能力不得写入 DSL；不得引入 Playwright 或多引擎分支。
4. **不允许任意脚本执行**：DSL 不得出现 `eval`/`script`/`expression` 这类可执行任意代码的字段；正则、JSONPath 需限制为安全子集；Schema 断言只能引用受控本地文件。
5. **不允许 AI 生成未经验证的可执行代码**：AI（A3）只能输出结构化场景/用例数据，且必须通过 `validateTestCase()`、设计门禁与能力校验；AI 不得产出脚本、不得绕过 Schema、不得将不可自动场景伪装成可执行用例；扩展后的新断言同样必须走确定性验证与执行。
6. **凭据与安全**：多账号、夹具、清理等扩展不得降低现有安全边界（真实凭据不出环境变量、不写日志/报告/state、上传用无害文件、XSS/注入用无害探测、越权用专用 A/B 测试账号与自有数据、生产环境默认禁止破坏性与攻击性测试）。
7. **可追溯**：每个断言/动作的失败必须落到 `TestResult` 与证据，新增断言类型需在 `src/core/schema.ts`、`src/core/runner.ts`、诊断分类与文档中同步登记。

## 6. P7.1 阶段 4：DSL v0.4 实施状态

实施内容：`schemas/test-case.v0.4.schema.json`、`src/core/schema.ts`（v0.4 校验与语义校验）、`src/core/types.ts`、`src/assertions/engine.ts`（`evaluateAssertionWithContext`）、`src/assertions/response-path.ts`、`src/events/inspector.ts`（`captureResponseBodies`）、`src/core/runner.ts`（断言上下文、脱敏、响应体剥离）、`src/agents/test-design/case-generator.ts`（v0.4 生成与 `onlyStructuralAssertions` 标签）、`src/agents/test-design/coverage-gate.ts`（`CAP-*` 文案更新）。规则见 `docs/test-case-dsl.md` 的「DSL v0.4 业务结果断言」。

| 差距项 | v0.4 状态 | 说明 / 剩余差距 |
| --- | --- | --- |
| G1 属性值断言 | **已支持** | `attribute`：`target` 限 CSS，`attribute` 白名单字符并禁止 `on*`/原型链名，`mode: equals\|contains\|regex`；布尔属性返回布尔，不存在返回 `null` |
| G2 表单值断言 | **已支持** | `form-value`：input / textarea / checkbox·radio / select 单选与多选；支持 `equals/contains/regex`；元素缺失或不支持类型明确失败 |
| G3 网络响应状态断言 | **已支持** | `network-status`：URL（`urlContains`/`urlPattern`）、`method`、`stepId` 过滤，`status` 精确或 `statusRange` 区间；数据来自本次执行 `network.response` 事件；无匹配/无事件/`monitor=false` 明确失败 |
| G4 API 业务码断言 | **部分支持（经 `response-field`）** | 无独立 `api-code` 断言类型；常见形态可用 `response-field`（如 `path: "code", expected: 0`）表达；特殊业务码校验语义仍需人工或后续扩展 |
| G5 响应体字段断言 | **已支持（基础）** | `response-field`：`equals/contains/regex/exists/type`，受限 JSON path（`.` 与 `[n]`，禁止原型链段）；响应体仅来自本次执行 CDP `Network.getResponseBody`（XHR/Fetch/JSON，上限 50 个/65,536 字符），仅内存供断言使用，持久化前剥离；`length`/`schema` 模式未支持 |
| G6 数据再读断言 | **未支持** | 仍只有页面级 `text` 再读与 `response-field` 接口字段校验；按业务主键定位数据行/详情再读未实现 |
| G7 正则断言 | **已支持** | `text`/`url`/`attribute`/`form-value`/`response-field` 均支持 `regex`；长度 ≤ 200 且校验期编译，非法正则拒绝（JS `RegExp`，未引入 RE2） |
| G8 Schema 断言 | **未支持** | `response-field` 不支持 `mode: "schema"` 与外部 JSON Schema 引用 |
| G9 Fixture | **未支持** | 仍只有 `upload` 路径与 `${ENV}` 占位符 |
| G10 测试数据清理 | **未支持** | 无用例级 `cleanup`/`teardown`；写/删仍依赖独立审批用例 |
| G11 账号角色上下文 | **未支持** | 仍为单会话 + `${ENV}`；多账号越权场景继续标记 `automatable: false` |

真实 Ego 验证（本机 ego-browser 0.6.5.39）：

- `page.evaluate` 自包含函数读取属性（如 `textarea#note` 的 `aria-label` → `"备注"`）与表单值（如 `input#kw` 的 `value`）可用；`attribute`/`form-value` 在任何页面上均走固定内部 `evaluate` 函数，不接收用户脚本。
- `page.cdp("Network.getResponseBody", { requestId })` 可读取 XHR/Fetch 响应体（同一请求重复读取仍返回相同响应体），因此 `response-field` 纳入 v0.4 正式交付，而非条件项。
- `npm run smoke:p7-live` 生成 4 条 v0.4 用例并全部通过（含 `TC-FEAT-001-02` 空提交与 `TC-FEAT-001-03` 超长输入的 `form-value` 断言），`result.json` 中无 `responseBody` 字段。
- A3 在无明确业务断言可用时生成的用例带 `onlyStructuralAssertions` 标签；A5（P7.1 阶段 5 已实现）据此与 `result.json` 断言类型判定 `unverified_business`（P0/P1 阻断、其他披露、不计入 A6 通过数），并通过补测请求（`requiresBusinessAssertion: true`）要求补充业务断言或人工验证。
