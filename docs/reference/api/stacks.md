---
title: "@integraledger/lcp/stacks"
description: "Stacks rail pieces: the transaction id, the reader a read goes through, the read of a payment by its origin and the nonce the origin signed, and the zero-party recovery of the ATR hash from a mined transaction."
---

# @integraledger/lcp/stacks

Stacks rail pieces: the transaction id, the reader a read goes through, the read of a payment by its origin and the
nonce the origin signed, and the zero-party recovery of the ATR hash from a mined transaction.

The read searches for H over the origin's nonces. The profile `mpp/charge/usdc/stacks` states the read.

## Interfaces

### StacksAssetEvent

A `fungible_token_asset` event of `asset_event_type` `transfer`, as the API lists it among a transaction's events.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-amount"></a> `amount` | `bigint` | - |
| <a id="property-assetid"></a> `assetId` | `string` | `asset.asset_id`: the token's contract, `::` and the token's name. |
| <a id="property-index"></a> `index` | `number` | `event_index`: its place among the transaction's events, as the endpoint lists them. |
| <a id="property-recipient"></a> `recipient` | `string` | - |
| <a id="property-sender"></a> `sender` | `string` | - |

***

### StacksCursor

The search's position: `nonce`, the next of the origin's nonces to read. Where the lookup's fallback was finding
that nonce's transaction, `low` and `high` are the heights between which, both included, lies the first block at
which the origin's last executed nonce reaches it; once they are one block, `page` is the next of that block's pages
of 50 transactions to read, every page before it read (absent for the first), and `found` the origin's transaction
at the nonce where a page read holds one, which the next call reads first, a read of it that fails ending that call
at this position (the profile `read-status`, rule 19); where that read shows it no longer deciding at the nonce, as a
reorganisation that moves it off the canonical chain makes it, the block is no longer one the nonce is known to pass
at, and that call finds the nonce's transaction again from the nonce's lookup (`stacksStatus`). `undecoded` holds the
transactions the search could not decode, by their ids, which `decide` writes (rule 19), so that each later call
names them again.

A Stacks block below Bitcoin finality can be replaced, so a nonce whose transaction was not at `bitcoin` when the
search read it is not passed for good, and neither is one whose transaction no lookup found: `again` is the lowest
such nonce, from which the search reads on once it has read to `to`, the last nonce of its pass; and `acts` the
transactions it found that carry H, the payer's own, below that mark, each with the height of its block, which the
next call reads again before anything else, so that a search never loses an act it found. `end` is the search's fixed
end, which the first call that read the transaction at the signed nonce at `bitcoin`, by which the payment presented
can no longer land, fixed: the last nonce the origin had taken at that call's tip, and that tip's height.

`from` is the first nonce of the search, the one it starts at with no search position, and `check` the digest of the
payment's keys and of every other member here, `undecoded` among them (`checkOf`): a position of another payment's
search, one of a search that started at another nonce, or one a writer changed, an item dropped from its `undecoded`
among them, is `unparseable`.

#### Extends

