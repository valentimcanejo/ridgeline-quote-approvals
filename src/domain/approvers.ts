// Who approves: find the approver a tier requires, then apply out-of-office backups (policy rule 7).
//
// Decisions (confirmed):
// - Out-of-office dates are inclusive calendar dates in the policy timezone.
// - If the backup is also out, keep following the chain, up to max_chain_depth, guarding against loops
//   (the specialists' backups form a loop S01 -> S02 -> S03 -> S01).
// - If nobody in the chain is available, the quote is "unassigned": it is never auto-approved.
import type { ApprovalTier, Rules } from "../config/rules.js";
import type { ReportingRepository } from "../reporting/reportingRepo.js";
import type { Approver, Customer } from "./types.js";

export type ApproverDirectory = Pick<ReportingRepository, "getApprover" | "listApprovers">;

export function isOutOfOffice(a: Approver, today: string): boolean {
  if (!a.outOfOfficeFrom) return false;
  const to = a.outOfOfficeTo ?? a.outOfOfficeFrom;
  return a.outOfOfficeFrom <= today && today <= to;
}

/** The approver a tier asks for, before any backup. null when the tier needs no approver. */
export function requiredApprover(tier: ApprovalTier, customer: Customer, dir: ApproverDirectory): Approver | null | "not_found" {
  if (!tier.approver) return null;
  const { role, match_customer_region } = tier.approver;
  const candidates = dir
    .listApprovers()
    .filter((a) => a.role === role && (!match_customer_region || a.region === customer.region))
    .sort((a, b) => a.approverId.localeCompare(b.approverId));
  return candidates[0] ?? "not_found";
}

export type Resolution =
  | { kind: "assigned"; approverId: string; /** start -> ... -> assigned */ chain: string[] }
  | { kind: "unassigned"; chain: string[]; reason: string };

/** Walks the backup chain from `startId` until someone is in office today. */
export function resolveAvailable(startId: string, dir: ApproverDirectory, today: string, backup: Rules["backup"]): Resolution {
  const chain: string[] = [];
  const seen = new Set<string>();
  let currentId: string | null = startId;

  // Depth counts backups taken, so the start approver plus up to max_chain_depth backups.
  while (currentId) {
    if (seen.has(currentId)) return { kind: "unassigned", chain, reason: `backup chain loops back to ${currentId}` };
    seen.add(currentId);
    chain.push(currentId);

    const a = dir.getApprover(currentId);
    if (!a) return { kind: "unassigned", chain, reason: `approver ${currentId} not in approvers list` };
    if (!isOutOfOffice(a, today)) return { kind: "assigned", approverId: a.approverId, chain };

    const backupsTaken = chain.length - 1;
    if (!backup.follow_chain && backupsTaken >= 1) break;
    if (backupsTaken >= backup.max_chain_depth) {
      return { kind: "unassigned", chain, reason: `no available approver within ${backup.max_chain_depth} backups` };
    }
    currentId = a.backupApproverId;
  }
  return { kind: "unassigned", chain, reason: `${chain.at(-1)} is out of office and has no available backup` };
}

/** The specialist who gives final sign-off: the one who prepared the draft, or their backup if out. */
export function assignSpecialist(preparedBy: string, dir: ApproverDirectory, today: string, backup: Rules["backup"]): Resolution {
  const preparer = dir.getApprover(preparedBy);
  if (preparer?.role === "quote_specialist") return resolveAvailable(preparedBy, dir, today, backup);
  // Prepared by someone who is not a specialist: any available specialist (lowest id, deterministic).
  const available = dir
    .listApprovers()
    .filter((a) => a.role === "quote_specialist" && !isOutOfOffice(a, today))
    .sort((a, b) => a.approverId.localeCompare(b.approverId))[0];
  return available
    ? { kind: "assigned", approverId: available.approverId, chain: [available.approverId] }
    : { kind: "unassigned", chain: [], reason: "no quote specialist available" };
}
