// The `x402/exact/eip155/eip3009` read of a payment the payer made twice under one H, each authorization on its own
// EIP-3009 token: H is the nonce, single-use only on the token it is used on, so the payer can sign it on a second
// token and both land. Read by the authorization the reference names (`byAuthorization`), the answer is the payment's
// own use on the asset, never the other token's. On a constructed endpoint (evm-chain.ts); the signatures, calls and
// topics come from viem 2.57.4, an outside encoder: `signTypedData`, `encodeFunctionData` and `encodeEventTopics` over
// the EIP-3009 function and events as FiatTokenV2_2 publishes them (circlefin/stablecoin-evm, contracts/v2/EIP3009.sol).
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi, type Hex as ViemHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm.js";
import { exactEip3009 } from "../src/x402.js";
import { abiStringOf, readerOf, wordOf, type Chain, type ChainTx } from "./evm-chain.js";

const EIP3009_ABI = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

// Hardhat's first and second development keys: published test keys that hold nothing.
const payer = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const payee = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

const NETWORK = "eip155:84532" as const;
const CHAIN_ID = 84532;
const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
/** A second EIP-3009 token on the chain, as EURC beside USDC: its own contract and its own domain. */
const OTHER_TOKEN = "0x00000000000000000000000000000000000c0de1" as Hex;
const PAYER = payer.address.toLowerCase() as Hex;
const PAYEE = payee.address.toLowerCase() as Hex;
const H = `0x${"ba".repeat(32)}` as Hex;
const VALUE = 10_000n;
const VALID_BEFORE = 1_790_000_060n;
const BASE = 1_000n;
/** The first payment, under H on the other token; the second, under H on the asset. */
const FIRST = `0x${"11".repeat(32)}` as Hex;
const SECOND = `0x${"22".repeat(32)}` as Hex;

/** The second payment's reference, as `reference` writes it from the payment presented. */
const ref = {
  network: NETWORK,
  payee: PAYEE,
  h: H,
  asset: ASSET,
  payer: PAYER,
  validBefore: VALID_BEFORE.toString(),
  presented: { token: ASSET, from: PAYER, to: PAYEE, value: VALUE.toString(), nonce: H },
};
const byAuthorization = { ...ref, byAuthorization: true };
const query = { act: "payment", finality: "finalized", after: BASE } as const;

/** The authorization from `from` under H, signed by `signer` in the domain of `contract` ("USDC", "2"). */
async function useCall(signer: typeof payer, contract: Hex, from: Hex = PAYER): Promise<Hex> {
  const message = { from: from as ViemHex, to: PAYEE as ViemHex, value: VALUE, validAfter: 0n, validBefore: VALID_BEFORE, nonce: H };
  const sig = (
    await signer.signTypedData({ domain: { name: "USDC", version: "2", chainId: CHAIN_ID, verifyingContract: contract }, types: TYPES, primaryType: "TransferWithAuthorization", message })
  ).slice(2);
  return encodeFunctionData({
    abi: EIP3009_ABI,
    functionName: "transferWithAuthorization",
    args: [message.from, message.to, message.value, message.validAfter, message.validBefore, message.nonce, Number.parseInt(sig.slice(128, 130), 16), `0x${sig.slice(0, 64)}`, `0x${sig.slice(64, 128)}`],
  }) as Hex;
}

/** The two logs a use emits on `contract`: `AuthorizationUsed(from, H)` and `Transfer(from, payee, value)`. */
function useLogs(contract: Hex, from: Hex = PAYER) {
  const used = encodeEventTopics({ abi: EIP3009_ABI, eventName: "AuthorizationUsed", args: { authorizer: from, nonce: H } });
  const transfer = encodeEventTopics({ abi: EIP3009_ABI, eventName: "Transfer", args: { from, to: PAYEE } });
  return [
    { address: contract, topics: used as Hex[], data: "0x" as Hex },
    { address: contract, topics: transfer as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [VALUE]) as Hex },
  ];
}

/** The first payment: the payer's use of H on the other token, at BASE+10. */
async function first(): Promise<ChainTx> {
  return { hash: FIRST, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: await useCall(payer, OTHER_TOKEN) };
}
/** The second payment: the payer's use of H on the asset, at `block`. */
async function second(block: bigint): Promise<ChainTx> {
  return { hash: SECOND, block, status: 1, logs: useLogs(ASSET), to: ASSET, input: await useCall(payer, ASSET) };
}

/**
 * A ledger with heads at BASE+40/45/50 (or `heads`), each block's time before `validBefore`: the payer's H reads used on
 * the asset from block `usedFrom`, never where undefined; the other token states its name and version.
 */
function chainWith(txs: ChainTx[], usedFrom?: bigint, heads = { finalized: BASE + 40n, safe: BASE + 45n, latest: BASE + 50n }): Chain {
  return {
    network: NETWORK,
    heads,
    time: (b) => 1_700_000_000n + b,
    txs,
    call: async (to, data, block) => {
      if (data.startsWith("0xe94a0102")) return wordOf(to.toLowerCase() === ASSET && usedFrom !== undefined && block >= usedFrom ? 1n : 0n);
      if (data === "0x06fdde03") return abiStringOf("USDC");
      if (data === "0x54fd4d50") return abiStringOf("2");
      throw new Error("execution reverted");
    },
  };
}

