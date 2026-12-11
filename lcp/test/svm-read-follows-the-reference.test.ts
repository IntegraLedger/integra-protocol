// read-status rule 4: the Solana read starts from the position at issue its reference states, which `reference` takes
// from the option the payment answers, and from nowhere else. The read took its start from the query's `after`, which a
// caller chose apart from the offer: a caller that still writes `after` into its query at run time moved the read's
// start wherever it wrote it, past the act, or gave the read a start where the offer stated none. Each case here is such
// a query beside a reference that states another position, or none; the read follows the reference.
//
// Coverage `full` (`svmStatus`, `x402/exact/solana`'s read) is read over Solana devnet's recorded answers
// (fixtures/svm-search-devnet.json, fixtures/svm-walk-devnet.json): the sponsored payment 2pNakib…, which landed in block
// 531,155,852, read at the head 531,155,986, and H′, that payment's memo with one hex digit of H changed, whose message
// never landed. Coverage `none` (`mpp/session/solana/stock`'s read) is read over mpp-session-solana.json's stock opening,
// which a constructed node holds at slot 120 below a final head of 200.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AtrHash } from "../src/index.js";
import { FETCHED, sessionSolanaStock, type MppCredential } from "../src/mpp.js";
import { svmStatus, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { decodeSvmTx, keyString } from "../src/internal/svm.js";
import { RECORDED, blockOf, recordedAt } from "./svm-devnet-blocks.js";
import { F, at, readerFor, unnamed } from "./svm-devnet-replay.js";
import { chainOf, issuedAt, slotsFrom, untilWalked } from "./svm-chain.js";

const PAYMENT = F.reads[0]!;
const POSITION = 531_155_834n;
const HEAD = 531_155_986n;

const landing = (() => {
  const b = blockOf(RECORDED.get(531_155_852n)!);
  if ("noBlock" in b) throw new Error("no block at 531,155,852");
  return b;
})();
const wire = landing.transactions.find((t) => {
  const tx = decodeSvmTx(t.wire);
  return !("code" in tx) && keyString(tx.signatures[0]!) === PAYMENT.transaction;
})!.wire;
/** Constructed: the payment's memo with H's first hex digit changed (H′), so that its message never landed. */
const hPrime = (() => {
  const memoAt = Buffer.from(wire).indexOf(Buffer.from("lcp:sha256:0x")) + 13;
  const w = Uint8Array.from(wire);
  w[memoAt] = w[memoAt] === 0x37 ? 0x38 : 0x37;
  return w;
})();
async function refOf(w: Uint8Array): Promise<SvmRef> {
  const tx = decodeSvmTx(w);
  if ("code" in tx) throw new Error(tx.code);
  return unnamed(tx, PAYMENT.payee);
}
/** A query as a caller that still writes `after` writes it at run time: the type no longer names it. */
const writing = (after: bigint) => ({ act: "payment", finality: "finalized", after }) as unknown as Parameters<typeof svmStatus>[2];
const walked = async (ref: SvmRef, reader: SvmReader, q: Parameters<typeof svmStatus>[2]): Promise<SvmStatus> =>
  (await untilWalked<SvmStatus>((search) => svmStatus(ref, reader, search === undefined ? q : { ...q, search: search as never }))).at(-1)!;

describe("the Solana read, coverage full: a query that writes after beside the reference's position", () => {
  const node = at(readerFor([]), HEAD);

  it("a reference stating 531,155,834 and a query writing a position above the head: the read starts from the reference's, and settles on the payment", async () => {
    const ref = { ...(await refOf(wire)), position: recordedAt(POSITION) };
    expect(await walked(ref, node, writing(HEAD + 4n))).toMatchObject({ state: "settled", transaction: PAYMENT.transaction, position: 531_155_852n });
  });

  it("a reference stating no position and a query writing 531,155,834: the read has no position, makes no walk, and proves no absence: pending, absence-unproven, never failed", async () => {
    const ref = await refOf(hPrime);
    expect(ref.position).toBeUndefined();
    expect(await walked(ref, node, writing(POSITION))).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
  });
});

describe("the Solana read, coverage none: a query that writes after beside the reference's position", () => {
  const V = JSON.parse(readFileSync(new URL("../vectors/mpp-session-solana.json", import.meta.url), "utf8"));
  const S = V.stock;
  const H: AtrHash = V.fixed.H;
  /** The node: the stock opening at slot 120, a final head of 200 at both commitments, its history from slot 0. */
  const node = {
    network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    transaction: async (s: string) =>
      s === S.expectTransaction
        ? { slot: 120n, err: null, wire: Uint8Array.from(Buffer.from(S.landedWireBase64, "base64")), loaded: { writable: [], readonly: [] }, inner: [] }
        : { notFound: true },
    signatures: async () => [],
    slot: async () => 200n,
    block: chainOf(slotsFrom(90n, 120n)),
    firstAvailableBlock: async () => 0n,
    account: async () => {
      throw new Error("no account is read at coverage none");
    },
  } as unknown as SvmReader;
  const opening = async (): Promise<SvmRef> => {
    const held = { ...(S.credential as MppCredential), [FETCHED]: { transaction: S.landedWireBase64 } } as MppCredential;
    const ref = await sessionSolanaStock.reference(held, S.credential.challenge);
    if ("refused" in ref) throw new Error(ref.code);
    return { ...ref, h: H };
  };
  const read = (ref: SvmRef, after: bigint) => sessionSolanaStock.status(ref as never, node, writing(after) as never);

  it("a reference stating slot 100 as its position at issue and as the one its agreement settled by, and a query writing a position above the final head: the read takes the reference's, and settles on the opening", async () => {
    const ref = { ...(await opening()), position: issuedAt(100n), agreement: { position: issuedAt(100n) } };
    expect(await read(ref, 300n)).toMatchObject({ state: "settled", transaction: S.expectTransaction });
  });

  it("a reference stating no position and a query writing slot 100: the read has no position and shows no history: pending, absence-unproven, never not-found", async () => {
    const ref = { ...(await opening()), transaction: keyString(new Uint8Array(64).fill(9)) };
    expect(ref.position).toBeUndefined();
    expect(await read(ref, 100n)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
  });
});
