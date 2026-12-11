/** The data of the Solana pairings on x402 and MPP. */
import { freeze } from "./freeze.js";

const NOTE = "a Solana node whose `getFirstAvailableBlock` is at or below the issue slot";

const SEARCH =
  "Memo-carrying signatures of the buyer's own account, which every transaction the buyer signs loads, never of the fee " +
  "payer: 10 pages of 1,000 and 50 candidates a pass, from the issue slot, the position at issue the offer states as " +
  "issued, which the reference carries, to the latest head, `confirmed`, which is no " +
  "mark; one mark, `finalized`, where a transaction met only above it is `pending`, `below-mark`. Each page is asked " +
  "with `minContextSlot` at or past every slot the single-use value was read at, before the search, and each after a " +
  "range's first below the signature listed before the last one, which it must list again, since a node that does not " +
  "hold the signature a page is asked below fails the page or lists nothing. A listing ends where it lists a signature " +
  "below the issue slot, or at the end of what the node lists, a page that lists nothing below the last signature " +
  "listed, and the next call lists again, from the head, a listing that ended so. Every transaction the buyer signs is " +
  "listed there, its " +
  "top-level Memo instructions rendered; but the listing is an index, which a node can answer with less than the " +
  "ledger holds and say nothing of it, so the listing read whole proves no absence. Where the offer states the issue slot, " +
  "the message presented uses no durable nonce and " +
  "what the listing found leaves absence to state, the read walks the chain's blocks, `getBlock` at `finalized`, from " +
  "the first block above the issue slot to a block at or past the latest head named when the walk's pass began, each " +
  "block's parent read by the slot and blockhash the block names, every transaction the buyer signed examined; a block " +
  "is served whole or refused and the walk asks " +
  "only for slots the chain names, so the walk, read whole, proves absence, at most 32 reader calls a call, each block " +
  "read moving the search on; a search position is bound to the payment it was made for, its issue slot, " +
  "its reference and its own members, and one that is not is `unreadable`, `unparseable`. The walk holds the issue slot to " +
  "the chain by the blockhash the offer states with it, at no further call: the first block above it must name that slot " +
  "and that blockhash as its parent's, and where it does not the answer is `unreadable`, `position-mismatch`, an act found " +
  "standing; a seller takes both from one `getLatestBlockhash` answer at `finalized`. The call that first shows that the message presented can no longer land fixes the search's end at the " +
  "highest slot any call has reached, its own latest head among them: the walk reads to that end across calls and no " +
  "further, and a `failed` answer states it as `through`. Each `pending` answer carries each act met only above the " +
  "final head and each candidate no lookup found, which every later call looks up first, and that highest slot, which " +
  "the walk reads to before the read states any absence, so that a call a node behind answers is `pending`, never " +
  "`failed`. Where the walk meets no block whose blockhash is the message's, it ends 151 slots past the latest head the " +
  "first call read: `pending`, `not-found`, never `failed`. " +
  "The proof rests on the " +
  "endpoint serving the blocks as its node holds them: `getBlock` carries no commitment an RPC read can check, so an " +
  "endpoint that drops a transaction from both a `getBlock` answer and the listing can fake absence, and an operator " +
  "that relies on `failed` reads through its own node or a provider it trusts. Its cost is one `getBlock` for each block " +
  "of the whole chain from the issue slot to that end: on mainnet about 0.35 GB for the earliest `failed`, about 37 GB " +
  "more for each hour between the issue slot and the call that first shows that the message can no longer land, and " +
  "about 7 to 17 MB more for each second by " +
  "which the issue slot was stale when the offer stated it, on every sale that is not paid, so that a seller that states " +
  "a final head it reads in the background refreshes it every second or two. Under a durable nonce the read makes no " +
  "walk. Where the offer states " +
  "no issue slot the read has no start for a search to prove absence from and makes no walk: the listing, read from the head to " +
  "the end the node lists at 10 pages and 50 candidates a pass, finds the act and proves no absence, and where the read " +
  "would answer `failed`, `not-found` or `history-gap` it answers `pending`, `absence-unproven`. An issue slot above " +
  "the final head the reader serves is a range the reader has not reached: `pending`, `search-incomplete`, with range " +
  "left, an act found standing, the walk reading no block; above the latest head the read makes no search and no read " +
  "of the value.";

