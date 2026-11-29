import { describe, expect, it } from "vitest";
import { parseRules } from "../src/config/rules.js";
import { selectTier } from "../src/domain/routing.js";
import { loadTestRules } from "./helpers.js";

const rules = loadTestRules();
const tier = (effective_discount_pct: number, net_total: number) => selectTier(rules, { effective_discount_pct, net_total }).id;

describe("approval tiers", () => {
  it("tier 1: discount <= 15% and net < $25,000 -> specialist only", () => {
    expect(tier(8, 435.23)).toBe("specialist_only");
  });

  it("tier 2: discount over 15% up to 25% -> regional manager", () => {
    expect(tier(18, 132.46)).toBe("regional_manager");
  });

  it("tier 2: net $25,000 or more with a small discount -> regional manager", () => {
    expect(tier(5, 47652)).toBe("regional_manager");
  });

  it("tier 3: discount over 25% -> VP of Sales", () => {
    expect(tier(30, 2191)).toBe("vp_sales");
  });

  it("over 25% and over $25,000 -> VP (highest approver wins)", () => {
    expect(tier(26, 50000)).toBe("vp_sales");
  });
});

describe("tier boundaries", () => {
  it.each([
    [15, 100, "specialist_only"],
    [15.0001, 100, "regional_manager"],
    [25, 100, "regional_manager"],
    [25.0001, 100, "vp_sales"],
    [0, 24999.99, "specialist_only"],
    [0, 25000, "regional_manager"],
  ])("discount %s%%, net %s -> %s", (d, n, expected) => {
    expect(tier(d, n)).toBe(expected);
  });
});

describe("rules are configuration", () => {
  it("changing a threshold in config changes routing, with no code change", () => {
    const raw = structuredClone(rules) as Record<string, any>;
    raw.approval_tiers[1].when_any[0].value = 10; // regional manager above 10% instead of 15%
    expect(selectTier(parseRules(raw), { effective_discount_pct: 12, net_total: 100 }).id).toBe("regional_manager");
  });
});
