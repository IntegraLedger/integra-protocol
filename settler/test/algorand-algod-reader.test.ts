// The Algorand module's reader of algod, lcp's `AvmReader` `head` and `block`, against a local algod stub: lcp's
// reader conformance rows (vectors/algorand-blocks.json), algod's recorded answers for TestNet round 70043020 and for a
// MainNet round above the node's head; an answer larger than any fixed cap the settler sets elsewhere, and one slower to
// arrive than its node timeout, each labelled constructed; the core's deadline, the point after which no read is sent;
// and the algod's API token, sent as its header and named in no error, a placeholder, no real token.
// And the module's read, which gives lcp no position: it reads the Indexer's listing and answers `absence-unproven`,
// never asking algod.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { brotliDecompressSync } from "node:zlib";
import type { FacilitatorAvmSigner } from "@x402/avm";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { afterEach, describe, expect, it } from "vitest";
import { NODE_MAX_BYTES, NodeError } from "../src/http.js";
import type { X402Payment } from "../src/module.js";
import { algodReads } from "../src/modules/algorand/algod.js";
import { algorandRegistration } from "../src/modules/algorand/index.js";
import { routes, Status, type Routes } from "./routes.js";

const STORE = JSON.parse(readFileSync(new URL("../../lcp/vectors/algorand-blocks.json", import.meta.url), "utf8"));
const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-algorand.json", import.meta.url), "utf8"));
const answer70043020 = (): Uint8Array => {
  const a = STORE.answers.find((x: { name: string }) => x.name === "testnet-70043020");
  return new Uint8Array(brotliDecompressSync(Buffer.from(a.brotli, "base64")));
};

/** An algod stub: each request answered by `serve`, which writes the status and the body as it chooses. */
interface Algod {
  readonly url: string;
  readonly paths: string[];
  readonly tokens: (string | undefined)[];
  close(): Promise<void>;
}
async function algod(serve: (path: string, res: ServerResponse) => void | Promise<void>): Promise<Algod> {
  const paths: string[] = [];
  const tokens: (string | undefined)[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    paths.push(req.url ?? "");
    const token = req.headers["x-algo-api-token"];
    tokens.push(Array.isArray(token) ? token.join(",") : token);
    void serve(req.url ?? "", res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    paths,
    tokens,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let node: Algod | undefined;
let indexer: Routes | undefined;
afterEach(async () => {
  await node?.close();
  await indexer?.close();
  node = indexer = undefined;
});

describe("the module's algod reader, by lcp's reader conformance rows", () => {
  const rows = STORE.readerConformance.rows as { case: string; request: string; status: number; body: string; expect: unknown }[];
  it("has both rows", () => expect(rows.map((r) => r.status)).toEqual([404, 200]));

  it(rows[0]!.case, async () => {
    const row = rows[0]!;
    const round = new URL(row.request.split(" ")[1]!).pathname.split("/").pop()!;
    node = await algod((_path, res) => {
      res.writeHead(row.status, { "content-type": "application/json" });
      res.end(row.body);
    });
    expect(await algodReads(node.url).block(BigInt(round))).toBe(row.expect);
    expect(node.paths).toEqual([`/v2/blocks/${round}?format=msgpack`]);
  });

  it(rows[1]!.case, async () => {
    const bytes = answer70043020();
    node = await algod((_path, res) => {
      res.writeHead(200, { "content-type": "application/msgpack" });
      res.end(bytes);
    });
    expect(await algodReads(node.url).block(70043020n)).toEqual(bytes);
    expect(node.paths).toEqual(["/v2/blocks/70043020?format=msgpack"]);
  });
});

describe("the module's algod reader", () => {
  it("head is the status's last-round", async () => {
    node = await algod((_path, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ "last-round": 70043023, "time-since-last-round": 1200000000, "catchup-time": 0 }));
    });
    expect(await algodReads(node.url).head()).toBe(70043023n);
    expect(node.paths).toEqual(["/v2/status"]);
  });

  it("a status other than 200 or 404 rejects", async () => {
    node = await algod((_path, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "stub" }));
    });
    await expect(algodReads(node.url).block(70043020n)).rejects.toMatchObject({ code: "http-status" });
  });

  it("an answer larger than the settler's node cap is read whole: constructed, 6 MiB, past a full block's 5 MiB payset", async () => {
    const big = new Uint8Array(6 * 1024 * 1024).fill(7);
    expect(big.length).toBeGreaterThan(NODE_MAX_BYTES);
    node = await algod((_path, res) => {
      res.writeHead(200, { "content-type": "application/msgpack" });
      res.end(big);
    });
    expect((await algodReads(node.url).block(1n))?.length).toBe(big.length);
  });

  it("an answer that keeps arriving is read whole, however long it takes: constructed, ten parts 100 ms apart, under a 300 ms inactivity timeout", async () => {
    const part = answer70043020().subarray(0, 100);
    node = await algod(async (_path, res) => {
      res.writeHead(200, { "content-type": "application/msgpack" });
      for (let i = 0; i < 10; i++) {
        res.write(part);
        await wait(100);
      }
      res.end();
    });
    const started = performance.now();
    expect((await algodReads(node.url, { idleMs: 300 }).block(1n))?.length).toBe(1000);
    expect(performance.now() - started).toBeGreaterThan(900);
  });

  it("an answer that stops arriving ends the read, by timeout: constructed, one part then nothing for longer than the inactivity timeout", async () => {
    node = await algod(async (_path, res) => {
      res.writeHead(200, { "content-type": "application/msgpack" });
      res.write(new Uint8Array(10));
      await wait(1_000);
      res.end();
    });
    const e = await algodReads(node.url, { idleMs: 200 }).block(1n).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NodeError);
    expect((e as NodeError).code).toBe("timeout");
  });

  it("no answer at all ends the read, by timeout", async () => {
    node = await algod(async (_path, res) => {
      await wait(1_000);
      res.writeHead(200);
      res.end();
    });
    const e = await algodReads(node.url, { idleMs: 200 }).head().catch((x: unknown) => x);
    expect((e as NodeError).code).toBe("timeout");
  });
});