const HISTORY =
  "shown, where the offer states the issue slot, by the walk of the chain's blocks, read whole, which reads each block " +
  "after it; a search not read whole is `pending`, " +
  "`search-incomplete`, and the read answers `history-gap` for no absence there, only where a read ends the search at " +
  "the position the call began from. Where the offer states no issue slot, the listing read to its end shows no history, and the " +
  "read has no position: a payment presented as a transaction alone, whose value the read cannot read, that the read " +
  "finds nowhere is `pending`, `absence-unproven`, never `history-gap`";

/**
 * At coverage `none`, with no search, the node's first available block shows the history where the offer states an issue
 * slot; where it states none, no read shows it.
 */
const HISTORY_NAMED =
  "the node holds history from the issue slot (`getFirstAvailableBlock` at or below it); otherwise `unreadable`, " +
  "`history-gap`; where the offer states no issue slot no read shows it, and the read does not ask for it";

const LIFE = {
  value: 151,
  unit: "blocks",
  rule: "the blockhash's validity: a message can land only in the 151 blocks after its blockhash's own block, a skipped slot adding none; none for a durable-nonce message",
};

const lapse = (what: string, consumed: string): string =>
  `the signed ${what}: for a blockhash message, unused once the walk of the chain's blocks has read the 151 blocks after ` +
  "its blockhash's own block and found it in none, and unconsumed while it has read fewer, at the latest head only where " +
  "the walk's pass began in that call; never by `isBlockhashValid`, a slot count or `lastValidBlockHeight`; consumed " +
  `where a transaction the search meets advanced its durable nonce${consumed}; each only once the search ` +
  "for H, read whole, holds no payer act for H, and `failed` only where the walk, read whole, proves absence, which the " +
  "read does not make under a durable nonce, no run having shown the rule by which a transaction consumes a nonce: there " +
  "`pending`, `absence-unproven`, `before-position` included; a durable nonce read consumed whose consumer the " +
  "listing does not meet is `pending`, `search-incomplete`; a durable-nonce message never lapses. Where the offer " +
  "states no position the read makes no walk, " +
  "and a blockhash message, counted unconsumed only from the listing, which proves no absence, is never read " +
  "unconsumed: where the read would answer `pending`, `instrument-live`, it answers `pending`, `absence-unproven`";

const PAID =
  "The payer's own signed act carries this ATR's hash: a Solana transaction the buyer's account signed, whose one " +
  "LCP-form Memo instruction is the hash's LCP string, final at `finalized` with no error. It paid each transfer it " +
  "made from the buyer's account, recorded with its mint or lamports, amount and recipient, one of zero included, the " +
  "recipient being the owner the transaction's token balances name; as a payment, one of them reached an account the " +
  "option's payee owns. The memo is in the transaction's instruction data on chain. It compares no amount, mint or " +
  "time with the ATR's terms.";

const deposited = (what: string, after: string): string =>
  "The payer's own signed act carries this ATR's hash: a Solana transaction the buyer's account signed, whose " +
  `${what} is the hash's LCP string, final at \`finalized\` with no error, which deposited the amount its \`open\` ` +
  "names into a payment channel that gives the option's payee a share above zero basis points, as its payee or as a listed " +
  "recipient, recorded with its mint and amount. The " +
  `memo is in the transaction's instruction data on chain.${after} It compares no amount, mint or time with the ATR's ` +
  "terms.";

