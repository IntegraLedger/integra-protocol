// The MPP Permit2 charge's read (mpp-charge.md rule 15) and the EVM session opening's (mpp-session-evm-tempo.md rule 6):
// a fault that no call passes by moving the search on with the head is answered `unreadable` at the call that begins at
// it, never `pending` for ever (read-status rule 19): a read below the position given that fails where the read below
// began, a transaction the search position carries that the endpoint never serves, and an endpoint whose head is below
// the block the search position given has reached. On a constructed ledger (eip155-tempo-mpp-ledger.ts), the head moving on by
// ten blocks between calls, as a live chain's does.
import { encodeAbiParameters, encodeEventTopics, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { ReaderError, type Hex } from "../src/evm.js";
import type { EvmCursor, EvmQuery } from "../src/internal/evm.js";
import { mppPermit2Status, mppSessionOpeningStatus, type MppEvmStatus } from "../src/internal/mpp-evm-read.js";
import { ledgerReader, type LedgerSpec, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { atIssue } from "./evm-blocks.js";

const ABI = parseAbi(["event UnorderedNonceInvalidation(address indexed owner, uint256 word, uint256 mask)"]);
// BNB Smart Chain: a network the block walk does not cover (the profile eip155-block-walk, rule 4), so that the read's
// search is its log listing, the subject of these tests; the walk's own are evm-block-walk-proves-absence.test.ts.
const NETWORK = "eip155:56" as const;
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3" as Hex;
const CURRENCY = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const PAYER = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266" as Hex;
const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
const ESCROW = "0x1234567890abcdef1234567890abcdef12345678" as Hex;
const NONCE = `0x${"ab".repeat(31)}05` as Hex;
const DEADLINE = "99999999999";
const AFTER = 10n;

const permit2Ref = {
  network: NETWORK,
  payee: PAYEE,
  payer: PAYER,
  authorization: { at: PERMIT2, nonce: NONCE, deadline: DEADLINE },
  presented: { permitted: `${CURRENCY}:1000`, nonce: NONCE, deadline: DEADLINE, owner: PAYER, transfers: `${PAYEE}:1000`, witness: `0x${"77".repeat(32)}` },
  position: atIssue(AFTER),
};
const openingRef = {
  network: NETWORK,
  payee: PAYEE,
  payer: PAYER,
  opens: { escrow: ESCROW, channel: `0x${"c1".repeat(32)}`, h: `0x${"e1".repeat(32)}`, chainId: 56 },
  funding: { type: "permit2", token: CURRENCY, at: PERMIT2, nonce: NONCE, deadline: DEADLINE },
  presented: {
    funding: "permit2",
    token: CURRENCY,
    amount: "1000",
    nonce: NONCE,
    deadline: DEADLINE,
    spender: ESCROW,
    owner: PAYER,
    witness: `${PAYEE}:0x${"e1".repeat(32)}:0x0000000000000000000000000000000000000000`,
  },
  position: atIssue(AFTER),
};
const READS = [
  {
    id: "mpp/charge/evm/permit2",
    status: (r: ReturnType<typeof ledgerReader>, q: EvmQuery<unknown>, at = AFTER) => mppPermit2Status({ ...permit2Ref, position: atIssue(at) } as never, r, q),
  },
  {
    id: "mpp/session/evm",
    status: (r: ReturnType<typeof ledgerReader>, q: EvmQuery<unknown>, at = AFTER) => mppSessionOpeningStatus({ ...openingRef, position: atIssue(at) } as never, r, q),
  },
] as const;
/** The query; the position the read starts from is the reference's, `AFTER`. */
const query: EvmQuery<unknown> = { act: "payment", finality: "finalized" };

/** `nonceBitmap(payer, nonce >> 8)`: the nonce's bit set from block `from`. */
const bitmap = (from: bigint): NonNullable<LedgerSpec["call"]> => (_to, data, block) => {
  if (!data.startsWith("0x4fe02b44")) throw new ReaderError("transport", "no such call");
  return `0x${(block >= from ? 1n << (BigInt(NONCE) & 0xffn) : 0n).toString(16).padStart(64, "0")}` as Hex;
};
/** The heads of the `call`th call: the head moves on ten blocks a call. */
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

describe.each(READS)("$id: a read below the position given that fails where it began", (r) => {
  it("is unreadable by its reason at every call that begins with the read below begun, however far the head moves on", async () => {
    // The value reads consumed from block 5, below the position given, and nothing above it took it: the read looks below
    // the position in the logs, which this endpoint refuses below block 11 on every call.
    const asked: bigint[] = [];
    const answers = await threeCalls((call, search) => {
      const base = ledgerReader({ network: NETWORK, heads: headsAt(call), txs: [], call: bitmap(5n) });
      const reader = {
        ...base,
        logs: async (f: Parameters<typeof base.logs>[0]) => {
          if (f.fromBlock <= AFTER) {
            asked.push(f.toBlock);
            throw new ReaderError("transport", "range not served");
          }
          return base.logs(f);
        },
      };
      return r.status(reader, search === undefined ? query : { ...query, search });
    });
    // The first call reads the pages above the position to the head and begins the read below, which fails: pending,
    // its position marking the read below begun at the block after the position given. Every later call begins there,
    // and the read below fails where it began: unreadable by its reason, though the head moved on.
    expect(answers).toEqual([
      { state: "pending", reason: "search-incomplete", search: { block: 41n, below: AFTER + 1n }, rangeLeft: true, foreign: [] },
      { state: "unreadable", reason: "transport", foreign: [] },
      { state: "unreadable", reason: "transport", foreign: [] },
    ]);
    // Each call read the logs above the position to the head, then asked the logs below it, from the position down.
    expect(asked).toEqual([AFTER, AFTER, AFTER]);
  });
});

describe("mpp/charge/evm/permit2: a transaction the search position carries that the endpoint never serves", () => {
  // The payer's invalidation of the nonce's bit at block 20, which took the value; an earlier call met it and carries it.
  const invalidation: LedgerTx = {
    hash: `0x${"a1".repeat(32)}`,
    block: 20n,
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
  };

  it("is unreadable by its reason at every call that carries it, however far the head moves on, the read made before the pages", async () => {
    const order: string[] = [];
    const answers = await threeCalls((call, search) => {
      const base = ledgerReader({ network: NETWORK, heads: headsAt(call), txs: [invalidation], call: bitmap(20n) });
      const reader = {
        ...base,
        logs: async (f: Parameters<typeof base.logs>[0]) => {
          order.push("logs");
          return base.logs(f);
        },
        receipt: async (h: Hex) => {
          order.push("receipt");
          return Promise.reject(new ReaderError("transport", "rate limited"));
        },
      };
      return mppPermit2Status(permit2Ref as never, reader, { ...query, search: search ?? { block: 41n, found: invalidation.hash } });
    });
    expect(answers).toEqual([0, 1, 2].map(() => ({ state: "unreadable", reason: "transport", foreign: [] })));
    // Each call read the carried transaction first, and read no page after it failed.
    expect(order).toEqual(["receipt", "receipt", "receipt"]);
  });
});

describe.each(READS)("$id: an endpoint whose head is below the block the search position given has reached", (r) => {
  it("is unreadable, history-gap: it does not hold the range the search asks, which it never reads as read whole", async () => {
    // An earlier call reached block 70 through a node at the head; this node's latest head is block 50.
    const reader = ledgerReader({ network: NETWORK, heads: headsAt(0), txs: [], call: bitmap(30n) });
    expect(await r.status(reader, { ...query, search: { block: 71n } })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    // A position at issue above its final head is another fault: a range the reader has not reached, no search
    // made from it, pending, search-incomplete, its range left whole (read-status rules 18 and 19).
    expect(await r.status(reader, query, 60n)).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] });
    // Its head and the value were read; no page was asked.
    expect(reader.calls).toContain("block");
    expect(reader.calls).not.toContain("logs");
  });
});
