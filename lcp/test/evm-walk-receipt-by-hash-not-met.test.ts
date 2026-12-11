// A transaction a read classes by its receipt read by its hash (`eth_getTransactionReceipt`), the block walk not having
// met it, on five of the EVM pairings the walk serves (the profile eip155-block-walk, rule 8): x402/exact/eip155/eip3009,
// ap2/checkout-mandate/x402, mpp/charge/evm/authorization, mpp/charge/usdc/evm and mpp/charge/evm/permit2. An endpoint's
// receipt index can keep the receipt of a block a reorganisation replaced, or answer an edited one. Here the act's
// transaction, or one the reference names, never landed: no block holds it, and the value reads unconsumed at both heads.
// Its receipt by hash states it landed at a block below the final head, in a block the walk read, in a block an earlier
// call's walk read, below the position given, or above the latest head. Before lcp 0.9.0's fix the EVM reads kept what
// that lookup gave: a wrong `settled`, a wrong `failed`, `instrument-consumed`, and a wrong `failed`, `before-position`.
// Each receipt is now held to what the call read of the chain, and one that does not hold decides nothing.
// Constructed ledger (eip155-tempo-mpp-ledger.ts) with its blocks (evm-blocks.ts); the payer's EIP-3009 authorization is
// signed with viem 2.57.4 over FiatTokenV2_2's domain, and the Permit2 call encoded as Uniswap/permit2 publishes it.
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi, parseSignature } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { ReaderError, type Hex } from "../src/evm.js";
import { BINDINGS } from "../src/index.js";
import type { EvmCursor, EvmQuery, EvmReader, EvmReceipt } from "../src/internal/evm.js";
import { ledgerReader, type LedgerSpec, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { blockHash, issuedAt, signedTx, walkingReader, type Blocks } from "./evm-blocks.js";

const ABI = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function permitWitnessTransferFrom(((address token, uint256 amount) permitted, uint256 nonce, uint256 deadline) permit, (address to, uint256 requestedAmount) transferDetails, address owner, bytes32 witness, string witnessTypeString, bytes signature)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event UnorderedNonceInvalidation(address indexed owner, uint256 word, uint256 mask)",
]);
type Answer = Record<string, unknown> & { state: string; reason?: string; search?: EvmCursor };
type Status = (ref: unknown, reader: EvmReader, query: EvmQuery<unknown>) => Promise<Answer>;
const statusOf = (id: string): Status => (BINDINGS.find((b) => b.id === id) as unknown as { status: Status }).status;

const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3" as Hex;
// Hardhat's first development key: a published test key that holds nothing.
const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const PAYER = account.address.toLowerCase() as Hex;
const V = `0x${"e1".repeat(32)}` as Hex;
const WITNESS = `0x${"77".repeat(32)}` as Hex;
const NONCE = `0x${"ab".repeat(31)}05` as Hex;
const NETWORK = "eip155:84532";
const HEADS = { finalized: 40n, safe: 45n, latest: 50n };
/** Blocks are 1,000 + 12 s apart: the bound LIVE is past every head, so the payment can still land; LAPSED passed by block 34. */
const LIVE = "100000";
const LAPSED = "1400";
/** The query of a read; the position it starts from is its reference's (`issuedAt`). */
const query = (search?: EvmCursor, finality = "finalized"): EvmQuery<unknown> =>
  ({ act: "payment", finality, ...(search === undefined ? {} : { search }) }) as EvmQuery<unknown>;
const signed = (tag: string, t: Omit<LedgerTx, "hash" | "raw">): LedgerTx => ({ ...signedTx(tag, t), ...t });
/** The hash of block `n` as the walk reads it, and one of a block a reorganisation replaced. */
const canonical = (n: bigint): Hex => blockHash({ txs: [], latest: 0n }, n);
const replaced = (n: bigint): Hex => `0xdead${n.toString(16).padStart(60, "0")}` as Hex;

