/**
 * Single source of truth for the current Test DSL capability summary.
 * Prompts, deterministic fallbacks and design-gate rules should reference this
 * module instead of hard-coding the version label so a DSL upgrade (e.g. v0.5)
 * only needs one edit here.
 */
export const CURRENT_DSL_VERSION = "0.4";
export const CURRENT_DSL_LABEL = `DSL v${CURRENT_DSL_VERSION}`;

export const CURRENT_DSL_STRUCTURAL_ASSERTIONS = ["visible", "not-visible", "count"] as const;
export const CURRENT_DSL_BUSINESS_ASSERTIONS = [
  "text",
  "url",
  "attribute",
  "form-value",
  "network-status",
  "response-field"
] as const;
export const CURRENT_DSL_ASSERTION_TYPES = [
  ...CURRENT_DSL_STRUCTURAL_ASSERTIONS,
  ...CURRENT_DSL_BUSINESS_ASSERTIONS
] as const;

export const CURRENT_DSL_UNSUPPORTED_CAPABILITIES = [
  "多账号/多角色会话切换与账号凭据变量注入",
  "上传/下载结果与文件校验断言",
  "内容安全/转义与脚本执行断言",
  "API 业务码/JSON Schema 专用断言",
  "数据层主键再读、Fixture 与测试数据清理"
] as const;

export const CURRENT_DSL_CAPABILITY_SUMMARY = `${CURRENT_DSL_LABEL}：支持结构断言（${CURRENT_DSL_STRUCTURAL_ASSERTIONS.join(
  "/"
)}）与业务结果断言（${CURRENT_DSL_BUSINESS_ASSERTIONS.join("/")}）；不支持${CURRENT_DSL_UNSUPPORTED_CAPABILITIES.join(
  "、"
)}`;
