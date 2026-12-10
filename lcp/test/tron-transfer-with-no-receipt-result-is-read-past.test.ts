// A stranger's TRX transfer whose memo is H's LCP string, in the Tron search's range (the profile
// x402-exact-tron-lcp-trc20-memo, rule 8, Succeeded). java-tron sets no receipt result for a transaction that runs no
// contract code, a TransferContract among them, so the node's gettransactioninfobyid answer for it has no
// receipt.result; and java-tron puts such a transaction in a block only where it ran. The search looks up the receipt of
// every transaction in its range whose memo is H's LCP string: a read that required a receipt result ended the search
// at the transfer, unreadable, unparseable, at the call that begins there, at every call, so anyone could make the
// payment unreadable with one transfer. The transfer is read as java-tron defines it, succeeded, named as the read
// classifies it, and the search reads on to the act after it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hash, toLcpString, type AtrHash } from "../src/core.js";
import { isRefusal } from "../src/refusal.js";
import { exactTronMemo, tronAddress, type TronInfo, type TronLevel, type TronReader, type TronRef } from "../src/tron.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-tron-lcp-trc20-memo.json", import.meta.url), "utf8"));
const REF: TronRef = V.V4.ref;
const H: AtrHash = V.fixed.H;
const AFTER = 86542790n;
const SOLID = 86542795n;
const HEAD = 86542797n;
// Past the presented transaction's expiration by two slots, so that only a failed answer is left to decide and the read
// makes its search.
const NOW = 1790300730000n;
/** The stranger: V5's, 0x41 and twenty 0x22 bytes, in base58check as V5's vectors name it. */
const STRANGER = "TD5gsCwxykWsLN9aPrq2TAfNjByuZKYp4E";
const blockId = (n: bigint): `0x${string}` => `0x${n.toString(16).padStart(16, "0")}${"ab".repeat(24)}`;
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const hexOf = (b: Uint8Array) => Buffer.from(b).toString("hex");
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));
const utf8 = (s: string) => new TextEncoder().encode(s);

const varint = (n: bigint): number[] => {
  const out: number[] = [];
  let v = n;
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  return [...out, Number(v)];
};
const field = (no: number, b: Uint8Array | readonly number[]): number[] => [(no << 3) | 2, ...varint(BigInt(b.length)), ...b];
const int = (no: number, v: bigint): number[] => [no << 3, ...varint(v)];

async function address(base58: string): Promise<Uint8Array> {
  const a = await tronAddress(base58);
  if (isRefusal(a)) throw new Error(a.code);
  return a;
}

/**
 * The stranger's TRX transfer, `Transaction.raw` as java-tron writes it (`Tron.proto`): V2's reference block, expiration
 * and memo, H's LCP string, with one contract, of type 1, `TransferContract`, of 1 sun from the stranger to payTo, no
 * fee_limit, and a timestamp 2 ms after V2's.
 */
async function trxTransfer(): Promise<string> {
  const transfer = [...field(1, await address(STRANGER)), ...field(2, await address(V.fixed.O.payTo)), ...int(3, 1n)];
  const parameter = [...field(1, utf8("type.googleapis.com/protocol.TransferContract")), ...field(2, transfer)];
  const contract = [...int(1, 1n), ...field(2, parameter)];
  return hexOf(
    Uint8Array.from([
      ...field(1, bytes("89ad")),
      ...field(4, bytes("7d1ddbe0b0adbe87")),
      ...int(8, 1790300724000n),
      ...field(10, utf8(toLcpString(H))),
      ...field(11, contract),
      ...int(14, 1790300664002n),
    ]),
  );
}

describe("a stranger's TRX transfer carrying H, whose receipt has no result, in the Tron search's range", () => {
  it("is read as succeeded and named, and the search reads on past it and settles on the act after it", async () => {
    const trx = await trxTransfer();
    // The transfer is V5's, and the stranger 0x41 and twenty 0x22 bytes.
    expect(trx).toBe(V.V5.transactions["trx-transfer"]);
    expect(hexOf(await address(STRANGER))).toBe(`41${"22".repeat(20)}`);
    const trxId = await hash(bytes(trx));
    const resigned: string = V.V5.transactions.resigned;
    const resignedId = await hash(bytes(resigned));
    // The receipts the node gives: the transfer's as java-tron answers it, with no result; the act's, V5's.
    const receipts = new Map<string, TronInfo>([
      [trxId, { blockNumber: 86542791n, logs: [] }],
      [resignedId, { blockNumber: 86542792n, result: "SUCCESS", logs: V.V5.status[1].receipts.resigned.logs }],
    ]);
    const blocks = new Map<bigint, string[]>([
      [86542791n, [trx]],
      [86542792n, [resigned]],
    ]);
    const top = { solid: SOLID, head: HEAD };
    const block = (n: bigint) => ({ blockId: blockId(n), number: n, parentHash: blockId(n - 1n), transactions: blocks.get(n) ?? [] });
    const asked: string[] = [];
    const looked: string[] = [];
    const reader: TronReader = {
      network: REF.network,
      info: async (txid, _level) => {
        looked.push(txid);
        return receipts.get(txid) ?? { notFound: true, timestamp: NOW };
      },
      transaction: async () => null,
      now: async (level: TronLevel) => ({ number: top[level], blockId: blockId(top[level]), timestamp: NOW }),
      blocks: async (start, end, level) => {
        asked.push(`${level} ${start}`);
        const out = [];
        for (let n = start; n < end && n <= top[level]; n++) out.push(block(n));
        return { head: top[level], blocks: out };
      },
      block: async (n, level) => ({ block: n <= top[level] ? block(n) : null }),
    };

    const issued: TronRef = { ...REF, position: { number: AFTER, hash: blockId(AFTER).slice(2) } };
    const got = await exactTronMemo.status(issued, reader, { act: "payment", finality: "solidified" });

    // The exercise: the presented transaction looked up at both levels and absent, the search asked for the block
    // holding the transfer, and the transfer's receipt looked up.
    expect(asked[0]).toBe(`solid ${AFTER + 1n}`);
    expect(looked.slice(0, 3)).toEqual([REF.txid, REF.txid, trxId]);
    // The answer the rules give: the payer's act over H to payTo, in a block at the solidified head, settled
    // (read-status rule 24), not the payment presented; the transfer, which succeeded, carries H and is not the act, a
    // foreign item, other-signer, its owner being neither the payer nor the payee (rules 14 and 21), named with its
    // block, its owner as the signer and Permission_id 0, the authority of a contract that names none; its receipt holds
    // no Transfer log and its call is no transfer of zero, so it moved nothing the read names (the profile, rule 8,
    // What moved and Who signed).
    expect(plain(got)).toEqual({
      state: "settled",
      transaction: resignedId,
      position: "86542792",
      finality: "solidified",
      moved: [
        {
          asset: REF.asset,
          amount: "10000",
          to: "0x41209693bc6afc0c5328ba36faf03c514ef312287c",
          transaction: resignedId,
          place: 0,
        },
      ],
      signer: REF.payer,
      authority: "Permission_id 0",
      presented: "no",
      foreign: [
        { transaction: trxId, position: "86542791", signer: STRANGER, authority: "Permission_id 0", moved: [], reason: "other-signer" },
      ],
    });
    // The search reached the act: its receipt was looked up after the transfer's.
    expect(looked.slice(3)).toEqual([resignedId]);
  });
});
