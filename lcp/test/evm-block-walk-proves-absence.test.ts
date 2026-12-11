// The six pairings whose search the block walk proves (the profile eip155-block-walk): x402/exact/eip155/eip3009,
// x402/exact/eip155/tempo-settlement, ap2/checkout-mandate/x402, mpp/charge/evm/authorization, mpp/charge/usdc/evm and
// mpp/charge/evm/permit2. Through a reader with `headers`, `blockReceipts` and `raw`, on a network the profile lists, each read walks its range where it would
// otherwise answer `absence-unproven`: the walk finds the act a log listing leaves out, and, finding none, proves the
// absence that lets the read answer `failed`. Without the two members, on another network, or from below the network's
// first block, the read answers as before. The walk moves on in every call and carries its position; a reorganisation
// above the final mark restarts it from there, never `unreadable`; a read that fails where the walk began is.
// Constructed ledger (eip155-tempo-mpp-ledger.ts) with its blocks (evm-blocks.ts); signatures and calls come from viem
// 2.57.4 over EIP-3009 as FiatTokenV2_2 publishes it and Permit2 as Uniswap/permit2 publishes it.
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, parseAbi, parseSignature } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { ReaderError, type Hex } from "../src/evm.js";
import { BINDINGS } from "../src/index.js";
import { isEvmProof, type EvmCursor, type EvmQuery, type EvmReader } from "../src/internal/evm.js";
import { walkBlocks } from "../src/internal/evm-block-walk.js";
import { proofDigest, searchDigest } from "../src/internal/search-position.js";
import { tempoSettlementNonce } from "../src/x402.js";
import { ledgerReader, type LedgerSpec, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { atIssueElsewhere, blockHash, issuedAt, NO_WALK, signedTx, walkingReader, type Blocks } from "./evm-blocks.js";

/** keccak256("AuthorizationUsed(address,bytes32)") */
const AUTHORIZATION_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5" as Hex;

const ABI = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function permitWitnessTransferFrom(((address token, uint256 amount) permitted, uint256 nonce, uint256 deadline) permit, (address to, uint256 requestedAmount) transferDetails, address owner, bytes32 witness, string witnessTypeString, bytes signature)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
type Status = (ref: unknown, reader: EvmReader, query: EvmQuery<unknown>) => Promise<{ state: string; reason?: string; search?: EvmCursor; rangeLeft?: boolean; through?: bigint }>;
const statusOf = (id: string): Status => {
  const e = BINDINGS.find((b) => b.id === id) as { status?: Status } | undefined;
  if (e?.status === undefined) throw new Error(`${id} has no status`);
  return e.status;
};

const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const OTHER = `0x${"0b".repeat(20)}` as Hex;
const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3" as Hex;
// Hardhat's first development key: a published test key that holds nothing.
const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const PAYER = account.address.toLowerCase() as Hex;
/** H, the single-use value of every EIP-3009 read here: H itself, the AP2 mandate's nonce, or the MPP challenge's digest. */
const V = `0x${"e1".repeat(32)}` as Hex;
const WITNESS = `0x${"77".repeat(32)}` as Hex;
const NONCE = `0x${"ab".repeat(31)}05` as Hex;
const RETRY_NONCE = `0x${"ab".repeat(31)}06` as Hex;
/** Blocks are 1,000 + 12 s apart (the ledger's time), so every final head here is past the bound, 1,400. */
const BOUND = "1400";
const word = (s: string): Hex => encodeAbiParameters([{ type: "string" }], [s]);
/** The query of a read; the position it starts from is its reference's (`issuedAt`). */
const query = (search?: EvmCursor): EvmQuery<unknown> => ({ act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) });

/**
 * A read through a node that refuses the walk's headers and blocks' receipts (`NO_WALK`), as one that holds no history
 * does, its log listing beside the walk read to the latest head. The walk begins in the first call and moves nowhere:
 * the pages moved on, so the answer is `pending`, `search-incomplete`, with range left only while the pages have it, here
 * none, never `absence-unproven`, which says the search was read whole. The next call, the head where it was, moves the
 * pages nowhere either: `unreadable` by the refused read's reason (read-status rule 19).
 */
async function refusedWalk(read: (reader: EvmReader, q: EvmQuery<unknown>) => Promise<{ state: string; search?: EvmCursor }>, reader: EvmReader): Promise<void> {
  const first = await read({ ...reader, ...NO_WALK }, query());
  expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false });
  expect(first.search?.proof?.next, "the walk begun, at the search's start").toBe(first.search?.proof?.from);
  expect(await read({ ...reader, ...NO_WALK }, query(first.search))).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
}
/** A transaction of the ledger, named by the hash of its signed bytes, which hold its recipient and call data (`signedTx`). */
const signed = (tag: string, t: Omit<LedgerTx, "hash" | "raw">): LedgerTx => ({ ...signedTx(tag, t), ...t });

/** The payer's EIP-3009 use of `nonce` on the other token, to the payee, at `block`, its signature in that token's domain. */
async function useOnOther(block: bigint, chainId: number, nonce: Hex = V): Promise<LedgerTx> {
  const message = { from: account.address, to: PAYEE, value: 1000n, validAfter: 0n, validBefore: 1400n, nonce };
  const sig = parseSignature(
    await account.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId, verifyingContract: OTHER },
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
    input: encodeFunctionData({ abi: ABI, functionName: "transferWithAuthorization", args: [account.address, PAYEE, 1000n, 0n, 1400n, nonce, Number(sig.v ?? 27n + BigInt(sig.yParity)), sig.r, sig.s] }) as Hex,
    logs: [
      { address: OTHER, topics: encodeEventTopics({ abi: ABI, eventName: "AuthorizationUsed", args: { authorizer: account.address, nonce } }) as Hex[], data: "0x" as Hex },
      { address: OTHER, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: account.address, to: PAYEE } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [1000n]) },
    ],
  });
}

/** The payer's cancellation of V on the asset, at `block`. */
function cancellation(block: bigint): LedgerTx {
  return signed("the payer's cancellation of V", {
    block,
    status: 1,
    from: PAYER,
    to: ASSET,
    input: "0x",
    logs: [{ address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "AuthorizationCanceled", args: { authorizer: account.address, nonce: V } }) as Hex[], data: "0x" as Hex }],
  });
}

/** `authorizationState(payer, V)` on the asset, used from `usedFrom`; the other token's `name()` and `version()`. */
function eip3009Calls(usedFrom?: bigint): NonNullable<LedgerSpec["call"]> {
  return (to, data, block) => {
    if (to.toLowerCase() === ASSET && data.startsWith("0xe94a0102")) return `0x${(usedFrom !== undefined && block >= usedFrom ? 1n : 0n).toString(16).padStart(64, "0")}` as Hex;
    if (to.toLowerCase() === OTHER && data === "0x06fdde03") return word("USD Coin");
    if (to.toLowerCase() === OTHER && data === "0x54fd4d50") return word("2");
    throw new Error("execution reverted");
  };
}

/** The payer's Permit2 witness transfer call of 1,000 to `to` under `nonce`, carrying the challenge's witness. */
function permit2Call(nonce: Hex, to: Hex = PAYEE): Hex {
  return encodeFunctionData({
    abi: ABI,
    functionName: "permitWitnessTransferFrom",
    args: [
      { permitted: { token: ASSET, amount: 1000n }, nonce: BigInt(nonce), deadline: BigInt(BOUND) },
      { to, requestedAmount: 1000n },
      PAYER,
      WITNESS,
      "PaymentWitness witness)PaymentWitness(bytes32 challengeHash,string externalId)TokenPermissions(address token,uint256 amount)",
      "0x",
    ],
  }) as Hex;
}

/** The asset's `Transfer` of `amount` from the payer to `to`. */
function paid(to: Hex, amount = 1000n): LedgerTx["logs"][number] {
  return { address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: PAYER, to } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [amount]) };
}

/** Permit2's `UnorderedNonceInvalidation` by the payer of the word holding `nonce`'s bit, that bit alone in its mask. */
function invalidation(nonce: Hex): LedgerTx["logs"][number] {
  const n = BigInt(nonce);
  const w = (x: bigint): string => x.toString(16).padStart(64, "0");
  return {
    address: PERMIT2,
    topics: [encodeEventTopics({ abi: parseAbi(["event UnorderedNonceInvalidation(address indexed owner, uint256 word, uint256 mask)"]), eventName: "UnorderedNonceInvalidation" })[0] as Hex, `0x${"00".repeat(12)}${PAYER.slice(2)}` as Hex],
    data: `0x${w(n >> 8n)}${w(1n << (n & 0xffn))}` as Hex,
  };
}

/** The payer's Permit2 witness transfer of 1,000 to the payee under `nonce`, carrying the challenge's witness. */
function permit2Transfer(tag: string, block: bigint, nonce: Hex): LedgerTx {
  return signed(tag, { block, status: 1, from: `0x${"fa".repeat(20)}` as Hex, to: PERMIT2, input: permit2Call(nonce), logs: [paid(PAYEE)] });
}

/** `nonceBitmap(payer, word)`, each nonce's bit set from the block given for it. */
function bitmap(from: readonly (readonly [Hex, bigint])[]): NonNullable<LedgerSpec["call"]> {
  return (_to, data, block) => {
    if (!data.startsWith("0x4fe02b44")) throw new ReaderError("transport", "no such call");
    const bits = from.reduce((w, [n, at]) => (block >= at ? w | (1n << (BigInt(n) & 0xffn)) : w), 0n);
    return `0x${bits.toString(16).padStart(64, "0")}` as Hex;
  };
}

/** A ledger's reader with the walk's members, its log listing leaving out `holed`'s logs where named. */
function walking(spec: LedgerSpec, blocks: Omit<Blocks, "txs" | "latest"> = {}, holed?: Hex) {
  const base = ledgerReader(spec);
  const listed = {
    ...base,
    ...(holed === undefined ? {} : { logs: async (f: Parameters<typeof base.logs>[0]) => (await base.logs(f)).filter((e) => e.transactionHash.toLowerCase() !== holed.toLowerCase()) }),
  };
  // The blocks object itself, so that a test that changes its fork changes the chain the members serve.
  const reader = walkingReader(listed, Object.assign(blocks, { txs: spec.txs, latest: spec.heads.latest }) as Blocks);
  return { reader, members: reader.members, base };
}

/** The seller's address on Tempo, which `x402/exact/eip155/tempo-settlement`'s nonce holds with the chain and H, V here. */
const SELLER_ON_TEMPO = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as Hex;
const tempoNonce = (network: string): Hex => tempoSettlementNonce(network, SELLER_ON_TEMPO, V) as Hex;

