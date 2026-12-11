// The paging and the look-back below the position that the MPP Permit2 charge's read and the EVM session opening's read
// share with the EIP-3009 read (evm-x402.ts `search` and `searchDown`), run on a constructed ledger
// (eip155-tempo-mpp-ledger.ts): a page of the search the endpoint answers with a malformed reply, the state below the
// position given that the endpoint does not hold, and a transaction the logs below the position name that carries the
// nonce but did not use it. The EIP-3009 call and its events are encoded by viem 2.57.4, an outside encoder,
// over the functions and events FiatTokenV2_2 publishes (circlefin/stablecoin-evm, contracts/v2/EIP3009.sol); Permit2's
// `UnorderedNonceInvalidation(address indexed owner, uint256 word, uint256 mask)` and `nonceBitmap(address, uint256)` as
// Uniswap/permit2 publishes them (src/SignatureTransfer.sol, src/interfaces/ISignatureTransfer.sol).
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { ReaderError, type Hex } from "../src/evm.js";
import { mppPermit2Status, mppSessionOpeningStatus, type MppEvmStatus } from "../src/internal/mpp-evm-read.js";
import type { EvmCursor, EvmQuery } from "../src/internal/evm.js";
import { ledgerReader, type LedgerSpec, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { atIssue } from "./evm-blocks.js";

const EIP3009_ABI = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
const PERMIT2_ABI = parseAbi(["event UnorderedNonceInvalidation(address indexed owner, uint256 word, uint256 mask)"]);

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
/** The position at issue the references state: the search reads from the block after it. */
const AFTER = 10n;
/** The block at which the payer's Permit2 bit for the nonce first reads set. */
const USED_AT = 5n;
const HEADS = { finalized: 40n, safe: 45n, latest: 50n };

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

/** The reference `ref` stating the position at issue at block `at`, `AFTER` where a test gives none; none for `null`. */
const stating = (ref: object, at: bigint | null): object => {
  const { position: _, ...none } = ref as { position?: unknown };
  return at === null ? none : { ...none, position: atIssue(at) };
};
const READS = [
  {
    id: "mpp/charge/evm/permit2",
    status: (spec: LedgerSpec, q: EvmQuery<unknown>, at: bigint | null = AFTER) => mppPermit2Status(stating(permit2Ref, at) as never, ledgerReader(spec), q),
  },
  {
    id: "mpp/session/evm",
    status: (spec: LedgerSpec, q: EvmQuery<unknown>, at: bigint | null = AFTER) => mppSessionOpeningStatus(stating(openingRef, at) as never, ledgerReader(spec), q),
  },
] as const;

/** The query; the position the read starts from is the reference's, `AFTER`. */
const query: EvmQuery<unknown> = { act: "payment", finality: "finalized" };

/** `nonceBitmap(payer, nonce >> 8)`: the nonce's bit set from block `from`, else no bit. */
function bitmap(from: bigint | undefined): NonNullable<LedgerSpec["call"]> {
  return (_to, data, block) => {
    if (!data.startsWith("0x4fe02b44")) throw new ReaderError("transport", "no such call");
    const set = from !== undefined && block >= from;
    return `0x${(set ? 1n << (BigInt(NONCE) & 0xffn) : 0n).toString(16).padStart(64, "0")}` as Hex;
  };
}

describe.each(READS)("$id: the position the read starts from", (r) => {
  // The position is the one the challenge states as issued, which `reference` puts in the reference (read-status rule
  // 4): a caller that still writes `after` into its query at run time changes nothing. Above the final head, 40, the read
  // makes no search; from the position at issue, 10, or with none, from block 0, it searches to the head.
  it("is the reference's, never an after the caller writes into the query", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: bitmap(undefined) };
    const withAfter = (after: bigint) => ({ ...query, after }) as never;
    const above = await r.status(spec, query, 1_000n);
    expect(above).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] });
    expect(await r.status(spec, withAfter(AFTER), 1_000n)).toEqual(above);
    const none = await r.status(spec, query, null);
    expect(none).toMatchObject({ state: "pending", search: { block: 41n } });
    expect(await r.status(spec, withAfter(1_000n), null)).toEqual(none);
  });
});

