// The `casper` module's read of a used CEP-3009 nonce against Casper testnet's own answers
// (fixtures/casper-testnet-used-nonce.json): csprUSD, @x402/casper's testnet token, holds a used (from, nonce) in its
// `used_nonces` dictionary. A local JSON-RPC node answers only the requests recorded there, members in any order, with
// testnet's answer, and any other with the node's "Query failed". The expected item key and the answer are testnet's
// and the recording script's (Python's hashlib), not this package's.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { casperReader } from "../src/modules/casper/index.js";
import { stub, type Stub } from "./support.js";

interface Call {
  request: { method: string; params?: unknown };
  answer: { result?: unknown; error?: unknown };
}
const F = JSON.parse(readFileSync(new URL("./fixtures/casper-testnet-used-nonce.json", import.meta.url), "utf8")) as {
  network: "casper:casper-test";
  asset: string;
  from: string;
  nonce: string;
  height: number;
  cep3009Key: string;
  base64Key: string;
  calls: Call[];
};

/** JSON with every object's members in name order, so two requests compare by content. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}
const RECORDED = new Map(F.calls.map((c) => [canonical(c.request), c.answer]));

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

const itemKeys = () =>
  node!.calls
    .map((c) => c.body as { method: string; params: { dictionary_identifier: { ContractNamedKey: { dictionary_item_key: string } } } })
    .filter((b) => b.method === "state_get_dictionary_item")
    .map((b) => b.params.dictionary_identifier.ContractNamedKey.dictionary_item_key);

describe("the casper module's used-nonce read against Casper testnet's recorded answers", () => {
  it("finds csprUSD's used nonce: it asks the item key the token holds it under, and reads testnet's true", async () => {
    node = await stub((_path, body) => {
      const { id, method, params } = body as { id: number; method: string; params?: unknown };
      const answer = RECORDED.get(canonical({ method, ...(params === undefined ? {} : { params }) }));
      return { jsonrpc: "2.0", id, ...(answer ?? { error: { code: -32003, message: "Query failed" } }) };
    });
    const reader = casperReader(F.network, node.url, performance.now() + 10_000, () => {
      throw new Error("no transaction is read");
    });
    expect(await reader.nonceUsed(F.asset, F.from, Buffer.from(F.nonce, "hex"), BigInt(F.height))).toBe(true);
    expect(itemKeys()).toEqual([F.cep3009Key]);
    // Testnet holds nothing under the base64 of the raw pair: its answer is the node's "Query failed".
    expect(RECORDED.get(canonical(F.calls.at(-1)!.request))).toMatchObject({ error: { code: -32003, message: "Query failed" } });
    expect(F.calls.at(-1)!.request).toMatchObject({ params: { dictionary_identifier: { ContractNamedKey: { dictionary_item_key: F.base64Key } } } });
  });
});
