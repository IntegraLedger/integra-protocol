# Changelog

Every release of `@integraledger/profile-facilitator`, the settler, with what an operator must act on. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package is 0.x: a minor release may change the
configuration, the answers or the storage.

## [0.8.0] - 2026-12-11

### Changed

- The peer dependency is `@integraledger/lcp` `~0.9.0`. The settler reads no position of its own: every read starts from
  the position at issue the option states, which lcp's `reference` gives from the option the payment answers as the
  seller issued it, so that a read whose option states one walks the chain's blocks where lcp's profiles give a walk,
  and one whose option states none reads as lcp states for a read with no position. `RecordNeeds.position`, the `from`
  a read was given, the record's `since` column and the `position-unread` entry are removed. The `polkadot` rail alone
  keeps, before it submits, where its search starts and the head it validated at, in the module's state. The settler
  serves no Tempo read.
- Each search position a read gives is stored and handed back whole, to every read of the payment; a body whose read
  refuses it as another payment's is read from its own option, and never replaces it.
- The answers the settler's own reads build state lcp 0.9.0's `rangeLeft` on every `pending`, always `false`, since
  none keeps a search position across calls, and `through` on every `failed`: the EVM escrow the block it read the
  escrow to, or the `finalized` block for a reverted named transaction, and the Solana `upto` claim the `finalized` slot
  it read the channel at. A read that names no head answers `pending`, `absence-unproven`. The auth-capture hold read
  `below-mark` while a gas-key transaction is unmined states lcp's `rangeLeft`.
- An escrow's capture, void or refund reads its events from the position at issue its requirements carry, the hold's;
  with none, by its own transactions alone.
- `viem` 2.58.10, the version lcp and `@x402/evm` 2.31.0 resolve, where the settler kept 2.57.4 beside it: every x402
  EVM verify and settle runs on one viem, as a test holds.
- The reads of what the chain sizes are each one request of the settler's transport (`requestWhileActive`), read whole
  for as long as the node keeps sending: no total deadline and no bound on the answer's size, failing as `timeout` only
  where no byte arrives for 5 seconds, before the answer begins or within it. They are the EVM reader's `headers`,
  `blockReceipts` and `raw`, and its receipt and transaction by hash, whose answers are no longer capped at 4 MiB nor
  asked again past the deadline; Solana's `getBlock`; and Algorand's algod reads. None starts once the read's deadline
  has passed, so a read overruns it by at most the answer it was reading. The EVM reader finishes the block whose
  receipts it read past the deadline: the receipt and signed bytes by hash of each of its transactions, which lcp's walk
  holds each receipt by, and each `eth_call` at that block or the one before it, by which lcp classifies them (Permit2's
  bitmap, an EIP-3009 token's domain, a payer's ERC-1271 answer), so a block whose receipts take the whole budget still
  passes or fails the check and has its transactions classified. An error names the node by its origin, and a failed
  connection by its error's code alone. The settler trusts its configured node for the size of what it answers. The
  README states it.
- `evm`: the reader serves lcp's block walk: `headers` by `eth_getBlockByNumber(n, false)`, 100 blocks a JSON-RPC batch;
  `blockReceipts` by `eth_getBlockReceipts`; and `raw` by `eth_getRawTransactionByHash`. A node's JSON-RPC error
  `-32601`, a method it does not serve, is a refusal of the call (`transport`), never history it lacks. Its `block`
  gives the block's hash, and refuses an answer with none as malformed. The module's `upto` admission hands lcp the
  requirements with the accepted amount, never the payment's `accepted`. It refuses an `exact` option that names a
  settlement on Tempo (`extra.tempoSettlement` or `extra.tempoSettlementBinding`), whose `payTo` is the deposit address
  of Tempo's facilitator, `invalid_payment_requirements`, before x402's class is asked.
- `xrpl` and `stellar`: the modules no longer write `fromLedger` into lcp's reference, and name the transaction of a
  payment that had already landed where its option states no position at issue. The XRPL reader answers a ledger's
  hash by its index (`ledger`), and its transaction lookup reports the validated ledger that holds the transaction
  (`ledger_index`).
- `near`: the reader implements `earliestHeight`, from `status`. `starknet`: the reader reads a block's hash by its
  number and an account's class at a block. `aptos`: the reader reads the block that holds a ledger version.
- `algorand`: the configuration loses `archival` and gains `algod`, the seller's archival algod, whose blocks lcp's walk
  reads (`GET /v2/status`, `GET /v2/blocks/{round}?format=msgpack`, the bytes as algod sent them, `null` for its 404),
  and `algodToken`, its API token, sent as `X-Algo-API-Token` and named by no log and no error. The reader caps no algod
  answer, a block's payset alone reaching 5 MiB; without `algod` its `head` and `block` reject.
- `hedera`: the mirror reader serves lcp's walk: `newestBlock` (`GET /api/v1/blocks?order=desc&limit=1`),
  `blockEndingBy`, `blocks`, 100 a page, and `transactionsIn`, 100 a page, oldest first. The module's validity reads the
  mirror's head from `newestBlock`, its `timestamp.to`.
- `polkadot`: the module keeps one reader for each node for the rail's life, so lcp parses each runtime's metadata once.
  The reader reads the runtime a state holds, at a block's parent for the runtime that executed it and at the block
  itself for `{ after: block }`: its version (`state_getRuntimeVersion`), its code hash (`state_getStorageHash` of
  `:code`) and its metadata, by `Metadata_metadata_at_version` at 16, else 15, where the version's `apis` name the
  `Metadata` API at version 2 or later, and otherwise by `state_getMetadata`, taking a metadata answer of up to 16 MiB;
  and a block's hash by its height (`chain_getBlockHash`). A node that answers it no longer holds a state ("State
  already discarded") answers null, which lcp reads `history-gap`; only the answer that a runtime has no
  `Metadata_metadata_versions` (code 4003) is read as a runtime below the API's version 2, and any other error rejects.
  `/verify` checks the transfer's asset, amount and `payTo` on the call as the network's metadata decodes it. The record
  keeps a payment's instrument for its era's period, no longer at most 4,097 blocks (lcp 0.8.0's
  `POLKADOT_BOUNDS.blockHashCount` plus one): lcp's read answers this pairing final only where the signer's nonce is
  spent, so a longer keep holds only a final row longer.
- `solana`: the reader reads a block (`getBlock` at `finalized`, `transactionDetails` `full`, encoding `base64`,
  `maxSupportedTransactionVersion` 255), answering `{ noBlock: true }` where the node answers it holds no block at the
  slot (-32001, -32004, -32007, -32009, -32014), and `getSlot`, which takes no `minContextSlot`. The module's validity
  reads `isBlockhashValid` itself.

### Fixed

- `solana`: the module no longer gives lcp's read the node's finalized slot read just before the claim. That slot lies
  above any transaction an earlier settle sent under the same H, a client retry's first among them, and a read given it
  answered a sale that transaction paid `failed`: `before-position` where its listing met the transaction, and, through
  lcp 0.9.0's walk, `instrument-unused` where the listing left it out. The read starts from the position at issue the
  option states; with none it lists the buyer's account to the end the node lists, settles on any act under H it
  finds, and walks no block.
- A payment the read shows landed (`below-mark`, `agreement-unshown`) is answered `settlement_pending` naming it, never
  refused, also where the class's checks refuse it and no claim is held.
- At coverage `none` (`x402/exact/aptos`, `x402/exact/hedera/transfer-executor`, `x402/upto/xrpl`), a class's success
  no longer makes the row final; lcp's read does, after the agreement the option states. `x402/upto/xrpl`'s read now
  reads lcp's channel read, and names the claim on every answer.
