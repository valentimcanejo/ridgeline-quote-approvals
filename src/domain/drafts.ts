// Parses draft quotes from the extraction team. Input is untrusted: validate before pricing.
import { z } from "zod";
import type { DraftQuote } from "./types.js";

const DraftLineSchema = z.object({
  line: z.number().int().positive(),
  part_number: z.string().min(1),
  description: z.string(),
  quantity: z.number().int().positive(),
  unit: z.string().min(1),
  extraction_confidence: z.number().min(0).max(1),
});

const DraftSchema = z
  .object({
    draft_id: z.string().min(1),
    rfq_id: z.string().min(1),
    customer_id: z.string().min(1),
    created_at: z.iso.datetime({ offset: true }),
    prepared_by: z.string().min(1),
    proposed_discount_pct: z.number().min(0).max(100),
    lines: z.array(DraftLineSchema).min(1),
    note: z.string().optional(),
  })
  .transform(
    (d): DraftQuote => ({
      draftId: d.draft_id,
      rfqId: d.rfq_id,
      customerId: d.customer_id,
      createdAt: new Date(d.created_at),
      preparedBy: d.prepared_by,
      proposedDiscountPct: d.proposed_discount_pct,
      note: d.note ?? null,
      lines: d.lines.map((l) => ({
        line: l.line,
        partNumber: l.part_number,
        description: l.description,
        quantity: l.quantity,
        unit: l.unit,
        extractionConfidence: l.extraction_confidence,
      })),
    }),
  );

export const DraftFileSchema = z.object({ drafts: z.array(DraftSchema) });

export function parseDraftFile(raw: unknown): DraftQuote[] {
  const res = DraftFileSchema.safeParse(raw);
  if (!res.success) throw new Error(`Invalid draft quotes:\n${z.prettifyError(res.error)}`);
  return res.data.drafts;
}