/** Each pairing: its reference, the payer's act under another single-use value, the call answers, and whether it cancels. */
const PAIRINGS = [
  {
    id: "x402/exact/eip155/eip3009",
    ref: (network: string) => ({ network, payee: PAYEE, h: V, asset: ASSET, payer: PAYER, validBefore: BOUND, presented: { token: ASSET, from: PAYER, to: PAYEE, value: "1000", nonce: V } }),
    retry: (block: bigint, chainId: number) => useOnOther(block, chainId),
    calls: (usedFrom?: bigint) => eip3009Calls(usedFrom),
  },
  {
    id: "x402/exact/eip155/tempo-settlement",
    ref: (network: string) => ({ network, payee: PAYEE, h: V, tempoSettlement: SELLER_ON_TEMPO, asset: ASSET, payer: PAYER, validBefore: BOUND, presented: { token: ASSET, from: PAYER, to: PAYEE, value: "1000", nonce: tempoNonce(network) } }),
    retry: (block: bigint, chainId: number) => useOnOther(block, chainId, tempoNonce(`eip155:${chainId}`)),
    calls: (usedFrom?: bigint) => eip3009Calls(usedFrom),
  },
  {
    id: "ap2/checkout-mandate/x402",
    ref: (network: string) => ({ network, payee: PAYEE, h: V, asset: ASSET, payer: PAYER, validBefore: BOUND, presented: { token: ASSET, from: PAYER, to: PAYEE, value: "1000", nonce: V } }),
    retry: (block: bigint, chainId: number) => useOnOther(block, chainId),
    calls: (usedFrom?: bigint) => eip3009Calls(usedFrom),
  },
  ...["mpp/charge/evm/authorization", "mpp/charge/usdc/evm"].map((id) => ({
    id,
    ref: (network: string) => ({ network, payee: PAYEE, payer: PAYER, authorization: { at: ASSET, nonce: V, deadline: BOUND }, presented: { token: ASSET, from: PAYER, to: PAYEE, value: "1000", nonce: V } }),
    retry: (block: bigint, chainId: number) => useOnOther(block, chainId),
    calls: (usedFrom?: bigint) => eip3009Calls(usedFrom),
  })),
  {
    id: "mpp/charge/evm/permit2",
    ref: (network: string) => ({
      network,
      payee: PAYEE,
      payer: PAYER,
      authorization: { at: PERMIT2, nonce: NONCE, deadline: BOUND },
      presented: { permitted: `${ASSET}:1000`, nonce: NONCE, deadline: BOUND, owner: PAYER, transfers: `${PAYEE}:1000`, witness: WITNESS },
    }),
    retry: async (block: bigint) => permit2Transfer("the payer's retry under another nonce", block, RETRY_NONCE),
    calls: (_usedFrom?: bigint, retryAt?: bigint) => bitmap(retryAt === undefined ? [] : [[RETRY_NONCE, retryAt]]),
  },
] as const;

const EXACT = PAIRINGS[0];
const PERMIT2_CHARGE = PAIRINGS.find((p) => p.id === "mpp/charge/evm/permit2")!;
const NETWORK = "eip155:84532";
const HEADS = { finalized: 40n, safe: 45n, latest: 50n };

describe.each(PAIRINGS.map((p) => [p.id, p] as const))("%s, through a reader that walks the blocks, on a listed network", (id, p) => {
  const status = statusOf(id);

  it("settles on the payer's act under another single-use value that the log listing leaves out, which the walk finds", async () => {
    const retry = await p.retry(20n, 84532);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [retry], call: p.calls(undefined, 20n) };
    // Through a node that refuses the walk's reads, the listing that leaves the act out never answers absence-unproven:
    // `pending`, `search-incomplete`, and then `unreadable`.
    await refusedWalk((r, q) => status(issuedAt(p.ref(NETWORK), 10n), r, q), walking(spec, {}, retry.hash).reader);
    const { reader, members } = walking(spec, {}, retry.hash);
    expect(await status(issuedAt(p.ref(NETWORK), 10n), reader, query())).toMatchObject({ state: "settled", transaction: retry.hash, finality: "finalized", presented: "no" });
    // The exercise: the walk read the headers from the block at the position, which holds it to its hash, and the act's
    // block's receipts alone.
    expect(members.asked).toEqual(["headers 10-50", "receipts 20"]);
  });

  it("answers failed, instrument-unused, where nothing landed and the bound passed: the walk, read whole, proves the absence", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: p.calls() };
    await refusedWalk((r, q) => status(issuedAt(p.ref(NETWORK), 10n), r, q), ledgerReader(spec));
    const { reader, members } = walking(spec);
    expect(await status(issuedAt(p.ref(NETWORK), 10n), reader, query())).toMatchObject({ state: "failed", reason: "instrument-unused", finality: "finalized" });
    expect(members.asked).toEqual(["headers 10-50"]);
  });

  it("starts from the position at issue the reference states, never from an after the caller writes into the query", async () => {
    // From the reference's position, block 10, the walk proves nothing landed; with no position, the listing, which
    // proves no absence, is the search. A query that carries `after` at run time is read as one without it.
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: p.calls() };
    const withAfter = (after: bigint) => ({ ...query(), after }) as never;
    const asIssued = await status(issuedAt(p.ref(NETWORK), 10n), walking(spec).reader, query());
    expect(asIssued).toMatchObject({ state: "failed", reason: "instrument-unused", finality: "finalized" });
    expect(await status(issuedAt(p.ref(NETWORK), 10n), walking(spec).reader, withAfter(100n))).toEqual(asIssued);
    const none = await status(p.ref(NETWORK), walking(spec).reader, query());
    expect(none).toMatchObject({ state: "pending", reason: "absence-unproven" });
    const { reader, members } = walking(spec);
    expect(await status(p.ref(NETWORK), reader, withAfter(10n))).toEqual(none);
    expect(members.asked).toEqual([]);
  });

  it("answers as 0.8.0 did, absence-unproven, on a network the profile does not list", async () => {
    const spec: LedgerSpec = { network: "eip155:56", heads: HEADS, txs: [], call: p.calls() };
    const { reader, members } = walking(spec);
    expect(await status(issuedAt(p.ref("eip155:56"), 10n), reader, query())).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(members.asked).toEqual([]);
  });
});

describe("x402/exact/eip155/eip3009, the walk's position across calls", () => {
  const status = statusOf("x402/exact/eip155/eip3009");
  const ref = PAIRINGS[0].ref(NETWORK);

  it("answers failed, instrument-consumed, where the payer cancelled H on the asset: the walk proves no act asked about landed", async () => {
    const cancelled = cancellation(20n);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [cancelled], call: eip3009Calls(20n) };
    await refusedWalk((r, q) => status(issuedAt(ref, 10n), r, q), ledgerReader(spec));
    expect(await status(issuedAt(ref, 10n), walking(spec).reader, query())).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: cancelled.hash });
  });

  it("moves on in every call through a reader that serves one header a call, carries its position, and ends failed", async () => {
    const heads = { finalized: 190n, safe: 195n, latest: 200n };
    const spec: LedgerSpec = { network: NETWORK, heads, txs: [], call: eip3009Calls() };
    const { reader, members } = walking(spec, { page: 1 });
    let search: EvmCursor | undefined;
    const nexts: bigint[] = [];
    for (let call = 0; call < 10; call++) {
      const a = await status(issuedAt(ref, 10n), reader, query(search));
      if (a.state !== "pending") {
        expect(a).toMatchObject({ state: "failed", reason: "instrument-unused" });
        break;
      }
      expect(a).toMatchObject({ reason: "search-incomplete" });
      nexts.push(a.search!.proof!.next);
      search = a.search;
    }
    // Sixty-four header calls a call, the first block of each the one before the block it reads on from: the position's
    // own, held to the hash it states, then the one the call before read last, read again.
    expect(nexts).toEqual([74n, 137n, 200n]);
    expect(members.asked.length).toBe(64 + 64 + 64 + (200 - 199 + 1));
  });

  it("restarts after a reorganisation above the final mark from the block after its settled one, and answers pending, never unreadable", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: { finalized: 40n, safe: 45n, latest: 200n }, txs: [], call: eip3009Calls() };
    const blocks: Omit<Blocks, "txs" | "latest"> = { page: 1 };
    const { reader } = walking(spec, blocks);
    const first = await status(issuedAt(ref, 10n), reader, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(first.search!.proof).toMatchObject({ next: 74n, settled: { block: 40n } });
    // Blocks 50 on are replaced: the block before the position, 73, no longer has the hash the walk read.
    blocks.fork = { from: 50n, tag: 1 };
    const second = await status(issuedAt(ref, 10n), reader, query(first.search));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete" });
    // The block before the position, 73, read and found replaced (one call); block 40, the settled one, read and found
    // standing (one call); and on from 41, one block a call, to 102.
    expect(second.search!.proof).toMatchObject({ next: 103n, settled: { block: 40n } });
    // A read that fails after the restart, before the walk passes the position it began from: the chain changed, and no
    // read failed at that position, so the answer is pending, never unreadable.
    (blocks as { headersFault?: Blocks["headersFault"] }).headersFault = { from: 60n, error: () => new ReaderError("transport", "rate limited") };
    blocks.fork = { from: 50n, tag: 2 };
    const third = await status(issuedAt(ref, 10n), reader, query(second.search));
    expect(third).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(third.search!.proof).toMatchObject({ next: 60n, settled: { block: 40n } });
  });

  it("refuses a position whose settled block is not one the walk read, below its next: unparseable", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: { finalized: 40n, safe: 45n, latest: 200n }, txs: [], call: eip3009Calls() };
    const { reader } = walking(spec, { page: 1 });
    const first = await status(issuedAt(ref, 10n), reader, query());
    const proof = first.search!.proof!;
    expect(proof).toMatchObject({ next: 74n, settled: { block: 40n } });
    const edited = { ...first.search!, proof: { ...proof, settled: { ...proof.settled!, block: proof.next } } };
    expect(await status(issuedAt(ref, 10n), reader, query(edited))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("carries as found no transaction that consumed the value above the final head: one the walk did not meet is not read again as the position's", async () => {
    // The transaction the reference names, a cancellation of H by the payer, which the endpoint answers by its hash at
    // block 45, above the final head, in the second call only, and which no block the walk reads holds. The value reads
    // unconsumed at the latest head, so that receipt is set aside (eip155-block-walk rule 8): the walk, carried past
    // block 45, does not carry it as found, and once the endpoint no longer answers it, the walk, read whole, proves that
    // nothing took the value.
    const c = cancellation(45n);
    const heads = { finalized: 40n, safe: 45n, latest: 200n };
    const spec: LedgerSpec = { network: NETWORK, heads, txs: [], call: eip3009Calls() };
    const blocks: Omit<Blocks, "txs" | "latest"> = { page: 1 };
    const { reader } = walking(spec, blocks);
    let answered = false;
    const lookup = {
      ...reader,
      receipt: async (h: Hex) =>
        h.toLowerCase() === c.hash && answered ? { transactionHash: c.hash, status: 1 as const, blockNumber: 45n, blockHash: blockHash({ txs: [], latest: 200n }, 45n), transactionIndex: 0, logs: c.logs } : reader.receipt(h),
      transaction: async (h: Hex) => (h.toLowerCase() === c.hash && answered ? { hash: c.hash, from: PAYER, to: ASSET, input: "0x" as Hex } : reader.transaction(h)),
    };
    const named = { ...ref, transaction: c.hash };
    const first = await status(issuedAt(named, 10n), lookup, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 74n } } });
    answered = true;
    const second = await status(issuedAt(named, 10n), lookup, query(first.search));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(second).not.toHaveProperty("transaction");
    expect(second.search?.proof?.next).toBe(137n);
    expect(second.search?.found).toBeUndefined();
    answered = false;
    let a = second;
    for (let i = 0; i < 5 && a.state === "pending"; i++) a = await status(issuedAt(named, 10n), lookup, query(a.search));
    expect(a).toMatchObject({ state: "failed", reason: "instrument-unused" });
  });

  it("answers unreadable where the read at the walk's position fails, and pending where the call that begins the walk fails there", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: eip3009Calls() };
    const failing: Omit<Blocks, "txs" | "latest"> = { headersFault: { from: 10n, error: () => new ReaderError("transport", "rate limited") } };
    const { reader } = walking(spec, failing);
    const begun = await status(issuedAt(ref, 10n), reader, query());
    expect(begun).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 11n } } });
    expect(await status(issuedAt(ref, 10n), reader, query(begun.search))).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  it("makes no walk from below the network's first block: Polygon PoS from Madhugiri, 80,084,800", async () => {
    const heads = { finalized: 80_084_840n, safe: 80_084_845n, latest: 80_084_850n };
    const spec: LedgerSpec = { network: "eip155:137", heads, txs: [], call: eip3009Calls() };
    const below = walking(spec);
    expect(await status(issuedAt(PAIRINGS[0].ref("eip155:137"), 80_084_798n), below.reader, query())).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(below.members.asked).toEqual([]);
    const from = walking(spec);
    expect(await status(issuedAt(PAIRINGS[0].ref("eip155:137"), 80_084_799n), from.reader, query())).toMatchObject({ state: "failed", reason: "instrument-unused" });
    expect(from.members.asked).toEqual(["headers 80084799-80084850"]);
  });

  it("mpp/charge/evm/permit2 makes no walk from below the network's first block either", async () => {
    const heads = { finalized: 80_084_840n, safe: 80_084_845n, latest: 80_084_850n };
    const spec: LedgerSpec = { network: "eip155:137", heads, txs: [], call: PERMIT2_CHARGE.calls() };
    const status2 = statusOf(PERMIT2_CHARGE.id);
    const below = walking(spec);
    expect(await status2(issuedAt(PERMIT2_CHARGE.ref("eip155:137"), 80_084_798n), below.reader, query())).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(below.members.asked).toEqual([]);
    const from = walking(spec);
    expect(await status2(issuedAt(PERMIT2_CHARGE.ref("eip155:137"), 80_084_799n), from.reader, query())).toMatchObject({ state: "failed", reason: "instrument-unused" });
    expect(from.members.asked).toEqual(["headers 80084799-80084850"]);
  });
});

