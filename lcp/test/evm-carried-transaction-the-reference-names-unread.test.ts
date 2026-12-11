// The EVM x402 read and the MPP Permit2 charge's read where the transaction the reference names is what the search
// position carries: the transaction that took the value, met below the position an earlier call answered, or listed
// below the position given. The lookup of the named transaction before the search is then the read of that carried
// item, and a receipt the endpoint does not hold for it ends the search at the position the call began from, however
// far the search moved on elsewhere: `unreadable`, `history-gap`, never `pending` while the head advances (read-status
// rule 19). Constructed ledgers (evm-chain.ts, eip155-tempo-mpp-ledger.ts); the logs encoded with viem 2.57.4 over
// EIP-3009's events as FiatTokenV2_2 publishes them and Permit2's `UnorderedNonceInvalidation`.
import { encodeAbiParameters, encodeEventTopics, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { ReaderError, type EvmCursor, type Hex } from "../src/evm.js";
import type { EvmQuery } from "../src/internal/evm.js";
import { mppPermit2Status, type MppEvmStatus } from "../src/internal/mpp-evm-read.js";
import { exactEip3009 } from "../src/x402.js";
import { readerOf, wordOf, type Chain, type ChainTx } from "./evm-chain.js";
import { ledgerReader, type LedgerSpec, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { issuedAt } from "./evm-blocks.js";

// BNB Smart Chain: a network the block walk does not cover (the profile eip155-block-walk, rule 4), so that the read's
// search is its log listing, the subject of these tests; the walk's own are evm-block-walk-proves-absence.test.ts.
const NETWORK = "eip155:56" as const;
const PAYER = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266" as Hex;

describe("x402/exact/eip155/eip3009: the carried transaction is the one the reference names", () => {
  const ABI = parseAbi([
    "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
    "event Transfer(address indexed from, address indexed to, uint256 value)",
  ]);
  const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
  const PAYEE = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as Hex;
  const ELSEWHERE = "0x00000000000000000000000000000000000e15e1" as Hex;
  const H = `0x${"ba".repeat(32)}` as Hex;
  const T1 = `0x${"11".repeat(32)}` as Hex;
  // The caller names T1, the transaction it sent: the payer's use of H paying another account, which took the value.
  const ref = {
    network: NETWORK,
    payee: PAYEE,
    h: H,
    asset: ASSET,
    payer: PAYER,
    validBefore: "1790000060",
    presented: { token: ASSET, from: PAYER, to: PAYEE, value: "10000", nonce: H },
    transaction: T1,
  };
  const use: ChainTx = {
    hash: T1,
    block: 1010n,
    status: 1,
    from: PAYER,
    to: ASSET,
    logs: [
      { address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "AuthorizationUsed", args: { authorizer: PAYER, nonce: H } }) as Hex[], data: "0x" as Hex },
      { address: ASSET, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: PAYER, to: ELSEWHERE } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [10_000n]) as Hex },
    ],
  };
  const chain = (final: bigint): Chain => ({
    network: NETWORK,
    heads: { finalized: final, safe: final + 5n, latest: final + 10n },
    time: (b) => 1_700_000_000n + b,
    txs: [use],
    call: async (_to, data, block) => {
      if (data.startsWith("0xe94a0102")) return wordOf(block >= 1010n ? 1n : 0n);
      throw new Error("execution reverted");
    },
  });

  it("is unreadable, history-gap, where the endpoint no longer holds its receipt, though the head moved", async () => {
    const query = { act: "payment", finality: "finalized" } as const;
    const first = await exactEip3009.status(issuedAt(ref as never, 900n), readerOf(chain(1040n)), query as never);
    // The first call reads T1 by the lookup and carries it, below the position it answers.
    expect(first).toMatchObject({ state: "pending", search: { block: 1041n, found: T1 } });
    const search = (first as { search: EvmCursor }).search;
    // The next calls, the head moved on: the endpoint answers T1's receipt as one it does not hold.
    for (const final of [1045n, 1050n]) {
      const moved = readerOf(chain(final));
      const receipt = moved.receipt;
      let asked = 0;
      moved.receipt = async (tx) => {
        if (tx.toLowerCase() === T1) {
          asked++;
          return null;
        }
        return receipt(tx);
      };
      expect(await exactEip3009.status(issuedAt(ref as never, 900n), moved, { ...query, search } as never)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
      expect(asked).toBeGreaterThan(0);
    }
  });
});

