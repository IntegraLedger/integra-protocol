# Changelog

Every release of `@integraledger/lcp`, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). While the version is 0.x, a minor release may remove or
rename exports and pairing ids and change a function's arguments or answers; a patch release does not.
[Upgrading](../docs/upgrading.md) states each change a caller of 0.6.x makes for 0.7.0, what 0.6's patch releases
added, and each change a caller of 0.5.x makes for 0.6.0.

## [Unreleased]

### Added

- `@integraledger/lcp/legal-context-return`, `@integraledger/lcp/bounds` and `@integraledger/lcp/registry`: entry points
  that import no pairing. They give the return after an agreement (`servesOf`, `toLegalContextHeader`,
  `fromLegalContextHeader`, `LEGAL_CONTEXT_META`, `LegalContextReturn`, …), the resource bounds (`MAX_JSON_DEPTH`, …)
  and, as types alone, the registry's and the read's types (`Binding`, `Presented`, `Act`, …), each the name the root
  exports, which it still does. `BINDINGS` stays on the root.
- `MppEchoedChallenge` (`@integraledger/lcp/mpp`): a challenge as a credential may echo it, `MppChallenge` with `opaque`
  the base64url string or the object of its members. `issuedDigest` takes it, as it read both forms already; a caller
  holding an echoed challenge no longer casts it.
- `opaqueMembers` (`@integraledger/lcp/mpp`): the members of a challenge's `opaque`, in either form, as the package
  reads them. It was not exported, so a caller had no way to read the members of an echoed challenge's `opaque`.

### Changed

- Every Solana read that searches for H (the `status` of `x402/exact/solana`, `mpp/charge/solana`,
  `mpp/charge/solana/unsponsored`, `mpp/charge/usdc/solana`, `mpp/subscription/solana`, `x402/upto/solana`,
  `x402/batch-settlement/solana` and `mpp/session/solana/memo`, and `svmStatus` and `svmChannelStatus` of
  `@integraledger/lcp/svm`) answers `failed` where a search read whole proves absence, and `SVM_SEARCH_SHOWN` is `true`.
  `getSignaturesForAddress` lists every transaction the buyer signs, whoever pays the fee, writable or read-only, in a
  legacy, version-0 or version-1 message, succeeded or failed, its top-level Memo v3 and v4 instructions rendered, as
  solana-core 4.5.0-rc.1 lists them on Solana devnet (`test/fixtures/svm-search-devnet.json`). A lapsed blockhash is
  `instrument-unused`, a durable nonce another transaction advanced `instrument-consumed`, and the payer's own
  transaction landed with an error `transaction-failed`, where each answered `pending`, `search-incomplete`. The
  profiles state it, and the read kit runs the cases they declared while the search proved no absence.
- `x402/exact/algorand`'s `status` (`avmStatus`, `@integraledger/lcp/avm`) answers `failed` where a search read whole
  proves absence: the Indexer holds every transaction of the payer's in the rounds after a header it answers and pages
  them as the profile reads them, as Indexer 3.11.1-ndly2 and algod 5.1.1 answer on the Algorand TestNet
  (`test/fixtures/avm-search-testnet.json`). A lapse is `instrument-unused`, and an id landed as another act
  `instrument-consumed`, where each answered `pending`, `search-incomplete` (profile rule 16; the read kit runs them).
- `x402/exact/hedera` and `mpp/charge/lcp/hedera` answer `failed` where their search for H, read to a witness, proves
  absence. Each page names, beside the payer, an account whose creation, the newest at or before the mirror's latest
  timestamp, credits it; a page that lists that creation was answered by a view holding it, whichever replica answered,
  so the search no longer rests on a mirror answering every page from one view
  (`test/fixtures/hedera-witness-testnet.json`; `test/fixtures/hedera-search-testnet.json` shows that `account.id`
  selects a transfer in which the buyer appears only in `token_transfers`, and that a mirror holding a block holds every
  transaction in it). New and optional: `HederaReader.created`, `accountTransactions`' `witness` and
  `MirrorEntry.entity_id`; a reader without `created` is never read whole, as before. A deciding entry under the
  presented id that the id's read did not see holds the search before it.
- `MppCredential.challenge` (`@integraledger/lcp/mpp`) is `MppEchoedChallenge & { id: string }`: its `opaque` may be the
  object of its members, as `credentialOf` and `decodeCredential` already took it. A caller that reads
  `credential.challenge.opaque` as a string reads it with `opaqueMembers`; one that passes the echoed challenge where an
  `MppChallenge` is taken, such as a pairing's `reference` option, passes the challenge as issued, or casts one it holds
  in wire form.
- `mpp/charge/tempo/split-memo` and its push form: the search names its contracts, `currency`'s `TransferWithMemo` of
  the payer with memo H and the receive-policy guard's `TransferBlocked` with `currency` as its token, so an endpoint
  that refuses an `eth_getLogs` filter naming no address serves it; `bound` takes only a transaction whose
  `transferWithMemo` to `currency` carries H, so the search on `currency` is the whole search. A transaction that
  carries H only in another token's transfer is an act of another kind (`other-kind`), where it was the payment; what
  moved is still read from every log of the receipt. The MPP EVM charges, the EVM session's opening and the x402 EVM
  reads keep a filter that names no address, since their profiles count an act on another token as the pairing's own.

### Fixed

- The EVM and Tempo reads' log search, the Solana search's signature pages and the Algorand search's Indexer pages keep
  each page as it is read. A page that failed after others were read answered `unreadable`, and a position was kept only
  where the search reached its page bound, so a caller resuming read the same pages again and a node that serves fewer
  pages a call than the search needs, as a rate limit makes it, never reached the act. Such a page now ends the search
  there, `pending`, `search-incomplete`, its position where the next call resumes; a failure before any page was read is
  `unreadable` by its reason, as before. The profiles state it.
- The searches of the Sui, Starknet, Casper and Polkadot reads, the XRPL `account_tx` search, the TON wallet list, the
  Tron block ranges, the Cardano credential listing, and the Stacks and Concordium searches over the payer's numbers
  keep each page as it is read too: a page the node fails after a page before it was read ends the search there,
  `pending`, `search-incomplete`, at the position the search's bound gives, where it answered `unreadable`. On Tron one
  block over the byte bound is `too-large` only before any block was read. Aptos reads no pages, NEAR's one range call
  already held, and Stellar's cursor already did.
- `vectors/x402-exact-algorand.json` drops its `plant` section, which no test had read since the read moved to landed
  data.

### Documentation

- The rails and MPP guides and the binding page said the payer of `mpp/charge/xrpl`, `mpp/session/xrpl` and
  `x402/exact/xrpl` signs with a single key. Each read takes a single-signed or multisigned blob, as the sessions guide
  and the profiles state; the guides now say so.
- The buyer gate page's declines table lists every code `@integraledger/terms` 0.6.0 declines with, each with its rule
  in the buyer-gate profile.

## [0.7.0] - 2026-12-05

### Added

- `CloseAuthorizationTypedData` (`@integraledger/lcp/mpp`): the EIP-712 typed data of
  `CloseAuthorization(bytes32 channelId,uint96 cumulativeAmount)` under the `TIP20 Channel Reserve` voucher domain, one
  of the `eip712` requests a `WithinSigningRequest` may hold.
- `StellarLanded.transaction` (`@integraledger/lcp/stellar`): optional, the hash of the transaction the caller submitted
  for the payment, 64 lowercase hex digits, by which the `x402/exact/stellar/precondition` read is made.
- `TvmByRequest.byRequest` (`@integraledger/lcp/tvm`): optional, true where the `x402/exact/tvm` read is made by the
  request the reference names, its signed W5 request by `requestBodyHash`.
- `Eip3009Ref.byAuthorization` (`@integraledger/lcp/evm`): optional, true where the `x402/exact/eip155/eip3009` read is
  made by the authorization the reference names, its use on the asset.

### Changed

- `KeyAuthorizationUnsigned.complete` (`@integraledger/lcp/tempo`, the `build` of `mpp/subscription/tempo`) takes
  `accountSignature`, the payer's account's signature over the key authorization's `digest`: by the account's own key
  or, for a Tempo configurable account (`0x05`), by its owners' approvals.
