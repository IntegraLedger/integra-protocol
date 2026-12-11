// The search's fixed end (the Solana read's walk): the call that first shows that the message presented can no longer
// land fixes the head the search reads to at that call's latest head, the search position carries it, the walk reads to
// it across calls, and every `failed` answer states it as `through`. Over Solana devnet's recorded blocks
// (fixtures/svm-walk-devnet.json), with the payment and H′ of svm-devnet-payment.ts, and the buyer's failed payment of
// fixtures/svm-search-devnet.json, in block 530,741,893. The heads move as a test names them, between one call and the
// next, as a chain's head does. The read had no such end: it read to the head the pass began at, however many calls
// before the window closed, so it answered `failed` without reading the blocks up to the head of the call that shows
// the window closed, and it read on past that head to whatever block was final when its last descent began.
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmCursor, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { decodeSvmTx, keyString } from "../src/internal/svm.js";
import { recordedAt, recordedBlock } from "./svm-devnet-blocks.js";
import { F, decoded, landedAt, unnamed } from "./svm-devnet-replay.js";
import { BASE, LANDING, PAYMENT, WINDOW_END, hPrime, index, landing, nodeAt, positionIn, recorded, refOf, type Heads } from "./svm-devnet-payment.js";

const query = { act: "payment" as const, finality: "finalized" as const };
const HEAD = 531_155_992n;

/** The read called again with the position each answer gives, `between` run after each call, until an answer is not pending, at most `most` calls. */
async function calls(ref: SvmRef, reader: SvmReader, between: (call: number, a: SvmStatus) => void = () => {}, first?: SvmCursor, most = 12): Promise<SvmStatus[]> {
  const answers: SvmStatus[] = [];
  let search = first;
  for (let i = 1; i <= most; i++) {
    const a = await svmStatus(ref, reader, search === undefined ? query : { ...query, search });
    answers.push(a);
    if (a.state !== "pending") break;
    search = a.search;
    between(i, a);
  }
  return answers;
}

/** Moves the heads to `to` once the walk has read the block above the blockhash's own, by which it shows the window read. */
const onceShown = (heads: Heads, asked: readonly bigint[], to: bigint) => () => {
  if (asked.includes(BASE + 1n)) heads.confirmed = heads.finalized = to;
};

