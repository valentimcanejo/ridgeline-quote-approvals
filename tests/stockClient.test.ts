import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { StockClient } from "../src/stock/stockClient.js";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let server: Server | undefined;
let requests: string[] = [];

/** Starts a fake stock API that answers with the scripted handlers in order (last one repeats). */
async function fakeApi(...script: Handler[]): Promise<string> {
  requests = [];
  let i = 0;
  server = createServer((req, res) => {
    requests.push(req.url ?? "");
    const h = script[Math.min(i++, script.length - 1)]!;
    h(req, res);
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  const s = server;
  server = undefined;
  if (!s) return;
  s.closeAllConnections(); // drop hanging requests from the timeout tests
  await new Promise<void>((r) => s.close(() => r()));
});

const json = (status: number, body: unknown): Handler => (_req, res) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const unavailable = json(503, { error: "service_unavailable", retry_after_seconds: 2 });
const ok = json(200, {
  items: [{ part_number: "RL1", warehouses: { DAL: 3, PHX: 0, ATL: 1 }, as_of: "2026-10-12T08:00:00-05:00" }],
  not_found: ["RL2"],
});

function client(baseUrl: string, delays: number[], extra: Partial<ConstructorParameters<typeof StockClient>[0]> = {}) {
  return new StockClient({
    baseUrl,
    maxRetries: 3,
    backoffBaseMs: 100,
    maxBackoffMs: 5000,
    timeoutMs: 500,
    random: () => 1, // no jitter: deterministic delays
    sleep: async (ms) => void delays.push(ms),
    ...extra,
  });
}

describe("StockClient", () => {
  it("returns readings and not-found parts", async () => {
    const r = await client(await fakeApi(ok), []).lookup(["RL1", "RL2"]);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.readings.get("RL1")?.warehouses).toEqual({ DAL: 3, PHX: 0, ATL: 1 });
    expect(r.readings.get("RL1")?.asOf.toISOString()).toBe("2026-10-12T13:00:00.000Z");
    expect([...r.notFound]).toEqual(["RL2"]);
  });

  it("retries 503 and succeeds, waiting at least retry_after_seconds", async () => {
    const delays: number[] = [];
    const r = await client(await fakeApi(unavailable, unavailable, ok), delays).lookup(["RL1"]);
    expect(r.kind).toBe("ok");
    expect(requests).toHaveLength(3);
    expect(delays).toEqual([2000, 2000]); // backoff 100, 200 < retry_after 2s
  });

  it("reports each retry through onRetry (for logging)", async () => {
    const seen: string[] = [];
    await client(await fakeApi(unavailable, ok), [], {
      onRetry: (i) => seen.push(`${i.reason} retry ${i.retry}/${i.maxRetries} in ${i.delayMs}ms (${i.partCount} parts)`),
    }).lookup(["RL1", "RL2"]);
    expect(seen).toEqual(["HTTP 503 retry 1/3 in 2000ms (2 parts)"]);
  });

  it("uses exponential backoff when the server gives no retry_after", async () => {
    const delays: number[] = [];
    const r = await client(await fakeApi(json(500, {}), json(502, {}), json(500, {}), ok), delays).lookup(["RL1"]);
    expect(r.kind).toBe("ok");
    expect(delays).toEqual([100, 200, 400]);
  });

  it("marks stock unavailable after retries are exhausted (no guessing, no blocking)", async () => {
    const delays: number[] = [];
    const r = await client(await fakeApi(unavailable), delays).lookup(["RL1"]);
    expect(r).toEqual({ kind: "unavailable", reason: "HTTP 503", attempts: 4 });
    expect(requests).toHaveLength(4);
  });

  it("times out a hanging request and retries it", async () => {
    const hang: Handler = () => {}; // never responds
    const r = await client(await fakeApi(hang, ok), [], { timeoutMs: 50 }).lookup(["RL1"]);
    expect(r.kind).toBe("ok");
    expect(requests).toHaveLength(2);
  });

  it("reports a timeout when every attempt hangs", async () => {
    const r = await client(await fakeApi(() => {}), [], { timeoutMs: 30, maxRetries: 1 }).lookup(["RL1"]);
    expect(r).toEqual({ kind: "unavailable", reason: "timeout after 30 ms", attempts: 2 });
  });

  it("retries when the API is unreachable", async () => {
    const r = await client("http://127.0.0.1:1", [], { maxRetries: 1 }).lookup(["RL1"]);
    expect(r).toMatchObject({ kind: "unavailable", attempts: 2 });
    if (r.kind === "unavailable") expect(r.reason).toMatch(/network error/);
  });

  it("does not retry a 400", async () => {
    const r = await client(await fakeApi(json(400, { error: "bad" })), []).lookup(["RL1"]);
    expect(r).toEqual({ kind: "unavailable", reason: "HTTP 400", attempts: 1 });
  });

  it("treats a malformed body as unavailable", async () => {
    const r = await client(await fakeApi(json(200, { nope: true })), []).lookup(["RL1"]);
    expect(r).toEqual({ kind: "unavailable", reason: "malformed response from stock API", attempts: 1 });
  });

  it("splits requests into batches of 50 and de-duplicates parts", async () => {
    const parts = Array.from({ length: 51 }, (_, i) => `P${i}`);
    const empty = json(200, { items: [], not_found: [] });
    await client(await fakeApi(empty), []).lookup([...parts, "P0"]);
    expect(requests).toHaveLength(2);
    expect(decodeURIComponent(requests[0]!).split("=")[1]!.split(",")).toHaveLength(50);
  });
});
