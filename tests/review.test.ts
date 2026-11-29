// Review API end to end (Fastify inject, in-memory store seeded with the sample run).
import type { FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/api/app.js";
import { ReviewService } from "../src/service/reviewService.js";
import type { QuoteStore } from "../src/store/quoteStore.js";
import { seededStore } from "./helpers.js";

const DECIDED_AT = new Date("2026-10-12T10:00:00-05:00");
let app: FastifyInstance;
let store: QuoteStore;

beforeEach(async () => {
  const seeded = await seededStore();
  store = seeded.store;
  app = buildApp({ store, review: new ReviewService(store, seeded.repo, () => DECIDED_AT), directory: seeded.repo });
});

const as = (user: string | null) => (user ? { "x-user-id": user } : {});
const approve = (id: string, user: string, body: object = {}) =>
  app.inject({ method: "POST", url: `/quotes/${id}/approve`, headers: as(user), payload: body });
const reject = (id: string, user: string, body: object) => app.inject({ method: "POST", url: `/quotes/${id}/reject`, headers: as(user), payload: body });
const state = (id: string) => store.get(id)!.state;

describe("authentication", () => {
  it("rejects requests without a user id", async () => {
    expect((await app.inject({ method: "GET", url: "/quotes" })).statusCode).toBe(401);
  });

  it("rejects unknown users", async () => {
    expect((await app.inject({ method: "GET", url: "/quotes", headers: as("X99") })).statusCode).toBe(401);
  });

  it("health needs no auth", async () => {
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
  });
});

describe("listing", () => {
  it("lists all quotes and filters by state", async () => {
    const all = (await app.inject({ method: "GET", url: "/quotes", headers: as("S01") })).json();
    expect(all.quotes).toHaveLength(10);
    const dups = (await app.inject({ method: "GET", url: "/quotes?state=duplicate", headers: as("S01") })).json();
    expect(dups.quotes.map((q: { draft_id: string }) => q.draft_id)).toEqual(["DQ-24110"]);
  });

  it("mine=true shows what is waiting for the caller", async () => {
    await approve("DQ-24102", "S02");
    const mine = (await app.inject({ method: "GET", url: "/quotes?mine=true", headers: as("U01") })).json();
    expect(mine.quotes.map((q: { draft_id: string }) => q.draft_id)).toEqual(["DQ-24102"]);
  });
});

describe("specialist-only quote (DQ-24101)", () => {
  it("is approved by the assigned specialist alone", async () => {
    const res = await approve("DQ-24101", "S01");
    expect(res.statusCode).toBe(200);
    expect(res.json().quote.state).toBe("approved");
  });

  it("cannot be approved by another specialist", async () => {
    expect((await approve("DQ-24101", "S02")).statusCode).toBe(403);
    expect(state("DQ-24101")).toBe("pending_specialist");
  });

  it("cannot be approved by a manager instead of the specialist", async () => {
    expect((await approve("DQ-24101", "U05")).statusCode).toBe(403);
  });
});

describe("quote that needs a regional manager (DQ-24102, West -> U01)", () => {
  it("goes specialist first, then the routed manager", async () => {
    expect((await approve("DQ-24102", "U01")).statusCode).toBe(403); // manager cannot skip the specialist
    expect((await approve("DQ-24102", "S02")).json().quote.state).toBe("pending_approver");
    expect((await approve("DQ-24102", "U03")).statusCode).toBe(403); // wrong region's manager
    expect((await approve("DQ-24102", "U01")).json().quote.state).toBe("approved");
  });

  it("a second approval is a conflict and changes nothing", async () => {
    await approve("DQ-24102", "S02");
    await approve("DQ-24102", "U01");
    expect((await approve("DQ-24102", "U01")).statusCode).toBe(409);
    expect(store.approvals("DQ-24102")).toHaveLength(2);
  });
});

describe("backup approver (DQ-24106, U02 out -> U04)", () => {
  it("only the backup can approve", async () => {
    await approve("DQ-24106", "S03");
    expect((await approve("DQ-24106", "U02")).statusCode).toBe(403);
    expect((await approve("DQ-24106", "U04")).json().quote.state).toBe("approved");
  });
});

describe("review flags (DQ-24105, low-confidence line 3)", () => {
  it("the specialist must acknowledge flags before approving", async () => {
    const res = await approve("DQ-24105", "S02");
    expect(res.statusCode).toBe(422);
    expect((await approve("DQ-24105", "S02", { acknowledge_flags: true })).json().quote.state).toBe("approved");
    expect(store.audit("DQ-24105").at(-1)?.details).toMatchObject({ acknowledged_flags: [{ line: 3 }] });
  });
});

describe("rejection", () => {
  it("requires a reason", async () => {
    expect((await reject("DQ-24104", "S03", { comment: "" })).statusCode).toBe(400);
  });

  it("is final", async () => {
    expect((await reject("DQ-24104", "S03", { comment: "30% not justified" })).json().quote.state).toBe("rejected");
    expect((await approve("DQ-24104", "U05")).statusCode).toBe(409);
  });
});

describe("duplicates and edits", () => {
  it("a duplicate has no approval request", async () => {
    expect((await approve("DQ-24110", "S02")).statusCode).toBe(409);
  });

  it("editing is a documented stub", async () => {
    const res = await app.inject({ method: "PATCH", url: "/quotes/DQ-24101", headers: as("S01"), payload: {} });
    expect(res.statusCode).toBe(501);
    expect(res.json().message).toMatch(/re-run pricing/);
  });
});

describe("audit trail", () => {
  it("records every action with who, what, when and state before/after, including refused attempts", async () => {
    await approve("DQ-24102", "U01"); // refused: specialist first
    await approve("DQ-24102", "S02");
    await approve("DQ-24102", "U01", { comment: "ok for West key account" });
    const res = await app.inject({ method: "GET", url: "/quotes/DQ-24102", headers: as("U01") });
    const trail = res.json().audit.map((a: Record<string, unknown>) => [a.actorId, a.action, a.stateBefore, a.stateAfter]);
    expect(trail).toEqual([
      ["system:router", "routed", null, "pending_specialist"],
      ["U01", "approve_refused", "pending_specialist", "pending_specialist"],
      ["S02", "specialist_approved", "pending_specialist", "pending_approver"],
      ["U01", "approver_approved", "pending_approver", "approved"],
    ]);
    expect(res.json().audit.at(-1)).toMatchObject({ at: DECIDED_AT.toISOString(), details: { comment: "ok for West key account" } });
  });
});
