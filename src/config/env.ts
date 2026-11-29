// Runtime settings from environment variables (see .env.example). Defaults suit local development.
import { existsSync } from "node:fs";

export const SAMPLE_NOW = "2026-10-12T09:30:00-05:00";

export interface Settings {
  stockApiUrl: string;
  stockTimeoutMs: number;
  stockMaxRetries: number;
  stockBackoffBaseMs: number;
  reportingDir: string;
  rulesPath: string;
  dbPath: string;
  now: Date;
  port: number;
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const now = new Date(env.NOW || SAMPLE_NOW);
  if (Number.isNaN(now.getTime())) throw new Error(`NOW is not a valid ISO 8601 timestamp: ${env.NOW}`);
  return {
    stockApiUrl: env.STOCK_API_URL || "http://localhost:8080",
    stockTimeoutMs: int(env.STOCK_TIMEOUT_MS, 2000),
    stockMaxRetries: int(env.STOCK_MAX_RETRIES, 3),
    stockBackoffBaseMs: int(env.STOCK_BACKOFF_BASE_MS, 250),
    reportingDir: env.REPORTING_DIR || "data-pack/reporting_db",
    rulesPath: env.RULES_PATH || "config/approval_rules.json",
    dbPath: env.DB_PATH || "var/app.db",
    now,
    port: int(env.PORT, 3000),
  };
}

/** Loads .env if present (Node built-in). Real values stay out of git; .env.example lists the names. */
export function loadDotEnv(path = ".env"): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

function int(v: string | undefined, fallback: number): number {
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`expected a non-negative integer, got "${v}"`);
  return n;
}
