// An item's call begins where its transaction extensions end, as the runtime that executed its block decodes them
// (the profile, rule 8): the era, the compact nonce, `ChargeAssetTxPayment`'s compact tip and `Option<Location>` fee
// asset, and `CheckMetadataHash`'s mode. The read took as the call the longest suffix of the extrinsic it decodes
// whole, so a call holding a call it does not decode, ending with the remark, was read as the remark alone, and the
// act it is, which can name the payee by a transfer of zero, was read as naming no account. Decoded at its start, such
// a call is one the read does not decode: the payer's act holding the remark is an item the search could not decode
// (read-status rule 19). A block whose runtime's metadata is of a version lcp does not decode has its items decoded by
// no layout, and is so named too: never a wrong decode.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { polkadotStatus } from "../src/polkadot.js";
import { ASSET, blockHash, call, compact, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";
import { metadataOf } from "./polkadot-metadata-store.js";
import { eraAt } from "../src/internal/polkadot-metadata.js";

const V1 = JSON.parse(readFileSync(new URL("../vectors/x402-exact-polkadot-lcp-assets-remark.json", import.meta.url), "utf8")).V1;
const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
const CONSUMED = { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) };
/** V1's era, as its bytes sign it. */
const V1_ERA = (() => {
  const v1 = Buffer.from((V1.extrinsic as string).slice(2), "hex");
  const e = eraAt(v1, 2 + 1 + 33 + 65);
  if (e === null) throw new Error("V1 has no era");
  return e.era;
})();

/**
 * `foreignAssets.transfer_keep_alive` (pallet 53, call 9) of zero to the payee, of the asset at the XCM v5 `Location`
 * `{ parents: 1, interior: X1(Parachain(2004)) }`: a call the read does not decode, whose transfer of zero emits no
 * event and names the payee (polkadot-fellows/runtimes v2.7.1, asset-hub-polkadot `construct_runtime`: ForeignAssets
 * 53; polkadot-sdk at 23b84ba4, pallet_assets `transfer_keep_alive`, call index 9).
 */
const FOREIGN_ZERO = [53, 9, 0x01, 0x01, 0x00, ...compact(2004), 0x00, ...PAYEE, ...compact(0)];

describe("the payer's act whose call holds a call the read does not decode, ending with the remark", () => {
  it("is an item the search could not decode, never the remark alone naming no account", async () => {
    const raw = signed(PAYER, NONCE, call.batchAll([FOREIGN_ZERO, call.remarkWithEvent()]));
    const events = [ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), ev.batchCompleted(), ev.success()];
    const ledger: Ledger = { blocks: new Map([[100n, [{ raw, events }]]]), finalized: 100n, head: 100n, nonce: CONSUMED };
    const asked: Asked = [];
    const answer = await polkadotStatus(refOf(PRESENTED, 99n), readerOf(ledger, asked), { act: "payment", finality: "finalized" });
    // The search read the record of the payer's extrinsic at the signed nonce, which holds the remark.
    expect(asked).toContain("extrinsic 100 0");
    // Its zero transfer, which emits no event, is in a call the read does not decode, and no event names the payee: it
    // holds every answer of absence (read-status rule 19), the nonce read consumed and its consumer unread.
    expect(plain(answer)).toEqual({ state: "pending", reason: "search-incomplete", search: { next: "101", undecoded: [`${blockHash(100n)}-0`] }, rangeLeft: false, undecoded: [`${blockHash(100n)}-0`], foreign: [] });
  });
});

