# Changelog

Every release of `@integraledger/lcp`, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). While the version is 0.x, a minor release may remove or
rename exports and pairing ids and change a function's arguments or answers; a patch release does not.

## [0.8.0] - 2026-12-10

### Changed

- `failed` comes only from a search that proves absence (read-status rules 24 to 26). At coverage `full`, a `failed`
  answer for any reason but `before-position` states, as of the latest head the read reached, that the instrument
  presented can never pay and that no act asked about landed, under any single-use value, from the position given to
  that head. A search proves absence only through reads an endpoint answers with what the ledger holds or refuses: a
  read of state or of a block, the read of a value that is H's own carrier among them. A search through a listing that
  an endpoint can answer short without saying so, as a node behind the head or an index that leaves an entry out does,
  proves none however far it reads; nor does a search an index narrows to one asset, payee, token or single-use value,
  nor the read of a pairing whose profile states no search. Read to its end, each answers the new `pending` reason
  `absence-unproven` where it would answer `failed`: absence is not proven. `search-incomplete` states that the search
  has range left, that an item it could not decode stands, or that the value reads consumed and the transaction that
  consumed it is not found.
- The searches that prove absence: those of `x402/exact/eip155/permit2` and `x402/upto/eip155/permit2`, by the payer's
  Permit2 nonce bitmap read as state; of `x402/exact/starknet`, by the SNIP-9 nonce read as state and the one
  transaction that consumed it; of the XRPL payment reads, `x402/exact/xrpl`, `mpp/charge/xrpl` and `mpp/session/xrpl`,
  by the payer's account; and of `mpp/charge/usdc/stacks` where the caller gives no position. Every other search proves
  none, and its read answers no `failed` but `before-position`: the EIP-3009 reads (x402, and the MPP authorization and
  USDC charges), spend permissions, AP2's carried payment, the MPP Permit2 charge, the Tempo split-memo charge and
  subscription, the EVM and Tempo session openings, auth-capture and the EVM batch settlement, Stacks from a position
  given, and the reads of Solana, Algorand, Hedera, Sui, Cardano, Stellar, Casper, Polkadot, Tron, TON, Concordium and
  NEAR. Each pairing's profile states which of its searches prove absence, and by what reads.
- `instrument-live` comes only from a value a read proves unconsumed (rule 22), by a read of its state or of a value
  that is H's own carrier. A value a read counts unconsumed only because its search found nothing that consumed it
  answers `absence-unproven` where the search was read whole and `search-incomplete` where it was not: a Solana
  blockhash message, the Algorand and Hedera transaction ids, the Sui digest, the Cardano input the indexer shows
  unspent, the Tron transaction id and the TON W5 sequence number the index's `walletStates` gives. A Solana durable
  nonce is read from its account. The Algorand, Hedera, Sui and Tron reads search for H wherever the id is not found,
  its validity passed or not, and the Concordium read searches the sender's other numbers while the signed number is
  open, so that the payer's act under another single-use value is found while the one presented is still valid.
- Every act of the payer carrying H to the payee is the act, under whatever single-use value it spends (rule 7): one
  that meets the tests of the act asked about under another value than the instrument presented, as the payer's retry
  of a payment that did not land, is answered `settled`, `presented` `no`. The instrument presented tells the read only
  whether the payment presented can still land. Such an act is the payer's use of H on another EIP-3009 token, the MPP
  Permit2 charge's retry under another nonce, the Tempo split-memo retry under another nonce and the subscription's
  activation of another key, a Stellar act under another of the buyer's entries, a TON run at another sequence number,
  a Casper authorization under the act's nonce on another token package, whose `presented` compares the package, a
  Concordium token update of several transfers and an encrypted or scheduled transfer with a memo (tags 23 and 24), and
  the NEAR acts below.
- One order among several acts, the same on every pairing (rule 15). Of the acts read at the finality asked for,
  `decide` settles on the transaction the reference names (`Seen.referenced`), then on one whose `presented` is `yes`,
  then on the first that landed by ledger position; with none at that finality, it answers `below-mark` naming the
  first in the same order below it. Each read gives the acts it found by position and marks the transaction its
  reference names, where it names one; none chooses among them itself.
