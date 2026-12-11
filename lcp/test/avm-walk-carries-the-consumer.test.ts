// x402/exact/algorand: the walk's position carries `consumer`, what the walk read of the transaction that consumed the
// presented id and is not the act asked about, so that a later call names it. The reference is OBNAVMFO…'s with H
// changed in one byte, so that the id landed in round 70043020 carrying another H; the position it states is 70043019,
// over the recorded blocks.
//
// The position carried that round alone, and a call that had read the range whole read its block again, last, to name
// the consumer: a node that keeps a recent window of rounds drops that block first, and every read was then
// `unreadable`, `history-gap`. The position now carries what the walk read of the entry, and the block is read again
// only where the caller had given the transaction as another act and gives it no more, so that it would be the act
// asked about: no act is settled on from a search position (the profile x402-exact-algorand-note.md, rule 15;
// read-status rules 15, 19 and 21).
import { expect, it } from "vitest";
import { avmStatus, type AvmReader, type AvmRef, type AvmStatus, type AvmWalk } from "../src/avm.js";
import { PAYMENT, positionAt, testnetAnswer, testnetReader } from "./avm-blocks.js";

const OTHER_H = "0xa0c80f14a0009359cbf8da5f1afde2a81952f675ed28cd570228366daa2ee954" as AvmRef["h"];
const AT: AvmRef = { ...PAYMENT, position: positionAt(70043019n) };
const OTHER: AvmRef = { ...AT, h: OTHER_H };
type Query = Parameters<typeof avmStatus>[2];
const query = (search?: AvmWalk, others?: Query["others"]): Query => ({ act: "payment", finality: "final", ...(search === undefined ? {} : { search }), ...(others === undefined ? {} : { others }) });
/** A reader that serves `serves` blocks a call of those its node holds, each asked recorded. */
function serving(serves: number, head: bigint, asked: bigint[], holds: (round: bigint) => boolean = () => true): AvmReader {
  let left = serves;
  return {
    ...testnetReader({ head }),
    block: async (round) => {
      if (left-- <= 0) throw new Error("rate limited");
      asked.push(round);
      return holds(round) ? (testnetAnswer(round) ?? null) : null;
    },
  };
}
const walkOf = (a: AvmStatus): AvmWalk => (a as { search: AvmWalk }).search;
/** The calls of one read, each from the search position the one before answered, until one is not pending. */
async function calls(ref: AvmRef, reader: (call: number) => AvmReader): Promise<AvmStatus[]> {
  const out: AvmStatus[] = [];
  let search: AvmWalk | undefined;
  for (let call = 0; call < 20; call++) {
    const a = await avmStatus(ref, reader(call), query(search));
    out.push(a);
    if (a.state !== "pending") break;
    search = walkOf(a);
  }
  return out;
}
const CONSUMED = { state: "failed", reason: "instrument-consumed", transaction: PAYMENT.txid, position: 70043020n, signer: PAYMENT.sender, authority: "sig" };

it("a reader that serves one block a call: the call that reads the range whole names the consumer, its block asked once", async () => {
  const asked: bigint[] = [];
  const answers = await calls(OTHER, () => serving(1, 70043023n, asked));
  expect(answers.at(-1)).toMatchObject({ ...CONSUMED, through: 70043023n });
  expect(asked).toEqual([16n, 17n, 18n, 19n, 20n, 21n, 22n, 23n].map((n) => 70043000n + n));
});

it("a node that no longer holds the consumer's block once the range is read whole: failed, instrument-consumed, all the same", async () => {
  const asked: bigint[] = [];
  const answers = await calls(OTHER, (call) => serving(1, 70043023n, asked, (round) => call < 6 || round > 70043021n));
  expect(answers.at(-1)).toMatchObject({ ...CONSUMED, through: 70043023n });
});

it("a head two rounds further at each call, a reader serving two blocks a call: the walk reads to the head of the call that met the id, and names the consumer, through that head", async () => {
  const asked: bigint[] = [];
  const answers = await calls(OTHER, (call) => serving(2, 70043023n + 2n * BigInt(call), asked));
  // The third call, its head 70043027, meets the id in round 70043020; the sixth reads to that head.
  expect(answers.slice(2, -1).map((a) => walkOf(a).end)).toEqual([70043027n, 70043027n, 70043027n]);
  expect(answers.at(-1)).toMatchObject({ ...CONSUMED, through: 70043027n });
  // No block past the end is asked, whatever the head is since.
  expect(asked.filter((r) => r > 70043027n)).toEqual([]);
});

it("the transaction given as another act at the first call, and given no more: it is read again from its block, and settles as the act", async () => {
  const given = [{ transaction: PAYMENT.txid }] as const;
  const asked: bigint[] = [];
  const first = await avmStatus(AT, serving(6, 70043023n, asked), query(undefined, given));
  expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { walked: 70043021n, consumer: { round: 70043020n, read: { carries: true, party: "payer", account: "payee" } } } });
  // Given again, it is the transaction that consumed the id.
  expect(await avmStatus(AT, serving(6, 70043023n, []), query(walkOf(first), given))).toMatchObject({ ...CONSUMED, carries: "given" });
  // Given no more, it is the act, read from its block and from no search position.
  const again: bigint[] = [];
  expect(await avmStatus(AT, serving(6, 70043023n, again), query(walkOf(first)))).toMatchObject({ state: "settled", transaction: PAYMENT.txid, presented: "yes" });
  expect(again).toEqual([70043020n]);
  expect(await avmStatus(AT, serving(6, 70043023n, [], (round) => round > 70043020n), query(walkOf(first)))).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
});
