// Duplicate detection (policy rule 11): same rfq_id and same lines as a draft received in the last 24h.
//
// Decisions (confirmed):
// - "Same lines" = same multiset of (part_number, quantity, unit); line numbers, descriptions and
//   extraction confidence are ignored, and line order does not matter (configurable).
// - The window is measured from the original's created_at.
// - A resubmission with different lines is a revision, not a duplicate.
import type { Rules } from "../config/rules.js";
import type { DraftLine, DraftQuote } from "./types.js";

const LINE_FIELDS = {
  part_number: (l: DraftLine) => l.partNumber,
  quantity: (l: DraftLine) => String(l.quantity),
  unit: (l: DraftLine) => l.unit,
} as const;

const KEY_FIELDS = {
  rfq_id: (d: DraftQuote) => d.rfqId,
  customer_id: (d: DraftQuote) => d.customerId,
} as const;

export function lineSignature(draft: DraftQuote, cfg: Rules["duplicates"]): string {
  const keys = draft.lines.map((l) => cfg.line_match_fields.map((f) => LINE_FIELDS[f](l)).join("|"));
  if (!cfg.line_order_matters) keys.sort();
  return JSON.stringify(keys);
}

/**
 * Returns the draft_id of the original if `draft` duplicates one of `originals`, else null.
 * `originals` should be drafts already accepted as non-duplicates, so a chain of resubmissions
 * always points at the first draft rather than at another duplicate.
 */
export function findDuplicateOf(draft: DraftQuote, originals: readonly DraftQuote[], cfg: Rules["duplicates"]): string | null {
  const windowMs = cfg.window_hours * 3_600_000;
  const sig = lineSignature(draft, cfg);
  const match = originals
    .filter((o) => o.draftId !== draft.draftId)
    .filter((o) => cfg.match_on.every((f) => KEY_FIELDS[f](o) === KEY_FIELDS[f](draft)))
    .filter((o) => {
      const age = draft.createdAt.getTime() - o.createdAt.getTime();
      return age >= 0 && age <= windowMs;
    })
    .filter((o) => lineSignature(o, cfg) === sig)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
  return match?.draftId ?? null;
}