/** The payer's EIP-3009 use of V on the asset, to the payee, signed in the asset's domain with `validBefore` `bound`. */
async function eip3009Act(bound: string): Promise<LedgerTx> {
  const message = { from: account.address, to: PAYEE, value: 1000n, validAfter: 0n, validBefore: BigInt(bound), nonce: V };
  const sig = parseSignature(
    await account.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId: 84532, verifyingContract: ASSET },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message,
    }),
  );
  return signed(`the payer's act under ${bound}`, {
    block: 0n,
    status: 1,
    from: `0x${"fa".repeat(20)}` as Hex,
    to: ASSET,
    input: encodeFunctionData({ abi: ABI, functionName: "transferWithAuthorization", args: [account.address, PAYEE, 1000n, 0n, BigInt(bound), V, Number(sig.v ?? 27n + BigInt(sig.yParity)), sig.r, sig.s] }) as Hex,
    logs: [
      { address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "AuthorizationUsed", args: { authorizer: account.address, nonce: V } }) as Hex[], data: "0x" as Hex },
      { address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: account.address, to: PAYEE } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [1000n]) },
    ],
  });
}

/** The payer's Permit2 witness transfer of 1,000 to the payee under NONCE, its deadline `bound`. */
function permit2Act(bound: string): LedgerTx {
  const input = encodeFunctionData({
    abi: ABI,
    functionName: "permitWitnessTransferFrom",
    args: [
      { permitted: { token: ASSET, amount: 1000n }, nonce: BigInt(NONCE), deadline: BigInt(bound) },
      { to: PAYEE, requestedAmount: 1000n },
      PAYER,
      WITNESS,
      "PaymentWitness witness)PaymentWitness(bytes32 challengeHash,string externalId)TokenPermissions(address token,uint256 amount)",
      "0x",
    ],
  }) as Hex;
  const paid = { address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: PAYER, to: PAYEE } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [1000n]) };
  return signed(`the payer's Permit2 act under ${bound}`, { block: 0n, status: 1, from: `0x${"fa".repeat(20)}` as Hex, to: PERMIT2, input, logs: [paid] });
}

/** The payer's cancellation of V on the asset: `AuthorizationCanceled(payer, V)`. */
const cancellation = (): LedgerTx =>
  signed("the payer's cancellation of V", {
    block: 0n,
    status: 1,
    from: PAYER,
    to: ASSET,
    input: "0x",
    logs: [{ address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "AuthorizationCanceled", args: { authorizer: account.address, nonce: V } }) as Hex[], data: "0x" as Hex }],
  });

/** The payer's Permit2 invalidation of the word holding NONCE's bit, that bit alone in its mask. */
function invalidation(): LedgerTx {
  const n = BigInt(NONCE);
  const w = (x: bigint): string => x.toString(16).padStart(64, "0");
  const topics = encodeEventTopics({ abi: ABI, eventName: "UnorderedNonceInvalidation", args: { owner: account.address } }) as Hex[];
  return signed("the payer's invalidation of the nonce", { block: 0n, status: 1, from: PAYER, to: PERMIT2, input: "0x", logs: [{ address: PERMIT2, topics, data: `0x${w(n >> 8n)}${w(1n << (n & 0xffn))}` as Hex }] });
}

/** `authorizationState(payer, V)` and Permit2's `nonceBitmap`: unused at every block, as no block takes the value. */
const unused: NonNullable<LedgerSpec["call"]> = (_to, data) => {
  if (data.startsWith("0xe94a0102") || data.startsWith("0x4fe02b44")) return `0x${"00".repeat(32)}` as Hex;
  throw new ReaderError("transport", "no such call");
};