- `erc7710`'s owner-record removal no longer loses its write to the next sale and walks again: the records no longer
  grow with the sales on a slow node.
- `near`: a read passes the heights NEAR skipped, and settles a payment after one; a transaction's status and a block's
  key changes are read whole, whatever their size, and no payer's transaction can exhaust the settler's memory.

### Documentation

- The README and the settler guide state the position at issue and the agreement: one starting point per H, read in
  the background, on Solana from one `getLatestBlockhash`, on Cardano a block 2,160 deep (432 on Preview); coverage
  `none`; the settle steps, the record and its storage; and Blockfrost's closing dates (Preview on 2026-12-15, Preprod
  on 2026-12-30, Mainnet on 2027-01-31), with a Blockfrost-compatible API, such as Demeter's, or Koios in its place,
  over which `@x402/cardano`'s class sees no confirmation.

## [0.7.0] - 2026-12-10

### Changed

- A held claim's identical signed payment is sent again on the payment's own validity, read from the chain's state,
  never on how lcp's read classified the value. The core sends it again where it may be sent as signed (a single-use
  value not keyed by a digest, or a message its module marks resendable), lcp's read is `pending` and shows nothing of
  it landed (no `below-mark` answer naming a transaction), and the module's validity (`RecordNeeds.validity`) answers
  `open`: the bound the payer signed not passed at the chain's latest head (a blockhash, `validBefore`, a Permit2
  deadline, `LastLedgerSequence`, a last valid round, a TTL slot, an epoch, a mortal era, an expiry or a block height),
  and the single-use value unused where the chain keeps it in state the module reads. So a dropped payment that is still
  valid is sent again whatever reason lcp's read gives, `absence-unproven` and `search-incomplete` among them. Every
  module whose claims are sent again gives its validity: `evm`, `solana`, `xrpl` (`exact` and `upto`), `algorand`,
  `aptos`, `cardano`, `casper`, `hedera`, `lnbtc` (the invoice's own expiry), `near`, `polkadot` (the runtime's
  `validate_transaction`), `starknet`, `stellar`, `sui`, `ton` and `tron`. A module that gives none, or whose read of it
  fails, which goes to the operator log, sends nothing; `concordium` and the Hedera transfer executor are keyed by a
  digest and never sent again.
- The peer dependency is `@integraledger/lcp` `~0.8.0`, and every module answers through its reads. At coverage `full`
  lcp answers `failed`, but for `before-position`, only where its search proves absence, and otherwise `pending`,
  `absence-unproven`, which the settler holds live as it holds `search-incomplete`: the row stays open, and a repeat
  reads the chain again. So on a pairing whose search proves no absence, a payment that lapsed unused is never answered
  final.
- `evm`: the `exact` EIP-3009 read takes the payer's act under any nonce as lcp's read takes it, with no
  `byAuthorization`. A refused send where the payer's use of H on another token landed is final,
  `invalid_transaction_state` naming that use, and nothing more is sent. Of several acts, lcp settles on the
  transaction the row names, then on the payment presented, so a settle whose send the node took while its answer was
  lost answers success naming its own transaction.
- `erc7710`: a named redemption the node mined and reverted is never a failure of the sale: it moved and consumed
  nothing, and the delegation is left usable. The module answers lcp's read at both levels, composing nothing beside
  it, and while the redemption's block is above the finalized one the settle and every repeat answer
  `settlement_pending` naming it. Once the finalized chain shows it mined and reverted, read by its hash, the repeat
  that reads it so takes it out of the row, sending nothing, and is answered `unexpected_settle_error`; a success given
  on its receipt at the head is withdrawn (`success-withdrawn` in the operator log). The next repeat redeems the sale
  by a transaction of its own, once the simulation passes again, and its success names the one before in
  `extra.supersedes`. Each redemption the chain reverts costs the gas key its fee.
- `evm`: a channel refund the record names that the node mined and reverted is answered `settlement_pending` naming it
  on every repeat, at any depth, and nothing is sent again for its row, which stays live for as long as it is kept; a
  refund the finalized chain shows executed with the channel's `Refunded` is the success.
- `ton`: the read passes lcp's reference as it is; the payer's signed W5 request, found by its body hash, is `presented`
  `yes`, which lcp settles on first.
- `hedera`: the mirror reader gives lcp's search its witnesses: the account creations (`CRYPTOCREATEACCOUNT`, `success`,
  newest first, 100 a page), the newest transaction at or before a timestamp, and each account page with `account.id`
  given twice, the payer's and the witness's.
- `polkadot`: the reader gives the runtime that executed a block, `state_getRuntimeVersion` at the parent hash its
  `chain_getHeader` names, null where the node holds no block with that hash.
- `xrpl`: the node reader gives `account_info`'s `TicketCount` at a ledger by its index (0 where the account holds
  none), `account_tx`'s marker as rippled writes it, a channel entry's `PreviousTxnID` and `PreviousTxnLgrSeq`, the
  channels a transaction's metadata modified, and a transaction's `TransactionIndex` as `index`.
- `tron`: the reader bounds an answer of one block by lcp's `TRON_BOUNDS.blockAnswerBytes`, and an answer of more blocks
  by the node call bound; a call the node does not answer in time rejects as a `ReaderError` of kind `timeout`, so lcp
  asks the range again at half its width. A receipt lookup gives `result` only where the node gives `receipt.result`,
  none for a transaction that runs no contract code, and `failed` where the top-level `result` is `FAILED`. A block read
  alone names no head.
- `cardano`, `hedera`, `near`, `polkadot`, `stellar`, `sui`: the read takes back the search position an earlier live
  answer returned as lcp gave it (`CardanoCursor`, `HederaCursor`, `NearCursor`, `PolkadotCursor`, `StellarCursor`,
  `SuiCursor`).
- `solana`: the reader reads no `getSlot` before a `getTransaction`.

### Fixed

- `near`: a relayed payment settles. The reader reads a key change a receipt caused back to its transaction with
  `EXPERIMENTAL_receipt_to_tx` (nearcore 2.12.0 and later), the change's height as the hint; a node that does not read
  it back names none, and lcp names the change by a transaction it read whose outcome lists the receipt. A transaction
  named without its signer is read with each account that relays the seller's payments as `sender_account_id`.
  `EXPERIMENTAL_tx_status` is read whole: the signed transaction, its `Delegate` or `DelegateV2` action wherever it
  sits, each receipt's `SuccessValue` or `SuccessReceiptId` and `receipt_ids`, and from `receipts` each receipt's
  actions, `input_data_ids` and `output_data_receivers`. A gas key's nonce update is read as a change of that key.
- `near`: the range read of access-key changes stops after the block it read last once it holds a change and half its
  time has passed, leaving the other half to the transaction reads after it. A height with no block is one NEAR skipped
  where the node's status names its earliest block at or below it; a height above the node's latest block ends the
  range there, and at the range's start is history the node does not hold.
- `hedera`, the transfer executor: the record is looked up once, and lcp's read and x402's Phase 4 judge that one
  answer, the entry lcp's read decides on (nonce 0, not scheduled, not a rejected duplicate or a node's due-diligence
  failure). Phase 4 never passes a check on a read the mirror did not answer: a 404 on the contract result or on the
  fee payer's account is `unreadable`, `history-gap`, and an answer out of form `unparseable`, the instrument left live.
- `solana`: an `upto` claim is read as landed only where the instruction just before `settle_and_seal` is the ed25519
  precompile's, its data exactly the check of this claim's voucher in the one layout the payment-channels program takes:
  the authorized signer the payload names, the voucher signature presented, and the message over the channel, the
  claim's amount and the payload's expiry. A positive claim whose payload lacks those members is `unparseable`.
- `polkadot`: a submission the node refuses as `Already Imported`, `Temporarily banned` or `Outdated` is read through
  lcp's read, never answered `invalid_transaction_state` unread.
