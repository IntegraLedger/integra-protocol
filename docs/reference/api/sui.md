---
title: "@integraledger/lcp/sui"
description: "Sui, and the `x402/exact/sui` pairing: the ATR hash as the one `Pure` input of the payer's programmable transaction that no command uses."
---

# @integraledger/lcp/sui

Sui, and the `x402/exact/sui` pairing: the ATR hash as the one `Pure` input of the payer's programmable transaction
that no command uses.

The payer's signature covers it, the rail executes the transaction unchanged, and the hash stays on chain in the
transaction's input list. Settlement is read by the transaction digest, which the signed bytes fix before any money
moves. BCS decoding uses @mysten/sui, loaded once when this module is, and decoding a transaction's bytes is the one
step that needs it: without it a function refuses `sui/peer-missing` only when it reaches that step, after the checks
that need no peer; `build` gives the request it gives with it; and `status` reads as it does with it until it meets a
transaction's bytes, where the transaction the digest names is unreadable `unparseable`, and each transaction of the
sender's that the search passes is an item it could not decode, which it names and reads on past. A digest is base58,
read and written with the package's own dependency @scure/base, so it is checked without the peer.

## Interfaces

### SuiBalanceChange

One owner's net change in one coin type, an entry of the effects' `balanceChanges`.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-amount"></a> `amount` | `bigint` |
| <a id="property-cointype"></a> `coinType` | `string` |
| <a id="property-owner"></a> `owner` | `string` |

***

### SuiCursor

The search's position, which a `pending` answer returns and the next call takes: `checkpoint`, the checkpoint after
which the search reads the sender's transactions; and, where it stopped inside the range it was reading, `head`, the
last checkpoint of that range, and `cursor`, the endpoint's `endCursor` of the last page it read, with which the next
call asks the page after it under the same filter, so that a page the endpoint ends at its own scan limit, or a
checkpoint holding more of the sender's transactions than one call reads, still moves the search on. `head` and
`cursor` are given together or not at all; `head` is above `checkpoint`, and `cursor` is a non-empty string of at
most `MAX_SUI_CURSOR_LENGTH` characters. `undecoded` holds the items the search could not decode, by their digests,
which `decide` writes (read-status rule 19): the search reads on past each, and the next call names it again.

#### Extends

