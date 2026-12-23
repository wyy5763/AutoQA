import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRiskPolicy } from "../src/policies/risk-policy.js";

test("safe risk is allowed by default without approval", () => {
  const decision = evaluateRiskPolicy("safe");
  assert.equal(decision.risk, "safe");
  assert.equal(decision.allowed, true);
  assert.equal(decision.approvalId, undefined);
});

test("caution risk requires explicit opt-in and approval id", () => {
  const blockedByDefault = evaluateRiskPolicy("caution");
  assert.equal(blockedByDefault.allowed, false);
  assert.match(blockedByDefault.reason, /allowCaution/);

  const withoutApproval = evaluateRiskPolicy("caution", { allowCaution: true });
  assert.equal(withoutApproval.allowed, false);
  assert.match(withoutApproval.reason, /approval id/);

  const blankApproval = evaluateRiskPolicy("caution", { allowCaution: true, approval: { id: "  " } });
  assert.equal(blankApproval.allowed, false);

  const allowed = evaluateRiskPolicy("caution", {
    allowCaution: true,
    approval: { id: "CHG-42", approvedBy: "qa-lead" }
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.approvalId, "CHG-42");
  assert.equal(allowed.approvedBy, "qa-lead");
});

test("destructive risk is blocked by default and always requires approval", () => {
  const blockedByDefault = evaluateRiskPolicy("destructive");
  assert.equal(blockedByDefault.allowed, false);
  assert.match(blockedByDefault.reason, /blocked by default/);

  const optInWithoutApproval = evaluateRiskPolicy("destructive", { allowDestructive: true });
  assert.equal(optInWithoutApproval.allowed, false);
  assert.match(optInWithoutApproval.reason, /approval id/);

  const approvalWithoutOptIn = evaluateRiskPolicy("destructive", { approval: { id: "CHG-99" } });
  assert.equal(approvalWithoutOptIn.allowed, false);
  assert.match(approvalWithoutOptIn.reason, /blocked by default/);

  const allowed = evaluateRiskPolicy("destructive", {
    allowDestructive: true,
    approval: { id: "CHG-99", approvedBy: "release-manager", note: "maintenance window" }
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.approvalId, "CHG-99");
  assert.equal(allowed.approvedBy, "release-manager");
});

test("caution opt-in does not allow destructive and unknown risks are blocked", () => {
  const cautionOnly = evaluateRiskPolicy("destructive", {
    allowCaution: true,
    approval: { id: "CHG-1" }
  });
  assert.equal(cautionOnly.allowed, false);

  const unknown = evaluateRiskPolicy("nuclear", { allowDestructive: true, approval: { id: "x" } });
  assert.equal(unknown.allowed, false);
  assert.match(unknown.reason, /Unknown risk level/);
});
