// Client for Ridgeline's read-only stock API.
//
// Reliability contract:
// - Every request has a timeout.
// - Retryable failures (network error, timeout, 429, 5xx) are retried with exponential backoff + jitter,
//   waiting at least the server's retry_after_seconds when it sends one (capped by maxBackoffMs).
// - Non-retryable failures (other 4xx, malformed body) fail at once.
// - When retries are exhausted the result is { kind: "unavailable" }; callers flag the quote for the
//   specialist instead of blocking it or guessing stock.
import { z } from "zod";
import type { StockLookup, StockReading } from "../domain/types.js";

export interface StockProvider {
  lookup(partNumbers: readonly string[]): Promise<StockLookup>;
}

export interface StockClientOptions {
  baseUrl: string;
  timeoutMs?: number;
  /** Retries after the first attempt. */
  maxRetries?: number;
  backoffBaseMs?: number;
  maxBackoffMs?: number;
  /** Called before each retry wait, e.g. to log it. */
  onRetry?: (info: RetryInfo) => void;
  /** Injected for tests. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface RetryInfo {
  /** 1-based number of the retry about to happen. */
  retry: number;
  maxRetries: number;
  delayMs: number;
  reason: string;
  partCount: number;
}

const MAX_BATCH = 50; // API limit for GET /v1/stock?part_numbers=

const ReadingSchema = z.object({
  part_number: z.string(),
  warehouses: z.record(z.string(), z.number().int().nonnegative()),
  as_of: z.iso.datetime({ offset: true }),
});
const BatchSchema = z.object({ items: z.array(ReadingSchema), not_found: z.array(z.string()) });

class AttemptError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

export class StockClient implements StockProvider {
  private readonly o: Required<StockClientOptions>;

  constructor(options: StockClientOptions) {
    this.o = {
      timeoutMs: 2000,
      maxRetries: 3,
      onRetry: () => {},
      backoffBaseMs: 250,
      maxBackoffMs: 4000,
      fetch: globalThis.fetch.bind(globalThis),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      random: Math.random,
      ...options,
      baseUrl: options.baseUrl.replace(/\/+$/, ""),
    };
  }

  async lookup(partNumbers: readonly string[]): Promise<StockLookup> {
    const unique = [...new Set(partNumbers)];
    const readings = new Map<string, StockReading>();
    const notFound = new Set<string>();
    let attempts = 0;

    for (let i = 0; i < unique.length; i += MAX_BATCH) {
      const batch = unique.slice(i, i + MAX_BATCH);
      const res = await this.fetchBatchWithRetry(batch);
      attempts += res.attempts;
      if (!res.ok) return { kind: "unavailable", reason: res.reason, attempts };
      for (const r of res.body.items) {
        readings.set(r.part_number, { partNumber: r.part_number, warehouses: r.warehouses, asOf: new Date(r.as_of) });
      }
      for (const pn of res.body.not_found) notFound.add(pn);
    }
    return { kind: "ok", readings, notFound };
  }

  private async fetchBatchWithRetry(
    batch: string[],
  ): Promise<{ ok: true; body: z.infer<typeof BatchSchema>; attempts: number } | { ok: false; reason: string; attempts: number }> {
    let lastError = "unknown error";
    for (let attempt = 0; attempt <= this.o.maxRetries; attempt++) {
      try {
        return { ok: true, body: await this.fetchOnce(batch), attempts: attempt + 1 };
      } catch (err) {
        const e = err instanceof AttemptError ? err : new AttemptError(String(err), false);
        lastError = e.message;
        if (!e.retryable || attempt === this.o.maxRetries) return { ok: false, reason: lastError, attempts: attempt + 1 };
        const delayMs = this.delayMs(attempt, e.retryAfterMs);
        this.o.onRetry({ retry: attempt + 1, maxRetries: this.o.maxRetries, delayMs, reason: e.message, partCount: batch.length });
        await this.o.sleep(delayMs);
      }
    }
    return { ok: false, reason: lastError, attempts: this.o.maxRetries + 1 };
  }

  /** Exponential backoff with jitter (50-100% of the step), never shorter than the server's retry_after. */
  private delayMs(attempt: number, retryAfterMs: number | null): number {
    const step = Math.min(this.o.maxBackoffMs, this.o.backoffBaseMs * 2 ** attempt);
    const jittered = step * (0.5 + this.o.random() / 2);
    return Math.round(Math.min(this.o.maxBackoffMs, Math.max(jittered, retryAfterMs ?? 0)));
  }

  private async fetchOnce(batch: string[]): Promise<z.infer<typeof BatchSchema>> {
    const url = `${this.o.baseUrl}/v1/stock?part_numbers=${batch.map(encodeURIComponent).join(",")}`;
    let res: Response;
    try {
      res = await this.o.fetch(url, { signal: AbortSignal.timeout(this.o.timeoutMs), headers: { accept: "application/json" } });
    } catch (err) {
      const name = (err as Error)?.name;
      if (name === "TimeoutError" || name === "AbortError") throw new AttemptError(`timeout after ${this.o.timeoutMs} ms`, true);
      throw new AttemptError(`network error: ${(err as Error)?.message ?? err}`, true);
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }

    if (res.status === 429 || res.status >= 500) {
      const ra = (body as { retry_after_seconds?: unknown } | undefined)?.retry_after_seconds;
      throw new AttemptError(`HTTP ${res.status}`, true, typeof ra === "number" && ra >= 0 ? ra * 1000 : null);
    }
    if (!res.ok) throw new AttemptError(`HTTP ${res.status}`, false);

    const parsed = BatchSchema.safeParse(body);
    if (!parsed.success) throw new AttemptError("malformed response from stock API", false);
    return parsed.data;
  }
}
