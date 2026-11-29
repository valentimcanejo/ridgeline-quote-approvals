// Orchestration: duplicate check -> pricing -> stock -> flags -> tier -> approver (+ backup).
// Produces a routing decision per draft. Nothing here approves anything: every quote waits for a
// specialist, and for the routed approver when one is required.
import type { Rules } from "../config/rules.js";
import { assignSpecialist, requiredApprover, resolveAvailable, type Resolution } from "../domain/approvers.js";
import { findDuplicateOf } from "../domain/duplicates.js";
import { reviewFlags } from "../domain/flags.js";
import { round2 } from "../domain/money.js";
import { priceDraft, type PricingResult } from "../domain/pricing.js";
import { selectTier } from "../domain/routing.js";
import { localDate } from "../domain/time.js";
import type { DraftQuote, ReviewFlag, RoutingResult } from "../domain/types.js";
import type { ReportingRepository } from "../reporting/reportingRepo.js";
import type { StockProvider } from "../stock/stockClient.js";

export interface ProcessContext {
  rules: Rules;
  reporting: ReportingRepository;
  stock: StockProvider;
  now: Date;
  /** Drafts already accepted earlier (e.g. from the store), used for duplicate detection. */
  previousDrafts?: readonly DraftQuote[];
}

export interface ProcessedDraft {
  draft: DraftQuote;
  result: RoutingResult;
  /** Details kept for the store and audit log; not part of routing_results.json. */
  detail: {
    tierId: string | null;
    requiredApproverId: string | null;
    approverChain: string[];
    specialist: Resolution | null;
    pricing: PricingResult | null;
    stockStatus: "ok" | "unavailable" | null;
  };
}

/** Processes drafts in arrival order (for duplicate detection); returns them in input order. */
export async function processDrafts(drafts: readonly DraftQuote[], ctx: ProcessContext): Promise<ProcessedDraft[]> {
  const accepted: DraftQuote[] = [...(ctx.previousDrafts ?? [])];
  const byId = new Map<string, ProcessedDraft>();
  const arrival = [...drafts].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  for (const draft of arrival) {
    const dupOf = findDuplicateOf(draft, accepted, ctx.rules.duplicates);
    if (dupOf) {
      byId.set(draft.draftId, duplicateResult(draft, dupOf));
      continue;
    }
    accepted.push(draft);
    byId.set(draft.draftId, await routeDraft(draft, ctx));
  }
  return drafts.map((d) => byId.get(d.draftId)!);
}

export async function routeDraft(draft: DraftQuote, ctx: ProcessContext): Promise<ProcessedDraft> {
  const { rules, reporting, now } = ctx;
  const today = localDate(now, rules.timezone);

  const pricing = priceDraft(draft, reporting, today, rules.pricing.use_contract_price_when_valid);
  const stock = await ctx.stock.lookup(draft.lines.map((l) => l.partNumber));
  const flags: ReviewFlag[] = reviewFlags({ draft, pricing, stock, exportMetadata: reporting.getExportMetadata(), rules, now });

  const tier = selectTier(rules, { effective_discount_pct: pricing.effectiveDiscountPct, net_total: pricing.netTotal });

  let approverId: string | null = null;
  let requiredId: string | null = null;
  let chain: string[] = [];

  if (tier.approver) {
    const customer = reporting.getCustomer(draft.customerId);
    const required = customer ? requiredApprover(tier, customer, reporting) : "not_found";
    if (required === "not_found" || required === null) {
      const why = customer ? `no ${tier.approver.role} found for region ${customer.region}` : `customer ${draft.customerId} not found`;
      flags.push({ line: null, reason: `no approver available: ${why}` });
    } else {
      requiredId = required.approverId;
      const res = resolveAvailable(required.approverId, reporting, today, rules.backup);
      chain = res.chain;
      if (res.kind === "assigned") approverId = res.approverId;
      else flags.push({ line: null, reason: `no approver available: ${res.reason}` });
    }
  }

  const specialist = assignSpecialist(draft.preparedBy, reporting, today, rules.backup);
  if (specialist.kind === "unassigned") flags.push({ line: null, reason: `no specialist available: ${specialist.reason}` });

  return {
    draft,
    result: {
      draft_id: draft.draftId,
      status: tier.approver ? "approver_required" : "specialist_only",
      net_total: round2(pricing.netTotal),
      effective_discount_pct: round2(pricing.effectiveDiscountPct),
      approver_id: approverId,
      specialist_review_flags: flags,
      duplicate_of: null,
    },
    detail: {
      tierId: tier.id,
      requiredApproverId: requiredId,
      approverChain: chain,
      specialist,
      pricing,
      stockStatus: stock.kind,
    },
  };
}

function duplicateResult(draft: DraftQuote, originalId: string): ProcessedDraft {
  // Decision 7: a duplicate creates no approval request, so no totals or approver are reported.
  return {
    draft,
    result: {
      draft_id: draft.draftId,
      status: "duplicate",
      net_total: null,
      effective_discount_pct: null,
      approver_id: null,
      specialist_review_flags: [],
      duplicate_of: originalId,
    },
    detail: { tierId: null, requiredApproverId: null, approverChain: [], specialist: null, pricing: null, stockStatus: null },
  };
}
