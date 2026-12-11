/** The data of the MPP pairings on EVM chains and Tempo, and of `usdc` on EVM chains and Circle Gateway. */
import { freeze } from "./freeze.js";

/**
 * The block walk of the profile `eip155-block-walk`, which the searches that reach every act carrying H make from the
 * first call that reads, at the final mark, that the instrument presented can land no more.
 */
const BLOCK_WALK_TEXT =
  " On a network the profile `eip155-block-walk` lists, through a reader with `headers`, `blockReceipts` and `raw`, from " +
  "the first call that reads, at the final mark, that the instrument presented can land no more, whatever its listing " +
  "did, the read walks the blocks from the block after the position the challenge states, as issued, to the latest head " +
  "of that call, its end: every header, linked, the first to the position's block, whose hash is held to the one the " +
  "position states, and the receipts of each block whose bloom may hold a log of the search, held whole to its receipts " +
  "root; read whole, the walk proves absence as of its end, and a `failed` answer states as `through` the lower of the " +
  "end and the final head. Beside the walk each call reads the listing to the latest head, which finds an act above the " +
  "end and is no condition of `failed`; a search position never resumes above the block after the final head, and " +
  "carries each act found above the final head, read first by the next call. A position whose block the chain holds " +
  "under another hash proves nothing: where no act is found, `unreadable`, `position-mismatch`. Where the challenge " +
  "states no position, no walk.";

/**
 * The position the challenge states, as issued, as the searches of the EVM charges and of the EVM session's opening
 * hold it (read-status rules 18 and 19): one above the reader's `finalized` block is a range the reader has not
 * reached, and none stated starts the listing at block 0, at its cost.
 */
const EVM_POSITION =
  " A position the challenge states above the reader's `finalized` block is a range the reader has not reached: no " +
  "search from it, and `pending`, `search-incomplete`, with range left, unless the lookup of the transaction the " +
  "reference names finds the act. Where the challenge states none, the listing reads from block 0, every block from " +
  "the chain's first block to the latest " +
  "head, at most 8 pages a call, read across calls, and proves no absence.";

/** What a `failed` answer of the read of a named transaction states as `through` (read-status rules 13 and 25). */
const EVM_THROUGH = " A `failed` answer states as `through` the latest head at the read.";

const AUTHORIZATION_SEARCH =
  "`[AuthorizationUsed, payer, nonce]` on every contract, a hit on another contract counted only where the payer's " +
  "signature verifies in that contract's own domain, one the read cannot decode or verify holding the search at it; a " +
  "cancellation by `[AuthorizationCanceled, null, nonce]` on the asset. From the position the challenge states, as " +
  "issued, to the latest " +
  "head, in pages of at most 10,000 blocks halved where the endpoint refuses one or times out on it, the position reached " +
  "returned." +
  BLOCK_WALK_TEXT +
  EVM_POSITION;

const NAMED_TRANSACTION =
  "No search: the transaction the seller names, read after the agreement the challenge states, its transaction's receipt " +
  "or its block's hash read beside it; with none stated or shown, `pending`, `agreement-unshown`. Where the challenge " +
  "states no position at issue, a transaction the lookup does not find is `pending`, `absence-unproven`; where it " +
  "states one above the reader's `finalized` block, `pending`, `search-incomplete`, with range left." +
  EVM_THROUGH;

const NARROWED =
  "it proves no absence: read to the latest head, it is read whole, and every answer that would be `failed`, " +
  "`before-position` included, is `pending`, `absence-unproven`";

/**
 * The position the challenge states, as the searches of the pairings that live on Tempo alone hold it (read-status
 * rules 18 and 19); what a `failed` answer of theirs states as `through` is the walk's (`BLOCK_WALK_TEXT`).
 */
const TEMPO_POSITION =
  " A position the challenge states above the reader's `finalized` block is a range the reader has not reached: no " +
  "search from it, and `pending`, `search-incomplete`, with range left, unless a read by hash finds the act. Where the " +
  "challenge states none, the " +
  "listing reads from block 0, every block from the chain's first block to the latest head, at most 8 pages a call, " +
  "read across calls, and proves no absence: `pending`, `absence-unproven`, where the read would answer `failed`, " +
  "`not-found` or `history-gap`.";