describe("the search's end, fixed in the call that first shows the message can no longer land", () => {
  it("the chain's head runs on after that call: the walk reads to that call's latest head and no further: failed through it", async () => {
    const heads: Heads = { confirmed: 531_155_987n, finalized: WINDOW_END };
    const asked: bigint[] = [];
    const answers = await calls(await refOf(hPrime), nodeAt(heads, asked), onceShown(heads, asked, HEAD));
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "finalized", through: 531_155_987n, foreign: [] });
    expect(asked).not.toContain(HEAD);
    // The position carried the end from the call that fixed it, and from no call before.
    const ends = answers.slice(0, -1).map((a) => positionIn(a).end);
    expect(ends.at(-1)).toBe("531155987");
    expect(ends[0]).toBeUndefined();
  });

  it("the chain's head runs on before that call, while the first descent reads down: the walk reads on to that call's latest head, never ending at the head its pass began at, and settles on the payer's retry landed between the two, which the listing left out", async () => {
    // Constructed: the payer's retry, H′'s message with its first signature and its recent blockhash changed, in block
    // 531,155,992.
    const tx = decodeSvmTx(hPrime);
    if ("code" in tx) throw new Error(tx.code);
    const retry = Uint8Array.from(hPrime);
    retry[64] = 7;
    retry[Buffer.from(retry).indexOf(Buffer.from(tx.blockhash)) + 31] = 7;
    const read = async (blocks: SvmReader["block"]) => {
      const heads: Heads = { confirmed: WINDOW_END, finalized: WINDOW_END };
      return (
        await calls(await refOf(hPrime), nodeAt(heads, [], blocks), () => {
          heads.confirmed = heads.finalized = HEAD;
        })
      ).at(-1);
    };
    const retried: SvmReader["block"] = async (slot) =>
      slot === HEAD ? { ...recorded(slot), transactions: [...recorded(slot).transactions, { ...landing.transactions[index]!, wire: retry, slot }] } : recordedBlock(slot);
    expect(await read(retried)).toMatchObject({ state: "settled", position: HEAD, presented: "no" });
    // The control, with no retry.
    expect(await read(recordedBlock)).toMatchObject({ state: "failed", reason: "instrument-unused", through: HEAD });
  });

  it("the message presented landed, failed, found by the listing: the end is that call's latest head, and the walk reads to it and no further once it is final: failed, transaction-failed, through it", async () => {
    const failed = F.reads.find((r) => r.name === "failed")!;
    const ref = { ...(await unnamed(decoded(landedAt(failed.transaction)), failed.payee)), position: recordedAt(530_741_892n) };
    const heads: Heads = { confirmed: 530_741_894n, finalized: 530_741_893n };
    const asked: bigint[] = [];
    const answers = await calls(ref, nodeAt(heads, asked), () => {
      heads.confirmed = heads.finalized = 530_741_895n;
    });
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { end: "530741894" } });
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "transaction-failed", transaction: failed.transaction, through: 530_741_894n });
    expect(asked).toEqual([530_741_893n, 530_741_894n]);
  });

  it("the message presented landed, failed, above the latest head the call read, as a node behind the one that found it names it: the end is the landing's slot, so that the answer's through is at or past the transaction it names", async () => {
    const failed = F.reads.find((r) => r.name === "failed")!;
    const ref = { ...(await unnamed(decoded(landedAt(failed.transaction)), failed.payee)), transaction: failed.transaction, position: recordedAt(530_741_892n) };
    const heads: Heads = { confirmed: 530_741_892n, finalized: 530_741_892n };
    const answers = await calls(ref, nodeAt(heads), () => {
      heads.confirmed = heads.finalized = 530_741_895n;
    });
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { end: "530741893" } });
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "transaction-failed", position: 530_741_893n, through: 530_741_893n });
  });

  it("the message presented landed, failed, which the listing left out and the walk alone finds, above the latest head the call read: the end is the highest slot the call read, at or past the landing", async () => {
    const failed = F.reads.find((r) => r.name === "failed")!;
    const ref = { ...(await unnamed(decoded(landedAt(failed.transaction)), failed.payee)), position: recordedAt(530_741_892n) };
    const heads: Heads = { confirmed: 530_741_892n, finalized: 530_741_895n };
    const answers = await calls(ref, nodeAt(heads, [], undefined, [failed.transaction]));
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ state: "failed", reason: "transaction-failed", position: 530_741_893n, through: 530_741_895n });
  });

  it("the call that shows the window read names a confirmed head below the finalized blocks it read, as a load-balanced endpoint's nodes answer: the end is the highest of them, so that through is never below a block the proof read", async () => {
    const heads: Heads = { confirmed: 531_155_900n, finalized: HEAD };
    expect((await calls(await refOf(hPrime), nodeAt(heads))).at(-1)).toMatchObject({ state: "failed", reason: "instrument-unused", through: HEAD });
  });

  it("the end at a confirmed slot the chain never finalizes a block at: the walk begins above it and links down past it, failed through it, never history-gap at every later call", async () => {
    // Slot 531,155,988 is one devnet skipped; the node named it at confirmed, as before a cluster drops a block.
    const heads: Heads = { confirmed: 531_155_988n, finalized: WINDOW_END };
    const asked: bigint[] = [];
    const answers = await calls(await refOf(hPrime), nodeAt(heads, asked), onceShown(heads, asked, HEAD));
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "finalized", through: 531_155_988n, foreign: [] });
    // The first call that asks for the end holds, as at any slot a descent begins at; the next begins above it.
    expect(asked.slice(-4)).toEqual([531_155_988n, 531_155_988n, HEAD, 531_155_987n]);
    expect(answers.some((a) => a.state === "unreadable")).toBe(false);
  });

  it("the end at the position itself, the message landed there: the first descent begins above it, at the block that names the position: failed, before-position, through the end", async () => {
    const failed = F.reads.find((r) => r.name === "failed")!;
    const ref = { ...(await unnamed(decoded(landedAt(failed.transaction)), failed.payee)), position: recordedAt(530_741_893n) };
    const heads: Heads = { confirmed: 530_741_893n, finalized: 530_741_893n };
    const answers = await calls(ref, nodeAt(heads), () => {
      heads.confirmed = heads.finalized = 530_741_895n;
    });
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { end: "530741893" } });
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "before-position", transaction: failed.transaction, through: 530_741_893n });
  });

  // Constructed: the payment's own transaction, which the buyer signed, answered with no `meta`, an item the search cannot
  // decode; and the payer's retry, H′'s message with its first signature and its recent blockhash changed, landed in
  // block 531,155,992, above the end.
  const held = async (retried: boolean, listed: boolean) => {
    const tx = decodeSvmTx(hPrime);
    if ("code" in tx) throw new Error(tx.code);
    const retry = Uint8Array.from(hPrime);
    retry[64] = 7;
    retry[Buffer.from(retry).indexOf(Buffer.from(tx.blockhash)) + 31] = 7;
    const retryTx = decodeSvmTx(retry);
    if ("code" in retryTx) throw new Error(retryTx.code);
    const signature = keyString(retryTx.signatures[0]!);
    const landed = { ...landing.transactions[index]!, wire: retry, slot: HEAD };
    const ref = await refOf(hPrime);
    const heads: Heads = { confirmed: WINDOW_END, finalized: WINDOW_END };
    const asked: bigint[] = [];
    const inner = nodeAt(heads, asked, async (slot) => {
      if (slot === LANDING) return { ...landing, transactions: landing.transactions.map((t, i) => (i === index ? { ...t, err: undefined } : t)) };
      if (retried && slot === HEAD) return { ...recorded(slot), transactions: [...recorded(slot).transactions, landed] };
      return recordedBlock(slot);
    });
    const reader: SvmReader = {
      ...inner,
      transaction: async (s, c) => (retried && s === signature && heads.finalized >= HEAD ? landed : inner.transaction(s, c)),
      signatures: async (a, p) => [
        ...(listed && heads.confirmed >= HEAD && p.before === undefined ? [{ signature, slot: HEAD, memo: `[77] lcp:sha256:${ref.h}` }] : []),
        ...(await inner.signatures(a, p)),
      ],
    };
    const first = (await calls(ref, reader, undefined, undefined, 6)).at(-1);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, undecoded: [PAYMENT.transaction], search: { end: WINDOW_END.toString() } });
    asked.length = 0;
    heads.confirmed = heads.finalized = HEAD;
    return { ref, reader, asked, signature, position: positionIn(first) };
  };

  it.each([
    ["the listing names it", true],
    ["the listing leaves it out, and the walk reads on above the end", false],
  ] as const)("read to the end while an item it could not decode holds the answer, and the payer's retry then lands above it: settled, %s", async (_name, listed) => {
    const { ref, reader, signature, position } = await held(true, listed);
    expect(await svmStatus(ref, reader, { ...query, search: position })).toMatchObject({ state: "settled", transaction: signature, position: HEAD, presented: "no" });
  });

  it("the same, and nothing lands above it: each block read once, the end kept; and once the caller gives the item as another act, failed through the end, with no block read", async () => {
    const { ref, reader, asked, position } = await held(false, false);
    const on = await svmStatus(ref, reader, { ...query, search: position });
    expect(on).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { end: WINDOW_END.toString(), top: { slot: HEAD.toString() } } });
    expect(asked).toEqual([HEAD, 531_155_987n]);
    asked.length = 0;
    const others = [{ transaction: PAYMENT.transaction }];
    expect(await svmStatus(ref, reader, { ...query, others, search: positionIn(on) })).toMatchObject({ state: "failed", reason: "instrument-unused", through: WINDOW_END });
    expect(await svmStatus(ref, reader, { ...query, others, search: position })).toMatchObject({ state: "failed", reason: "instrument-unused", through: WINDOW_END });
    expect(asked).toEqual([]);
  });
});
