import { describe, expect, it } from "vitest";
import { findDuplicateOf } from "../src/domain/duplicates.js";
import type { DraftQuote } from "../src/domain/types.js";
import { loadSampleDrafts, loadTestRules, sampleDraft } from "./helpers.js";

const cfg = loadTestRules().duplicates;
const original = sampleDraft("DQ-24102");
const hoursAfter = (d: DraftQuote, h: number) => new Date(d.createdAt.getTime() + h * 3_600_000);

describe("duplicate drafts", () => {
  it("DQ-24110 (same RFQ-1010, same lines, 74 min later) is a duplicate of DQ-24102", () => {
    expect(findDuplicateOf(sampleDraft("DQ-24110"), [original], cfg)).toBe("DQ-24102");
  });

  it("only DQ-24110 is a duplicate across the sample set", () => {
    const accepted: DraftQuote[] = [];
    const dups: Record<string, string> = {};
    for (const d of loadSampleDrafts()) {
      const of = findDuplicateOf(d, accepted, cfg);
      if (of) dups[d.draftId] = of;
      else accepted.push(d);
    }
    expect(dups).toEqual({ "DQ-24110": "DQ-24102" });
  });

  it("line order, line numbers and descriptions do not matter", () => {
    const reordered: DraftQuote = {
      ...original,
      draftId: "DQ-X",
      createdAt: hoursAfter(original, 1),
      lines: [...original.lines].reverse().map((l, i) => ({ ...l, line: i + 1, description: "edited", extractionConfidence: 0.5 })),
    };
    expect(findDuplicateOf(reordered, [original], cfg)).toBe("DQ-24102");
  });

  it("outside the 24h window is not a duplicate", () => {
    const late = { ...original, draftId: "DQ-X", createdAt: hoursAfter(original, 24.01) };
    expect(findDuplicateOf(late, [original], cfg)).toBeNull();
  });

  it("exactly 24h later is still a duplicate", () => {
    const edge = { ...original, draftId: "DQ-X", createdAt: hoursAfter(original, 24) };
    expect(findDuplicateOf(edge, [original], cfg)).toBe("DQ-24102");
  });

  it("same RFQ with a changed quantity is a revision, not a duplicate", () => {
    const revised: DraftQuote = {
      ...original,
      draftId: "DQ-X",
      createdAt: hoursAfter(original, 1),
      lines: original.lines.map((l, i) => (i === 0 ? { ...l, quantity: l.quantity + 1 } : l)),
    };
    expect(findDuplicateOf(revised, [original], cfg)).toBeNull();
  });

  it("same lines under a different RFQ is not a duplicate", () => {
    const other = { ...original, draftId: "DQ-X", rfqId: "RFQ-9999", createdAt: hoursAfter(original, 1) };
    expect(findDuplicateOf(other, [original], cfg)).toBeNull();
  });
});
