// x402/exact/eip155/permit2: Permit2's `invalidateUnorderedNonces` ORs a mask into the owner's bitmap and does not
// revert on a bit already set (Uniswap/permit2, src/SignatureTransfer.sol), so the payer's invalidation of the word
// holding H consumed H's bit only where the bit was unset before it. A signature transfer reverts on a set bit
// (`_useUnorderedNonce`), so a proxy call that moved the payer's tokens under nonce H consumed the bit itself. Read
// through an endpoint whose `eth_getLogs` leaves the act's `Transfer` out, as a node behind the range or an index with a
// hole answers it. Constructed ledger (eip155-tempo-mpp-ledger.ts); calls and logs encoded with viem 2.57.4.
import { concat, encodeAbiParameters, encodeEventTopics, keccak256, pad, parseAbi, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { ReaderError, type Hex } from "../src/evm.js";
import type { EvmQuery } from "../src/internal/evm.js";
import { permit2ExactRead } from "../src/internal/evm-x402-reads.js";
import { ledgerReader, type LedgerSpec } from "./eip155-tempo-mpp-ledger.js";
import { issuedAt } from "./evm-blocks.js";

const ABI = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const NETWORK = "eip155:84532" as const;
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3" as Hex;
const EXACT_PROXY = "0x402085c248eea27d92e8b30b2c58ed07f9e20001" as Hex;
const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const PAYER = `0x${"a1".repeat(20)}` as Hex;
const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
const ELSEWHERE = "0x00000000000000000000000000000000000e15e1" as Hex;
const H = `0x${"e1".repeat(31)}07` as Hex;
/** Blocks are 1000 + 12 s apart: the final head, block 40, at 1480 s, is past the permit's deadline. */
const DEADLINE = 1400n;
const HEADS = { finalized: 40n, safe: 45n, latest: 50n };
const INVALIDATION_TOPIC = keccak256(toHex("UnorderedNonceInvalidation(address,uint256,uint256)"));
const w = (x: bigint | Hex): Hex => (typeof x === "bigint" ? pad(toHex(x), { size: 32 }) : pad(x, { size: 32 }));
const query: EvmQuery<unknown> = { act: "payment", finality: "finalized" };
const ref = {
  network: NETWORK,
  payee: PAYEE,
  h: H,
  asset: ASSET,
  payer: PAYER,
  deadline: DEADLINE.toString(),
  presented: { token: ASSET, amount: "1000", nonce: H, deadline: DEADLINE.toString(), spender: EXACT_PROXY, owner: PAYER, to: PAYEE, validAfter: "0" },
};

/** The exact proxy's settle under nonce H at `block`, moving 1000 of the asset from the payer to `to`. */
function settle(hash: Hex, block: bigint, to: Hex) {
  return {
    hash,
    block,
    status: 1 as const,
    from: `0x${"fa".repeat(20)}` as Hex,
    to: EXACT_PROXY,
    // selector 0x13cd3b53, then token, amount, nonce, deadline, owner, to, validAfter, and an empty signature
    input: concat(["0x13cd3b53", w(ASSET), w(1000n), w(H), w(DEADLINE), w(PAYER), w(to), w(0n), w(0x100n), w(0n)]),
    logs: [{ address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: PAYER, to } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [1000n]) }],
  };
}
const ACT = settle(`0x${"a7".repeat(32)}`, 20n, PAYEE);
/** The payer's invalidation of the word holding H's bit, at `block`. */
function invalidation(block: bigint) {
  return {
    hash: `0x${"1b".repeat(32)}` as Hex,
    block,
    status: 1 as const,
    from: PAYER,
    to: PERMIT2,
    input: "0x" as Hex,
    logs: [{ address: PERMIT2, topics: [INVALIDATION_TOPIC, w(PAYER)], data: concat([w(BigInt(H) >> 8n), w(1n << (BigInt(H) & 0xffn))]) }],
  };
}

/** `nonceBitmap(payer, word)`: H's bit set from `from`, each read's block recorded. */
function bitmap(from: bigint, read: bigint[]): NonNullable<LedgerSpec["call"]> {
  return (_to, data, block) => {
    if (!data.startsWith("0x4fe02b44")) throw new ReaderError("transport", "no such call");
    read.push(block);
    return w(block >= from ? 1n << (BigInt(H) & 0xffn) : 0n);
  };
}

/** The ledger's reader, its `eth_getLogs` leaving out the transactions `omit` names. */
function holed(spec: LedgerSpec, omit: Hex[]) {
  const whole = ledgerReader(spec);
  return { ...whole, logs: async (f: Parameters<typeof whole.logs>[0]) => (await whole.logs(f)).filter((e) => !omit.includes(e.transactionHash.toLowerCase() as Hex)) };
}

describe("x402/exact/eip155/permit2: an invalidation of the word holding H's bit", () => {
  it("control, a whole listing: settled on the act, the invalidation after it named as of another kind", async () => {
    const read: bigint[] = [];
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [ACT, invalidation(30n)], call: bitmap(20n, read) };
    expect(await permit2ExactRead(issuedAt(ref as never, 10n), ledgerReader(spec), query)).toMatchObject({ state: "settled", transaction: ACT.hash });
  });

  it("after the act, which the listing leaves out, took nothing: the bit read set before its block, search-incomplete", async () => {
    const read: bigint[] = [];
    const inv = invalidation(30n);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [ACT, inv], call: bitmap(20n, read) };
    const a = await permit2ExactRead(issuedAt(ref as never, 10n), holed(spec, [ACT.hash]), query);
    // The exercise: the bit was read at the block before the invalidation's.
    expect(read).toContain(29n);
    // The value reads consumed and the search has not found what consumed it (read-status rule 23).
    expect(a).toMatchObject({ state: "pending", reason: "search-incomplete" });
  });

  it("with the bit unset before its block, took it within that block, which no read of state shows was by the invalidation: absence-unproven", async () => {
    const read: bigint[] = [];
    const inv = invalidation(30n);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [inv], call: bitmap(30n, read) };
    const a = await permit2ExactRead(issuedAt(ref as never, 10n), ledgerReader(spec), query);
    expect(read).toContain(29n);
    // A transaction before it in block 30, the act among them, may have taken the bit: no `failed` (read-status rule 25).
    expect(a).toMatchObject({ state: "pending", reason: "absence-unproven" });
  });

  it("control: a proxy call of the payer's under H to another account took the bit itself, which proves absence: instrument-consumed", async () => {
    const read: bigint[] = [];
    const other = settle(`0x${"b7".repeat(32)}`, 20n, ELSEWHERE);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [other], call: bitmap(20n, read) };
    const a = await permit2ExactRead(issuedAt(ref as never, 10n), ledgerReader(spec), query);
    expect(read).toEqual(expect.arrayContaining([19n, 20n]));
    expect(a).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: other.hash, carries: "other-account" });
  });

  it("control: the bit unset at the final mark and at the latest head, the deadline passed, proves absence: instrument-unused", async () => {
    const read: bigint[] = [];
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: bitmap(1_000n, read) };
    const a = await permit2ExactRead(issuedAt(ref as never, 10n), ledgerReader(spec), query);
    expect(read).toEqual([HEADS.finalized, HEADS.latest]);
    expect(a).toMatchObject({ state: "failed", reason: "instrument-unused" });
  });
});