const SUCCEEDED =
  "`getTransaction` at finalized returns the transaction with `meta.err` null; the buyer is among its signers; exactly " +
  "one of its top-level Memo instructions holds an LCP string, and it is H's; what it transfers is recorded as observed";

export const SOLANA = /* @__PURE__ */ freeze({
  "x402/exact/solana": {
    coverage: "full",
    carrier: {
      signed: "one Memo instruction, H's LCP string, in the transaction the buyer and the fee payer sign; all of H",
      member: ["extra", "memo"],
    },
    source: "stock `@x402/svm` 2.30.0, copying `extra.memo`",
    nonce: "single-use",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      note: NOTE,
      search: SEARCH,
      history: HISTORY,
      contracts: ["the Memo Program (version 3 or 4)"],
      lapse: lapse("message", ", or the signed message landed naming no account of the payee"),
      life: LIFE,
    },
    destination:
      "the account a `TransferChecked` from the buyer's token account reaches (top-level or inner), counting on a charge " +
      "where its owner per `meta.postTokenBalances` is the option's payee",
    asset: "the transfer's mint, recorded and compared with nothing",
    payer: "the buyer's account",
    confirmed: "yes",
    agreement: {
      floor: "0",
      fee: "the seller's settler (`extra.feePayer`)",
      feePayer: { may: ["settler"], default: "settler" },
      succeeded: SUCCEEDED,
    },
    proves: PAID,
  },
  "x402/upto/solana": {
    coverage: "full",
    carrier: {
      signed: "the Memo of the open that escrows the signed maximum in a one-request channel; H's LCP string, all of H",
      member: ["extra", "memo"],
    },
    source: "stock `@x402/svm` 2.30.0, copying `extra.memo`",
    nonce: "single-use",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      note: NOTE,
      search: SEARCH,
      history: HISTORY,
      contracts: ["the Memo Program (version 3 or 4)", "the payment-channels program (devnet only)"],
      chains: { "the payment-channels program (devnet only)": ["solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"] },
      lapse: lapse("open", ""),
      life: LIFE,
    },
    destination: "the channel's token account, counting where the open gives the option's payee a share above zero basis points, as its payee or a listed recipient",
    asset: "the deposit's mint, recorded and compared with nothing",
    payer: "the buyer's account",
    confirmed: "no",
    proves: deposited(
      "one Memo instruction",
      " The deposit is the signed maximum a one-request channel escrows; the amount charged from it, which may be zero, " +
        "is the seller's metering, settled in a later transaction that does not carry the hash, and the rest returns " +
        "to the payer.",
    ),
  },
  "x402/batch-settlement/solana": {
    coverage: "full",
    carrier: {
      signed: "the seller's Memo instruction in the channel's opening, H's LCP string, next to the scheme's own receiver-authorizer memo",
      member: ["extra", "memo"],
    },
    source: "stock `@x402/svm` 2.30.0, copying `extra.memo`",
    nonce: "unshown",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      note: NOTE,
      search: SEARCH,
      history: HISTORY,
      contracts: ["the Memo Program (version 3 or 4)", "the payment-channels program (devnet only)"],
      chains: { "the payment-channels program (devnet only)": ["solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"] },
      lapse: lapse("opening", ""),
      life: LIFE,
    },
    destination: "the channel's token account, counting where the opening gives the option's payee a share above zero basis points, as its payee or a listed recipient",
    asset: "the deposit's mint, recorded and compared with nothing",
    payer: "the buyer's account",
    confirmed: "no",
    proves: deposited("seller Memo instruction (`extra.memo`), beside the scheme's receiver-authorizer memo,", ""),
  },
  "mpp/charge/solana": {
    coverage: "full",
    carrier: { signed: "one Memo instruction, H's LCP string", member: ["externalId"] },
    source: "stock `@solana/mpp`, copying `externalId`",
    nonce: "single-use",
    broadcasts: "either",
    read: {
      endpoint: ["json-rpc"],
      note: NOTE,
      search: SEARCH,
      history: HISTORY,
      contracts: ["the Memo Program (version 3 or 4)"],
      lapse: lapse("message", ", or the signed message landed naming no account of the payee"),
      life: LIFE,
    },
    destination:
      "the account a transfer from the buyer's token account reaches (top-level or inner), counting where its owner per " +
      "`meta.postTokenBalances` is the option's payee; for `sol`, the destination of a System transfer from the buyer's " +
      "account",
    asset: "the transfer's mint, or lamports for `sol`; compared with nothing",
    payer: "the buyer's account",
    confirmed: "yes",
    agreement: {
      floor: "1",
      fee: "the seller's settler, under `feePayer: true`, named in every challenge of this id",
      feePayer: { may: ["settler"], default: "settler" },
      succeeded: SUCCEEDED,
    },
    proves: PAID,
  },
  "mpp/charge/solana/unsponsored": {
    coverage: "full",
    carrier: { signed: "one Memo instruction, H's LCP string", member: ["externalId"] },
    source: "stock `@solana/mpp`, copying `externalId`",
    nonce: "single-use",
    broadcasts: "either",
    read: {
      endpoint: ["json-rpc"],
      note: NOTE,
      search: SEARCH,
      history: HISTORY,
      contracts: ["the Memo Program (version 3 or 4)"],
      lapse: lapse("message", ", or the signed message landed naming no account of the payee"),
      life: LIFE,
    },
    destination:
      "the account a transfer from the buyer's token account reaches (top-level or inner), counting where its owner per " +
      "`meta.postTokenBalances` is the option's payee; for `sol`, the destination of a System transfer from the buyer's " +
      "account",
    asset: "the transfer's mint, or lamports for `sol`; compared with nothing",
    payer: "the buyer's account",
    confirmed: "yes",
    proves: PAID,
  },
  "mpp/session/solana/memo": {
    coverage: "full",
    carrier: { signed: "one Memo instruction, H's LCP string, in the open the payer signs" },
    source: "lcp's client; a stock open carries no memo and is refused before the server submits it",
    nonce: "unshown",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      note: NOTE,
      search: SEARCH,
      history: HISTORY,
      contracts: ["the Memo Program (version 3 or 4)", "the payment-channels program (devnet only)"],
      chains: { "the payment-channels program (devnet only)": ["solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"] },
      lapse: lapse("open", ""),
      life: LIFE,
    },
    destination: "the channel's token account, counting where the open gives the option's payee a share above zero basis points, as its payee or a listed recipient",
    asset: "the deposit's mint, recorded and compared with nothing",
    payer: "the open's payer (account 0), never its authorizedSigner",
    confirmed: "no",
    proves: deposited(
      "one LCP-form Memo instruction in the `open` the seller's operator co-signed and submitted",
      " Vouchers and the close do not carry the hash.",
    ),
  },
  "mpp/session/solana/stock": {
    coverage: "none",
    carrier: { signed: null },
    link: "none",
    agreementOn: "same-network",
    source: "none: the stock `@solana/mpp` 0.7.0 open carries no H, its salt a random number, and `bound` answers `mpp/no-signed-place`",
    nonce: "unshown",
    broadcasts: "payer",
    read: {
      endpoint: ["json-rpc"],
      note: NOTE,
      search:
        "the opening named by its signature; no search for H, which no stock open carries. Then the agreement the " +
        "challenge states: its transaction, by its signature, or the block at the slot it settled by (`getBlock`), whose " +
        "blockhash is compared; and, where the agreement's transaction and the opening are in one slot, that slot's " +
        "block, whose order of its transactions places the two",
      history: HISTORY_NAMED,
      contracts: ["the payment-channels program (devnet only)"],
      chains: { "the payment-channels program (devnet only)": ["solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"] },
      lapse:
        "the named opening, looked up at `finalized` and at the latest head: consumed where it landed, whatever its " +
        "result; at or before the agreement the challenge states `failed`, `before-position`, and with no agreement " +
        "stated, or one not shown, `pending`, `agreement-unshown`; a lookup that finds nothing on a node holding the " +
        "history is `not-found`, since the read makes no search, where the challenge states no issue slot `pending`, " +
        "`absence-unproven`, and where it states one above the `finalized` slot the read names first `pending`, " +
        "`search-incomplete`, with range left; a `failed` answer states that slot as `through`",
      life: LIFE,
    },
    destination: "the channel's token account, counting where the open gives the option's payee a share above zero basis points, as its payee or a listed recipient",
    asset: "the deposit's mint, recorded and compared with nothing",
    payer: "the open's payer (account 0), whose token account funds the deposit, never its authorizedSigner",
    confirmed: "yes",
    proves:
      "An account signed an agreement transaction carrying this ATR's hash on <network>, recorded in <transaction>. The " +
      "opening, a stock MPP session's payment-channel open that its payer broadcast and that carries no hash, deposited " +
      "the amount its `open` names into a channel that gives the option's payee a share above zero basis points, as its " +
      "payee or as a listed recipient. Where the challenge states the agreement's transaction, the opening's payer " +
      "signed it, and the opening came no earlier. Where the challenge states a slot, the opening came after it and is " +
      "not shown to come after the agreement: that the agreement had settled when the seller read that slot, and who " +
      "signed the agreement, are the seller's statements. This does not show that amount, recipient, mint or timing " +
      "match the ATR's content.",
  },
  "mpp/subscription/solana": {
    coverage: "full",
    carrier: { signed: "the Memo instruction of the activation, H's LCP string", member: ["externalId"] },
    source: "stock `@solana/pay-kit` 0.13.1, copying `externalId`",
    nonce: "reusable",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      note: NOTE,
      search: SEARCH,
      history: HISTORY,
      contracts: ["the Memo Program (version 3 or 4)", "the subscriptions program"],
      lapse: lapse("activation", ", or the signed activation landed naming no account of the payee"),
      life: LIFE,
    },
    destination:
      "the account `transfer_subscription` pays the first period into, counting where its owner per " +
      "`meta.postTokenBalances` is the option's payee",
    asset: "the plan's mint, recorded and compared with nothing",
    payer: "the subscriber's account",
    confirmed: "no",
    proves:
      "The payer's own signed act carries this ATR's hash: a Solana transaction the buyer's account signed, a " +
      "subscription's activation, whose one LCP-form Memo instruction is the hash's LCP string, final at `finalized` " +
      "with no error, which paid the first period to an account the option's payee owns, recorded with its mint and " +
      "amount. The memo is in the transaction's instruction data on chain. Renewals are the seller's later pulls, " +
      "which do not carry the hash. It compares no amount, mint, period or time with the ATR's terms.",
  },
  "mpp/charge/usdc/solana": {
    coverage: "full",
    carrier: { signed: "one Memo instruction, H's LCP string", member: ["externalId"] },
    source: "lcp's client; no stock client implements `usdc`",
    nonce: "single-use",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      note: NOTE,
      search: SEARCH,
      history: HISTORY,
      contracts: ["the Memo Program (version 3 or 4)"],
      lapse: lapse("message", ", or the signed message landed naming no account of the payee"),
      life: LIFE,
    },
    destination:
      "the account a transfer from the buyer's token account reaches (top-level or inner), counting where its owner per " +
      "`meta.postTokenBalances` is the option's payee",
    asset: "the transfer's mint, recorded and compared with nothing",
    payer: "the buyer's account",
    confirmed: "yes",
    agreement: {
      floor: "1",
      fee: "the settler where the challenge names it fee payer, else the buyer",
      feePayer: { may: ["settler", "buyer"], default: "buyer" },
      succeeded: SUCCEEDED,
    },
    proves: PAID,
  },
});
