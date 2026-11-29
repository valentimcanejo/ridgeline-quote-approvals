// Read-only access to the nightly reporting export.
// The interface exposes no write methods, and the CSV implementation only ever calls readFile:
// the service cannot modify reporting data or SAP through this module.
// Production: same interface over a read-only DB user / replica connection.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import { z } from "zod";
import type { Approver, ContractPrice, Customer, ExportMetadata, Product } from "../domain/types.js";

export interface ReportingRepository {
  getProduct(partNumber: string): Product | undefined;
  getCustomer(customerId: string): Customer | undefined;
  /** All contract rows for a customer/part, valid or not. Validity is a pricing decision. */
  getContractPrices(customerId: string, partNumber: string): readonly ContractPrice[];
  getApprover(approverId: string): Approver | undefined;
  listApprovers(): readonly Approver[];
  getExportMetadata(): ExportMetadata;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");
const blankToNull = (s: string) => (s.trim() === "" ? null : s.trim());
const optionalDate = z.string().transform(blankToNull).pipe(isoDate.nullable());
const money = z.string().transform(Number).pipe(z.number().nonnegative());

const ProductRow = z
  .object({
    part_number: z.string().min(1),
    description: z.string(),
    category: z.string(),
    unit: z.string().min(1),
    list_price: money,
    status: z.enum(["active", "discontinued"]),
    replaced_by: z.string().transform(blankToNull),
    primary_warehouse: z.string(),
  })
  .transform((r): Product => ({
    partNumber: r.part_number,
    description: r.description,
    category: r.category,
    unit: r.unit,
    listPrice: r.list_price,
    status: r.status,
    replacedBy: r.replaced_by,
    primaryWarehouse: r.primary_warehouse,
  }));

const CustomerRow = z
  .object({
    customer_id: z.string().min(1),
    name: z.string(),
    region: z.string().min(1),
    pricing_tier: z.string(),
  })
  .transform((r): Customer => ({
    customerId: r.customer_id,
    name: r.name,
    region: r.region,
    pricingTier: r.pricing_tier,
  }));

const ContractRow = z
  .object({
    customer_id: z.string().min(1),
    part_number: z.string().min(1),
    contract_price: money,
    valid_from: isoDate,
    valid_to: isoDate,
  })
  .transform((r): ContractPrice => ({
    customerId: r.customer_id,
    partNumber: r.part_number,
    contractPrice: r.contract_price,
    validFrom: r.valid_from,
    validTo: r.valid_to,
  }));

const ApproverRow = z
  .object({
    approver_id: z.string().min(1),
    name: z.string(),
    role: z.enum(["quote_specialist", "regional_manager", "sales_operations_director", "vp_sales"]),
    region: z.string().min(1),
    backup_approver_id: z.string().transform(blankToNull),
    out_of_office_from: optionalDate,
    out_of_office_to: optionalDate,
  })
  .transform((r): Approver => ({
    approverId: r.approver_id,
    name: r.name,
    role: r.role,
    region: r.region,
    backupApproverId: r.backup_approver_id,
    outOfOfficeFrom: r.out_of_office_from,
    outOfOfficeTo: r.out_of_office_to,
  }));

const MetadataSchema = z
  .object({
    source: z.string(),
    exported_at: z.iso.datetime({ offset: true }),
    tables: z.array(z.string()),
  })
  .transform((m): ExportMetadata => ({ source: m.source, exportedAt: new Date(m.exported_at), tables: m.tables }));

async function readCsv<T>(dir: string, file: string, schema: z.ZodType<T>): Promise<T[]> {
  const text = await readFile(join(dir, file), "utf8");
  const records: Record<string, string>[] = parse(text, { columns: true, skip_empty_lines: true, trim: false, bom: true });
  return records.map((rec, i) => {
    const res = schema.safeParse(rec);
    if (!res.success) {
      // Row i+2: header is line 1. Fail loudly rather than silently price from a broken export.
      throw new Error(`${file} row ${i + 2}: ${z.prettifyError(res.error)}`);
    }
    return res.data;
  });
}

export class CsvReportingRepository implements ReportingRepository {
  private constructor(
    private readonly products: ReadonlyMap<string, Product>,
    private readonly customers: ReadonlyMap<string, Customer>,
    private readonly contracts: ReadonlyMap<string, readonly ContractPrice[]>,
    private readonly approvers: ReadonlyMap<string, Approver>,
    private readonly metadata: ExportMetadata,
  ) {}

  static async load(dir: string): Promise<CsvReportingRepository> {
    const [products, customers, contracts, approvers, metaText] = await Promise.all([
      readCsv(dir, "products.csv", ProductRow),
      readCsv(dir, "customers.csv", CustomerRow),
      readCsv(dir, "contract_prices.csv", ContractRow),
      readCsv(dir, "approvers.csv", ApproverRow),
      readFile(join(dir, "export_metadata.json"), "utf8"),
    ]);

    const contractMap = new Map<string, ContractPrice[]>();
    for (const c of contracts) {
      const key = contractKey(c.customerId, c.partNumber);
      contractMap.set(key, [...(contractMap.get(key) ?? []), c]);
    }

    return new CsvReportingRepository(
      byKey(products, (p) => p.partNumber, "products.csv"),
      byKey(customers, (c) => c.customerId, "customers.csv"),
      contractMap,
      byKey(approvers, (a) => a.approverId, "approvers.csv"),
      MetadataSchema.parse(JSON.parse(metaText)),
    );
  }

  getProduct(partNumber: string) {
    return this.products.get(partNumber);
  }
  getCustomer(customerId: string) {
    return this.customers.get(customerId);
  }
  getContractPrices(customerId: string, partNumber: string) {
    return this.contracts.get(contractKey(customerId, partNumber)) ?? [];
  }
  getApprover(approverId: string) {
    return this.approvers.get(approverId);
  }
  listApprovers() {
    return [...this.approvers.values()];
  }
  getExportMetadata() {
    return this.metadata;
  }
}

function contractKey(customerId: string, partNumber: string) {
  return `${customerId}|${partNumber}`;
}

function byKey<T>(rows: T[], key: (r: T) => string, file: string): Map<string, T> {
  const map = new Map<string, T>();
  for (const r of rows) {
    const k = key(r);
    if (map.has(k)) throw new Error(`${file}: duplicate key ${k}`);
    map.set(k, r);
  }
  return map;
}
