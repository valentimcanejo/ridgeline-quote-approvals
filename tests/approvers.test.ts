import { beforeAll, describe, expect, it } from "vitest";
import { assignSpecialist, isOutOfOffice, requiredApprover, resolveAvailable, type ApproverDirectory } from "../src/domain/approvers.js";
import type { Approver, Role } from "../src/domain/types.js";
import type { CsvReportingRepository } from "../src/reporting/reportingRepo.js";
import { loadTestRules, TODAY } from "./helpers.js";
import { loadSampleRepo } from "./helpers.js";

const rules = loadTestRules();
const tierById = (id: string) => rules.approval_tiers.find((t) => t.id === id)!;

function approver(id: string, role: Role, backup: string | null, out?: [string, string], region = "ALL"): Approver {
  return {
    approverId: id,
    name: id,
    role,
    region,
    backupApproverId: backup,
    outOfOfficeFrom: out?.[0] ?? null,
    outOfOfficeTo: out?.[1] ?? null,
  };
}

function dir(list: Approver[]): ApproverDirectory {
  return { getApprover: (id) => list.find((a) => a.approverId === id), listApprovers: () => list };
}

const OUT_TODAY: [string, string] = ["2026-10-12", "2026-10-16"];

describe("backup approver (sample data)", () => {
  let repo: CsvReportingRepository;
  beforeAll(async () => {
    repo = await loadSampleRepo();
  });

  it("Central regional manager U02 is out today, so the quote goes to backup U04", () => {
    const central = repo.getCustomer("C1001")!;
    const req = requiredApprover(tierById("regional_manager"), central, repo);
    expect(req).toMatchObject({ approverId: "U02" });
    expect(resolveAvailable("U02", repo, TODAY, rules.backup)).toEqual({ kind: "assigned", approverId: "U04", chain: ["U02", "U04"] });
  });

  it("West regional manager U01 is in office and approves directly", () => {
    const west = repo.getCustomer("C1008")!;
    expect(requiredApprover(tierById("regional_manager"), west, repo)).toMatchObject({ approverId: "U01" });
    expect(resolveAvailable("U01", repo, TODAY, rules.backup)).toMatchObject({ kind: "assigned", approverId: "U01" });
  });

  it("VP tier resolves to U05 regardless of region", () => {
    expect(requiredApprover(tierById("vp_sales"), repo.getCustomer("C1005")!, repo)).toMatchObject({ approverId: "U05" });
  });

  it("specialist-only tier needs no approver", () => {
    expect(requiredApprover(tierById("specialist_only"), repo.getCustomer("C1002")!, repo)).toBeNull();
  });
});

describe("out of office", () => {
  const a = approver("A", "regional_manager", null, ["2026-10-12", "2026-10-16"]);
  it.each([
    ["2026-10-11", false],
    ["2026-10-12", true],
    ["2026-10-16", true],
    ["2026-10-17", false],
  ])("on %s -> %s (inclusive dates)", (day, expected) => {
    expect(isOutOfOffice(a, day)).toBe(expected);
  });
});

describe("backup chain", () => {
  it("follows the chain when the backup is also out", () => {
    const d = dir([
      approver("M", "regional_manager", "D", OUT_TODAY),
      approver("D", "sales_operations_director", "V", OUT_TODAY),
      approver("V", "vp_sales", null),
    ]);
    expect(resolveAvailable("M", d, TODAY, rules.backup)).toEqual({ kind: "assigned", approverId: "V", chain: ["M", "D", "V"] });
  });

  it("stops on a loop instead of spinning (S01 -> S02 -> S03 -> S01)", () => {
    const d = dir([
      approver("S01", "quote_specialist", "S02", OUT_TODAY),
      approver("S02", "quote_specialist", "S03", OUT_TODAY),
      approver("S03", "quote_specialist", "S01", OUT_TODAY),
    ]);
    const r = resolveAvailable("S01", d, TODAY, rules.backup);
    expect(r).toMatchObject({ kind: "unassigned", chain: ["S01", "S02", "S03"] });
  });

  it("is unassigned when the last approver is out with no backup (e.g. VP has none)", () => {
    const d = dir([approver("V", "vp_sales", null, OUT_TODAY)]);
    expect(resolveAvailable("V", d, TODAY, rules.backup)).toMatchObject({ kind: "unassigned", chain: ["V"] });
  });

  it("respects max_chain_depth", () => {
    const d = dir([
      approver("A", "regional_manager", "B", OUT_TODAY),
      approver("B", "regional_manager", "C", OUT_TODAY),
      approver("C", "regional_manager", null),
    ]);
    expect(resolveAvailable("A", d, TODAY, { ...rules.backup, max_chain_depth: 1 })).toMatchObject({ kind: "unassigned", chain: ["A", "B"] });
  });

  it("takes only one backup when follow_chain is false", () => {
    const d = dir([
      approver("A", "regional_manager", "B", OUT_TODAY),
      approver("B", "regional_manager", "C", OUT_TODAY),
      approver("C", "regional_manager", null),
    ]);
    expect(resolveAvailable("A", d, TODAY, { ...rules.backup, follow_chain: false })).toMatchObject({ kind: "unassigned" });
  });
});

describe("specialist assignment", () => {
  it("assigns the preparing specialist, or their backup when out", () => {
    const d = dir([approver("S01", "quote_specialist", "S02", OUT_TODAY), approver("S02", "quote_specialist", "S01")]);
    expect(assignSpecialist("S01", d, TODAY, rules.backup)).toMatchObject({ kind: "assigned", approverId: "S02" });
    expect(assignSpecialist("S02", d, TODAY, rules.backup)).toMatchObject({ kind: "assigned", approverId: "S02" });
  });
});
