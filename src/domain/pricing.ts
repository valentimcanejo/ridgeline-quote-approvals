// Pricing (policy rules 3-6). Pure: reads reporting data through a getters-only interface, takes `today` as input.
//
// - Line price = customer's contract price if one is valid today, otherwise list price.
// - An expired contract falls back to list price and is reported so the specialist sees it.
// - proposed_discount_pct is applied on top of the line price.
// - Effective discount = 1 - net total / total at list price (so contract savings count toward thresholds).
//
// Rounding: line prices are exact cents. The discount is applied to the quote total and rounded once to
// cents (half up); the effective discount is computed from that rounded net, i.e. from what the customer
// would actually pay, and is not rounded before comparing it to thresholds.
import type { ReportingRepository } from "../reporting/reportingRepo.js";
import type { ContractPrice, DraftQuote, Product } from "./types.js";
import { dateInRange } from "./time.js";
import { fromCents, toCents } from "./money.js";

export type PriceSource = "contract" | "list" | "missing";

export interface PricedLine {
  line: number;
  partNumber: string;
  quantity: number;
  priceSource: PriceSource;
  /** null when the part is not in the reporting database. */
  listUnitPrice: number | null;
  unitPrice: number | null;
  /** Set when a contract exists but expired before today; list price was used. */
  expiredContractValidTo: string | null;
  product: Product | null;
}

export interface PricingResult {
  lines: PricedLine[];
  /** Total at list price, USD. */
  listTotal: number;
  /** After contract prices and the proposed discount, rounded to cents, USD. */
  netTotal: number;
  /** Unrounded percentage (17.5 = 17.5%). Round only for output. */
  effectiveDiscountPct: number;
}

export type PricingData = Pick<ReportingRepository, "getProduct" | "getContractPrices">;

export function priceDraft(draft: DraftQuote, data: PricingData, today: string, useContractPrices = true): PricingResult {
  let listCents = 0;
  let pricedCents = 0;

  const lines = draft.lines.map((l): PricedLine => {
    const product = data.getProduct(l.partNumber) ?? null;
    if (!product) {
      // Cannot price a part we don't know; excluded from totals and flagged for the specialist.
      return {
        line: l.line,
        partNumber: l.partNumber,
        quantity: l.quantity,
        priceSource: "missing",
        listUnitPrice: null,
        unitPrice: null,
        expiredContractValidTo: null,
        product: null,
      };
    }

    const contracts = useContractPrices ? data.getContractPrices(draft.customerId, l.partNumber) : [];
    const valid = pickValidContract(contracts, today);
    const expired = valid ? null : latestExpired(contracts, today);
    const unitPrice = valid ? valid.contractPrice : product.listPrice;

    listCents += toCents(product.listPrice) * l.quantity;
    pricedCents += toCents(unitPrice) * l.quantity;

    return {
      line: l.line,
      partNumber: l.partNumber,
      quantity: l.quantity,
      priceSource: valid ? "contract" : "list",
      listUnitPrice: product.listPrice,
      unitPrice,
      expiredContractValidTo: expired?.validTo ?? null,
      product,
    };
  });

  const netCents = Math.round((pricedCents * (100 - draft.proposedDiscountPct)) / 100);
  // Integer numerator: (1 - 85/100) * 100 would give 15.000000000000002 and misroute an exact 15%.
  const effectiveDiscountPct = listCents === 0 ? 0 : ((listCents - netCents) * 100) / listCents;

  return {
    lines,
    listTotal: fromCents(listCents),
    netTotal: fromCents(netCents),
    effectiveDiscountPct,
  };
}

/** If several contracts are valid today (data error), the most recently started one wins. */
function pickValidContract(contracts: readonly ContractPrice[], today: string): ContractPrice | undefined {
  return contracts
    .filter((c) => dateInRange(today, c.validFrom, c.validTo))
    .sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0];
}

function latestExpired(contracts: readonly ContractPrice[], today: string): ContractPrice | undefined {
  return contracts.filter((c) => c.validTo < today).sort((a, b) => b.validTo.localeCompare(a.validTo))[0];
}