const TEMPO_SPLIT_SEARCH =
  "`[TransferWithMemo, payer, any, H]` on `currency`, and the receive-policy guard's `TransferBlocked` with `currency` " +
  "as its token topic, each receipt kept where its token is `currency`, its originator the payer and its memo H, one " +
  "that does not decode holding the search; each filter names its contract, and the search on `currency` is the whole " +
  "search for H, the split that carries H being a `transferWithMemo` call to `currency`, H in another token's transfer " +
  "an act of another kind; on a 2D nonce lane also the nonce precompile's `[NonceIncremented, payer, nonce key]`, the " +
  "use that took the value; from the block after the position the challenge states, as issued, to the latest head, in " +
  "pages of at most 10,000 blocks, " +
  "halved where the endpoint refuses one or times out on it, the position reached returned, read whole to the latest " +
  "head the block after the final head, carrying the transaction that took the value where it lies below it; each hit " +
  "tested against the act asked about: on pull the landed transaction's sender-signed fields hashed as " +
  "`expiringNonceHash` hashes them equal the presented transaction's, on push the transaction is the one the credential " +
  "names. A value read consumed at the final head whose transaction the search, read whole to the latest head, did not " +
  "find is found in the first block it reads consumed at, read down from the final head, and that block's transactions." +
  BLOCK_WALK_TEXT +
  TEMPO_POSITION;

const TEMPO_SPLIT_LAPSE =
  "the transaction's signed `validBefore`; one that signs none has no bound. The single-use value is the Tempo " +
  "transaction's own nonce, read by its nonce key at `finalized` and at `latest`, each at the last block below " +
  "`validBefore` once the head is past it: the expiring nonce's slot in the nonce precompile, a 2D lane's `getNonce`, " +
  "the protocol nonce's count. A reverted transaction of the payer's own is included and its nonce consumed";

const TEMPO_SPLIT_PROVES =
  "The ATR's hash is in the MPP Tempo charge challenge the payer answered: its id is the hash in base64url with the " +
  "challenge's position, and one of its splits carries the hash as its memo. The payer's own signed Tempo transaction " +
  "carries all of the hash as the memo of a `transferWithMemo` call, and the chain verified the payer's signature when it " +
  "executed the call. The record states \"paid\" where value moved, with the account it reached, and \"signed\" where " +
  "nothing moved. This does not show that amount, payee, asset or timing match the ATR's content.";

/** Tempo mainnet and Moderato, the networks mpp-charge-tempo-split-memo.md rule 2 names. */
const TEMPO = ["eip155:4217", "eip155:42431"];

