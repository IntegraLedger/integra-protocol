// x402/exact/algorand: the walk's position carries `consumer`, the round of the block in which it met the presented id
// as a transaction that is not the act asked about, and a later call reads that block again to name it. The reference
// is OBNAVMFO…'s with H changed in one byte, so that the id landed in round 70043020 carrying another H; the position
// given is 70043019 and algod's head 70043023, over the recorded blocks.
//
// Before, every call read the carried block first. A reader that serves one block a call, as a rate limit makes it,
// spent that block on the carried round once the position carried it, and refused the walk's next: every call from
// then on answered `unreadable`, `transport`, and the read never reached `failed`, `instrument-consumed`. The walk now
// reads the carried block only in a call that begins with the range read whole (read-status rule 19: a node that serves
// fewer reads a call than the search needs still moves the search on; and a carried read that fails ends the search where
// the call began, since the next call would make the same read).
import { expect, it } from "vitest";
import { avmStatus, type AvmReader, type AvmRef, type AvmWalk } from "../src/avm.js";
import { PAYMENT, show, testnetAnswer, testnetReader } from "./avm-blocks.js";

const OTHER_H = "0xa0c80f14a0009359cbf8da5f1afde2a81952f675ed28cd570228366daa2ee954" as AvmRef["h"];
const query = (search?: AvmWalk) => ({ act: "payment", finality: "final", after: 70043019n, ...(search === undefined ? {} : { search }) }) as const;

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
    const a = await avmStatus({ ...PAYMENT, h: OTHER_H }, r, query(search));
    answers.push(a.state === "pending" ? [a.reason, show(a.search)] : [a.state, "reason" in a ? a.reason : undefined]);
    if (a.state === "pending") search = a.search as AvmWalk;
    else if (a.state !== "unreadable") break;
  }
  expect(answers).toEqual([
    ["search-incomplete", { walked: "70043016", after: "70043019" }],
    ["search-incomplete", { walked: "70043017", after: "70043019" }],
    ["search-incomplete", { walked: "70043018", after: "70043019" }],
    ["search-incomplete", { walked: "70043019", after: "70043019" }],
    ["search-incomplete", { walked: "70043020", after: "70043019", consumer: "70043020" }],
    ["search-incomplete", { walked: "70043021", after: "70043019", consumer: "70043020" }],
    ["search-incomplete", { walked: "70043022", after: "70043019", consumer: "70043020" }],
    // The range read whole in this call, which began short of it: the consumer is not read, and names no transaction.
    ["search-incomplete", { walked: "70043023", after: "70043019", consumer: "70043020" }],
    // A call that begins with the range read whole spends its one block on the carried round.
    ["failed", "instrument-consumed"],
  ]);
});

it("a call that begins with the range read whole and fails to read the carried block: unreadable by its reason, that block alone asked", async () => {
  const r = testnetReader({ head: 70043023n, blocks: { "70043020": "reject" } });
  const a = await avmStatus({ ...PAYMENT, h: OTHER_H }, r, query({ walked: 70043023n, after: 70043019n, consumer: 70043020n }));
  expect(a).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  expect(r.asked).toEqual([70043020n]);
});
