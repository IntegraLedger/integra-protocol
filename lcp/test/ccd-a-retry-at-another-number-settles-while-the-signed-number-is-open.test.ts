// The sender's retry under H at another sequence number, landed while the number the payment presented was signed at is
// still open (the profile x402-exact-ccd, rules 12 and 13; read-status rules 7 and 15). The read made its search for H
// only where its answer would be failed: with the signed number not passed and its expiry not passed, it answered
// instrument-live and located no other number, though the sender's act carrying H to the payee had landed at an
// earlier number and settled the sale. The search now runs wherever an item at another number could change the answer.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactCcd, type CcdBlockItem, type CcdReader, type CcdRef } from "../src/ccd.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-ccd.json", import.meta.url), "utf8"));
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));

type Item = {
  hash: string;
  height: string;
  nonce: string;
  sender: string;
  expiry: string;
  energy: string;
  sponsor: string;
  payload: string;
  outcome: { success: boolean; transfers: { kind: "ccd"; receiver: string; amount: string; memo: string | null }[] };
};
type Row = { case: string; position: { number: string; hash: string }; node: { final: string; slot: string; first: string; items: Item[] }; expect: unknown };
// D5's node in which the sender's number 7 passed at height 55 by a plain transfer, and its act carrying H to the payee
// at number 8 at height 70; the expected answer is the row's, settled on that act, presented no.
const ROW = (V.D5.rows as Row[]).find((r) => r.case.startsWith("a lapse whose search finds the payer's payment signed again at the next number"))!;
// The last finalized block's time before the signed expiry, 1790000060 seconds: the signed number's validity open.
const OPEN = 1790000000000n;
// The payment presented, signed at number 9, which neither the last finalized height nor the latest head has passed,
// under the row's position at issue.
const REF: CcdRef = { ...V.D5.ref, nonce: "9", position: { number: BigInt(ROW.position.number), hash: ROW.position.hash } };

/** D5's node of that row, its last finalized block at `OPEN`, recording the heights whose items it is asked for. */
function node(asked: string[]): CcdReader {
  const n = ROW.node;
  const final = BigInt(n.final);
  return {
    network: V.D5.reader.network,
    lastFinal: async () => final,
    block: async (h) => (h >= 0n && h <= final ? { slotTime: h === final ? OPEN : 0n, hash: V.D5.blocks[h.toString()] ?? "00".repeat(32) } : null),
    nextNonce: async (_account, at) => {
      const used = n.items.filter((i) => at === "best" || BigInt(i.height) <= at).map((i) => BigInt(i.nonce));
      return used.length === 0 ? BigInt(n.first) : used.reduce((a, b) => (a > b ? a : b)) + 1n;
    },
    items: async (h): Promise<CcdBlockItem[]> => {
      asked.push(h.toString());
      return n.items
        .filter((i) => BigInt(i.height) === h)
        .map((i) => ({ hash: i.hash, sender: bytes(i.sender), nonce: BigInt(i.nonce), expiry: BigInt(i.expiry), energy: BigInt(i.energy), sponsor: bytes(i.sponsor), payload: bytes(i.payload) }));
    },
    item: async (hash) => {
      const i = n.items.find((x) => x.hash === hash);
      return i === undefined
        ? null
        : {
            state: "finalized",
            success: i.outcome.success,
            sender: bytes(i.sender),
            transfers: i.outcome.transfers.map((t) => ({ ...t, receiver: bytes(t.receiver), amount: BigInt(t.amount), memo: t.memo === null ? null : bytes(t.memo) })),
          };
    },
  };
}

describe("the sender's retry under H at another number, while the signed number is open", () => {
  it("is found by the search and settles the read, presented no, never instrument-live", async () => {
    const asked: string[] = [];
    const got = await exactCcd.status(REF, node(asked), { act: "payment", finality: "finalized" });
    // The exercise: the search located the sender's number 8 and read its block.
    expect(asked).toContain("70");
    expect(plain(got)).toEqual(ROW.expect);
  });
});
