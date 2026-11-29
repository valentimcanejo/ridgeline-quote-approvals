// Shared domain types. Plain data, no behaviour.

// ---- Reporting database (read-only nightly export from SAP) ----

export type Role =
  | "quote_specialist"
  | "regional_manager"
  | "sales_operations_director"
  | "vp_sales";

export interface Product {
  partNumber: string;
  description: string;
  category: string;
  unit: string;
  listPrice: number;
  status: "active" | "discontinued";
  replacedBy: string | null;
  primaryWarehouse: string;
}

export interface Customer {
  customerId: string;
  name: string;
  region: string;
  pricingTier: string;
}

export interface ContractPrice {
  customerId: string;
  partNumber: string;
  contractPrice: number;
  /** Calendar dates, YYYY-MM-DD, inclusive. */
  validFrom: string;
  validTo: string;
}

export interface Approver {
  approverId: string;
  name: string;
  role: Role;
  /** A region name, or "ALL". */
  region: string;
  backupApproverId: string | null;
  /** Calendar dates, YYYY-MM-DD, inclusive. Both null when in office. */
  outOfOfficeFrom: string | null;
  outOfOfficeTo: string | null;
}

export interface ExportMetadata {
  source: string;
  exportedAt: Date;
  tables: string[];
}

// ---- Draft quotes (from the extraction team) ----

export interface DraftLine {
  line: number;
  partNumber: string;
  description: string;
  quantity: number;
  unit: string;
  extractionConfidence: number;
}

export interface DraftQuote {
  draftId: string;
  rfqId: string;
  customerId: string;
  createdAt: Date;
  preparedBy: string;
  proposedDiscountPct: number;
  lines: DraftLine[];
  note: string | null;
}

// ---- Stock API ----

export interface StockReading {
  partNumber: string;
  warehouses: Record<string, number>;
  asOf: Date;
}

export type StockLookup =
  | { kind: "ok"; readings: Map<string, StockReading>; notFound: Set<string> }
  | { kind: "unavailable"; reason: string; attempts: number };

// ---- Routing output (shape of outputs/routing_results.json) ----

export interface ReviewFlag {
  /** Line number, or null for the whole quote. */
  line: number | null;
  reason: string;
}

export type RoutingStatus = "specialist_only" | "approver_required" | "duplicate";

export interface RoutingResult {
  draft_id: string;
  status: RoutingStatus;
  net_total: number | null;
  effective_discount_pct: number | null;
  approver_id: string | null;
  specialist_review_flags: ReviewFlag[];
  duplicate_of: string | null;
}