- `starknet`: the reader maps a trace one level past `STARKNET_MAX_TRACE_DEPTH`, so every level lcp walks reaches it
  and a deeper trace reads as deeper than lcp's bound.
- `stellar`: the read passes the stored search position back whole, so a search resumes from it.
- `evm`, `xrpl`: a node answer read by a transaction's hash that names another transaction fails the call
  (`eth_getTransactionReceipt`, `eth_getTransactionByHash`, XRPL `tx`, and the wait after an XRPL submit), so no module
  or lcp read takes another transaction's answer; the XRPL reader gives the hash the server names, never the one asked.

## [0.6.0] - 2026-12-05

### Added

- The record's `instrument` table has a column `submitted`, set just before the class's settle is called. Both new columns are
  created with the table.
- The record's `instrument` table has a column `fence`, the claim's fencing number: 1 at the claim, one more each time
  a settle takes the claim again. A settle names a transaction for the claim, takes one back and ends its hold only
  while the row's number is still the one it took the claim with. A settle whose hold lapsed and was taken by another
  leaves that settle's name in the row and its hold in place, so a repeat never finds the row naming nothing while
  another settle's send of the same bytes is out, and a third settle never takes the claim while the second is
  sending. A settle that watches a claim another settle holds ends no hold.
- `evm`: a network's `signer` may give `signTransaction` and `sendRawTransaction` (`EvmSender`) beside
  `FacilitatorEvmSigner`. `auth-capture` requires them (below).

### Changed

- The peer dependency is `@integraledger/lcp` `~0.7.0` (0.5.1: `~0.6.3`). Install `@integraledger/lcp@~0.7.0` beside
  it.
- Before a refusal that reads final, a settle reads its row again, and, where its wait left no time for the chain's
  read, the chain: a settle that paused past its hold, or lost the race to the claim, answers what they show (a final
  row as a final row is answered; a claim another settle took, pending naming what its row names or
  `unexpected_settle_error`; a final read by its answer), never a refusal of a payment another settle executed. A
  refusal at the check before the claim reads the row again too, and a claim made since is answered as a held one.
- A store call that fails inside the class's settle of a submission (the module's state, the fee meter's count, the
  naming write), which the class turns into a refusal carrying the database's text, is answered
  `unexpected_settle_error` where nothing was named, never that refusal: nothing was sent, and a repeat asks again.
- `evm`, `erc7710`: a success the class answers on one receipt at the head is given at once, and the row stays open,
  naming its transaction, until lcp's read shows the payment final on the finalized chain (a read made at once, for at
  most a second, or a repeat's). Until then a repeat reads the chain and answers what it shows: `settlement_pending`
  naming the transaction while its block is above the finalized one, or, where the chain does not hold it (a receipt
  from a node on another fork), what the existing rules give, the same signed payment sent again among them. A later
  success naming another transaction carries `extra.supersedes`, the transaction of the success given before; once
  final, a repeat is answered `invalid_transaction_state` naming the transaction, as before. The operator log has
  `success-superseded` and `success-withdrawn`.
- The README states whose finality the settler's is: its endpoint's, read from no second source. An operator puts
  behind one endpoint only backends that agree on every block at or below their `finalized` ones, and carries the risk
  of a chain whose `finalized` block its consensus does not make irreversible.