describe("the core's deadline, the point after which no read is sent", () => {
  it("a read whose deadline has passed is not sent", async () => {
    node = await algod((_path, res) => {
      res.writeHead(200);
      res.end();
    });
    const e = await algodReads(node.url, { deadline: performance.now() - 1 }).block(1n).catch((x: unknown) => x);
    expect((e as NodeError).code).toBe("spent");
    expect(node.paths).toEqual([]);
  });

  it("a read sent before the deadline waits for algod's answer past it, within the inactivity timeout: constructed, algod answering after 1 s", async () => {
    node = await algod(async (_path, res) => {
      await wait(1_000);
      res.writeHead(200, { "content-type": "application/msgpack" });
      res.end(Uint8Array.of(1, 2, 3));
    });
    const started = performance.now();
    expect(await algodReads(node.url, { deadline: performance.now() + 150, idleMs: 5_000 }).block(1n)).toEqual(Uint8Array.of(1, 2, 3));
    expect(performance.now() - started).toBeGreaterThan(900);
  });

  it("an answer begun before the deadline and still arriving after it is read to its end: constructed, ten parts 100 ms apart", async () => {
    const part = answer70043020().subarray(0, 100);
    node = await algod(async (_path, res) => {
      res.writeHead(200, { "content-type": "application/msgpack" });
      for (let i = 0; i < 10; i++) {
        res.write(part);
        await wait(100);
      }
      res.end();
    });
    expect((await algodReads(node.url, { deadline: performance.now() + 150, idleMs: 300 }).block(1n))?.length).toBe(1000);
  });
});

