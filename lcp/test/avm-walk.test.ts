// The walk of algod's blocks on real answers (the profile x402-exact-algorand-note.md, rules 15 and 16): every recorded
// block is held to its header's transaction commitment, by the Merkle rule (v26 on) or the flat rule (v11 to v25), and
// each transaction id the walk computes is algod's own; each constructed control is a one-field edit of the whole
// answer for TestNet round 70043020 and fails exactly one check; and the read walks the recorded blocks.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { avmStatus, type AvmReader, type AvmRef, type AvmWalk } from "../src/avm.js";
import { blockOf, parseAnswer, type Item } from "../src/internal/avm-block.js";
import {
  MAINNET,
  PAYMENT,
  TESTNET,
  WINDOW,
  flatBlock,
  idOf,
  mainnetAnswer,
  show,
  testnetAnswer,
  testnetReader,
  wholeAnswer,
} from "./avm-blocks.js";

const net = (n: string) => n.slice("algorand:".length);
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const entries = (r: ReturnType<typeof blockOf>) => (typeof r === "string" ? r : r.entries.map((e) => e.txid));
const OTHER_H = "0xa0c80f14a0009359cbf8da5f1afde2a81952f675ed28cd570228366daa2ee954" as AvmRef["h"];

describe("recorded blocks", () => {
  it("every block of the TestNet window is held to its header, by the Merkle rule", () => {
    for (let r = WINDOW.first; r <= WINDOW.last; r++) {
      const read = blockOf(testnetAnswer(r)!, r, net(TESTNET));
      expect(typeof read, `round ${r}`).toBe("object");
    }
  });

  // A transaction id restores the genesis id where the entry's hgi is set, and only there: the real blocks' entries,
  // under algod's own ids, show it, not C6, whose edit changes the entry's bytes whatever the id.
  it("the whole answer of round 70043020, certificate included: its two entries, under algod's own transaction ids", () => {
    expect(entries(blockOf(wholeAnswer.bytes, wholeAnswer.round, net(TESTNET)))).toEqual(wholeAnswer.txids);
    expect(wholeAnswer.txids[1]).toBe(PAYMENT.txid);
  });

  it("the flat rule: TestNet round 100000 under v17, 29 entries under algod's ids, and MainNet round 1, empty", () => {
    expect(entries(blockOf(testnetAnswer(flatBlock.round)!, flatBlock.round, net(TESTNET)))).toEqual(flatBlock.txids);
    expect(flatBlock.txids).toHaveLength(29);
    expect(entries(blockOf(mainnetAnswer(1n), 1n, net(MAINNET)))).toEqual([]);
  });

  it("MainNet rounds 67746405 and 67746407, with inner transactions and odd layers, by the Merkle rule", () => {
    for (const [round, count] of [[67746405n, 63], [67746407n, 11]] as const) {
      const read = blockOf(mainnetAnswer(round), round, net(MAINNET));
      expect(typeof read === "string" ? read : read.entries.length).toBe(count);
    }
  });
});

/** The whole answer of round 70043020 with `bytes` replaced at `at`. */
function edited(at: number, bytes: number[]): Uint8Array {
  const b = Uint8Array.from(wholeAnswer.bytes);
  b.set(bytes, at);
  return b;
}
function find(needle: number[] | string, from = 0): number {
  const n = typeof needle === "string" ? [...new TextEncoder().encode(needle)] : needle;
  const b = wholeAnswer.bytes;
  for (let i = from; i + n.length <= b.length; i++) if (n.every((x, j) => b[i + j] === x)) return i;
  throw new Error(`not found: ${String(needle)}`);
}
/** The payset of round 70043020: the span of `txns` and of each of its two entries. */
function payset(): { array: Item; one: Item; two: Item } {
  const root = parseAnswer(wholeAnswer.bytes) as Extract<Item, { k: "map" }>;
  const block = root.entries.find(([k]) => k.k === "str" && new TextDecoder().decode(k.b) === "block")![1] as Extract<Item, { k: "map" }>;
  const array = block.entries.find(([k]) => k.k === "str" && new TextDecoder().decode(k.b) === "txns")![1] as Extract<Item, { k: "array" }>;
  return { array, one: array.items[0]!, two: array.items[1]! };
}