- `evm`: the read of an escrow message (`auth-capture`'s capture, void or refund) knows the escrow's hold and charge
  events by the topics its bytecode emits (the event's name and its parameters' types, no member's name): a hold or
  charge after the block read before the claim is replayed, where it was passed over.
- `evm`: an escrow message is not answered `invalid_transaction_state` for good while a transaction the settler signed
  for its call may have executed it or still may. The refusal is given only where one finalized block, read by its
  hash, shows of each such transaction that its nonce is not taken while the escrow's amounts let no call of the
  message execute any more, or that another transaction of the key took its nonce, or that it reverted; where the
  finalized chain shows one of them executed with the message's event, the answer is the success naming it; otherwise
  `settlement_pending` naming the row's transaction. A capture its own transaction executed after another capture of
  the payment was answered `invalid_transaction_state` for good where one lookup by its hash found nothing.
- `evm`: a transaction of an escrow message the node shows in a block while it answers no receipt for it is no longer
  read as held unmined: it is settled where one finalized block shows it at the gas key's nonce and the events of its
  block, read by that block's hash, hold the message's event by it.
- `evm`: where the block read before an escrow message's claim could not be read, the node's head is read again
  before the message's first signing and kept in the module's state, and nothing is signed where it cannot be read;
  the message's reads search from it. Such a row answered `settlement_pending` on every repeat once its amounts no
  longer stood.
- `evm`: a transaction of an escrow message the node dropped for a fee cap below the base fee is signed again at the
  same nonce with a replacement's fees, named in the row and sent, where the node shows none of the transactions
  signed at that nonce and its `pending` count shows none of the key there. Its same bytes were sent again and
  refused while the base fee stayed above their cap.
- `evm`: no replacement of an escrow message's transaction is signed whose own bound (gas limit times fee cap) is
  above the network's whole fee budget.
- `evm`: a repeat of an escrow hold (`auth-capture`'s authorize or charge) whose authorization the chain shows unused
  sends nothing while the node holds a transaction of the gas key unmined (its `pending` count above its `latest` one),
  as a repeat of a capture, void or refund does. It is answered `settlement_pending` naming the hold's transaction
  where the row names it, and `unexpected_settle_error` where it names none (the answer to the hold's send was lost).
- `evm`: where a network registers `auth-capture`, as the default scheme list (`exact`, `upto`, `auth-capture`,
  `batch-settlement`) does, its `signer` must give `signTransaction` and `sendRawTransaction`; the settler does not
  start with one that lacks either (`evm on <network>: auth-capture needs a signer that gives signTransaction and
  sendRawTransaction`). With viem: `signTransaction: async (r) => client.signTransaction(await
  client.prepareTransactionRequest(r))`, `sendRawTransaction: (r) => client.sendRawTransaction(r)`. A network that
  names `schemes` without `auth-capture` needs neither.
- `erc7710`: the module's signer gives `signTransaction` and `sendRawTransaction` (with viem:
  `signTransaction: async (r) => client.signTransaction(await client.prepareTransactionRequest(r))`,
  `sendRawTransaction: (r) => client.sendRawTransaction(r)`); the settler does not start without them
  (`erc7710 on <network>: the signer must give signTransaction and sendRawTransaction`).
- `erc7710`: `module_state` holds the module's signed redemptions, each removed once the finalized chain shows that
  redemption's receipt, by a later settle of the module that sends a redemption on that network, and kept otherwise, a settle that sends
  nothing included: one answered a success on a receipt at the head whose block the chain then drops, its nonce taken
  by another transaction of the key, is still read by a repeat, retired, and the sale redeemed by a transaction of its
  own, whose success carries `extra.supersedes`; its bytes are kept after that. It holds the sale each was signed for,
  removed once the key's transaction count at a finalized block, read by its hash, is above its nonce and the
  finalized chain shows what took that nonce, or was read eight times without showing it; for each network the keys whose records are listed, so that those of a
  key the settler no longer signs with are removed as its own are; a settle waits a quarter of a second at most for
  these removals, which go on beside its receipt wait; for each key on a network the
  list of those and the nonce below which nothing is sent; and, for each root delegator on a network, the redemption
  in flight. One transaction is one sale's payment after its receipt as before it: a sale whose signing gives another
  sale's bytes, or bytes at a nonce the finalized chain has passed, is answered `unexpected_settle_error` with nothing
  sent, and its repeat is redeemed by its own transaction.
- `erc7710`: a redemption whose buyer never asks again does not hold back other sales. One that never reached the node
  is sent again, the same bytes, by the settle of the next sale that signs those bytes; one the node holds unmined and
  underpriced is replaced at its nonce, by the module's rule for a replacement, by the settle or repeat of a sale that
  waits behind it. Either is done for the sale that owns the redemption, and its next repeat names a replacement in
  its row before it judges any redemption at that nonce. Where several were signed at one nonce and the node shows
  one mined, a repeat names that one in the row. A held redemption a key the settler no longer signs with signed is
  not replaced.
- A held claim is given to the class's settle again, or answered a success by what the chain shows of it, only for a
  payment of the body that claimed the row; another signature over it goes to the class's check. The record keeps the
  body's digest as the row's `body`. The body is what the module states makes two payments under one instrument one
  payment, and, where it states nothing, the payload with its requirements as presented, the signature among them.
- `stellar`: lcp's read is made by the transaction the module submitted, where the record holds one, and by the first
  act under H otherwise. A buyer who pays twice under one H (a wallet that signs again after `settlement_pending`),
  the second payment submitted by this settler, is answered success naming the second once it lands. A second payment
  this settler did not submit is answered `invalid_transaction_state` naming the first. The module keeps its
  transaction's hash in the record before it sends it, and takes it back out where the node refuses the send, so that
  a settler that stops before the send's answer still has its read made by that transaction.
- `ton`: lcp's read is made by the request the payment presents (`byRequest`), the payer's signed W5 request, which
  names it by its body hash before anything is sent. A buyer who pays twice under one H, each request at its own
  sequence number, is answered for the second by the second's run: success naming it once it lands, where the class's
  answer was lost or the settler stopped before it, and `pending` while it has not run. A payment at another sequence
  number never decides the second's answer.
- `evm` `x402/exact/eip155/eip3009`: lcp's read is made by the authorization the payment presents (`byAuthorization`),
  its use on the asset. A buyer who pays under one H on one EIP-3009 token and then on another, the nonce being
  single-use only on each token, is answered for the payment presented by its own use: success naming it once it lands,
  where the class's answer was lost, and the class's own answer while it has not landed. The payer's use of H on another
  token never decides the answer, and never makes the row final.
- `solana` `x402/upto/solana` and `x402/batch-settlement/solana`: the answers that rest on lcp's read of a channel
  opening follow lcp's rule for when an `open` pays the option's payee. The read counts the `open` only where it gives
  the payee a share above zero basis points of what the channel pays out: as the `open`'s payee, where the
  distribution's basis points sum below 10,000, or as a recipient the distribution lists above zero basis points. An
  `open` naming the payee as its payee beside a distribution of 10,000 basis points to another account, or listing the
  payee at zero basis points and leaving it no remainder, pays the payee nothing and is not read as paying it; the
  settler answers it as a payment to another account. What the read records as moved is the deposit the `open` names,
  as observed, one entry into the channel. The rule is lcp's.
- `starknet`: lcp's `exactStarknet.reference` reads a call's `To` and `Calldata`, and `Execute After` and
  `Execute Before`, as hex, a decimal string or a non-negative safe integer, as starknet.js writes them, so such a
  payment goes on to the module's own checks. A `Selector` is hex only. The rule is lcp's.
- `sui`: `/verify` refuses a transaction already executed, `invalid_transaction_state` (`sui/executed-by-payer`),
  whoever presents it and however often: `isValid: true` tells the caller that a settle may follow, and the `/settle`
  of such a transaction answers a failure naming it. `/verify` refuses every row the record holds, as on every other
  module, and reads the chain after the module's checks (step 8 of the order of checks).
- `xrpl`, multisigned payer: the settler's own path applies the class's `SendMax` rule with its reasons (`@x402/xrpl`
  2.31.0): no `SendMax` on XRP (`invalid_exact_xrpl_payload_sendmax_not_allowed`); on an issued currency a `SendMax` is
  required, of the `Amount`'s currency and issuer and no less than the `Amount` (`sendmax_required`,
  `sendmax_iou_mismatch`, `sendmax_too_low`). `Paths`, then `DeliverMin`
  (`invalid_exact_xrpl_payload_delivermin_not_allowed`), then the partial-payment flag are refused with their own
  reasons, in the class's order.
- `xrpl`, multisigned payer: where the requirements name `extra.destinationTag`, a payment that does not carry that
  `DestinationTag` is refused `invalid_exact_xrpl_payload_destination_tag_mismatch`, and a tag that is not a 32-bit
  unsigned integer `invalid_exact_xrpl_destination_tag_malformed`, as the class refuses a payment signed with one key
  (`@x402/xrpl` 2.31.0). Where the requirements name none, any tag passes, as in the class.
- `xrpl`, multisigned payer: a `LastLedgerSequence` the validated ledger has reached, or one above the class's
  `getMaxLastLedgerSequence` (the validated ledger plus the requirements' `maxTimeoutSeconds` divided by 5 and rounded
  up, plus 2), is refused; the second `invalid_exact_xrpl_payload_lastledgersequence_too_large`, as the class's
  `verifyLedgerExpiry` refuses a payment signed with one key (`@x402/xrpl` 2.31.0).
- `/settle` reads an `x402/upto/solana` claim (and its zero-amount cancel) on chain. It has landed where a finalized
  transaction on its channel succeeded with the payment-channels program's `settle_and_seal` of that channel and, for a
  positive amount, the ed25519 check of the claim's own voucher signature; it has not landed while the channel account
  reads `Open`. A claim landed by another route, a transaction the settler did not name, that carries the presented
  claim's voucher signature is read as the body presented only for a row the settler gave to the class at a
  `confirmed` slot below the slot the transaction landed in, which the module keeps when it first gives the row to the
  class, and of those, for the first row read against the transaction: the voucher covers the channel, the amount and
  the expiry and no other member of the body. So the identical claim, given to the class before it landed by another
  route, is answered success where it is the first such row read against the transaction; any other body carrying the
  same voucher, and a body first given at a `confirmed` slot at or past the one the transaction landed in, is answered
  `invalid_transaction_state`. A body given after the transaction landed but while `node`'s `confirmed` slot was still
  below it counts as given before: how wide that window is depends on how far `node` lags the cluster. A transaction
  the settler named is decided by the row that named it. Each transaction the class sends for a claim is kept in the
  claim's row before it is sent, and is not sent where the row cannot keep it or another settle has taken the claim.
  The claim is given to the class again only where no transaction was sent for it (the class refused or threw before
  sending, or it was never given to the class), or where the channel reads `Open` and the last transaction sent for it
  can no longer land: it landed and failed, or its blockhash has ended and the node holds no status for it. The
  blockhash has ended where `isBlockhashValid` answers `false` at `finalized` at a `finalized` slot at least 150 past
  the context slot of the first answer of `true` at `confirmed`, which the module asks for just before the send and at
  each read until one comes: the rule of lcp's `x402-upto-solana` profile. A `false` before such a `true`, or short of
  that slot, decides nothing, since a node answers `false` at `finalized` for a blockhash its `finalized` bank does
  not hold yet. Where the class answers a failure naming no transaction after sending one, `/settle` answers
  `settlement_pending` naming the transaction sent, and success once the read shows it landed. Where another claim or
  cancel of the channel landed, the claim is answered `invalid_transaction_state` naming that transaction. Every form
  keyed by its digest that the settler records, batch settlement's refund among them, is never sent twice at once.
  Batch settlement's claim and settle, and on `solana` its seal, are not recorded, and go to the class each time they
  are sent (below).
- `erc7710`: a redemption is keyed by the delegation and the H the payment echoes: each sale is its own row, and the
  same sale presented again, in sequence or at once, is answered from its row. x402's ERC-7710 delegation is one-time or
  multi-use, its caveats the limit: on the level that signs no H (`x402/exact/eip155/erc7710`) the H is not signed, so
  what can be redeemed through one delegation, beyond what the delegator holds, is bounded by the caveats the
  delegator signed, and by nothing else. One redemption per root delegator (the payload's `delegator`) is in flight at
  a time on a network, whatever delegation it comes through: a second sale's settle waits, up to half the settle wait,
  until the first's redemption is mined or can never land, and only then simulates its own; where the wait ends first,
  nothing is sent and the answer is `unexpected_settle_error`, which a repeat settles. The first's mark ends on what
  the node shows, never on its age once it names a redemption, and a lookup by hash that finds nothing ends nothing;
  where the gas key signed it and the node's pending count shows no transaction of the key at its nonce, which is
  still the key's next, the second sale's redemption is signed at that same nonce. The module signs at a named nonce only where the node's
  pending count, read then, shows no transaction of the gas key held there, whichever scheme sent it.
- `erc7710`: the module signs each redemption before it sends it, keeps the signed bytes in its state, and the record
  holds their hash before they are sent: on the level that signs no H lcp's read finds a redemption only by the
  transaction the record holds, so a lost answer to the send, or a stop between the send and its answer, is still
  read. A send that fails, a JSON-RPC error included, is answered `settlement_pending` naming that hash, since no
  failure shows that the node took nothing. A repeat that takes the claim sends the same bytes again where the count
  of the key that signed them, at the finalized block, has not passed their nonce and its pending count is not above
  that nonce; a nonce is
  taken once, so the bytes land at most once. Where the node shows one signed at their nonce by its hash unmined, and
  none signed after it, below its latest block's base fee, or below its suggested tip a settle wait after the last at
  that nonce was signed (the tip of one priced by `gasPrice` alone being that price less the base fee), the repeat
  replaces it at the same nonce with the fees the node asks, its tip never below the tip it replaces (a `gasPrice`
  alone offering that price), and never raises them on repeats alone, naming the replacement in the row first; a
  replacement whose send fails and that the node does not show is judged only once the node shows it, and the row names again the one the
  node holds. The signer's
  `signTransaction` signs with the fee members a request names. A new nonce is signed only where one block, read by its hash (EIP-1898) and shown
  an ancestor of the finalized block, shows that a different transaction took the nonce: the row stops naming the hash,
  nothing is sent on that repeat, and the claim is answered `unexpected_settle_error`. The block in which the key's
  count passed the nonce, once found, is kept in the module's state, so later repeats need no state of that block
  again. Where the node does not hold that block, or held its state on no repeat that searched for it, or a read
  fails, the row keeps naming the hash and nothing is sent. A lookup by hash that finds nothing is no part of that
  proof.
- `erc7710`: where nothing is sent for a cause a repeat may settle, the answer is `unexpected_settle_error`: the
  signer could not sign the redemption (it reads the gas, the fees and the nonce from the node), the module's own
  state could not be written before the send, or a send failed and one finalized block then shows another transaction
  of the gas key took the nonce. `invalid_transaction` is the sale's own refusal, its simulation's.
- `erc7710`, `x402/exact/eip155/erc7710`: a named redemption the node mined and reverted, its receipt at or below the
  finalized block, is final, answered `invalid_transaction_state` naming it, on its own settle and on every repeat;
  above the finalized block it is `settlement_pending` naming it. On `x402/exact/eip155/erc7710-salt` it stays
  `settlement_pending` naming it, since lcp's search for H can still meet another redemption carrying H.

### Fixed

- `solana`: the reader asks `getSignaturesForAddress` again, about a slot later and at most five times within the
  read's deadline, where the node answers JSON-RPC error -32016 (its `minContextSlot` not yet reached). A load-balanced
  endpoint answers it from a backend a slot or two behind the one that gave lcp the slot, and the read was `unreadable`
  on the first such answer. Any other error, and the last refusal, still reject.
- `evm`'s `auth-capture` and `erc7710`: a repeat's read and its `settlement_pending` answer start from the transaction
  the row names once that repeat's sends and namings are done (for an escrow message, the read then judges whichever
  transaction at its nonce the node shows a receipt for): after a replacement's send failed and the row names the held
  transaction again, that one; after the row names a replacement the node holds, that replacement.
- A repeat of a payment the record holds sends nothing before its read where the network's fee budget is spent: no
  transaction its row names is sent again or replaced at its nonce (`auth-capture`, `erc7710`), and it is answered
  from the read. Each transaction a repeat names before it sends it is counted against the budget by its hash.
- `evm`'s `batch-settlement`: a channel refund the finalized chain shows executed, its own receipt holding the channel
  contract's `Refunded` for the channel its `channelConfig` names, is the success, naming it, the row final. A refund
  whose first answer was lost is answered once its block is finalized.
- `evm`'s `exact`, `upto` and `batch-settlement` claims: a settle answers success only on a receipt that carries its
  own payment. Where another transaction of the gas key took the nonce of a settle's transaction, viem's wait answers
  that transaction's receipt, which x402's class takes as its own on Permit2 `exact`, `upto` and a channel's claim
  whatever that transaction was, and on EIP-3009 `exact` where it moved the same value between the same parties of the
  same token (a repeat purchase), the receipt check x402's class makes there. The settle takes it only where the node
  shows that transaction as the same call of the same account at the same nonce (the transaction sent, signed again at
  another fee), and its answer then names that transaction; any other, and a receipt that names no transaction where
  the node does not show the receipt of the transaction waited for, answers `settlement_pending` naming its own
  transaction. Each call of these classes is signed before it is sent where the gas key gives `signTransaction` and
  `sendRawTransaction`, so that its account, nonce and call are known whatever the node later shows of it. The
  transaction `exact` and `upto` keep as a pending settlement is let go once one finalized block, read by its hash,
  shows a different transaction of the gas key at its nonce that did not execute its call, searched from the node's head
  as it was signed; a repeat then sends the same signed authorization again, which the token or Permit2 executes once.
  Until then a repeat waits for the transaction the class keeps. The module's own node calls hold a settle at most two
  seconds before the class's wait for a receipt and at most two seconds after one that ended with a receipt that does
  not name the transaction waited for, and not at all where the wait ends with the transaction's own receipt or with
  none. A channel's deposit whose transaction the node dropped stays `settlement_pending`, and nothing is sent for it
  again.
- `evm`'s `auth-capture` and `erc7710`: a settle answers success only on the receipt of the transaction it sent. viem's
  `waitForTransactionReceipt` answers the receipt of another transaction of the gas key at the same nonce where it
  finds one: a replacement a repeat made at the same nonce, or another payment's transaction, which never executed
  this sale or escrow message. A settle given such a receipt answers `settlement_pending` naming its own transaction
  and keeps what it signed, and the read decides on a repeat: the replacement's success, or, where another payment
  took the nonce, nothing paid yet.
- `/settle` of another body under a claim the record holds (a copy the payer signed again under the same nonce) is
  answered `invalid_transaction_state`, and the row stays the claim's, where lcp's read shows that body failed, as
  where it shows it settled. A copy whose own validity passed leaves the row a claim while the claim's own transaction
  can still land, and the claim's body is answered by its own read: a success once that transaction lands.
- `/settle` answers success for a payment the settler gave to the class's settle once lcp's read shows that payment
  settled, whatever the class answered: an answer to the send that was lost, a class that answers `transaction: ""` on
  a failure after its broadcast (`@x402/tvm`, `@x402/aptos` and `@x402/near` 2.31.0), a class's settle that
  outlasts the claim's hold, or the settler stopped between the send and its answer. A class's failure naming no
  transaction reads the same whether or not the node took the send, so the payment the settler gave to the class is its
  success even where it landed by another route. Only the body that claimed the row is: a call presenting another body
  under the same instrument (a copy signed again under its nonce) is answered `invalid_transaction_state` and the row
  stays a claim. A payment the settler never gave to the class (one with no claim, or under a claim refused before the
  class's settle: a spent fee budget, the settle's wait over) is answered `invalid_transaction_state`.
- `/settle` refused by the checks of `/verify` answers their reason and, where they gave one, their message as
  `errorMessage`, on every module, for every payment the settler records. A later message the settler does not record
  (batch settlement's claim and settle on `evm`, and claim, seal and settle on `solana`) is answered with the reason of
  the class's check alone where that check refuses it at `/settle`.
- `solana` exact, `upto` and batch settlement, and `xrpl` exact: a payment whose `accepted` differs from the
  requirements only where the scheme lets it is verified and settled. On Solana that is the members the stock server
  of the scheme declares as its dynamic fields, which a stock resource server rebuilds for the paid request:
  `recentBlockhash` and `lastValidBlockHeight` for exact, those two and `recentSlot` for `upto`, `recentBlockhash` and
  `recentSlot` for batch settlement. On the XRP Ledger, an `assetTransferMethod` `ticketSequence` that a payment by
  ticket declares where the requirements name no method. lcp's `reference` decides it.
- The `solana` module's reader sends lcp's `minContextSlot` to the node as a JSON number, so a read whose search lcp
  bounds by a slot (an opening read with its search, a transfer read) reaches the node. A `minContextSlot` outside the
  slots the reader reads (0 to 2^53 - 1) is refused as a malformed call, sending nothing.
- `casper`: the read of a used nonce asks the token's `used_nonces` for the item key CEP-3009 tokens write, the hex of
  blake2b-256 over the tagged `from` and the nonce as `Bytes`, as Casper testnet's csprUSD (`@x402/casper`'s testnet
  token) holds it. A lost or retried `/settle` of a payment that landed is answered `invalid_transaction_state` naming
  the transaction that landed.
- `sui`: before the simulation, the module reads the objects the transaction names at a version (its gas payment, each
  owned or immutable input, each object it receives) from the GraphQL endpoint (`multiGetObjects`) and refuses
  `invalid_transaction` (`sui/object-version-unavailable`) at `/verify` and `/settle` where one is at a later version,
  no longer live, or held under another digest at that version: Sui's simulation takes an owned input at its latest
  version and answers success for a transaction whose gas coin the buyer spent after signing, which execution refuses
  (the object's version "is unavailable for consumption"). A version the endpoint's index does not yet hold shows
  nothing more; an object it shows at a later version is refused whether or not it still holds the version named,
  since an object's version only increases.
- `xrpl`: the settler's node reader takes a transaction in either of rippled's forms, `tx` with `meta` (API version 1,
  which rippled answers to a request naming no `api_version`, as the settler's do) and `tx_blob` with `meta_blob`
  (version 2), from `tx` and from `account_tx` (rippled 3.1.3, xrpld 3.3.0), so a payment that validated after its
  first `/settle` answered `settlement_pending` is answered settled.
- `xrpl`: the settler's node reader ends lcp's search of the payer's history at the validated ledger of the same
  `server_info` answer, since `account_tx` reads validated ledgers only, so the search reads whole and a lapsed,
  consumed or `tec` payment reads final `failed`.
- `xrpl`: the node reader answers a transaction that rippled holds unvalidated with no metadata (one whose submission
  rippled refused, `tefPAST_SEQ` or `tefMAX_LEDGER`, which rippled keeps in its cache, or one no closed ledger holds
  yet) as not found, the search not read whole, as lcp's `XrplReader` states. The read of such a payment answers as it
  does without the submission, and a payment still to land reads `pending`, then settled once it lands.
- `xrpl`, multisigned payer: a signer whose account the ledger does not hold, which a signer list allows and rippled
  executes, is taken where it signs with the key its address derives from, and refused
  `invalid_exact_xrpl_payload_signer_not_authorized` otherwise, as rippled does.
- `xrpl`, `x402/upto/xrpl`: a settle-time `amount` that is not a string of canonical drops (zero, or a positive
  decimal with no sign, space or leading zero, below 10^17) is refused `invalid_payment_requirements`
  (`x402/option-malformed`) before anything is submitted, `""`, `" 0"`, `"0x0"`, `"00"`, `"+0"`, `0` and `["0"]`
  among them.
- `x402/upto/xrpl`: a claim is a success only where its metadata shows the delivery, as the scheme says a facilitator
  should confirm it: the channel's `Balance` after the claim at or above the charge. rippled closes a channel that has
  expired by the ledger the claim lands in (its `CancelAfter`, or the payer's requested close, `Expiration`) without
  delivering, and still answers `tesSUCCESS`. `/settle` answers a claim short of the charge `transaction_failed`, its
  row is final, and a repeat is answered `invalid_transaction_state` naming the claim. The read judges the claim the
  record holds by its own charge, the `Balance` it carries, whoever presents the payment next; a repeat presenting
  another claim is answered `invalid_transaction_state` and leaves the row as it was. Metadata that shows no node of
  the channel, which a claim landing with `tesSUCCESS` always modifies or deletes, is unreadable, not a failure:
  `/settle` answers `settlement_pending` naming the claim, the row stays open, and a repeat reads the claim again.
  Against such metadata a bare close is judged by the presented `amount`, and a repeat whose `amount` is not canonical
  drops is unreadable too: `settlement_pending` naming the claim, the row left open, never a final failure. The
  settle-time headroom check is an admission floor against the validated ledger, as the scheme's rule 7 states it
  ([The modules](./README.md#the-modules)).
- `x402/upto/xrpl`: `/settle` with no `settlementTransaction` is refused
  `invalid_upto_xrpl_missing_settlement_transaction`, the scheme's code, at any charge.
- The later messages of the multi-step schemes reach x402's class, as they reach it without the settler, so a seller
  whose only facilitator is the settler can collect:
  - `evm` `auth-capture`: the capture, void and refund x402's lifecycle manager sends, and the hold's own payload the
    resource server stamps `capture` after its handler or `void` on cancel. Each is its own row, keyed by the message
    its receiver authorizer signs, every member it signs (the typed-data domain, the payment's hash as the members it
    commits to, its type, and its amounts, fee terms and refund collector as the class signs them, each number as
    `BigInt` reads it, as the class does), which is also the row's body: one message spelt two ways, or signed again by
    a signer whose signatures differ each time, is sent once, and another signature over it goes to the class's check.
  - `evm` `batch-settlement`: the claim, settle and refund x402's channel manager sends, under its own requirements at
    amount `"0"`. At `/settle` the class's `settle` checks a claim, settle or refund before it sends. A claim and a
    settle are not recorded: the manager sends the same settle in every round.
  - `solana` `batch-settlement`: the claim, seal and settle, checked at `/settle` by the class's `settle`, as `upto`'s
    claim is, and not recorded.

  A later message the record does not hold (a batch settlement's `claim` and `settle`, and `seal` on `solana`) is
  given to the class's settle only where the request's wait leaves time for it, as a recorded payment is; otherwise
  nothing is sent and the answer is `unexpected_settle_error`. What each message moves is bounded on chain by what the
  opening funded: the escrow captures at most what is capturable and refunds at most what was captured; the channel
  contract and program claim only above the recorded total and at most the payer-signed voucher. A repeat of an escrow
  message that landed is answered from its row and sends nothing. An escrow refund for the default `delegated`
  operator is funded by the seller's gas key: the class refuses it unless `authCapture.refundFunding` is set. An
  escrow message is read from the escrow, its `paymentState` and its events by the payment's hash, since the escrow
  itself takes a second identical capture or refund while enough is capturable or refundable. The gas key signs each
  escrow call first (`EvmSender`, above), and the transaction is named in the row before it is sent, by a write that
  holds only while no later settle has taken the claim: a settle that had not named its transaction when another took
  the claim sends nothing, and one that had is found by the next settle's read of that transaction and of the key's
  mined count. A transaction signed for an escrow message is sent again only as its same signed bytes, or replaced at
  its own nonce, named in the row first, by the rule the `erc7710` module replaces a redemption by: where the node
  shows one signed at that nonce by its hash unmined, and none signed after it, with its fee cap below the latest base
  fee, or its tip below the node's suggestion a whole settle wait after the last at that nonce was signed.
  A message is signed at a new nonce only where, for every transaction signed for it that the node does not show, the
  block the node names `finalized`, read by its hash (EIP-1898), shows both the gas key's count past that
  transaction's nonce and the escrow's amounts still those the message expects; the void of a capture's remainder
  likewise. One that was marked, when signed, as not yet named, and that the row does not name, was never sent, and
  is passed over: another settle took the claim before its naming, or a stop came between the two. A first send that never reached the node, or that the gas key could not pay for, then lands once, on a
  repeat of the identical message, the lifecycle manager's own included. A transaction named and sent for an escrow
  message is answered `settlement_pending` naming it, whatever failure the class answers, until the read shows the
  message final. A message the escrow reverted is final at the `finalized` block, answered
  `invalid_transaction_state` naming the reverted transaction; one another act made impossible is
  `invalid_transaction_state` naming that act's transaction, or naming nothing where the escrow's amounts had passed it
  at the block read before the claim (the latest), once that block is finalized (`before-position`); one the read
  cannot place stays `settlement_pending`. A channel refund the chain mined and reverted is final once its block is
  finalized (a final answer that rests on a receipt, an escrow message's and a redemption's too, is given only where
  the receipt's block, named by its hash, is shown on the finalized chain), `invalid_transaction_state` naming it, and `settlement_pending` naming it before; a repeat of it, and the
  channel manager's refund of the same channel signed again by a deterministic receiver authorizer (the same payload),
  send nothing.
- A repeat of a payment whose row names a transaction an earlier settle gave to the class is never answered a refusal
  that names nothing while that transaction may still land or has landed. Where the class's check refuses the repeat,
  the class's settle fails naming nothing (the gas key's own refusal to send among them), the network's fee budget is
  spent, the settle wait has no time left, or a store call before the submission fails, `/settle` answers
  `settlement_pending` naming the row's transaction, and what it withheld goes to the operator log (`refusal-withheld`
  with the `reason`, or the failure's own entry, each with the transaction). Before, each was answered as for a row
  that names nothing (the class's reason, the gas key's error text, `fee_budget_spent` or `unexpected_settle_error`,
  with no transaction) while the settler's own transaction had executed or could still land. A copy of a named
  message that the class's check refuses for a fault of its own (another signature) is answered the same way; nothing
  is sent for it. An instrument keyed by its transaction's id, which its row names from the claim on, is answered as
  before.
- Where the read made after the class's settle failed names a transaction of the instrument above the finalized block,
  `/settle` answers `settlement_pending` naming it, on a first settle and on a repeat; before, it gave the class's
  failure. A repeat of a claim an earlier settle gave to the class unnamed (an escrow's hold, a published class's own
  send) whose row names nothing is no longer answered the class's refusal, which may be of that earlier submission's
  own transaction (a hold was refused `invalid_auth_capture_evm_simulation_failed` while it had executed): where the
  class's check or its settle refuses it naming nothing, the read is made, a final read decides, one that names a
  transaction above the finalized block is `settlement_pending` naming it, and any other is
  `unexpected_settle_error` (`claim-unread`, with the reason refused), until a read names the transaction or shows
  the instrument final.
- A repeat keeps no search position from a read whose answer names a transaction the row does not name (one found
  above the finalized block): the position can be past that transaction, and the next repeat, searching on from it,
  never met the transaction again, so a hold that had landed was answered `unexpected_settle_error` on every repeat.
  The next repeat now searches again from the position the row holds.
- `evm`: the node reader's log queries. A refusal that states the most blocks one query may span (in its message or
  its `data`, with whatever HTTP status) is read as that bound: the range is asked in calls of that many blocks, at
  most 20 a query, and the endpoint is not asked a wider range again while the process runs; a refusal that states no
  bound halves the range for that query. A rate limit (HTTP 429, or a JSON-RPC error that says so with any status) is
  no longer read as a range too large: the read pauses as long as `Retry-After` says, or 250 ms doubling, at most four
  times and never past its deadline, and asks the same range again. A range the answering node says is past its head
  is asked again, not halved. Before, an endpoint that takes fewer than 2,000 blocks a query left an escrow message
  whose read needs the search `settlement_pending` on every repeat. The search still starts at its first block on
  each repeat.
- `stellar`: the reader follows `getEvents`'s cursor until it names the end of a scan at or past the last ledger asked
  for or the last one the RPC holds. Stellar RPC scans at most 10,000 ledgers per call, and a page that matched nothing
  in them is short or empty and carries a cursor: such a page was taken as the end of the range, so a payment more than
  10,000 ledgers past the search's start was never found, and the search said it had read through. A page with no
  cursor in the RPC's form is out of form, never the end of the range.
- `stellar`: each `getEvents` call is bounded by the read's deadline, or the network's `eventsTimeoutMs` where set,
  not 5 s: on mainnet one call from a ledger days back often took longer, and the read gave no answer.
- `stellar`: the RPC's refusal of a start below its oldest ledger (`-32600`, "startLedger must be within the ledger
  range") is the read's `history-gap`, not `transport`, which a caller would retry on the same node for good.

- `xrpl`: the reader names what a successful Payment that is not partial delivered, its `Amount`. It asks rippled for
  binary answers, whose metadata never holds `delivered_amount` (rippled adds it to JSON answers only) and holds
  `DeliveredAmount` for a partial payment only, so `moved` was missing on every such payment. A partial payment names
  only its `DeliveredAmount`; a transaction the codec cannot decode names nothing delivered.

### Documentation

- The README's module table lists the networks each stock class takes: `hedera:mainnet` and `hedera:testnet` (not
  `hedera:previewnet` or `hedera:devnet`, which `@x402/hedera`'s class refuses `network_mismatch`), Algorand's mainnet
  and testnet genesis labels (`@x402/avm`'s class refuses any other, "Unsupported Algorand network"), and `aptos:1`
  and `aptos:2` (`@x402/aptos`'s class refuses another chain id).
- The README and the settler guide state that `solana`'s `x402/batch-settlement/solana` is client-signed only: an
  option of x402's Solana batch server with server-signed vouchers, its default once an operator is configured, is
  refused `invalid_payment_requirements` (`x402/option-not-this-pairing`), and that server's start-up check does not
  read the voucher mode, so the refusal comes at the first deposit. The route's `extra.voucherSigner` `"client"` opts
  out.
- The README and the settler guide give a floor for a Solana `upto` route's `maxTimeoutSeconds` as guidance, which
  the settler does not enforce: about 125 seconds more than the longest time from the channel's opening to the claim,
  since the voucher counts from the opening and a claim whose voucher expires inside the stock class's 120-second
  window of its process cannot be made by that process; 150 seconds covers a claim made within about 25 seconds of the
  opening, and 300 one made within about 175. On a local validator, after a first send that never reached the node,
  the claim was paid about 122 seconds after its first settle at blocks of about 125 ms and of about 420 ms alike; at
  about 420 ms, a route of 150 seconds paid a claim made 16 seconds after the opening and not one made 40 seconds
  after it.
- The README, the settler guide and the reference state that `evm`'s `batch-settlement` admits a channel's `refund`
  as a later message by its payload's type alone, the buyer's own refund request (x402's client `refundChannel`, under
  the route's option) too, without lcp's option filter, lcp's channel read or the zero-amount rule: the record, what
  the kind declares, the fee budget and the class still hold it, and the class settles a refund only with the receiver
  authorizer's signature, whose key the settler does not hold. They state that where `authCapture` delegates the
  receiver authorizer to the class, nothing the settler passes authenticates the caller to `resolveCallerIdentity`: a
  resolver that identifies the caller by an extension finds none, and the class refuses each call it would sign; one
  that derives an identity from the payment or its requirements makes holding the settler's credential the whole
  authority for a void or a refund the class signs as that authorizer.

## [0.5.1] - 2026-11-20

### Changed

- The peer dependency is `@integraledger/lcp` `~0.6.3` (0.5.0: `~0.6.0`). Install `@integraledger/lcp@~0.6.3` beside
  it: the `starknet` kind takes an amount of zero on Starknet Sepolia's STRK and USDC, as lcp does from 0.6.3.
- The README's module table gives each pairing's `confirmed` as `@integraledger/lcp`'s registry now states it: `yes`
  on `x402/exact/cardano/lock`, `x402/exact/eip155/permit2`, `x402/upto/eip155/permit2`,
  `x402/auth-capture/eip155/eip3009`, `x402/auth-capture/eip155/permit2`, `x402/batch-settlement/eip155`,
  `x402/exact/eip155/erc7710`, `x402/exact/eip155/erc7710-salt` and `x402/upto/xrpl`, each shown end to end by a
  recorded run on a test network. No module's behaviour changes.
- `GET /supported`: each kind's `extra.acceptsZero` is the list of its pairings that take an amount of zero, `[]`
  where none does, where 0.5.0 stated a boolean for the kind. An option of amount zero is refused
  `invalid_payment_requirements` where its pairing is not in the list. `exact` on an `eip155` network names
  `x402/exact/eip155/eip3009`, whose transfer of zero Base Sepolia's USDC takes, and not `x402/exact/eip155/permit2`,
  whose proxy reverts at zero; `sui` names `x402/exact/sui`, a transfer of zero having executed on Sui testnet where the
  buyer pays gas; `starknet` names `x402/exact/starknet` on `starknet:SN_SEPOLIA`, where lcp takes an amount of zero on
  STRK and USDC, each of whose `transfer` of 0 emits a `Transfer` of 0, and states `[]` on `starknet:SN_MAIN`.
  `polkadot` states `[]`. Each module's list and its evidence are in [The modules](./README.md#the-modules).

### Fixed

- `x402/upto/eip155/permit2`: `/settle` of a charge below the maximum the payment accepted, the requirements x402's
  `upto` resource server sends, was refused `invalid_payload`. Requirements that are the option the payment accepted in
  every member but an `amount` at or below the accepted one are held as that option, and the check `/settle` makes
  before it submits verifies the permit against the accepted maximum, as the class's own settle does
  ([The modules](./README.md#the-modules)).
- `x402/upto/solana`: `/settle` of the deposit and of the claim x402's `upto` resource server sends, each carrying the
  `type` that server adds, was refused `invalid_upto_svm_payload_type` by the check `/settle` makes before it submits,
  the class's `verify` of an opening. A deposit is checked as the buyer sent it, without the `type`, and a claim by the
  class's own settle ([The modules](./README.md#the-modules)).

## [0.5.0] - 2026-11-18

The settler for the x402 pairings `@integraledger/lcp` 0.6.0 ships, on x402's own facilitator class (`@x402/core`
2.31.0) with one module per chain form. 0.4.0 served Tron and Polkadot alone.

### Changed

- The package moved into this repository, in [`settler/`](https://github.com/IntegraLedger/integra-protocol/tree/main/settler):
  its `repository`, `homepage` and `bugs` name `IntegraLedger/integra-protocol`. 0.4.0 and earlier were published from
  another repository, and this file starts at 0.5.0.
- The peer dependency is `@integraledger/lcp` `~0.6.0` (0.4.0: `~0.5.0`). Install `@integraledger/lcp@~0.6.0` beside it.
- `engines.node` is `>=24.22.1` (0.4.0: `>=24`).
- Storage. The record moves from the table `settlement` to the table `instrument`, beside two new tables, `fee` and
  `module_state`, all three created at start where they do not exist ([Storage](./README.md#storage)). 0.5.0 never
  reads or writes `settlement`, and does not fill `instrument` from it. The role in `store.url` needs `CREATE` on the
  schema and owns the tables ([The database](./README.md#the-database)).
- The record keys a payment by its instrument: a Tron payment by its transaction id, as before, and a Polkadot payment
  by its signer and the account nonce it signed, no longer by the extrinsic's hash, so a payment signed again at the
  same nonce is the same payment.
- A repeated `/settle` of a payment the record holds final is answered `invalid_transaction_state` naming the
  transaction the row holds, whatever the first answer was. 0.4.0 answered a stored success so, and returned any other
  stored final answer as first given.
- `GET /supported`: each kind's `extra` also states `pairings`, `key` and `acceptsZero`, and `feeBudget: true` on a
  network with a fee budget; `signers` is keyed by CAIP family (`"tron:*": []`, `"polkadot:*": []`), where 0.4.0
  answered `{}`.
- A request body may hold up to 132,096 bytes (0.4.0: 65,536); a larger one is answered `413`.

### Added

- Sixteen modules, each started by its own member of the configuration: `algorand`, `aptos`, `cardano`, `casper`,
  `concordium`, `erc7710`, `evm`, `hedera`, `lnbtc`, `near`, `solana`, `starknet`, `stellar`, `sui`, `ton` and `xrpl`,
  beside `tron` and `polkadot`. Each module's networks, pairings, key and the registry's `confirmed` value for each
  pairing are in [The modules](./README.md#the-modules). `casper` serves `casper:casper-test` alone and does not start
  on `casper:casper`; `x402/exact/casper` and `x402/exact/ccd` are served with `confirmed` `no`. The `cardano`,
  `concordium` and `ton` modules take an lcp reader the operator writes.
- `credential`: the bearer credential every call must then present. A deployment with a module whose key is not
  `none` does not start without it; `tron` and `polkadot` hold no key, so a 0.4.0 configuration starts without one. A
  call without it is answered `401` before its body is read.
- `feeBudgets`, at most one per network, which cap the fees a module's key pays; a spent budget is answered
  `fee_budget_spent`.
- The export `FeeBudgetConfig`.
- `extra.acceptsZero`: a kind that states `false`, as Tron's and Polkadot's do, refuses an option of amount zero
  `invalid_payment_requirements`.
- Start refusals for the new members (a credential's characters, fee budgets, the modules' own members, a keyed module
  without `credential`), each listed with its message in [What stops the start](./README.md#what-stops-the-start).

### Unchanged

- The configuration members `listen`, `store`, `settleWaitMs`, `operatorLog`, `tron` and `polkadot`, with the same
  shapes, and the server's request timeout of `settleWaitMs` plus 60 seconds.

[0.8.0]: https://github.com/IntegraLedger/integra-protocol/tree/settler-v0.8.0/settler
[0.7.0]: https://github.com/IntegraLedger/integra-protocol/tree/settler-v0.7.0/settler
[0.6.0]: https://github.com/IntegraLedger/integra-protocol/tree/settler-v0.6.0/settler
[0.5.1]: https://github.com/IntegraLedger/integra-protocol/tree/settler-v0.5.1/settler
[0.5.0]: https://github.com/IntegraLedger/integra-protocol/tree/settler-v0.5.0/settler