describe("the algod's API token", () => {
  // A placeholder, which no algod issued.
  const TOKEN = "placeholder-not-a-real-algod-token";

  it("is sent as X-Algo-API-Token on each read, and never where no token is configured", async () => {
    node = await algod((path, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(path === "/v2/status" ? JSON.stringify({ "last-round": 7 }) : "");
    });
    await algodReads(node.url, { token: TOKEN }).head();
    await algodReads(node.url, { token: TOKEN }).block(7n);
    await algodReads(node.url).head();
    expect(node.tokens).toEqual([TOKEN, TOKEN, undefined]);
  });

  it("is named in no error: a refused read, a status other than 200, and a read that stops arriving", async () => {
    const errors: unknown[] = [];
    errors.push(await algodReads("http://127.0.0.1:9", { token: TOKEN }).head().catch((x: unknown) => x));
    node = await algod(async (path, res) => {
      if (path === "/v2/status") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "Invalid API Token" }));
        return;
      }
      res.writeHead(200);
      res.write(new Uint8Array(4));
      await wait(1_000);
      res.end();
    });
    errors.push(await algodReads(node.url, { token: TOKEN }).head().catch((x: unknown) => x));
    errors.push(await algodReads(node.url, { token: TOKEN, idleMs: 200 }).block(1n).catch((x: unknown) => x));
    expect(errors.map((e) => (e as NodeError).code)).toEqual(["transport", "http-status", "timeout"]);
    for (const e of errors) {
      const seen = new Set<unknown>();
      const all: string[] = [];
      for (let x: unknown = e; x instanceof Error && !seen.has(x); x = x.cause) {
        seen.add(x);
        all.push(x.message, String(x.stack), JSON.stringify(x));
      }
      expect(all.join("\n")).not.toContain(TOKEN);
    }
  });
});

describe("the module gives lcp's read no position", () => {
  const OPTION: PaymentRequirements = V.fixed.O;
  const NETWORK = OPTION.network as `algorand:${string}`;
  const signer = { getAddresses: () => [OPTION.extra!["feePayer"] as string] } as unknown as FacilitatorAvmSigner;
  const payload: PaymentPayload = { x402Version: 2, accepted: OPTION, payload: { paymentGroup: V.V2.expectPaymentGroup, paymentIndex: V.V2.expectPaymentIndex } };
  const payment: X402Payment = { payload, requirements: OPTION };

  it("states no position, so the core keeps none at a claim, on either path", () => {
    const r = algorandRegistration({ network: NETWORK, signer, indexer: "http://127.0.0.1:9", algod: "http://127.0.0.1:9" });
    expect(r.module.record.position).toBeUndefined();
    expect(r.own?.map((o) => o.module.record.position)).toEqual([undefined]);
  });

  it("reads the Indexer's listing, which proves no absence: pending, absence-unproven, and asks algod nothing", async () => {
    node = await algod((_path, res) => {
      res.writeHead(500);
      res.end();
    });
    indexer = await routes((path) => {
      if (path.startsWith("/v2/transactions/")) return new Status(404, { message: "no transaction found" });
      if (path === "/health") return { round: 67634800, "db-available": true };
      if (path.startsWith(`/v2/accounts/${V.fixed.payer}/transactions?`)) return { "current-round": 67634800, transactions: [] };
      return new Status(404, { message: "not a route" });
    });
    const { module } = algorandRegistration({ network: NETWORK, signer, indexer: indexer.url, algod: node.url });
    const read = await module.record.read(payment, { deadline: performance.now() + 5_000 });
    expect(JSON.parse(JSON.stringify(read, (_, v) => (typeof v === "bigint" ? v.toString() : v)))).toEqual({
      outcome: "live",
      answer: { state: "pending", reason: "absence-unproven", search: { through: "67634800" }, rangeLeft: false, foreign: [] },
    });
    expect(node.paths).toEqual([]);
    expect(indexer.calls.map((c) => c.path.split("?")[0])).toEqual([`/v2/transactions/${V.V2.expectPaymentTxid}`, "/health", `/v2/accounts/${V.fixed.payer}/transactions`]);
  });
});