- `XrplServer` (`@integraledger/lcp/xrpl`) has no `latest`: it states `validated`, `completeLedgers` and `networkId`.
  Every XRPL search of `account_tx`, on the payment read and on the read of a channel at coverage `none`, reads to
  `XrplServer.validated`, `validated_ledger.seq`, since `account_tx` serves validated ledgers only. A
  `PaymentChannelCreate` in a ledger not yet validated is not in that search, and a channel the validated ledger does
  not show reads `pending`, `not-found`. A transaction a `tx` answer shows in a ledger not yet validated, and the
  instrument read at the current ledger, are read at `current`, no mark. Profiles `x402-exact-xrpl` rule 13,
  `x402-upto-xrpl` rules 11 and 12 and `mpp/session/hedera-solana-xrpl` rule 3 state it.
- `XrplReader.tx`: a transaction the server knows that no validated ledger holds, answered with no metadata, is not
  found, with `searchedAll` false. rippled answers `tx` so for a submission it refused and keeps in its cache
  (`tefPAST_SEQ` where the payer had spent the sequence number, `tefMAX_LEDGER` where the payment had lapsed) and for
  one no closed ledger holds yet. Profile `x402-exact-xrpl`, rule 14, states it: the read decides by the payer's
  account, as for a transaction the server does not know, and the answer proves no absence.
- The Solana channel openings' read (`svmChannelStatus` and `svmOpeningStatus` of `@integraledger/lcp/svm`, the
  `status` of `x402/upto/solana`, `x402/batch-settlement/solana`, `mpp/session/solana/memo` and
  `mpp/session/solana/stock`) counts an `open` as paying the option's payee where the `open` gives the payee a share
  above zero basis points of what the channel pays out, read from the `open`'s accounts and distribution alone: as its
  payee, the third account, where the distribution's basis points sum below 10,000 and so leave the payee account a
  remainder, or as a recipient the distribution lists above zero basis points. The payment-channels program pays each
  listed recipient its basis points and the payee account the remainder (`payee_bps`), so an `open` naming the option's
  payee as its payee beside a distribution of 10,000 basis points to another account gives the payee nothing and names
  `other`. The deposit is not divided: what moved is the deposit the `open` names, one entry into the channel, its
  beneficiary the option's payee where the `open` pays it, else the distribution's first recipient above zero basis
  points, or the `open`'s payee where the distribution lists none above zero. The three profiles state the rule.