describe("x402/exact/eip155/eip3009 read by its authorization: two payments of the payer under one H on two tokens", () => {
  it("settles on the payment's own use on the asset, presented, where the payer's use of H on another token landed first", async () => {
    const chain = chainWith([await first(), await second(BASE + 20n)], BASE + 20n);
    expect(await exactEip3009.status(byAuthorization as never, readerOf(chain), query)).toEqual(
      expect.objectContaining({ state: "settled", transaction: SECOND, finality: "finalized", presented: "yes", foreign: [] }),
    );
  });

  it("is pending instrument-live, never settled on the other token's use, where the payment presented was never sent", async () => {
    const chain = chainWith([await first()]);
    // The search read to the latest head answers the block after the final head, from which the next call reads on.
    expect(await exactEip3009.status(byAuthorization as never, readerOf(chain), query)).toEqual({
      state: "pending",
      reason: "instrument-live",
      search: { block: chain.heads.finalized + 1n },
      foreign: [],
    });
  });

  it("settles on the payment's own use once it lands late, read again from the same position", async () => {
    const before = chainWith([await first()]);
    expect(await exactEip3009.status(byAuthorization as never, readerOf(before), query)).toMatchObject({ state: "pending", reason: "instrument-live" });
    const after = chainWith([await first(), await second(BASE + 30n)], BASE + 30n);
    expect(await exactEip3009.status(byAuthorization as never, readerOf(after), query)).toMatchObject({ state: "settled", transaction: SECOND, presented: "yes" });
  });

  it("settles on the payment's own use where the caller names the other token's transaction as its own", async () => {
    // A name is no exception: the payment's own use always consumed the asset's nonce, so a named transaction that did
    // not is not the payment, and decides nothing.
    const chain = chainWith([await first(), await second(BASE + 20n)], BASE + 20n);
    const a = await exactEip3009.status({ ...byAuthorization, transaction: FIRST } as never, readerOf(chain), query);
    expect(a).toEqual(expect.objectContaining({ state: "settled", transaction: SECOND, presented: "yes", foreign: [] }));
  });

  // A node one block behind at the call that matters: the asset's use is mined at the latest head and not yet at the
  // finalized block the read answers by, so the read waits on it, and the earlier use on the other token, which is
  // finalized, never answers in its place.
  it("is pending below-mark on the payment's own use where the node's finalized block is one behind it, never settled on the other token's", async () => {
    const heads = { finalized: BASE + 19n, safe: BASE + 19n, latest: BASE + 20n };
    const chain = chainWith([await first(), await second(BASE + 20n)], BASE + 20n, heads);
    expect(await exactEip3009.status(byAuthorization as never, readerOf(chain), query)).toMatchObject({ state: "pending", reason: "below-mark", transaction: SECOND });
  });

  // A node that does not yet hold the block the second payment is in: its latest head is one below it. Nothing on the
  // asset reads used, and the other token's use decides nothing.
  it("is pending instrument-live where the node's latest head is one below the payment's own block", async () => {
    const heads = { finalized: BASE + 19n, safe: BASE + 19n, latest: BASE + 19n };
    const chain = chainWith([await first(), await second(BASE + 20n)], BASE + 20n, heads);
    expect(await exactEip3009.status(byAuthorization as never, readerOf(chain), query)).toEqual({
      state: "pending",
      reason: "instrument-live",
      search: { block: BASE + 20n },
      foreign: [],
    });
  });

  it("names another token's use of H that the caller gave, as given", async () => {
    const chain = chainWith([await first()]);
    const a = await exactEip3009.status(byAuthorization as never, readerOf(chain), { ...query, others: [{ transaction: FIRST }] } as never);
    expect(a).toEqual({
      state: "pending",
      reason: "instrument-live",
      search: { block: chain.heads.finalized + 1n },
      foreign: [expect.objectContaining({ transaction: FIRST, reason: "given", position: BASE + 10n })],
    });
  });

  it("refuses a byAuthorization that is not a boolean: unreadable unparseable, with nothing read", async () => {
    const reader = readerOf(chainWith([await first()]));
    expect(await exactEip3009.status({ ...ref, byAuthorization: "yes" } as never, reader, query)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(reader.asked).toEqual([]);
  });

  // The read made without the authorization (profile rule 13): the payer's use of H on another token is the act asked
  // about, whatever asset it moved, and the first by block is answered.
  it("settles on the first use by block, on the other token, presented no, where the caller does not read by the authorization", async () => {
    const both = chainWith([await first(), await second(BASE + 20n)], BASE + 20n);
    expect(await exactEip3009.status(ref as never, readerOf(both), query)).toMatchObject({ state: "settled", transaction: FIRST, presented: "no" });
    expect(await exactEip3009.status(ref as never, readerOf(chainWith([await first()])), query)).toMatchObject({ state: "settled", transaction: FIRST, presented: "no" });
  });
});
