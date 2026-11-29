// Loads and validates config/approval_rules.json.
// Policy lives in the JSON file; this module only defines its shape and fails fast on a bad file,
// so a typo in the config stops the service at startup instead of misrouting quotes.
import { readFile } from "node:fs/promises";
import { z } from "zod";

export const METRICS = ["effective_discount_pct", "net_total"] as const;
export const OPERATORS = [">", ">=", "<", "<=", "=="] as const;

const Condition = z.object({
  metric: z.enum(METRICS),
  op: z.enum(OPERATORS),
  value: z.number(),
});

const Tier = z.object({
  id: z.string().min(1),
  description: z.string().optional(),
  /** null means no approver after the specialist. */
  approver: z
    .object({
      role: z.enum(["quote_specialist", "regional_manager", "sales_operations_director", "vp_sales"]),
      match_customer_region: z.boolean().default(false),
    })
    .nullable(),
  /** The tier applies if any condition holds. Empty = default tier. */
  when_any: z.array(Condition),
});

export const RulesSchema = z
  .object({
    version: z.literal(1),
    description: z.string().optional(),
    timezone: z.string().min(1),
    pricing: z.object({
      use_contract_price_when_valid: z.boolean(),
      flag_expired_contract: z.boolean(),
    }),
    specialist_review: z.object({
      min_extraction_confidence: z.number().min(0).max(1),
      max_stock_age_hours: z.number().positive(),
      max_reporting_export_age_hours: z.number().positive(),
      flag_out_of_stock_all_warehouses: z.boolean(),
      flag_not_found_in_stock_api: z.boolean(),
      flag_stock_unavailable: z.boolean(),
      flag_discontinued_product: z.boolean(),
    }),
    approval_tiers: z.array(Tier).min(1),
    tier_evaluation: z.string().optional(),
    backup: z.object({
      follow_chain: z.boolean(),
      max_chain_depth: z.number().int().min(1),
      out_of_office_dates_inclusive: z.boolean(),
      on_no_available_approver: z.literal("unassigned"),
    }),
    duplicates: z.object({
      window_hours: z.number().positive(),
      match_on: z.array(z.enum(["rfq_id", "customer_id"])).min(1),
      line_match_fields: z.array(z.enum(["part_number", "quantity", "unit"])).min(1),
      line_order_matters: z.boolean(),
    }),
  })
  .superRefine((rules, ctx) => {
    const tiers = rules.approval_tiers;
    const ids = new Set<string>();
    tiers.forEach((t, i) => {
      if (ids.has(t.id)) ctx.addIssue({ code: "custom", path: ["approval_tiers", i, "id"], message: `duplicate tier id "${t.id}"` });
      ids.add(t.id);
      const isDefault = t.when_any.length === 0;
      const isLast = i === tiers.length - 1;
      if (isDefault && !isLast)
        ctx.addIssue({ code: "custom", path: ["approval_tiers", i], message: "a default tier (empty when_any) must be last" });
      if (isLast && !isDefault)
        ctx.addIssue({ code: "custom", path: ["approval_tiers", i], message: "the last tier must be a default (empty when_any) so every quote matches a tier" });
    });
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: rules.timezone });
    } catch {
      ctx.addIssue({ code: "custom", path: ["timezone"], message: `unknown IANA timezone "${rules.timezone}"` });
    }
  });

export type Rules = z.infer<typeof RulesSchema>;
export type ApprovalTier = Rules["approval_tiers"][number];
export type TierCondition = z.infer<typeof Condition>;

export class InvalidRulesError extends Error {}

/** Validates an already-parsed object. Used by loadRules and by tests. */
export function parseRules(raw: unknown): Rules {
  const result = RulesSchema.safeParse(raw);
  if (!result.success) {
    throw new InvalidRulesError(`Invalid approval rules:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export async function loadRules(path: string): Promise<Rules> {
  const text = await readFile(path, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new InvalidRulesError(`Approval rules at ${path} are not valid JSON: ${(err as Error).message}`);
  }
  return parseRules(raw);
}