- `x402/exact/stellar/precondition`, `status`: where the reference names the transaction the caller submitted for the
  payment (`StellarLanded.transaction`), the read is made by it, not by the first act under H. A transaction that meets
  every test of the act asked about (it succeeded, carries H, is the payer's, of the act's kind, not one the caller
  gave, and for the act `payment` names the payee's account), did not consume the entry's nonce, and is not the one
  named is a second act of the payer under H: the answer does not settle on it or name it, and settles only on the act
  that consumed the entry's nonce, `pending` until one is found. A transaction for which a foreign reason holds, a
  payee-signed one among them, is named as a foreign item whether or not a transaction is named. A reference whose
  `transaction` is not 64 lowercase hex digits is `unparseable`. Two payments of one buyer under one H, the second
  submitted by the caller and named, read `settled` naming the second, `presented: "yes"`.
- `x402/exact/tvm`, `status`: where the reference is read by its request (`byRequest`), the read is made by that
  request, not by the first act under H. A listed run of the payer's W5 wallet that meets every test of the act asked
  about (it succeeded, carries H, is the payer's, of the act's kind, not one the caller gave, and for the act `payment`
  names the payee's account), did not run at the signed sequence number, and is not the request found by its body hash
  is a second act of the payer under H: the answer does not settle on it or name it, and settles only on a run at the
  signed number. A run for which a foreign reason holds, a payee-signed one among them, is named as a foreign item. A
  `byRequest` that is not a boolean makes the reference `unparseable`. Two payments of one W5 wallet under one H, each
  at its own sequence number, read `settled` naming the second's run, `presented: "yes"`, for the second's reference;
  the second not yet run reads `pending`. Profile `x402-exact-tvm`, rule 6, states it.
- `x402/exact/eip155/eip3009`, `status`: where the reference is read by its authorization (`byAuthorization`), the read
  is made by the authorization's use on the asset, not by the first act under H. H is the nonce, single-use only on the
  token it is used on, so the payer can sign it on a second EIP-3009 token. A use that did not consume the asset's
  nonce and meets every test of the act asked about (it succeeded, carries H, is the payer's, of the act's kind, not one
  the caller gave, and for the act `payment` names the payee's account), the payer's use of H on another token, is a
  second act of the payer under H: the answer does not settle on it or name it, whatever transaction the reference
  names. Two payments of one payer under one H, the first on another token, read `settled` naming the second's use on
  the asset, `presented: "yes"`, for the second's reference; the second not yet landed reads `pending`,
  `instrument-live`. A `byAuthorization` that is not a boolean makes the reference `unparseable`. A caller that does not
  read by the authorization is answered, as before, on the first act under H. Profile `x402-exact-eip155-eip3009`,
  rule 13, states it.
- `mpp/charge/tempo/split-memo`, `status`, pull and push: each hit of the search is tested against the act asked about,
  as profile rule 10 states. A hit that is not the act's own transaction (the one the credential names on push, or the
  one the caller gives), did not consume the act's value, is not the payment presented and meets every test of the act
  asked about is a second act of the payer under H: the answer does not settle on it or name it. Two charges of one
  payer under one H read `settled` naming the second's transaction, `presented: "yes"`, for the second's reference; the
  second signed and not yet landed reads `pending`, `instrument-live`. Before, the read settled on the first charge,
  `presented: "no"`. Profile `mpp-charge-tempo-split-memo` states it in rule 10, and in rule 14 names the two read kit
  cases whose answer settles on such an act: on pull, *an act carrying H that names no account and consumed nothing*
  on the act `agreement`; on push, *an act whose signed message differs in a member from the payment presented*.
- Profile `read-status`, rule 28: a pairing's suite skips a read kit case where the pairing's profile states that the
  case cannot arise there, or states the rule of its own by which its read answers the case otherwise; a case skipped
  without either statement fails. Profile `mpp-charge-tempo-split-memo`, rule 14, names its skipped cases under those
  two grounds: those that cannot arise on its ledger, and the two that arise and that its read answers by rule 10.
- `mpp/session/tempo` builds what the stock mppx 0.17.6 and 0.21.1 client and server take. Where draft-tempo-session-00
  differs, lcp follows the stock library: the draft's opening voucher is "the initial zero-amount voucher", its close
  payload carries one signature, and it defines no `source`. The profile `mpp/session/evm-tempo` rule 2 states these
  forms.
  - `build`'s opening signs its voucher at the challenge's `amount`, the request the opening pays, as mppx's client
    does (`createOpenPayload`'s `initialAmount`); the stock server refuses an opening voucher below it ("voucher amount
    is less than request amount"). A request whose `amount` is not a decimal is `mpp/request-malformed`, and a
    `deposit` below the `amount` is `mpp/input-malformed`, as mppx's client and server refuse it: this is the one deal
    value `build` compares.
  - `build`'s `funding.validBefore` is the challenge's `expires`, or the choice's `now` plus 240 seconds where that is
    earlier: Tempo's node refuses an expiring-nonce transaction whose `validBefore` is more than 300 seconds past the
    block's timestamp, and the choice is made before the funding is approved and signed, so the window is counted from
    it with a 60-second margin. A `now` that is not a non-negative safe integer is `mpp/input-malformed`.
  - `buildWithin`'s voucher and close carry `source`, the payer's DID, the opening transaction's sender, as mppx's
    client writes it on every session credential; the stock server refuses them without it ("credential source does
    not match channel").
  - `buildWithin`'s close on the v2 reserve has two requests, the final voucher and then
    `CloseAuthorization(bytes32 channelId,uint96 cumulativeAmount)` under the voucher's domain
    (`CloseAuthorizationTypedData`), and `complete` takes the two signatures in that order and writes the second as the
    payload's `closeSignature`, which mppx's credential schema requires and its `verifyCloseAuthorization` holds to the
    payer or the authorized signer; given one signature it answers `mpp/credential-malformed`. A v2 voucher, and a v1
    close, are one request.
  - A v1 session is built as a v2 one is, by analogy, its close excepted: no stock v1 server exists to confirm it
    (mppx 0.17.6's and 0.21.1's servers issue only `sessionProtocol` `v2`).
- Tempo's configurable account signature (type `0x05`, Tempo T14: `0x05` ‖ rlp([account, config, approvals])) is read
  as the account it names, unverified: as a transaction's sender (the `mpp/session/tempo` opening and the transactions
  its `status` reads, the Tempo split-memo charge, and the Tempo nonce and key-slot reads) and as a key authorization's
  signer (`mpp/subscription/tempo`), which Tempo's node includes once T14 is active (Moderato from 2026-11-24, mainnet
  from 2026-12-08), although stock mppx refuses a `0x05` key authorization. The owners' approvals and the account's
  stored commitment are not verified, as a keychain signature's key is not, and no fork is checked: the node decides.
  A `0x05` signature of any other form is `tempo/tx-malformed`, and so is an `mpp/session/tempo` opening whose
  `aa_authorization_list` holds an entry signed `0x05`, which Tempo's T14 upgrade notes state "isn't valid … in
  authorization lists".
- The Tempo split-memo charge (`mpp/charge/tempo/split-memo` and its push form) refuses, `tempo/tx-malformed`, a signed
  transaction whose `aa_authorization_list` holds an entry that is not a list of four items ending in a signature, or
  one signed with a keychain signature of type `0x03` or a configurable account signature (`0x05`), as the
  `mpp/session/tempo` opening does: Tempo's node refuses each such entry.
- `mpp/subscription/tempo`'s `proves`, and `mpp-subscription-tempo.json`'s copy of it, say that the payer's account
  signed the key authorization, with its root key or, as a configurable account (`0x05`), by its owners' approvals. The
  Tempo pairings' `payer` names a secp256k1 signature's signer, recovered; the address of the key a P256 or WebAuthn
  signature carries; or the account a keychain (`0x04`) or configurable account (`0x05`) signature names. A P256,
  WebAuthn, keychain or configurable account signature is not verified offline.
- Profile `x402-exact-casper` rule 10, and `CasperReader.nonceUsed`, state the key of the `used_nonces` item for
  `(from, nonce)`: `hex(blake2b-256(Key(from) ‖ u32le(len(nonce)) ‖ nonce))`, the lowercase hex of blake2b-256 over
  `from`'s tag byte and 32 bytes, the nonce's length as a u32 little-endian, and the nonce.
- Profiles `mpp/session/hedera-solana-xrpl` rule 2, `x402/upto/solana` and `x402/batch-settlement/solana` rule 5 state
  the act: an opening whose one top-level payment-channels instruction is its one `open`. A Solana channel opening that
  holds a `request_close` beside its `open` is no opening of the pairing: `mpp/session/solana/stock` reads it `failed`,
  `instrument-consumed`. The program executes such a transaction; whether the payee can still collect from it turns
  on the `gracePeriod` the `open` sets, which the read does not judge.
- Profile `x402-exact-sui`, rule 8: a passing simulation does not show that the transaction would succeed. Sui's
  simulation takes each owned input at its latest version and answers success for a transaction whose gas coin the
  buyer has since spent, which execution refuses; the rule has the settler also check that each object the
  transaction names at a version is still at that version.
- Profile `x402-exact-sui`, rule 8: a transaction already executed, which the buyer can do on the buyer-pays and
  gasless paths, is refused at verification and never settled, whoever presents it, since anyone can read its bytes
  and signature from the chain.
- A keychain signature (`0x04`) whose inner signature is a configurable account signature (`0x05`) is refused,
  `tempo/tx-malformed`, wherever a Tempo transaction's sender is read: lcp reads a keychain's inner signature only as a
  secp256k1, P256 or WebAuthn signature, so a payer whose transaction is signed so cannot pay under the Tempo pairings.
  Profiles `mpp/session/evm-tempo` rule 6 and `mpp/charge/tempo/split-memo` rule 9, the Tempo pairings' `payer`, the
  sessions guide and the reference's `tempo/tx-malformed` row state it.
- `mpp-session-tempo.json`: buyer B6's opening carries the voucher at the request's amount, 100, and its signature;
  `TS4.expectVoucherOpen` and `TS5.expectVoucherOpen` are the opening vouchers' digests. `buyer.json`: BW1's control
  voucher is 200, the opening's voucher, 100, plus the request's amount, 100, the voucher mppx's server takes next.

### Fixed

- The Hedera read's search for H (`hederaStatus`, the `status` of `x402/exact/hedera` and the MPP Hedera
  pairings) follows the `next` link of a page with no transaction: the Mirror Node pages an account in windows (60 days
  on the public mainnet mirror) and answers a window that holds none of its transactions with an empty page whose
  `next` link names that window's end. The search moved on only past entries it read, so it stopped there and answered
  the same position on every read. It now moves to the lower bound the link names, within the read's range and only
  forward, and answers that bound as its position where its pages run out.
- `exactAvm.build` writes the fee payer's fee as the sum of the fees the node's suggested parameters give, capped at
  5,000 microAlgos for each transaction of the group, 10,000 for the fee payer's payment and the buyer's transfer: the
  stock x402 facilitator's cap. A suggested sum above the cap, as at 18 microAlgos a byte (10,386), gave a group the
  stock facilitator refuses `invalid_exact_avm_fee_too_high`. Profile `x402/exact/algorand` rule 7 states it.
- `exactSvm.reference`, `uptoSvm.reference`, `batchSvm.reference` and `exactXrpl.reference` compare the presented
  `accepted` with the option leaving out a fixed list of members that may differ. On Solana each scheme's list is the
  one the stock `@x402/svm` server of that scheme declares as its dynamic fields: `exact`, `extra.recentBlockhash` and
  `extra.lastValidBlockHeight`; `upto`, those two and `extra.recentSlot`; `batch-settlement`, `extra.recentBlockhash`
  and `extra.recentSlot`, so a payment the stock resource server matched to the requirement it rebuilt for the paid
  request is not refused `x402/accepted-not-option`. On the XRP Ledger it is `extra.assetTransferMethod`
  `"ticketSequence"` in `accepted` where the option names no method, which the scheme lets a payment sequenced by a
  ticket declare. Every other member is compared, `extra.memo` among them.
- `pairingsOf` refuses a Tempo `subscription` challenge whose `subscriptionExpires` falls at or before Unix second 0
  (`unixOf` drops a fraction of a second), `mpp/request-malformed`: Tempo reads a key authorization expiry of 0 as no
  expiry, draft-tempo-subscription-00 requires an explicit expiry, and mppx's client and server both refuse it. The
  refusal is in the pairing's filter, which the reads apply to the echoed challenge too: `bound` and `reference`, and
  the reads built on them, refuse such a subscription with the same code, one already presented included.
- `parseChallenges` reads several challenges joined into one `WWW-Authenticate` value, as fetch's `Headers.get`
  returns a 402's lines, as mppx's `Challenge.deserializeList` does: the 8,192-character bound is on each `Payment`
  challenge, the size the MPP core draft asks a server to keep one under, and a value may hold up to
  `MAX_HEADER_BYTES` (65,536) characters.
- `exactTvm.build` signs `valid_until` as the stock client does: `now` plus `maxTimeoutSeconds` less 5 seconds, or plus
  half of a `maxTimeoutSeconds` of 10 or less rounded up, so a buyer whose clock runs a second ahead of the stock
  facilitator's is not refused `invalid_exact_tvm_payload_valid_until_too_far`. Profile `x402/exact/tvm` rule 2 states
  the formula, and `x402-exact-tvm.json`'s rows are signed by it at `fixed.now`.
- `exactStarknet.reference` reads a presented message's `Execute After`, `Execute Before` and each call's `To` and
  `Calldata` as a decimal string or a non-negative safe integer as well as hex, as starknet.js writes them and SNIP-12
  hashes them to the same value, so a payment starknet.js's own client built is not refused
  `starknet/typed-data-malformed`. A `Selector` is hex only, since SNIP-12 hashes any other string there as a function
  name. Profile `x402/exact/starknet` rule 3 states it.
- `exactEip3009.build` writes the authorization's `from` and `to`, and the typed data's addresses, as given when lower
  case and EIP-55 checksummed otherwise, as the stock client writes them (`getAddress`), so an option naming its
  `payTo` or asset in capitals gives a payment the stock facilitator verifies and typed data a viem wallet signs (viem
  refuses an all-capitals address). The shared EIP-3009 and Permit2 typed-data builders write every address the same
  way: the domain's `verifyingContract`, the token, the `spender` and each witness member of type `address`, and every
  builder that calls them takes that form: `exactPermit2`, `uptoPermit2` and `authCapturePermit2`, the
  batch-settlement deposit, and the MPP EVM charge and session opening. `exactGatewayBatched.build` writes its typed
  data's `verifyingContract`, `from` and `to`, and its authorization's `from` and `to`, the same way, so the signature
  is the one Circle's client makes for the option as given. Each MPP session voucher (the EVM and Tempo sessions'
  opening, later vouchers and the Tempo close authorization) writes its domain's `verifyingContract`, the challenge's
  `escrowContract`, the same way: a challenge naming it in capitals, or in a spelling that is not its EIP-55 checksum,
  gives typed data a viem wallet signs, over the same 20 bytes.
