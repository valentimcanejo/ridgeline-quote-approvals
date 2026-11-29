// Processes the sample drafts and writes outputs/routing_results.json.
// Usage: npm run process-samples [-- --now 2026-10-12T09:30:00-05:00] [--drafts path] [--out path]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { loadDotEnv, loadSettings } from "../config/env.js";
import { loadRules } from "../config/rules.js";
import { parseDraftFile } from "../domain/drafts.js";
import { CsvReportingRepository } from "../reporting/reportingRepo.js";
import { processDrafts } from "../service/processDrafts.js";
import { StockClient } from "../stock/stockClient.js";

async function main() {
  loadDotEnv();
  const { values } = parseArgs({
    options: {
      now: { type: "string" },
      drafts: { type: "string", default: "data-pack/draft_quotes.json" },
      out: { type: "string", default: "outputs/routing_results.json" },
    },
  });
  const settings = loadSettings({ ...process.env, ...(values.now ? { NOW: values.now } : {}) });

  const [rules, reporting, draftsRaw] = await Promise.all([
    loadRules(settings.rulesPath),
    CsvReportingRepository.load(settings.reportingDir),
    readFile(values.drafts, "utf8"),
  ]);
  const drafts = parseDraftFile(JSON.parse(draftsRaw));
  const stock = new StockClient({
    baseUrl: settings.stockApiUrl,
    timeoutMs: settings.stockTimeoutMs,
    maxRetries: settings.stockMaxRetries,
    backoffBaseMs: settings.stockBackoffBaseMs,
  });

  // Print only the origin: the URL comes from .env and must not leak credentials or tokens on screen.
  console.log(`Processing ${drafts.length} drafts at ${settings.now.toISOString()} (stock API ${new URL(settings.stockApiUrl).origin})`);
  const processed = await processDrafts(drafts, { rules, reporting, stock, now: settings.now });

  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(values.out, JSON.stringify(processed.map((p) => p.result), null, 2) + "\n");

  for (const { result: r } of processed) {
    const who = r.status === "duplicate" ? `duplicate of ${r.duplicate_of}` : r.approver_id ?? "specialist only";
    const flags = r.specialist_review_flags.length ? `  flags: ${r.specialist_review_flags.map((f) => `L${f.line ?? "*"} ${f.reason}`).join("; ")}` : "";
    console.log(`${r.draft_id}  ${r.status.padEnd(17)} ${String(r.net_total ?? "-").padStart(9)}  ${String(r.effective_discount_pct ?? "-").padStart(6)}%  ${who}${flags}`);
  }
  console.log(`Wrote ${values.out}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
