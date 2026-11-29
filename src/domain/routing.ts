// Approval tier selection. The tiers, their order and thresholds come from config/approval_rules.json;
// this module only evaluates them. First matching tier wins, so listing the highest tier first means
// "highest approver wins" when a quote meets several conditions.
import type { ApprovalTier, Rules, TierCondition } from "../config/rules.js";
import type { METRICS } from "../config/rules.js";

export type QuoteMetrics = Record<(typeof METRICS)[number], number>;

export function selectTier(rules: Rules, metrics: QuoteMetrics): ApprovalTier {
  for (const tier of rules.approval_tiers) {
    if (tier.when_any.length === 0 || tier.when_any.some((c) => holds(c, metrics))) return tier;
  }
  // Unreachable: the schema requires a default last tier.
  throw new Error("no approval tier matched; config must end with a default tier");
}

function holds(c: TierCondition, m: QuoteMetrics): boolean {
  const v = m[c.metric];
  switch (c.op) {
    case ">":
      return v > c.value;
    case ">=":
      return v >= c.value;
    case "<":
      return v < c.value;
    case "<=":
      return v <= c.value;
    case "==":
      return v === c.value;
  }
}