- `xrplChannelStatus` (`x402/upto/xrpl`, `mpp/session/xrpl/stock`) reads the reader's `server()` again after the
  channel's `ledger_entry`, holds the history to that answer and searches for the `PaymentChannelCreate` to its
  validated ledger, or the first answer's where that is later. On one server, whose validated ledger does not go back,
  the search so reaches the ledger the entry was read at, so a channel whose create validated between the read's first
  `server_info` and its `ledger_entry` is found, not answered a final `failed`, `before-position`. Behind a balancer
  whose second answer comes from a node behind the one that read the entry, the race stays, since `XrplChannelEntry`
  names no ledger. Each channel read makes two `server()` calls.
- `status` of the x402 and MPP pairings on EVM chains: the search position a `pending` answer returns is never past a
  transaction the search met in the logs whose receipt the endpoint then did not show (an endpoint whose calls are
  answered by nodes at different heads), and such a search is not read whole. Before, the transaction was passed over,
  the position was where the search's pages ended, and a caller resuming from it never met the transaction again.
- `stellarLocate` (`@integraledger/lcp/stellar`), and so the `x402/exact/stellar/precondition` read, gives a search
  that reaches `MAX_PAGES` the position just past what the reader's last cursor shows the RPC scanned, not the last event
  met: a search whose pages matched nothing gave no position, and a repeated read started over from `fromLedger`. A
  later page the reader fails to answer ends the search, not read through, at the position the pages before it reached.
- The XRPL read of a payment presented by its hash (`xrplStatus`, `xrplChargeStatus`) asks `tx` by the hash alone where
  the range from the issue ledger to the validated ledger is wider than 1,000 ledgers, which rippled refuses
  (`excessiveLgrRange`): every read made more than about an hour after the issue ledger was `unreadable`. The
  transaction counts only where its answer shows it validated in a ledger from the issue ledger to the validated ledger
  the read holds; not found by the hash alone is never a search read whole.

## [0.6.3] - 2026-11-20

### Added

- `SvmChoice.reader` (`x402/exact/solana`): with a reader of the option's network, `build` pays a Token-2022 mint whose
  `TransferHook` extension names a program. It reads the mint at `confirmed`, resolves the hook's extra accounts for
  `Execute` from the program's validation account as the spl-transfer-hook interface states them, and appends them,
  the program and the validation account to `TransferChecked`, at a compute unit limit of 400,000 where the choice
  names none. Without the hook's accounts Token-2022 refuses such a transfer, so no build paid one before. A list that
  does not resolve, or an account resolved that would sign, is the new code `svm/transfer-hook-unresolved`; a failed
  read is `svm/unreadable`. The profile's rule 9 states it; `test/fixtures/svm-transfer-hook.json` records a devnet
  transfer whose hook accounts the build reproduces.
- `x402MethodNetwork(network)` (`@integraledger/lcp/ap2`): the CAIP-2 id of the network an AP2 x402 method names. AP2's
  merchant and x402 credential provider write it as an x402 v1 network name (`base-sepolia`); the function maps such a
  name to `eip155:` and the chain id of `@x402/evm` 2.31.0's v1 table (`EVM_NETWORK_CHAIN_ID_MAP`, from
  `@x402/evm/v1`), gives an `eip155` CAIP-2 id as given, and answers undefined for anything else, so every reader of
  the method names its network as `ap2/checkout-mandate/x402`'s `reference` does. `reference` does not change.
- `requestHash(profile, params, request, resourceUrl)` (`@integraledger/lcp/lightning`): x402 Lightning's request hash
  (the scheme's Request Binding, `http:1` or `mcp:1`), as 64 lowercase hex digits, which `build` already computed from
  the buyer's intended request. A seller's server computes it from the request that will execute and writes it as the
  option's `extra.requestHash`, the invoice's `h` and the requirements it validates a payment against (profile
  `x402/exact/lnbtc/payment-hash`, rule 10). Its refusals are `build`'s: `ln/request-hash-mismatch` and
  `ln/request-binding-malformed`.
- `data.option.extra` (type `OptionData`, from the root): on each pairing whose option filter requires members of the
  option's `extra` to hold fixed values, those members and values, as the pairing's profile states them, so a resource
  server writes them into its option from the data: `x402/exact/polkadot/lcp-assets-remark`, `assetTransferMethod`
  `lcp-assets-remark`; `x402/exact/tron/lcp-trc20-memo`, `assetTransferMethod` `lcp-trc20-memo`;
  `x402/exact/stellar/precondition`, `assetTransferMethod` `lcp-precondition` and `areFeesSponsored` `true`;
  `x402/exact/tvm`, `areFeesSponsored` `true`; `x402/exact/xrpl` and `x402/upto/xrpl`, `areFeesSponsored` `false`;
  `x402/exact/eip155/permit2` and `x402/auth-capture/eip155/permit2`, `assetTransferMethod` `permit2`;
  `x402/exact/eip155/erc7710` and `x402/exact/eip155/erc7710-salt`, `assetTransferMethod` `erc7710`;
  `x402/exact/eip155/gateway-batched`, `name` `GatewayWalletBatched`; `x402/exact/lnbtc/payment-hash`, `paymentFlow`
  `upfront`. The profiles `x402/exact/eip155/permit2` and `x402/auth-capture/eip155` now state the `permit2` value their
  filters already required. No filter changes.
- `LCP_PRECONDITION` (`@integraledger/lcp/x402-exact-stellar`): `x402/exact/stellar/precondition`'s
  `assetTransferMethod`, `"lcp-precondition"`, beside Polkadot's `LCP_ASSETS_REMARK` and Tron's `LCP_TRC20_MEMO`.

### Changed

- `data.confirmed` is `yes` on 21 more pairings, each shown end to end by a recorded run on a test network, whose
  payment the pairing's `status` read as settled and as the payment presented, in a transaction that succeeded on its
  chain: `mpp/charge/evm/transaction`, `mpp/charge/evm/hash`, `mpp/charge/usdc/evm`, `x402/exact/eip155/permit2`,
  `x402/exact/eip155/erc7710`, `x402/exact/eip155/erc7710-salt`, `x402/upto/eip155/permit2`,
  `x402/auth-capture/eip155/eip3009`, `x402/auth-capture/eip155/permit2` and `x402/batch-settlement/eip155` (Base
  Sepolia); `mpp/charge/tempo/split-memo/push`, `mpp/session/tempo` and `mpp/subscription/tempo` (Tempo Moderato);
  `mpp/charge/solana`, `mpp/charge/solana/unsponsored`, `mpp/charge/usdc/solana` and `mpp/session/solana/stock`
  (Solana devnet); `mpp/charge/xrpl` and `x402/upto/xrpl` (XRP Ledger testnet); `mpp/charge/lcp/hedera` (Hedera
  testnet); `x402/exact/cardano/lock` (Cardano preprod). Profile `mpp/method/lcp`'s rule 33 records its run. No other
  member changes.

### Fixed

- The Solana channel openings' read (`svmChannelStatus` and `svmOpeningStatus` of `@integraledger/lcp/svm`, the
  `status` of `x402/upto/solana`, `x402/batch-settlement/solana`, `mpp/session/solana/memo` and
  `mpp/session/solana/stock`) reads the payee an `open` names, its third account, a seed of the channel's address: the
  deposit counts where that payee is the option's payee or the `open`'s distribution holds it. It read the distribution
  alone, so an `open` with no distribution, which `@solana/mpp` 0.7.0 composes for a session challenge with no
  `splits`, named no account and was never the sale. Every `open` names an account now: one whose payee is another
  account and whose distribution does not hold the option's payee names `other`. `Moved.beneficiary` and `Moved.to`
  keep 0.6.2's values, and on an `open` with no distribution are its payee, where they were absent and the channel's
  account. The read kit's case of an act of the pairing's kind that names no account is declared inapplicable to the
  four pairings, in their profiles.