/**
 * A reader that refuses the `n`th reader call of each `status` call, as an endpoint that answers a few calls a second
 * refuses the rest (mainnet.base.org answered "request limit reached" after about 30 calls on 2026-12-10). `next()`
 * begins a new `status` call's count.
 */
function rateLimited<R extends object>(reader: R, n: number): { reader: R; next: () => void } {
  let count = 0;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(reader)) {
    out[k] =
      typeof v === "function"
        ? (...args: unknown[]) => {
            count++;
            if (count === n) return Promise.reject(new ReaderError("transport", "request limit reached"));
            return (v as (...a: unknown[]) => unknown).apply(reader, args);
          }
        : v;
  }
  return { reader: out as R, next: () => (count = 0) };
}

describe("the walk under a reader that refuses the twentieth call of every status call", () => {
  // read-status rule 19: a node that serves fewer reads a call still moves the search on. Each call moves the walk on
  // from where the last one stopped, and the walk reaches the head.
  it.each([EXACT, PERMIT2_CHARGE].map((p) => [p.id, p] as const))("%s: every call moves the walk on, and it reaches the head", async (id, p) => {
    const status = statusOf(id);
    const spec: LedgerSpec = { network: NETWORK, heads: { finalized: 190n, safe: 195n, latest: 200n }, txs: [], call: p.calls() };
    const limited = rateLimited(walking(spec, { page: 1 }).reader, 20);
    let search: EvmCursor | undefined;
    const answers: string[] = [];
    for (let call = 0; call < 40; call++) {
      limited.next();
      const a = await status(issuedAt(p.ref(NETWORK), 10n), limited.reader, query(search));
      answers.push(`${a.state}/${a.reason}/${a.search?.proof?.next ?? "-"}`);
      if (a.state !== "pending") break;
      search = a.search;
    }
    const last = answers[answers.length - 1]!;
    expect(last, answers.join(" ")).toBe("failed/instrument-unused/-");
    // Every answer before the last is pending, search-incomplete, its walk further on than the one before.
    const nexts = answers.slice(0, -1).map((s) => {
      expect(s).toMatch(/^pending\/search-incomplete\/\d+$/);
      return BigInt(s.split("/")[2]!);
    });
    expect(nexts.length).toBeGreaterThan(5);
    nexts.forEach((n, i) => i === 0 || expect(n).toBeGreaterThan(nexts[i - 1]!));
  });
});

describe("the transaction the reference names, met by the walk above the final head after its lookup by hash missed", () => {
  // An endpoint behind a load balancer: its index leaves the transaction out of the log listing, and the first read of
  // its receipt by hash in each status call reaches a node that does not hold it yet; the walk meets it in its block.
  // The walk holds its position at that block, so the next call meets it again and settles on it once it is final.
  it.each([EXACT, PERMIT2_CHARGE].map((p) => [p.id, p] as const))("%s: held at its block, met again, and settled once final", async (id, p) => {
    const status = statusOf(id);
    const retry = await p.retry(45n, 84532);
    const heads = { finalized: 40n, safe: 45n, latest: 50n };
    const spec: LedgerSpec = { network: NETWORK, heads, txs: [retry], call: p.calls(undefined, 45n) };
    const blocks: Omit<Blocks, "txs" | "latest"> = {};
    const { reader } = walking(spec, blocks, retry.hash);
    let reads = 0;
    const lagging = { ...reader, receipt: async (h: Hex) => (h.toLowerCase() === retry.hash && reads++ === 0 ? null : reader.receipt(h)) };
    const ref = { ...p.ref(NETWORK), transaction: retry.hash };
    const first = await status(issuedAt(ref, 10n), lagging, query());
    expect(first).toMatchObject({ state: "pending", reason: "below-mark", transaction: retry.hash });
    // The chain moves on: block 45 is final.
    heads.finalized = 50n;
    heads.safe = 55n;
    heads.latest = 60n;
    (blocks as { latest?: bigint }).latest = 60n;
    reads = 0;
    expect(await status(issuedAt(ref, 10n), lagging, query(first.search))).toMatchObject({ state: "settled", transaction: retry.hash, finality: "finalized" });
    // The walk's position held at the transaction's block, 45, above the final head, 40.
    expect(first.search?.proof?.next).toBe(45n);
  });
});

describe("mpp/charge/evm/permit2: a receipt the endpoint names by another transaction's hash", () => {
  // The receipts root commits to no transaction hash. An endpoint that names the payer's retry's receipt by an unrelated
  // transaction's hash (as a receipts cache that joins a reorganised block's receipts with the replaced block's hashes
  // would) gave a body read by that hash, which carries nothing, and the act was dropped: failed, instrument-unused. The
  // walk now reads the receipt and the signed bytes by the hash first, finds them another transaction's, and holds there.
  it("is held to its transaction: the walk ends at its block, never failed, and the call that begins there is unreadable, unparseable", async () => {
    const p = PERMIT2_CHARGE;
    const status = statusOf(p.id);
    const retry = await p.retry(20n, 84532);
    const unrelated: LedgerTx = signed("someone else's transaction", { block: 25n, status: 1, from: `0x${"fe".repeat(20)}` as Hex, to: OTHER, input: "0x", logs: [] });
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [retry, unrelated], call: p.calls(undefined, 20n) };
    // Named honestly, the walk finds the retry, which the listing leaves out: settled.
    expect(await status(issuedAt(p.ref(NETWORK), 10n), walking(spec, {}, retry.hash).reader, query())).toMatchObject({ state: "settled", transaction: retry.hash });
    const { reader } = walking(spec, {}, retry.hash);
    const relabelled = {
      ...reader,
      blockReceipts: async (h: Parameters<typeof reader.blockReceipts>[0]) =>
        (await reader.blockReceipts(h))?.map((r) => (r.transactionHash === retry.hash ? { ...r, transactionHash: unrelated.hash } : r)) ?? null,
    };
    const first = await status(issuedAt(p.ref(NETWORK), 10n), relabelled, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 20n } } });
    expect(await status(issuedAt(p.ref(NETWORK), 10n), relabelled, query(first.search))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

describe("mpp/charge/evm/permit2: the payer's witness transfer carrying H, whose token logged another amount than requested", () => {
  // The asset and the amount never make an act disappear. A fee-on-transfer token logs 990 to the payee and 10 to its
  // fee account for a requested 1,000: the act is found, what moved is what the token logged, and `presented` is `no`.
  const p = PERMIT2_CHARGE;
  const status = statusOf(p.id);
  const feeTaken = async (): Promise<LedgerTx> => {
    const retry = await p.retry(20n, 84532);
    return {
      ...retry,
      logs: [
        { ...retry.logs[0]!, data: encodeAbiParameters([{ type: "uint256" }], [990n]) },
        { address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: PAYER, to: OTHER } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [10n]) },
      ],
    };
  };

  it("is found and settled on, through the walk and through the listing, its moved the 990 the token logged, presented no", async () => {
    const fee = await feeTaken();
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [fee], call: p.calls(undefined, 20n) };
    const settled = { state: "settled", transaction: fee.hash, finality: "finalized", presented: "no", moved: [{ asset: ASSET, amount: "990", to: PAYEE }] };
    expect(await status(issuedAt(p.ref(NETWORK), 10n), walking(spec).reader, query())).toMatchObject(settled);
    expect(await status(issuedAt(p.ref(NETWORK), 10n), ledgerReader(spec), query())).toMatchObject(settled);
  });

  it("a witness transfer whose own nonce's bit the read shows it did not take (unset after its block, or set before it) is an item the read cannot decode, never dropped", async () => {
    const fee = await feeTaken();
    for (const [what, bits] of [
      ["unset after its block", bitmap([])],
      ["set before its block", bitmap([[RETRY_NONCE, 5n]])],
    ] as const) {
      const retry = { ...fee, logs: (await p.retry(20n, 84532)).logs };
      const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [retry], call: bits };
      expect(await status(issuedAt(p.ref(NETWORK), 10n), walking(spec).reader, query()), what).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: [retry.hash] });
    }
  });
});