- [`CarriesUndecoded`](index.md#carriesundecoded)

#### Properties

| Property | Modifier | Type | Inherited from |
| ------ | ------ | ------ | ------ |
| <a id="property-acts"></a> `acts?` | `readonly` | readonly `object`[] | - |
| <a id="property-again"></a> `again?` | `readonly` | `bigint` | - |
| <a id="property-check"></a> `check` | `readonly` | `` `0x${string}` `` | - |
| <a id="property-end"></a> `end?` | `readonly` | `object` | - |
| `end.height` | `readonly` | `bigint` | - |
| `end.nonce` | `readonly` | `bigint` | - |
| <a id="property-found"></a> `found?` | `readonly` | `` `0x${string}` `` | - |
| <a id="property-from"></a> `from` | `readonly` | `bigint` | - |
| <a id="property-high"></a> `high?` | `readonly` | `bigint` | - |
| <a id="property-low"></a> `low?` | `readonly` | `bigint` | - |
| <a id="property-nonce"></a> `nonce` | `readonly` | `bigint` | - |
| <a id="property-page"></a> `page?` | `readonly` | `number` | - |
| <a id="property-to"></a> `to?` | `readonly` | `bigint` | - |
| <a id="property-undecoded"></a> `undecoded?` | `readonly` | readonly `string`[] | [`CarriesUndecoded`](index.md#carriesundecoded).[`undecoded`](index.md#property-undecoded) |

***

### StacksLanded

A mined transaction as the Stacks Blockchain API reports it (`GET /extended/v1/tx/<id>`, stacks-blockchain-api 9.9.0
`src/api/schemas/v1/entities/transactions.ts`). `raw` is the transaction's bytes (`GET /extended/v1/tx/<id>/raw`),
or null where the reader does not read them.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-blockheight"></a> `blockHeight` | `bigint` | - |
| <a id="property-call"></a> `call` | \{ `args`: readonly `` `0x${string}` ``[]; `contractId`: `string`; `functionName`: `string`; \} \| `null` | The contract call, with each argument's consensus serialization as `0x` hex; null for any other payload. |
| <a id="property-canonical"></a> `canonical` | `boolean` | `canonical`: the block is on the canonical chain. |
| <a id="property-events"></a> `events` | readonly [`StacksAssetEvent`](#stacksassetevent)[] | Its `fungible_token_asset` `transfer` events. |
| <a id="property-mined"></a> `mined` | `true` | - |
| <a id="property-raw"></a> `raw` | `Uint8Array`\<`ArrayBufferLike`\> \| `null` | - |
| <a id="property-sender-1"></a> `sender` | `object` | `sender_address` and `nonce`: the origin, never the sponsor. |
| `sender.address` | `string` | - |
| `sender.nonce` | `bigint` | - |
| <a id="property-sponsor"></a> `sponsor` | `string` \| `null` | `sponsor_address`, or null for a standard authorization. |
| <a id="property-status"></a> `status` | `"success"` \| `"abort_by_response"` \| `"abort_by_post_condition"` \| `"problematic_skipped"` | - |
| <a id="property-transfer"></a> `transfer` | \{ `amount`: `bigint`; `memo`: `` `0x${string}` ``; `recipient`: `string`; \} \| `null` | A token transfer's `recipient_address`, `amount` and 34-byte `memo` as `0x` hex; null for any other payload. |
| <a id="property-txid"></a> `txid` | `` `0x${string}` `` | `tx_id`. |
| <a id="property-unanchored"></a> `unanchored` | `boolean` | `is_unanchored`: in a microblock no anchor block has confirmed, so no block places it. |

***

### StacksListed

A transaction as a list of the API's names it: its id, its origin and its nonce.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-nonce-1"></a> `nonce` | `bigint` |
| <a id="property-sender-2"></a> `sender` | `string` |
| <a id="property-txid-1"></a> `txid` | `` `0x${string}` `` |

***

### StacksMempool

An unmined transaction: `pending`, or one of the `dropped_…` states. It decides nothing.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-mined-1"></a> `mined` | `false` |
| <a id="property-status-1"></a> `status` | `string` |

***

### StacksPage

A page of a list, with the count the list holds in all (`total`).

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-results"></a> `results` | readonly [`StacksListed`](#stackslisted)[] |
| <a id="property-total"></a> `total` | `number` |

***

### StacksReader

Bounded reads of one network's Stacks Blockchain API, stacks-blockchain-api 9.9.0's routes. Any failure rejects, for
example with `ReaderError` from `@integraledger/lcp/evm`: one of kind `too-large` reads as `too-large`, one of kind
`malformed` as `unparseable`, and any other rejection as `transport`, except one inside the search for H once the
search has moved past the position it started from, which holds the search there (`stacksStatus`). A route that
answers 404 for a height it does not know answers `{ unknownHeight: true }`, which is never absence.

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-network"></a> `network` | `readonly` | `` `stacks:${string}` `` |

#### Methods

##### accountNonce()

> **accountNonce**(`principal`, `tip`): `Promise`\<\{ `nonce`: `bigint`; \} \| \{ `unknownTip`: `true`; \}\>

`GET /v2/accounts/<principal>?proof=0&tip=<tip>`, `tip` the index block hash of a block as 64 hex digits in lower
case with no `0x`, which the read gives as the request takes it: stacks-core takes any other text as no `tip` and
answers from its latest block instead, without saying so (stacks-core 4.0.5, `stackslib/src/net/httpcore.rs`,
`TipRequest::from`). It is the Stacks node's own read of the account in the state of that block, which the API
serves from the node it runs on: `nonce`, the next nonce the account takes, 0 where the state holds no entry for
it. `unknownTip` where the node answers 404, as it does for a block it does not hold, which is never absence. The
read asks it at the chain tip, and at the block the position at issue names.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `principal` | `string` |
| `tip` | `string` |

###### Returns

`Promise`\<\{ `nonce`: `bigint`; \} \| \{ `unknownTip`: `true`; \}\>

##### byNonce()

> **byNonce**(`principal`, `nonce`): `Promise`\<readonly [`StacksListed`](#stackslisted)[]\>

`GET /extended/v1/tx/?from_address=<principal>&nonce=<nonce>`: the results, each by its id, origin and nonce.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `principal` | `string` |
| `nonce` | `bigint` |

###### Returns

`Promise`\<readonly [`StacksListed`](#stackslisted)[]\>

##### byOrigin()

> **byOrigin**(`principal`, `offset`): `Promise`\<[`StacksPage`](#stackspage)\>

`GET /extended/v1/tx/?from_address=<principal>&order=asc&limit=50&offset=<offset>`: a page of the origin's transactions.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `principal` | `string` |
| `offset` | `number` |

###### Returns

`Promise`\<[`StacksPage`](#stackspage)\>

##### inBlock()

> **inBlock**(`height`, `offset`): `Promise`\<[`StacksPage`](#stackspage) \| \{ `unknownHeight`: `true`; \}\>

`GET /extended/v1/tx/block_height/<height>?limit=50&offset=<offset>`: a page of a block's transactions.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `height` | `bigint` |
| `offset` | `number` |

###### Returns

`Promise`\<[`StacksPage`](#stackspage) \| \{ `unknownHeight`: `true`; \}\>

##### lastNonce()

> **lastNonce**(`principal`, `height`): `Promise`\<\{ `nonce`: `bigint` \| `null`; \} \| \{ `unknownHeight`: `true`; \}\>

`GET /extended/v1/address/<principal>/nonces?block_height=<height>`: `last_executed_tx_nonce` at that height, the
greatest nonce of the transactions the API indexed at or below it, null where it indexed none.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `principal` | `string` |
| `height` | `bigint` |

###### Returns

`Promise`\<\{ `nonce`: `bigint` \| `null`; \} \| \{ `unknownHeight`: `true`; \}\>

##### nextTenureBurn()

> **nextTenureBurn**(`height`): `Promise`\<`bigint` \| `null`\>

The Bitcoin height of the burn block of the first tenure that starts after the tenure of the Stacks block at
`height` and builds on it, read from the tenures the indexer lists with their burn blocks; null where it lists none
yet.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `height` | `bigint` |

###### Returns

`Promise`\<`bigint` \| `null`\>

##### tip()

> **tip**(): `Promise`\<\{ `burnHeight`: `bigint`; `height`: `bigint`; `indexBlockHash`: `` `0x${string}` ``; \}\>

`GET /extended`: the chain tip the indexer serves, `chain_tip`: its Stacks block height, its index block hash, and
the Bitcoin block height.

###### Returns

`Promise`\<\{ `burnHeight`: `bigint`; `height`: `bigint`; `indexBlockHash`: `` `0x${string}` ``; \}\>

##### transaction()

> **transaction**(`txid`): `Promise`\<[`StacksLanded`](#stackslanded) \| [`StacksMempool`](#stacksmempool) \| \{ `notFound`: `true`; \}\>

`GET /extended/v1/tx/<id>` with its events, and its bytes; `notFound` where the API does not know it.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `txid` | `` `0x${string}` `` |

###### Returns

`Promise`\<[`StacksLanded`](#stackslanded) \| [`StacksMempool`](#stacksmempool) \| \{ `notFound`: `true`; \}\>

***

### StacksRef

The read keys of a Stacks payment: its network, the origin and the nonce it signed as a decimal string, the payee,
the recipient of the challenge the payment answers, for the read's two party tests, each a principal as a Stacks node
writes it (the API's spelling, which the read compares as written), `signed`, the digest of what the
origin signed (`0x` and 64 hex digits), the member `presented` compares, `transaction`, the id of a standard
authorization's transaction, which is a hint the read takes first, and `position`, the position at issue. A sponsored
transaction's id is fixed only by the sponsor's signature, so its reference names none.

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-network-1"></a> `network` | `public` | `` `stacks:${string}` `` | - |
| <a id="property-nonce-2"></a> `nonce` | `public` | `string` | - |
| <a id="property-origin"></a> `origin` | `public` | `string` | - |
| <a id="property-payee"></a> `payee` | `public` | `string` | - |
| <a id="property-position"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `` `0x${string}` ``\> | The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a Stacks block height and that block's `index_block_hash`, `0x` and 64 hex digits in lower case. The pairing's `reference` takes it from that challenge alone; absent where it states none, and the read then has no position at issue. The read starts its search for H at the nonce the node reads for the origin in the state of the block that hash names, which a node that holds no such block refuses: so one read both gives the start and holds the position to the ledger. |
| <a id="property-signed"></a> `signed` | `public` | `` `0x${string}` `` | - |
| <a id="property-transaction"></a> `transaction?` | `public` | `` `0x${string}` `` | - |

## Type Aliases

### StacksMark

> **StacksMark** = `"block"` \| `"bitcoin"`

A Stacks mark: the block (`block`), and Bitcoin finality (`bitcoin`), the final one.

***

### StacksNetwork

> **StacksNetwork** = `` `stacks:${string}` ``

CAIP-2: `stacks:1` (mainnet), `stacks:2147483648` (testnet).

***

### StacksQuery

> **StacksQuery** = [`StatusQuery`](index.md#statusquery)\<[`StacksRef`](#stacksref), `bigint`, [`StacksMark`](#stacksmark), [`StacksCursor`](#stackscursor)\>

What `stacksStatus` takes beside the reference and the reader.

***

### StacksStatus

> **StacksStatus** = [`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`StacksMark`](#stacksmark), [`StacksCursor`](#stackscursor)\>

The answer of `stacksStatus`, as the profile `read-status` gives it. Its marks are `block` and `bitcoin`, in that
order, its position the block height, its search position a `StacksCursor`, and a transfer's place the index of its
event among the transaction's events, or `payload` for an STX token transfer.

## Variables

### MAX\_SEARCH\_NONCES

> `const` **MAX\_SEARCH\_NONCES**: `32` = `32`

The most of an origin's nonces one read searches for H: 32. The search covers every nonce the origin used after the
position it starts from, which a busy origin makes long, so one read reads at most these and answers
`search-incomplete` with the next nonce to read, from which the next read resumes.

***

### MAX\_STACKS\_TX\_BYTES

> `const` **MAX\_STACKS\_TX\_BYTES**: `16384` = `16_384`

The largest Stacks transaction lcp decodes, in bytes: 16,384. A credential carries the transaction whole, and no
Stacks specification lcp reads bounds a transaction's size below a block's, so lcp bounds the work of decoding one.

## Functions

### stacksRecover()

> **stacksRecover**(`input`, `reader`): `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

Zero-party: H from a mined, successful transaction: the fourth argument of its call to the contract's `transfer`, or
an STX token transfer's memo, H followed by two zero bytes; in one reader call, or three for a failed one. A failed
status is `stacks/not-success` once 6 Bitcoin blocks stand on the block that anchors the transaction's block, as
`stacksStatus` reads `bitcoin`, and `stacks/not-final` below that or where a mark read fails, since that block can be
replaced. An input or reader that is not one, a reader for another network, or an input whose `tx` is not a 32-byte
hash or whose option is not a challenge whose decoded request names a contract in `methodDetails.stacks` (its
`contractAddress`, `.` and its `contractName`) is `stacks/wrong-reader`, with nothing read; a failed read or an answer
of no documented shape, `stacks/unreadable`; an unknown or unmined transaction, or one not on the canonical chain,
`stacks/not-found`; no H in either form, `stacks/no-memo`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `input` | [`RecoverInput`](index.md#recoverinput)\<`` `stacks:${string}` ``, [`PaymentRequirements`](x402.md#paymentrequirements) \| [`MppChallenge`](mpp.md#mppchallenge)\> |
| `reader` | [`StacksReader`](#stacksreader) |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

***

### stacksStatus()

> **stacksStatus**(`ref`, `reader`, `query`): `Promise`\<[`StacksStatus`](#stacksstatus)\>

Answers the read of the act the query asks about as the profile `read-status` gives it, by the origin and the nonce
it signed (the profile `mpp/charge/usdc/stacks`). The read takes the tip, then the reference's transaction where it
names one, a hint that decides only where it is the origin's at the signed nonce; then the last nonce the account
took in the state of the tip block, by the node's read of the account at the tip's index block hash
(`StacksReader.accountNonce`), the signed nonce being consumed where that is at or past it; then, where the hint has
not, the origin's transaction at the signed nonce: by the lookup by origin and nonce (for nonce 0 a scan of the
origin's transactions), and where that finds none, by its fallback, a bisection of the origin's nonce by block height
and a read of every page of the block where the nonce passes it. That transaction, where it is the act at or above
the finality asked for, settles; otherwise the read searches for H every nonce the origin executed after the position
it starts from: the query's `search` where given, else the next nonce the node reads for the origin in the state of
the block the position at issue the reference states names by its hash (its `position`, which `reference` takes from
the challenge the payment answers; `StacksReader.accountNonce`), else 0; through the last the account took at the
tip, each found as the signed one is, at most `MAX_SEARCH_NONCES` in one read. Once the transaction at the signed
nonce is read at `bitcoin`, by which the payment presented can no longer land, and never before, the search's end is
fixed at the last nonce the origin had taken at that call's tip, which each position of the search carries with that
tip's height (`StacksCursor.end`); a node whose tip is below that height ends the search, `history-gap`. A `failed`
comes once the search has read the transaction of every nonce up to the end at `bitcoin`, whatever the origin took
after it, and once the call has read on past the end to a nonce whose transaction lies in a block above `through`, or
to the last nonce the tip shows taken: a reorganisation below `bitcoin` can put the origin's next nonce in the end
nonce's own block, so a call that stops before, at a read that fails or at its bound, answers `pending`,
`search-incomplete`, at the nonce it stopped at, and a nonce past the end that no lookup finds before that block holds
the `failed` as one up to the end does. The end bounds nothing else: each call reads on to the tip's last nonce, and
an act it finds above the end is answered as found. A nonce the search passes whose transaction is below `bitcoin`, which a reorganisation can
replace, or is found by no lookup, is not passed for good: a position past it carries the lowest
(`StacksCursor.again`) and the tip's last nonce when it was passed (`StacksCursor.to`), and once the search has read
to that one it reads on from the lowest; where it has read to the tip's last nonce, only a later tip gives it more to
read, and the answer states no range left. The acts found below that mark are carried too (`StacksCursor.acts`), by
the position of a search read whole as well, and the next call reads each again before anything else: a read of one
that fails, or that the API answers it does not know while the block it was seen in is below `bitcoin`
(`history-gap`), ends the search at the position the call began from; once that block is at `bitcoin`, such an answer
shows it gone, and it is dropped. The search proves absence: the node's reads of the origin's nonce at the block it
starts from and at the tip, each of a state a node that does not hold it refuses, witness that no nonce of the
account's between them is left unread. The position at issue is none of this ledger's, and proves nothing, where the
node, though it answers for the tip's block, answers none of the position's hash, or answers a nonce the chain does
not bear out, as it answers of another block: one past the nonce at the tip, or one past a nonce whose transaction
lies above the position's height, the one before the start among them, which is read before a `failed` rests on that
start, and which, found by no lookup, leaves the search proving no absence. The read then looks for the act from
where the nonce route answers the origin stood at that height, at most `MAX_SEARCH_NONCES` in a read, and with none
found answers `unreadable`, `position-mismatch` (read-status rules 4 and 19). A search position of another payment's
search, or one a writer changed, which its `check` shows, or one whose `from` is not the nonce the search starts at,
is `unparseable`. A transaction counts only on the canonical chain and included; its mark is `bitcoin` once 6 Bitcoin
blocks stand on the block that anchors it (`nextTenureBurn` against the tip's Bitcoin height), else `block`. A Stacks
transaction has no expiry, so the signed nonce never lapses; read at the tip, a nonce unconsumed there is unconsumed
at the final mark. Two transactions that decide at one nonce of the search, an answer no chain gives, are named as
items it could not decode, and the search reads on past them, its position carrying them; at the signed nonce, which
the read names by its number, they are `unparseable`. The search's position, a `StacksCursor`, names the next nonce
to read and, inside that nonce's fallback, the range its bisection narrowed to, or the page of the block it reached
and the transaction at the nonce a page read held. A read inside the search that ends it keeps what was read: a read
of a nonce's lookup or of its fallback, the read of a transaction either names among them, or the mark read of the
transaction it finds, that the reader rejects, answers out of its form or answers for a height the route does not
know, holds the search where the next call reads that read again (at the nonce, or at the fallback's range or page),
so that every call that reads anything moves it on; a nonce the node names executed whose transaction none of those
reads finds is read past, so that an act after it is found, and read again by a later call. Where that is the
position the search started from, the search moved nowhere, and the answer is `unreadable` by that read's reason, and
`history-gap` where the call began at a nonce whose transaction is not found, unless what the read found settles or
is below the mark asked for. The transaction at the nonce an earlier call's page held, which the position carries as
`found`, is read first, before the block's pages: a read of it that the reader rejects or answers out of its form, or
that the API answers it does not know or holds unmined while the block it was read in is below `bitcoin`
(`history-gap`), ends the search at the position the call began from, which still carries it, however far the pages
would move it on, and is answered so. One the API answers so once that block is at `bitcoin`, or answers as no longer
deciding at the nonce, as one a reorganisation moved off the canonical chain, shows that the block is no longer one
the nonce is known to pass at, and the nonce's transaction can land again, in another block or not yet: the read
finds it again as it would with no position inside that nonce, by the lookup by origin and nonce, then the fallback's
bisection from the height of the position at issue, or 1, to the tip, never reading that transaction again in the
call. It goes back no further: each read of that lookup is kept in the position as before, so a node that serves few
reads a call still moves the search on; a position carries as `found` only a transaction a read in the same call
showed deciding at the nonce, so the lookup starts again once for each transaction that decided at one call and not
at a later one, never in a cycle on a chain that stands; and a search read whole gives no position but for the acts
it carries, the next call reading its range again from its start. Every other read, made before the search, ends the
search where it began where it fails, and so answers likewise: a rejection `transport`, `too-large` or `unparseable`
by its kind, an answer of no documented shape `unparseable`, a height a route does not know `history-gap`, unless
what was read before it decides the answer so. A reader for another network than the reference's is `chain-mismatch`.
A reference whose payee or origin is not a principal as a Stacks node writes it, or whose position at issue is not a
height below 2^64 with an `index_block_hash` (`0x` and 64 hex digits in lower case), and a reference or query not of
its form (a search position among them that is not a `StacksCursor`: `check`, a 32-byte digest; a nonce below 2^64;
`from`, a nonce at most that, and `again`, one from `from` and below it, with `to`, a nonce; `acts`, each a
transaction id and a height; `end`, a nonce and a height; `low` and `high` together, heights from 1, `low` at most
`high`; `page`, a whole number, and `found`, a 32-byte hash, only where they are one block; `undecoded`, transaction
ids), are `unparseable`, with nothing read. A `settled` answer states `presented`: `yes` where the digest of what the
landed transaction's origin signed is the reference's `signed`, `no` where it differs, and `unshown` where the reader
gives no bytes that are the transaction's. Every `failed` answer states as `through` the highest block, at `bitcoin`,
of the transactions up to the end that call read. A position at issue above the tip is a range the node has not
reached: the read makes no search for H; the reads before it, of the reference's transaction and of the signed
nonce's, whose fallback then bisects from height 1, stand where one is the act, and it answers otherwise `pending`,
`search-incomplete`, with range left, at the search position given (read-status rules 18 and 19). Where the reference
states no position at issue the read has none (read-status rule 18), and states an absence only by its search from
nonce 0, which proves it.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`StacksRef`](#stacksref) & `object` |
| `reader` | [`StacksReader`](#stacksreader) |
| `query` | [`StacksQuery`](#stacksquery) |

#### Returns

`Promise`\<[`StacksStatus`](#stacksstatus)\>

***

### stacksTxid()

> **stacksTxid**(`wire`): `` `0x${string}` ``

SHA-512/256 of a transaction's whole consensus serialization, as `0x` and lowercase hex. Throws TypeError when `wire`
is not a `Uint8Array`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `wire` | `Uint8Array` |

#### Returns

`` `0x${string}` ``

## References

### AtIssue

Re-exports [AtIssue](index.md#atissue)
