/** The data of the Hedera pairings. */
import { freeze } from "./freeze.js";

/** The payee's preconditions, which no validation reads (x402-exact-hedera.md rule 18, mpp-method-lcp.md rule 23). */
const HEDERA_PAYEE = [
  "the account exists",
  "for an HTS asset, the account is associated with the token or holds a free automatic association",
  "the account does not require a receiver's signature, since a credited account with `receiverSigRequired` set " +
    "must sign the transaction",
  "for an HTS token, the account is granted KYC where the token has a KYC key, and is not frozen for the token",
];

/** The search for H of both pairings whose payment carries H (x402-exact-hedera.md rule 13, mpp-method-lcp.md rule 21). */
const SEARCH =
  "Found by the transaction id fixed in what the buyer signs (`GET /api/v1/transactions/{id}`). Wherever no entry under " +
  "the id is the act, the search for H, each `memo_base64` compared with H's string. Where the option states a " +
  "position, a mirror block as issued, the walk of the mirror's blocks (`GET /api/v1/blocks`) from that block's end as " +
  "the mirror lists it, under the hash the position states, none where the block is the newest or a later one, or ends at or after the start of the newest " +
  "block, above the walk's head (`pending`, `search-incomplete`, with range left), from the block after the newest that " +
  "ends at or before the earlier of that end and the valid start to the end of the block before the newest block read, " +
  "the head, that newest block fixed as the walk's end once the walk shows the id can land no more, past which it reads " +
  "only where it cannot answer `failed` there, below the start " +
  "the presented id's validity window alone, each block's listing of " +
  "every transaction in its range (`GET /api/v1/transactions?timestamp=`), 100 a page, held to the block's `count`, " +
  "taken only from a block page that also lists the block after it, at most 16 reads a call, the search position " +
  "carrying the walk to the next; the count shows the listing whole against a " +
  "view behind the head and against an index that leaves an entry out, so the walk proves absence " +
  "(`test/fixtures/hedera-walk.json.gz`), and an entry carrying H whose rows a mirror may have dropped is held as one the " +
  "read cannot decode. Where the option states none, no walk: the listing of the debited account's transactions " +
  "(`GET /api/v1/transactions?account.id=`), from the earliest history the mirror serves, 100 a page, at most 8 pages a read, to the end of the newest block, the " +
  "head, each page naming beside the payer's account a witness's: first the account of the newest of the account " +
  "creations at or before the head that credit the account they create, then an account the transaction at the head " +
  "names (`GET /api/v1/transactions?timestamp=lte:`, the newest). A page that lists an entry was answered by a view that " +
  "had reached it, so the listing's position is the last entry a page lists, and it is read whole only where a page lists " +
  "the transaction at the head (`test/fixtures/hedera-witness-testnet.json`); the witness shows only that the view " +
  "reached that point, never that it left no row out, so the listing proves no absence and answers `pending`, " +
  "`absence-unproven`, where the read would answer `failed`.";

/** Where the read shows the history its search reads (x402-exact-hedera.md rules 11 and 13). */
const HISTORY =
  "where the option states a position, the mirror lists the block it names, below its newest, and a block that ends at " +
  "or before the earlier of that block's end and the valid start, otherwise `unreadable`, `history-gap`, and a block " +
  "it lists under another hash than the position states is `unreadable`, `position-mismatch`; where it " +
  "states none, no history is asked: the listing reads from the earliest history the mirror serves, and the read " +
  "answers `pending`, `absence-unproven`, where it would answer `history-gap`";

/** When the id can no longer land (x402-exact-hedera.md rule 11). */
const LAPSE =
  "the transaction id consumed by a record that does not settle the payment, or unconsumed with valid start plus " +
  "`validDuration` strictly before the head, or, on the walk, before the newest block it read starts, each only once the search for H, read whole to the head, finds no record " +
  "that settles, the record at or before the head. Where the option states a position, the head is the end of the block " +
  "before the newest block the walk read, and the walk proves absence: `failed`, and before the lapse `pending`, " +
  "`instrument-live`. Where it states none, the head is the end of the newest block, and the listing proves no absence: " +
  "`pending`, `absence-unproven`, and never `instrument-live`";

