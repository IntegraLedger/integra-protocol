// A node behind the search position given: an earlier call, through a node ahead of it, located the sender's numbers to
// one this node's state at its head does not reach, as a lagging node behind a load balancer answers. The search read
// nothing and held the position given with no reason: every call through that node answered `pending`,
// `search-incomplete`, at the same position, for as long as it stayed behind, for ever where it never catches up. Under
// read-status rule 19 an answer that shows the node does not hold what the read asks ends the search, and where that is
// at the position the call began from the answer is `unreadable`, `history-gap`.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactCcd, type CcdBlockItem, type CcdReader, type CcdRef, type CcdSearch } from "../src/ccd.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-ccd.json", import.meta.url), "utf8"));
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));

type Item = { hash: string; height: string; nonce: string; sender: string; expiry: string; energy: string; sponsor: string; payload: string; outcome: { success: boolean; transfers: { kind: "ccd"; receiver: string; amount: string; memo: null }[] } };
// The vector row's node: the signed number, 7, consumed at height 55 by a plain transfer of the sender's.
const ROW = (V.D5.rows as { case: string; position: { number: string; hash: string }; node: { first: string; items: Item[] } }[]).find((r) =>
  r.case.startsWith("the signed number consumed by a plain transfer, the search reading no other number"),
)!;
/** The last finalized block's own time, past the signed expiry, at either node. */
const LATE = 1790000061000n;

/** A node whose last finalized height is `final`, holding the items at or below it, each read it is asked recorded. */
function nodeOf(final: bigint, asked: string[]): CcdReader {
  const items = ROW.node.items.filter((i) => BigInt(i.height) <= final);
  return {
    network: V.D5.reader.network,
    lastFinal: async () => final,
    block: async (h) => (h >= 0n && h <= final ? { slotTime: h === final ? LATE : 0n, hash: V.D5.blocks[h.toString()] ?? "00".repeat(32) } : null),
    nextNonce: async (_account, at) => {
      asked.push(`number ${at}`);
      if (at !== "best" && at > final) return null;
      const used = items.filter((i) => at === "best" || BigInt(i.height) <= at).map((i) => BigInt(i.nonce));
      return used.length === 0 ? BigInt(ROW.node.first) : used.reduce((a, b) => (a > b ? a : b)) + 1n;
    },
    items: async (h): Promise<CcdBlockItem[]> => {
      asked.push(`items ${h}`);
      return items
        .filter((i) => BigInt(i.height) === h)
        .map((i) => ({ hash: i.hash, sender: bytes(i.sender), nonce: BigInt(i.nonce), expiry: BigInt(i.expiry), energy: BigInt(i.energy), sponsor: bytes(i.sponsor), payload: bytes(i.payload) }));
    },
    item: async (hash) => {
      const i = items.find((x) => x.hash === hash);
      return i === undefined
        ? null
        : { state: "finalized", success: i.outcome.success, sender: bytes(i.sender), transfers: i.outcome.transfers.map((t) => ({ ...t, receiver: bytes(t.receiver), amount: BigInt(t.amount) })) };
    },
  };
}

describe("a node behind the search position given", () => {
  it("answers unreadable, history-gap, at the call that begins at a position its state does not reach", async () => {
    // The row's position at issue, which the reference states.
    const ref: CcdRef = { ...V.D5.ref, position: { number: BigInt(ROW.position.number), hash: ROW.position.hash } };
    const query = { act: "payment" as const, finality: "finalized" as const };
    // Through the node ahead, at height 100, the search reads to the number after the sender's last, 8.
    const ahead: string[] = [];
    const a = await exactCcd.status(ref, nodeOf(100n, ahead), query);
    expect(ahead).toContain("items 55");
    expect(a).toMatchObject({ state: "pending", search: { next: 8n } });
    if (a.state !== "pending" || a.search === undefined) throw new Error("no search position");
    // Through a node behind it, at height 52, which has not reached the block at 55: its head names 7 the next number.
    const behind: string[] = [];
    const b = await exactCcd.status(ref, nodeOf(52n, behind), { ...query, search: a.search as CcdSearch });
    expect(behind).toContain("number best");
    expect(b).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
