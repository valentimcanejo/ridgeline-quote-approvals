import { describe, expect, it } from "vitest";
import { ConflictError } from "../src/store/quoteStore.js";
import { NOW, seededStore } from "./helpers.js";

describe("QuoteStore", () => {
  it("ingests all 10 drafts with the right initial state", async () => {
    const { store } = await seededStore();
    const states = Object.fromEntries(store.list().map((q) => [q.draftId, q.state]));
    expect(states["DQ-24110"]).toBe("duplicate");
    expect(Object.values(states).filter((s) => s === "pending_specialist")).toHaveLength(9);
    expect(store.get("DQ-24106")).toMatchObject({ specialistId: "S03", approverId: "U04", routingStatus: "approver_required" });
  });

  it("audits routing with who, what, when and the backup chain", async () => {
    const { store } = await seededStore();
    const [entry] = store.audit("DQ-24106");
    expect(entry).toMatchObject({
      actorId: "system:router",
      action: "routed",
      at: NOW.toISOString(),
      stateBefore: null,
      stateAfter: "pending_specialist",
    });
    expect(entry?.details).toMatchObject({ required_approver_id: "U02", approver_id: "U04", approver_chain: ["U02", "U04"] });
    expect(store.audit("DQ-24110")[0]).toMatchObject({ action: "duplicate_detected", details: { duplicate_of: "DQ-24102" } });
  });

  it("re-ingesting the same drafts is a no-op (no second approval request)", async () => {
    const { store, processed } = await seededStore();
    const before = store.audit().length;
    expect(store.ingest(processed, "system:router", NOW)).toEqual({ ingested: [], skipped: expect.arrayContaining(["DQ-24101"]) });
    expect(store.audit()).toHaveLength(before);
  });

  it("the audit log is append-only at the database level", async () => {
    const { store } = await seededStore();
    const db = (store as unknown as { db: import("node:sqlite").DatabaseSync }).db;
    expect(() => db.exec("UPDATE audit_log SET actor_id = 'someone-else'")).toThrow(/append-only/);
    expect(() => db.exec("DELETE FROM audit_log")).toThrow(/append-only/);
  });

  it("a stale version is rejected (lost update / double approval)", async () => {
    const { store } = await seededStore();
    const q = store.get("DQ-24101")!;
    const decision = {
      draftId: q.draftId,
      expectedState: q.state,
      expectedVersion: q.version,
      nextState: "approved" as const,
      stage: "specialist" as const,
      decision: "approved" as const,
      actorId: "S01",
      comment: null,
      at: NOW,
    };
    store.recordDecision(decision);
    // Second request that read the quote before the first one committed:
    expect(() => store.recordDecision(decision)).toThrow(ConflictError);
    expect(store.approvals("DQ-24101")).toHaveLength(1);
  });
});
