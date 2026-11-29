// Review workflow: who may approve or reject a quote, and what happens next.
//
//   pending_specialist --specialist approves--> pending_approver (approver_required) | approved (specialist_only)
//   pending_approver   --routed approver approves--> approved
//   either pending state --reject--> rejected
//
// "approved" means cleared to send; sending is outside this service. No path reaches approved without
// a person: the specialist always signs off, and the routed approver too when one is required.
import type { ApproverDirectory } from "../domain/approvers.js";
import { ConflictError, type Decision, type QuoteRecord, type QuoteState, type QuoteStore, type Stage } from "../store/quoteStore.js";

export class ReviewError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422,
    message: string,
  ) {
    super(message);
  }
}

export interface DecideInput {
  draftId: string;
  actorId: string;
  decision: Decision;
  comment?: string | null;
  /** The specialist must explicitly acknowledge review flags before approving. */
  acknowledgeFlags?: boolean;
}

export class ReviewService {
  constructor(
    private readonly store: QuoteStore,
    private readonly directory: ApproverDirectory,
    private readonly clock: () => Date,
  ) {}

  decide(input: DecideInput): QuoteRecord {
    const quote = this.store.get(input.draftId);
    if (!quote) throw new ReviewError(404, `quote ${input.draftId} not found`);
    const actor = this.directory.getApprover(input.actorId);
    if (!actor) throw new ReviewError(401, `unknown user ${input.actorId}`);

    try {
      const stage = this.stageFor(quote);
      this.checkPermission(quote, stage, input.actorId, actor.role);
      const comment = input.comment?.trim() || null;
      if (input.decision === "rejected" && !comment) throw new ReviewError(400, "a reason (comment) is required to reject");
      if (input.decision === "approved" && stage === "specialist" && quote.flags.length > 0 && !input.acknowledgeFlags) {
        throw new ReviewError(422, `quote has ${quote.flags.length} review flag(s); set acknowledge_flags after resolving them`);
      }

      const nextState: QuoteState =
        input.decision === "rejected"
          ? "rejected"
          : stage === "specialist" && quote.routingStatus === "approver_required"
            ? "pending_approver"
            : "approved";

      this.store.recordDecision({
        draftId: quote.draftId,
        expectedState: quote.state,
        expectedVersion: quote.version,
        nextState,
        stage,
        decision: input.decision,
        actorId: input.actorId,
        comment,
        at: this.clock(),
        details: stage === "specialist" && quote.flags.length > 0 ? { acknowledged_flags: quote.flags } : {},
      });
      return this.store.get(quote.draftId)!;
    } catch (err) {
      const e = err instanceof ConflictError ? new ReviewError(409, err.message) : err;
      // Refused attempts are audited too (who tried what, and why it was refused).
      if (e instanceof ReviewError && (e.status === 403 || e.status === 409)) {
        this.store.appendAudit({
          at: this.clock().toISOString(),
          actorId: input.actorId,
          action: `${input.decision === "approved" ? "approve" : "reject"}_refused`,
          draftId: quote.draftId,
          stateBefore: quote.state,
          stateAfter: quote.state,
          details: { status: e.status, reason: e.message },
        });
      }
      throw e;
    }
  }

  private stageFor(q: QuoteRecord): Stage {
    if (q.state === "pending_specialist") return "specialist";
    if (q.state === "pending_approver") return "approver";
    throw new ReviewError(409, q.state === "duplicate" ? `quote is a duplicate of ${q.duplicateOf}; no approval request exists` : `quote is already ${q.state}`);
  }

  private checkPermission(q: QuoteRecord, stage: Stage, actorId: string, role: string): void {
    if (stage === "specialist") {
      if (role !== "quote_specialist") throw new ReviewError(403, "this quote is waiting for specialist review");
      if (actorId !== q.specialistId) throw new ReviewError(403, `assigned to specialist ${q.specialistId ?? "(none)"}`);
      return;
    }
    if (!q.approverId) throw new ReviewError(403, "no approver is assigned to this quote; it must be reassigned");
    if (actorId !== q.approverId) throw new ReviewError(403, `routed to approver ${q.approverId}`);
  }
}
