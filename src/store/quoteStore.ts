// Quotes, approvals and the audit log, kept in one module so every state change, its approval row and
// its audit entry are written in the same transaction: there is never a state change without an audit row.
import type { DatabaseSync } from "node:sqlite";
import type { DraftQuote, ReviewFlag, RoutingStatus } from "../domain/types.js";
import type { ProcessedDraft } from "../service/processDrafts.js";

export type QuoteState = "pending_specialist" | "pending_approver" | "approved" | "rejected" | "duplicate";
export type Stage = "specialist" | "approver";
export type Decision = "approved" | "rejected";

export interface QuoteRecord {
  draftId: string;
  rfqId: string;
  customerId: string;
  routingStatus: RoutingStatus;
  state: QuoteState;
  specialistId: string | null;
  approverId: string | null;
  tierId: string | null;
  netTotal: number | null;
  effectiveDiscountPct: number | null;
  duplicateOf: string | null;
  flags: ReviewFlag[];
  detail: unknown;
  draftCreatedAt: string;
  ingestedAt: string;
  updatedAt: string;
  version: number;
}

export interface ApprovalRecord {
  stage: Stage;
  decision: Decision;
  actorId: string;
  comment: string | null;
  decidedAt: string;
}

export interface AuditEntry {
  id?: number;
  at: string;
  actorId: string;
  action: string;
  draftId: string | null;
  stateBefore: string | null;
  stateAfter: string | null;
  details: Record<string, unknown>;
}

export class ConflictError extends Error {}

type Row = Record<string, string | number | null>;

export class QuoteStore {
  constructor(private readonly db: DatabaseSync) {}