describe("constructed controls, each a one-field edit of the whole answer for round 70043020", () => {
  const b = wholeAnswer.bytes;
  const { array, one, two } = payset();
  const note = find("lcp:sha256:0xa1c8");
  const controls: [string, Uint8Array, string, string][] = [
    [
      "C1, the payment entry dropped, the header unchanged: the short answer refused",
      Uint8Array.from([...b.subarray(0, array.start), 0x91, ...b.subarray(one.start, one.end), ...b.subarray(two.end)]),
      "unparseable",
      "481875442370ecb30e1b028eae1dd30d4fa5bf64191dfb789e8240521eba315a",
    ],
    ["C2, one byte of the payment's note", edited(note + 15, [0x30]), "unparseable", "c0d74753e43d090e5d103970e364d1ff654afcb274375115d293e0f6486b41fc"],
    [
      "C3, the header's round one more: refused by the round alone",
      (() => {
        const at = find([0xa3, 0x72, 0x6e, 0x64, 0xce]) + 5;
        const v = new DataView(b.buffer, b.byteOffset).getUint32(at) + 1;
        return edited(at, [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
      })(),
      "unparseable",
      "b403e73ac205d8ea601df70f87907e334747d62b8c87a32017f3863992bbc309",
    ],
    [
      "C4, the header's genesis hash MainNet's",
      edited(find([0xa2, 0x67, 0x68, 0xc4, 0x20]) + 5, [...Buffer.from("wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=", "base64")]),
      "chain-mismatch",
      "b9d2b6bc6379fc373b5ced60a4cfd9912b3391ebde50183b37dc7ef391aa804c",
    ],
    [
      "C6, the payment entry's hgi true to false: an edit of the entry's bytes, which its leaf's hash of the entry covers whatever its transaction id",
      edited(find([0xa3, 0x68, 0x67, 0x69, 0xc3], note - 400) + 4, [0xc2]),
      "unparseable",
      "887e8f33dceb55521ca44b73764add359d26ba9ddac326b4d5457a230d3cc644",
    ],
    [
      "C7, the two entries swapped: order is bound",
      Uint8Array.from([...b.subarray(0, one.start), ...b.subarray(two.start, two.end), ...b.subarray(one.start, one.end), ...b.subarray(two.end)]),
      "unparseable",
      "1f8c902281510958d60549e7c2662b22a5938178a0f18804f1483b85f9e43e1a",
    ],
  ];
  for (const [name, control, reason, recorded] of controls) {
    it(`${name}: ${reason}`, () => {
      // The control is the memo's, byte for byte, by the SHA-256 it recorded.
      expect(sha256(control)).toBe(recorded);
      expect(blockOf(control, wholeAnswer.round, net(TESTNET))).toBe(reason);
    });
  }

  it("C3 asked as the round it names is taken: the commitment does not bind the round, which the walk checks apart", () => {
    const c3 = controls[2]![1];
    expect(entries(blockOf(c3, wholeAnswer.round + 1n, net(TESTNET)))).toEqual(wholeAnswer.txids);
  });
});

describe("the read walks the recorded blocks", () => {
  const query = (after: bigint, search?: AvmWalk) => ({ act: "payment", finality: "final", after, ...(search === undefined ? {} : { search }) }) as const;

  it("A1: an Indexer that finds nothing, and the walk finds the act at entry 1 of round 70043020: settled, presented yes", async () => {
    const r = testnetReader({ head: 70043023n });
    const a = await avmStatus(PAYMENT, r, query(70043019n));
    expect(show(a)).toEqual({
      state: "settled",
      transaction: PAYMENT.txid,
      position: "70043020",
      finality: "final",
      moved: [{ asset: "10458941", amount: "900", to: PAYMENT.payee, transaction: PAYMENT.txid, place: "arcv" }],
      signer: PAYMENT.sender,
      authority: "sig",
      presented: "yes",
      foreign: [],
    });
    // From the first valid round, below the position, to the act's block, where the walk stops.
    expect(r.asked).toEqual([70043016n, 70043017n, 70043018n, 70043019n, 70043020n]);
  });

  it("A2: a reader that serves one block a call moves the walk on by one block a call, to the act", async () => {
    const answers: unknown[] = [];
    let search: AvmWalk | undefined;
    for (let call = 0; call < 5; call++) {
      let served = false;
      const r: AvmReader = {
        ...testnetReader({ head: 70043023n }),
        block: async (round) => {
          if (served) throw new Error("rate limited");
          served = true;
          return testnetAnswer(round)!;
        },
      };
      const a = await avmStatus(PAYMENT, r, query(70043019n, search));
      answers.push(a.state === "pending" ? [a.reason, show(a.search)] : [a.state, a.state === "settled" ? a.presented : undefined]);
      search = a.state === "pending" ? (a.search as AvmWalk) : undefined;
    }
    expect(answers).toEqual([
      ["search-incomplete", { walked: "70043016", after: "70043019" }],
      ["search-incomplete", { walked: "70043017", after: "70043019" }],
      ["search-incomplete", { walked: "70043018", after: "70043019" }],
      ["search-incomplete", { walked: "70043019", after: "70043019" }],
      ["settled", "yes"],
    ]);
  });

  it("A4: a walk from position 0 reads from round 1, never the genesis block: MainNet round 1, by the flat rule", async () => {
    const ref: AvmRef = { ...PAYMENT, network: MAINNET, txid: idOf("an id on MainNet"), firstValid: "1", lastValid: "1000" };
    const asked: bigint[] = [];
    const r: AvmReader = {
      ...testnetReader({ head: 1n, network: MAINNET }),
      block: async (round) => (asked.push(round), round === 1n ? mainnetAnswer(1n) : null),
    };
    expect(show(await avmStatus(ref, r, query(0n)))).toEqual({ state: "pending", reason: "instrument-live", search: { walked: "1", after: "0" }, foreign: [] });
    expect(asked).toEqual([1n]);
  });

  it("C8: the endpoints as of round 70043019, before the payment landed: pending, instrument-live", async () => {
    const r = testnetReader({ head: 70043019n });
    expect(show(await avmStatus(PAYMENT, r, query(70043015n)))).toEqual({
      state: "pending",
      reason: "instrument-live",
      search: { walked: "70043019", after: "70043015" },
      foreign: [],
    });
  });

  it("C9: the reference's H one byte off, the id landed in round 70043020 carrying another H: failed, instrument-consumed", async () => {
    const r = testnetReader({ head: 70043023n });
    expect(show(await avmStatus({ ...PAYMENT, h: OTHER_H }, r, query(70043019n)))).toMatchObject({
      state: "failed",
      reason: "instrument-consumed",
      transaction: PAYMENT.txid,
      position: "70043020",
      foreign: [],
    });
    expect(r.asked).toEqual([70043016n, 70043017n, 70043018n, 70043019n, 70043020n, 70043021n, 70043022n, 70043023n]);
  });

  // The walk met the id in one call and read on in the next, where the Indexer's lookup did not find it: the call that
  // read the walk whole knew nothing of the transaction that consumed it, and answered the id unconsumed, `pending`,
  // `instrument-live`, though it can never land. The position carries the round it was met in, which a call that
  // begins with the range read whole reads again.
  it("C9 across calls, the lookup finding nothing: the id's round carried, and read again, to failed, instrument-consumed", async () => {
    const answers: unknown[] = [];
    let search: AvmWalk | undefined;
    for (let call = 0; call < 6; call++) {
      let left = 2;
      const base = testnetReader({ head: 70043023n });
      const r: AvmReader = {
        ...base,
        block: async (round) => {
          if (left-- === 0) throw new Error("rate limited");
          return base.block(round);
        },
      };
      const a = await avmStatus({ ...PAYMENT, h: OTHER_H }, r, query(70043019n, search));
      answers.push(a.state === "pending" ? [a.reason, show(a.search)] : [a.state, "reason" in a ? a.reason : undefined, "transaction" in a ? a.transaction : undefined]);
      search = a.state === "pending" ? (a.search as AvmWalk) : undefined;
      if (search === undefined) break;
    }
    expect(answers).toEqual([
      ["search-incomplete", { walked: "70043017", after: "70043019" }],
      ["search-incomplete", { walked: "70043019", after: "70043019" }],
      ["search-incomplete", { walked: "70043021", after: "70043019", consumer: "70043020" }],
      // The range read whole in a call that began short of it: the carried block is not read, and the id, read consumed,
      // names no transaction (read-status rule 23).
      ["search-incomplete", { walked: "70043023", after: "70043019", consumer: "70043020" }],
      // The call that begins with the range read whole reads the carried block.
      ["failed", "instrument-consumed", PAYMENT.txid],
    ]);
  });

  it("C10, A5: algod answering 404 for round 70043018: the walk ends there, moving on or, where it begins there, history-gap", async () => {
    const r = testnetReader({ head: 70043023n, blocks: { "70043018": null } });
    const first = await avmStatus({ ...PAYMENT, h: OTHER_H }, r, query(70043019n));
    expect(show(first)).toEqual({ state: "pending", reason: "search-incomplete", search: { walked: "70043017", after: "70043019" }, foreign: [] });
    const next = await avmStatus({ ...PAYMENT, h: OTHER_H }, r, query(70043019n, (first as { search: AvmWalk }).search));
    expect(next).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("a position given past the head algod answers: history-gap, nothing walked", async () => {
    const r = testnetReader({ head: 70043023n });
    expect(await avmStatus(PAYMENT, r, query(70043024n))).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(r.asked).toEqual([]);
  });

  it("C11: no position given, the lookup finding nothing: the Indexer's listing, read whole, proves no absence", async () => {
    const r: AvmReader = {
      ...testnetReader({ head: 70043023n, lookup: { currentRound: 70046693n, found: null } }),
      accountPage: async (_account, q) => {
        expect(q).toEqual({ minRound: 0n });
        return { currentRound: 70046693n, transactions: [] };
      },
    };
    const a = await avmStatus({ ...PAYMENT, h: OTHER_H }, r, { act: "payment", finality: "final" });
    expect(show(a)).toEqual({ state: "pending", reason: "absence-unproven", search: { through: "70046693" }, foreign: [] });
  });

  it("a position of the other search, or of a round the walk never stands at, is unparseable, with nothing read", async () => {
    const r = testnetReader({ head: 70043023n });
    const unparseable = { state: "unreadable", reason: "unparseable", foreign: [] };
    // The walk's span from 70043019: rounds 70043016 to 70043019, the id's validity below the position, then on.
    for (const search of [
      { through: 70043019n },
      { walked: 70043019n },
      { walked: 70043014n, after: 70043019n },
      { walked: 70043019n, after: 70043019n, consumer: 70043020n },
      { walked: 70043021n, after: 70043019n, consumer: 70043015n },
      // Both searches' members at once: a position neither writes.
      { walked: 70043019n, after: 70043019n, through: 70043019n },
    ]) {
      expect(await avmStatus(PAYMENT, r, query(70043019n, search as never))).toEqual(unparseable);
    }
    expect(await avmStatus(PAYMENT, r, { act: "payment", finality: "final", search: { walked: 70043019n, after: 70043019n } } as never)).toEqual(unparseable);
    expect(r.asked).toEqual([]);
  });
});