const EIP3009 = (id: string) => ({
  id,
  eip3009: true,
  ref: (bound: string) => ({ network: NETWORK, payee: PAYEE, h: V, asset: ASSET, payer: PAYER, validBefore: bound, presented: { token: ASSET, from: PAYER, to: PAYEE, value: "1000", nonce: V } }),
  act: eip3009Act,
  consumer: async () => cancellation(),
});
const MPP3009 = (id: string) => ({
  ...EIP3009(id),
  ref: (bound: string) => ({ network: NETWORK, payee: PAYEE, payer: PAYER, authorization: { at: ASSET, nonce: V, deadline: bound }, presented: { token: ASSET, from: PAYER, to: PAYEE, value: "1000", nonce: V } }),
});
const PAIRINGS = [
  EIP3009("x402/exact/eip155/eip3009"),
  EIP3009("ap2/checkout-mandate/x402"),
  MPP3009("mpp/charge/evm/authorization"),
  MPP3009("mpp/charge/usdc/evm"),
  {
    id: "mpp/charge/evm/permit2",
    eip3009: false,
    ref: (bound: string) => ({
      network: NETWORK,
      payee: PAYEE,
      payer: PAYER,
      authorization: { at: PERMIT2, nonce: NONCE, deadline: bound },
      presented: { permitted: `${ASSET}:1000`, nonce: NONCE, deadline: bound, owner: PAYER, transfers: `${PAYEE}:1000`, witness: WITNESS },
    }),
    act: async (bound: string) => permit2Act(bound),
    consumer: async () => invalidation(),
  },
] as const;

/**
 * A walking reader over a ledger whose blocks hold no transaction, answering for `tx` by its hash: its body and signed
 * bytes, and the receipt `stale()` gives, `null` where it gives none.
 */
function stale(tx: LedgerTx, at: () => Omit<EvmReceipt, "transactionHash"> | null, blocks: Omit<Blocks, "txs" | "latest"> = {}, heads = HEADS) {
  const spec: LedgerSpec = { network: NETWORK, heads, txs: [], call: unused };
  const reader = walkingReader(ledgerReader(spec), Object.assign(blocks, { txs: [], latest: heads.latest }) as Blocks);
  const is = (h: Hex): boolean => h.toLowerCase() === tx.hash.toLowerCase();
  return {
    ...reader,
    receipt: async (h: Hex) => {
      if (!is(h)) return reader.receipt(h);
      const r = at();
      return r === null ? null : { transactionHash: tx.hash, ...r };
    },
    transaction: async (h: Hex) => (is(h) ? { hash: tx.hash, from: tx.from, to: tx.to, input: tx.input } : reader.transaction(h)),
    raw: async (h: Hex) => (is(h) ? tx.raw! : reader.raw(h)),
  };
}
/** The receipt `tx` would have at block `n` under the block hash `hash`, its first transaction. */
const at = (tx: LedgerTx, n: bigint, hash: Hex, status: 0 | 1 = 1) => ({ status, blockNumber: n, blockHash: hash, transactionIndex: 0, logs: status === 1 ? tx.logs : [] });

