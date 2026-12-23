import type { RiskDecision, RiskLevel } from "../core/types.js";

export interface RiskApproval {
  id: string;
  approvedBy?: string;
  note?: string;
}

export interface RiskPolicyOptions {
  /** Project opt-in for caution-risk cases. Default: false. */
  allowCaution?: boolean;
  /** Explicit opt-in for destructive-risk cases. Default: false. */
  allowDestructive?: boolean;
  /** Required approval evidence for caution/destructive cases when allowed. */
  approval?: RiskApproval;
}

const KNOWN_RISKS: RiskLevel[] = ["safe", "caution", "destructive"];

function decide(
  risk: RiskLevel,
  allowed: boolean,
  reason: string,
  options: RiskPolicyOptions = {}
): RiskDecision {
  const base: RiskDecision = { risk, allowed, reason };
  if (allowed && risk !== "safe" && options.approval) {
    base.approvalId = options.approval.id;
    if (options.approval.approvedBy) base.approvedBy = options.approval.approvedBy;
  }
  return base;
}

/**
 * Unknown risks are always blocked. Safe cases run automatically. Caution and
 * destructive cases require explicit project opt-in plus an approval id so
 * every privileged execution is auditable in the result.
 */
export function evaluateRiskPolicy(risk: unknown, options: RiskPolicyOptions = {}): RiskDecision {
  if (typeof risk !== "string" || !KNOWN_RISKS.includes(risk as RiskLevel)) {
    return decide(
      String(risk) as RiskLevel,
      false,
      `Unknown risk level "${String(risk)}" is blocked by default`
    );
  }
  const level = risk as RiskLevel;
  if (level === "safe") {
    return decide("safe", true, "Safe risk is allowed by default");
  }

  const approval = options.approval;
  if (level === "caution") {
    if (options.allowCaution !== true) {
      return decide(
        "caution",
        false,
        "Caution risk is blocked unless the project opts in with allowCaution (--allow-caution)"
      );
    }
    if (!approval || approval.id.trim().length === 0) {
      return decide("caution", false, "Caution risk requires an explicit approval id for auditability");
    }
    return decide("caution", true, "Caution risk allowed by explicit project policy and approval", options);
  }

  if (options.allowDestructive !== true) {
    return decide(
      "destructive",
      false,
      "Destructive risk is blocked by default; enable allowDestructive (--allow-destructive) with explicit approval"
    );
  }
  if (!approval || approval.id.trim().length === 0) {
    return decide(
      "destructive",
      false,
      "Destructive risk requires an explicit approval id; automatic execution is never allowed"
    );
  }
  return decide(
    "destructive",
    true,
    "Destructive risk allowed by explicit project policy and approval",
    options
  );
}
