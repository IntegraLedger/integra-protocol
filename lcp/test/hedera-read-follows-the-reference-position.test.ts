// read-status rule 4: a Hedera read starts from the position at issue its reference states, which `reference` takes from
// the option the payment answers, as the seller issued it, and from nowhere else; an `after` a caller writes into its
// query at run time changes nothing. Each read below is given such a query and a reference that states another
// position, or none, and answers as the same read with no `after` does: `hederaStatus` (x402/exact/hedera, and
// mpp/charge/lcp/hedera over it), `executorStatus` (x402/exact/hedera/transfer-executor) and `hederaStockStatus`
// (mpp/session/hedera/stock). On the first three the reference states a mirror block, whose end, as the mirror lists
// it, is the start (x402-exact-hedera.md, rule 13); on the session, the relay's block number.
import { describe, expect, it } from "vitest";
import { executorStatus, hederaIdDigest, hederaStatus, type HederaReader, type HederaRef, type MirrorBlock } from "../src/hedera.js";
import { chargeLcpHedera, hederaStockStatus, type HederaStockReader, type HederaStockRef } from "../src/mpp.js";

const ts = (s: number): string => `${1_700_000_000 + s}.000000000`;
/** A block's hash as the mirror writes it: `0x` and the hex of 48 bytes. */
const HASH = `0x${"ab".repeat(48)}` as const;
/** The mirror's newest block, 102; the blocks it lists by number are 100, ending at second 10, 101 and 102. */
const NEWEST: MirrorBlock = { number: 102, count: 1, timestamp: { from: ts(100), to: ts(100) }, hash: HASH };
const LISTED: readonly MirrorBlock[] = [
  { number: 100, count: 1, timestamp: { from: ts(10), to: ts(10) }, hash: HASH },
  { number: 101, count: 1, timestamp: { from: ts(50), to: ts(50) }, hash: HASH },
  NEWEST,
];

/** A mirror that holds no entry under any id, lists `LISTED`, and refuses every read of a search; each read is named. */
function mirror(): HederaReader & { asked: string[] } {
  const asked: string[] = [];
  const refused = (read: string) => async (): Promise<never> => {
    asked.push(read);
    throw new Error("refused");
  };
  return {
    network: "hedera:testnet",
    asked,
    transactions: async () => {
      asked.push("id");
      return null;
    },
    newestBlock: async () => {
      asked.push("newest block");
      return NEWEST;
    },
    blocks: async ({ first, last }) => {
      asked.push(`blocks ${first} to ${last}`);
      return LISTED.filter((b) => b.number >= first && b.number <= last);
    },
    oldest: async () => {
      asked.push("oldest");
      return "archival";
    },
    blockEndingBy: refused("block ending by"),
    transactionsIn: refused("transactions"),
    accountTransactions: refused("account page"),
    created: refused("created"),
    newest: refused("newest"),
  };
}

const PAYER = "0.0.5001";
const REF: HederaRef = {
  network: "hedera:testnet",
  transactionId: `${PAYER}-1700000001-000000000`,
  validStart: ts(1),
  validDuration: 120,
  expectMemo: "lcp:sha256:0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  payer: PAYER,
  payee: "0.0.5002",
  presented: {
    nodes: ["0.0.3"],
    maxFee: "100000000",
    transfer: {
      hbar: [
        { account: PAYER, amount: "-1000", isApproval: false },
        { account: "0.0.5002", amount: "1000", isApproval: false },
      ],
      tokens: [],
    },
  },
};
const ASKED = { act: "payment", finality: "consensus" } as const;
const at = (n: bigint) => ({ position: { number: n, hash: HASH } });

/** The read with the caller's `after` and the read with none, each over its own mirror: the answers and the reads made. */
async function both<R>(read: (reader: ReturnType<typeof mirror>, query: object) => Promise<R>, after: string) {
  const [given, none] = [mirror(), mirror()];
  return {
    given: { answer: await read(given, { ...ASKED, after }), asked: given.asked },
    none: { answer: await read(none, ASKED), asked: none.asked },
  };
}

describe("x402/exact/hedera and mpp/charge/lcp/hedera: the read follows the reference's position", () => {
  for (const [name, status] of [
    ["hederaStatus", (ref: HederaRef, r: HederaReader, q: object) => hederaStatus(ref, r, q as never)],
    ["mpp/charge/lcp/hedera", (ref: HederaRef, r: HederaReader, q: object) => chargeLcpHedera.status(ref as never, r, q as never)],
  ] as const) {
    it(`${name}: a block above the mirror's newest, a query after below the head: pending, search-incomplete, range left, no walk`, async () => {
      const { given, none } = await both((r, q) => status({ ...REF, ...at(200n) }, r, q), ts(5));
      expect(given.answer).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] });
      expect(given).toEqual(none);
      expect(given.asked).toEqual(["newest block", "id"]);
    });

    it(`${name}: block 100, whose end the read takes as its start, a query after above the head: the walk from block 100`, async () => {
      const { given, none } = await both((r, q) => status({ ...REF, ...at(100n) }, r, q), ts(200));
      expect(given.answer).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
      expect(given).toEqual(none);
      expect(given.asked).toEqual(["newest block", "id", "blocks 100 to 100", "block ending by"]);
    });

    it(`${name}: no position, a query after: the read has none at issue and makes no walk`, async () => {
      const { given, none } = await both((r, q) => status(REF, r, q), ts(5));
      expect(given).toEqual(none);
      expect(given.asked.slice(0, 2)).toEqual(["newest block", "id"]);
      expect(given.asked).not.toContain("block ending by");
      expect(given.asked).not.toContain("transactions");
    });
  }
});