- Every XRP Ledger read whose search runs through the payer's `account_tx` (the `status` of `x402/exact/xrpl`,
  `x402/upto/xrpl`, `mpp/charge/xrpl`, `mpp/session/xrpl` and `mpp/session/xrpl/stock`, and `xrplStatus`,
  `xrplChargeStatus` and `xrplChannelStatus` of `@integraledger/lcp/xrpl`) answers `failed` where a search read whole
  proves absence. `account_tx` lists every transaction of the payer's account, a delegated payment (`Delegate`) and an
  inner `Batch` payment among them, as rippled 3.4.1 lists them on the XRPL Testnet
  (`test/fixtures/xrpl-delegated-batch-testnet.json`). A payment that lapsed is `instrument-unused`, one whose
  sequence number or ticket another transaction took `instrument-consumed`, and a validated `tec` result
  `transaction-failed`, where each answered `pending`, `search-incomplete`; a stock session's channel the validated
  ledger shows whose create the search, read whole from the position, does not hold is `failed`, `before-position`.
  The profiles `x402-exact-xrpl` (rule 15), `x402-upto-xrpl`, `mpp-charge-xrpl` and `mpp-session-hedera-solana-xrpl`
  state it, and the read kit runs the cases they declared inapplicable while the search proved no absence.
- `x402/exact/starknet` takes an option of amount `"0"` on a token whose transfer of zero emits a `Transfer`, as the
  profile `x402-exact-starknet` (rule 24) states the agreement's floor: on Starknet Sepolia, STRK and USDC, each of
  whose `transfer(to, 0)` emits a `Transfer` of 0 (`starknet_simulateTransactions`,
  `test/fixtures/starknet-zero-transfer-sepolia.json`). `starknetFloor` (`@integraledger/lcp/starknet`) takes an
  optional `network` beside `asset` and answers 0 for those tokens on that network, 1 on any other and where no
  network is given, and refuses a network that is not Starknet's (`starknet/network-malformed`). The option filter
  refused `"0"` on every token.
- `polkadotStatus` (`x402/exact/polkadot/lcp-assets-remark`) reads a version 5 general transaction that
  `VerifyMultiSignature` signs on Polkadot Asset Hub (`0x45`, extension version 1, the variant `Signed`) as it reads a
  signed v4 extrinsic: its signer, era and account nonce, and its call. Such transactions land on Polkadot Asset Hub
  (block 23,351,613, index 2), and a payer can consume its account nonce with one; the search read each as an item it
  could not decode, so a range that held one was never read whole and its answer stayed `pending`,
  `search-incomplete`, and a payer's nonce consumed by one was never answered. Every other general transaction, and
  every one on Westend Asset Hub, whose runtime lists no signature extension, is still an item the search cannot
  decode. The profile's rule 8 states it; `x402-exact-polkadot-lcp-assets-remark.json` gains two status rows on that
  transaction.
- `mpp/session/tempo`: `build`'s v1 `tempo-call` funding carries `approve`, `{to, data}`, the currency's
  `approve(escrow, deposit)`, the opening transaction's first call before `call`, the escrow's `open`. The v1 escrow
  takes the deposit with the currency's `transferFrom`, so an `open` sent alone reverts with TIP-20's
  `InsufficientAllowance()`. A v2 funding is unchanged: the TIP-20 channel reserve takes the deposit without an
  allowance (profile `mpp/session/evm-tempo`, rule 2).
- `mpp/session/xrpl`: `buildWithin`'s voucher and close carry `source`, `did:pkh:xrpl:{network}:{address}`, naming the
  channel's payer, the opening's `Account`, as `build`'s opening credential does. The stock `xrpl-mpp-sdk`
  0.1.0-beta.4 channel server refuses a voucher or a close without it ("credential source is required") and holds its
  address to the channel's `Account` (profile `mpp/session/hedera-solana-xrpl`, clause 3).
- `mpp/subscription/solana` reads `@solana/pay-kit` 0.13.1's wire, the stock library whose activation the deployed
  subscriptions program runs (`@solana/mpp` 0.7.0's `subscribe` carries no `SubscribeData` and omits the merchant,
  which the program refuses). The request's `methodDetails` names the plan as `planAddress` and the program as
  `subscriptionProgram`, which is required and under which the activation's `subscribe` is read; `splits`, where
  present, is an array of objects each with a number `bps` and a key `recipient`. A request in the earlier form, with
  `planId` or without `subscriptionProgram`, is `mpp/request-malformed`. A `type="proof"` credential, the payer's
  reusable proof of the subscription, is within it: `channel.kind` answers `within` and `channel.ref` names its
  `subscriptionDelegation`. `mpp-subscription-solana.json`'s requests are in pay-kit's form, and its `live` row is an
  activation the chain ran on devnet (profile `mpp/subscription/solana`, rules 2 to 6).
- `mpp-session-tempo.json`: `fixed.escrowV1` is the v1 escrow deployed on Tempo Moderato,
  `0xe1c4d3dce17BC111181DdF716F75Bae49e61a336`, whose `ChannelOpened` is the event the profile reads and whose
  `computeChannelId` and `getVoucherDigest` give TS5's channel id and voucher; the earlier address logs another
  `ChannelOpened` and computes another channel id. The values that depend on it are recomputed, TS5 gains the
  opening's `approve` call and the escrow's answers to the opening with and without it, and L2 is a live v1 opening on
  that escrow. `mpp-challenge.json`'s v1 challenge without `chainId` names chain 4217's escrow.

## [0.6.2] - 2026-11-19

### Added