describe("x402/exact/eip155/eip3009: a walk position that is not this search's", () => {
  // The position carries the block the walk began at and the digest of the network and the filters it walks: a position
  // edited, carried from another sale's search, or given with a lower position, is refused, unreadable, unparseable,
  // never read on to a failed past the act it skipped.
  const p = EXACT;
  const status = statusOf(p.id);
  const heads = { finalized: 40n, safe: 45n, latest: 200n };
  const saleA = { ...p.ref(NETWORK), h: `0x${"a2".repeat(32)}`, presented: { ...p.ref(NETWORK).presented, nonce: `0x${"a2".repeat(32)}` } };
  /** Calls from `search` until an answer is not pending, at most ten. */
  const toEnd = async (ref: unknown, reader: EvmReader, after: bigint, search: EvmCursor | undefined) => {
    let a = await status(issuedAt(ref, after), reader, query(search));
    for (let i = 0; i < 10 && a.state === "pending"; i++) a = await status(issuedAt(ref, after), reader, query(a.search));
    return a;
  };

  it("one that names no digest of its search: unparseable, as a position out of form", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads, txs: [], call: p.calls() };
    const reader = walking(spec, { page: 1 }).reader;
    const a = await status(issuedAt(p.ref(NETWORK), 10n), reader, query());
    const { filters: _, ...unnamed } = a.search!.proof!;
    expect(await status(issuedAt(p.ref(NETWORK), 10n), reader, query({ ...a.search!, proof: unnamed as never }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("one whose next was edited past the act asked about: unparseable", async () => {
    const retry = await p.retry(20n, 84532);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [retry], call: p.calls() };
    expect(await status(issuedAt(p.ref(NETWORK), 10n), walking(spec).reader, query())).toMatchObject({ state: "settled", transaction: retry.hash });
    expect(await status(issuedAt(p.ref(NETWORK), 10n), walking(spec).reader, query({ block: 41n, proof: { next: 30n } } as never))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("another sale's position, given with this sale's reference: unparseable, where read on it skipped the act", async () => {
    const retry = await p.retry(20n, 84532);
    const spec: LedgerSpec = { network: NETWORK, heads, txs: [retry], call: p.calls() };
    const reader = walking(spec, { page: 1 }).reader;
    const a = await status(issuedAt(saleA, 10n), reader, query());
    expect(a).toMatchObject({ state: "pending", search: { proof: { next: 74n } } });
    expect(await toEnd(p.ref(NETWORK), reader, 10n, a.search)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    // Read on its own position, this sale's walk finds the act at block 20.
    expect(await toEnd(p.ref(NETWORK), reader, 10n, undefined)).toMatchObject({ state: "settled", transaction: retry.hash });
  });

  it("this sale's position, carried to a reference stating a lower position than the one it began from: unparseable", async () => {
    const retry = await p.retry(8n, 84532);
    const spec: LedgerSpec = { network: NETWORK, heads, txs: [retry], call: p.calls() };
    const reader = walking(spec, { page: 1 }, retry.hash).reader;
    const a = await status(issuedAt(p.ref(NETWORK), 10n), reader, query());
    expect(a).toMatchObject({ state: "pending", search: { proof: { next: 74n } } });
    expect(await toEnd(p.ref(NETWORK), reader, 5n, a.search)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

describe("x402/exact/eip155/eip3009: a header at the walk's position that never links to the block before it", () => {
  // No chain answers block 29 with the hash the position carries and block 30 with a parent that is not it: a
  // reorganisation shows at the read of block 29 and restarts the walk. The first call ends at the break, having moved on;
  // the call that begins there meets it again and answers unreadable, unparseable, where it answered pending for ever.
  it("ends the walk at the break, pending, and the call that begins there answers unreadable, unparseable", async () => {
    const p = EXACT;
    const status = statusOf(p.id);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: p.calls() };
    const { reader } = walking(spec);
    const broken = {
      ...reader,
      headers: async (from: bigint, to: bigint) =>
        (await reader.headers(from, to)).map((h) => (h !== null && h.number === 30n ? { ...h, parentHash: `0x${"ee".repeat(32)}` as Hex } : h)),
    };
    const first = await status(issuedAt(p.ref(NETWORK), 10n), broken, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 30n } } });
    expect(await status(issuedAt(p.ref(NETWORK), 10n), broken, query(first.search))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("a reorganisation that replaced the block before the position still restarts the walk, pending", async () => {
    const p = EXACT;
    const status = statusOf(p.id);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: p.calls() };
    const blocks: Omit<Blocks, "txs" | "latest"> = { page: 1 };
    const { reader } = walking(spec, blocks);
    const first = await status(issuedAt(p.ref(NETWORK), 10n), rateLimited(reader, 25).reader, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete" });
    const next = first.search!.proof!.next;
    blocks.fork = { from: next - 1n, tag: 1 };
    expect(await status(issuedAt(p.ref(NETWORK), 10n), reader, query(first.search))).toMatchObject({ state: "failed", reason: "instrument-unused" });
  });
});

describe("mpp/charge/evm/permit2: an invalidation of the nonce's bit, shown to take it only within its block", () => {
  // invalidateUnorderedNonces does not revert on a bit already set, so an invalidation over a bit unset at the block
  // before shows only that the bit was taken within its block (SeenEvm.takenIn): alone, it proves no absence; where
  // another transaction of that block is shown to have taken the bit itself, the value admits one consumer, and that one
  // is named. 0.8.0 named the invalidation in both cases below.
  const p = PERMIT2_CHARGE;
  const status = statusOf(p.id);

  it("alone in its block: no absence proven, absence-unproven, through the walk read whole", async () => {
    const tx: LedgerTx = signed("the payer's lone invalidation", { block: 20n, status: 1, from: PAYER, to: PERMIT2, input: "0x", logs: [invalidation(NONCE)] });
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [tx], call: bitmap([[NONCE, 20n]]) };
    expect(await status(issuedAt(p.ref(NETWORK), 10n), walking(spec).reader, query())).toMatchObject({ state: "pending", reason: "absence-unproven" });
  });

  it("in the transaction that holds the payer's witness transfer under the nonce, after it: the transfer is named, failed, instrument-consumed, other-account", async () => {
    const tx: LedgerTx = signed("transfer elsewhere, then invalidation", { block: 20n, status: 1, from: PAYER, to: PERMIT2, input: permit2Call(NONCE, OTHER), logs: [paid(OTHER), invalidation(NONCE)] });
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [tx], call: bitmap([[NONCE, 20n]]) };
    expect(await status(issuedAt(p.ref(NETWORK), 10n), walking(spec).reader, query())).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: tx.hash, carries: "other-account" });
  });

  it("after it in its block, a wrapped witness transfer that swallowed Permit2's revert and moved the tokens itself: the wrapped call is named, failed, instrument-consumed, other-account", async () => {
    const inv: LedgerTx = signed("the invalidation that took the bit", { block: 20n, status: 1, from: PAYER, to: PERMIT2, input: "0x", logs: [invalidation(NONCE)] });
    const wrapped: LedgerTx = signed("a wrapper's call holding the witness transfer", {
      block: 20n,
      status: 1,
      from: `0x${"fa".repeat(20)}` as Hex,
      to: OTHER,
      input: `0x12345678${permit2Call(NONCE, OTHER).slice(2)}` as Hex,
      logs: [paid(OTHER)],
    });
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [inv, wrapped], call: bitmap([[NONCE, 20n]]) };
    expect(await status(issuedAt(p.ref(NETWORK), 10n), walking(spec).reader, query())).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: wrapped.hash, carries: "other-account" });
  });
});

describe("a read given no position makes no walk, on any network", () => {
  // With no position the walk would start at block 0: on Ethereum below Byzantium, whose receipts no endpoint gives in a
  // form their root admits, and over the network's whole history. The read keeps its listing and answers
  // absence-unproven, as the other families' reads do.
  it.each([EXACT, PERMIT2_CHARGE].map((p) => [p.id, p] as const))("%s: absence-unproven, no header read", async (id, p) => {
    const status = statusOf(id);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: p.calls() };
    const { reader, members } = walking(spec);
    expect(await status(p.ref(NETWORK), reader, { act: "payment", finality: "finalized" })).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(members.asked).toEqual([]);
  });

  it("x402/exact/eip155/eip3009 on Ethereum walks from Byzantium, 4,370,000, and no lower", async () => {
    const status = statusOf(EXACT.id);
    const heads = { finalized: 4_370_040n, safe: 4_370_045n, latest: 4_370_050n };
    const spec: LedgerSpec = { network: "eip155:1", heads, txs: [], call: EXACT.calls() };
    const below = walking(spec);
    expect(await status(issuedAt(EXACT.ref("eip155:1"), 4_369_998n), below.reader, query())).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(below.members.asked).toEqual([]);
    const from = walking(spec);
    expect(await status(issuedAt(EXACT.ref("eip155:1"), 4_369_999n), from.reader, query())).toMatchObject({ state: "failed", reason: "instrument-unused" });
    expect(from.members.asked).toEqual(["headers 4369999-4370050"]);
  });
});

// The receipt an endpoint answers by a transaction's hash is not the one the block's receipts root commits to. The walk
// holds it to the root-verified receipt it met, its status among the members the root covers, and a transaction the
// walk met is classified by that root-verified receipt, never by its answer by hash: the transaction the reference names,
// read by its hash before the search, among them. Here the payer's act under V, at block 20, succeeded, and the
// endpoint answers its receipt by hash with status 0 and the same logs: always, or only at the lookup before the search.
describe.each(PAIRINGS.map((p) => [p.id, p] as const))("%s: a receipt by hash with status 0 for a transaction the walk met succeeded", (id, p) => {
  const status = statusOf(id);

  /** The walking reader of the act's ledger, its receipt by hash answering status 0 on the calls `lies` names. */
  async function lying(lies: (call: number) => boolean) {
    const act = await p.retry(20n, 84532);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [act], call: p.calls(undefined, 20n) };
    const { reader } = walking(spec);
    let calls = 0;
    const receipt = reader.receipt;
    reader.receipt = async (tx) => {
      const r = await receipt(tx);
      return r !== null && tx.toLowerCase() === act.hash.toLowerCase() && lies(calls++) ? { ...r, status: 0 } : r;
    };
    return { act, reader };
  }

  it("named by the reference, its receipt by hash always status 0: the label check refuses the endpoint, never failed", async () => {
    const { act, reader } = await lying(() => true);
    const a = await status(issuedAt({ ...p.ref(NETWORK), transaction: act.hash }, 10n), reader, query());
    expect(a.state).not.toBe("failed");
    expect(a).toMatchObject({ state: "pending", reason: "search-incomplete" });
  });

  it("named by the reference, its receipt by hash status 0 at the lookup alone: classified by the walk's receipt, settled", async () => {
    const { act, reader } = await lying((call) => call === 0);
    const a = await status(issuedAt({ ...p.ref(NETWORK), transaction: act.hash }, 10n), reader, query());
    expect(a).toMatchObject({ state: "settled", transaction: act.hash, finality: "finalized" });
  });

  // The reference names no transaction, as a buyer's names none, or a settler's before it records one: the log listing
  // meets the act first and reads its receipt by hash, answered status 0 at that read alone, as a load-balanced endpoint's
  // stale backend or a proxy answers it; the label check's read is honest. The walk then meets the act. Before lcp 0.9.0's
  // fix the listing's classification stood, and the walk, read whole, proved it: failed, instrument-unused.
  it("named by no reference, met by the listing, its receipt by hash status 0 at the listing's read alone: classified by the walk's receipt, settled", async () => {
    const { act, reader } = await lying((call) => call === 0);
    const a = await status(issuedAt(p.ref(NETWORK), 10n), reader, query());
    expect(a).toMatchObject({ state: "settled", transaction: act.hash, finality: "finalized" });
  });
});

// A stale backend's log listing names a transaction no block of the range holds, as one a reorganisation replaced, and
// its receipt by hash: the payer's cancellation of the value (Permit2's invalidation of the nonce's bit), at block 25.
// The walk reads every block from 11 to 50 and meets none. Before lcp 0.9.0's fix the listing's row stood in the read the
// walk proved: an EIP-3009 read answered failed, instrument-consumed, naming it, the value read unconsumed; the Permit2
// read held at absence-unproven on it. The walk is the search for the blocks it read, and the row is dropped.
describe.each(PAIRINGS.map((p) => [p.id, p] as const))("%s: the listing's row of a transaction no block the walk read holds", (id, p) => {
  const status = statusOf(id);
  it("is dropped: the walk, read whole, proves nothing landed, failed, instrument-unused", async () => {
    const phantom =
      p.id === PERMIT2_CHARGE.id
        ? signed("a cancellation no block holds", { block: 25n, status: 1, from: PAYER, to: PERMIT2, input: "0x", logs: [invalidation(NONCE)] })
        : cancellation(25n);
    const listed: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [phantom], call: p.calls() };
    // The listing alone, on a network the walk does not cover, holds the row, and its absence is unproven.
    const unwalked = { ...listed, network: "eip155:56" };
    expect(await status(issuedAt(p.ref("eip155:56"), 10n), ledgerReader(unwalked), query())).toMatchObject({ state: "pending", reason: "absence-unproven" });
    const reader = walkingReader(ledgerReader(listed), { txs: [], latest: HEADS.latest });
    const a = await status(issuedAt(p.ref(NETWORK), 10n), reader, query());
    expect(a).toMatchObject({ state: "failed", reason: "instrument-unused", finality: "finalized" });
    expect(JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(phantom.hash);
  });
});

// The body a Permit2 transaction is classified by holds the call that carries the nonce or the witness. The walk holds a
// transaction's signed bytes to its hash; the body an endpoint answers by that hash (`eth_getTransactionByHash`) names
// the hash and nothing more holds it. Here the payer's witness transfer under another nonce lands at block 20 and the
// endpoint answers its body by hash with no call data. Before lcp 0.9.0's fix the read classified it by that body, found
// no call, and the walk, read whole, proved the absence: failed, instrument-unused.
describe("mpp/charge/evm/permit2: a transaction the walk met, its body by hash answered with other call data", () => {
  const p = PERMIT2_CHARGE;
  const status = statusOf(p.id);
  it.each(["met by the listing", "left out by the listing"])("%s: classified by the body its signed bytes hold, settled", async (how) => {
    const act = await p.retry(20n, 84532);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [act], call: p.calls(undefined, 20n) };
    const { reader } = walking(spec, {}, how === "left out by the listing" ? act.hash : undefined);
    const body = reader.transaction;
    reader.transaction = async (h) => {
      const t = await body(h);
      return t !== null && h.toLowerCase() === act.hash.toLowerCase() ? { ...t, input: "0x" as Hex } : t;
    };
    expect(await status(issuedAt(p.ref(NETWORK), 10n), reader, query())).toMatchObject({ state: "settled", transaction: act.hash, finality: "finalized" });
  });
});

