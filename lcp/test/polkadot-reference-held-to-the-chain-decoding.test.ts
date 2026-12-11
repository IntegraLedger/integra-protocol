// The reference reads the signer, era and nonce from the presented bytes with no metadata, as the first explicit bytes
// after the signature. The read held them only to the presented extrinsic as the runtime of the finalized block decodes
// it, and only where that runtime decodes it; where it does not, as for an extrinsic laid out for a runtime with one
// more explicit byte before `CheckMortality`, the reference's misread nonce was free to name the instrument's consumer,
// and a payer's earlier item at that nonce before the position given was answered `failed`, `before-position`. The
// reference is now held to the chain's own decoding of the presented bytes, a landed copy of them as its block's runtime
// decodes it, or the presented extrinsic as the runtime after the finalized block decodes it: a decoding that differs is
// `unparseable`, and while none confirms it, no answer rests on its nonce or era, and no consumer it names is one.
//
// The ledgers are constructed (test/polkadot-ledger.ts). The presented extrinsic is the U1 review's: the payer's
// profile payment laid out with one explicit byte, 0x00, before its era (32, 0) and its nonce 5, which the reference
// reads as an immortal era and nonce 1. The runtime with that byte is constructed: Polkadot Asset Hub's statemint
// 2007000 (vectors/polkadot-runtime-metadata.json) with the type of `CheckNonZeroSender`, which has no explicit byte,
// made `u8`, under a code hash of its own.
import { describe, expect, it } from "vitest";
import { compactAt, eraAt } from "../src/internal/polkadot-metadata.js";
import { polkadotStatus, splitSigned } from "../src/polkadot.js";
import { blockHash, call, compact, ev, H, hex, issuedAt, NETWORK, NONCE, PAYEE, PAYEE_SS58, PAYER, plain, readerOf, signed, type HeldRuntime, type Ledger } from "./polkadot-ledger.js";
import { metadataOf, runtimeAnswer } from "./polkadot-metadata-store.js";

const PROFILE = call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]);
const BODY = [0x84, 0x00, ...PAYER, 0x00, ...new Uint8Array(64), 0x00, 0x04, 0x00, ...compact(NONCE), 0x00, 0x00, 0x00, ...PROFILE];
const PRESENTED = Uint8Array.from([...compact(BODY.length), ...BODY]);
/** The reference `reference` writes of the presented extrinsic, with H. */
const REF = { network: NETWORK, payee: PAYEE_SS58, signer: hex(PAYER), nonce: "1", era: "immortal" as const, extrinsic: hex(PRESENTED), h: H };

/** statemint 2007000 with `CheckNonZeroSender`'s type made `u8`: one explicit byte before the era. */
function oneByteMore(): HeldRuntime {
  const b = metadataOf("statemint-2007000-v16");
  const name = [18 << 2, ...new TextEncoder().encode("CheckNonZeroSender")];
  let at = -1;
  outer: for (let i = b.length - name.length; i >= 0; i--) {
    for (let j = 0; j < name.length; j++) if (b[i + j] !== name[j]) continue outer;
    at = i + name.length;
    break;
  }
  // The extension list's entry, the last place the name is written: its type, 496 as a two-byte compact, made 3, u8.
  expect([b[at], b[at + 1]]).toEqual([0xc1, 0x07]);
  const edited = Uint8Array.from([...b.subarray(0, at), 3 << 2, ...b.subarray(at + 2)]);
  return { runtime: { ...runtimeAnswer("statemint-2007000-v16"), codeHash: `0x${"0b".repeat(32)}` }, metadata: hex(edited) };
}

describe("the reference, read with no metadata, held to the chain's own decoding of the presented bytes", () => {
  it("reads the presented extrinsic's era and nonce as an immortal era and nonce 1", () => {
    const split = splitSigned(PRESENTED) as { end: number };
    const era = eraAt(PRESENTED, split.end)!;
    expect([era.era, compactAt(PRESENTED, era.next, 8)!.value]).toEqual(["immortal", 1n]);
  });

  it("unconfirmed, the runtime after the finalized block not decoding the presented extrinsic: the payer's item at nonce 1 before the position, named by the hint, answers no failed", async () => {
    const ledger: Ledger = {
      blocks: new Map([[100n, [{ raw: signed(PAYER, 1, call.remark()), events: [ev.success()] }]]]),
      finalized: 101n,
      head: 101n,
      nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) },
    };
    const T = `${blockHash(100n)}-0`;
    const answer = plain(await polkadotStatus({ ...REF, position: issuedAt(100n), transaction: T }, readerOf(ledger), { act: "payment", finality: "finalized" }));
    expect(answer).toEqual({ state: "pending", reason: "search-incomplete", search: { next: "102", instrument: `${blockHash(100n)}-0` }, rangeLeft: false, foreign: [] });
  });

  it("refuted: its landed copy, which the runtime that executed its block decodes with nonce 5 and era (32, 0), makes the reference unparseable", async () => {
    // States up to block 99 hold the runtime with the byte; from block 100 statemint 2007000, under which the presented
    // extrinsic does not decode. Block 100, executed by the former, holds the presented extrinsic, landed and paid.
    const ledger: Ledger = {
      blocks: new Map([[100n, [{ raw: PRESENTED, events: [ev.transferred(PAYER, PAYEE, 99_999), ev.remarked(PAYER), ev.success()] }]]]),
      finalized: 101n,
      head: 101n,
      nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) },
      runtimes: [
        [0n, oneByteMore()],
        [100n, "statemint-2007000-v16"],
      ],
    };
    const answer = plain(await polkadotStatus({ ...REF, position: issuedAt(99n) }, readerOf(ledger), { act: "payment", finality: "finalized" }));
    expect(answer).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});
