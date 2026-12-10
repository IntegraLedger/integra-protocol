// The Casper module's validity of a payment lcp's client builds for the vector's option and H, signed by a throwaway
// casper-js-sdk key through @x402/casper's client signer, against a JSON-RPC node stub: the newest block's own time
// against the authorization's validBefore, and the token's `used_nonces` item of (from, nonce) at that block's state
// root. Open while the block time is before validBefore and the item is unset; passed once the time reaches it, or
// where the item is set.
import { readFileSync } from "node:fs";
import { blake2b } from "@noble/hashes/blake2.js";
import { exactCasper } from "@integraledger/lcp/casper";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { X402Payment } from "../src/module.js";
import { casperModule, type CasperSigner } from "../src/modules/casper/index.js";
import { routes, type Routes } from "./routes.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-casper.json", import.meta.url), "utf8"));
const O: PaymentRequirements = V.fixed.O;
const NETWORK = O.network as "casper:casper-test";
/** The token's active contract in the stub, any hash but the package's. */
const CONTRACT = "c0".repeat(32);

// casper-js-sdk ships TypeScript sources beside its declarations, which the compiler refuses (see the module), so the two
// libraries are loaded by name and used untyped here.
type Any = any;
const load = (name: string): Promise<Any> => import(name);
const sdk: Any = await load("casper-js-sdk");
const x402: Any = await load("@x402/casper");

/** The class and the transaction parse, which validity never reaches. */
const published = {
  Scheme: class {} as never,
  defaultMotes: 2_500_000_000,
  parse: () => {
    throw new Error("validity reads no transaction");
  },
};
const signer = {} as CasperSigner;

/** The key a CEP-3009 token's `used_nonces` holds `(from, nonce)` under: blake2b-256 of the tagged key and the nonce as `Bytes`. */
function itemKey(fromHex: string, nonceHex: string): string {
  const length = Buffer.alloc(4);
  length.writeUInt32LE(nonceHex.length / 2);
  return Buffer.from(blake2b(Buffer.concat([Buffer.from(fromHex, "hex"), length, Buffer.from(nonceHex, "hex")]), { dkLen: 32 })).toString("hex");
}

const root = (height: number) => height.toString(16).padStart(64, "0");
const block = (height: number, timestamp: number) => ({
  api_version: "2.0.0",
  block_with_signatures: {
    block: {
      Version2: {
        hash: "dd".repeat(32),
        header: { height, timestamp: new Date(timestamp).toISOString(), state_root_hash: root(height) },
        body: { transactions: {}, rewarded_signatures: [] },
      },
    },
    proofs: [],
  },
});

let payment: X402Payment;
let item: string;
let validBefore: number;
beforeAll(async () => {
  const key = sdk.PrivateKey.generate(sdk.KeyAlgorithm.ED25519);
  const payer = x402.toClientCasperSigner(key);
  const required = { x402Version: 2, resource: V.fixed.resource, accepts: [O] };
  const u = await exactCasper.build({ required: required as never, accepted: O as never, from: payer.accountAddress(), now: Math.floor(Date.now() / 1000) }, V.fixed.H, "payment");
  if ("refused" in u) throw new Error(`lcp refused to build: ${JSON.stringify(u)}`);
  const m = u.request.typedData.message;
  const digest = x402.buildTransferWithAuthorizationDigest({
    name: O.extra!["name"],
    version: O.extra!["version"],
    network: NETWORK,
    asset: O.asset,
    authorization: { from: m.from, to: m.to, value: m.value.toString(), validAfter: m.validAfter.toString(), validBefore: m.validBefore.toString(), nonce: m.nonce },
  });
  const completed = u.complete(payer.publicKey(), Buffer.from(await payer.signEIP712(digest)).toString("hex"));
  if ("refused" in completed) throw new Error(`lcp refused the signature: ${JSON.stringify(completed)}`);
  payment = { payload: completed as unknown as PaymentPayload, requirements: O };
  const ref = await exactCasper.reference(payment.payload as never, O as never);
  if ("refused" in ref) throw new Error(`lcp refused the payment: ${ref.code}`);
  item = itemKey(ref.from, ref.nonce.slice(2));
  validBefore = Number(ref.presented.validBefore);
});

let node: Routes | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** The answer at a newest block of `height` and time `timestamp` (ms), the item of (from, nonce) set there or not. */
async function validityAt(timestamp: number, used: boolean): Promise<{ answer: string; methods: string[]; keys: string[] }> {
  const height = 4_300;
  node = await routes((_path, b: Any) => {
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id: b.id, result });
    const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: b.id, error: { code, message } });
    const p = b.params;
    switch (b.method) {
      case "chain_get_block": {
        const h = p?.block_identifier?.Height;
        return h === undefined || h === height ? ok(block(height, timestamp)) : error(-32001, "No such block");
      }
      case "query_global_state":
        if (p.key !== `hash-${O.asset}`) return error(-32003, "Query failed");
        return ok({
          api_version: "2.0.0",
          stored_value: { ContractPackage: { versions: [{ protocol_version_major: 2, contract_version: 1, contract_hash: `contract-${CONTRACT}` }], disabled_versions: [], groups: [] } },
          merkle_proof: "",
        });
      case "state_get_dictionary_item": {
        const named = p.dictionary_identifier.ContractNamedKey;
        const set = used && p.state_root_hash === root(height) && named.dictionary_name === "used_nonces" && named.dictionary_item_key === item;
        if (!set) return error(-32003, "Query failed");
        return ok({ api_version: "2.0.0", stored_value: { CLValue: { cl_type: "Bool", bytes: "01", parsed: true } }, merkle_proof: "" });
      }
      default:
        return error(-32601, "Method not found");
    }
  });
  const module = casperModule({ network: NETWORK, signer, rpc: node.url }, published);
  const answer = await module.record.validity!(payment, { deadline: performance.now() + 5_000 });
  const bodies = node.calls.map((c) => c.body as Any);
  return {
    answer,
    methods: bodies.map((x) => x.method),
    keys: bodies.filter((x) => x.method === "state_get_dictionary_item").map((x) => x.params.dictionary_identifier.ContractNamedKey.dictionary_item_key),
  };
}

describe("the Casper module's validity, by the newest block's time and the token's used nonce at its state", () => {
  it("is open before validBefore with the nonce unused, read at the newest block's state root", async () => {
    const r = await validityAt(validBefore * 1000 - 1, false);
    expect(r.answer).toBe("open");
    expect(r.methods).toEqual(["chain_get_block", "chain_get_block", "query_global_state", "state_get_dictionary_item"]);
    expect(r.keys).toEqual([item]);
  });

  it("is passed once the newest block's time reaches validBefore, reading no state", async () => {
    const r = await validityAt(validBefore * 1000, false);
    expect(r.answer).toBe("passed");
    expect(r.methods).toEqual(["chain_get_block"]);
  });

  it("is passed before validBefore where the token holds the nonce used", async () => {
    const r = await validityAt(validBefore * 1000 - 60_000, true);
    expect(r.answer).toBe("passed");
    expect(r.keys).toEqual([item]);
  });
});
