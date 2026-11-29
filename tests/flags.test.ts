import { beforeAll, describe, expect, it } from "vitest";
import { reviewFlags } from "../src/domain/flags.js";
import { priceDraft } from "../src/domain/pricing.js";
import type { ExportMetadata, StockLookup } from "../src/domain/types.js";
import type { CsvReportingRepository } from "../src/reporting/reportingRepo.js";
import { fixtureStock, loadSampleRepo, loadTestRules, NOW, sampleDraft, TODAY } from "./helpers.js";

const rules = loadTestRules();
let repo: CsvReportingRepository;
beforeAll(async () => {
  repo = await loadSampleRepo();
});

function flagsFor(id: string, stock: StockLookup = fixtureStock(), exportMetadata?: ExportMetadata) {
  const draft = sampleDraft(id);
  const pricing = priceDraft(draft, repo, TODAY);
  return reviewFlags({ draft, pricing, stock, exportMetadata: exportMetadata ?? repo.getExportMetadata(), rules, now: NOW });
}

describe("reviewFlags on sample drafts", () => {
  it("clean draft has no flags (DQ-24101)", () => {
    expect(flagsFor("DQ-24101")).toEqual([]);
  });

  it("low extraction confidence (DQ-24105 line 3, 0.62)", () => {
    expect(flagsFor("DQ-24105")).toEqual([{ line: 3, reason: expect.stringContaining("extraction confidence 0.62") }]);
  });

  it("0.88 is above the 0.85 threshold and is not flagged (DQ-24103 line 4)", () => {
    expect(flagsFor("DQ-24103").some((f) => f.line === 4)).toBe(false);
  });

  it("part not found in stock API (DQ-24103 line 3)", () => {
    expect(flagsFor("DQ-24103")).toEqual([{ line: 3, reason: expect.stringContaining("not found in stock API") }]);
  });

  it("stale stock reading older than 24h (DQ-24104 line 1)", () => {
    expect(flagsFor("DQ-24104")).toEqual([{ line: 1, reason: expect.stringContaining("49.5h old") }]);
  });

  it("expired contract (DQ-24107 line 1)", () => {
    expect(flagsFor("DQ-24107")).toEqual([{ line: 1, reason: expect.stringContaining("contract price expired 2025-12-31") }]);
  });

  it("out of stock in all warehouses (DQ-24108 line 1)", () => {
    expect(flagsFor("DQ-24108")).toEqual([{ line: 1, reason: "out of stock in all warehouses" }]);
  });

  it("multiple flags in line order (DQ-24109 lines 3 and 6)", () => {
    expect(flagsFor("DQ-24109").map((f) => f.line)).toEqual([3, 6]);
  });
});

describe("reviewFlags on unavailable or stale data", () => {
  it("stock API unavailable after retries gives one quote-level flag, no line stock flags", () => {
    const flags = flagsFor("DQ-24108", { kind: "unavailable", reason: "HTTP 503", attempts: 4 });
    expect(flags).toEqual([{ line: null, reason: "stock unavailable after 4 attempts (HTTP 503)" }]);
  });

  it("reporting export older than 36h gives a quote-level flag", () => {
    const old: ExportMetadata = { source: "test", tables: [], exportedAt: new Date("2026-10-10T02:00:00-05:00") };
    expect(flagsFor("DQ-24101", fixtureStock(), old)).toEqual([{ line: null, reason: expect.stringContaining("55.5h old") }]);
  });

  it("the sample export (31.5h old) is within the 36h limit", () => {
    expect(flagsFor("DQ-24101").some((f) => f.line === null)).toBe(false);
  });
});
