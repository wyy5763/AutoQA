import type { AssertionResult, AssertionSpec } from "../core/types.js";
import type { EgoPageAdapter } from "../ego/contracts.js";

export async function evaluateAssertion(
  page: EgoPageAdapter,
  assertion: AssertionSpec
): Promise<AssertionResult> {
  try {
    switch (assertion.type) {
      case "text": {
        const actual = await page.getText();
        const passed = assertion.mode === "equals"
          ? actual.trim() === assertion.expected
          : actual.includes(assertion.expected);
        return result(assertion, passed, passed ? "页面文本符合预期" : "页面文本不符合预期", actual, assertion.expected);
      }
      case "url": {
        const actual = await page.currentUrl();
        const passed = assertion.mode === "equals"
          ? actual === assertion.expected
          : actual.includes(assertion.expected);
        return result(assertion, passed, passed ? "URL 符合预期" : "URL 不符合预期", actual, assertion.expected);
      }
      case "visible": {
        const actual = await page.isVisible(assertion.target);
        return result(assertion, actual, actual ? "目标元素可见" : "目标元素不可见", actual, true);
      }
      case "not-visible": {
        const actual = await page.isVisible(assertion.target);
        return result(assertion, !actual, !actual ? "目标元素不可见" : "目标元素仍然可见", actual, false);
      }
      case "count": {
        const actual = await page.count(assertion.target);
        return result(assertion, actual === assertion.expected, actual === assertion.expected ? "元素数量符合预期" : "元素数量不符合预期", actual, assertion.expected);
      }
    }
  } catch (cause) {
    return {
      assertion,
      status: "failed",
      message: cause instanceof Error ? cause.message : String(cause)
    };
  }
}

function result(
  assertion: AssertionSpec,
  passed: boolean,
  message: string,
  actual: unknown,
  expected: unknown
): AssertionResult {
  return {
    assertion,
    status: passed ? "passed" : "failed",
    message,
    actual,
    expected
  };
}