describe.each(PAIRINGS.map((p) => [p.id, p] as const))("%s: a transaction its receipt by hash places, which the walk did not meet", (id, p) => {
  const status = statusOf(id);

  it("the act never landed and can still land; by hash, reverted at block 30, below the final head: pending, instrument-live", async () => {
    const act = await p.act(LIVE);
    const a = await status(issuedAt({ ...p.ref(LIVE), transaction: act.hash }, 10n), stale(act, () => at(act, 30n, canonical(30n), 0)) as never, query());
    expect(a).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("the act never landed and can still land; by hash, succeeded at block 30, below the final head, the value unconsumed there: pending, instrument-live, never settled", async () => {
    const act = await p.act(LIVE);
    const a = await status(issuedAt({ ...p.ref(LIVE), transaction: act.hash }, 10n), stale(act, () => at(act, 30n, canonical(30n))) as never, query());
    expect(a).toMatchObject({ state: "pending", reason: "instrument-live" });
  });

  it("the payer's cancellation of the value, named by the reference, by hash at block 30, the value unconsumed: never failed, instrument-consumed", async () => {
    const c = await p.consumer();
    // The payment can still land: the value, read unconsumed, shows the receipt false, and it decides nothing.
    expect(await status(issuedAt({ ...p.ref(LIVE), transaction: c.hash }, 10n), stale(c, () => at(c, 30n, canonical(30n))) as never, query())).toMatchObject({
      state: "pending",
      reason: "instrument-live",
    });
    // The bound passed: the walk reads block 30 whole and holds it to the receipts root, so a receipt by hash there that
    // holds a log the walk keeps is out of the reader's form: the walk is held at block 30, and the call that begins
    // there is unreadable, unparseable.
    const reader = stale(c, () => at(c, 30n, canonical(30n)));
    const first = await status(issuedAt({ ...p.ref(LAPSED), transaction: c.hash }, 10n), reader as never, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 30n } } });
    expect(await status(issuedAt({ ...p.ref(LAPSED), transaction: c.hash }, 10n), reader as never, query(first.search))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it.each(["walk's", "replaced"] as const)("the bound passed; by hash, succeeded at block 30, which the walk carried into the call reads, under the %s block hash: never settled", async (which) => {
    const act = await p.act(LAPSED);
    let answer = false;
    // The first call's walk reads blocks 11 to 19, then the endpoint refuses its page from block 20.
    const blocks: Omit<Blocks, "txs" | "latest"> & { headersFault?: Blocks["headersFault"] } = { headersFault: { from: 20n, error: () => new ReaderError("transport", "rate limited") } };
    const base = stale(act, () => (answer ? at(act, 30n, which === "replaced" ? replaced(30n) : canonical(30n)) : null), blocks);
    const reader = { ...base, headers: async (from: bigint, to: bigint) => (from === 10n ? (await base.headers(from, to)).slice(0, 10) : base.headers(from, to)) };
    const ref = { ...p.ref(LAPSED), transaction: act.hash };
    const first = await status(issuedAt(ref, 10n), reader as never, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 20n } } });
    delete blocks.headersFault;
    answer = true;
    const second = await status(issuedAt(ref, 10n), reader as never, query(first.search));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete" });
    if (!p.eip3009) return; // Permit2's read shows the bit unset after block 30 and reads the transaction as an item it cannot decode.
    expect(second.search?.proof?.next).toBe(30n);
    expect(await status(issuedAt(ref, 10n), reader as never, query(second.search))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it.each(["walk's", "replaced"] as const)("the bound passed; by hash, succeeded at block 20, which an earlier call's walk read, under the %s block hash: never settled", async (which) => {
    const act = await p.act(LAPSED);
    let answer = false;
    const heads = { finalized: 190n, safe: 195n, latest: 200n };
    const reader = stale(act, () => (answer ? at(act, 20n, which === "replaced" ? replaced(20n) : canonical(20n)) : null), { page: 1 }, heads);
    const ref = { ...p.ref(LAPSED), transaction: act.hash };
    const first = await status(issuedAt(ref, 10n), reader as never, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 74n } } });
    answer = true;
    const second = await status(issuedAt(ref, 10n), reader as never, query(first.search));
    // Under a replaced block's hash the receipt does not hold to block 20's header, read again: a fault no call passes.
    if (which === "replaced" && p.eip3009) expect(second).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    // Under the walk's hash it holds there, and the value, read unconsumed at the final head, shows it false.
    else expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 137n } } });
  });

  it.each([
    ["can still land", LIVE],
    ["its bound passed", LAPSED],
  ] as const)("the act, %s; by hash, succeeded at block 5, below the position given, the value unconsumed: never failed, before-position", async (_, bound) => {
    const act = await p.act(bound);
    const a = await status(issuedAt({ ...p.ref(bound), transaction: act.hash }, 10n), stale(act, () => at(act, 5n, canonical(5n))) as never, query());
    expect(a.reason).not.toBe("before-position");
    if (bound === LIVE) expect(a).toMatchObject({ state: "pending", reason: "instrument-live" });
    // The walk proves no act from the position to the head, and the value that the bound passed unconsumed.
    else if (p.eip3009) expect(a).toMatchObject({ state: "failed", reason: "instrument-unused" });
    else expect(a).toMatchObject({ state: "pending", reason: "search-incomplete" });
  });

  it.each([
    ["can still land", LIVE],
    ["its bound passed", LAPSED],
  ] as const)("the value, %s; the payer's cancellation, by hash at block 5, below the position given, the value unconsumed: never failed, before-position", async (_, bound) => {
    const c = await p.consumer();
    const a = await status(issuedAt({ ...p.ref(bound), transaction: c.hash }, 10n), stale(c, () => at(c, 5n, canonical(5n))) as never, query());
    expect(a).toMatchObject(bound === LIVE ? { state: "pending", reason: "instrument-live" } : { state: "failed", reason: "instrument-unused" });
  });

  it.each(["finalized", "latest"] as const)("by hash, succeeded at block 60, above the latest head, 50: decides nothing, at finality %s", async (finality) => {
    for (const bound of [LIVE, LAPSED]) {
      const act = await p.act(bound);
      const a = await status(issuedAt({ ...p.ref(bound), transaction: act.hash }, 10n), stale(act, () => at(act, 60n, replaced(60n))) as never, query(undefined, finality));
      expect(a).not.toHaveProperty("transaction");
      if (bound === LIVE) expect(a).toMatchObject({ state: "pending", reason: "instrument-live" });
      // No block from the lapse on can include the act: the walk, read whole, and the value prove it unused.
      else if (p.eip3009) expect(a).toMatchObject({ state: "failed", reason: "instrument-unused" });
      else expect(a).toMatchObject({ state: "pending", reason: "search-incomplete" });
    }
  });

  it("the bound passed; by hash, reverted at block 30, below the final head: the walk proves the value unused, failed, instrument-unused", async () => {
    const act = await p.act(LAPSED);
    const a = await status(issuedAt({ ...p.ref(LAPSED), transaction: act.hash }, 10n), stale(act, () => at(act, 30n, canonical(30n), 0)) as never, query());
    expect(a).toMatchObject({ state: "failed", reason: "instrument-unused" });
  });
});

