// A transfer's destination, or a `proxy.proxy`'s `real`, other than `MultiAddress::Id` (the profile, rule 8; memo D9).
// The runtime resolves an address by its `Lookup`, which its metadata does not give: Polkadot Asset Hub's is
// `AccountIdLookup<AccountId, ()>`, which resolves `Id` alone, but no runtime's metadata says so. The read assumed it of
// every runtime it decoded, reading such a call as failing, `CannotLookup`, and a transfer of zero beside it as run. It
// reads such an address as unread instead: the call holding it is not decoded, so the payer's act holding the remark,
// whose events name no transfer to the payee, is an item the search could not decode, holding every answer of absence
// (read-status rule 19), never read as an act that did not transfer.
import { describe, expect, it } from "vitest";
import { polkadotStatus } from "../src/polkadot.js";
import { ASSET, blockHash, call, compact, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Item, type Ledger } from "./polkadot-ledger.js";

const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
const CONSUMED = { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) };
const UNREAD = { state: "pending", reason: "search-incomplete", search: { next: "101", undecoded: [`${blockHash(100n)}-0`] }, rangeLeft: false, undecoded: [`${blockHash(100n)}-0`], foreign: [] };

/** `assets.transfer_keep_alive(ASSET, MultiAddress::Index(()), 0)`: the variant byte 0x01 and no index. */
const TO_INDEX = [50, 9, ...compact(ASSET), 0x01, ...compact(0)];

/** The payer's extrinsic at the signed nonce, holding `inner`, with `events`, the only item of block 100. */
async function read(inner: readonly number[], events: Item["events"]) {
  const ledger: Ledger = { blocks: new Map([[100n, [{ raw: signed(PAYER, NONCE, inner), events }]]]), finalized: 100n, head: 100n, nonce: CONSUMED };
  const asked: Asked = [];
  const answer = await polkadotStatus(refOf(PRESENTED, 99n), readerOf(ledger, asked), { act: "payment", finality: "finalized" });
  // The search decoded the item by its block's runtime and read its record.
  expect(asked).toEqual(expect.arrayContaining(["runtime 100", "extrinsic 100 0"]));
  return plain(answer);
}

describe("an address other than MultiAddress::Id in the payer's call", () => {
  it("a utility.force_batch whose first call transfers to a MultiAddress::Index: unread, the act an item the search could not decode", async () => {
    const events = [ev.itemFailed(), ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), { pallet: "utility", method: "BatchCompletedWithErrors", data: [] }, ev.success()];
    expect(await read(call.forceBatch([TO_INDEX, call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()]), events)).toEqual(UNREAD);
  });

  it("a proxy.proxy whose real is a MultiAddress::Address32: unread, the act an item the search could not decode", async () => {
    // `proxy.proxy(Address32(the payer), None, batch_all([transfer of zero to the payee, the remark]))`.
    const proxy = [42, 0, 0x03, ...PAYER, 0x00, ...call.batchAll([call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()])];
    const events = [ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), ev.batchCompleted(), ev.proxyExecuted(), ev.success()];
    expect(await read(proxy, events)).toEqual(UNREAD);
  });

  it("the same calls to MultiAddress::Id are read: the transfer of zero settles, named by its place", async () => {
    const events = [ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), ev.batchCompleted(), ev.success()];
    const transaction = `${blockHash(100n)}-0`;
    expect(await read(call.batchAll([call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()]), events)).toEqual({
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