- A search across calls (rule 19). A call moves the search on where the position it answers is past the one it began
  from; a lookup made before the search, by the id or hash the reference names, moves it nowhere, though an act it
  finds is an act found. Whatever ends a search keeps what was read: a read the reader rejects, an answer out of the
  reader's form or over a bound, and an answer that shows the endpoint does not hold what the read asked, as a page from
  a node behind the range or a lookup of an item its own listing named, `history-gap`. Where the search moved on, the
  answer is `pending`, `search-incomplete`, at the read that ended it, and an act found answers as found. Where that
  read ended it at the position the call began from, the answer is `unreadable` by its reason, unless what was read
  settles the act, names it `below-mark`, or answers `before-position`. A search position also carries what the next
  call reads apart from the range, each with its own position: a transaction the search found, a read below the
  position given, a walk to the transaction that consumed the value; a failed read of one of them, where the position
  given holds it, ends the search where the call began. So a node that serves fewer reads a call than the search needs
  moves it on, and a fault no call passes is `unreadable` at the call that begins at it.
- An item a search cannot decode never holds its position (rules 5, 13 and 19). The search reads on past it, an act
  found anywhere in the range answers as found, and the search position carries the item in `undecoded`
  (`CarriesUndecoded`), so that each later call names it again without reading it; while one the caller did not give
  stands, no answer states absence. A read of an item that fails, answers out of form, or that the endpoint does not
  hold ends the search instead. A position whose `undecoded` is not a list of strings is `unreadable`, `unparseable`.
- Every search position is an object of its pairing's type, extending `CarriesUndecoded`, which a `pending` answer
  gives and the next call takes as it is; one out of its form is `unreadable`, `unparseable`. The EVM and Tempo, XRPL,
  Stellar, Hedera, Sui, Cardano, Stacks and NEAR reads take and give the new types (below); `CasperCursor` gains `set`
  and `skip`, `CcdSearch` `from` and `to`, `TronCursor` `skip` and `span`, `PolkadotCursor` `skip` and `instrument`,
  `TvmSearch` `until` and `again`, its `next` optional, and `SvmCursor` `to`. Where its pairing's profile states it, a
  search read to its end gives the position it reached, from which the next call reads what landed since and again
  what the ledger can still change.
- EVM and Tempo: a page the endpoint refuses or times out on is halved, and the position carries the span answered
  (`EvmCursor.span`); a search read to the latest head gives the block after the final head; the transaction that
  consumed the value is carried (`found`) and read again by its hash. On the eip155 reads a consumer at or before the
  position given is found by the pairing's logs read down from it, resumed across calls (`below`). On
  `x402/exact/eip155/permit2` and `x402/upto/eip155/permit2` an `UnorderedNonceInvalidation` is taken to have set the
  bit only where the bit reads unset at the block before it, and then answers `absence-unproven`, never
  `instrument-consumed`, since an earlier transaction of its block may have set it; the MPP Permit2 charge takes one
  only where the bit reads unset at its parent block. A spend-permission revocation is the consumer only where
  `isApproved` reads false after its block. `x402/exact/eip155/erc7710-salt`, whose level holds no single-use value,
  reads its search whole once it reaches the latest head: with no act found, `pending`, `not-found` where the reader
  showed its history by the block at the position given, its position the block after the final head, and
  `unreadable`, `history-gap` where the caller gives no position.
- Tempo: on a 2D nonce lane the search also reads the nonce precompile's `NonceIncremented`, and the subscription's
  search the keychain's `KeyAuthorizationWitnessBurned`; a consumer no log names is walked down from the block the
  value reads consumed at, and the position carries the walk (`EvmCursor.walk`), so each call resumes it. A transaction
  of that block whose signed bytes the node does not return ends the read, `history-gap`.
