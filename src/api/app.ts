// Review API. No UI: specialists and managers list quotes and approve or reject them.
//
// Auth (stub): the caller is identified by the x-user-id header and looked up in approvers.csv.
// Production: SSO (OIDC/SAML via Ridgeline's IdP) issuing a signed token; the user id and role come
// from verified claims, never from a header the client can set.
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import type { ApproverDirectory } from "../domain/approvers.js";
import type { Approver } from "../domain/types.js";
import { ReviewError, type ReviewService } from "../service/reviewService.js";
import type { QuoteRecord, QuoteState, QuoteStore } from "../store/quoteStore.js";

declare module "fastify" {
  interface FastifyRequest {
    user?: Approver;
  }
}

export interface AppDeps {
  store: QuoteStore;
  review: ReviewService;
  directory: ApproverDirectory;
  logger?: boolean;
}

const ListQuery = z.object({
  state: z.enum(["pending_specialist", "pending_approver", "approved", "rejected", "duplicate"]).optional(),
  mine: z.enum(["true", "false"]).optional(),
});
const ApproveBody = z.object({ comment: z.string().max(2000).optional(), acknowledge_flags: z.boolean().optional() }).strict();
const RejectBody = z.object({ comment: z.string().min(1).max(2000) }).strict();

export function buildApp({ store, review, directory, logger = false }: AppDeps): FastifyInstance {
  const app = Fastify({ logger });

  app.get("/health", async () => ({ status: "ok" }));

  app.register(async (api) => {
    api.addHook("onRequest", async (req, reply) => {
      const id = req.headers["x-user-id"];
      const user = typeof id === "string" ? directory.getApprover(id.trim()) : undefined;
      if (!user) return reply.code(401).send({ error: "unauthorized", message: "send a known user id in the x-user-id header" });
      req.user = user;
    });

    api.get("/quotes", async (req, reply) => {
      const q = ListQuery.safeParse(req.query);
      if (!q.success) return badRequest(reply, q.error);
      const filter: { state?: QuoteState; assignedTo?: string } = {};
      if (q.data.state) filter.state = q.data.state;
      if (q.data.mine === "true") filter.assignedTo = req.user!.approverId;
      return { quotes: store.list(filter).map(summary) };
    });

    api.get("/quotes/:id", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const quote = store.get(req.params.id);
      if (!quote) return reply.code(404).send({ error: "not_found" });
      return { quote: { ...summary(quote), detail: quote.detail }, approvals: store.approvals(quote.draftId), audit: store.audit(quote.draftId) };
    });

    api.post("/quotes/:id/approve", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const body = ApproveBody.safeParse(req.body ?? {});
      if (!body.success) return badRequest(reply, body.error);
      return decide(reply, () =>
        review.decide({
          draftId: req.params.id,
          actorId: req.user!.approverId,
          decision: "approved",
          comment: body.data.comment ?? null,
          acknowledgeFlags: body.data.acknowledge_flags ?? false,
        }),
      );
    });

    api.post("/quotes/:id/reject", async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
      const body = RejectBody.safeParse(req.body ?? {});
      if (!body.success) return badRequest(reply, body.error);
      return decide(reply, () =>
        review.decide({ draftId: req.params.id, actorId: req.user!.approverId, decision: "rejected", comment: body.data.comment }),
      );
    });

    // Stub: editing a quote.
    api.patch("/quotes/:id", async (_req, reply) =>
      reply.code(501).send({
        error: "not_implemented",
        message:
          "Editing is stubbed. An edit would: (1) store a new revision of the draft lines/discount with before/after values in the audit log; " +
          "(2) re-run pricing, stock, flags and routing on the revision; (3) void any approvals already given and reset the quote to " +
          "pending_specialist, since a changed price or discount can change the required approver.",
      }),
    );

    api.get("/audit", async (req: FastifyRequest<{ Querystring: { draft_id?: string } }>) => ({ audit: store.audit(req.query.draft_id) }));
  });

  return app;
}

function decide(reply: FastifyReply, fn: () => QuoteRecord) {
  try {
    return { quote: summary(fn()) };
  } catch (err) {
    if (err instanceof ReviewError) return reply.code(err.status).send({ error: errorName(err.status), message: err.message });
    throw err;
  }
}

function summary(q: QuoteRecord) {
  return {
    draft_id: q.draftId,
    rfq_id: q.rfqId,
    customer_id: q.customerId,
    state: q.state,
    routing_status: q.routingStatus,
    specialist_id: q.specialistId,
    approver_id: q.approverId,
    net_total: q.netTotal,
    effective_discount_pct: q.effectiveDiscountPct,
    specialist_review_flags: q.flags,
    duplicate_of: q.duplicateOf,
    version: q.version,
    updated_at: q.updatedAt,
  };
}

function badRequest(reply: FastifyReply, error: z.ZodError) {
  return reply.code(400).send({ error: "bad_request", message: z.prettifyError(error) });
}

function errorName(status: number): string {
  return ({ 400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 409: "conflict", 422: "flags_not_acknowledged" } as Record<number, string>)[status] ?? "error";
}
