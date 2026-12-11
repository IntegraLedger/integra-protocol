---
title: "@integraledger/lcp/tron"
description: "Tron: the pairing `x402/exact/tron/lcp-trc20-memo`, whose payer-signed TRC-20 transfer carries the ATR hash as its memo, `raw_data.data`, in LCP string form, and the transaction pieces it uses."
---

# @integraledger/lcp/tron

Tron: the pairing `x402/exact/tron/lcp-trc20-memo`, whose payer-signed TRC-20 transfer carries the ATR hash as its
memo, `raw_data.data`, in LCP string form, and the transaction pieces it uses.

The pieces are protobuf for the fields the profile uses, base58check addresses and the transaction id. Settlement is
read by transaction id through a bounded reader.

## Interfaces

### TronBlock

A block as `getblockbylimitnext` and `getblockbynum` give it: its `blockID`, the `number` and `parentHash` of its
header's `raw_data`, and the `raw_data_hex` of each of its `transactions`, in order (java-tron at `4e8389f1`,
`framework/src/main/java/org/tron/core/services/http/Util.java:137-148`, `:295-298`).

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-blockid"></a> `blockId` | `` `0x${string}` `` |
| <a id="property-number"></a> `number` | `bigint` |
| <a id="property-parenthash"></a> `parentHash` | `` `0x${string}` `` |
| <a id="property-transactions"></a> `transactions` | readonly `string`[] |

***

