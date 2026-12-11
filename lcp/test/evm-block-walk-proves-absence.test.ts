// The six pairings whose search the block walk proves (the profile eip155-block-walk): x402/exact/eip155/eip3009,
// x402/exact/eip155/tempo-settlement, ap2/checkout-mandate/x402, mpp/charge/evm/authorization, mpp/charge/usdc/evm and
// mpp/charge/evm/permit2. Through a reader with `headers`, `blockReceipts` and `raw`, on a network the profile lists, each read walks its range where it would
// otherwise answer `absence-unproven`: the walk finds the act a log listing leaves out, and, finding none, proves the
// absence that lets the read answer `failed`. Without the two members, on another network, or from below the network's
// first block, the read answers as before. The walk moves on in every call and carries its position; a reorganisation
// above the final mark restarts it from there, never `unreadable`; a read that fails where the walk began is.
// Constructed ledger (eip155-tempo-mpp-ledger.ts) with its blocks (evm-blocks.ts); signatures and calls come from viem
// 2.57.4 over EIP-3009 as FiatTokenV2_2 publishes it and Permit2 as Uniswap/permit2 publishes it.
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi, parseSignature } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { ReaderError, type Hex } from "../src/evm.js";
import { BINDINGS } from "../src/index.js";
import type { EvmCursor, EvmQuery, EvmReader } from "../src/internal/evm.js";
import { tempoSettlementNonce } from "../src/x402.js";
import { ledgerReader, type LedgerSpec, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { atIssueElsewhere, blockHash, issuedAt, signedTx, walkingReader, type Blocks } from "./evm-blocks.js";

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
    // Without the walk's members, as in 0.8.0: the listing leaves the act out, and its absence is unproven.
    const holedOnly = { ...ledgerReader(spec), logs: walking(spec, {}, retry.hash).reader.logs };
    expect(await status(issuedAt(p.ref(NETWORK), 10n), holedOnly, query())).toMatchObject({ state: "pending", reason: "absence-unproven" });
    const { reader, members } = walking(spec, {}, retry.hash);
    expect(await status(issuedAt(p.ref(NETWORK), 10n), reader, query())).toMatchObject({ state: "settled", transaction: retry.hash, finality: "finalized", presented: "no" });
    // The exercise: the walk read the headers from the block at the position, which holds it to its hash, and the act's
    // block's receipts alone.
    expect(members.asked).toEqual(["headers 10-50", "receipts 20"]);
  });

  it("answers failed, instrument-unused, where nothing landed and the bound passed: the walk, read whole, proves the absence", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: p.calls() };
    expect(await status(issuedAt(p.ref(NETWORK), 10n), ledgerReader(spec), query())).toMatchObject({ state: "pending", reason: "absence-unproven" });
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

  it("answers as 0.8.0 did, absence-unproven, on a network the profile does not list, and through a reader without the members", async () => {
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
    expect(await status(issuedAt(ref, 10n), ledgerReader(spec), query())).toMatchObject({ state: "pending", reason: "absence-unproven" });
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
    expect(await status(issuedAt(p.ref(NETWORK), 10n), ledgerReader(listed), query())).toMatchObject({ state: "pending", reason: "absence-unproven" });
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

  it("an act that lands after that end is a later event: failed, through the end, and a later read of its own finds it, settled", async () => {
    const txs: LedgerTx[] = [];
    const { reader, to } = growing(p.calls(undefined, 250n), txs);
    const first = await status(issuedAt(p.ref(NETWORK), 10n), reader, query());
    const retry = await p.retry(250n, 84532);
    txs.push(retry);
    to(300n);
    let a = first;
    for (let call = 0; call < 10 && a.state === "pending"; call++) a = await status(issuedAt(p.ref(NETWORK), 10n), reader, query(a.search));
    expect(a).toMatchObject({ state: "failed", reason: "instrument-unused", through: 200n });
    expect(await status(issuedAt(p.ref(NETWORK), 10n), reader, query())).toMatchObject({ state: "settled", transaction: retry.hash, position: 250n });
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
// rule 23), which no block below the end holds: the walk's end is fixed anew, and the walk reads on to it.
describe("the value taken above the walk's end, after the walk began", () => {
  it.each([
    [EXACT.id, EXACT, (block: bigint) => cancellation(block), (from: bigint) => eip3009Calls(from), { state: "failed", reason: "instrument-consumed", through: 300n }],
    [
      PERMIT2_CHARGE.id,
      PERMIT2_CHARGE,
      (block: bigint) => permit2Transfer("the payer's later transfer under the same nonce", block, NONCE),
      (from: bigint) => bitmap([[NONCE, from]]),
      { state: "settled", finality: "finalized" },
    ],
  ] as const)("%s: never failed, instrument-unused; the walk reads on to the transaction", async (id, p, taking, calls, want) => {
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
    // Every answer before the last is pending, search-incomplete, with range left, the end 200 and then 300.
    for (const a of answers.slice(0, -1)) expect(a).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true });
    expect([...new Set(answers.slice(0, -1).map((a) => a.search!.proof!.end))]).toEqual([200n, 300n]);
    // The end is fixed anew once: only a position whose end the value read unconsumed at says so.
    expect([...new Set(answers.slice(0, -1).map((a) => `${a.search!.proof!.end} ${a.search!.proof!.unconsumed}`))]).toEqual(["200 true", "300 undefined"]);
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
    expect(first.search!.proof!.unconsumed).toBeUndefined();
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