// A reader that starts no read past a deadline of its own finishes the block in hand, as the settler's does (the profile
// eip155-block-walk, rule 14): here the deadline passes while block 20's receipts are read, and the reader then answers
// only that block's reads, the label reads of its transaction and the calls at it and at the block before it, until the
// walk asks for another header page or block; every other read it refuses. The payer's Permit2 transfer under another
// nonce lands at block 20, and the read classifies it by Permit2's bitmap at block 20 and block 19. Before lcp 0.9.0's
// fix those reads came after the walk, once block 21's read had been asked for, and were refused: the walk was held at
// block 20, and every call that read block 20's receipts at its deadline ended there. They are now part of block 20's
// read.
describe("mpp/charge/evm/permit2: the block in hand, its classification reads finished with it", () => {
  const p = PERMIT2_CHARGE;
  const status = statusOf(p.id);
  /** `reader`, its deadline passing while block 20's receipts are read, as above; `asked` the reads it answered past it. */
  function spent(reader: ReturnType<typeof walking>["reader"], hash: Hex) {
    let past = false;
    let inHand = false;
    const asked: string[] = [];
    const refused = (): Promise<never> => Promise.reject(new ReaderError("timeout", "past the deadline"));
    const own = (t: Hex): boolean => inHand && t.toLowerCase() === hash.toLowerCase();
    const spentReader = {
      ...reader,
      logs: (f: Parameters<typeof reader.logs>[0]) => (past ? refused() : reader.logs(f)),
      headers: (a: bigint, b: bigint) => {
        inHand = false;
        return past ? refused() : reader.headers(a, b);
      },
      blockReceipts: async (h: Parameters<typeof reader.blockReceipts>[0]) => {
        inHand = false;
        if (past) return refused();
        const rs = await reader.blockReceipts(h);
        if (h.number === 20n) past = inHand = true;
        return rs;
      },
      receipt: (t: Hex) => (past && !own(t) ? refused() : reader.receipt(t)),
      raw: (t: Hex) => (past && !own(t) ? refused() : reader.raw(t)),
      call: (to: Hex, data: Hex, block: bigint) => {
        if (!past) return reader.call(to, data, block);
        if (!inHand || (block !== 20n && block !== 19n)) return refused();
        asked.push(`call ${block}`);
        return reader.call(to, data, block);
      },
    };
    return { reader: spentReader, asked };
  }

  it("settles on the transfer the walk met there in the call that read the block, its bitmap read with the block", async () => {
    const retry = await p.retry(20n, 84532);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [retry], call: p.calls(undefined, 20n) };
    // Ten headers a page: the walk asks for block 21's header page after block 20.
    const { reader, asked } = spent(walking(spec, { page: 10 }, retry.hash).reader, retry.hash);
    expect(await status(issuedAt(p.ref(NETWORK), 10n), reader, query())).toMatchObject({ state: "settled", transaction: retry.hash, finality: "finalized", presented: "no" });
    expect(asked).toEqual(["call 20", "call 19"]);
  });
});

/** `ref` stating the position at issue at block `n` under another hash than the block's. */
const elsewhere = <R>(ref: R, n: bigint): R => ({ ...(ref as object), position: atIssueElsewhere(n) }) as R;

// The position at issue names its block by its hash too, and the walk holds the two together before it proves anything
// from it (rule 5): a block hash commits to every block before it, so a position whose hash the chain holds names a
// block that existed before the option did. Before this check, a position whose number the chain holds under another
// block was read as the seller's, and the read answered failed from it.
describe.each(PAIRINGS.map((p) => [p.id, p] as const))("%s: the position at issue held to the chain by its block's hash", (id, p) => {
  const status = statusOf(id);
  const POSITION_MISMATCH = { state: "unreadable", reason: "position-mismatch", foreign: [] };

  it("under another hash, nothing landed and the bound passed: position-mismatch at every call, never failed, nothing read past the position", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: p.calls() };
    const { reader, members } = walking(spec, { page: 1 });
    expect(await status(elsewhere(p.ref(NETWORK), 10n), reader, query())).toEqual(POSITION_MISMATCH);
    expect(await status(elsewhere(p.ref(NETWORK), 10n), reader, query())).toEqual(POSITION_MISMATCH);
    expect(members.asked).toEqual(["headers 10-50", "headers 10-50"]);
  });

  it("under another hash, an act the listing finds: settled", async () => {
    const retry = await p.retry(20n, 84532);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [retry], call: p.calls(undefined, 20n) };
    expect(await status(elsewhere(p.ref(NETWORK), 10n), walking(spec).reader, query())).toMatchObject({ state: "settled", transaction: retry.hash });
  });

  it("at the latest head, where the walk has no block to read: held all the same", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: { finalized: 50n, safe: 50n, latest: 50n }, txs: [], call: p.calls() };
    expect(await status(elsewhere(p.ref(NETWORK), 50n), walking(spec).reader, query())).toEqual(POSITION_MISMATCH);
    const { reader, members } = walking(spec);
    expect(await status(issuedAt(p.ref(NETWORK), 50n), reader, query())).toMatchObject({ state: "failed", reason: "instrument-unused", through: 50n });
    expect(members.asked).toEqual(["headers 50-50"]);
  });

  it("the walk's position is bound to the hash: carried to a reference stating the same block under another, unparseable", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: { finalized: 190n, safe: 195n, latest: 200n }, txs: [], call: p.calls() };
    const { reader, members } = walking(spec, { page: 1 });
    const first = await status(issuedAt(p.ref(NETWORK), 10n), reader, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 74n } } });
    const asked = members.asked.length;
    expect(await status(elsewhere(p.ref(NETWORK), 10n), reader, query(first.search))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(members.asked.length).toBe(asked);
  });
});

