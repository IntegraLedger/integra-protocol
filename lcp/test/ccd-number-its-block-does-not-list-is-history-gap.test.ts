// A finalized block the bisection located, by the node's own state, as the one at which the sender's next number passed
// a number, and that lists no item of the sender's at that number. The scheduler moves an account's next number only by
// committing the sender's transaction at it to a block (concordium-node `concordium-consensus/src/Concordium/Scheduler.hs`
// at 57ab504c, L202-206 and L320-325), so the node does not hold an item its own state names, and no later call reads it
// otherwise. The search stopped there with no reason and held its position at that number: every call that began there
// answered `pending`, `search-incomplete`, at the same position, for ever. Under read-status rule 19 the call that moves
// the search on answers `pending` at the position of the read that ended it, and the call that begins at it answers
// `unreadable`, `history-gap`.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactCcd, type CcdBlockItem, type CcdReader, type CcdRef, type CcdSearch } from "../src/ccd.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-ccd.json", import.meta.url), "utf8"));
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));

type Item = { hash: string; height: string; nonce: string; sender: string; expiry: string; energy: string; sponsor: string; payload: string; outcome?: { success: boolean; transfers: { kind: "ccd"; receiver: string; amount: string; memo: null }[] }; hidden?: true };
// The vector row's node: the signed number, 7, consumed at height 55 by a plain transfer, and the sender's number 8
// passed at height 70, whose block lists no item of the sender's at it.
const ROW = (V.D5.rows as { case: string; position: { number: string; hash: string }; node: { final: string; slot: string; first: string; items: Item[] } }[]).find((r) =>
  r.case.startsWith("a number whose block, located by the bisection, lists no item of the sender's at it"),
)!;

/** The node of the row, each block's items it is asked for counted by height. */
function nodeOf(asked: Map<string, number>): CcdReader {
  const n = ROW.node;
  const final = BigInt(n.final);
  return {
    network: V.D5.reader.network,
    lastFinal: async () => final,
    block: async (h) => (h >= 0n && h <= final ? { slotTime: h === final ? BigInt(n.slot) : 0n, hash: V.D5.blocks[h.toString()] ?? "00".repeat(32) } : null),
    nextNonce: async (_account, at) => {
      const used = n.items.filter((i) => at === "best" || BigInt(i.height) <= at).map((i) => BigInt(i.nonce));
      return used.length === 0 ? BigInt(n.first) : used.reduce((a, b) => (a > b ? a : b)) + 1n;
    },
    items: async (h): Promise<CcdBlockItem[]> => {
      asked.set(h.toString(), (asked.get(h.toString()) ?? 0) + 1);
      return n.items
        .filter((i) => BigInt(i.height) === h && i.hidden !== true)
        .map((i) => ({ hash: i.hash, sender: bytes(i.sender), nonce: BigInt(i.nonce), expiry: BigInt(i.expiry), energy: BigInt(i.energy), sponsor: bytes(i.sponsor), payload: bytes(i.payload) }));
    },
    item: async (hash) => {
      const i = n.items.find((x) => x.hash === hash && x.outcome !== undefined);
      return i === undefined
        ? null
        : { state: "finalized", success: i.outcome!.success, sender: bytes(i.sender), transfers: i.outcome!.transfers.map((t) => ({ ...t, receiver: bytes(t.receiver), amount: BigInt(t.amount) })) };
    },
  };
}

describe("a number whose block does not list the sender's item the node's state names", () => {
  it("moves the search on where it can, and the call that begins at that number answers unreadable, history-gap", async () => {
    // The row's position at issue, which the reference states.
    const ref: CcdRef = { ...V.D5.ref, position: { number: BigInt(ROW.position.number), hash: ROW.position.hash } };
    const query = { act: "payment" as const, finality: "finalized" as const };
    const first = new Map<string, number>();
    const a = await exactCcd.status(ref, nodeOf(first), query);
    // The first call read the signed number's block and moved past it to number 8, whose block it was asked for.
    expect(first.get("55")).toBeGreaterThan(0);
    expect(first.get("70")).toBe(1);
    expect(a).toMatchObject({ state: "pending", reason: "search-incomplete" });
    if (a.state !== "pending" || a.search === undefined) throw new Error("no search position");
    expect(a.search.next).toBe(8n);
    const next = new Map<string, number>();
    const b = await exactCcd.status(ref, nodeOf(next), { ...query, search: a.search as CcdSearch });
    // The call that begins at number 8 asked for its block again, and found the same.
    expect(next.get("70")).toBe(1);
    expect(b).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