- [`CarriesUndecoded`](index.md#carriesundecoded)

#### Properties

| Property | Modifier | Type | Inherited from |
| ------ | ------ | ------ | ------ |
| <a id="property-checkpoint"></a> `checkpoint` | `readonly` | `bigint` | - |
| <a id="property-cursor"></a> `cursor?` | `readonly` | `string` | - |
| <a id="property-head"></a> `head?` | `readonly` | `bigint` | - |
| <a id="property-undecoded"></a> `undecoded?` | `readonly` | readonly `string`[] | [`CarriesUndecoded`](index.md#carriesundecoded).[`undecoded`](index.md#property-undecoded) |

***

### SuiExecuted

#### Extended by

- [`SuiFound`](#suifound)

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-balancechanges"></a> `balanceChanges` | readonly [`SuiBalanceChange`](#suibalancechange)[] | The effects' balance changes, each owner's net change in each coin type (`balanceChangesJson`). |
| <a id="property-checkpoint-1"></a> `checkpoint` | `bigint` \| `null` | The checkpoint that holds the effects, or null for a transaction executed and not yet in one. |
| <a id="property-status"></a> `status` | `"SUCCESS"` \| `"FAILURE"` | - |
| <a id="property-transactionbcs"></a> `transactionBcs` | `Uint8Array` | - |

***

### SuiFound

A transaction a page of the search returns: its digest as the endpoint names it, with the read's members.

#### Extends

- [`SuiExecuted`](#suiexecuted)

#### Properties

| Property | Type | Description | Inherited from |
| ------ | ------ | ------ | ------ |
| <a id="property-balancechanges-1"></a> `balanceChanges` | readonly [`SuiBalanceChange`](#suibalancechange)[] | The effects' balance changes, each owner's net change in each coin type (`balanceChangesJson`). | [`SuiExecuted`](#suiexecuted).[`balanceChanges`](#property-balancechanges) |
| <a id="property-checkpoint-2"></a> `checkpoint` | `bigint` \| `null` | The checkpoint that holds the effects, or null for a transaction executed and not yet in one. | [`SuiExecuted`](#suiexecuted).[`checkpoint`](#property-checkpoint-1) |
| <a id="property-digest"></a> `digest` | `string` | - | - |
| <a id="property-status-1"></a> `status` | `"SUCCESS"` \| `"FAILURE"` | - | [`SuiExecuted`](#suiexecuted).[`status`](#property-status) |
| <a id="property-transactionbcs-1"></a> `transactionBcs` | `Uint8Array` | - | [`SuiExecuted`](#suiexecuted).[`transactionBcs`](#property-transactionbcs) |

***

### SuiPage

One page of the sender's transactions, in checkpoint order, with the endpoint's `pageInfo`. A page may hold fewer
transactions than were asked for, none included, where the endpoint ends it at its own scan limit: `hasNextPage` is
then true and `endCursor` names where it ended, from which the next page reads on.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-endcursor"></a> `endCursor` | `string` \| `null` |
| <a id="property-hasnextpage"></a> `hasNextPage` | `boolean` |
| <a id="property-transactions"></a> `transactions` | readonly [`SuiFound`](#suifound)[] |

***

### SuiPayload

The payload x402's Sui scheme defines.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-signature"></a> `signature` | `string` |
| <a id="property-transaction"></a> `transaction` | `string` |

***

### SuiReader

Bounded, read-only calls against one network's GraphQL endpoint. Every failure rejects, for example with
`ReaderError` from `@integraledger/lcp/evm`; `suiStatus` states what a rejection answers. `read` is one request, so one
snapshot: `query($d:String!){transaction(digest:$d){transactionBcs effects{status checkpoint{sequenceNumber}
balanceChangesJson}} checkpoint{epoch{epochId}} serviceConfig{availableRange(type:"Query",field:"transaction"){first{sequenceNumber}}
sender:availableRange(type:"Query",field:"transactions",filters:["sentAddress"]){first{sequenceNumber}
last{sequenceNumber epoch{epochId}}}}}`. `epoch` is the latest checkpoint's epoch. `firstCheckpoint` is the first
checkpoint from which the endpoint holds transactions (the available range's inclusive lower bound), or null when the
endpoint states none. `searchRange` is the range it states for the sender filter, its first and last checkpoints and
the last one's epoch (`SuiSearchRange`). Every executed transaction carries its effects' balance changes
(`balanceChangesJson`), each owner's net change in each coin type, whole: an answer without them is `unparseable`.

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-network"></a> `network` | `readonly` | [`SuiNetwork`](#suinetwork) |

#### Methods

##### read()

> **read**(`digest`): `Promise`\<\{ `epoch`: `bigint`; `firstCheckpoint`: `bigint` \| `null`; `searchRange?`: [`SuiSearchRange`](#suisearchrange) \| `null`; `tx`: [`SuiExecuted`](#suiexecuted) \| `null`; \}\>

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `digest` | `string` |

###### Returns

`Promise`\<\{ `epoch`: `bigint`; `firstCheckpoint`: `bigint` \| `null`; `searchRange?`: [`SuiSearchRange`](#suisearchrange) \| `null`; `tx`: [`SuiExecuted`](#suiexecuted) \| `null`; \}\>

##### search()

> **search**(`sender`, `afterCheckpoint`, `beforeCheckpoint`, `cursor`): `Promise`\<[`SuiPage`](#suipage)\>

One page of the sender's transactions: `transactions(first, after: cursor, filter: {sentAddress: sender,
afterCheckpoint, beforeCheckpoint}) { pageInfo { hasNextPage endCursor } nodes { digest transactionBcs effects {
status checkpoint { sequenceNumber } balanceChangesJson } } }`, `cursor` null for the first page of a search, and
otherwise the `endCursor` of the page before it, which a search position carries from one call to the next under
the same `afterCheckpoint` and `beforeCheckpoint`.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `sender` | `string` |
| `afterCheckpoint` | `bigint` |
| `beforeCheckpoint` | `bigint` |
| `cursor` | `string` \| `null` |

###### Returns

`Promise`\<[`SuiPage`](#suipage)\>

***

### SuiRef

The read keys: the network, the digest, the epoch bound, the payee, the `payTo` of the option the payment answers,
the sender, by which the search for H finds the payer's acts, and the position at issue that option states, where it
states one, from which the search reads. The digest is over the whole transaction data the payer signed, its
signatures apart, so it also names the payment presented.

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-digest-1"></a> `digest` | `public` | `string` | - |
| <a id="property-network-1"></a> `network` | `public` | [`SuiNetwork`](#suinetwork) | - |
| <a id="property-payee"></a> `payee` | `public` | `string` | - |
| <a id="property-position"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `string`\> | The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): a checkpoint's sequence number and that checkpoint's digest in base58. `reference` takes it from that option alone, and `status` reads from it and from nowhere else; absent where the option states none, which `status` reads with no position. No answer of `status` rests on the digest, to which it does not hold the ledger. |
| <a id="property-sender"></a> `sender` | `public` | `string` | - |
| <a id="property-untilepoch"></a> `untilEpoch` | `public` | `string` \| `null` | The last epoch the transaction can execute in, as a decimal string, or null when it sets no maximum epoch. |

***

### SuiSearchRange

The range of checkpoints the endpoint states it holds for the sender filter of `transactions`
(`serviceConfig.availableRange(type: "Query", field: "transactions", filters: ["sentAddress"])`): its first and
last checkpoints, and the epoch of the last.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-epoch"></a> `epoch` | `bigint` |
| <a id="property-first"></a> `first` | `bigint` |
| <a id="property-last"></a> `last` | `bigint` |

***

### SuiTransfer

A transfer a signed command names: `TransferObjects` to an address given as a `Pure` input, or a call of
`0x2::coin::send_funds<T>(coin, recipient)` with the recipient given so. `command` is the command's index among the
transaction's commands; `coinType` is the type the command shows, `T` of `send_funds`, or `0x2::sui::SUI` where every
object transferred is split from the gas coin, and absent where the bytes do not show it.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-cointype-1"></a> `coinType?` | `string` |
| <a id="property-command"></a> `command` | `number` |
| <a id="property-recipient"></a> `recipient` | `string` |

***

### SuiTx

A decoded `TransactionData`: the bytes as received, their digest, the unused `Pure` inputs, and the epoch bound. `B`
is what its bytes are backed by: `decodeSuiTx` gives `SuiTx<ArrayBuffer>`, each byte field in its own fresh
`ArrayBuffer`, and `suiCarrier` takes any backing.

#### Type Parameters

| Type Parameter | Default type |
| ------ | ------ |
| `B` *extends* `ArrayBufferLike` | `ArrayBufferLike` |

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-bytes"></a> `bytes` | `Uint8Array`\<`B`\> | - |
| <a id="property-digest-2"></a> `digest` | `string` | Base58 of Blake2b-256 over `"TransactionData::"` followed by the bytes. |
| <a id="property-sender-1"></a> `sender` | `string` | The sender, who signed the bytes: `0x` and 64 lowercase hex digits. |
| <a id="property-transfers"></a> `transfers` | readonly [`SuiTransfer`](#suitransfer)[] | The transfers the signed commands name, each with the recipient it names (`SuiTransfer`). |
| <a id="property-untilepoch-1"></a> `untilEpoch` | `bigint` \| `null` | - |
| <a id="property-unusedpure"></a> `unusedPure` | readonly `Uint8Array`\<`B`\>[] | - |

***

### SuiUnsigned

What `build` hands the payer's wallet, and how it checks what comes back.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-request"></a> `request` | `object` |
| `request.accepted` | [`PaymentRequirements`](x402.md#paymentrequirements) |
| `request.expiration` | `"epoch-bounded"` |
| `request.kind` | `"sui-transaction"` |
| `request.pureInput` | `Uint8Array`\<`ArrayBuffer`\> |

#### Methods

##### complete()

> **complete**(`signed`, `sent?`): [`Refusal`](index.md#refusal) \| [`SuiPaymentPayload`](index.md#suipaymentpayload)

The payment, once the signed transaction carries H. `sent` is the transaction the client sent to the option's gas
station (`extra.gasStation`), base64 of its `TransactionData`: on the sponsored path it is required, and the signed
transaction must equal it in everything but the gas data (its owner, payment, price and budget), else
`sui/not-as-sent`, since a gas station that changed the sender, an input, a command or the expiration could raise
the amount or remove the lapse under a valid H.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `signed` | [`SuiPayload`](#suipayload) |
| `sent?` | `string` |

###### Returns

[`Refusal`](index.md#refusal) \| [`SuiPaymentPayload`](index.md#suipaymentpayload)

## Type Aliases

### SuiMark

> **SuiMark** = `"executed"` \| `"final"`

***

### SuiNetwork

> **SuiNetwork** = `"sui:mainnet"` \| `"sui:testnet"` \| `"sui:devnet"`

***

### SuiStatus

> **SuiStatus** = [`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`SuiMark`](#suimark), [`SuiCursor`](#suicursor)\>

The answer of `suiStatus`, as the profile `read-status` gives it, and on `settled` whether its act is the payment
presented. Positions are checkpoint sequence numbers, and the search's position is a `SuiCursor`. The one mark a query
can ask for is `final`, certified effects in a checkpoint; `executed`, a transaction the endpoint returns with no
checkpoint, is the state below it that the endpoint tells apart and no query names.

## Variables

### exactSui

> `const` **exactSui**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`PaymentRequired`](x402.md#paymentrequired); `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SuiUnsigned`](#suiunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"x402/exact/sui"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| [`X402Read`](aptos.md#x402read); `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SuiRef`](#suiref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SuiStatus`](#suistatus)\>; `tie`: (`accepts`, `request`) => \[`"x402"`, \{ `accepts`: readonly [`PaymentRequirements`](x402.md#paymentrequirements)[]; `request`: [`RequestCommitment`](x402.md#requestcommitment) \| [`ToolCallCommitment`](x402.md#toolcallcommitment); \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`PaymentRequirements`](x402.md#paymentrequirements); \}\>

`x402/exact/sui`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's facilitator executes the
transaction the payer signed; `status` reads it by the digest the signed bytes fix.

***

### MAX\_SUI\_BALANCE\_CHANGES

> `const` **MAX\_SUI\_BALANCE\_CHANGES**: `5461` = `5461`

The most balance changes the read takes of one executed transaction, Sui's own maximum. Each balance change is an
address's net change in one coin type, read from a coin the address holds among the objects the transaction modified
or wrote, or from an accumulator it wrote (`crates/sui-types/src/balance_change.rs`); execution fails a transaction
whose effects, as Sui estimates them, are over `max_serialized_tx_effects_size_bytes`, 512 KiB, and the estimate
counts 128 bytes for each object written or modified and at least 96 for each accumulator written
(`crates/sui-types/src/effects/mod.rs`, `estimate_effects_size_upperbound_v2`, which counts accumulator writes from
protocol version 141). So a transaction holds at most 524,288 / 96 = 5,461 (MystenLabs/sui mainnet-v1.85.3,
`crates/sui-protocol-config/src/lib.rs`). One with more is out of the reader's form.

***

### MAX\_SUI\_COIN\_TYPE\_LENGTH

> `const` **MAX\_SUI\_COIN\_TYPE\_LENGTH**: `42112` = `42_112`

The longest coin type, in characters, the read takes from a balance change, Sui's own maximum: a coin type holds at
most 128 nodes, the Move VM's limit on a type it writes, which the read also holds it to, each written in at most 329
characters, an address of `0x` and 64 hex digits, two identifiers of at most 128 characters
(`max_move_identifier_len`, from protocol version 9) after `::` each, and the `<`, `, ` or `>` that set it among its
type parameters: 128 × 329 = 42,112. A coin type with type parameters, such as a pool's share
`…::reserve::CToken<P, T>`, is a coin type all the same.

***

### MAX\_SUI\_CURSOR\_LENGTH

> `const` **MAX\_SUI\_CURSOR\_LENGTH**: `5000` = `5000`

The longest page cursor, in characters, a search position carries: lcp's own bound on what a position holds. The
endpoint takes a cursor back as an argument of a request, and Sui's GraphQL service takes a request of at most 5,000
bytes at its defaults (`max_query_payload_size`, MystenLabs/sui mainnet-v1.85.3,
`crates/sui-indexer-alt-graphql/src/config.rs`), so no cursor it can take back is longer. A page whose cursor is
longer is an answer over this bound.

***

### MAX\_SUI\_SEARCH\_PAGES

> `const` **MAX\_SUI\_SEARCH\_PAGES**: `8` = `8`

The pages one call of `status` reads of the search before it answers with the search's position: lcp's own bound on
the reads one call makes. The position carries the cursor of the last page read, and the next call resumes from it.

## Functions

### decodeSuiTx()

> **decodeSuiTx**(`base64`): [`Refusal`](index.md#refusal) \| [`SuiTx`](#suitx)\<`ArrayBuffer`\>

Decodes a base64 `TransactionData` V1 with a programmable kind. A programmable transaction with a type (a call's
type argument, a vector's element type, a funds withdrawal's type) that has a node at depth 16, Sui's type depth
limit, is `sui/tx-malformed`, the code of bytes that do not decode: @mysten/sui decodes a type by recursion, and the
bound gives the same answer whether this host's stack would hold the type or not. A V1 `TransactionData` of another
kind is `sui/not-programmable`, answered from its kind's tag before its body is decoded. The base64, the size bound
and the two tags are read without @mysten/sui: without it, bytes they refuse get the code they get with it, and any
other bytes are `sui/peer-missing`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `base64` | `string` |

#### Returns

[`Refusal`](index.md#refusal) \| [`SuiTx`](#suitx)\<`ArrayBuffer`\>

***

### suiCarrier()

> **suiCarrier**(`tx`): [`Refusal`](index.md#refusal) \| `` `0x${string}` ``

The hash carried by exactly one unused `Pure` input of exactly 32 bytes. A `tx` that is not a decoded transaction, an
object whose `unusedPure` is an array of `Uint8Array`s, is `sui/tx-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `tx` | [`SuiTx`](#suitx) |

#### Returns

[`Refusal`](index.md#refusal) \| `` `0x${string}` ``

***

### suiFloor()

> **suiFloor**(`input`): `bigint` \| [`Refusal`](index.md#refusal)

The agreement's floor, the smallest amount an agreement option can name, in the coin type's base units, by the gas
path the option fixes (the profile `x402-exact-sui`, rules 7 and 16): 0 where the buyer pays gas (`buyer`, the option
carrying neither `extra.gasStation` nor `extra.gasless`) or a sponsor does (`sponsored`, `extra.gasStation`); on the
gasless path (`gasless`, `extra.gasless` true) the larger of 1 and the coin type's smallest transfer on the network,
`smallestTransfer`: the minimum Sui's protocol configuration lists beside the coin type among the tokens a gasless
transaction may move (`gasless_allowed_token_types`), which the caller reads for the option's network, since a
protocol upgrade can change it; the option filter refuses an amount of `"0"` on that path. A gas path not one of the
three, or on the gasless path a `smallestTransfer` that is not a non-negative bigint, is `sui/floor-input`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `input` | \{ `gasPath`: `"buyer"` \| `"gasless"` \| `"sponsored"`; `smallestTransfer?`: `bigint`; \} |
| `input.gasPath` | `"buyer"` \| `"gasless"` \| `"sponsored"` |
| `input.smallestTransfer?` | `bigint` |

#### Returns

`bigint` \| [`Refusal`](index.md#refusal)

***

### suiRecover()

> **suiRecover**(`input`, `reader`): `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

Reads the hash back from the executed transaction alone, by its digest, the input's `tx`; the input's `option` is
the option the payment answers, an object, of which the read needs no member. An input whose `tx` is not base58 of
32 bytes, or whose option is not an object, is `sui/wrong-reader`, with nothing read. Bytes that do not hash to the
digest are `sui/unreadable`; bytes that do, and that `decodeSuiTx` refuses, give its refusal, as `suiStatus` reads
no act in them. Without @mysten/sui the transaction cannot be decoded: bytes that hash to the digest, of a
transaction that did not abort, are `sui/peer-missing`, after the input, the reader and the read are checked, which
need no peer. One call.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `input` | [`RecoverInput`](index.md#recoverinput)\<[`SuiNetwork`](#suinetwork), [`PaymentRequirements`](x402.md#paymentrequirements) \| [`MppChallenge`](mpp.md#mppchallenge)\> |
| `reader` | [`SuiReader`](#suireader) |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

***

### suiStatus()

> **suiStatus**(`ref`, `reader`, `query`): `Promise`\<[`SuiStatus`](#suistatus)\>

Answers the read of the recorded digest as the profile `read-status` gives it, with the search for H the profile
`x402/exact/sui` states, from the position at issue the reference states (`ref.position`), which `reference` takes
from the option the payment answers, as the seller issued it, and from nowhere else: the query gives none, and an
`after` a caller writes into it is not read (read-status rule 4). The digest is the single-use value: Sui derives it
from the signed bytes alone, so the transaction with it, succeeded or not, consumed it. That transaction must be
these bytes carrying this hash, else the answer is unreadable `unparseable`. It is classified from what landed: its
signer, the sender, against the option's payee and the reference's sender; the account it names, a positive balance
change the payee's address owns or a recipient a signed transfer names, against the payee; and whether it is another
act the caller gave by its reference. One with no checkpoint is in the state `executed`, after every checkpoint, so
after the position at issue, and below the final mark. An absent transaction can still land while the endpoint holds
transactions from the position at issue and the epoch at the search's head is not past its bound, or it has none;
past it, it lapsed. No read shows the digest's state: an absent digest is counted unconsumed only by its lookup and
by the search for H, which prove no absence, so the read never answers `instrument-live`, but `absence-unproven`
where the search is read whole and `search-incomplete` where it is not (read-status rule 22). The act the digest
names, found in a checkpoint, decides first, wherever it lies, at or before the position at issue included
(read-status rule 16). Wherever the digest is not found, and wherever what it names is not the act asked about, it
reads the search for H: the sender's transactions after the position at issue, or from the search's position an
earlier answer returned, to the last checkpoint the endpoint states it holds for the sender filter, or to the head a
position's cursor was read under, at most `MAX_SUI_SEARCH_PAGES` pages a call, each kept as it is read, each
transaction read as `bound` reads one, those that carry H classified as the digest's is. The search rests on the
endpoint's `sentAddress` listing, which can answer short without saying so, so it proves no absence: read to the
range's last checkpoint it is whole, and where the read would answer `failed`, `before-position` among them, it
answers `pending`, `absence-unproven`, its position that checkpoint, from which the next call reads on; a `failed`
answer would state as `through` the head the search reads to. A transaction it passes that does not hash to its
digest or does not decode is named among the items the search could not decode, and the search reads on past it, its
position carrying it. A page the endpoint fails, answers out of the reader's form, or answers with a cursor longer
than `MAX_SUI_CURSOR_LENGTH` ends the search at the position before that page, from which the next call reads it
again: where a page was read before it in the same call, the answer keeps what was read, `pending`,
`search-incomplete` at that position, or the act found; otherwise it is unreadable by the page's reason, `transport`,
`unparseable` or `too-large`, unless what was read settles the act or names it below the mark. A position at issue
above the last checkpoint the endpoint states for the sender filter is a range it has not reached: the answer is
`pending`, `search-incomplete`, with range left, at the search's position given where one was, an act the digest
names standing. Where the reference states no position the read reads the digest alone and makes no search: the act
it names stands, and where the read would state an absence the answer is `pending`, `absence-unproven` (read-status
rule 18). A range the endpoint does not state for the sender filter, one that begins after the position, or one that
ends before the checkpoint the search resumes after or a position's head, an endpoint behind the search, is
unreadable `history-gap`. The digest's own read rejected is unreadable `transport`; its answer out of the reader's
form `unparseable`; transaction bytes over the bound `too-large`; a reader for another network `chain-mismatch`; a
ref, a reader, a query or a search position that is not one, a ref whose position is not a checkpoint sequence number
below 2^64 as a bigint and a checkpoint digest in base58 among them, is `unparseable`, with nothing read.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`SuiRef`](#suiref) & `object` |
| `reader` | [`SuiReader`](#suireader) |
| `query` | [`StatusQuery`](index.md#statusquery)\<[`SuiRef`](#suiref) & `object`, `bigint`, [`SuiMark`](#suimark), [`SuiCursor`](#suicursor)\> |

#### Returns

`Promise`\<[`SuiStatus`](#suistatus)\>

## References

### AtIssue

Re-exports [AtIssue](index.md#atissue)

***

### Broadcaster

Re-exports [Broadcaster](index.md#broadcaster)

***

### SuiPaymentPayload

Re-exports [SuiPaymentPayload](index.md#suipaymentpayload)

***

### X402Read

Re-exports [X402Read](aptos.md#x402read)