  /**
   * Saves routed drafts and audits the routing. Idempotent: a draft_id already stored is skipped,
   * so re-running ingestion (e.g. after a crash or a retried batch) never creates a second request.
   */
  ingest(processed: readonly ProcessedDraft[], actorId: string, at: Date): { ingested: string[]; skipped: string[] } {
    const ingested: string[] = [];
    const skipped: string[] = [];
    const ts = at.toISOString();
    // Originals before duplicates (foreign key duplicate_of).
    const ordered = [...processed].sort((a, b) => a.draft.createdAt.getTime() - b.draft.createdAt.getTime());

    for (const p of ordered) {
      this.tx(() => {
        if (this.get(p.draft.draftId)) {
          skipped.push(p.draft.draftId);
          return;
        }
        const r = p.result;
        const state: QuoteState = r.status === "duplicate" ? "duplicate" : "pending_specialist";
        const specialistId = p.detail.specialist?.kind === "assigned" ? p.detail.specialist.approverId : null;
        this.db
          .prepare(
            `INSERT INTO quotes (draft_id, rfq_id, customer_id, routing_status, state, specialist_id, approver_id, tier_id,
               net_total, effective_discount_pct, duplicate_of, flags_json, draft_json, detail_json,
               draft_created_at, ingested_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            r.draft_id,
            p.draft.rfqId,
            p.draft.customerId,
            r.status,
            state,
            specialistId,
            r.approver_id,
            p.detail.tierId,
            r.net_total,
            r.effective_discount_pct,
            r.duplicate_of,
            JSON.stringify(r.specialist_review_flags),
            JSON.stringify(p.draft),
            JSON.stringify(p.detail),
            p.draft.createdAt.toISOString(),
            ts,
            ts,
          );
        this.appendAudit({
          at: ts,
          actorId,
          action: state === "duplicate" ? "duplicate_detected" : "routed",
          draftId: r.draft_id,
          stateBefore: null,
          stateAfter: state,
          details:
            state === "duplicate"
              ? { duplicate_of: r.duplicate_of, rfq_id: p.draft.rfqId }
              : {
                  routing_status: r.status,
                  tier: p.detail.tierId,
                  specialist_id: specialistId,
                  approver_id: r.approver_id,
                  required_approver_id: p.detail.requiredApproverId,
                  approver_chain: p.detail.approverChain,
                  net_total: r.net_total,
                  effective_discount_pct: r.effective_discount_pct,
                  flags: r.specialist_review_flags,
                  stock: p.detail.stockStatus,
                },
        });
        ingested.push(r.draft_id);
      });
    }
    return { ingested, skipped };
  }

  get(draftId: string): QuoteRecord | undefined {
    const row = this.db.prepare("SELECT * FROM quotes WHERE draft_id = ?").get(draftId) as Row | undefined;
    return row ? toQuote(row) : undefined;
  }

  list(filter: { state?: QuoteState; assignedTo?: string } = {}): QuoteRecord[] {
    const rows = this.db.prepare("SELECT * FROM quotes ORDER BY draft_created_at").all() as Row[];
    return rows
      .map(toQuote)
      .filter((q) => !filter.state || q.state === filter.state)
      .filter(
        (q) =>
          !filter.assignedTo ||
          (q.state === "pending_specialist" && q.specialistId === filter.assignedTo) ||
          (q.state === "pending_approver" && q.approverId === filter.assignedTo),
      );
  }

  /** Non-duplicate drafts already stored, for duplicate detection across runs. */
  acceptedDrafts(): DraftQuote[] {
    const rows = this.db.prepare("SELECT draft_json FROM quotes WHERE state != 'duplicate'").all() as Row[];
    return rows.map((r) => {
      const d = JSON.parse(String(r.draft_json)) as DraftQuote & { createdAt: string };
      return { ...d, createdAt: new Date(d.createdAt) };
    });
  }

  approvals(draftId: string): ApprovalRecord[] {
    const rows = this.db.prepare("SELECT * FROM approvals WHERE draft_id = ? ORDER BY id").all(draftId) as Row[];
    return rows.map((r) => ({
      stage: r.stage as Stage,
      decision: r.decision as Decision,
      actorId: String(r.actor_id),
      comment: r.comment === null ? null : String(r.comment),
      decidedAt: String(r.decided_at),
    }));
  }

  audit(draftId?: string): AuditEntry[] {
    const rows = (
      draftId
        ? this.db.prepare("SELECT * FROM audit_log WHERE draft_id = ? ORDER BY id").all(draftId)
        : this.db.prepare("SELECT * FROM audit_log ORDER BY id").all()
    ) as Row[];
    return rows.map((r) => ({
      id: Number(r.id),
      at: String(r.at),
      actorId: String(r.actor_id),
      action: String(r.action),
      draftId: r.draft_id === null ? null : String(r.draft_id),
      stateBefore: r.state_before === null ? null : String(r.state_before),
      stateAfter: r.state_after === null ? null : String(r.state_after),
      details: JSON.parse(String(r.details_json)),
    }));
  }

  /**
   * Records a decision and moves the quote to its next state, atomically.
   * Optimistic concurrency: the update only applies if state and version are still what the caller
   * read, and approvals has UNIQUE(draft_id, stage). Either way a double approval raises ConflictError.
   */
  recordDecision(args: {
    draftId: string;
    expectedState: QuoteState;
    expectedVersion: number;
    nextState: QuoteState;
    stage: Stage;
    decision: Decision;
    actorId: string;
    comment: string | null;
    at: Date;
    details?: Record<string, unknown>;
  }): void {
    const ts = args.at.toISOString();
    this.tx(() => {
      const upd = this.db
        .prepare("UPDATE quotes SET state = ?, version = version + 1, updated_at = ? WHERE draft_id = ? AND state = ? AND version = ?")
        .run(args.nextState, ts, args.draftId, args.expectedState, args.expectedVersion);
      if (Number(upd.changes) !== 1) throw new ConflictError("quote changed since it was read; reload and retry");
      try {
        this.db
          .prepare("INSERT INTO approvals (draft_id, stage, decision, actor_id, comment, decided_at) VALUES (?,?,?,?,?,?)")
          .run(args.draftId, args.stage, args.decision, args.actorId, args.comment, ts);
      } catch (err) {
        if (String((err as Error).message).includes("UNIQUE")) throw new ConflictError(`${args.stage} decision already recorded`);
        throw err;
      }
      this.appendAudit({
        at: ts,
        actorId: args.actorId,
        action: `${args.stage}_${args.decision}`,
        draftId: args.draftId,
        stateBefore: args.expectedState,
        stateAfter: args.nextState,
        details: { comment: args.comment, ...args.details },
      });
    });
  }

  appendAudit(e: AuditEntry): void {
    this.db
      .prepare("INSERT INTO audit_log (at, actor_id, action, draft_id, state_before, state_after, details_json) VALUES (?,?,?,?,?,?,?)")
      .run(e.at, e.actorId, e.action, e.draftId, e.stateBefore, e.stateAfter, JSON.stringify(e.details));
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
}

function toQuote(r: Row): QuoteRecord {
  const str = (v: Row[string] | undefined) => (v == null ? null : String(v));
  const num = (v: Row[string] | undefined) => (v == null ? null : Number(v));
  return {
    draftId: String(r.draft_id),
    rfqId: String(r.rfq_id),
    customerId: String(r.customer_id),
    routingStatus: r.routing_status as RoutingStatus,
    state: r.state as QuoteState,
    specialistId: str(r.specialist_id),
    approverId: str(r.approver_id),
    tierId: str(r.tier_id),
    netTotal: num(r.net_total),
    effectiveDiscountPct: num(r.effective_discount_pct),
    duplicateOf: str(r.duplicate_of),
    flags: JSON.parse(String(r.flags_json)),
    detail: JSON.parse(String(r.detail_json)),
    draftCreatedAt: String(r.draft_created_at),
    ingestedAt: String(r.ingested_at),
    updatedAt: String(r.updated_at),
    version: Number(r.version),
  };
}
