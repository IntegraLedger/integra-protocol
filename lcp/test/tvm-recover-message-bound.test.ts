// recover reads the inbound body of the payer's Jetton wallet's transaction: the Jetton transfer the W5 wallet sent, a
// message TON carries up to its own bound, ConfigParam 43's max_msg_cells, 8,192 cells below the body's root, and
// max_msg_bits (ton-blockchain/ton, crypto/block/transaction.cpp, Transaction::try_action_send_msg: "the root cell
// itself is not counted"), with no depth bound but a cell's own, 1,024 (CellTraits::max_depth). A transfer the payer
// signs may carry a custom payload, which the standard Jetton wallet takes and passes over, so a transfer carrying H in
// its forward payload can be far larger than 8 KiB, 512 cells or depth 32, the bounds lcp sets on a payment presented;
// the status read takes such a transfer (profile x402-exact-tvm, rule 6), and recover must read H back from it.
import { beginCell, Cell } from "@ton/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { toLcpString, type AtrHash } from "../src/core.js";
import { exactTvm, MAX_TVM_BOC_BYTES, MAX_TVM_CELLS, MAX_TVM_DEPTH, type TvmReader } from "../src/tvm.js";
import type { PaymentRequirements } from "../src/x402.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-tvm.json", import.meta.url), "utf8"));
const H: AtrHash = V.fixed.H;
const O: PaymentRequirements = V.fixed.O;
const NETWORK = V.V4.ref.network;

/** TEP-74's text comment holding H's LCP string. */
const comment = beginCell().storeUint(0, 32).storeBuffer(Buffer.from(toLcpString(H))).endCell();

/** A chain of `n` cells, each holding 160 bits of its own: a custom payload far over the bounds on a payment presented. */
function chainOf(n: number): Cell {
  let c = beginCell().storeUint(0, 32).endCell();
  for (let i = 1; i < n; i++) c = beginCell().storeUint(i, 32).storeBuffer(Buffer.alloc(16, i & 255)).storeRef(c).endCell();
  return c;
}

/** A TEP-74 `transfer` carrying H in its forward payload, as a reference, with `custom` as its custom payload. */
function transferWith(custom: Cell): Cell {
  return beginCell()
    .storeUint(0x0f8a7ea5, 32)
    .storeUint(7, 64)
    .storeCoins(10_000n)
    .storeUint(4, 3) // addr_std, no anycast
    .storeInt(0, 8)
    .storeBuffer(Buffer.alloc(32, 0x33))
    .storeUint(0, 2) // addr_none: no response destination
    .storeMaybeRef(custom)
    .storeCoins(0n)
    .storeBit(1)
    .storeRef(comment)
    .endCell();
}

function distinct(root: Cell): number {
  const seen = new Set<string>();
  const stack = [root];
  while (stack.length > 0) {
    const c = stack.pop()!;
    const k = c.hash().toString("hex");
    if (seen.has(k)) continue;
    seen.add(k);
    stack.push(...c.refs);
  }
  return seen.size;
}

describe("recover reads a Jetton transfer as large as a message TON carries", () => {
  it("reads H from a transfer past 8 KiB, 512 cells and depth 32, within TON's own bound on a message", async () => {
    const body = transferWith(chainOf(600));
    const bytes = Uint8Array.from(body.toBoc({ idx: false, crc32: true }));
    // Over each bound lcp sets on a payment presented, and within TON's: 8,192 cells below the root, 2^21 bits.
    expect(bytes.length).toBeGreaterThan(MAX_TVM_BOC_BYTES);
    expect(distinct(body)).toBeGreaterThan(MAX_TVM_CELLS);
    expect(body.depth()).toBeGreaterThan(MAX_TVM_DEPTH);
    expect(distinct(body) - 1).toBeLessThanOrEqual(8192);
    expect(body.depth()).toBeLessThanOrEqual(1024);
    const asked: string[] = [];
    const none = async (): Promise<never> => {
      throw new Error("not read by recover");
    };
    const reader = {
      network: NETWORK,
      byHash: async (h: string) => {
        asked.push(h);
        return { hash: h, account: V.fixed.jettonWallet, aborted: false, finality: 2, outMsgs: [], inBody: bytes };
      },
      byInBody: none,
      byInMessage: none,
      headUtime: none,
      indexed: none,
      walletState: none,
      transactions: none,
      jettonMaster: none,
      jettonWallet: none,
    } as unknown as TvmReader;
    expect(await exactTvm.recover({ network: NETWORK, tx: "taken", option: O }, reader)).toBe(H);
    expect(asked).toEqual(["taken"]);
  });
});