describe("x402/exact/hedera/transfer-executor: the read follows the reference's position", () => {
  const ref = async () => ({
    network: "hedera:testnet" as const,
    asset: "0.0.0",
    payee: "0.0.5002",
    idDigest: await hederaIdDigest(PAYER),
    settleBy: 0,
    transaction: `0.0.9000-1700000001-000000000`,
  });

  it("a block above the mirror's newest, a query after below the head: the lookup finds nothing: pending, search-incomplete, range left", async () => {
    const r = { ...(await ref()), ...at(200n) };
    const { given, none } = await both((m, q) => executorStatus(r, m, q as never), ts(5));
    expect(given.answer).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] });
    expect(given).toEqual(none);
    expect(given.asked).toEqual(["id", "newest block"]);
  });

  it("no position, a query after: the read has none at issue: pending, absence-unproven, no history asked", async () => {
    const r = await ref();
    const { given, none } = await both((m, q) => executorStatus(r, m, q as never), ts(5));
    expect(given.answer).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(given).toEqual(none);
    expect(given.asked).toEqual(["id"]);
  });

  // The read makes no search position, its act being the transaction named: a query that gives one gives what no read of
  // the pairing made.
  it("a query that gives a search position: unparseable, with nothing read, with a position at issue or none", async () => {
    for (const r of [{ ...(await ref()), ...at(100n) }, await ref()]) {
      const m = mirror();
      const search = { at: ts(5), walk: { next: 101 } };
      expect(await executorStatus(r, m, { act: "payment", finality: "consensus", search } as never)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
      expect(m.asked).toEqual([]);
    }
  });
});

describe("mpp/session/hedera/stock: the read follows the reference's position", () => {
  const REF_STOCK: HederaStockRef = {
    network: "hedera:testnet",
    transaction: `0x${"11".repeat(32)}`,
    escrow: `0x${"22".repeat(20)}`,
    channel: `0x${"33".repeat(32)}`,
    payee: `0x${"44".repeat(20)}`,
  };
  /** A relay that holds no receipt, whose newest block is 2000, and a mirror whose oldest block is 500. */
  const relay = (asked: string[]): HederaStockReader => ({
    network: "hedera:testnet",
    blockNumber: async () => {
      asked.push("block number");
      return 2000n;
    },
    receipt: async () => {
      asked.push("receipt");
      return null;
    },
    transaction: async () => null,
    account: async () => null,
    contractResult: async () => null,
    oldestBlock: async () => {
      asked.push("oldest block");
      return 500n;
    },
    transactions: async () => null,
    blockOf: async () => null,
    blockHash: async () => null,
  });
  const read = async (ref: HederaStockRef, query: object) => {
    const asked: string[] = [];
    return { answer: await hederaStockStatus(ref, relay(asked), query as never), asked };
  };
  const SESSION = { act: "payment", finality: "finalized" } as const;

  it("the relay's block 10, below the mirror's oldest, a query after 1000: no receipt, history-gap", async () => {
    const ref = { ...REF_STOCK, position: { number: 10n, hash: `0x${"55".repeat(32)}` } } as HederaStockRef;
    const given = await read(ref, { ...SESSION, after: 1000n });
    expect(given.answer).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(given).toEqual(await read(ref, SESSION));
    expect(given.asked).toEqual(["receipt", "block number", "oldest block"]);
  });

  it("the relay's block 5000, above its newest block, 2000, a query after 10: no receipt, pending, search-incomplete, range left", async () => {
    const ref = { ...REF_STOCK, position: { number: 5000n, hash: `0x${"55".repeat(32)}` } } as HederaStockRef;
    const given = await read(ref, { ...SESSION, after: 10n });
    expect(given.answer).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] });
    expect(given).toEqual(await read(ref, SESSION));
    expect(given.asked).toEqual(["receipt", "block number"]);
  });

  it("no position, a query after: no receipt, absence-unproven, no history asked", async () => {
    const given = await read(REF_STOCK, { ...SESSION, after: 1000n });
    expect(given.answer).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(given).toEqual(await read(REF_STOCK, SESSION));
    expect(given.asked).toEqual(["receipt"]);
  });
});