### TronChoice

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-accepted"></a> `accepted` | [`PaymentRequirements`](x402.md#paymentrequirements) | - |
| <a id="property-feelimit"></a> `feeLimit` | `bigint` | In sun, from 1 to 15,000,000,000. |
| <a id="property-now"></a> `now` | `bigint` | Milliseconds since the epoch. |
| <a id="property-payer"></a> `payer` | `string` | The payer's base58check address. |
| <a id="property-refblock"></a> `refBlock` | `object` | A recent block from the buyer's FullNode. |
| `refBlock.id` | `` `0x${string}` `` | - |
| `refBlock.number` | `bigint` | - |
| <a id="property-required"></a> `required` | [`PaymentRequired`](x402.md#paymentrequired) | - |

***

### TronCursor

The search's position: the last block it linked, by its number and `blockID`, at or below the solidified head; and
`skip`, the transactions of the block after it already read, in the block's order, where a read ended the search
inside that block and the block is at or below the solidified head; `span`, where the node answered ranges of fewer
than `TRON_BOUNDS.rangeBlocks` blocks, the blocks of the last range it answered at the width asked, or fewer where it
refused a range since, over the reader's byte bound or not in time; and `undecoded`, the items the search could not
decode, by their ids, which `decide` writes (the profile `read-status`, rule 19). A `pending` answer returns it, and
the next call takes it as `query.search` and reads on from the block after it, passing over the first `skip` of its
transactions where it reads that block at the solidified level, its first range asking twice `span` blocks, at most
`TRON_BOUNDS.rangeBlocks`, and names each item it carries again. Only `number` and `skip` move the search.

#### Extends

- [`CarriesUndecoded`](index.md#carriesundecoded)

#### Properties

| Property | Modifier | Type | Description | Inherited from |
| ------ | ------ | ------ | ------ | ------ |
| <a id="property-blockid-1"></a> `blockId` | `readonly` | `` `0x${string}` `` | - | - |
| <a id="property-number-1"></a> `number` | `readonly` | `bigint` | - | - |
| <a id="property-skip"></a> `skip?` | `readonly` | `number` | A positive integer; absent where no transaction of the block after `number` was read. | - |
| <a id="property-span"></a> `span?` | `readonly` | `number` | A positive integer; absent where the node answered every range at the width asked, up to `TRON_BOUNDS.rangeBlocks`. | - |
| <a id="property-undecoded"></a> `undecoded?` | `readonly` | readonly `string`[] | - | [`CarriesUndecoded`](index.md#carriesundecoded).[`undecoded`](index.md#property-undecoded) |

***

### TronInfo

A transaction in a block as `gettransactioninfobyid` answers it, java-tron's `TransactionInfo` (java-tron at
`4e8389f1`, `protocol/src/main/protos/core/Tron.proto:453-490`).

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-blocknumber"></a> `blockNumber` | `bigint` | `blockNumber`: the number of the block that holds the transaction. |
| <a id="property-failed"></a> `failed?` | `boolean` | True where the answer's top-level `result` is `FAILED`, java-tron's mark of a transaction whose run failed (`chainbase/src/main/java/org/tron/core/capsule/utils/TransactionUtil.java:67-72`); absent or false where that `result` is `SUCESS` or absent, java-tron writing none at that default. The read takes a transaction so marked to have failed, whatever its receipt's result. |
| <a id="property-logs"></a> `logs` | readonly `object`[] | `address` is 20-byte hex as the node returns it; `data`, where given, the log's data in hex. |
| <a id="property-result"></a> `result?` | `string` | `receipt.result` as the node returns it, where it gives one: "SUCCESS", "REVERT", "OUT_OF_ENERGY", … for a transaction that runs contract code, its one contract a `TriggerSmartContract` or a `CreateSmartContract`. Absent where the node gives none, as java-tron gives none for a transaction that runs no contract code, a TRX `TransferContract` or a TRC-10 `TransferAssetContract` among them: it sets the receipt's result only for a transaction that runs contract code (`chainbase/src/main/java/org/tron/core/db/TransactionTrace.java:117-120`, `:354-359`), and writes no field left at its default (`framework/src/main/java/org/tron/core/services/http/JsonFormat.java:154`). The read takes a transaction that runs contract code to have succeeded only where this is `SUCCESS`, and an answer that gives none for one as out of the reader's documented shape. It reads none for a transaction that runs no contract code: java-tron puts such a transaction in a block only where its contract ran (`framework/src/main/java/org/tron/common/runtime/RuntimeImpl.java:44-59`, `framework/src/main/java/org/tron/core/db/Manager.java:1739-1754`, `:1897`), so in a block it succeeded. |

***

### TronNow

A node's latest block at a level, as its `getnowblock` names it: its number, its `blockID` and its time in ms.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-blockid-2"></a> `blockId` | `` `0x${string}` `` |
| <a id="property-number-2"></a> `number` | `bigint` |
| <a id="property-timestamp"></a> `timestamp` | `bigint` |

***

### TronRaw

The `Transaction.raw` fields this profile uses. `B` is what its bytes are backed by: `decodeTronTx` gives
`TronRaw<ArrayBuffer>`, each byte field in its own fresh `ArrayBuffer`, and `encodeTronRaw` and `tronCarrier` take
any backing.

#### Type Parameters

| Type Parameter | Default type |
| ------ | ------ |
| `B` *extends* `ArrayBufferLike` | `ArrayBufferLike` |

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-calldata"></a> `callData` | `Uint8Array`\<`B`\> |
| <a id="property-contractaddress"></a> `contractAddress` | `Uint8Array`\<`B`\> |
| <a id="property-data"></a> `data` | `Uint8Array`\<`B`\> |
| <a id="property-expiration"></a> `expiration` | `bigint` |
| <a id="property-feelimit-1"></a> `feeLimit` | `bigint` |
| <a id="property-owner"></a> `owner` | `Uint8Array`\<`B`\> |
| <a id="property-refblockbytes"></a> `refBlockBytes` | `Uint8Array`\<`B`\> |
| <a id="property-refblockhash"></a> `refBlockHash` | `Uint8Array`\<`B`\> |
| <a id="property-timestamp-1"></a> `timestamp` | `bigint` |

***

### TronReader

Bounded, read-only calls against one network's FullNode: its `/walletsolidity` API for solidified data and its
`/wallet` API at the head. Every failure rejects, for example with `ReaderError` from `@integraledger/lcp/evm`, and
reads as unreadable `transport`; a rejection whose `kind` is `too-large`, as `ReaderError` carries it, is an answer over
the reader's byte bound, and one whose `kind` is `timeout` a call the node did not answer in the reader's time. A
reader's bound on an answer that holds one block, `block`'s and `blocks`' asked for one block, admits
`TRON_BOUNDS.blockAnswerBytes`, the largest a block the network takes can answer, so that a valid block is never over
it; a range of `blocks` of more blocks that rejects `too-large` or `timeout` is asked again at half its width.

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-network"></a> `network` | `readonly` | `` `tron:${number}` `` |

#### Methods

##### block()

> **block**(`num`, `level`): `Promise`\<\{ `block`: [`TronBlock`](#tronblock) \| `null`; \}\>

`getblockbynum` at the level: the block, or null for the node's `{}`, java-tron's answer for a block it does not hold
at that level, which the read takes as that, whatever the node's latest block.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `num` | `bigint` |
| `level` | [`TronLevel`](#tronlevel) |

###### Returns

`Promise`\<\{ `block`: [`TronBlock`](#tronblock) \| `null`; \}\>

##### blocks()

> **blocks**(`start`, `end`, `level`): `Promise`\<\{ `blocks`: readonly [`TronBlock`](#tronblock)[]; `head`: `bigint` \| `null`; \}\>

`getblockbylimitnext` under `/walletsolidity` ("solid") or `/wallet` ("head"): the blocks from `start` up to `end`,
not including it, at most 100, in the order the node gives them, none for its `{}`; and `head`, the number of that
node's latest block at that level, read from that same node before the call, or null where the reader cannot. A
block the answer leaves out ends the search, `history-gap`, where `head` is below it, the node's own statement
that it is behind; where `head` is at or past it, or null, which shows nothing of where the node stands, the block
is read alone by `block`. java-tron answers the first `end - start` blocks its block store holds whose key is at or
above `start`'s, a key being the block's number, eight bytes big-endian, then its hash, so in the order of their
numbers: for a `start` below the lowest block a node holds above the genesis block, as a lite full node keeps the
genesis block and only its latest blocks, 65,536 by default, the answer begins at that lowest block, above the one
asked, and is never empty (java-tron at `4e8389f1`:
`framework/src/main/java/org/tron/core/services/http/GetBlockByLimitNextServlet.java:45-46`,
`framework/src/main/java/org/tron/core/Wallet.java:1848-1855`,
`chainbase/src/main/java/org/tron/core/db/BlockStore.java:41-44`,
`chainbase/src/main/java/org/tron/core/db2/core/Chainbase.java:172-205`,
`chainbase/src/main/java/org/tron/common/storage/leveldb/LevelDbDataSourceImpl.java:345-363`,
`chainbase/src/main/java/org/tron/common/storage/rocksdb/RocksDbDataSourceImpl.java:362-378`,
`common/src/main/java/org/tron/common/utils/Sha256Hash.java:252-258`,
`plugins/src/main/java/common/org/tron/plugins/DbLite.java:47`, `:460-485`). A block above the one asked at its
place so shows the node holds none from that one up to it, and ends the search, `history-gap`.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `start` | `bigint` |
| `end` | `bigint` |
| `level` | [`TronLevel`](#tronlevel) |

###### Returns

`Promise`\<\{ `blocks`: readonly [`TronBlock`](#tronblock)[]; `head`: `bigint` \| `null`; \}\>

##### info()

> **info**(`txid`, `level`): `Promise`\<[`TronInfo`](#troninfo) \| \{ `notFound`: `true`; `timestamp`: `bigint` \| `null`; \}\>

`/walletsolidity/gettransactioninfobyid` ("solid") or `/wallet/gettransactioninfobyid` ("head"). Found, a
`TronInfo`: its block number, its logs, `result`, its `receipt.result`, only where the node gives one, which java-tron
gives for a transaction that runs contract code and not for one that runs none, and `failed`, true where the
answer's top-level `result` is `FAILED`. When the node does
not know the transaction, `notFound` with `timestamp`: the time in milliseconds of the latest block at that level
on the node that answered (`/walletsolidity/getnowblock` or `/wallet/getnowblock`), read from that same node before
the lookup, or null when the reader cannot read it from that node. For the presented transaction, a time below the
solidified head the read took first shows the node behind that head and ends the read, `history-gap`, and a lookup
naming no time reads the id at its level as neither consumed nor unconsumed; a transaction the search finds that a
lookup does not return ends the search, `history-gap`, whatever time it names.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `txid` | `` `0x${string}` `` |
| `level` | [`TronLevel`](#tronlevel) |

###### Returns

`Promise`\<[`TronInfo`](#troninfo) \| \{ `notFound`: `true`; `timestamp`: `bigint` \| `null`; \}\>

##### now()

> **now**(`level`): `Promise`\<[`TronNow`](#tronnow)\>

`/walletsolidity/getnowblock` ("solid") or `/wallet/getnowblock` ("head"): the latest block at that level.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `level` | [`TronLevel`](#tronlevel) |

###### Returns

`Promise`\<[`TronNow`](#tronnow)\>

##### transaction()

> **transaction**(`txid`): `Promise`\<\{ `rawDataHex`: `string`; \} \| `null`\>

`/walletsolidity/gettransactionbyid`; null: none.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `txid` | `` `0x${string}` `` |

###### Returns

`Promise`\<\{ `rawDataHex`: `string`; \} \| `null`\>

***

### TronRef

The read keys `reference` returns, JSON-serialisable but for `position`'s number, a bigint. `raw` is the `raw_data`
the owner signed, lowercase hex, which is the payment presented; `txid` its SHA-256, the single-use value; `asset`
the contract's 21-byte address; `expiration` decimal milliseconds; `payer` the transaction's owner in base58check,
read from the signed bytes; `payee` the `payTo` of the option the payment answers, the key of the two party tests and
no search key; and `position` the position at issue that option states, where it states one.

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-asset"></a> `asset` | `public` | `` `0x${string}` `` | - |
| <a id="property-expiration-1"></a> `expiration` | `public` | `string` | - |
| <a id="property-network-1"></a> `network` | `public` | `` `tron:${number}` `` | - |
| <a id="property-payee"></a> `payee` | `public` | `string` | - |
| <a id="property-payer-1"></a> `payer` | `public` | `string` | - |
| <a id="property-position"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `string`\> | The position at issue the option the payment answers states in `extra.legalContextPosition`, as the seller issued it (read-status rule 4): a solidified block number and that block's `blockID`, 64 hex digits in lower case as java-tron writes it. `reference` takes it from that option alone; absent where it states none. `tronStatus` searches from the block after it, and reads with no position where it is absent. |
| <a id="property-raw"></a> `raw` | `public` | `string` | - |
| <a id="property-txid"></a> `txid` | `public` | `` `0x${string}` `` | - |

***

### TronUnsigned

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-request"></a> `request` | `object` | What the payer signs. `rawBytes` is the transaction's `raw_data`, `Transaction.raw` as `encodeTronRaw` writes it; `txid` is its SHA-256, the 32-byte transaction id. `tronRequest` reads them. |
| `request.kind` | `"tron-txid"` | - |
| `request.rawBytes` | `Uint8Array`\<`ArrayBuffer`\> | - |
| `request.txid` | `Uint8Array`\<`ArrayBuffer`\> | - |

#### Methods

##### complete()

> **complete**(`signature`): [`Refusal`](index.md#refusal) \| [`TronPayment`](index.md#tronpayment)

Takes the 65-byte secp256k1 signature `r ‖ s ‖ v`, v in {0, 1, 27, 28}.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `signature` | `Uint8Array` |

###### Returns

[`Refusal`](index.md#refusal) \| [`TronPayment`](index.md#tronpayment)

## Type Aliases

### TronLevel

> **TronLevel** = `"solid"` \| `"head"`

The level a read goes through: the full node's `/walletsolidity` API ("solid") or its `/wallet` API ("head").

***

### TronMark

> **TronMark** = `"head"` \| `"solidified"`

***

### TronNetwork

> **TronNetwork** = `` `tron:${number}` ``

CAIP-2 with the decimal chain id: tron:728126428 mainnet, tron:3448148188 Nile, tron:2494104990 Shasta.

***

### TronQuery

> **TronQuery** = [`StatusQuery`](index.md#statusquery)\<[`TronRef`](#tronref), `bigint`, [`TronMark`](#tronmark), [`TronCursor`](#troncursor)\>

The query `tronStatus` takes: the profile `read-status`'s, its search position a `TronCursor`.

***

### TronStatus

> **TronStatus** = [`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`TronMark`](#tronmark), [`TronCursor`](#troncursor)\>

The answer of `tronStatus`, as the profile `read-status` gives it. Its marks are `head` and `solidified`, in that
order, its position the block number and its search position a `TronCursor`. A `settled` answer states `presented`:
`yes` where the settled transaction's id is the reference's, the id being the SHA-256 of the `raw_data` the owner
signed, and `no` otherwise; its `signer` is the transaction's owner in base58check, and its `authority` the
contract's `Permission_id`, as `Permission_id 0`, 0 where the transaction names none.

## Variables

### exactTronMemo

> `const` **exactTronMemo**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`PaymentRequired`](x402.md#paymentrequired); `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`c`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`TronUnsigned`](#tronunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"x402/exact/tron/lcp-trc20-memo"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| [`X402Read`](aptos.md#x402read); `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`TronRef`](#tronref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`TronStatus`](#tronstatus)\>; `tie`: (`accepts`, `request`) => \[`"x402"`, \{ `accepts`: readonly [`PaymentRequirements`](x402.md#paymentrequirements)[]; `request`: [`RequestCommitment`](x402.md#requestcommitment) \| [`ToolCallCommitment`](x402.md#toolcallcommitment); \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`PaymentRequirements`](x402.md#paymentrequirements); \}\>

`x402/exact/tron/lcp-trc20-memo`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's facilitator
broadcasts the TRC-20 transfer the payer signed; `status` reads it by transaction id.

***

### LCP\_TRC20\_MEMO

> `const` **LCP\_TRC20\_MEMO**: `"lcp-trc20-memo"` = `"lcp-trc20-memo"`

***

### TRANSFER\_SELECTOR

> `const` **TRANSFER\_SELECTOR**: `"a9059cbb"` = `"a9059cbb"`

transfer(address,uint256)

***

### TRANSFER\_TOPIC

> `const` **TRANSFER\_TOPIC**: `"ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"` = `"ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"`

keccak256("Transfer(address,address,uint256)")

***

### TRIGGER\_SMART\_CONTRACT

> `const` **TRIGGER\_SMART\_CONTRACT**: `31` = `31`

***

### TRIGGER\_URL

> `const` **TRIGGER\_URL**: `"type.googleapis.com/protocol.TriggerSmartContract"` = `"type.googleapis.com/protocol.TriggerSmartContract"`

***

### TRON\_BOUNDS

> `const` **TRON\_BOUNDS**: `Readonly`\<\{ `blockAnswerBytes`: `52026000`; `callData`: `68`; `feeLimit`: `15000000000`; `maxTimeoutSeconds`: `86340`; `rangeBlocks`: `100`; `searchBlocks`: `200`; `signatureBytes`: `65`; `signatures`: `5`; `transactionHex`: `8192`; \}\>

The pairing's bounds, each the chain's, the profile's or lcp's own resource bound, with its reason.
`transactionHex`: lcp's bound on a signed transaction's hex digits, which the profile's transaction fits many times
over and which bounds what is decoded. `signatures`: lcp's bound on the signatures decoded, enough for an owner's
permission of five keys. `signatureBytes`: a secp256k1 signature `r ‖ s ‖ v`. `callData`: `transfer(address,uint256)`,
its selector and two 32-byte words. `feeLimit`: the network's largest `fee_limit` in sun. `maxTimeoutSeconds`: the
profile's, which keeps a signed `expiration` within the node's 24-hour cap. `rangeBlocks`: the node's own bound on a
range of `getblockbylimitnext` (java-tron at `4e8389f1`, `GetBlockByLimitNextServlet.java:18`). `searchBlocks`: lcp's
resource bound, the blocks one call of `tronStatus` reads of its search, two full ranges, so that each call's reads
are bounded; the next call takes the search's position. `blockAnswerBytes`: the bytes of the largest answer of one
block the network can give, which a reader's bound on an answer of one block admits (`TronReader`), since no HTTP
call of java-tron lists a block's transactions in parts, so that a block is read whole or not at all; derived from
java-tron at `GreatVoyage-v4.8.2.4` (`4e8389f1`). A block takes at most 2,001,000 bytes, the most a node takes from
a peer: `BLOCK_SIZE`, 2,000,000, and 1,000 (`common/src/main/java/org/tron/core/config/Parameter.java:76`,
`framework/src/main/java/org/tron/core/net/messagehandler/BlockMsgHandler.java:54`, `:65`). Its answer
(`framework/src/main/java/org/tron/core/services/http/Util.java:137-149`, `:252-303`) writes each field set, by
`JsonFormat` (`framework/src/main/java/org/tron/core/services/http/JsonFormat.java:152-190`, `:322-445`; unknown
fields are not written), as its name and its value: over every message a block reaches in
`protocol/src/main/protos/core/Tron.proto` and the contracts of `protocol/src/main/protos/core/contract/`, at most 19
characters for each byte the field takes, the most being `"consume_user_resource_percent":"127",` for two bytes, an
int64 written as a string; each byte of `raw_data` again as two hex digits in `raw_data_hex`; and, for each
transaction, at most 300 characters more (`txID`, the name of `raw_data_hex`, `contract_address`, and its one contract
written with its `type` even where that is the default; `framework/src/main/java/org/tron/core/db/Manager.java:1518`).
A transaction takes at least 67 bytes, a signature of at least 65 bytes with its tag and length
(`chainbase/src/main/java/org/tron/core/capsule/TransactionCapsule.java:244`, `:654`), or a shielded spend in its
place (`actuator/src/main/java/org/tron/core/actuator/ShieldedTransferActuator.java:370-373`), so those take under 4.5
characters a byte. Under 25.5 characters for each byte of a block, with the answer's own members (`blockID`, the
`block` of `getblockbylimitnext`): 26 for each of 2,001,000 bytes.

## Functions

### decodeTronTx()

> **decodeTronTx**(`hex`): [`Refusal`](index.md#refusal) \| \{ `raw`: [`TronRaw`](#tronraw)\<`ArrayBuffer`\>; `rawBytes`: `Uint8Array`\<`ArrayBuffer`\>; `signatures`: `Uint8Array`\<`ArrayBuffer`\>[]; \}

Decodes a signed `Transaction` from lowercase hex: `raw_data` with exactly one `TriggerSmartContract` and only the
fields TronRaw names, and 1 to 5 signatures of 65 bytes. The raw bytes must be exactly what `encodeTronRaw` writes
for the fields read.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `hex` | `string` |

#### Returns

[`Refusal`](index.md#refusal) \| \{ `raw`: [`TronRaw`](#tronraw)\<`ArrayBuffer`\>; `rawBytes`: `Uint8Array`\<`ArrayBuffer`\>; `signatures`: `Uint8Array`\<`ArrayBuffer`\>[]; \}

***

### encodeTronRaw()

> **encodeTronRaw**(`r`): `Uint8Array`\<`ArrayBuffer`\>

`Transaction.raw` as java-tron serialises it: fields in ascending order, default values omitted. Throws TypeError
when `r` is not an object, a bytes field is not a `Uint8Array`, or `expiration`, `timestamp` or `feeLimit` is not a
bigint from 0 below 2^63, the values `decodeTronTx` reads back.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `r` | [`TronRaw`](#tronraw) |

#### Returns

`Uint8Array`\<`ArrayBuffer`\>

***

### tronAddress()

> **tronAddress**(`address`): `Promise`\<`Uint8Array`\<`ArrayBuffer`\> \| [`Refusal`](index.md#refusal)\>

Decodes a base58check address to its 21 bytes, which begin 0x41. The checksum is SHA-256 twice.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `address` | `string` |

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBuffer`\> \| [`Refusal`](index.md#refusal)\>

***

### tronCarrier()

> **tronCarrier**(`tx`): `Promise`\<[`Refusal`](index.md#refusal) \| \{ `h`: `` `0x${string}` ``; `txid`: `` `0x${string}` ``; \}\>

The hash in the memo of a transaction whose one contract calls `transfer`, and the transaction id. A `tx` that is not
`decodeTronTx`'s `{ raw, rawBytes }` is `tron/tx-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `tx` | \{ `raw`: [`TronRaw`](#tronraw); `rawBytes`: `Uint8Array`; \} |
| `tx.raw` | [`TronRaw`](#tronraw) |
| `tx.rawBytes` | `Uint8Array` |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| \{ `h`: `` `0x${string}` ``; `txid`: `` `0x${string}` ``; \}\>

***

### tronRecover()

> **tronRecover**(`input`, `reader`): `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

Recovers the hash from the transaction id alone: the memo of the transaction whose raw bytes hash to the id. A ref
whose `txid` is not a 32-byte hash is `tron/wrong-reader`, with nothing read. Raw data longer than the size bound
`decodeTronTx` reads is `tron/tx-too-large`, the code that function gives such a transaction. Raw data whose SHA-256
is not the id is not the transaction it names, and is `tron/unreadable`, as a failed read is. The input's `tx` is the
id, and its `option` the option the payment answers, an object, of which the read needs no member; an input whose
`tx` is not a 32-byte hash, or whose option is not an object, is `tron/wrong-reader`, with nothing read. One call.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `input` | [`RecoverInput`](index.md#recoverinput)\<`` `tron:${number}` ``, [`PaymentRequirements`](x402.md#paymentrequirements) \| [`MppChallenge`](mpp.md#mppchallenge)\> |
| `reader` | [`TronReader`](#tronreader) |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

***

### tronRequest()

> **tronRequest**(`rawBytes`): `Promise`\<[`Refusal`](index.md#refusal) \| \{ `amount`: `string`; `asset`: `string`; `h`: `` `0x${string}` ``; `payer`: `string`; `payTo`: `string`; `raw`: [`TronRaw`](#tronraw)\<`ArrayBuffer`\>; `txid`: `Uint8Array`\<`ArrayBuffer`\>; \}\>

Reads the `raw_data` a `tron-txid` request carries, as `decodeTronTx` reads a signed transaction's and `tronCarrier`
reads its call and memo, with their codes, and gives `txid`, its SHA-256, which is the request's `txid` when the bytes
are its `rawBytes`. `raw` is every field the bytes hold, which are all the fields `decodeTronTx` admits: the reference
block's bytes and hash, `expiration` and `timestamp` in milliseconds, the memo `data`, `fee_limit` in sun, and the one
contract, a `TriggerSmartContract` with no call value from `owner` to `contractAddress` whose call data is
`transfer(address,uint256)`. Read from them: `payer`, the owner, and `asset`, the contract, in base58check; `payTo`,
the transfer's recipient, its address word's last 20 bytes under 0x41, in base58check; `amount`, the transfer's
value, in decimal; and `h`, the hash the memo carries. Bytes longer than the longest transaction `decodeTronTx` reads,
4,096 bytes, are `tron/tx-too-large`, and a value that is not a `Uint8Array` `tron/tx-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `rawBytes` | `Uint8Array` |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| \{ `amount`: `string`; `asset`: `string`; `h`: `` `0x${string}` ``; `payer`: `string`; `payTo`: `string`; `raw`: [`TronRaw`](#tronraw)\<`ArrayBuffer`\>; `txid`: `Uint8Array`\<`ArrayBuffer`\>; \}\>

***

### tronStatus()

> **tronStatus**(`ref`, `reader`, `query`): `Promise`\<[`TronStatus`](#tronstatus)\>

Answers the read of the act the query asks about as the profile `read-status` gives it, by the pairing's profile,
rule 8. The single-use value is the transaction id, the SHA-256 of the `raw_data` the owner signed, which the
reference holds whole as the payment presented. The read takes the latest solidified block first, then the
transaction by id at the solidified level and at the head, each lookup naming its own node's latest block time.
Found, the transaction consumed the id: it is the payer's act where its owner is the reference's payer and not the
option's payee, it succeeded where its receipt's result is `SUCCESS` and the answer does not mark it `FAILED`
(`TronInfo`), and what it moved is each `Transfer` log of its receipt whose sender is the owner, named by the id and
the log's place among the receipt's logs, or, where the receipt holds no `Transfer` log and its signed call is a
transfer of zero, that call's transfer of zero to its `to`; on the act `payment` it is the payment only where one of
those names `payTo`. Its owner is the answer's signer, and its `Permission_id` the answer's authority. Absent from
both lookups, each lookup's node at or past the solidified head's time, the id is counted unconsumed, by those
lookups and the search for H alone: a lookup by id is no read of the id's state, a node that does not hold the
transaction answering it as one that never landed, and the search proves no absence, so the read never answers
`instrument-live`: before the lapse, two slots past `expiration`, it answers `pending`, `absence-unproven` where the
search was read whole, and `search-incomplete` where it was not. The read holds the position at issue to the chain by
no hash, the search proving nothing from it: a search that begins there reads the block at it, at the solidified
level, to link the next one to, and one resumed from a search position reads no block before it. A
lookup that finds nothing and names its node's latest block below the solidified head's time is a node shown behind,
and `{}` for the block at the position at issue is a block the node does not hold, whatever its latest block: either
ends the read where the call begins, `history-gap`, keeping what the lookups found. A lookup that names no time shows
nothing of where its node stands and reads no value at its level: at the solidified level the id is unread, so the
read answers no `failed`, the search runs, and read whole with nothing found the answer is `pending`, `not-found`; at
the head alone, the id is unread there. The search for H runs wherever an act of the payer under another id could
change the answer (the profile `read-status`, rules 7, 15 and 16): wherever neither lookup finds the id, before the
lapse as after it, and wherever the transaction found under it is not the act asked about at the finality asked for,
the presented payment, which the one order settles on before any act under another id, a transaction at or before the
position at issue among them. A position at issue above the solidified head read first, the node's final head, is a
range the node has not reached: the read makes no search from it and needs no history there, and answers `pending`,
`search-incomplete`, with range left and the search position given as it was given, a transaction the lookups found
standing. Where the reference states no position, the read has no start for a search: it makes none, the lookups by
id being its read, read whole, but the one a search position given resumes, and where it would state an absence,
`not-found` among them, it answers `pending`, `absence-unproven` (read-status rule 18). The search fixes no end: at
every call it reads on to the heads the node then serves. The head the read reaches is the solidified
head read first, or the full node's head where the search read to it, which a `failed` answer states as `through`. It
reads every block after the position at issue, or after the search position an earlier answer returned, up to the
solidified head read first through `/walletsolidity`, then on to the full node's head under `/wallet`, at most
`TRON_BOUNDS.rangeBlocks` a call and `TRON_BOUNDS.searchBlocks` a read, each block linked to the one before it by its
`parentHash`, so that each call reads only the blocks after the position the last one reached; a range of more than
one block the node answers over the reader's byte bound, or not in time, is asked again at half its width, the
narrower width kept for the read's later ranges and carried by the search position as `span`, from which the next
call's first range asks twice it. A block a range leaves out is read alone by `getblockbynum`, unless the head the
node names for that range is below it: a node that names none is no node shown behind. A range whose answer gives, at
a block's place, a block above it, as java-tron answers for a range that starts below the lowest block a pruned node
holds, shows the node holds no block from that one up to it (`TronReader`), `history-gap`. A search that rests on a
solidified head the read could not read ends where the call began, by that read's reason. Each transaction whose
`data`, field 10 of its `raw_data`, is H's LCP string, its hex digits in either case as `bound` reads it, is read by
its id: one of the form whose owner is the payer and that meets the act's tests is the act asked about; any other is
named as a foreign item where a reason holds, its success read as java-tron defines it (`TronInfo`): one that runs
contract code where its receipt's result is `SUCCESS`, and one that runs none, a TRX or TRC-10 transfer among them,
for which java-tron gives no receipt result, by being in a block, either only where the answer does not mark it
`FAILED`. A transaction that is no protobuf message is named as an item the search could not decode, and the search
reads on past it, its position carrying it. Until a run shows that a block's answer lists every transaction of its
block, a search read whole proves no absence, so where the read would answer any `failed`, `before-position` among
them, it answers `pending`, `absence-unproven`. A link that fails above the solidified head, a fork, holds the search
at the last block linked at or below it; one at or below it ends the search, `history-gap`. A ref, a reader or a
query that is not one, a ref whose position is not a block number and its `blockID` as `reference` writes them, a ref
whose `raw` does not hash to its `txid`, is not the form's or is not owned by its `payer`, or a search position that
is not a `TronCursor`, is unreadable `unparseable`, with nothing read; a reader for another network `chain-mismatch`;
a read that rejects `transport`, one block over the reader's byte bound `too-large`, an answer out of the reader's
documented shape `unparseable`, and absence where the node does not hold the history, or is shown behind it,
`history-gap`. In the search, such a read, and an answer that shows the node does not hold what the read asked,
`history-gap`: `{}` for a block, a block a range leaves out from a node that names its head below it, a range that
gives a block above the one asked at its place, a part whose head the node names below the last block linked, and a
lookup that does not return a transaction a block lists, keeps what was read and holds the search at the last block
linked before it, from which the next call reads it again, and, where that read is of a transaction of a block at or
below the solidified head, at the transactions of that block read before it, which the next call passes over; it is
unreadable by its reason only where that is the position the search started from and what was read does not answer
the act found, `settled` or `below-mark` (the profile `x402/exact/tron/lcp-trc20-memo`).

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`TronRef`](#tronref) |
| `reader` | [`TronReader`](#tronreader) |
| `query` | [`TronQuery`](#tronquery) |

#### Returns

`Promise`\<[`TronStatus`](#tronstatus)\>

## References

### AtIssue

Re-exports [AtIssue](index.md#atissue)

***

### Broadcaster

Re-exports [Broadcaster](index.md#broadcaster)

***

### TronPayment

Re-exports [TronPayment](index.md#tronpayment)

***

### X402Payment

Re-exports [X402Payment](index.md#x402payment)

***

### X402Read

Re-exports [X402Read](aptos.md#x402read)
