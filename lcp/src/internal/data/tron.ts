/** The data of the TRON pairing. */
import { freeze } from "./freeze.js";

/**
 * The contracts a run has shown to succeed and log `Transfer` on a `transfer(to, 0)`, each by its network and its
 * base58check address: the option filter admits `"0"` for these alone, every other contract taking one base unit. Empty
 * until a run on a test network shows one, such as Nile's USDT.
 */
export const TRON_ZERO_SHOWN: readonly { readonly network: string; readonly contract: string }[] = Object.freeze([]);

export const TRON = /* @__PURE__ */ freeze({
  "x402/exact/tron/lcp-trc20-memo": {
    coverage: "full",
    carrier: { signed: "`raw_data.data`: H's 77-byte LCP string, signed with the one `TriggerSmartContract`" },
    source: "lcp's client; no stock client writes the form",
    nonce: "single-use",
    broadcasts: "payee",
    option: { extra: { assetTransferMethod: "lcp-trc20-memo" } },
    read: {
      endpoint: ["fullnode-http"],
      search:
        "Found by the transaction id. Wherever the id is not found, and wherever the transaction under it is not the act " +
        "asked about at the finality asked for, a transaction's `data` equal to " +
        "H's 77-byte LCP string, its hex digits in either case, over ranges of at most 100 blocks, each answer within the " +
        "reader's byte bound, at most `TRON_BOUNDS.searchBlocks` blocks a call, each block linked to the one before it, " +
        "resumed at the position its answer carries; " +
        "that a block's answer lists every transaction of its block is not yet shown, so the search proves no absence: " +
        "read whole, it answers `pending`, `absence-unproven` where it would answer `failed` (the profile, rule 8), and " +
        "it fixes no end, reading on at every call to the heads the node then serves. A " +
        "position above the solidified head is a range the node has not reached, `pending`, `search-incomplete`, with " +
        "range left; where the option states no position, no search is made but the one a search position given resumes, " +
        "and an absence the read would state is `pending`, `absence-unproven`.",
      history:
        "the blocks from the position the option states, as issued, to the solidified head, the block at it read at " +
        "every call that searches: one whose `blockID` is another than the option states is `unreadable`, " +
        "`position-mismatch`, unless an act asked about is found; none where the option states no position",
      contracts: [],
      lapse:
        "the signed `expiration` (milliseconds); the id is counted unconsumed only by its lookups and the search for H, " +
        "which prove no absence, so before the lapse the read answers `pending`, `absence-unproven`, the search read " +
        "whole, and never `instrument-live`",
    },
    destination:
      "the `to` topic (0x41 and the topic's last 20 bytes) of each `Transfer` log whose `from` topic is the owner, or, " +
      "where the receipt holds no `Transfer` log and the signed call is a `transfer(to, 0)`, that call's `to`; compared " +
      "with `payTo` on a charge",
    asset: "each such `Transfer` log's emitter, compared with nothing",
    payer: "the transaction's owner, read from its signed bytes, against the payer lcp's reference names",
    confirmed: "yes",
    agreement: {
      floor: "1",
      fee: "the buyer; the seller has no option",
      feePayer: { may: ["buyer"], default: "buyer" },
      succeeded:
        "the receipt's result is `SUCCESS`, `raw_data.data` is H, and the owner is the payer lcp's reference names; the " +
        "owner's `Transfer` logs are recorded as what moved",
    },
    proves:
      "The payer, the transaction's owner, signed a Tron transaction whose memo is this ATR's hash in LCP string form, " +
      "and whose one contract calls transfer on the token. The network verified the signature, which covers the memo " +
      "through the transaction id, and the receipt's result is SUCCESS, at the finality recorded. Where the receipt holds " +
      "Transfer logs from the owner, the transaction paid, with each recipient and what moved; where it holds no " +
      "Transfer log and the signed call is a transfer of zero, it paid zero to that call's recipient; where it holds " +
      "neither, the payer signed, and no account is named. The owner is named as the signer, and its Permission_id as " +
      "the authority. This does not show that amount, token or timing match the ATR's content.",
  },
});
