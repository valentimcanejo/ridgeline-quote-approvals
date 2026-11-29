// Specialist review flags (policy rules 4, 8-10, plus stock API unavailability).
// Flags never block routing; they tell the specialist what must be confirmed before the quote moves on.
import type { Rules } from "../config/rules.js";
import type { PricingResult } from "./pricing.js";
import type { DraftQuote, ExportMetadata, ReviewFlag, StockLookup } from "./types.js";
import { hoursBetween } from "./time.js";

export interface FlagInputs {
  draft: DraftQuote;
  pricing: PricingResult;
  stock: StockLookup;
  exportMetadata: ExportMetadata;
  rules: Rules;
  now: Date;
}

export function reviewFlags({ draft, pricing, stock, exportMetadata, rules, now }: FlagInputs): ReviewFlag[] {
  const cfg = rules.specialist_review;
  const lineFlags: ReviewFlag[] = [];
  const quoteFlags: ReviewFlag[] = [];
  const pricedByLine = new Map(pricing.lines.map((p) => [p.line, p]));

  for (const l of draft.lines) {
    const add = (reason: string) => lineFlags.push({ line: l.line, reason });
    const priced = pricedByLine.get(l.line);

    if (l.extractionConfidence < cfg.min_extraction_confidence) {
      add(`extraction confidence ${l.extractionConfidence.toFixed(2)} (below ${cfg.min_extraction_confidence})`);
    }

    if (priced?.priceSource === "missing") {
      add(`part ${l.partNumber} not found in reporting database; cannot price`);
    } else if (priced) {
      if (rules.pricing.flag_expired_contract && priced.expiredContractValidTo) {
        add(`contract price expired ${priced.expiredContractValidTo}; list price used`);
      }
      if (cfg.flag_discontinued_product && priced.product?.status === "discontinued") {
        const repl = priced.product.replacedBy ? `; replaced by ${priced.product.replacedBy}` : "";
        add(`part ${l.partNumber} is discontinued${repl}`);
      }
    }

    if (stock.kind === "ok") {
      const reading = stock.readings.get(l.partNumber);
      if (!reading) {
        if (cfg.flag_not_found_in_stock_api) add(`part ${l.partNumber} not found in stock API`);
      } else {
        const total = Object.values(reading.warehouses).reduce((a, b) => a + b, 0);
        if (cfg.flag_out_of_stock_all_warehouses && total === 0) add("out of stock in all warehouses");
        const age = hoursBetween(reading.asOf, now);
        if (age > cfg.max_stock_age_hours) {
          add(`stock reading is ${age.toFixed(1)}h old (limit ${cfg.max_stock_age_hours}h); confirm stock`);
        }
      }
    }
  }

  if (stock.kind === "unavailable" && cfg.flag_stock_unavailable) {
    quoteFlags.push({ line: null, reason: `stock unavailable after ${stock.attempts} attempts (${stock.reason})` });
  }

  const exportAge = hoursBetween(exportMetadata.exportedAt, now);
  if (exportAge > cfg.max_reporting_export_age_hours) {
    quoteFlags.push({
      line: null,
      reason: `reporting data is ${exportAge.toFixed(1)}h old (limit ${cfg.max_reporting_export_age_hours}h); confirm prices`,
    });
  }

  return [...lineFlags, ...quoteFlags];
}