// An act that takes no value: the payer's use of V on another token (Permit2: its witness transfer under another nonce),
// which the walk meets by its log and the value's read cannot show. Its receipt by hash names block 20, a block the first
// call's walk read, under that block's own hash. The position keeps no list of what the walk met there, so the block is
// read again as the walk reads it, its receipts held whole to its header's root: a block that does not hold the act at the
// index its receipt names sets the receipt aside; one that does classes it by that root-verified receipt.
const OTHER = `0x${"0b".repeat(20)}` as Hex;
const RETRY_NONCE = `0x${"ab".repeat(31)}06` as Hex;

/** The payer's EIP-3009 use of V on the other token, to the payee, signed in that token's domain, at `block`. */
async function useOnOther(block: bigint): Promise<LedgerTx> {
  const message = { from: account.address, to: PAYEE, value: 1000n, validAfter: 0n, validBefore: BigInt(LAPSED), nonce: V };
  const sig = parseSignature(
    await account.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId: 84532, verifyingContract: OTHER },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message,
    }),
  );
  return signed("the payer's use of V on the other token", {
    block,
    status: 1,
    from: `0x${"fa".repeat(20)}` as Hex,
    to: OTHER,
    input: encodeFunctionData({ abi: ABI, functionName: "transferWithAuthorization", args: [account.address, PAYEE, 1000n, 0n, BigInt(LAPSED), V, Number(sig.v ?? 27n + BigInt(sig.yParity)), sig.r, sig.s] }) as Hex,
    logs: [
      { address: OTHER, topics: encodeEventTopics({ abi: ABI, eventName: "AuthorizationUsed", args: { authorizer: account.address, nonce: V } }) as Hex[], data: "0x" as Hex },
      { address: OTHER, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: account.address, to: PAYEE } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [1000n]) },
    ],
  });
}

/** The payer's Permit2 witness transfer to the payee under RETRY_NONCE, at `block`. */
function retryOnPermit2(block: bigint): LedgerTx {
  const t = permit2Act(LAPSED);
  const input = t.input.replace(NONCE.slice(2), RETRY_NONCE.slice(2)) as Hex;
  return signed("the payer's Permit2 retry under another nonce", { block, status: 1, from: t.from, to: PERMIT2, input, logs: t.logs });
}

/**
 * `authorizationState(payer, V)` on the asset, unused; the other token's `name()` and `version()`; and Permit2's
 * `nonceBitmap`, RETRY_NONCE's bit set from `retryAt` where the retry landed.
 */