- XRPL: the payment reads count what each listed transaction of the payer's took from its account (a `Sequence`, a
  ticket, and a `TicketCreate`'s `TicketCount` more) and, where the answer would be `failed`, read the account's
  `Sequence` and `TicketCount` at the ledger before the issue ledger and at the ledger the instrument was read at: where
  both moved by exactly what was counted, the search proves absence, and otherwise the answer is `absence-unproven`.
  The search reads to the ledger the instrument was read at, resumes inside a ledger at rippled's marker, and carries
  the transaction that took the instrument (`XrplCursor`); a page that ends short of its range with no marker ends it,
  `history-gap`. A channel's create is found along its `PreviousTxnID` thread, each step lying before the step that
  named it, in an earlier ledger or earlier in the same one by `TransactionIndex` (`XrplLanded.index`, the thread
  position's `seq`): a step at or before the position answers `before-position`, and one that does not go back is
  `unparseable`. A payment presented by its hash alone is looked up by `tx` over ranges rippled serves, 16 a call, so it
  is shown absent at any age, and each position of its search carries the range the lookup found it in
  (`XrplCursor.looked`), from which the next call looks it up again. `XrplReader.accountInfo` takes a ledger index
  (`XrplLedgerName`) and gives `tickets`, `XrplChannelEntry` gives `previousTxn` and `previousLedger`, `XrplLanded`
  gives `modifiedChannels` and `index`, and `XrplPage.marker` is `{ ledger, seq }`.
- Stellar: the position is a `StellarCursor`, carrying the transaction that consumed the entry's nonce, which the next
  call reads again by its hash once the search reads through; a failed read of it ends the search where the call began
  (`history-gap` where the RPC answers `NOT_FOUND`). A search read through gives the last position of the latest closed
  ledger it read. An RPC behind the ledger the search asks ends it, `history-gap`.
- Solana: the single-use value is read first, and each page is asked with a `minContextSlot` at or past every slot the
  value was read at. Each page after a range's first lists again the last signature of the page before it, and a
  listing ends only where it lists a signature at or below the position given, so neither a node with less history nor
  an empty page for an unknown `before` (Agave below 4.0.0) reads as the listing's end. A pass reads the range below
  the handle first, and `SvmCursor.to` bounds the rest of the head range, so a node that serves one page a call moves
  the search on. A lookup that finds nothing reads no value (`SvmReader.transaction` answers `{ notFound: true }`), and
  at coverage `full` the read's history is its own listing, never `history-gap`. `SvmReader.signatures` takes no
  `until`.
- Algorand: a page from an Indexer whose current round is not past the round the search reads through ends the search,
  `history-gap`; a position whose `top` is not past its `through` is `unparseable`.
- Hedera: the search reads the payer's transactions to the mirror's latest consensus timestamp, each page naming beside
  the payer a witness's account: the newest account creation at or before the head that credits the account it
  creates, then an account the transaction at the head names. The position moves past the payer's own last entry,
  across a window that lists none, and to the head only where a page lists a witness. `HederaReader` requires `created`,
  `newest` and `accountTransactions`' `witness`; `MirrorEntry` has an optional `entity_id`. At coverage `none`,
  `x402/exact/hedera/transfer-executor` reads no lapse from a lookup that finds nothing: `pending`, `not-found` where
  the mirror holds records back to the id's valid start, and `unreadable`, `history-gap` otherwise.
- Sui: the position is a `SuiCursor`, the checkpoint the search reads after and, inside a range, its head and the
  `endCursor` of the last page read, of at most `MAX_SUI_CURSOR_LENGTH` (5,000) characters. A range for the sender
  filter that ends before the checkpoint the search reads after, and a digest not found where the endpoint states no
  such range, are `history-gap`.
- Cardano: the position is a `CardanoCursor`, a block and the count of its listed transactions already read, so
  `CARDANO_SEARCH_BOUND` stops a call at a transaction, inside a block too; the value at the block the security
  parameter below the tip is read before the search. A search read to the tip gives the first block above the final
  mark. An endpoint that names a height below the block the search resumes from ends it, `history-gap`. A payer whose
  address holds no payment credential, whose read makes no search, is read whole once its lookup by id is answered at
  the tip.
- Casper and Starknet: a page over `CASPER_MAX_PAGE_CALLS` calls or `STARKNET_MAX_EVENTS` events is read in steps
  across calls (`skip`), and Casper's bisection keeps the heights it read the item set and unset at. Casper's read of
  one package's nonce, read to its end, answers `absence-unproven`. On Starknet a nonce read answered
  `ENTRYPOINT_NOT_FOUND` reads no nonce, so past Execute Before the answer is `absence-unproven`.
- Polkadot: who an act ran as is read from `System.Remarked`'s sender, whoever signed the extrinsic and whatever its
  size. A call is decoded where the transaction extensions of the runtime that executed its block end
  (`PolkadotReader.runtime`, `state_getRuntimeVersion` at its parent), for Polkadot Asset Hub's `statemint` at every
  polkadot-fellows/runtimes release from v2.0.0 to v2.7.1 and eight Westend Asset Hub spec versions; under any other
  runtime an act whose call would decide is an item the search could not decode. A destination other than `Id` names
  no account. `PolkadotCursor.instrument` carries the signer's extrinsic at the signed nonce, and a stranger's
  extrinsics holding the remark add nothing to the position. An endpoint that does not hold a block asked, answers no
  record for an item, or does not locate the carried instrument, a search position past its head, and a record of
  another item at or below the finalized height end the search, `history-gap`.
- Tron: a range the node answers over the byte bound or not in the reader's time is asked again at half its width, the
  width carried (`TronCursor.span`). A link that fails at or below the solidified head, a node that names its head
  below what the read asks, and a range that begins above the block asked, as a pruned node answers, end the search,
  `history-gap`; a block a range leaves out is read alone unless the node names its head below it. A transaction that
  runs no contract code is read as java-tron answers it, with no receipt result (`TronInfo.result` optional,
  `TronInfo.failed` for a top-level `FAILED`), and each contract's owner from its own `owner_address`, so a TRC-10
  transfer carrying H is an act of another kind signed by the payer. `TronReader.block` gives `{ block }`.
- TON: a run whose Jetton transfer is in flight is carried in `again` and read again each call; a transaction at TON
  Center's finality 0 is out of the reader's form; a delivery the index never records, a page that answers another
  transaction than the one named, and a transaction without the account's state end the search, `history-gap`. A
  search read to its end gives its position, `top` the wallet's last transaction. An installed extension's plain
  comment carrying H is a foreign item. The request the reference names, found by its body hash, is `presented` `yes`,
  and rule 15's order settles on it first.
- Concordium: a block the node's state places the sender's number in that does not list the sender's item, and a
  search position past the node's next number, end the search, `history-gap`. `CcdSearch.from` and `to` carry the
  range a number's bisection narrowed, so a call a probe ends keeps the probes it read.
- NEAR: the act a transaction holds is its delegate action, `Delegate` or `DelegateV2`, where it holds one, and
  otherwise the payer's own transaction, carrying H where one of its calls is an `ft_transfer` or `ft_transfer_call`
  whose memo is H, whatever else it holds. An `ft_transfer_call` is read as moving what its chain resolved with,
  `partial`, below the mark until that chain has run, through its own callback where it is not its receipt's last
  action; a NEP-245 `mt_transfer` carrying H is an act of another kind. A transfer's `place` is the receipt that ran it
  and the call's index. A key change a receipt caused (`NearKeyChange.receipt`) is named by a transaction whose outcome
  lists that receipt, or ends the search, `history-gap`, as a node behind the search and a carried consumer whose
  transaction the node no longer gives do. `NearOutcome` gives the signed `transaction`, and its `receipts` are
  `NearReceipt`s, with `value`, `next`, `receiptIds`, `actions`, `inputDataIds` and `outputDataReceivers`. `recover`
  reads H from every act `status` takes as carrying it; an act whose transfers carry two different hashes is
  `near/ambiguous`.
- Stacks: the search reads every nonce the origin took through the nonce the Stacks node holds at the tip block
  (`StacksReader.accountNonce`, `/v2/accounts/<principal>?tip=<index block hash>`, a read of state; `tip()` gives
  `indexBlockHash`, and `lastNonce` takes a height). From nonce 0, where the caller gives no position, it proves
  absence; from a position given it proves none. `StacksCursor` carries, inside a nonce's fallback, the heights its
  bisection narrowed to, the page reached and the transaction found, which the next call reads first; one a
  reorganisation moved off the canonical chain starts that nonce's lookup again.
- MPP: `MppCredential<C extends MppEchoedChallenge = MppEchoedChallenge>`, its `challenge` `C & { id: string }`. A
  decoded credential, the default, may hold an object `opaque`; every `complete` returns `MppCredential<MppChallenge>`,
  whose challenge passes as a `reference` option as it is. `issuedDigest` takes an `MppEchoedChallenge`.
- MPP: every pairing's `reference` holds the echoed challenge, read in wire form, to the option one way (profile
  `mpp/charge` rule 17): its `id` and each member MPP binds the id to, `realm`, `method`, `intent`, `request`,
  `expires`, `digest`, `header` and `opaque`, `request` and `opaque` compared by their decoded members; `description`
  is not compared. An option that is not a challenge is `mpp/challenge-malformed` on every pairing, and
  `mpp/session/hedera/stock` takes the challenge with its id. `decodeCredential` and `credentialOf` refuse an object
  `opaque` that is not a map of strings of at most 8 KiB, `mpp/opaque-malformed`, and `encodeCredential` writes an
  object `opaque` as its base64url.
