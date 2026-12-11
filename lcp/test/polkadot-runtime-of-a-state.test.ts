// A block is executed by the runtime its parent's state holds, and a block's own state holds the runtime that executes
// the blocks after it, an upgrade the block enacted included. The read named the runtime of the latest or finalized
// block, for building the profile's call and for holding the reference and the era's longest life, by the runtime that
// executed that block, one block behind at an upgrade; and it named each block of its search by its height to each read
// of it, so that a reorganisation between two reads could pair one block's items with another's runtime. The reader now
// names the runtime after a block (`{ after: block }`), which `polkadotRuntime` and the read of the finalized block take;
// and the search resolves each height to a block hash once and reads that block by it.
//
// The ledgers are constructed (test/polkadot-ledger.ts), their runtimes the store's real ones (vectors/
// polkadot-runtime-metadata.json): Westend Asset Hub's upgrade from westmint 1026002 to 1026003, whose first state is
// block 20,354,743's (memo §4.1), here at block 100; and Polkadot Asset Hub's from statemint 1002004 to 1002005, whose
// first state is block 6,593,078's, with the real items B1 and B2 either side of it, and the reader conformance fixture's
// own blocks and hashes.
import { describe, expect, it } from "vitest";
import { polkadotRuntime, polkadotStatus, type PolkadotLanded } from "../src/polkadot.js";
import { call, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";
import { metadataHex } from "./polkadot-metadata-store.js";
import { bytesOf, rowOf, WESTEND } from "./polkadot-rows.js";
import { CONFORMANCE, CONFORMING, conformanceOf } from "./polkadot-conformance.js";

const PROFILE = call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]);
const fromHex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h.slice(2), "hex"));

describe("the runtime after a block, read in that block's own state", () => {
  it("polkadotRuntime names the runtime the block's own state holds: at the upgrade's first state, the new one", async () => {
    const ledger: Ledger = {
      blocks: new Map(),
      finalized: 100n,
      head: 100n,
      nonce: { finalized: 0n, head: 0n },
      network: WESTEND,
      runtimes: [
        [0n, "westmint-1026002-v16"],
        [100n, "westmint-1026003-v16"],
      ],
    };
    const asked: Asked = [];
    const runtime = await polkadotRuntime(readerOf(ledger, asked), 100n);
    expect(runtime).toMatchObject({ network: WESTEND, specName: "westmint", specVersion: 1_026_003 });
    expect(asked).toEqual(["runtime after #100", "metadata after #100"]);
  });

  it("the read holds the reference, and takes the era's longest life, by the runtime after the finalized block, its height resolved once", async () => {
    // The lapse is asked: validation answered valid at 50, the nonce not consumed, finalized past the era's birth.
    const ledger: Ledger = { blocks: new Map(), finalized: 110n, head: 110n, nonce: { finalized: BigInt(NONCE), head: BigInt(NONCE) }, valid: 50n };
    const asked: Asked = [];
    const presented = signed(PAYER, NONCE, PROFILE);
    const answer = plain(await polkadotStatus({ ...refOf(presented, 108n), era: { period: 4, phase: 0 } }, readerOf(ledger, asked), { act: "payment", finality: "finalized" }));
    expect(answer).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { next: "111", validated: "50" }, foreign: [] });
    expect(asked.filter((a) => /^(hash|runtime|metadata)/.test(a))).toEqual(["hash 108", "hash 109", "hash 110", "runtime after 110", "metadata after 110"]);
  });

  it("the search reads each block by the hash its height resolves to, once", async () => {
    const ledger: Ledger = { blocks: new Map([[101n, [{ raw: signed(PAYER, NONCE + 1, call.remark()), events: [ev.success()] }]]]), finalized: 102n, head: 102n, nonce: { finalized: BigInt(NONCE), head: BigInt(NONCE) } };
    const asked: Asked = [];
    await polkadotStatus(refOf(signed(PAYER, NONCE, PROFILE), 100n), readerOf(ledger, asked), { act: "payment", finality: "finalized" });
    expect(asked).toEqual(["hash 100", "hash 101", "raw 101", "runtime 101", "metadata 101", "hash 102", "raw 102"]);
  });
});

describe("each block decoded by the runtime its parent's state holds, across a real upgrade", () => {
  // States below block 100 hold statemint 1002004, and from block 100 statemint 1002005: block 100 is executed by
  // 1002004 and holds B1, block 101 by 1002005 and holds B2, each the real item of that runtime.
  const ledgerOf = (signer: Uint8Array): { ref: PolkadotLanded; ledger: Ledger } => ({
    ref: { ...refOf(signed(signer, 0, PROFILE), 99n), signer: `0x${Buffer.from(signer).toString("hex")}`, nonce: "0" },
    ledger: {
      blocks: new Map([
        [100n, [{ raw: bytesOf(rowOf("B1")), events: [ev.success()] }]],
        [101n, [{ raw: bytesOf(rowOf("B2")), events: [ev.success()] }]],
      ]),
      finalized: 101n,
      head: 101n,
      nonce: { finalized: 0n, head: 0n },
      runtimes: [
        [0n, "statemint-1002004-v14"],
        [100n, "statemint-1002005-v14"],
      ],
    },
  });

  it("B1's signer's search decodes B1 by 1002004, and B2's signer's B2 by 1002005: nothing the search could not decode", async () => {
    for (const id of ["B1", "B2"] as const) {
      const { ref, ledger } = ledgerOf(fromHex(rowOf(id).expect.signer!));
      const asked: Asked = [];
      const answer = plain(await polkadotStatus(ref, readerOf(ledger, asked), { act: "payment", finality: "finalized" }));
      expect(answer, id).toEqual({ state: "pending", reason: "instrument-live", search: { next: "102" }, rangeLeft: false, foreign: [] });
      expect(asked, id).toContain(id === "B1" ? "runtime 100" : "runtime 101");
    }
  });

  it("the ledger's reader names, for the conformance fixture's own blocks, the runtime and metadata it requires", async () => {
    const [first, second] = CONFORMANCE;
    const ledger: Ledger = {
      blocks: new Map(),
      finalized: BigInt(second!.block.height),
      head: BigInt(second!.block.height),
      nonce: { finalized: 0n, head: 0n },
      hashes: new Map([
        [BigInt(first!.parent.height), first!.parent.hash],
        [BigInt(first!.block.height), first!.block.hash],
        [BigInt(second!.block.height), second!.block.hash],
      ]),
      runtimes: [
        [BigInt(first!.parent.height), { runtime: first!.runtime, metadata: metadataHex(first!.metadata) }],
        [BigInt(second!.parent.height), { runtime: second!.runtime, metadata: metadataHex(second!.metadata) }],
      ],
    };
    expect(await conformanceOf(readerOf(ledger))).toEqual(CONFORMING);
  });
});
