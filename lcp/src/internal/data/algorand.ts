/** The data of the Algorand pairing. */
import { freeze } from "./freeze.js";

export const ALGORAND = /* @__PURE__ */ freeze({
  "x402/exact/algorand": {
    coverage: "full",
    carrier: {
      signed: "the asset transfer's `note`: H's LCP string, the 77 ASCII bytes `lcp:sha256:` and H in 0x lowercase hex, all of H",
    },
    source: "lcp's client; the stock `@x402/avm` client writes its own note, and its payment is refused before anything moves",
    nonce: "single-use",
    broadcasts: "payee",
    read: {
      endpoint: ["indexer-rest", "algod-rest"],
      search:
        "Found by the transaction id, on the Indexer. Wherever the id is not found, and at an id consumed by another " +
        "transaction: where the option states a position, as issued, the walk of algod's msgpack blocks from its " +
        "round to the head, its end fixed at the head of the first call that shows the id can land in no later round, past which it reads only " +
        "where it cannot answer `failed` there, and " +
        "of the id's validity at or below it, each block held to its round, its genesis hash and " +
        "its recomputed transaction commitment, every entry's id computed and each note, inner ones included, compared " +
        "with H; where it states none, the payer's (`snd`) transactions on the Indexer from round 0, each note " +
        "compared with H. Each bounded a call and resumed at the position its answer carries.",
      history:
        "the blocks from the position the option states, as issued (`extra.legalContextPosition`, a round and its " +
        "block hash), which `reference` carries: the next round's block must name that hash as its `prev`, else " +
        "`unreadable`, `position-mismatch`; a round algod does not hold is `history-gap`, and a position above " +
        "algod's head is a range it has not reached, `pending`, `search-incomplete`, with range left; where the option " +
        "states none, the read has no position at issue and walks no block: the Indexer's listing from round 0, which " +
        "proves no absence",
      contracts: [],
      lapse:
        "the transaction id absent from every block of its validity through `lastValid`, read by the walk; read whole " +
        "to its end with no payer act for H found, `failed`, `instrument-unused`, and before `lastValid`, `pending`, " +
        "`instrument-live`. With no position at issue, the id is counted unconsumed only by the lookup and the Indexer's " +
        "listing, which prove no absence, so the read answers `pending`, `absence-unproven`, the listing read whole",
      life: {
        value: 1000,
        unit: "rounds",
        rule: "a signed payment is payable through its `lastValid` round, which lcp's client sets at most 1,000 rounds after its `firstValid`; no fixed rule turns rounds into seconds",
      },
    },
    destination: "`arcv` (the Indexer's `receiver`), recorded as observed and compared with the option's payee",
    asset: "`xaid` (the Indexer's `asset-id`), recorded as observed and compared with nothing",
    payer: "`snd` (the Indexer's `sender`); the signer is `sgnr` (the Indexer's `auth-addr`) where set, else `snd`",
    confirmed: "yes",
    agreement: {
      floor: "0",
      fee: "the settler, by fee pooling, where the option names `extra.feePayer`, fixed in what the buyer signs; else the buyer",
      feePayer: { may: ["settler", "buyer"], default: "buyer" },
      succeeded:
        "the transaction id is confirmed in a round, its note H and its signer not the payee; on a charge `arcv` is the " +
        "payee; on an agreement `arcv` is recorded and held to no account",
    },
    proves:
      "The payer's account authorized an Algorand asset transfer whose note is this ATR's hash in LCP string " +
      "form, with a key's signature, a multisignature or a Falcon signature, by the account's own key or the key " +
      "it is rekeyed to; a logic signature, or a transfer that names an asset sender, is no such act. The ledger " +
      "verified that authorization when it confirmed the transaction, which is final on confirmation, and the note " +
      "is on chain in it. Where the transfer moved an amount, zero included, the payer paid it to the account the " +
      "transfer names (`arcv`). As an agreement, it shows that this account signed the transfer carrying the hash. " +
      "It does not show that amount, asset or timing match the ATR's content.",
  },
});