- `mpp/charge/tempo/split-memo` and its push form: the search names its contracts, `currency`'s `TransferWithMemo` of
  the payer with memo H and the receive-policy guard's `TransferBlocked` with `currency` as its token, so an endpoint
  that refuses an `eth_getLogs` filter naming no address serves it. A transaction that carries H only in another
  token's transfer is an act of another kind (`other-kind`).
- `STARKNET_MAX_TRACE_DEPTH` is 50, Starknet's `max_recursion_depth`. `MAX_SUI_BALANCE_CHANGES` is 5,461 and
  `MAX_SUI_COIN_TYPE_LENGTH` 42,112, Sui's own maxima. `TRON_BOUNDS.blockAnswerBytes`, 52,026,000, is the largest answer
  of one block the network takes, derived from java-tron GreatVoyage-v4.8.2.4, which a `TronReader`'s bound on an
  answer of one block admits. `POLKADOT_BOUNDS.extrinsic` bounds only the extrinsic presented, and `MAX_TVM_BOC_BYTES`,
  `MAX_TVM_CELLS`, `MAX_TVM_DEPTH` and `MAX_FT_TRANSFER_ARGS_BYTES` only a payment presented.

### Added

- `@integraledger/lcp/legal-context-return`, `@integraledger/lcp/bounds` and `@integraledger/lcp/registry`: entry points
  that import no pairing. They give the return after an agreement (`servesOf`, `toLegalContextHeader`,
  `fromLegalContextHeader`, `LEGAL_CONTEXT_META`, `LegalContextReturn`, …), the resource bounds (`MAX_JSON_DEPTH`, …)
  and, as types alone, the registry's and the read's types (`Binding`, `Presented`, `Act`, …), each under the name the
  root exports it by. `BINDINGS` and `pairingOf` are on the root alone.
