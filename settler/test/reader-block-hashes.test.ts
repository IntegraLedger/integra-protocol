// The hash of the block at a number, by which lcp's reads hold the position at issue to the ledger (read-status rule
// 4): each reader's call, answered by the endpoint's own recorded answers (fixtures/block-hashes.json), one for a block
// it holds and one for a block it does not, which is null and never a failure of the read. An error that says neither
// rejects. A constructed server answers each call with the recorded answer and keeps what was asked.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { aptosReader } from "../src/modules/aptos/index.js";
import { starknetNode } from "../src/modules/starknet/node.js";

const F = JSON.parse(readFileSync(new URL("./fixtures/block-hashes.json", import.meta.url), "utf8"));

let server: Server | undefined;
const stop = async (): Promise<void> => {
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  server = undefined;
};
afterEach(stop);

/** A server that answers every call with `body` under `status`; `asked` keeps each call's path and body. */
async function answering(body: unknown, status = 200): Promise<{ url: string; asked: { path: string; body: Record<string, unknown> | undefined }[] }> {
  await stop();
  const asked: { path: string; body: Record<string, unknown> | undefined }[] = [];
  server = createServer((req, res) => {
    let text = "";
    req.on("data", (c: Buffer) => (text += c.toString()));
    req.on("end", () => {
      asked.push({ path: req.url!, body: text === "" ? undefined : JSON.parse(text) });
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, asked };
}

const soon = () => performance.now() + 10_000;
const fault = { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "Internal error", cause: { name: "INTERNAL_ERROR" } } };

/** Each chain's read of a block's hash through its reader at a URL. */
const READS: Record<string, (url: string, number: bigint) => Promise<unknown>> = {
  starknet: (url, n) => starknetNode("starknet:SN_SEPOLIA", url).reader(soon()).blockHash(n),
  aptos: async (url, n) => (await aptosReader("aptos:1", url, soon()).block(n))?.hash ?? null,
};

describe("the hash of the block at a number, read through the settler's readers", () => {
  for (const [chain, read] of Object.entries(READS)) {
    it(`${chain}: the recorded block's hash, and null where the endpoint holds no such block`, async () => {
      const f = F[chain];
      const held = await answering(f.held);
      expect(await read(held.url, BigInt(f.number))).toBe(f.hash);
      expect(held.asked).toHaveLength(1);
      if (chain === "aptos") expect(held.asked[0]!.path).toBe(f.request);
      else expect(held.asked[0]!.body).toMatchObject(f.request);
      const absent = f.absent.status === undefined ? await answering(f.absent) : await answering(f.absent.body, f.absent.status);
      expect(await read(absent.url, BigInt(f.number))).toBeNull();
    });
  }

  // x402-exact-starknet.md, rule 14: the class the payer's account runs at a block.
  it("starknet: the class an account runs at a block, null where the node serves no state of that block, and the code of an account not deployed there", async () => {
    const f = F.starknet.class;
    const read = (url: string) => starknetNode("starknet:SN_SEPOLIA", url).reader(soon()).classHash(f.account, BigInt(f.number));
    const held = await answering(f.held);
    expect(await read(held.url)).toBe(f.hash);
    expect(held.asked[0]!.body).toMatchObject(f.request);
    expect(await read((await answering(f.absent)).url)).toBeNull();
    await expect(read((await answering(f.notDeployed)).url)).rejects.toMatchObject({ code: 20 });
    await expect(read((await answering(fault)).url)).rejects.toThrow();
  });

  it("aptos: null where the endpoint has pruned the block, 410", async () => {
    const { url } = await answering(F.aptos.pruned.body, F.aptos.pruned.status);
    expect(await READS["aptos"]!(url, BigInt(F.aptos.number))).toBeNull();
  });

  it("rejects an error that does not say the endpoint holds no such block", async () => {
    for (const [chain, read] of Object.entries(READS)) {
      const { url } = chain === "aptos" ? await answering({ message: "internal" }, 500) : await answering(fault);
      await expect(read(url, BigInt(F[chain].number)), chain).rejects.toThrow();
    }
  });
});