describe("an extrinsic whose extensions name a fee asset, as V1's real extrinsic does", () => {
  it("has its call begin after the fee asset's Location: the payer's act paying zero settles, naming it", async () => {
    // V1's bytes up to its call: its preamble and extensions, read live, whose `ChargeAssetTxPayment` names the fee asset
    // `Some(Location { parents: 0, interior: X2(PalletInstance(50), GeneralIndex(1337)) })`; V1's signer as the payer,
    // at its nonce, 0. Its call here is the payer's batch paying the payee zero with the remark.
    const v1 = Buffer.from((V1.extrinsic as string).slice(2), "hex");
    const body = v1.subarray(2, v1.length - 43);
    // The tip 0, the fee asset Some(Location { parents: 0, X2(PalletInstance(50), GeneralIndex(1337)) }), the mode 0.
    expect(body.subarray(body.length - 10).toString("hex")).toBe("00010002043205e51400");
    const signer = Uint8Array.from(Buffer.from((V1.expectSigner as string).slice(2), "hex"));
    const callBytes = call.batchAll([call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()]);
    const inner = [...body, ...callBytes];
    const raw = Uint8Array.from([...compact(inner.length), ...inner]);
    const events = [ev.itemCompleted(), ev.remarked(signer), ev.itemCompleted(), ev.batchCompleted(), ev.success()];
    const ledger: Ledger = { blocks: new Map([[100n, [{ raw, events }]]]), finalized: 100n, head: 100n, nonce: { finalized: 1n, head: 1n } };
    // The reference is the one this extrinsic gives: its signer, its era and its nonce, 0.
    const ref = { ...refOf(raw, 99n), signer: `0x${Buffer.from(signer).toString("hex")}` as const, nonce: "0", era: V1_ERA };
    const asked: Asked = [];
    const answer = await polkadotStatus(ref, readerOf(ledger, asked), { act: "payment", finality: "finalized" });
    expect(asked).toContain("runtime 100");
    const transaction = `${blockHash(100n)}-0`;
    expect(plain(answer)).toEqual({
      state: "settled",
      transaction,
      position: "100",
      finality: "finalized",
      moved: [{ asset: `assets:${ASSET}`, amount: "0", to: `0x${Buffer.from(PAYEE).toString("hex")}`, transaction, place: "call 0" }],
      signer: ref.signer,
      presented: "yes",
      foreign: [],
    });
  });
});

describe("a block executed by a runtime whose metadata lcp does not decode", () => {
  it("has its items decoded by no layout: the payer's act paying zero is an item the search could not decode", async () => {
    // Constructed: statemint 2007000's real metadata with its version byte 16 made 13, as westmint's #300,000 serves V13.
    const v13 = metadataOf("statemint-2007000-v16");
    v13[4] = 13;
    const raw = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()]));
    const events = [ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), ev.batchCompleted(), ev.success()];
    const ledger: Ledger = {
      blocks: new Map([[100n, [{ raw, events }]]]),
      finalized: 100n,
      head: 100n,
      nonce: CONSUMED,
      metadata: `0x${Buffer.from(v13).toString("hex")}`,
    };
    const asked: Asked = [];
    const answer = await polkadotStatus(refOf(PRESENTED, 99n), readerOf(ledger, asked), { act: "payment", finality: "finalized" });
    expect(plain(answer)).toEqual({ state: "pending", reason: "search-incomplete", search: { next: "101", undecoded: [`${blockHash(100n)}-0`] }, rangeLeft: false, undecoded: [`${blockHash(100n)}-0`], foreign: [] });
    // The runtime of the block and its metadata were read, and the metadata is of a version lcp does not decode.
    expect(asked).toEqual(expect.arrayContaining(["runtime 100", "metadata 100"]));
  });

  it("is decoded where the runtime is one the read knows: the same act settles, naming its transfer of zero", async () => {
    const raw = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()]));
    const events = [ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), ev.batchCompleted(), ev.success()];
    const ledger: Ledger = { blocks: new Map([[100n, [{ raw, events }]]]), finalized: 100n, head: 100n, nonce: CONSUMED };
    const asked: Asked = [];
    const answer = await polkadotStatus(refOf(PRESENTED, 99n), readerOf(ledger, asked), { act: "payment", finality: "finalized" });
    expect(asked).toContain("runtime 100");
    const transaction = `${blockHash(100n)}-0`;
    expect(plain(answer)).toEqual({
      state: "settled",
      transaction,
      position: "100",
      finality: "finalized",
      moved: [{ asset: `assets:${ASSET}`, amount: "0", to: `0x${Buffer.from(PAYEE).toString("hex")}`, transaction, place: "call 0" }],
      signer: `0x${Buffer.from(PAYER).toString("hex")}`,
      presented: "no",
      foreign: [],
    });
  });
});