- `absence-unproven`, a `PendingReason`, and `Seen.referenced` (`@integraledger/lcp/mpp`).
- `CarriesUndecoded` (the root and `@integraledger/lcp/registry`), and the search positions `EvmCursor` and `EvmWalk`,
  `XrplCursor`, `StellarCursor`, `HederaCursor` (also from `@integraledger/lcp/mpp`), `SuiCursor`, `CardanoCursor`,
  `StacksCursor` and `NearCursor`, each from its family's entry point; `NearReceipt`; `MAX_SUI_CURSOR_LENGTH`;
  `TRON_BOUNDS.blockAnswerBytes`.
- Reader members, each required: `HederaReader.created` and `newest`, `PolkadotReader.runtime`,
  `StacksReader.accountNonce`, `EvmReceipt.transactionHash`, `EvmTransaction.hash`, and the `hash` of
  `HederaStockReader.transaction`'s answer (`@integraledger/lcp/mpp`).
- `MppEchoedChallenge` (`@integraledger/lcp/mpp`): a challenge as a credential may echo it, `MppChallenge` with
  `opaque` the base64url string or the object of its members.
- `opaqueMembers` (`@integraledger/lcp/mpp`): the members of a challenge's `opaque`, in either form, as the package
  reads them.
- `MAX_CHALLENGE_MEMBER_BYTES` (`@integraledger/lcp/bounds`, the root): 8 KiB, the largest MPP `request` or `opaque`
  lcp reads or writes.
