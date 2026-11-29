// The service must never write to the reporting data (or SAP, which it has no client for).
// Fingerprint every file in the data pack, run the whole pipeline including the review API, compare.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/api/app.js";
import { ReviewService } from "../src/service/reviewService.js";
import { seededStore } from "./helpers.js";

function fingerprint(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    const path = join(dir, name);
    if (!statSync(path).isFile()) continue;
    const st = statSync(path);
    out[name] = `${createHash("sha256").update(readFileSync(path)).digest("hex")}:${st.size}:${st.mtimeMs}`;
  }
  return out;
}

describe("read-only guarantee", () => {
  it("a full run (load, price, route, ingest, approve) leaves the data pack untouched", async () => {
    const before = fingerprint("data-pack");
    expect(Object.keys(before)).toContain(join("reporting_db", "products.csv"));

    const { repo, store } = await seededStore();
    const app = buildApp({ store, review: new ReviewService(store, repo, () => new Date()), directory: repo });
    await app.inject({ method: "POST", url: "/quotes/DQ-24101/approve", headers: { "x-user-id": "S01" }, payload: {} });

    expect(fingerprint("data-pack")).toEqual(before);
  });

  it("the source has no SAP client and never writes to the reporting directory", () => {
    const src = (readdirSync("src", { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
    for (const f of src) {
      const code = readFileSync(join("src", f), "utf8");
      if (f.includes("reporting")) expect(code, f).not.toMatch(/writeFile|appendFile|createWriteStream|unlink|rename/);
      expect(code.replace(/\/\/.*$/gm, ""), f).not.toMatch(/sap\w*client|rfc|bapi/i);
    }
  });
});
