// The payer's TRC-10 transfer whose memo is H's LCP string, in the Tron search's range (the profile
// x402-exact-tron-lcp-trc20-memo, rule 8, Who signed). A `TransferAssetContract` names its owner in its field 2,
// `owner_address`, after `asset_name` in field 1 (java-tron at 4e8389f1,
// protocol/src/main/protos/core/contract/asset_issue_contract.proto:36-41), and java-tron reads every contract's owner
// from its `owner_address` field (TransactionCapsule.getOwner). The read took field 1 for every contract that is not
// the form's, so it read the token's id as the transfer's owner: it named the payer's own transfer of another kind as
// another signer's, signed by the token id. It is the payer's act of another kind than the leg's, a foreign item,
// other-kind (read-status rule 14), named on the answer with the payer as its signer.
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
/** A TRC-10 token id, as `asset_name` holds it once ALLOW_SAME_TOKEN_NAME is active (asset_issue_contract.proto:37). */
const TOKEN_ID = "1002000";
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
 * The payer's TRC-10 transfer, `Transaction.raw` as java-tron writes it (`Tron.proto`): V2's reference block,
 * expiration and memo, H's LCP string, with one contract, of type 2, `TransferAssetContract`, of 1 unit of the token
 * from the payer to payTo, no fee_limit, and a timestamp 3 ms after V2's.
 */
async function trc10Transfer(): Promise<string> {
  const transfer = [...field(1, utf8(TOKEN_ID)), ...field(2, await address(REF.payer)), ...field(3, await address(V.fixed.O.payTo)), ...int(4, 1n)];
  const parameter = [...field(1, utf8("type.googleapis.com/protocol.TransferAssetContract")), ...field(2, transfer)];
  const contract = [...int(1, 2n), ...field(2, parameter)];
  return hexOf(
    Uint8Array.from([
      ...field(1, bytes("89ad")),
      ...field(4, bytes("7d1ddbe0b0adbe87")),
      ...int(8, 1790300724000n),
      ...field(10, utf8(toLcpString(H))),
      ...field(11, contract),
      ...int(14, 1790300664003n),
    ]),
  );
}

/** A node whose blocks after `AFTER` hold `blocks`, linked, answering each receipt `receipts` gives. */
function nodeWith(blocks: Map<bigint, string[]>, receipts: Map<string, TronInfo>): { reader: TronReader; looked: string[] } {
  const top = { solid: SOLID, head: HEAD };
  const block = (n: bigint) => ({ blockId: blockId(n), number: n, parentHash: blockId(n - 1n), transactions: blocks.get(n) ?? [] });
  const looked: string[] = [];
  const reader: TronReader = {
    network: REF.network,
    info: async (txid) => {
      looked.push(txid);
      return receipts.get(txid) ?? { notFound: true, timestamp: NOW };
    },
    transaction: async () => null,
    now: async (level: TronLevel) => ({ number: top[level], blockId: blockId(top[level]), timestamp: NOW }),
    blocks: async (start, end, level) => {
      const out = [];
      for (let n = start; n < end && n <= top[level]; n++) out.push(block(n));
      return { head: top[level], blocks: out };
    },
    block: async (n, level) => ({ block: n <= top[level] ? block(n) : null }),
  };
  return { reader, looked };
}

const Q = { act: "payment", finality: "solidified" } as const;
/** The reference with the position at issue its option states: block `AFTER` and its `blockID`, with no 0x. */
const AT: TronRef = { ...REF, position: { number: AFTER, hash: blockId(AFTER).slice(2) } };

describe("the payer's TRC-10 transfer carrying H, in the Tron search's range", () => {
  it("is named as the payer's act of another kind, other-kind, on the answer settled on the act after it and on the search read whole", async () => {
    const trc10 = await trc10Transfer();
    const trc10Id = await hash(bytes(trc10));
    const resigned: string = V.V5.transactions.resigned;
    const resignedId = await hash(bytes(resigned));
    // A transaction that runs no contract code has no receipt result in java-tron's answer (the profile, rule 8).
    const receipts = new Map<string, TronInfo>([
      [trc10Id, { blockNumber: AFTER + 1n, logs: [] }],
      [resignedId, { blockNumber: AFTER + 2n, result: "SUCCESS", logs: V.V5.status[1].receipts.resigned.logs }],
    ]);
    // The item: the payer's transfer of 1 unit of the token to payTo, named with the payer, its owner_address, as its
    // signer, and Permission_id 0, the authority of a contract that names none; it moved nothing the read names.
    const item = { transaction: trc10Id, position: (AFTER + 1n).toString(), signer: REF.payer, authority: "Permission_id 0", moved: [], reason: "other-kind" };

    const settles = nodeWith(new Map([[AFTER + 1n, [trc10]], [AFTER + 2n, [resigned]]]), receipts);
    const settled = await exactTronMemo.status(AT, settles.reader, Q);
    // The exercise: the presented transaction looked up at both levels, then the transfer's receipt and the act's.
    expect(settles.looked).toEqual([REF.txid, REF.txid, trc10Id, resignedId]);
    expect(plain(settled)).toMatchObject({ state: "settled", transaction: resignedId, presented: "no", foreign: [item] });

    const alone = nodeWith(new Map([[AFTER + 1n, [trc10]]]), receipts);
    const whole = await exactTronMemo.status(AT, alone.reader, Q);
    expect(alone.looked).toEqual([REF.txid, REF.txid, trc10Id]);
    // Read to the head with no act found, the search proves no absence (the profile, rule 8): absence-unproven, at the
    // solidified head, naming the transfer.
    expect(plain(whole)).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      search: { number: SOLID.toString(), blockId: blockId(SOLID) },
      foreign: [item],
    });
  });
});
