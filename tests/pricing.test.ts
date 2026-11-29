import { beforeAll, describe, expect, it } from "vitest";
import { priceDraft, type PricingData } from "../src/domain/pricing.js";
import type { ContractPrice, Product } from "../src/domain/types.js";
import type { CsvReportingRepository } from "../src/reporting/reportingRepo.js";
import { loadSampleRepo, makeDraft, sampleDraft, TODAY } from "./helpers.js";

function product(partNumber: string, listPrice: number): Product {
  return { partNumber, description: "", category: "", unit: "EA", listPrice, status: "active", replacedBy: null, primaryWarehouse: "DAL" };
}

function fakeData(products: Product[], contracts: ContractPrice[] = []): PricingData {
  return {
    getProduct: (pn) => products.find((p) => p.partNumber === pn),
    getContractPrices: (c, pn) => contracts.filter((x) => x.customerId === c && x.partNumber === pn),
  };
}

const contract = (contractPrice: number, validFrom: string, validTo: string): ContractPrice => ({
  customerId: "C-T",
  partNumber: "P1",
  contractPrice,
  validFrom,
  validTo,
});

describe("priceDraft", () => {
  it("uses list price when there is no contract", () => {
    const r = priceDraft(makeDraft({ proposedDiscountPct: 10 }), fakeData([product("P1", 100)]), TODAY);
    expect(r.lines[0]?.priceSource).toBe("list");
    expect(r.netTotal).toBe(90);
    expect(r.effectiveDiscountPct).toBeCloseTo(10, 10);
  });

  it("uses a contract valid today and counts its savings in the effective discount", () => {
    const data = fakeData([product("P1", 100)], [contract(80, "2026-01-01", "2026-12-31")]);
    const r = priceDraft(makeDraft({ proposedDiscountPct: 10 }), data, TODAY);
    expect(r.lines[0]?.priceSource).toBe("contract");
    expect(r.netTotal).toBe(72); // 80 * 0.9
    expect(r.effectiveDiscountPct).toBeCloseTo(28, 10); // 1 - 72/100
  });

  it("treats validity dates as inclusive", () => {
    const data = fakeData([product("P1", 100)], [contract(80, TODAY, TODAY)]);
    expect(priceDraft(makeDraft(), data, TODAY).lines[0]?.priceSource).toBe("contract");
  });

  it("falls back to list price and records an expired contract", () => {
    const data = fakeData([product("P1", 100)], [contract(80, "2025-01-01", "2025-12-31")]);
    const line = priceDraft(makeDraft(), data, TODAY).lines[0];
    expect(line?.priceSource).toBe("list");
    expect(line?.expiredContractValidTo).toBe("2025-12-31");
  });

  it("does not treat a future contract as expired", () => {
    const data = fakeData([product("P1", 100)], [contract(80, "2027-01-01", "2027-12-31")]);
    const line = priceDraft(makeDraft(), data, TODAY).lines[0];
    expect(line?.priceSource).toBe("list");
    expect(line?.expiredContractValidTo).toBeNull();
  });

  it("excludes unknown parts from totals and marks them missing", () => {
    const draft = makeDraft({
      lines: [
        { line: 1, partNumber: "P1", description: "", quantity: 2, unit: "EA", extractionConfidence: 0.99 },
        { line: 2, partNumber: "NOPE", description: "", quantity: 5, unit: "EA", extractionConfidence: 0.99 },
      ],
    });
    const r = priceDraft(draft, fakeData([product("P1", 10)]), TODAY);
    expect(r.lines[1]?.priceSource).toBe("missing");
    expect(r.listTotal).toBe(20);
  });

  it("computes an exact 15% without float drift (would otherwise cross the threshold)", () => {
    const r = priceDraft(makeDraft({ proposedDiscountPct: 15 }), fakeData([product("P1", 100)]), TODAY);
    expect(r.effectiveDiscountPct).toBe(15);
  });

  it("rounds the net total once, half up, in cents", () => {
    // 3 x 0.35 = 1.05; 5% off = 0.9975 -> 1.00
    const r = priceDraft(
      makeDraft({ proposedDiscountPct: 5, lines: [{ line: 1, partNumber: "P1", description: "", quantity: 3, unit: "EA", extractionConfidence: 1 }] }),
      fakeData([product("P1", 0.35)]),
      TODAY,
    );
    expect(r.netTotal).toBe(1);
  });
});

describe("priceDraft on sample data", () => {
  let repo: CsvReportingRepository;
  beforeAll(async () => {
    repo = await loadSampleRepo();
  });

  it("DQ-24103: 22% proposed becomes 26.22% effective because of contract prices", () => {
    const r = priceDraft(sampleDraft("DQ-24103"), repo, TODAY);
    expect(r.netTotal).toBe(728.8);
    expect(r.effectiveDiscountPct).toBeCloseTo(26.22, 2);
  });

  it("DQ-24107: expired contract on line 1, 12% proposed becomes 15.38% effective", () => {
    const r = priceDraft(sampleDraft("DQ-24107"), repo, TODAY);
    expect(r.lines[0]?.expiredContractValidTo).toBe("2025-12-31");
    expect(r.netTotal).toBe(456.54);
    expect(r.effectiveDiscountPct).toBeCloseTo(15.38, 2);
  });

  it("DQ-24106: list prices only, net over $25,000", () => {
    const r = priceDraft(sampleDraft("DQ-24106"), repo, TODAY);
    expect(r.netTotal).toBe(47652);
    expect(r.effectiveDiscountPct).toBeCloseTo(5, 10);
  });
});
