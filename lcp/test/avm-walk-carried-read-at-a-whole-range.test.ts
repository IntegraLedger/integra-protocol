// x402/exact/algorand: the walk's position carries `consumer`, the round of the block in which it met the presented id
// as a transaction that is not the act asked about, and a later call reads that block again to name it. The reference
// is OBNAVMFO…'s with H changed in one byte, so that the id landed in round 70043020 carrying another H; the position
// it states is 70043019, over the recorded blocks.
//
// First, every call read the carried block first. A reader that serves one block a call, as a rate limit makes it,
// spent that block on the carried round once the position carried it, and refused the walk's next: every call from
// then on answered `unreadable`, `transport`, and the read never reached `failed`, `instrument-consumed`. Then the walk
// read the carried block only in a call that began with the range read whole, which on a chain whose head moves on
// between calls no call does: every call answered `search-incomplete`. Then the position recorded the head the range was
// whole at, the next call reading the carried block first, yet the range still followed the head, so on a chain that
// adds blocks faster than the calls read them the range was never whole. The walk's end is now fixed at the head of the
// call that met the id, and the carried block is read once the range is read whole to it (the profile
// x402-exact-algorand-note.md, rule 15; read-status rules 19 and 25).
import { expect, it } from "vitest";
import { avmStatus, type AvmReader, type AvmRef, type AvmWalk } from "../src/avm.js";
import { PAYMENT, positionAt, show, testnetAnswer, testnetReader } from "./avm-blocks.js";

const OTHER_H = "0xa0c80f14a0009359cbf8da5f1afde2a81952f675ed28cd570228366daa2ee954" as AvmRef["h"];
const OTHER: AvmRef = { ...PAYMENT, h: OTHER_H, position: positionAt(70043019n) };
/** A position of the walk made under that position. */
const at = (walked: bigint, more: Partial<AvmWalk> = {}): AvmWalk => ({ walked, after: 70043019n, hash: OTHER.position!.hash, ...more });
const MET = { end: 70043023n, consumer: 70043020n };
const query = (search?: AvmWalk) => ({ act: "payment", finality: "final", ...(search === undefined ? {} : { search }) }) as const;

it("a reader that serves one block a call moves the walk on to the head, then names the consumer: failed, instrument-consumed", async () => {
  const answers: unknown[] = [];
  let search: AvmWalk | undefined;
  for (let call = 0; call < 12; call++) {
    let served = false;
    const r: AvmReader = {
      ...testnetReader({ head: 70043023n }),
      block: async (round) => {
        if (served) throw new Error("rate limited");
        served = true;
        return testnetAnswer(round)!;
      },
    };
    const a = await avmStatus(OTHER, r, query(search));
    answers.push(a.state === "pending" ? [a.reason, show(a.search)] : [a.state, "reason" in a ? a.reason : undefined]);
    if (a.state === "pending") search = a.search as AvmWalk;
    else if (a.state !== "unreadable") break;
  }
  expect(answers).toEqual([
    ["search-incomplete", show(at(70043016n))],
    ["search-incomplete", show(at(70043017n))],
    ["search-incomplete", show(at(70043018n))],
    ["search-incomplete", show(at(70043019n))],
    // The id met, in round 70043020: the walk's end is this call's head.
    ["search-incomplete", show(at(70043020n, MET))],
    ["search-incomplete", show(at(70043021n, MET))],
    ["search-incomplete", show(at(70043022n, MET))],
    // The range read whole, with no read left for the consumer's block, which the next call reads.
    ["search-incomplete", show(at(70043023n, MET))],
    ["failed", "instrument-consumed"],
  ]);
});

it("a call that begins with the range read whole fails to read the carried block: unreadable by its reason, that block alone asked", async () => {
  const r = testnetReader({ head: 70043023n, blocks: { "70043020": "reject" } });
  const a = await avmStatus(OTHER, r, query(at(70043023n, MET)));
  expect(a).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  expect(r.asked).toEqual([70043020n]);
});

it("a head two rounds further at each call, a reader serving two blocks a call: the walk reads to the head of the call that met the id, then names the consumer, through that head", async () => {
  const answers: unknown[] = [];
  const asked: bigint[] = [];
  let search: AvmWalk | undefined;
  for (let call = 0; call < 12; call++) {
    let left = 2;
    const base = testnetReader({ head: 70043023n + 2n * BigInt(call) });
    const r: AvmReader = {
      ...base,
      block: async (round) => {
        if (left-- === 0) throw new Error("rate limited");
        asked.push(round);
        return base.block(round);
      },
    };
    const a = await avmStatus(OTHER, r, query(search));
    answers.push(a.state === "pending" ? [a.reason, show(a.search)] : a.state === "failed" ? [a.state, a.reason, show(a.through)] : [a.state]);
    if (a.state !== "pending") break;
    search = a.search as AvmWalk;
  }
  // The third call, its head 70043027, meets the id in round 70043020.
  const met = { end: 70043027n, consumer: 70043020n };
  expect(answers).toEqual([
    ["search-incomplete", show(at(70043017n))],
    ["search-incomplete", show(at(70043019n))],
    ["search-incomplete", show(at(70043021n, met))],
    ["search-incomplete", show(at(70043023n, met))],
    ["search-incomplete", show(at(70043025n, met))],
    ["search-incomplete", show(at(70043027n, met))],
    ["failed", "instrument-consumed", "70043027"],
  ]);
  // No block past the end is asked, whatever the head is since.
  expect(asked.filter((r) => r > 70043027n)).toEqual([]);
});
