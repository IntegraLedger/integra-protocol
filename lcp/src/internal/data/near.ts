/** The data of the NEAR pairings. */
import { freeze } from "./freeze.js";

export const NEAR = /* @__PURE__ */ freeze({
  "x402/exact/near": {
    coverage: "full",
    carrier: {
      signed: "the `memo` argument of the one `ft_transfer`, H's LCP string, inside the NEP-366 delegate action the payer signs; all of H",
    },
    source: "lcp's client; the stock `@x402/near` client writes no memo, so no stock client pays this form",
    nonce: "single-use",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      fallback: "json-rpc",
      note: "the archival fallback for history below the node's floor",
      search:
        "The payer's access key (account and public key): the change that carried its nonce to or past the signed one, " +
        "from the position the option states, as issued, to the delegate's `max_block_height`, and, where the nonce is " +
        "read at or past the signed one, to the block it was read so at. The search for H reads the changes of every " +
        "access key of the payer's account from the issue position to the latest head at the read, each change named by " +
        "the transaction its cause names or, for a receipt, the transaction the node reads it back to or one the read " +
        "read that lists it. Every act of the payer's carrying H is read: a delegate action, or a transaction of its own, " +
        "whose `ft_transfer` or `ft_transfer_call` memo is H, whatever other actions it holds. A hash a settler names is " +
        "a hint, read with its relayer's account. Where the option states no position the search lists every change " +
        "from the earliest block the node holds, as its `status` states it (`sync_info.earliest_block_height`), its cost " +
        "a read of every block since then; a node that names none lists nothing. An issue position above the node's " +
        "final height makes no read of the search: the hint is still read, an act it finds standing, and otherwise the " +
        "answer is `pending`, `search-incomplete`, with range left. " +
        "Not yet shown whole on a live relayed delegate; until a run shows it whole, a search read whole proves no " +
        "absence, and no read answers `failed`, `before-position` included, answering `pending`, `absence-unproven`.",
      history:
        "from the position the option states, as issued (a final block height), or where it states none from the " +
        "earliest block the node holds; below the node's floor, the declared archival fallback",
      contracts: [],
      lapse:
        "the access key's nonce still below the signed nonce at a final block past `max_block_height`, and the changes of " +
        "every access key of the payer's account from the issue position to the latest head at the read, read whole, " +
        "holding no act asked about; a nonce at or past the signed one whose change is not found, and a " +
        "key deleted before that block, are never a lapse",
    },
    destination:
      "the `receiver_id` of each executed NEP-141 transfer, recorded as observed; on a charge the act pays only where " +
      "one is the payee's account",
    asset: "the token the act's transfer executes on, recorded as observed and compared with nothing",
    payer: "the act's signer and its key: the delegate's sender, or the transaction's signer",
    confirmed: "yes",
    agreement: {
      floor: "1",
      fee: "the relayer, always",
      feePayer: { may: ["settler"], default: "settler" },
      succeeded:
        "the transaction at the mark, the receipt that ran the act's calls with outcome success, a NEP-141 transfer's " +
        "memo H; its token and `receiver_id` recorded as observed",
    },
    proves:
      "Paid: the payer's account signed an act, a NEP-366 delegate action or a transaction of its own, whose NEP-141 " +
      "transfer, an ft_transfer or an ft_transfer_call, carries this ATR's hash in its memo, in LCP string form, so the " +
      "payer's own signed act carries the hash. The runtime verified that signature and ran the act, and the transfer " +
      "succeeded on the token contract the act names, reaching the account its receiver_id names, both as read. The " +
      "signer is the act's signer, named apart from any other act's. This states nothing of the amount, nor that the " +
      "token, the account reached or the time meet a term of the ATR.",
  },
  "mpp/charge/nearintents": {
    coverage: "none",
    carrier: { signed: null, member: ["externalId"] },
    link: "h",
    source:
      "the seller writes H's LCP string in the challenge request's `externalId`; the stock " +
      "`@defuse-protocol/nearintents-mpp-sdk` 0.4.0 client presents the `hash` credential, and no one writes H into a payment",
    nonce: "unshown",
    broadcasts: "payer",
    agreementOn: "any",
    confirmed: "no",
    proves:
      "Before this payment was reported, an agreement transaction carrying this ATR's hash was signed on " +
      "<network>, recorded in <transaction>; this shows neither that its signer is the payer nor when the " +
      "deposit was made. The seller's MPP challenge carried the hash in its externalId. The deposit carries no " +
      "hash, and its payer signed nothing that does. The seller reported it paid.",
  },
});
