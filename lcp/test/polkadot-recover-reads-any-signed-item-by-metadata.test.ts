// recover read a landed extrinsic's preamble by a fixed layout, a signed v4 item with `MultiAddress::Id` and a
// `MultiSignature` of at most 4,096 bytes, before its runtime's metadata: so a payment landed as a version 5 general
// transaction, or through a wrapper over 4,096 bytes, could not be recovered, though the read decodes both by the
// runtime's metadata. And it took the profile call as any suffix of the bytes after the extensions, stray bytes before
// it included. recover now decodes the landed item whole by its runtime's metadata, whatever its format and size, and
// reads the profile call as the call its proxy.proxy and multisig.as_multi_threshold_1 wrappers hold, or its own call.
//
// The items are constructed: P4, the real version 5 general transaction of Polkadot Asset Hub under statemint 2005003
// (vectors/polkadot-runtime-metadata.json), its call made the profile's; and the payer's signed v4 item
// (test/polkadot-ledger.ts) whose call is `multisig.as_multi_threshold_1` over the profile's call with 130 other
// signatories. Their records are constructed, each dispatched with `Remarked` for the remark.
import { describe, expect, it } from "vitest";
import { polkadotRecover } from "../src/polkadot.js";
import { blockHash, call, ev, H, NETWORK, NONCE, PAYEE, PAYER, readerOf, signed, type Ledger } from "./polkadot-ledger.js";
import { bytesOf, rowOf, withLength } from "./polkadot-rows.js";

const PROFILE = call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]);
const recoverAt = (raw: Uint8Array, runtime?: Ledger["runtime"]) => {
  const ledger: Ledger = {
    blocks: new Map([[100n, [{ raw, events: [ev.transferred(PAYER, PAYEE, 99_999), ev.remarked(PAYER), ev.success()] }]]]),
    finalized: 100n,
    head: 100n,
    nonce: { finalized: 0n, head: 0n },
    ...(runtime === undefined ? {} : { runtime }),
  };
  return polkadotRecover({ network: NETWORK, tx: `${blockHash(100n)}-0`, option: {} as never }, readerOf(ledger));
};

describe("recover of a landed payment its runtime's metadata decodes", () => {
  it("a version 5 general transaction: P4's preamble, its call the profile's", async () => {
    const p4 = bytesOf(rowOf("P4"));
    const raw = withLength([...p4.subarray(2, rowOf("P4").expect.call.at), ...PROFILE]);
    expect(raw[2]).toBe(0x45);
    expect(await recoverAt(raw, "statemint-2005003-v16")).toBe(H);
  });

  it("a signed v4 item over 4,096 bytes: the profile's call under multisig.as_multi_threshold_1 with 130 other signatories", async () => {
    const others = Array.from({ length: 130 }, (_, i) => new Uint8Array(32).fill(i + 1));
    const raw = signed(PAYER, NONCE, call.asMultiThreshold1(others, PROFILE));
    expect(raw.length).toBeGreaterThan(4096);
    expect(await recoverAt(raw)).toBe(H);
  });
});
