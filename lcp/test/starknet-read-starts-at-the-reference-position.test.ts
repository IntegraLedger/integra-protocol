// read-status rule 4 and x402-exact-starknet.md, rule 15: the event search of a Starknet payment starts from the
// position at issue its reference states, which `reference` takes from the option the payment answers, as the seller
// issued it. `status` took its start from the query's `after`, which its caller chose apart from the offer: a caller
// could start the search past the act, or start one the offer never stated. The query takes no position now, and an
// `after` a caller still writes into it at run time is not read: the read follows the reference.
//
// The node is constructed: the newest ACCEPTED_ON_L1 block 1000 and the newest block 1010, the payer's nonce read
// consumed at both, so the read searches the asset's Transfer events for the transaction that consumed it, and every
// page it asks is empty. The reference is x402-exact-starknet.json's S5.ref. Each case asserts the block each page of
// the event search was asked from.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactStarknet, type StarknetReader } from "../src/starknet.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-starknet.json", import.meta.url), "utf8"));
const { position: _stated, ...UNSTATED } = V.S5.ref as Record<string, unknown>;
/** The block_hash of block 800: Starknet Sepolia's own (the vector file's S5.blocks). */
const HASH: string = V.S5.blocks["800"];

/** The node: blocks 1000 and 1010, the nonce consumed at both, every page of events empty; `from` records each page's start. */
function node(): StarknetReader & { from: bigint[] } {
  const from: bigint[] = [];
  return {
    network: UNSTATED["network"] as StarknetReader["network"],
    from,
    async receipt() {
      return null;
    },
    async trace() {
      return null;
    },
    async head(mark) {
      return { number: mark === "ACCEPTED_ON_L1" ? 1000n : 1010n, timestamp: 0n };
    },
    async nonceValid() {
      return false;
    },
    async classHash() {
      return "0xc1a55";
    },
    async blockHash(block) {
      return V.S5.blocks[block.toString()] ?? null;
    },
    async events(q) {
      from.push(q.from);
      return { events: [], continuation: null };
    },
  } as StarknetReader & { from: bigint[] };
}

describe("a Starknet read whose query carries an after at run time", () => {
  it("the reference states block 800 and the query after 900: the event search reads from block 800", async () => {
    const n = node();
    const ref = { ...UNSTATED, position: { number: 800n, hash: HASH } };
    const a = await exactStarknet.status(ref as never, n, { act: "payment", finality: "ACCEPTED_ON_L1", after: 900n } as never);
    expect(n.from).toEqual([800n]);
    expect(a.state).toBe("pending");
  });

  it("the reference states no position and the query after 800: the event search reads from block 0", async () => {
    const n = node();
    const a = await exactStarknet.status(UNSTATED as never, n, { act: "payment", finality: "ACCEPTED_ON_L1", after: 800n } as never);
    expect(n.from).toEqual([0n]);
    expect(a.state).toBe("pending");
  });
});