const otherCalls = (retryAt?: bigint): NonNullable<LedgerSpec["call"]> => (to, data, block) => {
  if (data.startsWith("0xe94a0102")) return `0x${"00".repeat(32)}` as Hex;
  if (data.startsWith("0x4fe02b44")) {
    const bit = retryAt !== undefined && block >= retryAt ? 1n << (BigInt(RETRY_NONCE) & 0xffn) : 0n;
    return `0x${bit.toString(16).padStart(64, "0")}` as Hex;
  }
  if (to.toLowerCase() === OTHER && data === "0x06fdde03") return encodeAbiParameters([{ type: "string" }], ["USD Coin"]);
  if (to.toLowerCase() === OTHER && data === "0x54fd4d50") return encodeAbiParameters([{ type: "string" }], ["2"]);
  throw new Error("execution reverted");
};

describe.each(PAIRINGS.map((p) => [p.id, p] as const))("%s: an act that takes no value, its receipt by hash naming a block an earlier call's walk read", (id, p) => {
  const status = statusOf(id);
  const heads = { finalized: 190n, safe: 195n, latest: 200n };
  const act = (block: bigint) => (p.eip3009 ? useOnOther(block) : Promise.resolve(retryOnPermit2(block)));

  it("an edited receipt under block 20's own hash, which no block holds: block 20 read again and held to its root, the receipt set aside, never settled", async () => {
    const t = await act(20n);
    let answer = false;
    const spec: LedgerSpec = { network: NETWORK, heads, txs: [], call: otherCalls() };
    const base = walkingReader(ledgerReader(spec), { txs: [], latest: heads.latest, page: 1 });
    const is = (h: Hex): boolean => h.toLowerCase() === t.hash.toLowerCase();
    const reader = {
      ...base,
      receipt: async (h: Hex) => (is(h) ? (answer ? { transactionHash: t.hash, ...at(t, 20n, canonical(20n)) } : null) : base.receipt(h)),
      transaction: async (h: Hex) => (is(h) ? { hash: t.hash, from: t.from, to: t.to, input: t.input } : base.transaction(h)),
      raw: async (h: Hex) => (is(h) ? t.raw! : base.raw(h)),
    };
    const ref = { ...p.ref(LAPSED), transaction: t.hash };
    const first = await status(issuedAt(ref, 10n), reader as never, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 74n } } });
    answer = true;
    const asked = base.members.asked.length;
    const second = await status(issuedAt(ref, 10n), reader as never, query(first.search));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 137n } } });
    expect(second).not.toHaveProperty("transaction");
    // The exercise: block 20's header and receipts read again in the second call, beside the walk's own pages.
    if (p.eip3009) expect(base.members.asked.slice(asked)).toEqual(expect.arrayContaining(["headers 20-20", "receipts 20"]));
  });

  it("the same act, which block 20 holds and which the caller gave in the first call: block 20 read again and held to its root, the act classed by that receipt, settled", async () => {
    const t = await act(20n);
    const spec: LedgerSpec = { network: NETWORK, heads, txs: [t], call: otherCalls(20n) };
    const reader = walkingReader(ledgerReader(spec), { txs: [t], latest: heads.latest, page: 1 });
    const ref = { ...p.ref(LAPSED), transaction: t.hash };
    // The first call: the caller gives the act, so it is no act asked about, and the walk reads on past block 20.
    const first = await status(issuedAt(ref, 10n), reader as never, { ...query(), others: [{ transaction: t.hash }] } as never);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(first.search!.proof!.next).toBeGreaterThan(20n);
    const asked = reader.members.asked.length;
    // The second call gives it no more: its receipt by hash names block 20, which the first call's walk read.
    const second = await status(issuedAt(ref, 10n), reader as never, query(first.search));
    expect(second).toMatchObject({ state: "settled", transaction: t.hash, position: 20n });
    expect(reader.members.asked.slice(asked)).toEqual(expect.arrayContaining(["headers 20-20", "receipts 20"]));
  });
});
