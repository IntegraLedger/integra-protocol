// The Tron module's validity of lcp's V2 payment for x402/exact/tron/lcp-trc20-memo, against a local FullNode stub that
// answers in java-tron's HTTP shapes: the head block's time against the signed `expiration`, as java-tron holds a
// transaction to its head block's time, and TaPoS at that head, the reference block the signed bytes name. The head's
// number is V2_HEAD, whose reference number resolves to V2's reference block.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import type { Network, PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { afterEach, describe, expect, it } from "vitest";
import type { X402Payment } from "../src/module.js";
import { createTron, tronModules } from "../src/modules/tron/index.js";
import { stub, V2_HEAD, V2_REF_BLOCK, type Stub } from "./support.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-tron-lcp-trc20-memo.json", import.meta.url), "utf8"));
const O: PaymentRequirements = V.fixed.O;
const RAW: string = V.V2.expectRawHex;
const EXPIRATION = Number(V.V3.expectReference.expiration);

/** r ‖ s ‖ v over the transaction id, v in {0, 1}, as java-tron writes it. */
function sign(rawHex: string, secret: Uint8Array): string {
  const id = createHash("sha256").update(Buffer.from(rawHex, "hex")).digest();
  const sig = secp256k1.Signature.fromBytes(secp256k1.sign(id, secret, { prehash: false, format: "recovered" }), "recovered");
  return Buffer.from(sig.toBytes("compact")).toString("hex") + sig.recovery!.toString(16).padStart(2, "0");
}

/** The signed transaction: field 1 the raw data, then the signature as field 2. */
function signed(rawHex: string, signature: string): string {
  const varint: number[] = [];
  for (let v = rawHex.length / 2; ; v >>>= 7) {
    if (v <= 0x7f) {
      varint.push(v);
      break;
    }
    varint.push((v & 0x7f) | 0x80);
  }
  return `0a${Buffer.from(varint).toString("hex")}${rawHex}1241${signature}`;
}

const payload: PaymentPayload = {
  x402Version: 2,
  resource: V.fixed.resource,
  accepted: O,
  payload: { transaction: signed(RAW, sign(RAW, Buffer.from(V.fixed.payerKey.slice(2), "hex"))) },
};
const PAYMENT: X402Payment = { payload, requirements: O };

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** The module over a FullNode whose head block has V2_HEAD's number and `time`, and whose reference block is `refId`. */
async function validityAt(time: number, refId: string = V2_REF_BLOCK.id): Promise<"open" | "passed"> {
  node = await stub((path, body) => {
    if (path === "/wallet/getnowblock") return { block_header: { raw_data: { number: V2_HEAD, timestamp: time } } };
    if (path === "/wallet/getblock") {
      const wanted = (body as Record<string, unknown>)["id_or_num"];
      return wanted === String(V2_REF_BLOCK.number) ? { blockID: refId, block_header: { raw_data: { number: V2_REF_BLOCK.number } } } : {};
    }
    return {};
  });
  const rail = createTron([{ network: O.network as `tron:${number}`, fullNode: node.url, solidityNode: node.url }], 3_000, () => {});
  const m = tronModules(rail, () => {})[0]!;
  expect(m.network).toBe(O.network as Network);
  return m.record.validity!(PAYMENT, { deadline: performance.now() + 5_000 });
}

describe("the Tron module's validity of V2's payment", () => {
  it("is open while the head block's time is before the signed expiration and TaPoS holds, reading the head and the reference block", async () => {
    expect(await validityAt(EXPIRATION - 3_000)).toBe("open");
    expect(node!.calls.map((c) => c.path)).toEqual(["/wallet/getnowblock", "/wallet/getblock"]);
    expect(node!.calls[1]!.body).toEqual({ id_or_num: String(V2_REF_BLOCK.number), detail: false });
  });

  it("is passed once the head block's time reaches the signed expiration, reading no block after the head", async () => {
    expect(await validityAt(EXPIRATION)).toBe("passed");
    expect(node!.calls.map((c) => c.path)).toEqual(["/wallet/getnowblock"]);
  });

  it("is passed where the head's chain names another block at the reference number", async () => {
    const other = `${V2_REF_BLOCK.id.slice(0, 16)}${"cd".repeat(24)}`;
    expect(await validityAt(EXPIRATION - 3_000, other)).toBe("passed");
    expect(node!.calls.map((c) => c.path)).toEqual(["/wallet/getnowblock", "/wallet/getblock"]);
  });
});
