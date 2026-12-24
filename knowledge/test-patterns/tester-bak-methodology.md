# tester-bak 测试方法论迁移说明

本文件记录从 `tester-bak/.cursor/skills/web-test-advanced-agent/` 迁移到 AutoQA P7 知识库的规则。迁移原则：保留业务规则与测试方法论，去除 Playwright 专属实现，全部转换为 AutoQA 确定性规则与 Test DSL v0.3 可执行规范。

| 来源文档 | 迁移后的知识文件 | 保留的核心方法论 |
|---|---|---|
| `test-point-identification.md` | `knowledge/test-patterns/dimensions.json`、`knowledge/page-patterns/page-types.json` | 测试维度（功能/异常/边界/权限/安全/业务逻辑/数据一致性/兼容/UX）、页面原型（LIST/CRUD/FORM/DETAIL/AUTH/UPLOAD/DOWNLOAD/DASHBOARD/WORKFLOW/UNKNOWN）、测试点编号思路（TP/TC 在 AutoQA 中转换为 `SC-xxx` 场景 ID 与 `TC-xxx` 用例 ID） |
| `feature-coverage-gate.md` | `knowledge/workflow-rules/coverage-gate.json`、测试设计门禁 `coverage-gate.ts` | 功能点必须“1 功能点 : ≥1 场景或显式排除”、未覆盖必须为 0、写入后持久化验证、设计门禁阻断 |
| `deep-quality-analysis.md` | `knowledge/quality-rules/defect-classification.json`、`knowledge/security-rules/security-triggers.json`、`knowledge/boundary-rules/boundary-rules.json` | 缺陷类型代码 FUNC/LOGIC/SECURITY/DATA/DESIGN/UX/COMPATIBILITY/ENVIRONMENT/AUTOMATION、异常与边界规则、上传/下载安全测试规则、自动化故障不计入产品缺陷 |
| P-CYCLE / R-CYCLE / D-CYCLE | `knowledge/test-patterns/dimensions.json#cycles` | 写入再读（P-CYCLE）、重置再读（R-CYCLE）、删除再读（D-CYCLE）的数据持久化验证 |
| `retest-prompt-templates.md` | `retest-planner.ts`、`retest-request.schema.json` | 多轮复测：每轮记录新增缺口，已关闭缺口不再重复请求，按优先级路由回测试设计 |

## 与 tester-bak 的差异

1. tester-bak 的 Playwright 专属脚本实现全部移除，浏览器操作统一通过 AutoQA 的 Ego Adapter / Runner 执行。
2. 安全测试场景只保留无害探测的方法论；在 DSL v0.3 无法提供内容安全断言时，场景标记为 `automatable: false` 并给出 `unsupportedReason`，同时生成 DSL 能力缺口记录，绝不伪装成可执行用例。
3. 真实账号密码、Token 不进入用例、Prompt 或报告；账号角色上下文被记录为 DSL 能力缺口。
