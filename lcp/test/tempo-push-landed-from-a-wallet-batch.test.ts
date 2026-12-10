// A Tempo charge paid by push from a JSON-RPC wallet: stock mppx 0.22.10 sends the calls through EIP-5792
// `wallet_sendCalls`, `atomicRequired` where there is more than one, as there is for every split-memo charge (the primary
// and the split carrying H) (wevm/mppx `mppx@0.22.10` src/tempo/client/Charge.ts:493-527), and the wallet chooses the
// transaction. One that does not build a `0x76` lands the batch through its account's EIP-7702 delegate: a transaction
// of another type, signed and sent by the payer, whose calldata the delegate's ABI encodes and whose receipt shows the
// TIP-20 transfers from the payer's account (tempoxyz/tempo `tempo/v1.19.3` crates/primitives/src/transaction/
// envelope.rs:48-67; crates/precompiles/src/tip20/mod.rs:1046-1062). The stock server reads such a push from its receipt
// alone (src/tempo/server/Charge.ts:359-393). bound refused it, tempo/tx-malformed, reading only a 0x76 or 0x78.
// Each transaction here is a real signature by a published Anvil development key over a constructed EIP-1559
// transaction to the payer's own address, its receipt's logs constructed.
import { readFileSync } from "node:fs";
import { encodeAbiParameters, keccak256, serializeTransaction, type Hex as ViemHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { addressWord, bytesOf, hexOf, uintWord, type Hex } from "../src/evm-abi.js";
import type { EvmLog } from "../src/evm.js";
import { TRANSFER_TOPIC } from "../src/internal/evm.js";
import { FETCHED } from "../src/mpp-challenge.js";
import { tempoSplitMemoPush } from "../src/mpp-tempo.js";
import { TRANSFER_WITH_MEMO_SELECTOR, TRANSFER_WITH_MEMO_TOPIC } from "../src/tempo.js";
import { tempoLedgerReader } from "./eip155-tempo-mpp-tempo-ledger.js";
import { DEV_KEY } from "./eip155-tempo-mpp-split-oracle.js";

const SPLIT = JSON.parse(readFileSync(new URL("../vectors/mpp-charge-tempo-split-memo.json", import.meta.url), "utf8"));
const f = SPLIT.push;
const credential = JSON.parse(Buffer.from(f.authorization.replace(/^Payment /, ""), "base64url").toString("utf8"));
const request = JSON.parse(Buffer.from(f.placed.request, "base64url").toString("utf8")) as {
  amount: string;
  currency: Hex;
  recipient: Hex;
};
const H = SPLIT.fixed.H as Hex;
/** Anvil's published development key #1, an account that is not the payer. */
const OTHER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const PAYER = privateKeyToAccount(DEV_KEY).address.toLowerCase() as Hex;
const RELAYER = privateKeyToAccount(OTHER_KEY).address.toLowerCase() as Hex;
/** The stock client's primary transfer's memo, MPP's attribution memo, as the push vector's transaction carries it. */
const ATTRIBUTION = `0x${f.fetched.raw.slice(f.fetched.raw.indexOf("ef1ed712"), f.fetched.raw.indexOf("ef1ed712") + 64)}` as Hex;
const word = (h: string): Hex => hexOf(addressWord(h as Hex));
const memoCall = (to: Hex, amount: bigint, memo: Hex): Hex =>
  `${TRANSFER_WITH_MEMO_SELECTOR}${word(to).slice(2)}${hexOf(uintWord(amount)).slice(2)}${memo.slice(2)}` as Hex;

/** The batch the wallet's delegate runs: the primary transfer and the split carrying `memo`, as (target, value, data) calls. */
function batch(memo: Hex): ViemHex {
  const calls = [
    [request.currency, 0n, memoCall(request.recipient, BigInt(request.amount) - 1n, ATTRIBUTION)],
    [request.currency, 0n, memoCall(request.recipient, 1n, memo)],
  ] as const;
  // A wallet delegate's batch call, its selector the delegate's own; lcp reads none of it but H's bytes.
  return `0x34fcd5be${encodeAbiParameters([{ type: "tuple[]", components: [{ type: "address" }, { type: "uint256" }, { type: "bytes" }] }], [calls as never]).slice(2)}`;
}
/** The receipt's logs: each transfer from `from` with its `Transfer` and `TransferWithMemo`, the split's memo `memo`. */
function logs(from: Hex, memo: Hex): EvmLog[] {
  const transfer = (amount: bigint, m: Hex): EvmLog[] => [
    { address: request.currency, topics: [TRANSFER_TOPIC, word(from), word(request.recipient)], data: hexOf(uintWord(amount)) },
    { address: request.currency, topics: [TRANSFER_WITH_MEMO_TOPIC, word(from), word(request.recipient), m], data: hexOf(uintWord(amount)) },
  ];
  return [...transfer(BigInt(request.amount) - 1n, ATTRIBUTION), ...transfer(1n, memo)];
}
/** An EIP-1559 transaction signed by `key`, to the payer's own address, with `data`, nonce 5, on the challenge's chain. */
async function signed(key: ViemHex, data: ViemHex): Promise<{ raw: Hex; hash: Hex; payload: Hex }> {
  const tx = { type: "eip1559", chainId: 42431, nonce: 5, to: PAYER, data, gas: 200_000n, maxFeePerGas: 20_000_000_000n, maxPriorityFeePerGas: 0n } as const;
  const raw = (await privateKeyToAccount(key).signTransaction(tx)) as Hex;
  return { raw, hash: keccak256(raw) as Hex, payload: keccak256(serializeTransaction(tx)) as Hex };
}
/** The push credential naming `t`, with its signed bytes and receipt logs as `fetchPresented` writes them. */
const landed = (t: { raw: Hex; hash: Hex }, l: EvmLog[]) => ({
  ...structuredClone(credential),
  payload: { type: "hash", hash: t.hash },
  [FETCHED]: { transaction: t.hash, blockNumber: 17n, logs: l, raw: t.raw },
});

describe("mpp/charge/tempo/split-memo/push: a push that landed as a wallet's batch, a transaction of another type", () => {
  it("bound gives H, and reference names the payer, the protocol nonce it signed and the named transaction", async () => {
    const t = await signed(DEV_KEY, batch(H));
    const c = landed(t, logs(PAYER, H));
    expect(await tempoSplitMemoPush.bound(c)).toBe(H);
    expect(await tempoSplitMemoPush.reference(landed(t, logs(PAYER, H)), f.placed)).toEqual({
      network: "eip155:42431",
      payer: PAYER,
      payee: request.recipient.toLowerCase(),
      currency: request.currency.toLowerCase(),
      h: H,
      nonce: { key: "0", value: "5" },
      signed: t.payload,
      named: t.hash,
    });
  });

  it("one another account sent, moving the payer's funds as a relayer or a bundler does, is not the payer's own: tempo/memo-not-bound", async () => {
    const t = await signed(OTHER_KEY, batch(H));
    expect(await tempoSplitMemoPush.bound(landed(t, logs(PAYER, H)))).toEqual({ refused: true, code: "tempo/memo-not-bound" });
    // Its sender's own transfer carrying H would be the relayer's, not the payer's.
    expect(RELAYER).not.toBe(PAYER);
  });

  it("one whose signed bytes do not hold H, H logged by a contract it reached, is tempo/memo-not-bound", async () => {
    const t = await signed(DEV_KEY, batch(`0x${"00".repeat(32)}`));
    expect(await tempoSplitMemoPush.bound(landed(t, logs(PAYER, H)))).toEqual({ refused: true, code: "tempo/memo-not-bound" });
  });

  it("one signed for another chain is tempo/tx-malformed; two transfers carrying H are tempo/ambiguous", async () => {
    const other = { type: "eip1559", chainId: 4217, nonce: 5, to: PAYER, data: batch(H), gas: 200_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n } as const;
    const raw = (await privateKeyToAccount(DEV_KEY).signTransaction(other)) as Hex;
    expect(await tempoSplitMemoPush.bound(landed({ raw, hash: keccak256(raw) as Hex }, logs(PAYER, H)))).toEqual({ refused: true, code: "tempo/tx-malformed" });
    const t = await signed(DEV_KEY, batch(H));
    expect(await tempoSplitMemoPush.bound(landed(t, [...logs(PAYER, H), ...logs(PAYER, H).slice(2)]))).toEqual({ refused: true, code: "tempo/ambiguous" });
  });

  it("status settles on it: the payer's own transaction over its protocol nonce, read as it landed", async () => {
    const t = await signed(DEV_KEY, batch(H));
    const ref = await tempoSplitMemoPush.reference(landed(t, logs(PAYER, H)), f.placed);
    if ("refused" in ref) throw new Error(ref.code);
    const reader = tempoLedgerReader({
      network: "eip155:42431",
      heads: { latest: 20n, safe: 20n, finalized: 20n },
      txs: [{ hash: t.hash, block: 17n, status: 1, from: PAYER, to: PAYER, input: "0x", logs: logs(PAYER, H), raw: t.raw }],
      consumed: [{ value: { sender: PAYER, key: 0n, nonce: 5n, signed: t.payload, validBefore: null }, from: 17n }],
    });
    const answer = await tempoSplitMemoPush.status(ref, reader, { act: "payment", finality: "finalized", search: { block: 10n } });
    expect(answer).toMatchObject({ state: "settled", transaction: t.hash, presented: "yes" });
    expect(bytesOf(t.raw)![0]).toBe(0x02);
  });
});