// The walk's end is fixed at the latest head of the call that begins it, the first that shows the instrument presented
// can no longer land, and the position carries it (rule 13). A walk that followed the head never ended through a reader
// that serves headers slower than the chain makes blocks: every call read 63 headers here, and the chain made 100.
describe.each(PAIRINGS.map((p) => [p.id, p] as const))("%s: the walk's end, fixed where the walk begins", (id, p) => {
  const status = statusOf(id);
  /** A ledger whose heads and blocks `to` moves on, its reader serving one header a call, 64 calls a `status` call. */
  function growing(call: NonNullable<LedgerSpec["call"]>, txs: LedgerTx[] = []) {
    const heads = { finalized: 190n, safe: 195n, latest: 200n };
    const blocks: Omit<Blocks, "txs" | "latest"> = { page: 1 };
    const { reader, members } = walking({ network: NETWORK, heads, txs, call }, blocks);
    const to = (latest: bigint): void => {
      Object.assign(heads, { finalized: latest - 10n, safe: latest - 5n, latest });
      (blocks as { latest?: bigint }).latest = latest;
    };
    return { reader, members, to };
  }

  it("a chain that makes blocks faster than the reader serves them: the walk reads to the first call's head, failed, through it", async () => {
    const { reader, to } = growing(p.calls());
    const answers: Awaited<ReturnType<Status>>[] = [];
    let latest = 200n;
    for (let call = 0; call < 10; call++) {
      const a = await status(issuedAt(p.ref(NETWORK), 10n), reader, query(answers.at(-1)?.search));
      answers.push(a);
      if (a.state !== "pending") break;
      expect(a).toMatchObject({ reason: "search-incomplete", rangeLeft: true, search: { proof: { end: 200n } } });
      to((latest += 100n));
    }
    expect(answers.map((a) => a.search?.proof?.next)).toEqual([74n, 137n, 200n, undefined]);
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-unused", finality: "finalized", through: 200n });
  });

  // The pages beside the walk read on from where they stood to each call's latest head, and find an act above the end;
  // `failed` claims nothing above its `through` (rule 13). Before lcp 0.9.0's fix round the walk, once begun, replaced
  // the pages, and the read answered failed, through the end, with the retry at 250 landed and final.
  it("an act that lands after that end: the pages beside the walk find it, settled, never failed", async () => {
    const txs: LedgerTx[] = [];
    const { reader, to } = growing(p.calls(undefined, 250n), txs);
    const first = await status(issuedAt(p.ref(NETWORK), 10n), reader, query());
    const retry = await p.retry(250n, 84532);
    txs.push(retry);
    to(300n);
    let a = first;
    for (let call = 0; call < 10 && a.state === "pending"; call++) a = await status(issuedAt(p.ref(NETWORK), 10n), reader, query(a.search));
    expect(a).toMatchObject({ state: "settled", transaction: retry.hash, position: 250n });
  });

  it("an endpoint whose latest head is below the end: pending while the walk moves on, unreadable, history-gap, once it does not, and failed once it serves the end", async () => {
    const { reader, to } = growing(p.calls());
    const first = await status(issuedAt(p.ref(NETWORK), 10n), reader, query());
    expect(first).toMatchObject({ state: "pending", search: { proof: { next: 74n, end: 200n } } });
    // Another backend, its latest head block 100.
    to(100n);
    const second = await status(issuedAt(p.ref(NETWORK), 10n), reader, query({ ...first.search!, block: 11n }));
    expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { proof: { next: 101n, end: 200n } } });
    expect(await status(issuedAt(p.ref(NETWORK), 10n), reader, query(second.search))).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    to(300n);
    let a = second;
    for (let call = 0; call < 10 && a.state === "pending"; call++) a = await status(issuedAt(p.ref(NETWORK), 10n), reader, query(a.search));
    expect(a).toMatchObject({ state: "failed", reason: "instrument-unused", through: 200n });
  });
});

// The instrument presented lapsed, the walk began, and its single-use value is then taken by a transaction above the
// walk's end: a cancellation, which EIP-3009 takes after `validBefore`, or another signature of the payer's over the
// same Permit2 nonce with a later deadline. A value read consumed is never failed without its transaction (read-status
// rule 23), which no block below the end holds: the pages beside the walk find it, and the end never moves.
describe("the value taken above the walk's end, after the walk began", () => {
  it.each([
    [EXACT.id, EXACT, (block: bigint) => cancellation(block), (from: bigint) => eip3009Calls(from), { state: "failed", reason: "instrument-consumed", through: 200n }],
    [
      PERMIT2_CHARGE.id,
      PERMIT2_CHARGE,
      (block: bigint) => permit2Transfer("the payer's later transfer under the same nonce", block, NONCE),
      (from: bigint) => bitmap([[NONCE, from]]),
      { state: "settled", finality: "finalized" },
    ],
  ] as const)("%s: never failed, instrument-unused; the pages beside the walk find the transaction", async (id, p, taking, calls, want) => {
    const status = statusOf(id);
    const heads = { finalized: 190n, safe: 195n, latest: 200n };
    // At block 250, which the first call's chain has not reached.
    const taker = taking(250n);
    const blocks: Omit<Blocks, "txs" | "latest"> = { page: 1 };
    const { reader } = walking({ network: NETWORK, heads, txs: [taker], call: calls(250n) }, blocks);
    const first = await status(issuedAt(p.ref(NETWORK), 10n), reader, query());
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 74n, end: 200n } } });
    Object.assign(heads, { finalized: 290n, safe: 295n, latest: 300n });
    (blocks as { latest?: bigint }).latest = 300n;
    const answers = [first];
    for (let call = 0; call < 12 && answers.at(-1)!.state === "pending"; call++) {
      answers.push(await status(issuedAt(p.ref(NETWORK), 10n), reader, query(answers.at(-1)!.search)));
    }
    for (const a of answers.slice(0, -1)) expect(a).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { proof: { end: 200n } } });
    expect(answers.at(-1)).toMatchObject({ ...want, transaction: taker.hash });
  });
});

// The value taken at or below the position at issue, its transaction first named by a stale listing at a block the walk
// then read and did not meet it in (eip155-block-walk rule 8): the value read consumed where the walk's end was fixed,
// so no transaction above that end took it, and the read looks below the position, as it does with no walk.
describe("the value read consumed where the walk's end was fixed, its transaction not met by the walk", () => {
  it("x402/exact/eip155/eip3009: the end stays fixed while the chain grows, and the read below the position finds it, failed, before-position", async () => {
    const status = statusOf(EXACT.id);
    const heads = { finalized: 190n, safe: 195n, latest: 200n };
    const taker = cancellation(8n);
    // The stale backend's row: the cancellation, at block 150, which no block the walk reads holds there.
    const stale = { ...taker, block: 150n };
    const blocks: Omit<Blocks, "txs" | "latest"> = { page: 20 };
    const spec: LedgerSpec = { network: NETWORK, heads, txs: [taker], call: eip3009Calls(8n) };
    const { reader } = walking(spec, blocks);
    let lying = true;
    const of = ledgerReader({ ...spec, txs: [stale] });
    const balanced = {
      ...reader,
      logs: async (f: Parameters<typeof of.logs>[0]) => (lying ? of.logs(f) : reader.logs(f)),
      receipt: async (h: Hex) => (lying ? of.receipt(h) : reader.receipt(h)),
    };
    const first = await status(issuedAt(EXACT.ref(NETWORK), 10n), balanced, query());
    // The walk, read whole in the call, met no such transaction, and its row is dropped.
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 201n, end: 200n } } });
    lying = false;
    Object.assign(heads, { finalized: 290n, safe: 295n, latest: 300n });
    (blocks as { latest?: bigint }).latest = 300n;
    expect(await status(issuedAt(EXACT.ref(NETWORK), 10n), balanced, query(first.search))).toMatchObject({
      state: "failed",
      reason: "before-position",
      transaction: taker.hash,
      through: 200n,
    });
  });
});

// ── lcp 0.9.0's fix round: the search's end (rule 13), the acts a position carries, the pages beside the walk.

/** A chain at final head `final` and latest head `latest`, its blocks of fork `fork`, through a reader that walks. */
function chainAt(x: {
  final: bigint;
  latest: bigint;
  txs: readonly LedgerTx[];
  call: NonNullable<LedgerSpec["call"]>;
  fork?: Blocks["fork"];
  page?: number;
  network?: string;
  logRange?: bigint;
  /** `none`, a listing that names nothing; `refused`, one the endpoint refuses, as publicnode refuses a filter with no address. */
  logs?: "none" | "refused";
}) {
  const spec: LedgerSpec = {
    network: x.network ?? NETWORK,
    heads: { finalized: x.final, safe: x.final, latest: x.latest },
    txs: x.txs,
    call: x.call,
    ...(x.logRange === undefined ? {} : { logRange: x.logRange }),
  };
  const { reader, members } = walking(spec, { page: x.page ?? 4096, ...(x.fork === undefined ? {} : { fork: x.fork }) });
  if (x.logs === "none") return { reader: { ...reader, logs: async () => [] }, members };
  if (x.logs === "refused") return { reader: { ...reader, logs: () => Promise.reject(new ReaderError("transport", "an address is required")) }, members };
  return { reader, members };
}
const at10 = <R>(ref: R): R => issuedAt(ref, 10n);
const TWO = [EXACT, PERMIT2_CHARGE] as const;

// The end the walk reads to is the latest head of the call that fixes it, and `failed` claims no block above the final
// head of the call that answers. A walk that ended at the final head would leave the payer's retry under another
// single-use value, landed above it, to the pages alone: here a listing that names nothing.
describe.each(PAIRINGS.map((p) => [p.id, p] as const))("%s: the walk reads to the latest head, and failed claims the final head", (id, p) => {
  const status = statusOf(id);
  it("a retry above the final head that no listing names: the walk meets it, pending, below-mark, naming it", async () => {
    const retry = await p.retry(195n, 84532);
    const { reader } = chainAt({ final: 190n, latest: 200n, txs: [retry], call: p.calls(undefined, 195n), logs: "none" });
    expect(await status(at10(p.ref(NETWORK)), reader, query())).toMatchObject({ state: "pending", reason: "below-mark", transaction: retry.hash, position: 195n });
  });

  // Before lcp 0.9.0's fix round the answer stated the latest head, 200, though a reorganisation could still land the
  // payer's retry at 198, inside what it claimed.
  it("nothing landed: failed, through the final head of the call that answers, below the end", async () => {
    const { reader } = chainAt({ final: 190n, latest: 200n, txs: [], call: p.calls() });
    expect(await status(at10(p.ref(NETWORK)), reader, query())).toMatchObject({ state: "failed", reason: "instrument-unused", through: 190n });
  });
});

// An act once named is never forgotten (rule 4): the position carries each act found above the final head, by its
// transaction and the block it was seen in, and the next call reads it first. Before lcp 0.9.0's fix round each form here
// answered failed, instrument-unused, at the second call: the read had named the payment and lost it.
describe.each(TWO.map((p) => [p.id, p] as const))("%s: an act named above the final head", (id, p) => {
  const status = statusOf(id);
  it("the next call's backend is one block behind it: never failed, and a later call settles on it", async () => {
    const retry = await p.retry(200n, 84532);
    const one = await status(at10(p.ref(NETWORK)), chainAt({ final: 190n, latest: 200n, txs: [retry], call: p.calls(undefined, 200n) }).reader, query());
    expect(one).toMatchObject({ state: "pending", reason: "below-mark", transaction: retry.hash, search: { acts: [{ transaction: retry.hash, block: 200n }] } });
    const two = await status(at10(p.ref(NETWORK)), chainAt({ final: 190n, latest: 199n, txs: [retry], call: p.calls(undefined, 200n) }).reader, query(one.search));
    expect(two).toMatchObject({ state: "pending", reason: "absence-unproven", search: { acts: [{ transaction: retry.hash, block: 200n }] } });
    const three = await status(at10(p.ref(NETWORK)), chainAt({ final: 290n, latest: 300n, txs: [retry], call: p.calls(undefined, 200n) }).reader, query(two.search));
    expect(three).toMatchObject({ state: "settled", transaction: retry.hash, position: 200n });
  });

  it("a one-block reorganisation lands it one block later, where no listing names it: pending, below-mark, naming it there", async () => {
    const retry = await p.retry(200n, 84532);
    const one = await status(at10(p.ref(NETWORK)), chainAt({ final: 190n, latest: 200n, txs: [retry], call: p.calls(undefined, 200n), logs: "none" }).reader, query());
    expect(one).toMatchObject({ state: "pending", reason: "below-mark", transaction: retry.hash, position: 200n });
    const later = { ...retry, block: 201n };
    const fork = { from: 200n, tag: 1 };
    const two = await status(at10(p.ref(NETWORK)), chainAt({ final: 191n, latest: 203n, txs: [later], call: p.calls(undefined, 201n), fork, logs: "none" }).reader, query(one.search));
    expect(two).toMatchObject({ state: "pending", reason: "below-mark", transaction: retry.hash, position: 201n });
  });

  it("one a reorganisation replaced for good: proves nothing until the final head passes its block, then failed", async () => {
    const retry = await p.retry(200n, 84532);
    const one = await status(at10(p.ref(NETWORK)), chainAt({ final: 190n, latest: 200n, txs: [retry], call: p.calls(undefined, 200n) }).reader, query());
    const fork = { from: 200n, tag: 1 };
    const two = await status(at10(p.ref(NETWORK)), chainAt({ final: 195n, latest: 210n, txs: [], call: p.calls(), fork }).reader, query(one.search));
    // The walk began in that call, its end its latest head, 210.
    expect(two).toMatchObject({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { proof: { end: 210n }, acts: [{ transaction: retry.hash, block: 200n }] } });
    const three = await status(at10(p.ref(NETWORK)), chainAt({ final: 205n, latest: 210n, txs: [], call: p.calls(), fork }).reader, query(two.search));
    expect(three).toMatchObject({ state: "failed", reason: "instrument-unused", through: 205n });
  });
});

