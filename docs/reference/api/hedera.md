---
title: "@integraledger/lcp/hedera"
description: "Hedera: the x402 pairings `x402/exact/hedera` (the ATR hash as the signed body memo) and `x402/exact/hedera/transfer-executor` (the hash advertised in the challenge only), with the transaction wire form and the Mirror Node settlement read."
---

# @integraledger/lcp/hedera

Hedera: the x402 pairings `x402/exact/hedera` (the ATR hash as the signed body memo) and
`x402/exact/hedera/transfer-executor` (the hash advertised in the challenge only), with the transaction wire form and
the Mirror Node settlement read.

The wire form is read and written by hand (protobuf, five messages). The entry point also holds the escrow channel
pieces `hederaChannelId` and `hederaVoucher`, and `FETCHED`, the key under which a pairing's `fetchPresented` writes
the seller's read onto a credential.

## Interfaces

### ExecutorRef

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-asset"></a> `asset` | `string` | - |
| <a id="property-iddigest"></a> `idDigest` | `` `0x${string}` `` | `hederaIdDigest` of the payer. |
| <a id="property-network"></a> `network` | [`HederaNetwork`](#hederanetwork) | - |
| <a id="property-payee"></a> `payee` | `string` | The option's `payTo`. |
| <a id="property-settleby"></a> `settleBy` | `number` | Unix seconds: the time `reference` ran plus `maxTimeoutSeconds`. |
| <a id="property-transaction"></a> `transaction?` | `string` | The facilitator's `SettlementResponse.transaction`, mirror form. |

***

### HederaBody

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-bodybytes"></a> `bodyBytes` | `Uint8Array`\<`ArrayBuffer`\> | - |
| <a id="property-id"></a> `id` | [`HederaTxId`](#hederatxid) | - |
| <a id="property-maxfee"></a> `maxFee` | `string` | `transactionFee`: the most the fee payer pays, in tinybars, a decimal integer. |
| <a id="property-memo"></a> `memo` | `string` | - |
| <a id="property-node"></a> `node` | `string` | `nodeAccountID`: the node the body is for. |
| <a id="property-transfer"></a> `transfer?` | [`HederaTransfer`](#hederatransfer) | The body's `cryptoTransfer`; absent where the body is another transaction. |
| <a id="property-validduration"></a> `validDuration` | `number` | `transactionValidDuration`, in seconds. |

***

### HederaChannelConfig

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-authorizedsigner"></a> `authorizedSigner` | `` `0x${string}` `` |
| <a id="property-chainid"></a> `chainId` | `295` \| `296` |
| <a id="property-escrow"></a> `escrow` | `` `0x${string}` `` |
| <a id="property-payee-1"></a> `payee` | `` `0x${string}` `` |
| <a id="property-payer"></a> `payer` | `` `0x${string}` `` |
| <a id="property-salt"></a> `salt` | `` `0x${string}` `` |
| <a id="property-token"></a> `token` | `` `0x${string}` `` |

***

### HederaCursor

The search position of the search for H (the profile `x402/exact/hedera`, rule 13), which a `pending` answer of
`hederaStatus` returns and the next call takes. With `walk`, the walk of a read given a position: `at`, the end of the
last block the walk showed whole, and `walk`, where it stands. Without it, the listing search of a read given none:
`at`, the consensus timestamp (`seconds.nanos`) of the last entry a page listed, a point the view that answered the
page had reached, from which the next call reads on. `undecoded`, on either, holds the entries the search could not
decode, each by its transaction id, or by its consensus timestamp where its id is not in the mirror's form, which
`decide` writes (read-status rule 19): the search reads on past each, and the next call names it again.

#### Extends

- [`CarriesUndecoded`](index.md#carriesundecoded)

#### Properties

| Property | Modifier | Type | Inherited from |
| ------ | ------ | ------ | ------ |
| <a id="property-at"></a> `at` | `readonly` | `string` | - |
| <a id="property-undecoded"></a> `undecoded?` | `readonly` | readonly `string`[] | [`CarriesUndecoded`](index.md#carriesundecoded).[`undecoded`](index.md#property-undecoded) |
| <a id="property-walk"></a> `walk?` | `readonly` | [`HederaWalk`](#hederawalk) | - |

***

### HederaPresented

The members of the body the payer signed that the read compares with the landed entry, as presented.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-maxfee-1"></a> `maxFee` | `string` | - |
| <a id="property-nodes"></a> `nodes` | readonly `string`[] | The node of each body the presented list holds; one for a single `Transaction`. |
| <a id="property-transfer-1"></a> `transfer` | [`HederaTransfer`](#hederatransfer) | - |

***

### HederaReader

Bounded, read-only calls against one network's Mirror Node. Every failure rejects.

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-network-1"></a> `network` | `readonly` | [`HederaNetwork`](#hederanetwork) |

#### Methods

##### accountTransactions()

> **accountTransactions**(`q`): `Promise`\<[`MirrorPage`](#mirrorpage)\>

One page of the transactions of an account and of a witness's account, oldest first: `GET /api/v1/transactions`
with `account.id` given twice, the account and then the witness (`account.id=<account>&account.id=<witness>`),
`timestamp` `gt:` `after` and `lte:` `until`, `order` `asc` and `limit` 100. The page lists the transactions of
either account; a page that lists the witness's transaction shows that the view answering it reached that
transaction, never that it holds every row before it (the profile `x402/exact/hedera`, rule 13).

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `q` | \{ `account`: `string`; `after`: `string`; `until`: `string`; `witness`: `string`; \} |
| `q.account` | `string` |
| `q.after` | `string` |
| `q.until` | `string` |
| `q.witness` | `string` |

###### Returns

`Promise`\<[`MirrorPage`](#mirrorpage)\>

##### blockEndingBy()

> **blockEndingBy**(`t`): `Promise`\<[`MirrorBlock`](#mirrorblock) \| `null`\>

The newest block that ends at or before `t`: `blocks[0]` of `GET /api/v1/blocks?timestamp=lte:{t}&order=desc&limit=1`,
whose `timestamp` filter is on the block's end; null where the answer lists no block. The walk of the search for H
starts after it (the profile `x402/exact/hedera`, rule 13).

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `t` | `string` |

###### Returns

`Promise`\<[`MirrorBlock`](#mirrorblock) \| `null`\>

##### blocks()

> **blocks**(`q`): `Promise`\<readonly [`MirrorBlock`](#mirrorblock)[]\>

The blocks numbered `first` to `last`, oldest first, at most 100: the answer's `blocks` to
`GET /api/v1/blocks?block.number=gte:{first}&block.number=lte:{last}&order=asc&limit=100`. A mirror that serves
fewer a page answers fewer. The walk takes the count of each block the page lists but the last, a block's count
being taken only from a page that also lists the block after it, and asks the next page from the last.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `q` | \{ `first`: `number`; `last`: `number`; \} |
| `q.first` | `number` |
| `q.last` | `number` |

###### Returns

`Promise`\<readonly [`MirrorBlock`](#mirrorblock)[]\>

##### created()

> **created**(`t`): `Promise`\<readonly [`MirrorEntry`](#mirrorentry)[]\>

The account creations at or before `t`, newest first: the answer's `transactions` to `GET /api/v1/transactions`
with `transactiontype` `CRYPTOCREATEACCOUNT`, `result` `success`, `timestamp` `lte:` `t`, `order` `desc` and
`limit` 100. The search for H takes witnesses from them, which carry its position past the payer's own entries
(the profile `x402/exact/hedera`, rule 13).

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `t` | `string` |

###### Returns

`Promise`\<readonly [`MirrorEntry`](#mirrorentry)[]\>

##### newest()

> **newest**(`t`): `Promise`\<readonly [`MirrorEntry`](#mirrorentry)[]\>

The newest transaction at or before `t`: the answer's `transactions` to `GET /api/v1/transactions` with
`timestamp` `lte:` `t`, `order` `desc` and `limit` 1. The search for H takes from it the witness of the head, the
transaction at the mirror's latest consensus timestamp (the profile `x402/exact/hedera`, rule 13).

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `t` | `string` |

###### Returns

`Promise`\<readonly [`MirrorEntry`](#mirrorentry)[]\>

##### newestBlock()

> **newestBlock**(): `Promise`\<[`MirrorBlock`](#mirrorblock)\>

The mirror's newest block: `blocks[0]` of `GET /api/v1/blocks?order=desc&limit=1`. Its `timestamp.to`, the
consensus timestamp of its last transaction, is the mirror's latest consensus timestamp.

###### Returns

`Promise`\<[`MirrorBlock`](#mirrorblock)\>

##### oldest()

> **oldest**(): `Promise`\<`string`\>

How far back the mirror holds records: the start of its oldest block, `timestamp.from` of
`GET /api/v1/blocks?order=asc&limit=1`, or `archival` where the endpoint is declared archival. Read by a read given
no position, and by the transfer-executor's.

###### Returns

`Promise`\<`string`\>

##### transactions()

> **transactions**(`mirrorId`): `Promise`\<readonly [`MirrorEntry`](#mirrorentry)[] \| `null`\>

`GET /api/v1/transactions/{id}`: the answer's `transactions`; null on the mirror's 404 for the id.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `mirrorId` | `string` |

###### Returns

`Promise`\<readonly [`MirrorEntry`](#mirrorentry)[] \| `null`\>

##### transactionsIn()

> **transactionsIn**(`q`): `Promise`\<[`MirrorPage`](#mirrorpage)\>

One page of every transaction after `after` and at or before `until`, oldest first: the answer's `transactions` and
`links.next` to `GET /api/v1/transactions?timestamp=gt:{after}&timestamp=lte:{until}&order=asc&limit=100`. The walk
of the search for H holds each block's listing to the block's `count` (the profile `x402/exact/hedera`, rule 13).

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `q` | \{ `after`: `string`; `until`: `string`; \} |
| `q.after` | `string` |
| `q.until` | `string` |

###### Returns

`Promise`\<[`MirrorPage`](#mirrorpage)\>

***

### HederaRef

The read keys `reference` returns.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-expectmemo"></a> `expectMemo` | `string` | The body's memo: H's LCP string. |
| <a id="property-network-2"></a> `network` | [`HederaNetwork`](#hederanetwork) | - |
| <a id="property-payee-2"></a> `payee` | `string` | The option's `payTo`. |
| <a id="property-payer-1"></a> `payer` | `string` | The one account the signed body debits: the payer, the signer the read names, and the search's key. |
| <a id="property-presented"></a> `presented` | [`HederaPresented`](#hederapresented) | The rest of the members of the payment presented. |
| <a id="property-transactionid"></a> `transactionId` | `string` | The transaction id, the single-use value, in the Mirror Node's form. |
| <a id="property-validduration-1"></a> `validDuration` | `number` | `transactionValidDuration`, in seconds. |
| <a id="property-validstart"></a> `validStart` | `string` | The valid start the id names, as a consensus timestamp `seconds.nanos`, nanoseconds in nine digits. |

***

### HederaRow

One row of a transfer list, as the signed body or the mirror holds it: the account and its signed change.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-account"></a> `account` | `string` | - |
| <a id="property-amount"></a> `amount` | `string` | The change in the asset's smallest unit, a decimal integer, negative for a debit. |
| <a id="property-isapproval"></a> `isApproval` | `boolean` | `is_approval`: true where the row spends an allowance the account granted, so the account did not sign it. |

***

### HederaTransfer

A crypto transfer as the signed body holds it: its HBAR rows, and its rows per token.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-hbar"></a> `hbar` | readonly [`HederaRow`](#hederarow)[] |
| <a id="property-tokens"></a> `tokens` | readonly `object`[] |

***

### HederaTxId

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-account-1"></a> `account` | `string` | "shard.realm.num" |
| <a id="property-nanos"></a> `nanos` | `number` | An integer from 0 to 999,999,999. |
| <a id="property-seconds"></a> `seconds` | `bigint` | A non-negative bigint. |

***

### HederaUnsigned

The body the payer signs, and how its signature completes the wire transaction.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-request"></a> `request` | `object` |
| `request.bodyBytes` | `Uint8Array`\<`ArrayBuffer`\> |
| `request.kind` | `"hedera-body"` |

#### Methods

##### complete()

> **complete**(`s`): `string` \| [`Refusal`](index.md#refusal)

The signed `Transaction`, base64.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `s` | \{ `publicKey`: `Uint8Array`; `signature`: `Uint8Array`; `type`: `"ed25519"` \| `"ecdsa-secp256k1"`; \} |
| `s.publicKey` | `Uint8Array` |
| `s.signature` | `Uint8Array` |
| `s.type` | `"ed25519"` \| `"ecdsa-secp256k1"` |

###### Returns

`string` \| [`Refusal`](index.md#refusal)

***

### HederaVoucherTypedData

The EIP-712 voucher a Hedera session's payer signs: `Voucher(bytes32 channelId,uint128 cumulativeAmount)`.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-domain"></a> `domain` | `object` |
| `domain.chainId` | `295` \| `296` |
| `domain.name` | `"Hedera Stream Channel"` |
| `domain.verifyingContract` | `` `0x${string}` `` |
| `domain.version` | `"1"` |
| <a id="property-message"></a> `message` | `object` |
| `message.channelId` | `` `0x${string}` `` |
| `message.cumulativeAmount` | `bigint` |
| <a id="property-primarytype"></a> `primaryType` | `"Voucher"` |
| <a id="property-types"></a> `types` | `object` |
| `types.Voucher` | \[\{ `name`: `"channelId"`; `type`: `"bytes32"`; \}, \{ `name`: `"cumulativeAmount"`; `type`: `"uint128"`; \}\] |

***

### HederaWalk

Where the walk of the search for H stands (the profile `x402/exact/hedera`, rule 13), carried by the search position
from one call to the next: what the next call reads, and nothing it would read again.

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-after"></a> `after?` | `readonly` | `string` | How far the listing of block `next` has read: the last entry it listed, or the end of a window the mirror cut a page at; absent where it has read nothing of block `next`, the listing then reading on from the cursor's `at`. |
| <a id="property-blocks"></a> `blocks?` | `readonly` | readonly `object`[] | The blocks read from `next` on and not yet shown whole, in order: each one's range and `count`. |
| <a id="property-id-1"></a> `id?` | `readonly` | `string` | The consensus timestamp of the deciding entry under the presented transaction id, where a read met it. |
| <a id="property-listed"></a> `listed?` | `readonly` | `number` | How many entries of block `next` the listing has listed. |
| <a id="property-next"></a> `next` | `readonly` | `number` | The first block not yet shown whole. |
| <a id="property-target"></a> `target` | `readonly` | `number` | The newest block the walk has read. A call that shows every block below it whole reads the newest block, where it has not read it yet: the walk is whole where that block is this one, a later one becomes the target, and an earlier one, from a view behind, holds the walk, the head being the one the endpoint serves at the read. |
| <a id="property-window"></a> `window?` | `readonly` | `true` | True while the walk reads the presented id's validity window, which ends before the position the read was given: once the block that ends at or after the window's end is shown whole, the walk goes on after the block that ends at or before the position, which it reads then. Absent once it does, and where the window does not end before the position. |

***

### MirrorBlock

A block as the Mirror Node lists it (`GET /api/v1/blocks`): the members the walk of the search for H reads (the
profile `x402/exact/hedera`, rule 13).

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-count"></a> `count` | `number` | The number of transactions the mirror's importer handled in the block, counted as it hands each to the listener that writes its row, a transaction its filter drops included, and written in the same database transaction as those rows (hiero-mirror-node 0.168.0, `RecordFileParser` and `EntityRecordItemListener`). |
| <a id="property-number"></a> `number` | `number` | The block's number, consecutive across the cutover from record files to block streams. |
| <a id="property-timestamp"></a> `timestamp` | `object` | The consensus timestamps of the block's first and last transactions; equal for a block that holds none. |
| `timestamp.from` | `string` | - |
| `timestamp.to` | `string` | - |

***

### MirrorEntry

The Mirror Node's `Transaction` entry: the fields read here.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-assessed_custom_fees"></a> `assessed_custom_fees?` | readonly `unknown`[] | The custom fees a token transfer assessed (the detail of `GET /api/v1/transactions/{id}`); they change its rows. |
| <a id="property-charged_tx_fee"></a> `charged_tx_fee?` | `number` | The fee charged to the transaction's fee payer, in tinybars; its `transfers` row includes it. |
| <a id="property-consensus_timestamp"></a> `consensus_timestamp` | `string` | - |
| <a id="property-entity_id"></a> `entity_id?` | `string` \| `null` | The entity the transaction created or changed: of a `CRYPTOCREATEACCOUNT`, the account it created. |
| <a id="property-max_fee"></a> `max_fee?` | `string` | - |
| <a id="property-memo_base64"></a> `memo_base64` | `string` \| `null` | - |
| <a id="property-name"></a> `name?` | `string` | The transaction's type: `CRYPTOTRANSFER` for a transfer. |
| <a id="property-nft_transfers"></a> `nft_transfers?` | readonly [`MirrorNftRow`](#mirrornftrow)[] | The NFTs the transaction moved, each serial with its sender and receiver; read as transfers. |
| <a id="property-node-1"></a> `node?` | `string` \| `null` | The node the transaction was submitted through. |
| <a id="property-nonce"></a> `nonce` | `number` | - |
| <a id="property-result"></a> `result` | `string` | - |
| <a id="property-scheduled"></a> `scheduled` | `boolean` | - |
| <a id="property-staking_reward_transfers"></a> `staking_reward_transfers?` | readonly [`MirrorRow`](#mirrorrow)[] | HIP-406 staking rewards paid by this transaction, in tinybars. `transfers` already holds each account's total change, so a reward is in the rewarded account's credit there, and the staking reward account `0.0.800` pays it. |
| <a id="property-token_transfers"></a> `token_transfers?` | readonly [`MirrorRow`](#mirrorrow)[] | - |
| <a id="property-transaction_id"></a> `transaction_id?` | `string` | The transaction id, `shard.realm.num-seconds-nanos`. |
| <a id="property-transfers"></a> `transfers?` | readonly [`MirrorRow`](#mirrorrow)[] | - |
| <a id="property-valid_duration_seconds"></a> `valid_duration_seconds?` | `string` | - |
| <a id="property-valid_start_timestamp"></a> `valid_start_timestamp?` | `string` | - |

***

### MirrorNftRow

A row of a Mirror Node entry's `nft_transfers`: one serial of an NFT, from its sender to its receiver.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-is_approval"></a> `is_approval?` | `boolean` | True where the sender's debit spends an allowance the sender granted. |
| <a id="property-receiver_account_id"></a> `receiver_account_id` | `string` \| `null` | Null on a burn. |
| <a id="property-sender_account_id"></a> `sender_account_id` | `string` \| `null` | Null on a mint. |
| <a id="property-serial_number"></a> `serial_number` | `number` | - |
| <a id="property-token_id"></a> `token_id` | `string` | - |

***

### MirrorPage

One page of the account's transactions: the answer's `transactions` and its `links.next`.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-next-1"></a> `next` | `string` \| `null` |
| <a id="property-transactions"></a> `transactions` | readonly [`MirrorEntry`](#mirrorentry)[] |

***

### MirrorRow

A transfer row of a Mirror Node entry: `transfers`, `token_transfers` (with `token_id`) or `staking_reward_transfers`.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-account-2"></a> `account` | `string` |
| <a id="property-amount-1"></a> `amount` | `number` |
| <a id="property-is_approval-1"></a> `is_approval?` | `boolean` |
| <a id="property-token_id-1"></a> `token_id?` | `string` |

## Type Aliases

### HederaCloseRef

> **HederaCloseRef** = `object`

A close: the transaction whose `ChannelClosed` log from the escrow names the channel, and `search`, the log filter
that finds that transaction when no one reports it.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-channel"></a> `channel` | [`Hex`](evm.md#hex) |
| <a id="property-escrow-1"></a> `escrow` | [`Hex`](evm.md#hex) |
| <a id="property-network-3"></a> `network` | [`HederaNetwork`](#hederanetwork) |
| <a id="property-phase"></a> `phase` | `"close"` |
| <a id="property-search"></a> `search` | `object` |
| `search.address` | [`Hex`](evm.md#hex) |
| `search.topics` | readonly ([`Hex`](evm.md#hex) \| `null`)[] |
| <a id="property-transaction-1"></a> `transaction` | [`Hex`](evm.md#hex) |

***

### HederaNetwork

> **HederaNetwork** = `"hedera:mainnet"` \| `"hedera:testnet"` \| `"hedera:previewnet"` \| `"hedera:devnet"`

***

### HederaQuery

> **HederaQuery**\<`Ref`\> = [`StatusQuery`](index.md#statusquery)\<`Ref`, `string`, `"consensus"`, [`HederaCursor`](#hederacursor)\>

#### Type Parameters

| Type Parameter |
| ------ |
| `Ref` |

***

### HederaStatus

> **HederaStatus** = [`StatusAnswer`](index.md#statusanswer)\<`string`, `"consensus"`, [`HederaCursor`](#hederacursor)\>

The answer of `hederaStatus` and `executorStatus`: positions are the Mirror Node's `consensus_timestamp`
(`seconds.nanos`), the search position a `HederaCursor`, and the one mark is `consensus`, the record the Mirror Node
serves, which is final. A `settled` answer of `hederaStatus` states `presented` (the profile `x402/exact/hedera`, rule
12). `executorStatus` makes no search, and its answer gives no search position.

## Variables

### CHANNEL\_CLOSED\_TOPIC

> `const` **CHANNEL\_CLOSED\_TOPIC**: `"0x92ed5fe0fe56b3f4185e688efb342e92a4492b9df29ad5de596c44e64d097b51"` = `"0x92ed5fe0fe56b3f4185e688efb342e92a4492b9df29ad5de596c44e64d097b51"`

`ChannelClosed(bytes32,address,address,uint256,uint256)`.

***

### CHANNEL\_OPENED\_TOPIC

> `const` **CHANNEL\_OPENED\_TOPIC**: `"0xcd6e60364f8ee4c2b0d62afc07a1fb04fd267ce94693f93f8f85daaa099b5c94"` = `"0xcd6e60364f8ee4c2b0d62afc07a1fb04fd267ce94693f93f8f85daaa099b5c94"`

`ChannelOpened(bytes32,address,address,address,address,bytes32,uint256)`: channel, payer, payee indexed.

***

### exactHedera

> `const` **exactHedera**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`PaymentRequired`](x402.md#paymentrequired); `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`c`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`HederaUnsigned`](#hederaunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"x402/exact/hedera"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| [`X402Read`](aptos.md#x402read); `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`HederaRef`](#hederaref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`HederaStatus`](#hederastatus)\>; `tie`: (`accepts`, `request`) => \[`"x402"`, \{ `accepts`: readonly [`PaymentRequirements`](x402.md#paymentrequirements)[]; `request`: [`RequestCommitment`](x402.md#requestcommitment) \| [`ToolCallCommitment`](x402.md#toolcallcommitment); \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`PaymentRequirements`](x402.md#paymentrequirements); \}\>

`x402/exact/hedera`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's facilitator, the
transaction's fee payer, adds its signature to the transaction the payer signed and submits it; `status` reads it by
its transaction id.

***

### exactHederaExecutor

> `const` **exactHederaExecutor**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`PaymentRequired`](x402.md#paymentrequired); `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`c`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `request`: \{ `amount`: `string`; `asset`: `string`; `executors`: readonly `string`[]; `kind`: `"hedera-executor"`; `network`: [`HederaNetwork`](#hederanetwork); `payTo`: `string`; `validBefore`: `number`; \}; `complete`: [`Refusal`](index.md#refusal) \| [`ExecutorPaymentPayload`](index.md#executorpaymentpayload); \}\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"x402/exact/hedera/transfer-executor"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| [`X402Read`](aptos.md#x402read); `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`ExecutorRef`](#executorref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`HederaStatus`](#hederastatus)\>; `tie`: (`accepts`, `request`) => \[`"x402"`, \{ `accepts`: readonly [`PaymentRequirements`](x402.md#paymentrequirements)[]; `request`: [`RequestCommitment`](x402.md#requestcommitment) \| [`ToolCallCommitment`](x402.md#toolcallcommitment); \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`PaymentRequirements`](x402.md#paymentrequirements); \}\>

`x402/exact/hedera/transfer-executor`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's
facilitator submits the executor's transfer under the authorization the payer signed, and names its transaction;
`status` reads it.

## Functions

### decodeHederaTx()

> **decodeHederaTx**(`wire`): [`Refusal`](index.md#refusal) \| \{ `bodies`: readonly [`HederaBody`](#hederabody)[]; \}

Reads a wire `Transaction`, or the SDK's `TransactionList` of them (a top-level field 1): each body's transaction
id, node, maximum fee, valid duration, memo, crypto transfer and exact bytes, the bytes a copy of `wire`'s. Every
body of a list must equal the first in all but its node, else `hedera/list-inconsistent`; a valid duration above
the chain's 180 seconds is `hedera/valid-duration`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `wire` | `Uint8Array` |

#### Returns

[`Refusal`](index.md#refusal) \| \{ `bodies`: readonly [`HederaBody`](#hederabody)[]; \}

***

### executorStatus()

> **executorStatus**(`ref`, `reader`, `query`): `Promise`\<[`HederaStatus`](#hederastatus)\>

The read of the executor's transfer by the transaction the facilitator named, as the profile `read-status` answers
it at coverage `none` (the profile `x402/exact/hedera`, rule 15): the named transaction is the act, read in its
merged consensus record, the user entry and its child entries, each account's net change in every asset taken with
HIP-406 staking rewards taken back out and the user entry's `charged_tx_fee` added back to the fee payer. Its signer
is the one account the record debits, which is the payer where its digest is the one `reference` recorded and the
option's payee where it is that account; it pays where it credits the payee. The named transaction id is single-use,
and an entry under it that decides consumed it. The lookup by the id reads the value only where it finds such an
entry: the mirror answers its 404, or entries none of which decides, as well from a view behind the transaction or
one that left it out, so such an answer reads no value, the id neither consumed nor lapsed (read-status rule 25), and
the answer is `pending`, `not-found`, where the mirror holds records back to the id's valid start, else `unreadable`,
`history-gap`; never `failed`. No search is made, the act being the transaction named. A ref whose `transaction` is
not a Mirror Node transaction id, whose `asset` is not `shard.realm.num` (it is read for nothing else), or whose
`idDigest` is not `0x` and 64 hex digits, is `unparseable`, with nothing read; a record whose rows are not well
formed is `unparseable`, and more than 64 entries `too-large`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`ExecutorRef`](#executorref) & `object` |
| `reader` | [`HederaReader`](#hederareader) |
| `query` | [`HederaQuery`](#hederaquery)\<[`ExecutorRef`](#executorref) & `object`\> |

#### Returns

`Promise`\<[`HederaStatus`](#hederastatus)\>

***

### hederaChannelId()

> **hederaChannelId**(`c`): `` `0x${string}` ``

keccak256(abi.encode(payer, payee, token, salt, authorizedSigner, escrow, chainId)), lowercase. Throws TypeError
when an address is not `0x` and 40 hex digits, the salt is not a 32-byte hash, or the chain id is not 295 or 296.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `c` | [`HederaChannelConfig`](#hederachannelconfig) |

#### Returns

`` `0x${string}` ``

***

### hederaIdDigest()

> **hederaIdDigest**(`payer`): `Promise`\<`` `0x${string}` ``\>

The core's hash over the ASCII of `payer`: the payer's identity, never shown in the clear.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `payer` | `string` |

#### Returns

`Promise`\<`` `0x${string}` ``\>

***

### hederaStatus()

> **hederaStatus**(`ref`, `reader`, `query`): `Promise`\<[`HederaStatus`](#hederastatus)\>

The read of the act the query asks about (the profiles `read-status` and `x402/exact/hedera`, rules 11 to 14). The
entries under the presented transaction id, its single-use value, are read first after the mirror's newest block: an
entry under the id that decides consumed the id, and is the act where it succeeded, its memo is H's string, it is the
payer's own transfer and, for the act `payment`, it credits the option's payee; a failed result under the id is the
act's own failed result. Wherever no entry under the id is the act asked about, the search for H looks for the act
under whatever transaction id. Which search it makes turns on the position the caller gives.

With a position (`query.after`), the search is the walk of the mirror's blocks, which proves absence: from the block
after the newest that ends at or before the earlier of the position and the valid start, to the end of the block
before the newest block the walk read, its head; below the position it reads the presented id's validity window
alone, and where that window ends before the position, it goes on after the block that ends at or before the
position once the window is shown whole. Each block's listing of every transaction in its range is held to the
block's `count`, taken only from a block page that also lists the block after it, its numbers consecutive; a listing
short of a count is `history-gap`, one past it, an entry outside every block or a page out of its form `unparseable`,
and a block page that lists no block after the first it asks holds the walk where it is. Each entry that carries H
and decides or is a transaction a schedule executed, or is under the presented id, is classified, a scheduled
execution read with no fee added back and held where its rows do not debit the payer alone; an entry whose rows may
hide that it is the act is held as one the search could not decode, and named by the lookup by id it is
`unparseable`. The id is
unconsumed while the walk meets no entry under it that decides: `pending`, `instrument-live` until the valid start plus
the valid duration is strictly before the head, and `failed`, `instrument-unused` after it; a deciding entry under the
id that is not the act answers `failed`, `instrument-consumed` or `transaction-failed`, each once the walk is whole and
found no act. A call makes at most 16 reader calls on the walk, and the search position, `walk`, carries it to the next
call, which reads on where this one stopped and reads the newest block again only once the walk reaches the block it
carries, holding where that newest block is an earlier one, since the head is the one the endpoint serves at the
read; an id's entry an earlier call met is read again by the lookup once the walk is whole, to name it.

With no position, the search is the listing of the payer's transactions, from the start of the chain or the search
position an earlier answer returned to the end of the newest block, read to the newest account creation at or before
it that credits the account it creates and then to the transaction at the head, a witness's account named on each
page: it proves no absence, the listing able to leave a row out, so where it is read whole and finds no act the answer
is `pending`, `absence-unproven`, and never `failed`; an id with no deciding entry is counted unconsumed only by that
search, so the read never answers `instrument-live`.

On either search, an entry the search cannot decode is named by its transaction id, or by its consensus timestamp
where its id is not in the mirror's form, and the search reads on past it; the search position carries it, and while
one stands no answer states absence (read-status rule 19). A read that ends the search where the call began is
`unreadable` by its reason, `transport` for a refused read, unless what was read settles the act or answers
`failed`, `before-position`; where the search moved on, the answer is `pending`, `search-incomplete`, at its position.
A search position given that is not a `HederaCursor`, one that carries `walk` given to a read with no position, or
one that carries none given to a read with a position, is `unreadable`, `unparseable`, with nothing read, and so is a
position that is not a consensus timestamp. A `settled` answer states `presented`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`HederaRef`](#hederaref) |
| `reader` | [`HederaReader`](#hederareader) |
| `query` | [`HederaQuery`](#hederaquery)\<[`HederaRef`](#hederaref)\> |

#### Returns

`Promise`\<[`HederaStatus`](#hederastatus)\>

***

### hederaVoucher()

> **hederaVoucher**(`c`, `cumulative`): [`HederaVoucherTypedData`](#hederavouchertypeddata)

The voucher for `cumulative` on a channel, under the escrow's domain. Throws TypeError when the channel id is not a
32-byte hash, the escrow not `0x` and 40 hex digits, the chain id not 295 or 296, or `cumulative` not a bigint that
fits a uint128.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `c` | \{ `chainId`: `295` \| `296`; `channelId`: `` `0x${string}` ``; `escrow`: `` `0x${string}` ``; \} |
| `c.chainId` | `295` \| `296` |
| `c.channelId` | `` `0x${string}` `` |
| `c.escrow` | `` `0x${string}` `` |
| `cumulative` | `bigint` |

#### Returns

[`HederaVoucherTypedData`](#hederavouchertypeddata)

***

### txIdMirror()

> **txIdMirror**(`id`): `string`

"0.0.1235-1700000000-000000000", the Mirror Node's form. Throws TypeError on an id that is not a `HederaTxId`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `id` | [`HederaTxId`](#hederatxid) |

#### Returns

`string`

***

### txIdText()

> **txIdText**(`id`): `string`

"0.0.1235@1700000000.000000000". Throws TypeError on an id that is not a `HederaTxId`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `id` | [`HederaTxId`](#hederatxid) |

#### Returns

`string`

## References

### Broadcaster

Re-exports [Broadcaster](index.md#broadcaster)

***

### ExecutorPayload

Re-exports [ExecutorPayload](index.md#executorpayload)

***

### ExecutorPaymentPayload

Re-exports [ExecutorPaymentPayload](index.md#executorpaymentpayload)

***

### FETCHED

Re-exports [FETCHED](index.md#fetched)

***

### X402Payment

Re-exports [X402Payment](index.md#x402payment)

***

### X402Read

Re-exports [X402Read](aptos.md#x402read)
