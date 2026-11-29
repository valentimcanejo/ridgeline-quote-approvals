// Golden test: the full sample run, with stock served from the mock API's fixture.
import { beforeAll, describe, expect, it } from "vitest";
import { processDrafts, type ProcessedDraft } from "../src/service/processDrafts.js";
import type { StockProvider } from "../src/stock/stockClient.js";
import type { StockLookup } from "../src/domain/types.js";
import { fixtureStock, loadSampleDrafts, loadSampleRepo, loadTestRules, NOW } from "./helpers.js";

/** Same answer as the mock API with failures turned off. */
const fixtureProvider: StockProvider = {
  async lookup(parts) {
    const all = fixtureStock();
    if (all.kind !== "ok") return all;
    const readings = new Map([...all.readings].filter(([pn]) => parts.includes(pn)));
    return { kind: "ok", readings, notFound: new Set(parts.filter((p) => !readings.has(p))) };
  },
};

const down: StockProvider = { lookup: async (): Promise<StockLookup> => ({ kind: "unavailable", reason: "HTTP 503", attempts: 4 }) };

async function run(stock: StockProvider): Promise<ProcessedDraft[]> {
  return processDrafts(loadSampleDrafts(), { rules: loadTestRules(), reporting: await loadSampleRepo(), stock, now: NOW });
}

describe("sample run", () => {
  let out: ProcessedDraft[];
  beforeAll(async () => {
    out = await run(fixtureProvider);
  });

  it("returns all 10 drafts in input order", () => {
    expect(out.map((p) => p.result.draft_id)).toEqual(loadSampleDrafts().map((d) => d.draftId));
  });

  it.each([
    // draft, status, net, discount, approver, flagged lines
    ["DQ-24101", "specialist_only", 435.23, 8, null, []],
    ["DQ-24102", "approver_required", 132.46, 18, "U01", []],
    ["DQ-24103", "approver_required", 728.8, 26.22, "U05", [3]],
    ["DQ-24104", "approver_required", 2191, 30, "U05", [1]],
    ["DQ-24105", "specialist_only", 471.2, 5, null, [3]],
    ["DQ-24106", "approver_required", 47652, 5, "U04", []],
    ["DQ-24107", "approver_required", 456.54, 15.38, "U01", [1]],
    ["DQ-24108", "specialist_only", 1517.4, 10, null, [1]],
    ["DQ-24109", "approver_required", 1409.86, 18.36, "U04", [3, 6]],
    ["DQ-24110", "duplicate", null, null, null, []],
  ] as const)("%s -> %s", (id, status, net, disc, approver, lines) => {
    const r = out.find((p) => p.result.draft_id === id)!.result;
    expect(r.status).toBe(status);
    expect(r.net_total).toBe(net);
    expect(r.effective_discount_pct).toBe(disc);
    expect(r.approver_id).toBe(approver);
    expect(r.specialist_review_flags.map((f) => f.line)).toEqual(lines);
    expect(r.duplicate_of).toBe(id === "DQ-24110" ? "DQ-24102" : null);
  });

  it("backup is visible in the detail: U02 out -> U04", () => {
    expect(out.find((p) => p.result.draft_id === "DQ-24106")!.detail.approverChain).toEqual(["U02", "U04"]);
  });

  it("stock API down: every quote is still routed, with a quote-level flag", async () => {
    const downOut = await run(down);
    for (const { result: r } of downOut) {
      if (r.status === "duplicate") continue;
      expect(r.specialist_review_flags).toContainEqual({ line: null, reason: "stock unavailable after 4 attempts (HTTP 503)" });
    }
    // Routing does not depend on stock: same approvers as with stock available.
    expect(downOut.map((p) => p.result.approver_id)).toEqual(out.map((p) => p.result.approver_id));
  });
});