- The refusal code `near/ambiguous`.
- `vectors/read-status.json` holds the cases of the payer's act under another single-use value, of a search narrowed to
  one value read to its end, and of three `failed` reasons whose search, read whole through a listing, proves no
  absence. A profile names the cases its read answers otherwise by that fact (rule 28).

### Removed

- `SVM_SEARCH_SHOWN` (`@integraledger/lcp/svm`).
- `TvmByRequest` and the TON reference member `byRequest` (`@integraledger/lcp/tvm`).
- `Eip3009Ref.byAuthorization` (`@integraledger/lcp/evm`).
- `STARKNET_MAX_TRACE_INVOCATIONS` (`@integraledger/lcp/starknet`) and `MAX_APTOS_READ_ITEMS`
  (`@integraledger/lcp/aptos`).
- `NearReader.accessKeyChanges`, `PolkadotCursor.hits`, the `head` of `TronReader.block`'s answer, the `slot` of
  `SvmReader.transaction`'s not-found answer, and `SvmReader.signatures`' `until`.
- `vectors/x402-exact-algorand.json`'s `plant` section, which no test read.

### Fixed

- No bound of lcp's own stops a valid search or refuses a valid transaction where the chain admits more: a Starknet
  trace of up to 50 levels and any number of invocations, and a receipt whatever its events; Sui balance changes and
  coin types to Sui's maxima; Aptos events and write-set changes whatever their number; Cardano items nested deeper than
  64 levels; a Concordium token update of many operations, read one operation at a time; a Polkadot item of any size,
  its preamble read and its call decoded as far as its bytes go; TON message bodies to TON's own bound on a message,
  8,192 cells below the root and a cell depth of 1,024, in `status` and `recover`; NEAR function-call arguments to the
  protocol's 4,194,304 bytes, in the search and in `recover`; every page of a Stacks block, to the 41,943 transactions a
  block holds.
- A block holding more items than a node serves in a call, as a stranger can fill one, is read across calls, the
  position standing inside it (`CardanoCursor.skip`, `TronCursor.skip`, `PolkadotCursor.skip`, `NearCursor.read`,
  `StacksCursor.page`), and so is a Concordium number's bisection (`CcdSearch.from` and `to`). A TON body that opens
  with W5's signed op and is shorter than a signed request is no request, so a stranger's transfer holds no search.
- Every answer read by a transaction's hash is held to that hash: on EVM and Tempo each receipt and body, by
  `EvmReceipt.transactionHash` and `EvmTransaction.hash`; on XRPL each `tx` answer, whose server-named hash and blob
  hash must both be the one asked and whose blob must decode. An answer for another transaction is out of the reader's
  form, `unparseable`, and ends the read as a failed read does; `recover` refuses it `evm/unreadable`, and
  `mpp/charge/xrpl`'s `fetchPresented` `xrpl/unreadable`. The signed bytes the Tempo session, key-slot, nonce-walk and
  split-memo reads fetch by hash (`eth_getRawTransactionByHash`) are not held to it.
- An XRPL `tx` answer validated outside the range asked is not found in that range, so no payment validated before the
  issue ledger is settled on.
- Every MPP `reference` takes a credential whose echoed `opaque` is the object of its members, as mppx releases before
  0.6.4 write it.

### Documentation

- The rails, x402 and sessions guides state each read as the rules stand: a search through a listing proves no
  absence, an endpoint shown behind what a read asks ends it with `history-gap`, and every act of the payer under H is
  the act.
- Read-status rule 4 and `StatusQuery.after` state what a position given commits the caller to: any position at or
  below the chain as it stood when H was made is correct, and one above the act answers `failed`, `before-position`,
  which the read cannot tell from a real one.
- The upgrading guide is removed; the changelogs record each release.
- The rails and MPP guides and the binding page say that the payer of `mpp/charge/xrpl`, `mpp/session/xrpl` and
  `x402/exact/xrpl` signs a single-signed or multisigned blob.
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
  earlier refuses the new names.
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

[Unreleased]: https://github.com/IntegraLedger/integra-protocol/compare/v0.8.0...HEAD
[0.8.0]: https://github.com/IntegraLedger/integra-protocol/compare/v0.7.0...v0.8.0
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