export const HEDERA = /* @__PURE__ */ freeze({
  "x402/exact/hedera": {
    coverage: "full",
    carrier: { signed: "the memo of the transfer body the buyer signs: H's LCP string (77 bytes), all of H, in lowercase hex" },
    source: "lcp's client; the stock x402 client writes no memo, and its payment is refused before the settler submits",
    nonce: "single-use",
    broadcasts: "payee",
    read: {
      endpoint: ["mirror-rest"],
      note: "the mirror node's REST interface",
      search: SEARCH,
      history: HISTORY,
      contracts: [],
      lapse: LAPSE,
      life: {
        value: 180,
        unit: "seconds",
        rule: "the body's `validDuration` from the valid start, which the chain holds to its `transaction.maxValidDuration`, 180 seconds as lcp holds it; a valid start later than the time of the check is refused",
      },
    },
    destination:
      "the credited account of the mirror record's `transfers` (HBAR), `token_transfers` or `nft_transfers`, compared on a charge with the " +
      "option's payee",
    asset: "HBAR (0.0.0) from `transfers`, the token id from `token_transfers`, or an NFT's serial, `<token>/<serial>`, from `nft_transfers`; recorded and compared with nothing",
    payer: "the one account the signed body debits (`is_approval` false), never the account the transaction id names (the settler's)",
    payeePreconditions: HEDERA_PAYEE,
    confirmed: "yes",
    agreement: {
      floor: "1",
      fee: "the seller's settler (the account the transaction id names)",
      feePayer: { may: ["settler"], default: "settler" },
      succeeded:
        "the mirror's record of the transaction id with nonce 0 and `scheduled` false has result `SUCCESS`, its " +
        "`memo_base64` decodes to H's LCP string, and its transfers debit the buyer with `is_approval` false; what they " +
        "credit is recorded as observed",
    },
    proves:
      "The payer's own signed act carries this ATR's hash: a Hedera crypto transfer whose memo is the hash's LCP " +
      "string reached consensus with SUCCESS, debiting the payer, the one account its rows debit, and paid the " +
      "account it credits, recorded with the asset and amount it moved. The memo is in the public transaction " +
      "record, readable by transaction id. It compares no amount, asset or time with the ATR's terms.",
  },
  "mpp/charge/lcp/hedera": {
    coverage: "full",
    carrier: { signed: "the memo of the TransferTransaction body the buyer signs: H's LCP string (77 bytes), all of H, in lowercase hex" },
    source: "lcp's client; no stock client implements the `lcp` method",
    nonce: "single-use",
    broadcasts: "either",
    read: {
      endpoint: ["mirror-rest"],
      note: "the mirror node's REST interface",
      search: SEARCH,
      history: HISTORY,
      contracts: [],
      lapse: LAPSE,
      life: {
        value: 180,
        unit: "seconds",
        rule: "the body's `validDuration` from the valid start, which the chain holds to its `transaction.maxValidDuration`, 180 seconds as lcp holds it; a valid start later than the clock reading `validate` is given is refused",
      },
    },
    destination:
      "the credited account of the mirror record's `transfers` (HBAR), `token_transfers` or `nft_transfers`, compared on a charge with the " +
      "challenge's `recipient`",
    asset: "HBAR (0.0.0) from `transfers`, the token id from `token_transfers`, or an NFT's serial, `<token>/<serial>`, from `nft_transfers`; recorded and compared with nothing",
    payer:
      "the one account the signed body debits (`is_approval` false): never the account the transaction id names where " +
      "`feePayer` is true, and that account where it is not",
    payeePreconditions: HEDERA_PAYEE,
    confirmed: "yes",
    agreement: {
      floor: "1",
      fee: "the account the transaction id names: the submitter's `feePayerAccountId` where `feePayer` is true, else the buyer",
      feePayer: { may: ["settler", "buyer"], default: "buyer" },
      succeeded:
        "the mirror's record of the transaction id with nonce 0 and `scheduled` false has result `SUCCESS`, its " +
        "`memo_base64` decodes to H's LCP string, and its transfers debit the buyer with `is_approval` false; what they " +
        "credit is recorded as observed",
    },
    proves:
      "The payer's own signed act carries this ATR's hash: a Hedera crypto transfer whose memo is the hash's LCP " +
      "string reached consensus with SUCCESS, debiting the payer, the one account its rows debit, and paid the " +
      "account it credits, recorded with the asset and amount it moved. The memo is in the public transaction " +
      "record, readable by transaction id. It compares no amount, asset or time with the ATR's terms.",
  },
  "x402/exact/hedera/transfer-executor": {
    coverage: "none",
    carrier: { signed: null },
    link: "none",
    source: "none: nothing the payer signs carries H, which reaches the payer only in the option's extension and returns unsigned",
    nonce: "unshown",
    broadcasts: "payee",
    agreementOn: "any",
    read: {
      endpoint: ["mirror-rest"],
      note: "the mirror node's REST interface",
      search:
        "The transaction the facilitator names, by its id (`GET /api/v1/transactions/{id}`), in its merged consensus " +
        "record, the user entry and its child entries; no search, the act being the transaction named.",
      history:
        "where the option states a position, a mirror block as issued, the mirror lists that block, its end the bound, and " +
        "holds records back to the named transaction's valid start, by the first timestamp of its oldest block or the " +
        "endpoint's archival declaration, otherwise `unreadable`, `history-gap`; where it states none, no history is " +
        "asked, and a lookup that finds no entry is `pending`, `absence-unproven`",
      contracts: [],
      lapse:
        "the named transaction id, single-use: consumed by an entry under it that decides, or unconsumed with its valid " +
        "start plus 180 seconds, the chain's longest `validDuration`, strictly before the mirror's latest consensus timestamp",
    },
    destination: "the account the merged record credits, other than the node's and the fee accounts', compared with the option's payee",
    asset: "HBAR (0.0.0), the token id, or an NFT's serial, `<token>/<serial>`, of each credited row; recorded and compared with nothing",
    payer: "the one account the merged record debits, compared by its digest with the payer `reference` recorded",
    confirmed: "no",
    proves:
      "Before this payment was taken, an account signed an agreement carrying this ATR's hash on <network>, recorded " +
      "in <transaction>; this does not show that the account is the payer. The payment is an x402 transferExecutor " +
      "payment on Hedera: the payer's executor contract moved the funds under an authorization the seller did not " +
      "read, and the facilitator submitted the transaction. The hash reached the payer only in the challenge's " +
      "extension, and nothing the payer signed carries it. The read of the named transaction's merged consensus " +
      "record found that its one debited account is the payer recorded when the payment was presented, and that it " +
      "credited the payee. It compares no amount, asset or time with the ATR's terms.",
  },
  "mpp/session/hedera/stock": {
    coverage: "none",
    carrier: { signed: null },
    link: "none",
    source: "none: the stock client sends `approve` and `open` itself, with a random salt",
    nonce: "unshown",
    broadcasts: "either",
    agreementOn: "same-network",
    read: {
      endpoint: ["json-rpc", "mirror-rest"],
      note:
        "the network's JSON-RPC relay, which reads the opening, and its mirror node's REST interface, which resolves the " +
        "opening's payer and payee to account ids; a network that declares no relay is not served",
      search:
        "The opening by the transaction hash its credential names (`eth_getTransactionReceipt`), at the relay's " +
        "`finalized` block, every block the relay serves being final; no search. Then, where it finds a receipt or the " +
        "challenge states a position, the relay's newest block (`eth_blockNumber`), or the receipt's where that is " +
        "higher, the head the read reached, which a `failed` answer states as `through`: a position above it is a range " +
        "the relay has not reached, `pending`, `search-incomplete`, with range left.",
      history:
        "where the challenge states a position, the relay's block the opening must come after, the mirror holds the " +
        "blocks after it, by the number of its oldest block or the endpoint's archival declaration, otherwise a hash with " +
        "no receipt is `unreadable`, `history-gap`; where it states none, no history is asked, and a hash with no receipt " +
        "is `pending`, `absence-unproven`",
      contracts: ["the escrow the challenge's `methodDetails.escrowContract` names"],
      lapse:
        "none but the revert: a named hash that never lands is read until the caller's own bound ends, answering " +
        "`pending`, `not-found` where the challenge states a position and `absence-unproven` where it states none",
    },
    destination:
      "the escrow's `ChannelOpened` `payee`, resolved by the mirror (`GET /api/v1/accounts/{address}`) to an account id " +
      "and compared with the account the challenge's `recipient` names",
    asset: "the `ChannelOpened` token and deposit, recorded as observed and compared with nothing",
    payer:
      "the `ChannelOpened` `payer`, an EVM address, resolved by the mirror to the account id that opened the channel; an " +
      "address it resolves to no account is another account",
    confirmed: "no",
    proves:
      "Before this session, an account signed an agreement transaction carrying this ATR's hash on the session's " +
      "Hedera network. The opening the credential names reached consensus: the account its ChannelOpened log names " +
      "as payer deposited the deposit into the escrow's channel, whose payee the log names, after the block the " +
      "agreement was recorded at. The opening does not carry the hash, and this does not show that the account that " +
      "signed the agreement is the one that opened the channel unless the record compares the two. Vouchers sign the " +
      "channel id and an amount, not the hash. This does not show that amount, deposit, payee or timing match the " +
      "ATR's content.",
  },
});