describe("the payer's second signature over the presented Permit2 nonce, a later deadline, named above the final head", () => {
  // Its proxy's call: permit (token, amount, nonce, deadline), owner, witness (to, validAfter).
  it("the next call's backend is one block behind it: never failed, the bit's two reads its search", async () => {
    const status = statusOf("x402/exact/eip155/permit2");
    const proxy = "0x402085c248eea27d92e8b30b2c58ed07f9e20001" as Hex;
    const w = (x: string | bigint): string => (typeof x === "bigint" ? x.toString(16) : x.slice(2).toLowerCase()).padStart(64, "0");
    const input = `0x13cd3b53${w(ASSET)}${w(1000n)}${w(NONCE)}${w(9000n)}${w(PAYER)}${w(PAYEE)}${w(0n)}${w(0x100n)}${w(0n)}` as Hex;
    const t = signed("the payer's second signature", { block: 200n, status: 1, from: PAYEE, to: proxy, input, logs: [paid(PAYEE)] });
    const ref = at10({
      network: NETWORK,
      payee: PAYEE,
      h: NONCE,
      asset: ASSET,
      payer: PAYER,
      deadline: BOUND,
      presented: { token: ASSET, amount: "1000", nonce: NONCE, deadline: BOUND, spender: proxy, owner: PAYER, to: PAYEE, validAfter: "0" },
    });
    const call = bitmap([[NONCE, 200n]]);
    const one = await status(ref, chainAt({ final: 190n, latest: 200n, txs: [t], call }).reader, query());
    expect(one).toMatchObject({ state: "pending", reason: "below-mark", transaction: t.hash });
    const two = await status(ref, chainAt({ final: 190n, latest: 199n, txs: [t], call }).reader, query(one.search));
    expect(two.state).toBe("pending");
    expect(await status(ref, chainAt({ final: 290n, latest: 300n, txs: [t], call }).reader, query(two.search))).toMatchObject({ state: "settled", transaction: t.hash });
  });

  it("mpp/charge/evm/permit2, the payer's later transfer under the presented nonce: never failed, and a later call settles on it", async () => {
    const p = PERMIT2_CHARGE;
    const status = statusOf(p.id);
    const t = permit2Transfer("the payer's later transfer under the same nonce", 200n, NONCE);
    const call = bitmap([[NONCE, 200n]]);
    const one = await status(at10(p.ref(NETWORK)), chainAt({ final: 190n, latest: 200n, txs: [t], call }).reader, query());
    expect(one).toMatchObject({ state: "pending", reason: "below-mark", transaction: t.hash });
    const two = await status(at10(p.ref(NETWORK)), chainAt({ final: 190n, latest: 199n, txs: [t], call }).reader, query(one.search));
    expect(two).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(await status(at10(p.ref(NETWORK)), chainAt({ final: 290n, latest: 300n, txs: [t], call }).reader, query(two.search))).toMatchObject({ state: "settled", transaction: t.hash });
  });
});

// The end is fixed by the first call that reads, at the final mark, that the instrument can land no more, whatever its
// pages did, and the walk begins there. Before lcp 0.9.0's fix round the walk began only once the pages were read whole:
// through an endpoint that refuses `eth_getLogs`, or serves 10 blocks of it a page, it never began.
describe.each(TWO.map((p) => [p.id, p] as const))("%s: pages that are refused, narrow or not served never keep the walk from beginning", (id, p) => {
  const status = statusOf(id);
  it("refused: failed, through the final head, in the first call", async () => {
    const { reader } = chainAt({ final: 1990n, latest: 2000n, txs: [], call: p.calls(), logs: "refused" });
    expect(await status(at10(p.ref(NETWORK)), reader, query())).toMatchObject({ state: "failed", reason: "instrument-unused", through: 1990n });
  });
  it("refused: the walk finds the payer's retry, settled", async () => {
    const retry = await p.retry(150n, 84532);
    const { reader } = chainAt({ final: 1990n, latest: 2000n, txs: [retry], call: p.calls(undefined, 150n), logs: "refused" });
    expect(await status(at10(p.ref(NETWORK)), reader, query())).toMatchObject({ state: "settled", transaction: retry.hash });
  });
  it("ten blocks a page: failed, through the final head, in the first call", async () => {
    const { reader } = chainAt({ final: 1990n, latest: 2000n, txs: [], call: p.calls(), logRange: 10n });
    expect(await status(at10(p.ref(NETWORK)), reader, query())).toMatchObject({ state: "failed", reason: "instrument-unused", through: 1990n });
  });
  it("not served: an endpoint that refuses every log query as history it does not hold: failed, through the final head", async () => {
    const { reader } = chainAt({ final: 1990n, latest: 2000n, txs: [], call: p.calls() });
    const unlisted = { ...reader, logs: () => Promise.reject(new ReaderError("history", "no log index")) };
    expect(await status(at10(p.ref(NETWORK)), unlisted, query())).toMatchObject({ state: "failed", reason: "instrument-unused", through: 1990n });
  });
});

// A node that refuses the reads the walk needs never gives the proof, and is never told it has range left for ever
// (eip155-block-walk rule 3). Each call's walk moves nowhere, refused at its start; the pages beside it, from block 11 to the latest
// head, 200,000, read 80,000 blocks a call (eight pages of 10,000). While they move on the answer is `pending`,
// `search-incomplete`, with range left while they have range left; once they read to the head and move nowhere, the
// answer is `unreadable` by the refused read's reason (read-status rule 19).
describe.each(TWO.map((p) => [p.id, p] as const))("%s: a node that refuses the walk's headers and blocks' receipts", (id, p) => {
  const status = statusOf(id);
  it("answers search-incomplete while the pages beside the walk move on, with range left only while they have it, then unreadable", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: { finalized: 190_000n, safe: 190_000n, latest: 200_000n }, txs: [], call: p.calls() };
    const reader = { ...ledgerReader(spec), ...NO_WALK };
    const answers: { state: string; reason?: string; rangeLeft?: boolean; search?: EvmCursor }[] = [];
    let search: EvmCursor | undefined;
    for (let call = 0; call < 6; call++) {
      const a = (await status(at10(p.ref(NETWORK)), reader, query(search))) as (typeof answers)[number];
      answers.push(a);
      if (a.state !== "pending") break;
      search = a.search;
    }
    expect(answers.map((a) => [a.state, a.reason, a.rangeLeft])).toEqual([
      ["pending", "search-incomplete", true],
      ["pending", "search-incomplete", true],
      ["pending", "search-incomplete", false],
      ["unreadable", "history-gap", undefined],
    ]);
    // The pages moved on in each pending call; the walk, begun in the first, never moved from the search's start.
    expect(answers.slice(0, 3).map((a) => a.search!.block)).toEqual([80_011n, 160_011n, 190_001n]);
    expect(answers.slice(0, 3).every((a) => a.search!.proof!.next === 11n && a.search!.proof!.from === 11n)).toBe(true);
  });
});

// A walk read to its end that cannot answer `failed` keeps looking above it by the pages beside it (rule 3). Before lcp
// 0.9.0's fix round it never read above its end, and a landed payment was never found.
describe("a walk read whole to its end that cannot answer failed: the pages beside it find the payer's act above the end", () => {
  /** A transaction of the payer's whose signed bytes are no transaction the read decodes. */
  const odd = (tag: string, to: Hex, logs: LedgerTx["logs"]): LedgerTx => {
    const raw = `0x7e${Buffer.from(tag).toString("hex")}` as Hex;
    return { hash: keccak256(raw) as Hex, raw, block: 20n, status: 1, from: PAYER, to, input: "0x", logs };
  };
  it.each([
    ["mpp/charge/evm/permit2, an item it cannot decode", PERMIT2_CHARGE, () => odd("odd", ASSET, [paid(OTHER)]), PERMIT2_CHARGE.calls(undefined, 250n)],
    [
      "mpp/charge/evm/permit2, an invalidation shown to take the bit only within its block",
      PERMIT2_CHARGE,
      () => signed("the invalidation", { block: 20n, status: 1, from: PAYER, to: PERMIT2, input: "0x", logs: [invalidation(NONCE)] }),
      bitmap([
        [NONCE, 20n],
        [RETRY_NONCE, 250n],
      ]),
    ],
  ] as const)("%s, the retry at 250", async (_, p, first, call) => {
    const status = statusOf(p.id);
    const retry = await p.retry(250n, 84532);
    const one = await status(at10(p.ref(NETWORK)), chainAt({ final: 190n, latest: 200n, txs: [first()], call }).reader, query());
    expect(one).toMatchObject({ state: "pending", rangeLeft: false, search: { proof: { next: 201n, end: 200n } } });
    const two = await status(at10(p.ref(NETWORK)), chainAt({ final: 290n, latest: 300n, txs: [first(), retry], call }).reader, query(one.search));
    expect(two).toMatchObject({ state: "settled", transaction: retry.hash, position: 250n });
  });

  it("x402/exact/eip155/eip3009, the cancellation at the latest head, which a reorganisation lands one block later: failed, instrument-consumed, naming it", async () => {
    const status = statusOf(EXACT.id);
    const one = await status(at10(EXACT.ref(NETWORK)), chainAt({ final: 190n, latest: 200n, txs: [], call: eip3009Calls(), page: 1 }).reader, query());
    const two = await status(at10(EXACT.ref(NETWORK)), chainAt({ final: 290n, latest: 300n, txs: [cancellation(300n)], call: eip3009Calls(300n) }).reader, query(one.search));
    expect(two.state).toBe("pending");
    const fork = { from: 299n, tag: 1 };
    let a = two;
    for (let call = 0; call < 6 && a.state === "pending"; call++) {
      a = await status(at10(EXACT.ref(NETWORK)), chainAt({ final: 390n, latest: 400n, txs: [cancellation(301n)], call: eip3009Calls(301n), fork }).reader, query(a.search));
    }
    expect(a).toMatchObject({ state: "failed", reason: "instrument-consumed", transaction: cancellation(301n).hash, through: 200n });
  });
});