- An agreement option's served member (profile `legal-context-return`, rule 6) names a charge option `<slot>/<i>` for
  every ATR binding slot that holds charge options: `x402/<i>` (`accepts`) and `mpp/<i>` (`challenges`), as before,
  and `ack/<i>` (`paymentOptions`), `acp/<i>`, `ap2/<i>`, `card/<i>` and `ucp/<i>` (`options`), so a card or checkout
  sale offered an agreement as an x402 option or an MPP challenge names its card or checkout options. `servesOf` reads
  the new names, and takes the ATR's bytes as an optional second argument, `servesOf(option, atr?)`, against which it
  resolves each name: a slot that is not the ATR's binding slot, or an index not below the number of options that slot
  holds, is `return/serves-malformed`. `legal-context-return.json` gains a card ATR and its rows. A reader on 0.6.1 or
  earlier refuses the new names ([Upgrading](../docs/upgrading.md#within-06)).
- `@integraledger/lcp/mpp` writes and reads MPP's three HTTP fields, so a resource server writes and reads MPP's forms
  from this package: `encodeChallenge(challenge)` writes one challenge as a `WWW-Authenticate` field value, as the
  `mppx` SDK 0.17.6 writes it, and refuses one `parseChallenges` would not read back as the same members, or whose
  `header` is not `Payment-Authorization` (`mpp/challenge-malformed`); `decodeCredential(fieldValue)` reads the
  credential from an `Authorization` or `Payment-Authorization` field value, held to the shape every `bound` reads
  first (`mpp/credential-malformed`); and `encodeReceipt(receipt)` writes a successful response's `Payment-Receipt`
  field value (`mpp/receipt-malformed`), with the type `MppReceipt`. No existing export changes.
- `encodeCredential(credential)` and `decodeReceipt(fieldValue)` (`@integraledger/lcp/mpp`), the other halves of
  `decodeCredential` and `encodeReceipt`, so a buyer's client answers a challenge and reads the receipt with this
  package: `encodeCredential` writes the `Authorization` or `Payment-Authorization` field value as the `mppx` SDK
  0.17.6 writes it, leaving out the echoed challenge's `meta` and an empty `source`, and refuses a credential
  `decodeCredential` would not read back (`mpp/credential-malformed`); `decodeReceipt` reads a `Payment-Receipt` field
  value of at most `MAX_HEADER_BYTES` (65,536) bytes, canonical base64url without padding, and refuses one that does
  not decode to a receipt `encodeReceipt` writes (`mpp/receipt-malformed`).
- Four registry facts as data, beside the prose that states them. `data.agreement.feePayer` (`FeePayer`): the parties
  that may pay an agreement's fee (`FeeParty`: `buyer`, `settler`, `paymaster` or `none`) and the one that pays where
  the option names none, on every pairing whose payment can be an agreement, so a resource server can check the fee
  payer it declares against the pairing. `data.payeePreconditions`: what the payee's account must hold or be on chain
  before it can be paid, where the profile states it (`x402/exact/hedera`, `mpp/charge/lcp/hedera`,
  `x402/exact/polkadot/lcp-assets-remark`, `x402/upto/xrpl`). `data.read.chains`: the networks, as CAIP-2 ids, each
  contract the read names is deployed on, where the profile or the package states them, so an option on a network the
  contract is not on can be refused by data. `data.cardLike`: `true` on the card-like pairings, which are on no
  network a CAIP-2 id names, telling them from Lightning's, whose invoice is on an `lnbtc` network. The root exports
  the types `FeePayer` and `FeeParty`. No existing member changes.
- `MAX_ATR_BYTES` (1,048,576) and `MAX_SLOT_NAME_LENGTH` (64), from the root: the largest ATR `assemble` writes and
  the longest slot name it accepts, so a server sizes its own limits from them. `assemble`'s rules do not change.
- `suiFloor` (`@integraledger/lcp/sui`) and `starknetFloor` (`@integraledger/lcp/starknet`): the agreement's floor
  that each pairing's data gives as `rule`, as `cardanoFloor` gives Cardano's. `suiFloor` takes the option's gas path
  and, on the gasless path, the coin type's smallest transfer that Sui's protocol configuration lists, answering the
  larger of it and 1; `starknetFloor` takes the token and answers 1. A new code, `sui/floor-input`, refuses a gas path
  or parameter `suiFloor` cannot read.
- `cardanoInputs` (`@integraledger/lcp/cardano`): the inputs a transaction's body spends, as `<id>#<index>` in the
  body's order, read from the transaction's bytes with the Cardano reader's bounds, so a `CardanoReader` answers
  `inputAddresses` from an indexer that returns a transaction's CBOR.
- `Moved.contract` and `Moved.beneficiary`, optional: on a deposit into a contract, the contract it was deposited
  into, in the chain's own spelling, and the account that contract names as the payment's beneficiary, where it names
  one. `to` keeps every value it had; its documentation now states that on a deposit it is, as each pairing's profile
  states, the beneficiary or the contract, which the two new members name apart. `contract` is absent on a transfer.
  The reads that record a deposit set them: the MPP session openings on Tempo and EVM (the escrow; the channel's
  `payee`), `x402/auth-capture/eip155/*` (the escrow; the `PaymentInfo.receiver`), `x402/batch-settlement/eip155` (the
  channel contract; the channel's `receiver`), the XRPL `PaymentChannelCreate` reads of `x402/upto/xrpl` and the XRPL
  sessions (the channel's id; its `Destination`), the Solana channel openings of `x402/upto/solana`,
  `x402/batch-settlement/solana` and the Solana sessions (the channel's account; the payee the `open`'s distribution
  holds, else its first recipient), and the Cardano reads (a script's address in Bech32 for an output with an inline
  datum; on the Masumi lock, the seller its escrow datum names). The Hedera stock session opening records the
  beneficiary alone.
- `named`, optional, on `Named`, `Seen` and `ForeignItem`: the account an act names apart from what it moved. The read
  of `mpp/subscription/tempo` sets it to the activation's one recipient, the account the key authorization it carries
  lets its key pay. The profile `read-status` (rules 13 and 14) and each pairing's profile state what is recorded.
- `issuedDigest` from `@integraledger/lcp/card`, `@integraledger/lcp/ack` and `@integraledger/lcp/spend-permissions`,
  as every other surface's entry point exports it, so a seller or resource server that keeps only a digest of each
  option it issued tells whether what a buyer presents answers one of them. On `card` and `ack` it is SHA-256 over the
  RFC 8785 form of the option as issued, as on `acp`, `ap2` and `ucp`. On `spend-permissions` (profile
  `spend-permissions/eip155`, rule 9) it covers the members the resource server fixes at issue alone: `network`,
  `manager`, and the permission's `spender`, `token`, `allowance`, `period`, `start`, `end` and `extraData`, leaving
  out `salt` (H), `account` and `accepts`, so the offer as `advertise` takes it, the offer the `402` body places and a
  return of it on either route have one digest; any other value is `spend-permissions/option-malformed`.
  `spend-permissions-eip155.json` gains the rows.

### Fixed

- Every XRP Ledger read (the `status` of each XRPL pairing, and `xrplStatus`, `xrplChargeStatus`, `xrplOpenStatus` and
  `xrplChannelStatus` of `@integraledger/lcp/xrpl`) answers `unreadable`, `history-gap` where the reader rejects with
  `ReaderError` of kind `history`, as the EVM reads do, where it answered `transport`. `XrplReader` states when a
  reader rejects so: where the server refuses a call for ledgers it does not hold, as rippled on API version 2 refuses
  `account_tx` from a ledger below those it holds with `lgrIdxMalformed`. The caller then reads again through a server
  that holds the ledgers.
- `TonTx`'s `before` and `after`, and the profile `x402-exact-tvm`'s expiry read, state where a reader takes the
  account's status: TON Center v3's `orig_status` and `end_status`. A deploy's `account_state_before` states no
  status, so a reader that took it from there gave the expiry read's search no status before the deploy, and the
  search held there.
- `network` (`@integraledger/lcp/mpp`) gives a Hedera session challenge (`session` on `hedera`) its network from
  `methodDetails.chainId`, `hedera:mainnet` for 295 or none and `hedera:testnet` for 296, the network `sessionResume`
  reads, where it answered `mpp/network-unnamed`.

## [0.6.1] - 2026-11-18

### Added

- Every type that an exported function, type or pairing names is exported, as a type, from each entry point whose
  declarations name it, so a caller can name what it passes and what it gets, and the API reference defines every type
  it shows. No runtime export, and no existing name or shape, changes. From the root: `AptosPaymentPayload`,
  `AvmPaymentPayload`, `BatchPaymentPayload`, `CardanoPaymentPayload`, `CasperPaymentPayload`, `CcdPaymentPayload`,
  `ChannelKind`, `CloudflarePaymentPayload`, `DataMembers`, `ExecutorPayload`, `ExecutorPaymentPayload`,
  `HederaPayload`, `HederaPaymentPayload`, `IsNever`, `Named`, `NearPayment`, `NoneWhereNever`, `NonZeroDigit`,
  `PairingOn`, `PolkadotPayload`, `PolkadotPaymentPayload`, `PresentedOn`, `PushMode`, `StarknetPayment`,
  `StellarPaymentPayload`, `SuiPaymentPayload`, `Surface`, `SurfaceOf`, `SvmPaymentPayload`, `TronPayment`,
  `TvmPayment`, `UptoSvmPaymentPayload`, `X402Payment`, `XrplPaymentPayload`; from `@integraledger/lcp/ap2`:
  `EvmMark`, `EvmQuery`; from `@integraledger/lcp/aptos`: `AptosPaymentPayload`, `X402Read`; from
  `@integraledger/lcp/avm`: `AvmPaymentPayload`, `X402Payment`, `X402Read`; from `@integraledger/lcp/cardano`:
  `CardanoPaymentPayload`, `CardanoQuery`, `X402Read`; from `@integraledger/lcp/casper`: `CasperChoice`,
  `CasperPaymentPayload`, `CasperRefRead`, `X402Advertise`, `X402Read`; from `@integraledger/lcp/ccd`: `CcdChoice`,
  `CcdMark`, `CcdPaymentPayload`, `X402Advertise`, `X402Read`; from `@integraledger/lcp/evm`: `EvmMark`, `EvmQuery`,
  `EvmReadRefBase`, `HederaNetwork`, `Signed`, `X402EvmRefBase`; from `@integraledger/lcp/hedera`: `ExecutorPayload`,
  `ExecutorPaymentPayload`, `HederaQuery`, `HederaVoucherTypedData`, `X402Payment`, `X402Read`; from
  `@integraledger/lcp/lightning`: `X402Advertise`, `X402Read`; from `@integraledger/lcp/mpp`: `ChannelKind`,
  `ChargeRefBase`, `EvmMark`, `EvmQuery`, `GatewayChargeChoice`, `HederaNetwork`, `HederaQuery`,
  `HederaSessionUnsigned`, `HederaVoucherTypedData`, `MppIntent`, `MppSessionOpeningRef`, `NearIntentsRef`,
  `RailSessionChoice`, `Seen`, `SessionWithinUnsigned`, `Signed`, `SolanaChargeChoice`, `SolanaChargeUnsigned`,
  `StacksChargeChoice`, `StockQuery`, `XrplQuery`, `XrplSessionUnsigned`; from `@integraledger/lcp/near`: `Answer`,
  `NearChoice`, `NearPayment`, `X402Payment`, `X402Read`; from `@integraledger/lcp/polkadot`: `PolkadotMark`,
  `PolkadotPayload`, `PolkadotPaymentPayload`, `X402Payment`, `X402Read`; from `@integraledger/lcp/spend-permissions`:
  `EvmMark`, `EvmQuery`, `EvmReadRefBase`; from `@integraledger/lcp/starknet`: `StarknetPayment`, `StarknetRefRead`,
  `X402Payment`, `X402Read`; from `@integraledger/lcp/stellar`: `StellarPaymentPayload`; from
  `@integraledger/lcp/sui`: `SuiMark`, `SuiPaymentPayload`, `X402Read`; from `@integraledger/lcp/svm`:
  `SvmInstruction`; from `@integraledger/lcp/tron`: `TronChoice`, `TronMark`, `TronPayment`, `X402Payment`,
  `X402Read`; from `@integraledger/lcp/tvm`: `TvmChoice`, `TvmMark`, `TvmPayment`, `X402Payment`, `X402Read`; from
  `@integraledger/lcp/ucp`: `Option`; from `@integraledger/lcp/x402`: `BatchedAuthorization`, `BreadthBase`,
  `BreadthId`, `Eip3009Authorization`, `EvmMark`, `EvmQuery`, `Pairings`, `Permit2Authorization`, `X402Advertise`,
  `X402PairingId`, `X402Read`, `X402SchemePayload`; from `@integraledger/lcp/x402-batch-settlement`:
  `BatchPaymentPayload`, `CloudflarePaymentPayload`, `EvmMark`, `EvmQuery`, `X402Advertise`, `X402Read`; from
  `@integraledger/lcp/x402-exact-solana`: `SvmChoice`, `SvmPaymentPayload`, `X402Read`; from
  `@integraledger/lcp/x402-exact-stellar`: `X402Read`; from `@integraledger/lcp/x402-exact-xrpl`: `X402Read`,
  `XrplChoice`, `XrplPaymentPayload`, `XrplQuery`; from `@integraledger/lcp/x402-upto-solana`:
  `UptoSvmPaymentPayload`, `X402Read`; from `@integraledger/lcp/x402-upto-xrpl`: `X402Read`; from
  `@integraledger/lcp/xrpl`: `XrplQuery`.
- `StatusAnswer`'s and `Seen`'s `presented` member is written as its union, `"yes" | "no" | "unshown"`, so `Presented`
  at the root names only what a buyer presents.

### Fixed

- `mpp/session/hedera/stock` and `mpp/session/xrpl/stock` have `pattern.onChain` `false`, from `true`: the stock client
  opens the session itself and nothing it signs carries H, and `onChain` states that the settlement carries H or a value
  derived from it.
- `x402/batch-settlement/cloudflare`'s `data.proves`, and its profile's rule 5, no longer say that an agreement was
  signed before the payment: the pairing has no `agreementOn` and follows no agreement. The profile's rule 5 now quotes
  `data.proves` whole.
- Every pairing names its profile in `pattern.profile`: `mpp/charge` on `mpp/charge/evm/authorization`,
  `mpp/charge/evm/permit2`, `mpp/charge/evm/transaction`, `mpp/charge/evm/hash`, `mpp/charge/usdc/evm`,
  `mpp/charge/usdc/gateway`, `mpp/charge/card` and `mpp/charge/stripe`; `mpp/session/evm-tempo` on
  `mpp/subscription/tempo`; and `x402/exact/lnbtc/payment-hash` on that pairing. The vector files of the eight MPP
  charges and of `mpp/subscription/tempo` carry the same `profile` in their `pattern`.
- The Lightning payment-hash profile is `profiles/x402-exact-lnbtc-payment-hash.md`, named by its id as every other
  profile is, in place of `profiles/x402-exact-lnbtc.md`.

### Documentation

- The `spend-permissions/eip155` profile's rule 26 records that both routes have run on Base Sepolia
  (`eip155:84532`) and read `settled` at `finalized` with `presented` `yes`: the route `"transaction"` in transaction
  `0x5062e7014d8f52009a3ff7284b931ad19a7808baf179516406f24b550c5360c0` (2026-11-17) and the route `"signature"`,
  `approveWithSignature` submitted by the spender, in transaction
  `0xfc55d672c94a4c07fdff80c5124a065be2f616475455119bb22a2172dc685914` (block 60521753, 2026-11-18). The pairing's
  `confirmed` stays `yes`.

## [0.6.0] - 2026-11-18

### Added

- 19 pairings: `ap2/checkout-mandate/x402`, `card/mastercard-agent-pay`, `card/visa-vic`, `mpp/charge/lcp/hedera`,
  `mpp/charge/solana/unsponsored`, `mpp/charge/tempo/split-memo`, `mpp/charge/tempo/split-memo/push`,
  `mpp/session/hedera/stock`, `mpp/session/solana/memo`, `mpp/session/solana/stock`, `mpp/session/xrpl/stock`,
  `mpp/subscription/solana`, `spend-permissions/eip155`, `ucp/checkout/agent-signed`, `x402/exact/cardano/lock`,
  `x402/exact/eip155/gateway-batched`, `x402/exact/lnbtc/payment-hash`, `x402/exact/stellar/precondition` and
  `x402/upto/xrpl`. `BINDINGS` holds 77 pairings on eight surfaces; `spend-permissions` is the new one.
- Two entry points: `@integraledger/lcp/spend-permissions` (`spendPermissionsEip155`, the `Spend-Permission` header's
  codec and the read of the approval) and `@integraledger/lcp/x402-upto-xrpl` (`uptoXrpl`).
- Every pairing's `data`, typed `PairingData`: `coverage`, `carrier`, `link`, `source`, `nonce`, `broadcasts`, `read`,
  `destination`, `asset`, `payer`, `agreementOn`, `confirmed`, `agreement` and `proves`. `data.confirmed` is `yes` on
  the 19 pairings that something outside the package has shown as their profiles define them.
- The act: `build(choice, h, act?)`, `bound(presented, given?)` and `reference(presented, option, given?)` take the act
  `agreement`, and `agreementValue(h)`, from the root and `@integraledger/lcp/core`, gives the agreement's own value
  that an agreement carries where a payment carries H, on a pairing whose single-use value is H itself or its low bits.
- x402's HTTP headers, from `@integraledger/lcp/x402`: `PAYMENT_REQUIRED`, `PAYMENT_SIGNATURE`, `PAYMENT_RESPONSE`,
  `encodeHeader`, `decodePaymentRequired`, `decodePaymentSignature` and `decodePaymentResponse`; the commitment to an
  MCP tool call, `toolCallCommitment`; and `requestCommitment(r, fields?)`, whose `fields` commit to named request
  header fields by name and the SHA-256 of each value.
- The return after an agreement, from the root: `LEGAL_CONTEXT_HEADER`, `toLegalContextHeader`,
  `fromLegalContextHeader`, `checkLegalContextReturn`, `LEGAL_CONTEXT_META`, `LEGAL_CONTEXT_SERVES`, `servesOf` and
  `RETURN_VALUE_BYTES`.
- MPP's mapping to x402, `toX402`, the nonce an `mpp/session/evm` authorization opening signs,
  `evmSessionAuthorizationNonce`, and `hederaStockStatus`, from `@integraledger/lcp/mpp`.
- The resource bounds, from the root: `MAX_CHALLENGE_DEPTH`, `MAX_CHALLENGES`, `MAX_CREDENTIAL_BYTES`,
  `MAX_HEADER_BYTES`, `MAX_JSON_DEPTH`, `MAX_LINK_LENGTH`, `MAX_OPTIONS`, `MAX_REQUEST_BYTES` and
  `MAX_SIGNATURE_BYTES`; each rail entry point exports its own read bounds and the types its read takes and answers.
- The registry and read types, from the root: `Codec`, `Entry`, `Family`, `PairingData`, `Carrier`, `Coverage`,
  `AgreementData`, `ReadData`, `Act`, `StatusQuery`, `StatusAnswer`, `PendingReason`, `FailedReason`,
  `UnreadableReason`, `ForeignItem`, `ForeignReason`, `Moved`, `OtherAct`, `Life`, `EndpointKind`, `RecoverInput`,
  `LegalContextRecord` and `LegalContextReturn`.
- Rail functions: `cardanoFloor`; `checkPreimage` and `validateExactLnbtc` (`lightning`); `nearRequest`, `tronRequest`
  and `tvmRequest`; `starknetRecover`; `stellarPosition`, `parseStellarPosition`, `signedPayload`,
  `readSignedPayload` and `stellarRecover`; `svmOpeningStatus`; `keyAuthorizationDigest` (`tempo`);
  `xrplChannelStatus` and `xrplChargeStatus`; `checkoutJwt` (`ucp`).

### Changed

- `status` takes a query, `status(ref, reader, query)`: the act (`payment` or `agreement`), the finality asked for, and,
  where the caller has them, a final position the transaction must come after (`after`), the search position an
  earlier answer returned (`search`) and other acts under the same H (`others`). It answers `settled`, `pending`,
  `failed` or `unreadable`, with one `reason` of a closed list in place of `why`, what it read, on `settled` whether
  the act is the payment presented (`presented`), and the foreign items it met, as the profile `read-status` states. A
  read that did not complete answers `unreadable`, where it answered pending. Sui's `position` argument is the query's
  `after`, and Cardano's `depth` is its `finality`, a count of confirmations. Each rail's `…Status(ref, reader)`
  function changes the same way.
- `recover` takes `{ network, tx, option }` and the reader, and each rail's `…Recover(ref, reader)` function its
  `input` the same way.
- `reference` takes the option the payment answers: `reference(presented, option, given?)`.
- MPP: `place` and every MPP pairing's `advertise` take the challenge's position (0 to 31, each challenge of a sale its
  own; `null` for a Tempo subscription) and the act before the agreement URL:
  `advertise(doc, h, link, offer, position, act?, agreementUrl?)`. 0.5.x took the challenge's index in `doc`. An
  agreement challenge states `expires`, else `mpp/expires-required`. Each MPP `advertise` refuses another pairing's
  offer. `challengeBound(c, recorded)` holds the echoed id, whole, to the recorded one.
- `x402/exact/cardano`'s `advertise` takes `coinsPerUtxoByte`, the protocol parameter, before the agreement URL, and
  refuses a lovelace offer below the output's floor (`cardano/amount-below-floor`).
- `mpp/charge/usdc/gateway`'s `build` takes `{ challenge, sourceNetwork, burnIntentExpirationHeight, withdrawalDelay }`
  and writes the `maxBlockHeight` the burn intent signs; `complete` refuses a signed burn intent with another
  (`mpp/max-block-height-changed`).
- Visa TAP carries H in the `nonce` of the agent's `agent-payer-auth` message signature, or in the checkout path that
  signature covers, in place of an `lcp-hash` field.
- Stellar: `muxedFor(payee, position)`, `stellarLocate(q, reader)` and `transferEventTopics(buyer)`.
- `pattern` (`LcpPattern`) holds the binding pattern, the profile, `onChain`, `zeroPartyRecoverable` and
  `forwardIndexable`; `pattern.pattern` is absent on `x402/exact/starknet`.
- `assemble` refuses (`core/content-not-json`) party JSON that two JSON readers read differently: an object that
  repeats a member name, a number that overflows a double, or an integer beyond 2^53 - 1.
- `requestCommitment` refuses a method that is not an RFC 9110 token (`x402/request-target-invalid`).
- `engines.node` is `>=24.22.1`, from `>=24`. CI runs the tests on Node.js 24.22.1 and 26.

### Removed

- 9 pairings: `mpp/charge/hedera`, `mpp/charge/stellar`, `mpp/charge/tempo/memo`, `mpp/charge/tempo/push`,
  `mpp/session/hedera`, `mpp/session/solana`, `x402/exact/lnbtc`, `x402/exact/lnbtc/invoice-named` and
  `x402/exact/stellar`: the pairings whose payer signed only part of H, or whose stock client broadcast, and the two
  invoice-named Lightning forms.
- Exports, by entry point: `card` `TAP_FIELD`; `ccd` `ccdIdDigest`; `hedera` `chargeHedera`, `ESCROW_OPEN_SELECTOR`,
  and the types `HederaChargeChoice`, `HederaEvmReader` and `HederaSessionRef`; `lightning` `atrNamesInvoice`,
  `exactLnbtc` and `exactLnbtcNamed`; `mpp` `chargeHedera`, `chargeStellar`, `sessionHedera`, `sessionSolana`,
  `tempoMemo` and `tempoPush`; `near` `nearLapsed`; `polkadot` `polkadotLocate`; `stellar` `muxedId`; `svm`
  `sessionSalt`, `svmLocate` and `svmNonceMoved`; `x402-exact-stellar` `exactStellar`.
- `LcpPattern`'s `proves`, `buyerSigns`, `publicProof` and `canonical`, and the pattern `truncated-field`: read
  `data.proves`, `data.carrier.signed` and `data.coverage`. The pairing members `carrier` (read `data.carrier`) and
  `mpp/charge/hedera`'s `network`.
- 25 refusal codes, with the forms that returned them: `card/tap-field-malformed`, `card/tap-field-missing`,
  `card/tap-field-repeated`, `hedera/chain-id-unnamed`, `hedera/channel-id-mismatch`, `hedera/channel-log-not-found`,
  `hedera/not-final`, `hedera/reverted`, `ln/invoice-not-named`, `ln/no-legal-context`, `ln/not-this-pairing`,
  `mpp/modes-pull-only`, `near/no-relayer`, `polkadot/no-transfer`, `polkadot/range`, `stellar/carrier-occupied`,
  `stellar/read-first`, `stellar/tx-failed`, `svm/channel-mismatch`, `svm/proof-not-challenge`,
  `svm/signer-not-operator`, `svm/table-unusable`, `svm/version-not-built`, `xrpl/memos-not-carried` and
  `xrpl/multisigned`.

## [0.5.1] - 2026-11-16

- Reads version-1 Solana transactions, as the stock x402 client writes them, and writes the `upto` Permit2 nonce in
  decimal; refuses a Solana build whose `transactionVersions` does not admit version 0.

## [0.5.0] - 2026-10-24

- Runs on Node.js 24 (`engines.node` `>=24`, from `>=26.11.1`); the root exports MPP's id helpers `challengeH`,
  `challengeHash` and `challengeId`; MPP's EVM challenge hash frames the id and realm as a JSON array.

## [0.4.2] - 2026-10-16

- A TypeScript user without the optional `borsh` peer typechecks every entry point.

## [0.4.1] - 2026-10-16

- Every pairing's `broadcaster` and the `Broadcaster` type; `parseHost`, `domainToAscii`, `readUrl` and `FETCHED`; a
  rail's function without its optional peer refuses only at the step that needs the peer; `near-api-js` is no longer a
  peer dependency.

## [0.4.0] - 2026-10-15

- The earliest release tagged in this repository. Versions before it have no tag and are not recorded here.

[Unreleased]: https://github.com/IntegraLedger/integra-protocol/compare/v0.7.0...HEAD
[0.7.0]: https://github.com/IntegraLedger/integra-protocol/compare/v0.6.3...v0.7.0
[0.6.3]: https://github.com/IntegraLedger/integra-protocol/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/IntegraLedger/integra-protocol/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/IntegraLedger/integra-protocol/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/IntegraLedger/integra-protocol/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/IntegraLedger/integra-protocol/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/IntegraLedger/integra-protocol/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/IntegraLedger/integra-protocol/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/IntegraLedger/integra-protocol/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/IntegraLedger/integra-protocol/tree/v0.4.0
