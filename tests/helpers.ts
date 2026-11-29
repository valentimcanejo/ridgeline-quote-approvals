import { readFileSync } from "node:fs";
import { parseRules, type Rules } from "../src/config/rules.js";
import { parseDraftFile } from "../src/domain/drafts.js";
import type { DraftQuote, StockLookup, StockReading } from "../src/domain/types.js";
import { CsvReportingRepository } from "../src/reporting/reportingRepo.js";
import { processDrafts } from "../src/service/processDrafts.js";
import type { StockProvider } from "../src/stock/stockClient.js";
import { openDb } from "../src/store/db.js";
import { QuoteStore } from "../src/store/quoteStore.js";

export const NOW = new Date("2026-10-12T09:30:00-05:00");
export const TODAY = "2026-10-12";

export function loadTestRules(): Rules {
  return parseRules(JSON.parse(readFileSync("config/approval_rules.json", "utf8")));
}

export function loadSampleDrafts(): DraftQuote[] {
  return parseDraftFile(JSON.parse(readFileSync("data-pack/draft_quotes.json", "utf8")));
}

export function sampleDraft(id: string): DraftQuote {
  const d = loadSampleDrafts().find((x) => x.draftId === id);
  if (!d) throw new Error(`no sample draft ${id}`);
  return d;
}

export function loadSampleRepo() {
  return CsvReportingRepository.load("data-pack/reporting_db");
}

/** Stock lookup built from the mock API's fixture file, as the API would return it. */
export function fixtureStock(): StockLookup {
  const raw = JSON.parse(readFileSync("data-pack/stock_fixture.json", "utf8")) as Record<
    string,
    { part_number: string; warehouses: Record<string, number>; as_of: string }
  >;
  const readings = new Map<string, StockReading>();
  for (const r of Object.values(raw)) {
    readings.set(r.part_number, { partNumber: r.part_number, warehouses: r.warehouses, asOf: new Date(r.as_of) });
  }
  return { kind: "ok", readings, notFound: new Set() };
}

/** Same answers as the mock stock API with failures turned off. */
export const fixtureProvider: StockProvider = {
  async lookup(parts) {
    const all = fixtureStock();
    if (all.kind !== "ok") return all;
    const readings = new Map([...all.readings].filter(([pn]) => parts.includes(pn)));
    return { kind: "ok", readings, notFound: new Set(parts.filter((p) => !readings.has(p))) };
  },
};

/** Sample drafts processed and ingested into an in-memory store, ready for review. */
export async function seededStore() {
  const repo = await loadSampleRepo();
  const processed = await processDrafts(loadSampleDrafts(), { rules: loadTestRules(), reporting: repo, stock: fixtureProvider, now: NOW });
  const store = new QuoteStore(openDb(":memory:"));
  store.ingest(processed, "system:router", NOW);
  return { repo, store, processed };
}

export function makeDraft(overrides: Partial<DraftQuote> = {}): DraftQuote {
  return {
    draftId: "DQ-T1",
    rfqId: "RFQ-T1",
    customerId: "C-T",
    createdAt: new Date("2026-10-12T08:00:00-05:00"),
    preparedBy: "S01",
    proposedDiscountPct: 0,
    note: null,
    lines: [{ line: 1, partNumber: "P1", description: "", quantity: 1, unit: "EA", extractionConfidence: 0.99 }],
    ...overrides,
  };
}