export const EIP155_TEMPO_MPP = /* @__PURE__ */ freeze({
  "mpp/charge/evm/authorization": {
    coverage: "full",
    carrier: {
      signed: "the EIP-3009 `nonce`, `keccak256(JSON.stringify([id, realm]))`, a 256-bit digest over a preimage holding H",
    },
    source: "stock `mppx` 0.22.10 and pympp 0.31.0, deriving the nonce from the echoed challenge's `id` and `realm`",
    nonce: "single-use",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      search: AUTHORIZATION_SEARCH,
      contracts: ["the asset (`currency`, the EIP-3009 token)"],
      lapse:
        "`validBefore` (the challenge's `expires`): `authorizationState` false at a `finalized` block whose timestamp is at " +
        "or past it, and at the latest block, with the search of every contract read whole to the latest head",
    },
    destination:
      "the asset contract's own `Transfer` paired with `AuthorizationUsed`, never the system emitter's log Arc adds beside it; " +
      "its `to` compared on a charge with the challenge's `recipient`",
    asset: "that `Transfer`'s token, compared with nothing",
    payer: "the authorization's `from` (the authorizer)",
    confirmed: "yes",
    agreement: {
      floor: "0",
      fee: "the settler",
      feePayer: { may: ["settler"], default: "settler" },
      succeeded:
        "`status` 1 with `AuthorizationUsed(authorizer, nonce)`, the nonce derived from the challenge, paired with its " +
        "`Transfer`, recorded as what moved",
    },
    proves:
      "The payer signed an EIP-3009 transfer authorization whose nonce is keccak256 of this challenge's id and " +
      "realm, and the id is this ATR's hash in base64url with the challenge's position. The token contract " +
      "verified the signature when it executed the transfer, and the nonce is on chain as the nonce topic of " +
      "its AuthorizationUsed event. A holder of the ATR and the realm can confirm the hash from that nonce; " +
      "the chain alone does not reveal it. This does not show that amount, payee, asset or timing match the " +
      "ATR's content.",
  },
  "mpp/charge/evm/permit2": {
    coverage: "full",
    carrier: {
      signed:
        "the Permit2 witness's `challengeHash`, a digest over the challenge holding H; the permit's `nonce` is required to be the same value, and `bound` refuses a permit under another",
    },
    source: "lcp's client; no stock client writes it",
    nonce: "single-use",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      fallback: "json-rpc",
      search:
        "Every contract's `Transfer` from the payer, each hit counted only where its transaction carries the nonce or the " +
        "witness word of a challenge of the sale's issue on this pairing and chain, the chosen one's and each one the " +
        "caller gives `reference` as `issue`, in the Permit2 witness transfer whose owner is the payer, naming the hit's token " +
        "and recipient, what moved as the token logged it, of whatever amount, the bit of the call's own nonce set at its block " +
        "and unset before; such a call whose moves or bit the read cannot show, an item the search could not decode; a " +
        "cancellation by Permit2's `UnorderedNonceInvalidation` with the payer as owner; an " +
        "EIP-3009 use of the same nonce the token logged, the `authorization` charge of the same challenge, an act of " +
        "another kind. From the position the challenge states, as issued, to the latest head, in pages of at most 10,000 " +
        "blocks." +
        BLOCK_WALK_TEXT +
        EVM_POSITION,
      history: "an archive JSON-RPC endpoint for Permit2 state the node no longer holds",
      contracts: ["Permit2"],
      lapse: "`deadline` (the challenge's `expires`): the Permit2 bit unset at a `finalized` block past it, and at the latest block",
    },
    destination: "the `Transfer` from the payer in the hit's transaction; its `to` compared on a charge with the challenge's `recipient`",
    asset: "that `Transfer`'s token, compared with nothing",
    payer: "the Permit2 owner",
    confirmed: "no",
    agreement: {
      floor: "1",
      fee: "the seller's settler (the `spender`), with the seller's gas key",
      feePayer: { may: ["settler"], default: "settler" },
      succeeded: "as the `mpp/charge` profile states for `permit2`",
    },
    proves:
      "The payer signed a Permit2 transfer, single or batch, whose witness carries keccak256 of this " +
      "challenge's id and realm, and the id is this ATR's hash in base64url with the challenge's position. " +
      "Permit2 verified the signature when it executed the transfer; a batch's transfers all executed in that " +
      "one call. The witness is in the settlement transaction's calldata only as a hash, and no event carries " +
      "it. This does not show that amount, payee, asset, splits or timing match the ATR's content.",
  },
  "mpp/charge/evm/transaction": {
    coverage: "none",
    carrier: { signed: null },
    link: "none",
    source: "none: nothing in the signed ERC-20 `transfer` carries H, and `bound` answers `mpp/no-signed-place`",
    nonce: "single-use",
    broadcasts: "either",
    read: {
      endpoint: ["json-rpc"],
      search: NAMED_TRANSACTION,
      contracts: [],
      lapse:
        "none: a relayed transaction that never lands signs no bound, and the payer's account nonce is no evidence of a " +
        "lapse; never `failed` by lapse",
    },
    destination:
      "an asset contract's own `Transfer` in the named transaction to the challenge's `recipient`, never the system " +
      "emitter's log Arc adds beside it; for a reverted transaction, which moved nothing, the recipient of the `transfer` " +
      "call that is the transaction's own",
    asset: "that transfer's token, compared with nothing",
    payer: "the named transaction's signer, read for the test that the payee did not sign",
    agreementOn: "any",
    confirmed: "yes",
    proves:
      "An account signed an agreement carrying this ATR's hash on <network>, recorded in <transaction>. Where the " +
      "challenge names that transaction, on this payment's network, the read found it carrying the hash and signed by " +
      "the payer, and this payment no earlier than it. Where the challenge states a block, this payment came after it " +
      "and is not shown to come after the agreement: that the agreement had settled when the seller read that block, " +
      "and who signed the agreement, are the seller's statements. The payment is an ERC-20 transfer signed as a whole " +
      "transaction (`transaction`), or broadcast by its signer and named by its hash (`hash`), answering a challenge " +
      "whose id and opaque carry this ATR's hash. The payment transaction does not carry the hash; the read found that " +
      "the named transaction succeeded and moved a token to the challenge's recipient. This does not show that amount, " +
      "payee, asset or timing match the ATR's content.",
  },
  "mpp/charge/evm/hash": {
    coverage: "none",
    carrier: { signed: null },
    link: "none",
    source: "none: nothing in the signed ERC-20 `transfer` carries H, and `bound` answers `mpp/no-signed-place`",
    nonce: "single-use",
    broadcasts: "either",
    read: {
      endpoint: ["json-rpc"],
      search: NAMED_TRANSACTION,
      contracts: [],
      lapse:
        "none: never `failed` by lapse; while the named transaction is not found, `pending`, `not-found` where the reader " +
        "shows the history it would be in, and `pending`, `absence-unproven` where the challenge states no position",
    },
    destination:
      "an asset contract's own `Transfer` in the named transaction to the challenge's `recipient`, never the system " +
      "emitter's log Arc adds beside it; for a reverted transaction, which moved nothing, the recipient of the `transfer` " +
      "call that is the transaction's own",
    asset: "that transfer's token, compared with nothing",
    payer: "the named transaction's signer, read for the test that the payee did not sign",
    agreementOn: "any",
    confirmed: "yes",
    proves:
      "An account signed an agreement carrying this ATR's hash on <network>, recorded in <transaction>. Where the " +
      "challenge names that transaction, on this payment's network, the read found it carrying the hash and signed by " +
      "the payer, and this payment no earlier than it. Where the challenge states a block, this payment came after it " +
      "and is not shown to come after the agreement: that the agreement had settled when the seller read that block, " +
      "and who signed the agreement, are the seller's statements. The payment is an ERC-20 transfer signed as a whole " +
      "transaction (`transaction`), or broadcast by its signer and named by its hash (`hash`), answering a challenge " +
      "whose id and opaque carry this ATR's hash. The payment transaction does not carry the hash; the read found that " +
      "the named transaction succeeded and moved a token to the challenge's recipient. This does not show that amount, " +
      "payee, asset or timing match the ATR's content.",
  },
  "mpp/session/evm": {
    coverage: "full",
    carrier: {
      signed:
        "the channel `salt`, which is H; an `authorization` funding's EIP-3009 nonce is a digest over the channel's " +
        "parameters and H, and a `permit2` funding's witness carries the salt",
    },
    source: "lcp's client",
    nonce: "unshown",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      search:
        "the opening by its funding, the escrow emitting no event: an `authorization` by the currency's " +
        "`[AuthorizationUsed, payer, nonce]`, a `permit2` by every contract's `Transfer` from the payer to the escrow, each " +
        "transaction decoded for the escrow's `openWithAuthorization` or `openWithPermit2` calls, each call's signer its " +
        "`from`, from the position the challenge states, as issued, to the latest head. A call counts only where the " +
        "receipt shows the escrow ran it: " +
        "an `openWithAuthorization` by its token's `AuthorizationUsed` of its `from` and the nonce the escrow recomputes, an " +
        "`openWithPermit2` or `open` only as the transaction's own call to the escrow; a call carrying H or the funding's " +
        "nonce not shown so is an item the read cannot decode. The nonce is a digest over the payee and the token as well as H, " +
        "and a permit's nonce any unused value, so an index narrows each search to one token and payee, and " +
        NARROWED +
        "." +
        EVM_POSITION,
      contracts: ["the session's escrow", "the token (an `authorization` opening) or Permit2 (a `permit2` opening)"],
      lapse:
        "the funding's value, `authorizationState(payer, nonce)` on the currency or the payer's Permit2 bit at the nonce " +
        "it signed, read at the `finalized` block and at the latest block, against the `authorization`'s `validBefore` or " +
        "the `permit2`'s `deadline`; answered `pending`, `absence-unproven`, never `failed`, the search proving no absence",
    },
    destination: "the escrow's channel `payee`, recorded as the beneficiary and compared with the challenge's `recipient`",
    asset: "the channel's token, recorded and compared with nothing",
    payer: "the account the deposit moved from to the escrow",
    confirmed: "no",
    proves:
      "The ATR's hash is in the MPP session challenge this channel opened under: its id is the hash in " +
      "base64url with the challenge's position. The payer opened a payment channel whose salt is this ATR's " +
      "hash, so the channel id, keccak256 over the payer, payee, token, salt, authorized signer, escrow and " +
      "chain, commits to it. The payer signed that opening as an open call carrying the salt, an EIP-3009 " +
      "authorization whose nonce is MPP's hash over the channel parameters and the salt, or a Permit2 transfer " +
      "whose witness carries the salt. The seller read that the opening transaction succeeded and moved the " +
      "payer's deposit to the escrow, and that the escrow ran the open call as the transaction shows it: an " +
      "`openWithAuthorization` by its token's AuthorizationUsed of the payer and the nonce the escrow recomputes over " +
      "the channel parameters and the salt, or an `openWithPermit2` as the transaction's own call to the escrow. Its " +
      "salt is this ATR's hash, its payee is the channel's beneficiary, and the payer is the account its " +
      "authorization or permit is signed by, whose deposit moved to the escrow. This does " +
      "not show that amount, payee, asset or timing match the ATR's content. Each voucher in this channel " +
      "signs a commitment to this ATR's hash.",
  },
  "mpp/charge/tempo/split-memo": {
    coverage: "full",
    carrier: {
      signed:
        "the `memo` of the one `transferWithMemo` call to `currency` whose memo is H, the split `{recipient, amount: 1, memo: H}` " +
        "the challenge carries, in the Tempo transaction the payer signs; all of H",
      member: ["methodDetails", "splits"],
    },
    source: "stock `mppx` 0.22.10 and pympp 0.31.0, copying each split's `memo` from the challenge's `methodDetails.splits` into its transfer",
    nonce: "single-use",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      note:
        "an endpoint that answers `eth_getLogs` in ranges of up to 10,000 blocks, and " +
        "`eth_getStorageAt`, `eth_call` and `eth_getTransactionCount` at the blocks the value is read at",
      search: TEMPO_SPLIT_SEARCH,
      contracts: ["the asset (`currency`, the TIP-20 token the split moves)", "the receive-policy guard", "the nonce precompile"],
      chains: { "the nonce precompile": TEMPO },
      lapse: TEMPO_SPLIT_LAPSE,
    },
    destination:
      "every token transfer the transaction's calls make from the payer, each by its `Transfer` log; a charge pays where one " +
      "of them goes to the challenge's `recipient`",
    asset: "each of those transfers' token, compared with nothing",
    payer: "the transaction's sender, read from the signed bytes in their `0x76` form, whether a `0x76` or a `0x78` envelope carried them: a secp256k1 signature's signer, recovered; the address of the key a P256 or WebAuthn signature carries; the account a configurable account (`0x05`) signature approves the transaction for, its owners' quorum verified as Tempo's node verifies it; or the account a keychain (`0x04`) signature names, its approval, a primitive signature or a configurable access key's `0x05` signature, verified so. A P256 or WebAuthn signature, an owner's approval among them, is not verified offline, and neither an access key's authorization nor a configurable account's stored config is read",
    confirmed: "yes",
    agreement: {
      floor: "2",
      fee: "the resource server's settler under `feePayer: true`, the payer in the fee token under `feePayer: false`",
      feePayer: { may: ["settler", "buyer"] },
      succeeded:
        "the receipt's `status` is 1 for the act's own transaction, whose sender is the payer, a `source` the credential carries " +
        "naming the same account, and in it `currency` emitted `TransferWithMemo` from the payer with memo H, or, where the payee's " +
        "receive policy held that transfer, the guard's `TransferBlocked` receipt names `currency`, the payer and H; its recipient " +
        "recorded as observed",
    },
    proves: TEMPO_SPLIT_PROVES,
  },
  "mpp/charge/tempo/split-memo/push": {
    coverage: "full",
    carrier: {
      signed:
        "the `memo` of the one `transferWithMemo` call to `currency` whose memo is H, in the Tempo transaction the payer signed " +
        "and broadcast; or, where the payer's wallet landed the calls in a transaction of another type it signed and sent, " +
        "H in its signed bytes and the one transfer from the payer carrying H in `currency` its receipt shows; all of H",
      member: ["methodDetails", "splits"],
    },
    source: "stock `mppx` 0.22.10 and pympp 0.31.0, copying each split's `memo` from the challenge's `methodDetails.splits` into its transfer",
    nonce: "single-use",
    broadcasts: "payer",
    read: {
      endpoint: ["json-rpc"],
      note:
        "an endpoint that answers `eth_getLogs` in ranges of up to 10,000 blocks, and " +
        "`eth_getStorageAt`, `eth_call` and `eth_getTransactionCount` at the blocks the value is read at",
      search: TEMPO_SPLIT_SEARCH,
      contracts: ["the asset (`currency`, the TIP-20 token the split moves)", "the receive-policy guard", "the nonce precompile"],
      chains: { "the nonce precompile": TEMPO },
      lapse: TEMPO_SPLIT_LAPSE,
    },
    destination:
      "every token transfer the transaction's calls make from the payer, each by its `Transfer` log; a charge pays where one " +
      "of them goes to the challenge's `recipient`",
    asset: "each of those transfers' token, compared with nothing",
    payer: "the landed transaction's sender, read from its signed bytes: a secp256k1 signature's signer, recovered; the address of the key a P256 or WebAuthn signature carries; the account a configurable account (`0x05`) signature approves the transaction for, its owners' quorum verified as Tempo's node verifies it; or the account a keychain (`0x04`) signature names, its approval, a primitive signature or a configurable access key's `0x05` signature, verified so. A P256 or WebAuthn signature, an owner's approval among them, is not verified offline, and neither an access key's authorization nor a configurable account's stored config is read; for a transaction of another type than Tempo's, legacy, EIP-2930, EIP-1559 or EIP-7702, the account its signature recovers",
    confirmed: "yes",
    proves: TEMPO_SPLIT_PROVES,
  },
  "mpp/session/tempo": {
    coverage: "full",
    carrier: {
      signed: "the channel `salt`, which is H, in the `open` call to the escrow the payer signs; on the newer session protocol the descriptor carries it too",
    },
    source: "lcp's client under the stock method; stock `mppx` draws the salt at random, or uses a configurable-account signer's commitment, and never broadcasts, so its opening is refused",
    nonce: "unshown",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      search:
        "The escrow's `ChannelOpened` whose payer topic is the payer, under each protocol version's topic and whatever its " +
        "channel id, which commits to the token, the payee, the authorized signer and, on v2, the opening transaction's " +
        "expiring nonce hash, so that the payer's opening carrying H under any of them is met, each read by its salt, its " +
        "payee and its transaction's sender; on a 2D nonce lane also the nonce precompile's `[NonceIncremented, payer, " +
        "nonce key]`, the use that took the value." +
        BLOCK_WALK_TEXT +
        TEMPO_POSITION,
      contracts: ["the session's escrow", "the nonce precompile"],
      chains: { "the nonce precompile": TEMPO },
      lapse:
        "the opening's signed `validBefore`; its value, the opening transaction's nonce, is read by its nonce key at " +
        "`finalized` and at `latest`, each at the last block below `validBefore` once the head is past it; answered `failed`, " +
        "`instrument-unused`, once the block walk proves absence, and `pending`, `absence-unproven`, where the read makes no walk",
    },
    destination: "the escrow's channel `payee`, recorded as the beneficiary and compared with the challenge's `recipient`",
    asset: "the channel's token, recorded and compared with nothing",
    payer:
      "the sender of the Tempo transaction the payer signed, read from its `0x76` form (a secp256k1 signature's signer, " +
      "recovered; the address of the key a P256 or WebAuthn signature carries; the account a configurable account (`0x05`) " +
      "signature approves the transaction for, its owners' quorum verified as Tempo's node verifies it; or the account a " +
      "keychain (`0x04`) signature names, its approval, a primitive signature or a configurable access key's `0x05` " +
      "signature, verified so; a P256 or WebAuthn signature, an owner's approval among them, is not verified offline), " +
      "whether a `0x76` envelope or the " +
      "`0x78` envelope a stock signer sends when the seller pays the fee carried it, the `0x78` envelope's item 11 naming that sender",
    confirmed: "yes",
    proves:
      "The ATR's hash is in the MPP session challenge this channel opened under: its id is the hash in " +
      "base64url with the challenge's position. The payer signed a Tempo transaction whose one call to the " +
      "channel escrow opens a channel with this ATR's hash as its salt, and the chain verified that signature " +
      "when it executed the call. The escrow's ChannelOpened event names the channel, whose id commits to the " +
      "salt, and carries the salt itself, on the v1 escrow as on the TIP-1034 escrow. This does not show that amount, " +
      "payee, asset or timing match the ATR's content. Each voucher in this channel signs a commitment to this " +
      "ATR's hash.",
  },
  "mpp/subscription/tempo": {
    coverage: "full",
    carrier: { signed: "the key authorization's witness, the challenge `id`'s 32 bytes, which are H" },
    source: "stock `mppx` 0.22.10, from the challenge `id` lcp sets (the bare base64url of H)",
    nonce: "unshown",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      note:
        "an endpoint that answers `eth_getLogs`, and `eth_call` and `eth_getBlockByNumber` with its transactions at the " +
        "blocks the key slot is read at",
      search:
        "The account keychain's `KeyAuthorizationWitness` whose witness topic is H and whose account topic is the payer's " +
        "account, the one that signed the key authorization, from the block after the position the challenge states, as " +
        "issued, to the latest head; the search " +
        "leaves the account topic open, so that a witness log under another account is met and named a foreign item; and " +
        "the keychain's `KeyAuthorizationWitnessBurned` naming the payer's account and H, a burn of H. " +
        "A key slot read consumed at the final head whose transaction the search, read to the latest head, did not find is " +
        "found in the first block it reads consumed at, read down from the final head, as the payer's transaction there " +
        "whose key authorization names the key or " +
        "whose own keychain call authorizes it, its receipt deciding: a reverted activation whose key authorization " +
        "carries H and names the option's payee is never `failed`, the keychain keeping its key through the revert, and " +
        "any other that consumed the slot is `instrument-consumed` where the walk proves absence." +
        BLOCK_WALK_TEXT +
        TEMPO_POSITION,
      contracts: ["the account keychain"],
      chains: { "the account keychain": TEMPO },
      lapse:
        "the key authorization's signed `expiry`; one that signs none has no bound. The single-use value is the key slot " +
        "the presented key authorization names in the payer's keychain, `getKey(account, keyId)` at `finalized` and at " +
        "`latest`, consumed where it names the key or reads it revoked, together with H's burn mark for the payer, " +
        "`isKeyAuthorizationWitnessBurned(account, H)` at the same heads, consumed where it reads burned; the keychain " +
        "registers a key id once, whatever the transaction's result, and none whose expiry has passed",
    },
    destination:
      "the one account the payer's key authorization lets the key pay, read from the key authorization the landed " +
      "transaction carries, compared with the option's payee",
    asset:
      "every token transfer from the payer's account in the same transaction, the `currency` transfer among them, " +
      "recorded as what moved with its recipient, a transfer the receive-policy guard held as moved to the guard " +
      "(`nothing` where none)",
    payer:
      "the account that signed the key authorization: a secp256k1 signature's signer, recovered; the address of the key " +
      "a P256 or WebAuthn signature carries; or the account a configurable account signature (`0x05`) approves the " +
      "authorization for, its owners' quorum verified as Tempo's node verifies it; a P256 or WebAuthn signature, an " +
      "owner's approval among them, is not verified offline. It is compared with the witness log's " +
      "account topic",
    confirmed: "yes",
    proves:
      "The ATR's hash is the MPP subscription challenge's id, in base64url. The payer's account signed a " +
      "Tempo key authorization whose witness is this ATR's hash, with its root key or, as a configurable account " +
      "(`0x05`), by its owners' approvals, granting the seller's access key a per-period " +
      "limit. The chain verified that signature when the activation transaction registered the key, and the " +
      "account keychain's KeyAuthorizationWitness event carries the payer's account and this hash as topics. " +
      "The key authorization names one recipient the key may pay; what the same transaction transferred " +
      "from the payer's account, if anything, is recorded as what moved, with its recipient. This does not show " +
      "that amount, period, payee, asset or timing match the ATR's content.",
  },
  "mpp/charge/usdc/evm": {
    coverage: "full",
    carrier: {
      signed: "the EIP-3009 `nonce`, keccak256 of the JCS of `{id, method, realm, intent, requestHash}`, a digest over H",
    },
    source: "lcp's client; no stock library ships `usdc`",
    nonce: "single-use",
    broadcasts: "payee",
    read: {
      endpoint: ["json-rpc"],
      search: AUTHORIZATION_SEARCH,
      contracts: ["the asset (`currency`, the EIP-3009 token)"],
      lapse:
        "`validBefore`: `authorizationState` false at a `finalized` block at or past it, and at the latest block, with the " +
        "search of every contract read whole",
    },
    destination:
      "the asset contract's own `Transfer` paired with `AuthorizationUsed`, never the system emitter's log Arc adds beside it; " +
      "its `to` compared on a charge with the challenge's `recipient`",
    asset: "that `Transfer`'s token, compared with nothing",
    payer: "the authorization's `from` (the authorizer)",
    confirmed: "yes",
    agreement: {
      floor: "1",
      fee: "the settler",
      feePayer: { may: ["settler"], default: "settler" },
      succeeded: "as `mpp/charge/evm/authorization`, with the nonce derived from the challenge",
    },
    proves:
      "The payer signed an EIP-3009 authorization whose nonce is keccak256 of the JCS of this challenge's id, " +
      "realm and request hash, and the id is this ATR's hash in base64url with the challenge's position. The " +
      "token contract verified the signature when it executed the transfer, and the nonce is on chain in its " +
      "AuthorizationUsed event. A holder of the ATR, the realm and the request can confirm the hash; the chain " +
      "alone does not reveal it. This does not show that amount, payee, asset or timing match the ATR's " +
      "content.",
  },
  "mpp/charge/usdc/gateway": {
    coverage: "none",
    carrier: {
      signed: "the Circle Gateway burn intent's TransferSpec `salt`, a digest over the challenge `id`, which the payer signs and which is not public",
    },
    link: "h",
    source: "lcp's client",
    nonce: "unshown",
    broadcasts: "payee",
    destination:
      "the Gateway Minter's mint recipient, the TransferSpec's `destinationRecipient`, compared with the option's payee once " +
      "a run has shown it; not read until then",
    agreementOn: "any",
    confirmed: "no",
    proves:
      "The payer signed a Circle Gateway burn intent whose TransferSpec salt is keccak256 of the JCS of this " +
      "challenge's id and parameters, and the id is this ATR's hash in base64url with the challenge's " +
      "position. The signature is not verified here. The salt travels inside the TransferSpec that the " +
      "destination mint carries, and the Gateway Minter emits that TransferSpec's keccak256 hash; this record " +
      "reads no chain, and settlement is the seller's report. This does not show that amount, payee, asset or " +
      "timing match the ATR's content.",
  },
});