// A search position belongs to one payment (rule 5): the walk's position is bound to its end and to the instrument
// presented with its bound. Before lcp 0.9.0's fix round an end edited lower answered failed with the act at block 100
// unread, and the same H signed again with a later `validBefore` read on from the first payment's end.
describe("x402/exact/eip155/eip3009: a walk position whose end was edited, or that is another payment's", () => {
  const status = statusOf(EXACT.id);
  it("an end edited lower, or to the position at issue: unparseable", async () => {
    const retry = await EXACT.retry(100n, 84532);
    const { reader } = chainAt({ final: 190n, latest: 200n, txs: [retry], call: EXACT.calls(), page: 1, logs: "none" });
    const first = await status(at10(EXACT.ref(NETWORK)), reader, query());
    const proof = first.search!.proof!;
    expect(proof).toMatchObject({ next: 74n, end: 200n });
    for (const edited of [{ ...proof, end: 73n }, { from: proof.from, end: 10n, filters: proof.filters, next: proof.from }]) {
      expect(await status(at10(EXACT.ref(NETWORK)), reader, query({ ...first.search!, proof: edited }))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    }
    let a = first;
    for (let call = 0; call < 6 && a.state === "pending"; call++) a = await status(at10(EXACT.ref(NETWORK)), reader, query(a.search));
    expect(a).toMatchObject({ state: "settled", transaction: retry.hash });
  });
  it("the same H under a later validBefore: unparseable", async () => {
    const { reader } = chainAt({ final: 190n, latest: 200n, txs: [], call: EXACT.calls(), page: 1 });
    const first = await status(at10(EXACT.ref(NETWORK)), reader, query());
    expect(first.search?.proof).toBeDefined();
    expect(await status(at10({ ...EXACT.ref(NETWORK), validBefore: "1500" }), reader, query(first.search))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

// A resumed search never starts above the block after the final head (rule 6). Before lcp 0.9.0's fix round pages that
// stopped above it resumed there, and the payer's act a reorganisation then landed in a block they had passed was never
// found: here on a network the walk does not list, so the pages are the whole search.
describe("x402/exact/eip155/eip3009: pages that stop above the block after the final head resume from it", () => {
  it("a reorganisation lands the payer's retry in a block the pages had passed: found, settled", async () => {
    const status = statusOf(EXACT.id);
    const network = "eip155:43113";
    const ref = at10(EXACT.ref(network));
    let a = await status(ref, chainAt({ network, final: 40n, latest: 400n, txs: [], call: EXACT.calls(), logRange: 10n }).reader, query());
    expect(a).toMatchObject({ state: "pending", search: { block: 41n } });
    const retry = await useOnOther(150n, 43113);
    for (let call = 0; call < 8 && a.state === "pending"; call++) {
      a = await status(ref, chainAt({ network, final: 900n, latest: 1000n, txs: [retry], call: EXACT.calls(), logRange: 4000n }).reader, query(a.search));
    }
    expect(a).toMatchObject({ state: "settled", transaction: retry.hash });
  });
  it("ap2/checkout-mandate/x402, at coverage none: the payer's use found above the final head, a reorganisation landing its replacement below where the pages stopped: found, settled", async () => {
    const p = PAIRINGS.find((x) => x.id === "ap2/checkout-mandate/x402")!;
    const status = statusOf(p.id);
    const network = "eip155:43113";
    const ref = at10(p.ref(network));
    // Final head 40, an endpoint that serves ten blocks of logs at most: the pages read eight narrow pages from 11 and
    // stop above the block after the final head, the payer's use at 50 among what they read.
    const first = await useOnOther(50n, 43113);
    const one = await status(ref, chainAt({ network, final: 40n, latest: 400n, txs: [first], call: p.calls(), logRange: 10n }).reader, query());
    expect(one).toMatchObject({ state: "pending", reason: "below-mark", transaction: first.hash, search: { block: 41n } });
    // A reorganisation replaced block 45 on: the payer's use landed again, as another transaction, at block 45, below
    // where the pages stopped.
    expect(one.search!.span! * 8n + 11n).toBeGreaterThan(45n);
    const { hash: _hash, raw: _raw, ...body } = first;
    const again = signed("the payer's use of V on the other token, landed again", { ...body, block: 45n });
    let a = one;
    for (let call = 0; call < 4 && a.state === "pending"; call++) {
      a = await status(ref, chainAt({ network, final: 60n, latest: 400n, txs: [again], call: p.calls(), logRange: 10n }).reader, query(a.search));
    }
    expect(a).toMatchObject({ state: "settled", transaction: again.hash, position: 45n });
  });

  it("one that read the most a call reads from that block: no range left that a call made at once reads", async () => {
    const network = "eip155:43113";
    const a = await statusOf(EXACT.id)(at10(EXACT.ref(network)), chainAt({ network, final: 40n, latest: 400n, txs: [], call: EXACT.calls(), logRange: 10n }).reader, query({ block: 41n }));
    expect(a).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { block: 41n } });
  });
});

// On a mismatch under a carried walk, the pages read from the search's start, and an act they find decides (read-status
// rule 19). Before lcp 0.9.0's fix round the read answered position-mismatch.
describe("x402/exact/eip155/eip3009: the position's own block replaced after the walk began", () => {
  const status = statusOf(EXACT.id);
  it("nothing landed: position-mismatch, never failed", async () => {
    const first = await status(at10(EXACT.ref(NETWORK)), chainAt({ final: 190n, latest: 200n, txs: [], call: EXACT.calls(), page: 1 }).reader, query());
    const fork = { from: 5n, tag: 1 };
    expect(await status(at10(EXACT.ref(NETWORK)), chainAt({ final: 290n, latest: 300n, txs: [], call: EXACT.calls(), fork }).reader, query(first.search))).toEqual({
      state: "unreadable",
      reason: "position-mismatch",
      foreign: [],
    });
  });
  it("the payer's act at 150, below the pages' position: settled", async () => {
    const first = await status(at10(EXACT.ref(NETWORK)), chainAt({ final: 190n, latest: 200n, txs: [], call: EXACT.calls(), page: 1 }).reader, query());
    const retry = await EXACT.retry(150n, 84532);
    const fork = { from: 5n, tag: 1 };
    const later = chainAt({ final: 290n, latest: 300n, txs: [retry], call: EXACT.calls(), fork }).reader;
    expect(await status(at10(EXACT.ref(NETWORK)), later, query({ ...first.search!, block: 191n }))).toMatchObject({ state: "settled", transaction: retry.hash });
  });
});

// The blocks at or below `through` must be the ones the walk read, standing in the chain at the call that answers. The
// walk holds the block before its position, the end's own where an earlier call finished it, to the hash it read.
describe("mpp/charge/evm/permit2: a block replaced between the walk's last call and the answer", () => {
  it("the payer's retry lands in the replaced block 195: the walk reads on from its settled block and finds it, never failed", async () => {
    const p = PERMIT2_CHARGE;
    const status = statusOf(p.id);
    const raw = `0x7e${Buffer.from("odd").toString("hex")}` as Hex;
    const item: LedgerTx = { hash: keccak256(raw) as Hex, raw, block: 20n, status: 1, from: PAYER, to: ASSET, input: "0x", logs: [paid(OTHER)] };
    const one = await status(at10(p.ref(NETWORK)), chainAt({ final: 190n, latest: 200n, txs: [item], call: p.calls() }).reader, query());
    expect(one).toMatchObject({ state: "pending", reason: "search-incomplete", search: { proof: { next: 201n, end: 200n } } });
    // The caller gives the item it could not decode as another act, and a reorganisation replaced blocks 195 on.
    const retry = await p.retry(195n, 84532);
    const { reader, members } = chainAt({ final: 196n, latest: 205n, txs: [item, retry], call: p.calls(undefined, 195n), fork: { from: 195n, tag: 1 }, logs: "none" });
    const two = await status(at10(p.ref(NETWORK)), reader, { ...query(one.search), others: [{ transaction: item.hash }] });
    expect(two).toMatchObject({ state: "settled", transaction: retry.hash, position: 195n });
    expect(members.asked[0]).toBe("headers 200-200");
  });
});

describe("the walk position's form and links", () => {
  it("a position whose end is below the block before its next, or that has read a block and names no parent: not of the form", async () => {
    const { reader } = chainAt({ final: 190n, latest: 200n, txs: [], call: EXACT.calls(), page: 1 });
    const proof = (await statusOf(EXACT.id)(at10(EXACT.ref(NETWORK)), reader, query())).search!.proof!;
    expect(isEvmProof(proof)).toBe(true);
    expect(isEvmProof({ ...proof, end: proof.next - 2n })).toBe(false);
    const { parent: _, ...unlinked } = proof;
    expect(isEvmProof(unlinked)).toBe(false);
  });

  it("a header at the search's first block whose parent is not the block at the position: pending where the walk begins, unreadable, unparseable, at the next call", async () => {
    const { reader } = chainAt({ final: 190n, latest: 200n, txs: [], call: EXACT.calls() });
    const broken = {
      ...reader,
      headers: async (a: bigint, b: bigint) => (await reader.headers(a, b)).map((h) => (h !== null && h.number === 11n ? { ...h, parentHash: blockHash({ txs: [], latest: 200n }, 3n) } : h)),
    };
    const first = await statusOf(EXACT.id)(at10(EXACT.ref(NETWORK)), broken, query());
    expect(first).toMatchObject({ state: "pending", search: { proof: { next: 11n } } });
    expect(await statusOf(EXACT.id)(at10(EXACT.ref(NETWORK)), broken, query(first.search))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("held at a block whose predecessor the call did not read: the position reads on from a block it can link, never from the hold", async () => {
    const chain: Blocks = { txs: [], latest: 200n };
    const { reader } = walking({ network: NETWORK, heads: { finalized: 190n, safe: 190n, latest: 200n }, txs: [], call: EXACT.calls() });
    const members = { headers: reader.headers, blockReceipts: reader.blockReceipts, receipt: reader.receipt, raw: reader.raw };
    const digest = searchDigest(NETWORK, [{ topics: [AUTHORIZATION_USED] }], []);
    const settled = { block: 90n, hash: blockHash(chain, 90n) };
    const proof = { from: 11n, end: 200n, filters: proofDigest(digest, 200n), next: 100n, parent: blockHash(chain, 99n), settled };
    const w = await walkBlocks(members, [{ topics: [AUTHORIZATION_USED] }], { start: 11n, issued: blockHash(chain, 10n), digest, proof, final: 190n, latest: 200n });
    expect(w.whole).toBe(true);
    // The call read block 99 to check the position given, and no block before it: no block below the hold is one it read
    // at or below the final head, so the next call reads on from the start.
    expect(w.at(99n)).toEqual({ from: 11n, end: 200n, filters: proofDigest(digest, 200n), next: 11n });
    expect(w.at(150n)).toMatchObject({ next: 150n, parent: blockHash(chain, 149n) });
  });
});
