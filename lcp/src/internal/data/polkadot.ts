/** The data of the Polkadot pairing. */
import { freeze } from "./freeze.js";

export const POLKADOT = /* @__PURE__ */ freeze({
  "x402/exact/polkadot/lcp-assets-remark": {
    coverage: "full",
    carrier: {
      signed:
        "`system.remark_with_event` of H's LCP string, batched with the transfer in `utility.batch_all`, inside the " +
        "extrinsic the payer signs",
    },
    source: "lcp's client; no stock client writes the form, and `build` gives the call",
    nonce: "single-use",
    broadcasts: "payee",
    option: { extra: { assetTransferMethod: "lcp-assets-remark" } },
    read: {
      endpoint: ["rest-api", "json-rpc"],
      note:
        "`rest-api` is polkadot-rest-api; the `json-rpc` side endpoint serves the genesis hash, the head, the " +
        "validation of a presented extrinsic, and the version, code hash and metadata of the runtime that executed a block",
      search:
        "By the signer and its signed account nonce, decoding each extrinsic from the position the option states, as " +
        "issued, to the latest head " +
        "the endpoint serves, at most `POLKADOT_BOUNDS.searchBlocks` blocks a call, never by the extrinsic's hash; every " +
        "extrinsic whose bytes hold the remark of H is read for the search for H. It fixes no end, reading on at every " +
        "call to the latest head, and, read whole, proves no absence: a call that runs as the payer and holds the remark can land through an XCM alias the " +
        "payer authorized with no extrinsic whose bytes hold it, so the read answers `pending`, `absence-unproven`, where it " +
        "would answer any `failed`, `before-position` among them; an act so made is never found, and is " +
        "answered `pending` until a proof reading every block's `System.Events` for its `Remarked` is built. An " +
        "extrinsic is decoded by the metadata of the runtime that executed its block, which the reader serves: its call " +
        "begins where its transaction extensions end, and its signer, era and nonce are read by identifier and shape; " +
        "one that does not decode so is named among the items the search could not decode. A position above the " +
        "finalized height is a range the endpoint has not reached, `pending`, `search-incomplete`, with range left; where " +
        "the option states none, no search is made but the one a search position given resumes, and an absence the read " +
        "would state is `pending`, `absence-unproven`.",
      history:
        "every block from the position the option states, as issued, to the latest head; a block of the range at or " +
        "below finalized that the endpoint does not hold is `unreadable`, `history-gap`; and the hash of the block at the " +
        "position, read at every call: one other than the option states is `unreadable`, `position-mismatch`, unless an " +
        "act asked about is found",
      contracts: [],
      lapse:
        "the account nonce, read at finalized past the era's end, not past the signed one, with the search for H finding " +
        "nothing, which proves no absence, so that a lapse answers `pending`, `absence-unproven`; the era's end is proven " +
        "only by the chain's validation of the presented extrinsic answering valid at a head, and an immortal era has none",
    },
    destination:
      "the `to` of every transfer event the extrinsic emitted from the payer, or the account a transfer call of zero " +
      "names; compared on a charge with `payTo`'s 32-byte account",
    asset: "each transfer event's asset, recorded as observed and compared with nothing",
    payer:
      "the extrinsic's signer, or the account its remark of H ran as, as the chain's `System.Remarked` for it names its " +
      "`sender`, through a `proxy.proxy`, an `as_multi_threshold_1` or any other wrapper, against the signer lcp's " +
      "reference names",
    payeePreconditions: [
      "for an agreement at the floor, the asset already held, since a transfer of one unit cannot open an asset " +
        "account below the asset's minimum balance",
    ],
    confirmed: "yes",
    agreement: {
      floor: "1",
      fee: "the signer only: no other party can pay on Polkadot Asset Hub, and the seller has no option",
      feePayer: { may: ["buyer"], default: "buyer" },
      succeeded:
        "the extrinsic at the mark succeeded (`system.ExtrinsicSuccess`) and carries the remark of H with " +
        "`system.Remarked` for it; what its transfers from the payer moved is recorded as observed",
    },
    proves:
      "The payer signed one Polkadot Asset Hub extrinsic whose bytes hold this ATR's hash in LCP string form as a " +
      "remark, or another account signed one whose remark ran as the payer, as the chain's Remarked event for it names " +
      "its sender, through a `proxy.proxy` or `multisig.as_multi_threshold_1` wrapper among others. The chain verified " +
      "the signature and dispatched the " +
      "extrinsic with a Remarked event for that remark, at the finality recorded. Where the record shows a transfer " +
      "event from the payer, or the call is a transfer of zero that runs as the payer, it states that the extrinsic " +
      "paid, with each recipient and what moved; where it shows neither, it states that the payer signed. The signer is " +
      "named, with the wrapper as its authority where it acted for the payer through one the read decodes. This does not " +
      "show that amount, asset or timing match the ATR's content.",
  },
});