describe("mpp/charge/evm/permit2: the transaction the reference names, which took the value, unread", () => {
  const ABI = parseAbi(["event UnorderedNonceInvalidation(address indexed owner, uint256 word, uint256 mask)"]);
  const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3" as Hex;
  const CURRENCY = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
  const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
  const NONCE = `0x${"ab".repeat(31)}05` as Hex;
  const DEADLINE = "99999999999";
  const AFTER = 10n;
  /** The payer's invalidation of the nonce's bit at `block`, which took the value. */
  const invalidation = (block: bigint): LedgerTx => ({
    hash: `0x${"a1".repeat(32)}`,
    block,
    status: 1,
    from: PAYER,
    to: PERMIT2,
    input: "0x",
    logs: [
      {
        address: PERMIT2,
        topics: encodeEventTopics({ abi: ABI, eventName: "UnorderedNonceInvalidation", args: { owner: PAYER } }) as Hex[],
        data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [BigInt(NONCE) >> 8n, 1n << (BigInt(NONCE) & 0xffn)]) as Hex,
      },
    ],
  });
  // The caller names the invalidation as the transaction it sent.
  const ref = (named: Hex) => ({
    network: NETWORK,
    payee: PAYEE,
    payer: PAYER,
    authorization: { at: PERMIT2, nonce: NONCE, deadline: DEADLINE },
    presented: { permitted: `${CURRENCY}:1000`, nonce: NONCE, deadline: DEADLINE, owner: PAYER, transfers: `${PAYEE}:1000`, witness: `0x${"77".repeat(32)}` },
    transaction: named,
  });
  const query: EvmQuery<unknown> = { act: "payment", finality: "finalized" };
  /** `nonceBitmap(payer, nonce >> 8)`: the nonce's bit set from block `from`. */
  const bitmap = (from: bigint): NonNullable<LedgerSpec["call"]> => (_to, data, block) => {
    if (!data.startsWith("0x4fe02b44")) throw new ReaderError("transport", "no such call");
    return `0x${(block >= from ? 1n << (BigInt(NONCE) & 0xffn) : 0n).toString(16).padStart(64, "0")}` as Hex;
  };
  const headsAt = (call: number) => ({ finalized: 40n + 10n * BigInt(call), safe: 45n + 10n * BigInt(call), latest: 50n + 10n * BigInt(call) });
  /** Three calls, each from the position the last answered, the head ten blocks further on each time. */
  async function threeCalls(read: (call: number, search: EvmCursor | undefined) => Promise<MppEvmStatus>): Promise<MppEvmStatus[]> {
    const answers: MppEvmStatus[] = [];
    let search: EvmCursor | undefined;
    for (let call = 0; call < 3; call++) {
      const a = await read(call, search);
      answers.push(a);
      if (a.state === "pending" && a.search !== undefined) search = a.search;
    }
    return answers;
  }
  /** A ledger holding `tx`, whose receipt the endpoint answers as one it does not hold, counting the asks. */
  const lacking = (call: number, tx: LedgerTx, asked: Hex[]) => {
    const base = ledgerReader({ network: NETWORK, heads: headsAt(call), txs: [tx], call: bitmap(tx.block) });
    return {
      ...base,
      receipt: async (h: Hex) => {
        if (h.toLowerCase() === tx.hash) {
          asked.push(h);
          return null;
        }
        return base.receipt(h);
      },
    };
  };

  it("is unreadable, history-gap, at every call whose position carries it, the head moving on", async () => {
    const tx = invalidation(20n);
    const asked: Hex[] = [];
    const answers = await threeCalls((call, search) =>
      mppPermit2Status(issuedAt(ref(tx.hash) as never, AFTER), lacking(call, tx, asked), { ...query, search: search ?? { block: 41n, found: tx.hash } }),
    );
    expect(answers).toEqual([0, 1, 2].map(() => ({ state: "unreadable", reason: "history-gap", foreign: [] })));
    expect(asked.length).toBeGreaterThanOrEqual(3);
  });

  it("is unreadable, history-gap, where the read below the position given lists it at the below the call began from", async () => {
    // The invalidation at block 5, below the position given: the read below lists it, and its receipt is not held.
    const tx = invalidation(5n);
    const asked: Hex[] = [];
    const answers = await threeCalls((call, search) => mppPermit2Status(issuedAt(ref(tx.hash) as never, AFTER), lacking(call, tx, asked), search === undefined ? query : { ...query, search }));
    // The first call moves the read below on from the position given to the block above the invalidation, and holds it
    // there; every later call begins there and lists it again: a fault no call passes.
    expect(answers).toEqual([
      { state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 41n, below: 6n }, foreign: [] },
      { state: "unreadable", reason: "history-gap", foreign: [] },
      { state: "unreadable", reason: "history-gap", foreign: [] },
    ]);
    expect(asked.length).toBeGreaterThanOrEqual(3);
  });
});