describe.each(READS)("$id: the shared paging and look-back", (r) => {
  it("halves a page only for a range the endpoint refuses: a malformed answer to a page is unparseable", async () => {
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: bitmap(undefined), fault: { method: "logs", error: new ReaderError("malformed") } };
    expect(await r.status(spec, query)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("looks below the position given in the logs, never in state an endpoint that keeps recent state only refuses", async () => {
    // The read found the block of the nonce's first use by reading its bit at blocks halved below the position given,
    // which only an archive node serves: such an endpoint answered history-gap. With no log below the position naming
    // the use, the answer holds, carrying how far down the read has read.
    const held = bitmap(USED_AT);
    const call: LedgerSpec["call"] = (to, data, block) => {
      if (block < HEADS.finalized) throw new ReaderError("history", "state pruned");
      return held(to, data, block);
    };
    expect(await r.status({ network: NETWORK, heads: HEADS, txs: [], call }, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: { block: HEADS.finalized + 1n, below: 0n },
      rangeLeft: false,
      foreign: [],
    });
  });

  it("states range left where the pages above spend the call's budget before the read below begins", async () => {
    // The position at issue at block 10 and the latest head at 80,010: the pages from block 11 up are eight of 10,000
    // blocks, every page one call reads, so the read below the position has not begun; its range is unread, and the
    // next call, whose pages above are few, reads it (read-status rules 13 and 19).
    const heads = { finalized: 80_000n, safe: 80_005n, latest: 80_010n };
    expect(await r.status({ network: NETWORK, heads, txs: [], call: bitmap(USED_AT) }, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: { block: heads.finalized + 1n },
      rangeLeft: true,
      foreign: [],
    });
  });

  it("states no range left for a below the search position given carries where the value reads unconsumed", async () => {
    // A `below` from an earlier call, the bit since read unset at both heads, as where the act that set it above the
    // final head was reorganised away: no read below is made, so no call moves one on (read-status rules 13 and 19).
    const carried = { block: HEADS.finalized + 1n, below: 7n };
    expect(await r.status({ network: NETWORK, heads: HEADS, txs: [], call: bitmap(undefined) }, { ...query, search: carried })).toEqual({
      state: "pending",
      reason: "instrument-live",
      search: carried,
      rangeLeft: false,
      foreign: [],
    });
  });
});

describe("mpp/charge/evm/permit2: the look-back below the position", () => {
  // In the block the bit first reads set: the payer's invalidation of the nonce's bit, which used it, and the payer's
  // EIP-3009 use of the same word on the currency, which carries it and used no Permit2 bit.
  const invalidation: LedgerTx = {
    hash: `0x${"a1".repeat(32)}`,
    block: USED_AT,
    status: 1,
    from: PAYER,
    to: PERMIT2,
    input: "0x",
    logs: [
      {
        address: PERMIT2,
        topics: encodeEventTopics({ abi: PERMIT2_ABI, eventName: "UnorderedNonceInvalidation", args: { owner: PAYER } }) as Hex[],
        data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [BigInt(NONCE) >> 8n, 1n << (BigInt(NONCE) & 0xffn)]) as Hex,
      },
    ],
  };
  const use: LedgerTx = {
    hash: `0x${"b2".repeat(32)}`,
    block: USED_AT,
    status: 1,
    from: PAYEE,
    to: CURRENCY,
    input: encodeFunctionData({
      abi: EIP3009_ABI,
      functionName: "transferWithAuthorization",
      args: [PAYER, PAYEE, 1000n, 0n, BigInt(DEADLINE), NONCE, 27, `0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`],
    }) as Hex,
    logs: [
      { address: CURRENCY, topics: encodeEventTopics({ abi: EIP3009_ABI, eventName: "AuthorizationUsed", args: { authorizer: PAYER, nonce: NONCE } }) as Hex[], data: "0x" },
      {
        address: CURRENCY,
        topics: encodeEventTopics({ abi: EIP3009_ABI, eventName: "Transfer", args: { from: PAYER, to: PAYEE } }) as Hex[],
        data: encodeAbiParameters([{ type: "uint256" }], [1000n]) as Hex,
      },
    ],
  };

  it("keeps only the act that used the value: another act in that block is not read into the answer", async () => {
    // The endpoint keeps recent state only: the bit is read at the heads alone, and the invalidation is found in the
    // payer's logs read downward from the position given.
    const held = bitmap(USED_AT);
    const call: LedgerSpec["call"] = (to, data, block) => {
      if (block < HEADS.finalized) throw new ReaderError("history", "state pruned");
      return held(to, data, block);
    };
    // The search above the position, a log listing, proves no absence, so the invalidation at or before the position
    // answers no before-position (read-status rules 16 and 25): absence-unproven, the position carrying it, and it is
    // named as the foreign item it is, carrying H; the use in its block, which took no bit, is not in the answer.
    const answer: MppEvmStatus = await READS[0].status({ network: NETWORK, heads: HEADS, txs: [invalidation, use], call }, query);
    expect(answer).toEqual({
      state: "pending",
      reason: "absence-unproven",
      search: { block: HEADS.finalized + 1n, below: 0n, found: invalidation.hash },
      rangeLeft: false,
      foreign: [{ transaction: invalidation.hash, position: USED_AT, signer: PAYER, moved: [], reason: "other-kind" }],
    });
  });
});

describe("mpp/charge/evm/permit2: a search resumed across calls, and a receipt the endpoint fails", () => {
  // The payer's invalidation of the nonce's bit, which took the value, at block `at`.
  const invalidationAt = (at: bigint): LedgerTx => ({
    hash: `0x${"a1".repeat(32)}`,
    block: at,
    status: 1,
    from: PAYER,
    to: PERMIT2,
    input: "0x",
    logs: [
      {
        address: PERMIT2,
        topics: encodeEventTopics({ abi: PERMIT2_ABI, eventName: "UnorderedNonceInvalidation", args: { owner: PAYER } }) as Hex[],
        data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [BigInt(NONCE) >> 8n, 1n << (BigInt(NONCE) & 0xffn)]) as Hex,
      },
    ],
  });

  it("carries the transaction a kept page met that took the bit and reads it again by its hash: as one read whole", async () => {
    // The heads at 25,000, so the search from block 11 reads three pages; the invalidation at block 5,000 is on the
    // first. The endpoint keeps state from block 4,000 on: a call at a block below it is refused as history, so the bit
    // can be read at the block before the invalidation's, which shows the invalidation took it, but not below the
    // position given. A rate-limited endpoint serves each call the search's first page alone; the control serves every
    // page. The search answered a bare block past the invalidation; the call that read the rest whole found the bit set
    // and nothing that set it, and either answered no position, the next call beginning again, or looked below the
    // position by reading the bit at old blocks, which this endpoint refuses: `unreadable`, though a page had met the
    // invalidation.
    const held = bitmap(5_000n);
    const call: LedgerSpec["call"] = (to, data, block) => {
      if (block < 4_000n) throw new ReaderError("history", "state pruned");
      return held(to, data, block);
    };
    const spec: LedgerSpec = { network: NETWORK, heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n }, txs: [invalidationAt(5_000n)], call };
    const rated = () => {
      const r = ledgerReader(spec);
      let first: bigint | undefined;
      return {
        ...r,
        logs: async (f: Parameters<typeof r.logs>[0]) => {
          first ??= f.fromBlock;
          if (f.fromBlock > first) throw new ReaderError("transport", "rate limited");
          return r.logs(f);
        },
      };
    };
    // The invalidation took the bit, which would answer instrument-consumed; the search, a log listing, proves no
    // absence (mpp-charge.md rule 15; read-status rule 25), so the answer is absence-unproven, carrying it.
    const control = await mppPermit2Status(permit2Ref as never, ledgerReader(spec), query);
    const hash = invalidationAt(5_000n).hash;
    expect(control).toMatchObject({ state: "pending", reason: "absence-unproven", search: { block: 25_001n, found: hash } });
    const answers: MppEvmStatus[] = [];
    let search: EvmCursor | undefined;
    do {
      const a = await mppPermit2Status(permit2Ref as never, rated(), search === undefined ? query : { ...query, search });
      answers.push(a);
      search = a.state === "pending" && a.reason === "search-incomplete" ? a.search : undefined;
    } while (search !== undefined && answers.length < 8);
    expect(answers.map((a) => `${a.state} ${"reason" in a ? a.reason : ""}`)).toEqual([
      "pending search-incomplete",
      "pending search-incomplete",
      "pending absence-unproven",
    ]);
    expect(answers.slice(0, -1).map((a) => (a as { search?: EvmCursor }).search)).toEqual([
      { block: 10_011n, found: hash },
      { block: 20_011n, found: hash },
    ]);
    expect(answers.at(-1)).toStrictEqual(control);
  });

  it("holds the search at a page out of the reader's form after a page was read, keeping the transaction that page met", async () => {
    // The search answered `unreadable`, `unparseable`, discarding the page that had met the invalidation of the bit.
    const spec: LedgerSpec = { network: NETWORK, heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n }, txs: [invalidationAt(5_000n)], call: bitmap(5_000n) };
    const r = ledgerReader(spec);
    const outOfForm = { ...r, logs: async (f: Parameters<typeof r.logs>[0]) => (f.fromBlock > 10_010n ? ([{ unexpected: true }] as never) : r.logs(f)) };
    const hash = invalidationAt(5_000n).hash;
    const held = await mppPermit2Status(permit2Ref as never, outOfForm, query);
    expect(held).toMatchObject({ state: "pending", reason: "search-incomplete", search: { block: 10_011n, found: hash } });
    expect(await mppPermit2Status(permit2Ref as never, ledgerReader(spec), { ...query, search: { block: 10_011n, found: hash } })).toMatchObject({
      state: "pending",
      reason: "absence-unproven",
      search: { block: 25_001n, found: hash },
    });
  });

  it("keeps the pages read where the endpoint fails a receipt the search met: the search is held at its block", async () => {
    // The read answered `unreadable` where that receipt failed, as a rate limit fails a call, discarding the pages read.
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [invalidationAt(20n)], call: bitmap(20n) };
    const failing = { ...ledgerReader(spec), receipt: async () => Promise.reject(new ReaderError("transport", "rate limited")) };
    expect(await mppPermit2Status(permit2Ref as never, failing, query)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      search: { block: 20n },
      rangeLeft: true,
      foreign: [],
    });
    expect(await mppPermit2Status(permit2Ref as never, ledgerReader(spec), { ...query, search: { block: 20n } })).toMatchObject({
      state: "pending",
      reason: "absence-unproven",
      search: { block: 41n, found: invalidationAt(20n).hash },
    });
  });

  it("answers unreadable by the read's reason where a receipt the search meets fails at the block the call began from, on every call", async () => {
    // The first call moves on, holding the search at the invalidation's block; the next begins there and ends there, as
    // every later call would. The search was held there, pending, on every call.
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [invalidationAt(20n)], call: bitmap(20n) };
    const failing = { ...ledgerReader(spec), receipt: async () => Promise.reject(new ReaderError("transport", "rate limited")) };
    expect(await mppPermit2Status(permit2Ref as never, failing, query)).toEqual({ state: "pending", reason: "search-incomplete", search: { block: 20n }, rangeLeft: true, foreign: [] });
    expect(await mppPermit2Status(permit2Ref as never, failing, { ...query, search: { block: 20n } })).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  it("answers unreadable by the page's reason where the first page fails and the transaction the reference names decides nothing", async () => {
    // The payer's EIP-3009 use of the same word on the currency, an act of another kind that used no Permit2 bit, named
    // by the reference: its lookup, made before the search, moves the search nowhere. The read counted it as read and
    // held the search pending at its first page on every call through an endpoint that fails that page.
    const use: LedgerTx = {
      hash: `0x${"b2".repeat(32)}`,
      block: 30n,
      status: 1,
      from: PAYEE,
      to: CURRENCY,
      input: encodeFunctionData({
        abi: EIP3009_ABI,
        functionName: "transferWithAuthorization",
        args: [PAYER, PAYEE, 1000n, 0n, BigInt(DEADLINE), NONCE, 27, `0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`],
      }) as Hex,
      logs: [
        { address: CURRENCY, topics: encodeEventTopics({ abi: EIP3009_ABI, eventName: "AuthorizationUsed", args: { authorizer: PAYER, nonce: NONCE } }) as Hex[], data: "0x" },
        {
          address: CURRENCY,
          topics: encodeEventTopics({ abi: EIP3009_ABI, eventName: "Transfer", args: { from: PAYER, to: PAYEE } }) as Hex[],
          data: encodeAbiParameters([{ type: "uint256" }], [1000n]) as Hex,
        },
      ],
    };
    const fault = { method: "logs", error: new ReaderError("transport", "rate limited") } as const;
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [use], call: bitmap(undefined), fault };
    const r = ledgerReader(spec);
    expect(await mppPermit2Status({ ...permit2Ref, transaction: use.hash } as never, r, query)).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(r.calls).toContain("receipt");
    // Nor does a lookup that finds the invalidation below the position given decide it: before-position comes only from
    // a search for H read whole that proves absence (read-status rules 16 and 24), which the failed page left unread.
    const below = invalidationAt(USED_AT);
    const found: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [below], call: bitmap(USED_AT), fault };
    expect(await mppPermit2Status({ ...permit2Ref, transaction: below.hash } as never, ledgerReader(found), query)).toEqual({
      state: "unreadable",
      reason: "transport",
      foreign: [],
    });
  });

  it("reads the transaction the reference names before the search, so a failure to read it discards no page", async () => {
    // The read made the search first and the named transaction's lookup after it, so the lookup's failure discarded the
    // pages read. The transaction named is one the search does not meet.
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: bitmap(undefined) };
    const r = ledgerReader(spec);
    const failing = { ...r, receipt: async () => Promise.reject(new ReaderError("transport", "rate limited")) };
    const named = { ...permit2Ref, transaction: `0x${"b2".repeat(32)}` };
    expect(await mppPermit2Status(named as never, failing, query)).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(r.calls.filter((c) => c === "logs")).toEqual([]);
  });
});
