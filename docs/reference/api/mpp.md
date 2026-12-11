---
title: "@integraledger/lcp/mpp"
description: "The `mpp` entry point: MPP's challenge pieces, its three fields (`encodeChallenge` writes a `WWW-Authenticate` value, `encodeCredential` and `decodeCredential` write and read an `Authorization` value, `encodeReceipt` and `decodeReceipt` write and read a `Payment-Receipt` value) and its pairings: the EVM charges, defined here, and every other MPP charge, session and subscription pairing but Lightning's, re-exported from its module."
---

# @integraledger/lcp/mpp

The `mpp` entry point: MPP's challenge pieces, its three fields (`encodeChallenge` writes a `WWW-Authenticate`
value, `encodeCredential` and `decodeCredential` write and read an `Authorization` value, `encodeReceipt` and
`decodeReceipt` write and read a `Payment-Receipt` value) and its pairings: the EVM charges, defined here, and every
other MPP charge, session and subscription pairing but Lightning's, re-exported from its module.

The EVM charges are `authorization` (the signed nonce is keccak256 of the JSON array [id, realm]), `permit2` (the
signed witness carries that value), and `transaction` and `hash` (nothing signed carries H). The re-exported charges
are the card, Stripe, Solana, XRP Ledger, NEAR Intents, `usdc`, `lcp` and Tempo split-memo charges. `FETCHED` is the
key under which a pairing's `fetchPresented` writes the seller's read onto a credential.

## Interfaces

### ChargeRefBase

The reference fields every logs-searching read takes.

#### Extended by

- [`MppEip3009Ref`](#mppeip3009ref)
- [`MppPermit2Ref`](#mpppermit2ref)
- [`MppSessionOpeningRef`](#mppsessionopeningref)

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-network"></a> `network` | `readonly` | `` `eip155:${string}` `` | - |
| <a id="property-payee"></a> `payee` | `readonly` | `string` | - |
| <a id="property-payer"></a> `payer` | `readonly` | `` `0x${string}` `` | - |
| <a id="property-position"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `` `0x${string}` ``\> | The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a block number and that block's hash. The pairing's `reference` takes it from that challenge alone, and `status` starts its read from it (`startOf`); absent where the challenge states none. |
| <a id="property-transaction"></a> `transaction?` | `readonly` | `` `0x${string}` `` | A transaction a settler or the caller named, read beside the search, as the landed form gives it; never needed. |

***

### CloseAuthorizationTypedData

The second typed data a Tempo v2 close signs: `CloseAuthorization(bytes32 channelId,uint96 cumulativeAmount)` under
the voucher's domain, "TIP20 Channel Reserve". Its members are the voucher's and its primary type is another, so a
voucher's signature is not a close authorization. The payer or the channel's authorized signer signs it, and the
close carries the signature as `closeSignature` beside the final voucher's `signature`.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-domain"></a> `domain` | `object` |
| `domain.chainId` | `number` |
| `domain.name` | `"TIP20 Channel Reserve"` |
| `domain.verifyingContract` | `` `0x${string}` `` |
| `domain.version` | `"1"` |
| <a id="property-message"></a> `message` | `object` |
| `message.channelId` | `` `0x${string}` `` |
| `message.cumulativeAmount` | `bigint` |
| <a id="property-primarytype"></a> `primaryType` | `"CloseAuthorization"` |
| <a id="property-types"></a> `types` | `object` |
| `types.CloseAuthorization` | \[\{ `name`: `"channelId"`; `type`: `"bytes32"`; \}, \{ `name`: `"cumulativeAmount"`; `type`: `"uint96"`; \}\] |

***

### EvmLogEntry

A log as `eth_getLogs` gives it: the log, the transaction that emitted it, its block and its index in that block.

#### Extends

- [`EvmLog`](evm.md#evmlog)

#### Properties

| Property | Type | Inherited from |
| ------ | ------ | ------ |
| <a id="property-address"></a> `address` | `` `0x${string}` `` | [`EvmLog`](evm.md#evmlog).[`address`](evm.md#property-address) |
| <a id="property-blocknumber"></a> `blockNumber` | `bigint` | - |
| <a id="property-data"></a> `data` | `` `0x${string}` `` | [`EvmLog`](evm.md#evmlog).[`data`](evm.md#property-data) |
| <a id="property-logindex"></a> `logIndex` | `number` | - |
| <a id="property-topics"></a> `topics` | readonly `` `0x${string}` ``[] | [`EvmLog`](evm.md#evmlog).[`topics`](evm.md#property-topics) |
| <a id="property-transactionhash"></a> `transactionHash` | `` `0x${string}` `` | - |

***

### EvmSearchReader

An `EvmReader`, whose log query, block by mark or number and transaction's signed bytes the search reads. Every
failure rejects, as `EvmReader`'s do: a range the endpoint refuses rejects, and is never read as an empty answer.

#### Extends

- [`EvmReader`](evm.md#evmreader)

#### Extended by

- [`TempoSearchReader`](tempo.md#temposearchreader)

#### Properties

| Property | Modifier | Type | Inherited from |
| ------ | ------ | ------ | ------ |
| <a id="property-network-1"></a> `network` | `readonly` | `` `eip155:${string}` `` \| [`HederaNetwork`](evm.md#hederanetwork) | [`EvmReader`](evm.md#evmreader).[`network`](evm.md#property-network-4) |

#### Methods

##### block()

> **block**(`at`): `Promise`\<\{ `hash`: `` `0x${string}` ``; `number`: `bigint`; `timestamp`: `bigint`; \}\>

`eth_getBlockByNumber(at, false)`: the block's `number`, its `timestamp`, in seconds, and its `hash`, by which a read
holds the position at issue to the chain.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `at` | `bigint` \| `"latest"` \| `"safe"` \| `"finalized"` |

###### Returns

`Promise`\<\{ `hash`: `` `0x${string}` ``; `number`: `bigint`; `timestamp`: `bigint`; \}\>

###### Overrides

[`EvmReader`](evm.md#evmreader).[`block`](evm.md#block)

##### blockNumber()

> **blockNumber**(`tag`): `Promise`\<`bigint`\>

`eth_getBlockByNumber(tag, false).number`.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `tag` | `"safe"` \| `"finalized"` |

###### Returns

`Promise`\<`bigint`\>

###### Inherited from

[`EvmReader`](evm.md#evmreader).[`blockNumber`](evm.md#blocknumber)

##### blockReceipts()

> **blockReceipts**(`header`): `Promise`\<readonly [`EvmBlockReceipt`](evm.md#evmblockreceipt)[] \| `null`\>

`eth_getBlockReceipts(header.hash)`: the receipts of the block `header` names, in order; `null` where the endpoint
holds none. The walk holds the answer whole to the header's `receiptsRoot`, so lcp sets no bound on it and derives
none: a bound derived from the header's `gasUsed` would not admit what a chain adds outside its gas, as Polygon's
state-sync receipt (`0x7f`) holds logs and uses none (block 98,792,256: 18 logs, `gasUsed` 0). A reader that bounds
the answer, or the time it takes, ends the walk at a block whose answer is over its bound, `too-large` or `timeout`,
at every later call.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `header` | [`EvmHeader`](evm.md#evmheader) |

###### Returns

`Promise`\<readonly [`EvmBlockReceipt`](evm.md#evmblockreceipt)[] \| `null`\>

###### Inherited from

[`EvmReader`](evm.md#evmreader).[`blockReceipts`](evm.md#blockreceipts)

##### call()

> **call**(`to`, `data`, `block`): `Promise`\<`` `0x${string}` ``\>

`eth_call` of `data` to the contract `to`, in the state after block `block`: the return data.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `to` | `` `0x${string}` `` |
| `data` | `` `0x${string}` `` |
| `block` | `bigint` |

###### Returns

`Promise`\<`` `0x${string}` ``\>

###### Inherited from

[`EvmReader`](evm.md#evmreader).[`call`](evm.md#call)

##### headers()

> **headers**(`from`, `to`): `Promise`\<readonly ([`EvmHeader`](evm.md#evmheader) \| `null`)[]\>

The headers of blocks `from` to `to`, in order from `from`: as many as the reader serves in one call and at least
one, `null` in place of a block the endpoint does not hold (`eth_getHeaderByNumber`, or `eth_getBlockByNumber(n,
false)`). With `blockReceipts` and `raw`, it lets a read make the block walk of the profile `eip155-block-walk` on a
network that profile lists, whose search proves absence.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `from` | `bigint` |
| `to` | `bigint` |

###### Returns

`Promise`\<readonly ([`EvmHeader`](evm.md#evmheader) \| `null`)[]\>

###### Inherited from

[`EvmReader`](evm.md#evmreader).[`headers`](evm.md#headers)

##### logs()

> **logs**(`filter`): `Promise`\<readonly [`EvmLogEntry`](#evmlogentry)[]\>

`eth_getLogs` over `[fromBlock, toBlock]`: `address` absent reads every contract, and each topic is matched by its
position, `null` matching any.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `filter` | \{ `address?`: `` `0x${string}` ``; `fromBlock`: `bigint`; `toBlock`: `bigint`; `topics`: readonly (`` `0x${string}` `` \| `null`)[]; \} |
| `filter.address?` | `` `0x${string}` `` |
| `filter.fromBlock` | `bigint` |
| `filter.toBlock` | `bigint` |
| `filter.topics` | readonly (`` `0x${string}` `` \| `null`)[] |

###### Returns

`Promise`\<readonly [`EvmLogEntry`](#evmlogentry)[]\>

###### Overrides

[`EvmReader`](evm.md#evmreader).[`logs`](evm.md#logs)

##### raw()

> **raw**(`tx`): `Promise`\<`` `0x${string}` `` \| `null`\>

`eth_getRawTransactionByHash`: the signed transaction's bytes; null when the node holds none.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `tx` | `` `0x${string}` `` |

###### Returns

`Promise`\<`` `0x${string}` `` \| `null`\>

###### Overrides

[`EvmReader`](evm.md#evmreader).[`raw`](evm.md#raw)

##### receipt()

> **receipt**(`tx`): `Promise`\<[`EvmReceipt`](evm.md#evmreceipt) \| `null`\>

`eth_getTransactionReceipt`: the receipt of `tx`, which names `tx` as its `transactionHash`; null when the node
holds none. An answer that names another transaction is out of the reader's form, and every read takes it as one.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `tx` | `` `0x${string}` `` |

###### Returns

`Promise`\<[`EvmReceipt`](evm.md#evmreceipt) \| `null`\>

###### Inherited from

[`EvmReader`](evm.md#evmreader).[`receipt`](evm.md#receipt)

##### transaction()

> **transaction**(`tx`): `Promise`\<[`EvmTransaction`](evm.md#evmtransaction) \| `null`\>

`eth_getTransactionByHash`: the transaction `tx`, which it names as its `hash`, with its sender, its recipient
(null for a contract creation) and its calldata; null when none. An answer that names another transaction is out of
the reader's form, and every read takes it as one.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `tx` | `` `0x${string}` `` |

###### Returns

`Promise`\<[`EvmTransaction`](evm.md#evmtransaction) \| `null`\>

###### Inherited from

[`EvmReader`](evm.md#evmreader).[`transaction`](evm.md#transaction)

***

### GatewayChargeChoice

The buyer's inputs to the Gateway build: the chosen challenge; `sourceNetwork`, the CAIP-2 network the burn intent
spends from, for which the next two were read; the `burnIntentExpirationHeight` Circle Gateway's `GET /v1/info`
serves for that network; and that network's Gateway Wallet's `withdrawalDelay()`, in blocks, each of the two a
decimal string below 2^256.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-burnintentexpirationheight"></a> `burnIntentExpirationHeight` | `string` |
| <a id="property-challenge"></a> `challenge` | [`MppChallenge`](#mppchallenge) & `object` |
| <a id="property-sourcenetwork"></a> `sourceNetwork` | `string` |
| <a id="property-withdrawaldelay"></a> `withdrawalDelay` | `string` |

***

### GatewaySaltInput

The inputs of `usdc`'s Gateway salt, every one a string.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-amount"></a> `amount` | `string` |
| <a id="property-destinationnetwork"></a> `destinationNetwork` | `string` |
| <a id="property-destinationrecipient"></a> `destinationRecipient` | `string` |
| <a id="property-id"></a> `id` | `string` |
| <a id="property-maxfee"></a> `maxFee` | `string` |
| <a id="property-realm"></a> `realm` | `string` |
| <a id="property-recipient"></a> `recipient` | `string` |
| <a id="property-requesthash"></a> `requestHash` | `` `0x${string}` `` |
| <a id="property-sourcedepositor"></a> `sourceDepositor` | `string` |
| <a id="property-sourcenetwork-1"></a> `sourceNetwork` | `string` |
| <a id="property-sourcesigner"></a> `sourceSigner` | `string` |

***

### HederaSessionUnsigned

A Hedera escrow channel opening for the payer's signer: two calls broadcast in order, and the zero voucher to sign.
No pairing's `build` in this package answers this kind.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-request"></a> `request` | `object` |
| `request.calls` | `object`[] |
| `request.chainId` | `295` \| `296` |
| `request.kind` | `"hedera-session-open"` |
| `request.voucher` | [`HederaVoucherTypedData`](hedera.md#hederavouchertypeddata) |

#### Methods

##### complete()

> **complete**(`signed`): [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

The opening's credential for the broadcast transaction's hash and the zero voucher's signature. A credential over
the credential size bound, 64 KiB, its echoed challenge included, is `mpp/credential-malformed`, as `bound` refuses
it.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `signed` | \{ `openTx`: `` `0x${string}` ``; `signature`: `` `0x${string}` ``; \} |
| `signed.openTx` | `` `0x${string}` `` |
| `signed.signature` | `` `0x${string}` `` |

###### Returns

[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

***

### HederaStockReader

The reader of a stock session: the network's JSON-RPC relay, and three reads of its mirror. Every failure rejects.

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-network-2"></a> `network` | `readonly` | [`HederaNetwork`](#hederanetwork) |

#### Methods

##### account()

> **account**(`address`): `Promise`\<`string` \| `null`\>

`GET /api/v1/accounts/{address}` of the mirror: the account id its `account` member names, `shard.realm.num`; null
on the mirror's 404.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `address` | `` `0x${string}` `` |

###### Returns

`Promise`\<`string` \| `null`\>

##### blockHash()

> **blockHash**(`number`): `Promise`\<`` `0x${string}` `` \| `null`\>

`eth_getBlockByNumber(number, false)` through the relay: the block's `hash`; null where the relay holds no block of
that number. Read only where the reference states the position its agreement settled by.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `number` | `bigint` |

###### Returns

`Promise`\<`` `0x${string}` `` \| `null`\>

##### blockNumber()

> **blockNumber**(): `Promise`\<`bigint`\>

`eth_blockNumber` through the relay: the number of the newest block it serves, every block it serves being final.
Read after the receipt, by a read that finds one or whose reference states a position.

###### Returns

`Promise`\<`bigint`\>

##### blockOf()

> **blockOf**(`t`): `Promise`\<`bigint` \| `null`\>

The number of the block that holds the consensus timestamp `t`, the mirror's: `number` of `blocks[0]` of
`GET /api/v1/blocks?timestamp=gte:{t}&order=asc&limit=1`, whose `timestamp` filter is on the block's end; null where
the answer lists no block.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `t` | `string` |

###### Returns

`Promise`\<`bigint` \| `null`\>

##### contractResult()

> **contractResult**(`tx`): `Promise`\<`string` \| `null`\>

`GET /api/v1/contracts/results/{transactionIdOrHash}` of the mirror for the transaction hash: the answer's `result`,
the transaction's result as the network records it, `CONTRACT_REVERT_EXECUTED` for a revert executed in the EVM;
null on the mirror's 404.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `tx` | `` `0x${string}` `` |

###### Returns

`Promise`\<`string` \| `null`\>

##### oldestBlock()

> **oldestBlock**(): `Promise`\<`bigint` \| `"archival"`\>

The number of the oldest block the mirror holds, from which the relay answers, `number` of
`GET /api/v1/blocks?order=asc&limit=1`, or `archival` where the endpoint is declared archival. Read only by a read
whose reference states a position that finds no receipt, or no record of the agreement's transaction.

###### Returns

`Promise`\<`bigint` \| `"archival"`\>

##### receipt()

> **receipt**(`tx`): `Promise`\<[`EvmReceipt`](evm.md#evmreceipt) \| `null`\>

`eth_getTransactionReceipt` through the relay: the receipt of `tx`, which names `tx` as its `transactionHash`; null
when it holds none. An answer that names another transaction is out of the reader's form, `unparseable`.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `tx` | `` `0x${string}` `` |

###### Returns

`Promise`\<[`EvmReceipt`](evm.md#evmreceipt) \| `null`\>

##### transaction()

> **transaction**(`tx`): `Promise`\<\{ `hash`: `` `0x${string}` ``; `input`: `` `0x${string}` ``; `to`: `` `0x${string}` `` \| `null`; \} \| `null`\>

`eth_getTransactionByHash` through the relay: the transaction `tx`, which it names as its `hash`, with the
recipient and the calldata the sender signed; null when none. An answer that names another transaction is out of
the reader's form, `unparseable`.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `tx` | `` `0x${string}` `` |

###### Returns

`Promise`\<\{ `hash`: `` `0x${string}` ``; `input`: `` `0x${string}` ``; `to`: `` `0x${string}` `` \| `null`; \} \| `null`\>

##### transactions()

> **transactions**(`mirrorId`): `Promise`\<readonly [`MirrorEntry`](hedera.md#mirrorentry)[] \| `null`\>

`GET /api/v1/transactions/{id}` of the mirror: the answer's `transactions`; null on the mirror's 404 for the id.
With `blockOf`, read only where the reference states its agreement's transaction.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `mirrorId` | `string` |

###### Returns

`Promise`\<readonly [`MirrorEntry`](hedera.md#mirrorentry)[] \| `null`\>

***

### HederaStockRef

The read keys of a stock opening: the network, the opening's transaction hash its credential names, the escrow the
challenge names, the channel the credential names, the challenge's `recipient`, the payee, and the position at issue
the challenge states, where it states one. Addresses and hashes are lowercase.

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-agreement"></a> `agreement?` | `readonly` | [`AgreedAt`](index.md#agreedat)\<`bigint`, `` `0x${string}` ``\> | The agreement the opening must come after, as the challenge the payment answers states it in its `opaque`, the seller's: its transaction's id on this network, as a receipt or the Mirror Node spells it, or the relay's block it settled by and that block's hash. Without one, `status` answers an opening found `pending`, `agreement-unshown`. |
| <a id="property-channel"></a> `channel` | `public` | `` `0x${string}` `` | - |
| <a id="property-escrow"></a> `escrow` | `public` | `` `0x${string}` `` | - |
| <a id="property-h"></a> `h?` | `readonly` | `` `0x${string}` `` | Where `agreement` names a transaction, H, which that transaction's memo must carry. |
| <a id="property-network-3"></a> `network` | `public` | [`HederaNetwork`](#hederanetwork) | - |
| <a id="property-payee-1"></a> `payee` | `public` | `` `0x${string}` `` | - |
| <a id="property-position-1"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `` `0x${string}` ``\> | The position at issue the challenge the payment answers states in its `opaque`, as the seller issued it (read-status rule 4): a block number of the relay and that block's hash, `0x` and the hex of 32 bytes, as the relay writes it, or of 48. The read takes it only where it finds no receipt, for the history that shows (the profile `mpp/session/hedera-solana-xrpl`). `reference` takes it from that challenge alone (`positionOf`); absent where it states none. |
| <a id="property-transaction-1"></a> `transaction` | `public` | `` `0x${string}` `` | - |

***

### LandedCredential

A push credential with a landed EVM transaction, its block and its receipt's logs under `FETCHED`. No pairing's
`fetchPresented` in this package writes it.

#### Extends

- [`MppCredential`](#mppcredential)

#### Properties

| Property | Type | Inherited from |
| ------ | ------ | ------ |
| <a id="property-fetched"></a> `[FETCHED]` | `object` | - |
| `[FETCHED].blockNumber` | `bigint` | - |
| `[FETCHED].logs` | readonly [`EvmLog`](evm.md#evmlog)[] | - |
| `[FETCHED].transaction` | `` `0x${string}` `` | - |
| <a id="property-challenge-1"></a> `challenge` | [`MppEchoedChallenge`](#mppechoedchallenge) & `object` | [`MppCredential`](#mppcredential).[`challenge`](#property-challenge-4) |
| <a id="property-payload"></a> `payload` | `object` | [`MppCredential`](#mppcredential).[`payload`](#property-payload-1) |
| <a id="property-source"></a> `source?` | `string` | [`MppCredential`](#mppcredential).[`source`](#property-source-1) |

***

### LcpHederaChoice

The buyer's inputs to `build`: the paying account, the node, the valid start, the maximum fee and, for a token, its decimals.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-challenge-2"></a> `challenge` | [`MppChallenge`](#mppchallenge) & `object` | - |
| <a id="property-decimals"></a> `decimals?` | `number` | A token's decimals, written as the token list's `expected_decimals`. |
| <a id="property-maxfee-1"></a> `maxFee` | `bigint` | The most the fee payer pays, in tinybars. |
| <a id="property-node"></a> `node` | `string` | The node the body is for, `shard.realm.num`. |
| <a id="property-payer-1"></a> `payer` | `string` | The buyer's account, `shard.realm.num`: the one account the body debits. |
| <a id="property-validstart"></a> `validStart` | `object` | - |
| `validStart.nanos` | `number` | - |
| `validStart.seconds` | `bigint` | - |

***

### LcpHederaLanded

What `fetchPresented` writes under `FETCHED` for a `hash` credential: the landed `SUCCESS` entry.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-entry"></a> `entry` | [`MirrorEntry`](hedera.md#mirrorentry) |

***

### LcpHederaUnsigned

The body the buyer signs, and how its signature completes the credential.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-request-1"></a> `request` | `object` |
| `request.bodyBytes` | `Uint8Array`\<`ArrayBuffer`\> |
| `request.kind` | `"hedera-body"` |

#### Methods

##### complete()

> **complete**(`s`): [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

The credential `{type: "transaction", transaction}`, `transaction` the base64 of the wire `Transaction` the one
signature completes, measured against the credential bound (`mpp/credential-malformed`); a signature pair of the
wrong key or signature length is `hedera/tx-malformed`.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `s` | \{ `publicKey`: `Uint8Array`; `signature`: `Uint8Array`; `type`: `"ed25519"` \| `"ecdsa-secp256k1"`; \} |
| `s.publicKey` | `Uint8Array` |
| `s.signature` | `Uint8Array` |
| `s.type` | `"ed25519"` \| `"ecdsa-secp256k1"` |

###### Returns

[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

***

### LcpValidation

What a rail's `validate` answers for a payment that passes every check it made: H, and each check it did not make
for want of a reader, by name. A party submits only on an answer whose `notMade` is empty.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-h-1"></a> `h` | `` `0x${string}` `` |
| <a id="property-notmade"></a> `notMade` | readonly `string`[] |

***

### MppChallenge

A challenge's auth-params after quoted-string unescaping. `request` and `opaque` are base64url-nopad JSON.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-description"></a> `description?` | `string` |
| <a id="property-digest"></a> `digest?` | `string` |
| <a id="property-expires"></a> `expires?` | `string` |
| <a id="property-header"></a> `header?` | `string` |
| <a id="property-id-1"></a> `id?` | `string` |
| <a id="property-intent"></a> `intent` | `string` |
| <a id="property-method"></a> `method` | `string` |
| <a id="property-opaque"></a> `opaque?` | `string` |
| <a id="property-realm-1"></a> `realm` | `string` |
| <a id="property-request-2"></a> `request` | `string` |

***

### MppChoice

The buyer's inputs to `build`. `build` holds the chosen challenge as `bound` holds an echoed one (`chosenHeld`),
from a snapshot of its own members that the credential carries, checks the other inputs' form and that the
challenge's id carries H. It compares no deal value, except on `mpp/session/tempo`, whose `build` refuses a session
`deposit` below the request's `amount` (`SessionChoice`).

#### Extended by

- [`SessionChoice`](#sessionchoice)

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-challenge-3"></a> `challenge` | [`MppChallenge`](#mppchallenge) & `object` | - |
| <a id="property-from"></a> `from` | `` `0x${string}` `` | - |
| <a id="property-now"></a> `now` | `number` | - |
| <a id="property-spender"></a> `spender?` | `` `0x${string}` `` | permit2 only: the seller server's submitting address. |
| <a id="property-tokendomain"></a> `tokenDomain?` | `object` | authorization only: the token's EIP-712 name and version. |
| `tokenDomain.name` | `string` | - |
| `tokenDomain.version` | `string` | - |

***

### MppCredential

An MPP credential, as the buyer presents it: the challenge it answers, echoed with its `id`; an optional `source`
naming the payer, where the method writes one; and the method's `payload`. `C` is the form of the echoed challenge:
by default `MppEchoedChallenge`, whose `opaque` is either form `credentialOf` and `decodeCredential` take, the
base64url string or the object of its members, as a credential a seller is presented may carry it; `MppChallenge`,
whose `opaque` is the base64url string, for a credential lcp writes, which each pairing's `complete` returns.

#### Extended by

- [`LandedCredential`](#landedcredential)
- [`TempoLandedCredential`](#tempolandedcredential)
- [`SolanaTablesCredential`](#solanatablescredential)

#### Type Parameters

| Type Parameter | Default type |
| ------ | ------ |
| `C` *extends* [`MppEchoedChallenge`](#mppechoedchallenge) | [`MppEchoedChallenge`](#mppechoedchallenge) |

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-challenge-4"></a> `challenge` | `C` & `object` |
| <a id="property-payload-1"></a> `payload` | `object` |
| <a id="property-source-1"></a> `source?` | `string` |

***

### MppEchoedChallenge

A challenge as a credential may echo it, and as `issuedDigest` reads it: `MppChallenge`'s members, with `opaque` the
base64url string a challenge carries on the wire or the object of its members, each a string, which `opaqueMembers`
reads. `credentialOf` and `decodeCredential` take an object of at most 8 KiB as RFC 8785 text
(`MAX_CHALLENGE_MEMBER_BYTES`) and refuse any other, `mpp/opaque-malformed`.

#### Extends

- `Omit`\<[`MppChallenge`](#mppchallenge), `"opaque"`\>

#### Properties

| Property | Type | Inherited from |
| ------ | ------ | ------ |
| <a id="property-description-1"></a> `description?` | `string` | [`MppChallenge`](#mppchallenge).[`description`](#property-description) |
| <a id="property-digest-1"></a> `digest?` | `string` | [`MppChallenge`](#mppchallenge).[`digest`](#property-digest) |
| <a id="property-expires-1"></a> `expires?` | `string` | [`MppChallenge`](#mppchallenge).[`expires`](#property-expires) |
| <a id="property-header-1"></a> `header?` | `string` | [`MppChallenge`](#mppchallenge).[`header`](#property-header) |
| <a id="property-id-2"></a> `id?` | `string` | [`MppChallenge`](#mppchallenge).[`id`](#property-id-1) |
| <a id="property-intent-1"></a> `intent` | `string` | [`MppChallenge`](#mppchallenge).[`intent`](#property-intent) |
| <a id="property-method-1"></a> `method` | `string` | [`MppChallenge`](#mppchallenge).[`method`](#property-method) |
| <a id="property-opaque-1"></a> `opaque?` | `string` \| \{\[`k`: `string`\]: `string`; \} | - |
| <a id="property-realm-2"></a> `realm` | `string` | [`MppChallenge`](#mppchallenge).[`realm`](#property-realm-1) |
| <a id="property-request-3"></a> `request` | `string` | [`MppChallenge`](#mppchallenge).[`request`](#property-request-2) |

***

### MppEip3009Ref

The reference an MPP EIP-3009 charge's read takes; the pairing's `reference` writes it.

#### Extends

- [`ChargeRefBase`](#chargerefbase)

#### Properties

| Property | Modifier | Type | Description | Inherited from |
| ------ | ------ | ------ | ------ | ------ |
| <a id="property-authorization"></a> `authorization` | `readonly` | `object` | The challenge's `currency`, the token under whose domain the payer signed, which records the nonce's use. | - |
| `authorization.at` | `readonly` | `` `0x${string}` `` | - | - |
| `authorization.deadline` | `readonly` | `string` | - | - |
| `authorization.nonce` | `readonly` | `` `0x${string}` `` | - | - |
| <a id="property-network-4"></a> `network` | `readonly` | `` `eip155:${string}` `` | - | [`ChargeRefBase`](#chargerefbase).[`network`](#property-network) |
| <a id="property-payee-2"></a> `payee` | `readonly` | `string` | - | [`ChargeRefBase`](#chargerefbase).[`payee`](#property-payee) |
| <a id="property-payer-2"></a> `payer` | `readonly` | `` `0x${string}` `` | - | [`ChargeRefBase`](#chargerefbase).[`payer`](#property-payer) |
| <a id="property-position-2"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `` `0x${string}` ``\> | The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a block number and that block's hash. The pairing's `reference` takes it from that challenge alone, and `status` starts its read from it (`startOf`); absent where the challenge states none. | [`ChargeRefBase`](#chargerefbase).[`position`](#property-position) |
| <a id="property-presented"></a> `presented` | `readonly` | [`Signed`](#signed) | The members of the payment presented: the token, `from`, `to`, `value` and `nonce`, lowercase, `value` in decimal. | - |
| <a id="property-transaction-2"></a> `transaction?` | `readonly` | `` `0x${string}` `` | A transaction a settler or the caller named, read beside the search, as the landed form gives it; never needed. | [`ChargeRefBase`](#chargerefbase).[`transaction`](#property-transaction) |

***

### MppNamedRef

The reference the named-transaction read takes: the transaction the credential carries or names, its payer, the payee.

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-agreement-1"></a> `agreement?` | `readonly` | [`AgreedAt`](index.md#agreedat)\<`bigint`, `` `0x${string}` ``\> | The agreement the payment follows, as the challenge the payment answers states it, the seller's: its transaction on this network, or the position it settled by. Without one, `status` answers a payment found `pending`, `agreement-unshown`. |
| <a id="property-asset"></a> `asset?` | `readonly` | `` `0x${string}` `` | The challenge's `currency`, on which a use of the agreement's nonce is the payer's by the token's own check. |
| <a id="property-h-2"></a> `h?` | `readonly` | `` `0x${string}` `` | Where `agreement` names a transaction, H, which that transaction must carry, and the realm of the sale's challenges. |
| <a id="property-network-5"></a> `network` | `readonly` | `` `eip155:${string}` `` | - |
| <a id="property-payee-3"></a> `payee` | `readonly` | `string` | - |
| <a id="property-payer-3"></a> `payer` | `readonly` | `` `0x${string}` `` | - |
| <a id="property-position-3"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `` `0x${string}` ``\> | The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a block number and that block's hash. The pairing's `reference` takes it from that challenge alone, and `status` reads from it (`startOf`); absent where the challenge states none. |
| <a id="property-realm-3"></a> `realm?` | `readonly` | `string` | - |
| <a id="property-transaction-3"></a> `transaction` | `readonly` | `` `0x${string}` `` | The transaction the credential names (`hash`) or carries (`transaction`, by the hash of its signed bytes). |

***

### MppPermit2Ref

The reference the MPP Permit2 charge's read takes; the pairing's `reference` writes it.

#### Extends

- [`ChargeRefBase`](#chargerefbase)

#### Properties

| Property | Modifier | Type | Description | Inherited from |
| ------ | ------ | ------ | ------ | ------ |
| <a id="property-authorization-1"></a> `authorization` | `readonly` | `object` | The Permit2 deployment that records the owner's nonce, the nonce, and the permit's `deadline`. | - |
| `authorization.at` | `readonly` | `` `0x${string}` `` | - | - |
| `authorization.deadline` | `readonly` | `string` | - | - |
| `authorization.nonce` | `readonly` | `` `0x${string}` `` | - | - |
| <a id="property-network-6"></a> `network` | `readonly` | `` `eip155:${string}` `` | - | [`ChargeRefBase`](#chargerefbase).[`network`](#property-network) |
| <a id="property-payee-4"></a> `payee` | `readonly` | `string` | - | [`ChargeRefBase`](#chargerefbase).[`payee`](#property-payee) |
| <a id="property-payer-4"></a> `payer` | `readonly` | `` `0x${string}` `` | - | [`ChargeRefBase`](#chargerefbase).[`payer`](#property-payer) |
| <a id="property-position-4"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `` `0x${string}` ``\> | The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a block number and that block's hash. The pairing's `reference` takes it from that challenge alone, and `status` starts its read from it (`startOf`); absent where the challenge states none. | [`ChargeRefBase`](#chargerefbase).[`position`](#property-position) |
| <a id="property-presented-1"></a> `presented` | `readonly` | [`Signed`](#signed) | The members of the payment presented: the permit's `permitted` list (`token:amount`, comma-separated), `nonce` and `deadline`, the `owner`, the transfer details (`to:requestedAmount`, comma-separated) and the witness's hash. | - |
| <a id="property-transaction-4"></a> `transaction?` | `readonly` | `` `0x${string}` `` | A transaction a settler or the caller named, read beside the search, as the landed form gives it; never needed. | [`ChargeRefBase`](#chargerefbase).[`transaction`](#property-transaction) |
| <a id="property-witnesses"></a> `witnesses?` | `readonly` | readonly `` `0x${string}` ``[] | The witness words the search counts: the chosen challenge's, and each of the other challenges of the sale's issue on this pairing and chain that `reference` was given. Absent, the presented `witness` alone. | - |

***

### MppSessionOpeningRef

The reference the EVM session's opening read takes; the pairing's `reference` writes it.

#### Extends

- [`ChargeRefBase`](#chargerefbase)

#### Properties

| Property | Modifier | Type | Description | Inherited from |
| ------ | ------ | ------ | ------ | ------ |
| <a id="property-funding"></a> `funding` | `readonly` | `object` | The funding the payer signed: its type; the challenge's `currency`; the contract that keeps its single-use value, the token for an `authorization` and the Permit2 deployment for a `permit2`; that value, the authorization's nonce or the permit's nonce as a 32-byte word; and its signed bound, `validBefore` or `deadline`, in decimal. | - |
| `funding.at` | `readonly` | `` `0x${string}` `` | - | - |
| `funding.deadline` | `readonly` | `string` | - | - |
| `funding.nonce` | `readonly` | `` `0x${string}` `` | - | - |
| `funding.token` | `readonly` | `` `0x${string}` `` | - | - |
| `funding.type` | `readonly` | `"permit2"` \| `"authorization"` | - | - |
| <a id="property-network-7"></a> `network` | `readonly` | `` `eip155:${string}` `` | - | [`ChargeRefBase`](#chargerefbase).[`network`](#property-network) |
| <a id="property-opens"></a> `opens` | `readonly` | `object` | The escrow, the channel the opening opens, H and the chain. | - |
| `opens.chainId` | `readonly` | `number` | - | - |
| `opens.channel` | `readonly` | `` `0x${string}` `` | - | - |
| `opens.escrow` | `readonly` | `` `0x${string}` `` | - | - |
| `opens.h` | `readonly` | `` `0x${string}` `` | - | - |
| <a id="property-payee-5"></a> `payee` | `readonly` | `string` | - | [`ChargeRefBase`](#chargerefbase).[`payee`](#property-payee) |
| <a id="property-payer-5"></a> `payer` | `readonly` | `` `0x${string}` `` | - | [`ChargeRefBase`](#chargerefbase).[`payer`](#property-payer) |
| <a id="property-position-5"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `` `0x${string}` ``\> | The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a block number and that block's hash. The pairing's `reference` takes it from that challenge alone, and `status` starts its read from it (`startOf`); absent where the challenge states none. | [`ChargeRefBase`](#chargerefbase).[`position`](#property-position) |
| <a id="property-presented-2"></a> `presented` | `readonly` | [`Signed`](#signed) | The members of the payment presented, lowercase, numbers in decimal: `funding`, the type; on an `authorization` the token, `from`, `to` and `value` and `nonce`, EIP-3009's members; on a `permit2` the token, `amount`, `nonce`, `deadline`, `spender` and `owner`, and `witness`, the witness's `payee:salt:authorizedSigner`. | - |
| <a id="property-transaction-5"></a> `transaction?` | `readonly` | `` `0x${string}` `` | A transaction a settler or the caller named, read beside the search, as the landed form gives it; never needed. | [`ChargeRefBase`](#chargerefbase).[`transaction`](#property-transaction) |

***

### NearIntentsRef

The read keys of a NEAR Intents deposit: the origin network the challenge names, `methodDetails.originNetwork`, and
the deposit's transaction hash as the credential presents it, in that network's spelling. The pairing has no
`status`, so the reference names no payee.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-network-8"></a> `network` | `string` |
| <a id="property-transaction-6"></a> `transaction` | `string` |

***

### RailSessionChoice

The buyer's inputs to a session opening's `build`. The deposit and the XRPL channel terms are the funder's.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-challenge-5"></a> `challenge` | [`MppChallenge`](#mppchallenge) & `object` |
| <a id="property-deposit"></a> `deposit` | `bigint` |
| <a id="property-from-1"></a> `from` | `string` |
| <a id="property-now-1"></a> `now` | `number` |
| <a id="property-xrpl"></a> `xrpl?` | `object` |
| `xrpl.cancelAfter?` | `number` |
| `xrpl.fee` | `string` |
| `xrpl.lastLedgerSequence` | `number` |
| `xrpl.publicKey` | `string` |
| `xrpl.sequence` | `number` |
| `xrpl.settleDelay` | `number` |

***

### Seen

A transaction a read met, as the pairing's read classified it against the reference and the option.

#### Type Parameters

| Type Parameter |
| ------ |
| `Position` |
| `Mark` |

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-account"></a> `account` | `readonly` | `"none"` \| `"other"` \| `"payee"` | The account it names against the option's payee's: `none` where it names no account. For a transaction with a failed result, which moved nothing, the destination in what the payer signed, as the pairing identifies it. |
| <a id="property-authority"></a> `authority?` | `readonly` | `string` | - |
| <a id="property-carries"></a> `carries` | `readonly` | `boolean` | Whether it carries H, or for an agreement on a pairing that has one, the agreement's own value. |
| <a id="property-consumed"></a> `consumed` | `readonly` | `boolean` | Whether it consumed the act's single-use value. |
| <a id="property-given"></a> `given?` | `readonly` | `boolean` | True where the pairing's read matched it to an other act the caller gave by its reference. |
| <a id="property-index"></a> `index?` | `readonly` | `number` \| `bigint` | Its index among the transactions at its position, as `Place.index` states it, where the read read it. It is read only against a bound that is a transaction (`Facts.bound`), and only at that transaction's position: a transaction there with no index cannot be placed against it. |
| <a id="property-kind"></a> `kind` | `readonly` | `"other"` \| `"same"` | Whether it is an act of the reference's pairing and of the act's kind. |
| <a id="property-mark"></a> `mark` | `readonly` | `Mark` | The highest mark the read reached for it. |
| <a id="property-moved"></a> `moved?` | `readonly` | readonly [`Moved`](index.md#moved)[] | - |
| <a id="property-named"></a> `named?` | `readonly` | `string` | The account it names apart from what it moved, where the read records one, as `Named.named` states it. |
| <a id="property-party"></a> `party` | `readonly` | `"other"` \| `"payer"` \| `"payee"` | Its signer against the reference's payer and the option's payee. |
| <a id="property-position-6"></a> `position?` | `readonly` | `Position` | - |
| <a id="property-presented-3"></a> `presented` | `readonly` | `"no"` \| `"yes"` \| `"unshown"` | Whether the message signed in it equals, member by member as the pairing's form names them, the payment presented: `yes`; `no` where a member differs; `unshown` where the read could not read every member. A `settled` answer states the act's. |
| <a id="property-referenced"></a> `referenced?` | `readonly` | `boolean` | True where it is the transaction the reference names, as a settler names the one it sent. Among the acts found at one finality, `decide` settles on it first (read-status rule 15); it makes no transaction an act. |
| <a id="property-result"></a> `result` | `readonly` | `"failed"` \| `"succeeded"` | `succeeded`, or included with a failed result. |
| <a id="property-reverted"></a> `reverted?` | `readonly` | `true` | True where it is an act that stands though its transaction's calls reverted, as `Named.reverted` states it. |
| <a id="property-signer"></a> `signer?` | `readonly` | `string` | - |
| <a id="property-transaction-7"></a> `transaction` | `readonly` | `string` | - |

***

### SessionChoice

The buyer's inputs to `build`. `build` checks their form and that the chosen challenge's id carries H. The one deal
value it compares is on `mpp/session/tempo`, whose opening signs its voucher at the request's `amount`: a `deposit`
below that amount is `mpp/input-malformed`, as mppx's client and server refuse it.

#### Extends

- [`MppChoice`](#mppchoice)

#### Properties

| Property | Type | Description | Inherited from |
| ------ | ------ | ------ | ------ |
| <a id="property-authorizedsigner"></a> `authorizedSigner?` | `` `0x${string}` `` | sessions: default the zero address, which means the payer. | - |
| <a id="property-challenge-6"></a> `challenge` | [`MppChallenge`](#mppchallenge) & `object` | - | [`MppChoice`](#mppchoice).[`challenge`](#property-challenge-3) |
| <a id="property-credentialtype"></a> `credentialType?` | `"permit2"` \| `"authorization"` | EVM: default the first listed type. | - |
| <a id="property-deposit-1"></a> `deposit?` | `bigint` | sessions: the buyer's deposit; `suggestedDeposit` is advice. | - |
| <a id="property-from-2"></a> `from` | `` `0x${string}` `` | - | [`MppChoice`](#mppchoice).[`from`](#property-from) |
| <a id="property-now-2"></a> `now` | `number` | - | [`MppChoice`](#mppchoice).[`now`](#property-now) |
| <a id="property-spender-1"></a> `spender?` | `` `0x${string}` `` | permit2 only: the seller server's submitting address. | [`MppChoice`](#mppchoice).[`spender`](#property-spender) |
| <a id="property-tokendomain-1"></a> `tokenDomain?` | `object` | authorization only: the token's EIP-712 name and version. | [`MppChoice`](#mppchoice).[`tokenDomain`](#property-tokendomain) |
| `tokenDomain.name` | `string` | - | - |
| `tokenDomain.version` | `string` | - | - |

***

### SessionRef

The settlement read keys of these pairings.

#### Extends

- [`EvmRef`](evm.md#evmref)

#### Properties

| Property | Modifier | Type | Description | Inherited from |
| ------ | ------ | ------ | ------ | ------ |
| <a id="property-accesskey"></a> `accessKey?` | `public` | `object` | The subscription's access key: its id, the token it spends, and `transferDigest({to: recipient})`; `expiry`, the key authorization's signed expiry in decimal Unix seconds, absent where it signs none. With `account`, the read keys of a transfer made under the key for that account. | - |
| `accessKey.account?` | `public` | `` `0x${string}` `` | - | - |
| `accessKey.expiry?` | `public` | `string` | - | - |
| `accessKey.keyId` | `public` | `` `0x${string}` `` | - | - |
| `accessKey.to` | `public` | `` `0x${string}` `` | - | - |
| `accessKey.token` | `public` | `` `0x${string}` `` | - | - |
| <a id="property-authorization-2"></a> `authorization?` | `public` | [`PullAuthorization`](evm.md#pullauthorization) | The signed pull authorization and where the chain records its use, where the pairing's reference records one. | [`EvmRef`](evm.md#evmref).[`authorization`](evm.md#property-authorization) |
| <a id="property-bindinglog"></a> `bindingLog?` | `public` | \{ address: \`0x$\{string\}\`; topic0: \`0x$\{string\}\`; value: \`0x$\{string\}\`; \} & (\{ index: 2 \| 1 \| 3; \} \| \{ dataWord: number; \}) | The log carrying H or its commitment: in topic `index`, or in 32-byte data word `dataWord`. | [`EvmRef`](evm.md#evmref).[`bindingLog`](evm.md#property-bindinglog) |
| <a id="property-closes"></a> `closes?` | `public` | `object` | The close of an EVM session: a call to `escrow` of one of `EVM_CLOSE_SELECTORS` naming `channel`. | - |
| `closes.channel` | `public` | `` `0x${string}` `` | - | - |
| `closes.escrow` | `public` | `` `0x${string}` `` | - | - |
| <a id="property-funding-1"></a> `funding?` | `public` | `object` | The EVM opening's funding, as `MppSessionOpeningRef` names it: its type, token, value's keeper, nonce and bound. | - |
| `funding.at` | `readonly` | `` `0x${string}` `` | - | - |
| `funding.deadline` | `readonly` | `string` | - | - |
| `funding.nonce` | `readonly` | `` `0x${string}` `` | - | - |
| `funding.token` | `readonly` | `` `0x${string}` `` | - | - |
| `funding.type` | `readonly` | `"permit2"` \| `"authorization"` | - | - |
| <a id="property-network-9"></a> `network` | `public` | `` `eip155:${string}` `` \| [`HederaNetwork`](evm.md#hederanetwork) | - | [`EvmRef`](evm.md#evmref).[`network`](evm.md#property-network-6) |
| <a id="property-nonce"></a> `nonce?` | `public` | `object` | On a Tempo session, the opening transaction's single-use value: its nonce key and nonce, in decimal, and its signed `validBefore` in decimal Unix seconds, absent where it signs none, which only a transaction on the protocol nonce or a 2D lane can be: a reference naming the expiring nonce key without it is `unparseable`. `status` reads the value by its key at the final mark and at the latest head, through a reader that reads a block's state (`TempoSearchReader`). | - |
| `nonce.key` | `public` | `string` | - | - |
| `nonce.value` | `public` | `string` | - | - |
| <a id="property-opened"></a> `opened?` | `public` | `object` | - | - |
| `opened.address` | `public` | `` `0x${string}` `` | - | - |
| `opened.chainId` | `public` | `number` | - | - |
| `opened.channel` | `public` | `` `0x${string}` `` | - | - |
| `opened.h` | `public` | `` `0x${string}` `` | - | - |
| `opened.version` | `public` | `"v1"` \| `"v2"` | - | - |
| <a id="property-opens-1"></a> `opens?` | `public` | `object` | The opening of an EVM session: the escrow's open call whose salt is `h`, and whose payer, payee, token and authorized signer, with `h`, the escrow and `chainId`, give `channel`. With `payer`, `funding` and `presented`, `status` reads the opening by its funding (`mppSessionOpeningStatus`). | - |
| `opens.chainId` | `public` | `number` | - | - |
| `opens.channel` | `public` | `` `0x${string}` `` | - | - |
| `opens.escrow` | `public` | `` `0x${string}` `` | - | - |
| `opens.h` | `public` | `` `0x${string}` `` | - | - |
| <a id="property-payee-6"></a> `payee` | `public` | `string` | The option's payee, which `reference` takes from the option the payment answers. | [`EvmRef`](evm.md#evmref).[`payee`](evm.md#property-payee-5) |
| <a id="property-payer-6"></a> `payer?` | `public` | `` `0x${string}` `` | The payer: on a Tempo session the sender of the opening's transaction, read from its `0x76` form as Tempo's node reads it (`tempoSender`: a secp256k1 signature's signer, recovered; the address of the key a P256 or WebAuthn signature carries, not verified offline; the account a configurable account (`0x05`) signature approves the transaction for, its owners' quorum verified; or the account a keychain (`0x04`) signature names, its approval verified so), on an EVM session the account its authorization or permit is signed by, and on a subscription the account that signed the key authorization (`keyAuthorizationSigner`, read as the session's sender is, the keychain form excepted). With `opened`, `status` reads the Tempo opening by the search for its `ChannelOpened` (`tempoOpeningStatus`); with a binding log under `KeyAuthorizationWitness`, the activation by the search for that log (`activationStatus`). | - |
| <a id="property-position-7"></a> `position?` | `public` | [`AtIssue`](index.md#atissue)\<`bigint`, `` `0x${string}` ``\> | The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): a block number and that block's hash. The pairing's `reference` takes it from that option alone, and `status` starts its read from it (`startOf`); absent where the option states none. | [`EvmRef`](evm.md#evmref).[`position`](evm.md#property-position-5) |
| <a id="property-presented-4"></a> `presented?` | `public` | `Readonly`\<`Record`\<`string`, `string`\>\> | The members of the EVM opening's payment presented, as `MppSessionOpeningRef` names them. | - |
| <a id="property-revokes"></a> `revokes?` | `public` | `object` | The close of a subscription: the account keychain's `KeyRevoked` whose topic 1 is `account` and topic 2 `keyId`. | - |
| `revokes.account` | `public` | `` `0x${string}` `` | - | - |
| `revokes.keyId` | `public` | `` `0x${string}` `` | - | - |
| <a id="property-search"></a> `search?` | `public` | `object` | The log filter that finds the transaction when none is named; absent, only a named transaction is read. | [`EvmRef`](evm.md#evmref).[`search`](evm.md#property-search) |
| `search.address` | `public` | `` `0x${string}` `` | - | - |
| `search.topics` | `public` | readonly (`` `0x${string}` `` \| `null`)[] | - | - |
| <a id="property-settleby"></a> `settleBy?` | `public` | `string` | Decimal Unix seconds after which the payment can no longer execute. | [`EvmRef`](evm.md#evmref).[`settleBy`](evm.md#property-settleby-1) |
| <a id="property-signed"></a> `signed?` | `public` | `` `0x${string}` `` | What the payer signed, as presented: on a Tempo session `expiringNonceHash` over the opening transaction's sender-signed fields, in the `0x76` form whatever envelope carried it, under its sender; on a subscription keccak-256 over the signed key authorization's bytes, the authorization and the account's signature whole. A reference that `status` reads by the search, with `payer`, holds it, and one without it is `unparseable`. | - |
| <a id="property-transaction-8"></a> `transaction?` | `public` | `` `0x${string}` `` | The transaction the credential presents, where the payer broadcast the opening before presenting it. | - |
| <a id="property-transferlog"></a> `transferLog?` | `public` | [`TransferLog`](evm.md#transferlog) | The token transfer this payment made, identified by the digest of the named fields. | [`EvmRef`](evm.md#evmref).[`transferLog`](evm.md#property-transferlog) |
| <a id="property-validbefore"></a> `validBefore?` | `public` | `string` | - | - |

***

### SessionWithin

The buyer's inputs to an in-channel payment: the within 402's challenge, which the in-channel credential echoes as
`buildWithin` reads it, a snapshot of its own members (`withinChecks`); the held opening, exactly as signed; the
cumulative amount to sign; and the action.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-action"></a> `action` | `"close"` \| `"voucher"` |
| <a id="property-challenge-7"></a> `challenge` | [`MppChallenge`](#mppchallenge) & `object` |
| <a id="property-cumulativeamount"></a> `cumulativeAmount` | `bigint` |
| <a id="property-opening"></a> `opening` | [`MppCredential`](#mppcredential) |

***

### SessionWithinUnsigned

The signing requests, signed in order; `complete` takes one signature per request, in that order, and returns the
in-channel credential, measured as `bound` measures every credential: one over the credential size bound, 64 KiB,
its challenge included, is `mpp/credential-malformed`, as each session pairing's `channel.kind`, `channel.ref` and
`channel.boundWithin` refuse it. There is one request, except for a Tempo v2 close, which has two: the final voucher,
then the close authorization (`CloseAuthorizationTypedData`).

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-requests"></a> `requests` | readonly [`WithinSigningRequest`](#withinsigningrequest)[] |

#### Methods

##### complete()

> **complete**(`signatures`): [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `signatures` | readonly `string`[] |

###### Returns

[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

***

### SolanaChargeChoice

The buyer's inputs to `build`. The request's `decimals`, `tokenProgram` and `recentBlockhash` win when present.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-challenge-8"></a> `challenge` | [`MppChallenge`](#mppchallenge) & `object` |
| <a id="property-computeunitlimit"></a> `computeUnitLimit?` | `number` |
| <a id="property-computeunitprice"></a> `computeUnitPrice?` | `bigint` |
| <a id="property-decimals-1"></a> `decimals?` | `number` |
| <a id="property-payer-7"></a> `payer` | `string` |
| <a id="property-recentblockhash"></a> `recentBlockhash?` | `string` |
| <a id="property-tokenprogram"></a> `tokenProgram?` | `string` |

***

### SolanaChargeUnsigned

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-request-4"></a> `request` | `object` |
| `request.kind` | `"solana-message"` |
| `request.message` | `Uint8Array`\<`ArrayBuffer`\> |

#### Methods

##### complete()

> **complete**(`signature`): [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

The payer's 64-byte Ed25519 signature over `message`. A credential over the credential size bound, 64 KiB, its
echoed challenge included, is `mpp/credential-malformed`, as `bound` refuses it.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `signature` | `Uint8Array` |

###### Returns

[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

***

### SolanaSessionChoice

The buyer's inputs to the memo session's `build`.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-authorizedsigner-1"></a> `authorizedSigner` | `string` | The session key that signs vouchers. |
| <a id="property-challenge-9"></a> `challenge` | [`MppChallenge`](#mppchallenge) & `object` | - |
| <a id="property-deposit-2"></a> `deposit?` | `bigint` | The deposit; the request's `cap` where absent. |
| <a id="property-graceperiod"></a> `gracePeriod?` | `number` | The close's grace period in seconds; 900 where absent, as the stock client opens. |
| <a id="property-mint"></a> `mint?` | `string` | The mint the request's `currency` names: the currency itself where it is a key, else the caller's resolution. |
| <a id="property-openslot"></a> `openSlot?` | `bigint` | The channel's `openSlot`; the request's `recentSlot` wins when present. |
| <a id="property-payer-8"></a> `payer` | `string` | The payer, whose token account funds the deposit. |
| <a id="property-recentblockhash-1"></a> `recentBlockhash?` | `string` | The request's `recentBlockhash` wins when present. |
| <a id="property-salt"></a> `salt` | `bigint` | The PDA salt; lcp draws nothing. |
| <a id="property-tokenprogram-1"></a> `tokenProgram?` | `string` | Token where absent. |

***

### SolanaSessionUnsigned

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-request-5"></a> `request` | `object` | - |
| `request.channel` | `string` | - |
| `request.kind` | `"solana-session-open"` | - |
| `request.message` | `Uint8Array`\<`ArrayBuffer`\> | The message the payer signs: the stock `open` with one Memo instruction carrying H's LCP string. |
| `request.size` | `number` | The composed transaction's size in bytes, its two signatures included, at most 1,232. |

#### Methods

##### complete()

> **complete**(`signature`): [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

The open credential for the payer's 64-byte Ed25519 signature over `message`, the operator's slot left zero.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `signature` | `Uint8Array` |

###### Returns

[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

***

### SolanaTablesCredential

A Solana channel opening with its message's address lookup tables under `FETCHED`. No pairing in this package writes
or reads it.

#### Extends

- [`MppCredential`](#mppcredential)

#### Properties

| Property | Type | Description | Inherited from |
| ------ | ------ | ------ | ------ |
| <a id="property-fetched-1"></a> `[FETCHED]` | `object` | - | - |
| `[FETCHED].tables` | readonly `object`[] | For each address table lookup of the opening's message, in order: the table's address, and the table's entries at the lookup's writable and read-only indexes, in order, each a base58 key. Empty for a message without lookups. | - |
| <a id="property-challenge-10"></a> `challenge` | [`MppEchoedChallenge`](#mppechoedchallenge) & `object` | - | [`MppCredential`](#mppcredential).[`challenge`](#property-challenge-4) |
| <a id="property-payload-2"></a> `payload` | `object` | - | [`MppCredential`](#mppcredential).[`payload`](#property-payload-1) |
| <a id="property-source-2"></a> `source?` | `string` | - | [`MppCredential`](#mppcredential).[`source`](#property-source-1) |

***

### StacksChargeChoice

The buyer's inputs to the Stacks build: the chosen challenge and the payer's c32 standard principal.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-challenge-11"></a> `challenge` | [`MppChallenge`](#mppchallenge) & `object` |
| <a id="property-from-3"></a> `from` | `string` |

***

### StripeSubscriptionReceipt

The Stripe subscription's activation receipt: the `Payment-Receipt` payload the seller's server answered the opening
with, decoded from its base64url JSON (or the MCP transport's receipt object as given). `channel.ref` takes it with
the opening.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-externalid"></a> `externalId?` | `string` | - |
| <a id="property-method-2"></a> `method` | `"stripe"` | - |
| <a id="property-reference"></a> `reference` | `string` | The Stripe invoice whose payment activated the subscription. |
| <a id="property-status"></a> `status` | `"success"` | - |
| <a id="property-stripesubscription"></a> `stripeSubscription` | `string` | The Stripe subscription ID. |
| <a id="property-subscriptionid"></a> `subscriptionId` | `string` | The seller's own identifier for the subscription. |
| <a id="property-timestamp"></a> `timestamp` | `string` | - |

***

### TempoLandedCredential

A push credential with the named transaction's receipt and signed bytes under `FETCHED`, and the timestamp of the
block that includes it where its read depends on that block (`readsByInclusion`, a keychain signature of type
`0x03`).

#### Extends

- [`MppCredential`](#mppcredential)

#### Properties

| Property | Type | Inherited from |
| ------ | ------ | ------ |
| <a id="property-fetched-2"></a> `[FETCHED]` | `object` | - |
| `[FETCHED].blockNumber` | `bigint` | - |
| `[FETCHED].logs` | readonly [`EvmLog`](evm.md#evmlog)[] | - |
| `[FETCHED].raw` | `` `0x${string}` `` | - |
| `[FETCHED].timestamp?` | `bigint` | - |
| `[FETCHED].transaction` | `` `0x${string}` `` | - |
| <a id="property-challenge-12"></a> `challenge` | [`MppEchoedChallenge`](#mppechoedchallenge) & `object` | [`MppCredential`](#mppcredential).[`challenge`](#property-challenge-4) |
| <a id="property-payload-3"></a> `payload` | `object` | [`MppCredential`](#mppcredential).[`payload`](#property-payload-1) |
| <a id="property-source-3"></a> `source?` | `string` | [`MppCredential`](#mppcredential).[`source`](#property-source-1) |

***

### TempoSplitLanded

What the caller adds to the reference: the act's own transaction where it knows it, on pull the one it broadcast. Its
hash also reads an expiring nonce that Tempo may have marked before T1B, under the transaction's hash: without it,
such a value is not read (`expiringMarks`).

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-transaction-9"></a> `transaction?` | `` `0x${string}` `` |

***

### TempoSplitRef

The read keys of a split-memo payment: the network, the payer (the transaction's sender), the option's payee (the
request's `recipient`), the token the split names (`currency`), H, the signed `validBefore` in decimal Unix seconds
(absent where the transaction signs none, which only a transaction on the protocol nonce or a 2D lane can be), the
transaction's own nonce, its key and value in decimal, and the payment
presented: `signed`, the hash over the fields the sender signed, in the `0x76` form whatever envelope carried them,
as `expiringNonceHash` computes it; on push also `named`, the transaction the credential names.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-currency"></a> `currency` | `` `0x${string}` `` | - |
| <a id="property-h-3"></a> `h` | `` `0x${string}` `` | - |
| <a id="property-named-1"></a> `named?` | `` `0x${string}` `` | - |
| <a id="property-network-10"></a> `network` | `` `eip155:${number}` `` | - |
| <a id="property-nonce-1"></a> `nonce` | `object` | - |
| `nonce.key` | `string` | - |
| `nonce.value` | `string` | - |
| <a id="property-payee-7"></a> `payee` | `` `0x${string}` `` | - |
| <a id="property-payer-9"></a> `payer` | `` `0x${string}` `` | - |
| <a id="property-position-8"></a> `position?` | [`AtIssue`](index.md#atissue)\<`bigint`, `` `0x${string}` ``\> | The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a block number and that block's hash. `reference` takes it from that challenge alone, and `status` starts its read from it; absent where the challenge states none. |
| <a id="property-signed-1"></a> `signed` | `` `0x${string}` `` | - |
| <a id="property-validbefore-1"></a> `validBefore?` | `string` | - |

***

### TokenDomain

The token's EIP-712 domain `name` and `version`, which x402's verification reads from `extra` and no MPP challenge carries.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-name"></a> `name` | `string` |
| <a id="property-version"></a> `version` | `string` |

***

### VoucherTypedData

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-domain-1"></a> `domain` | `object` |
| `domain.chainId` | `number` |
| `domain.name` | `"EVM Payment Channel"` \| `"Tempo Stream Channel"` \| `"TIP20 Channel Reserve"` |
| `domain.verifyingContract` | `` `0x${string}` `` |
| `domain.version` | `"1"` |
| <a id="property-message-1"></a> `message` | `object` |
| `message.channelId` | `` `0x${string}` `` |
| `message.cumulativeAmount` | `bigint` |
| <a id="property-primarytype-1"></a> `primaryType` | `"Voucher"` |
| <a id="property-types-1"></a> `types` | `object` |
| `types.Voucher` | \[\{ `name`: `"channelId"`; `type`: `"bytes32"`; \}, \{ `name`: `"cumulativeAmount"`; `type`: `"uint128"` \| `"uint96"`; \}\] |

***

### X402Mapped

x402's `exact` EIP-3009 payment and the requirements it answers, from one MPP credential.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-paymentpayload"></a> `paymentPayload` | [`PaymentPayload`](x402.md#paymentpayload) |
| <a id="property-paymentrequirements"></a> `paymentRequirements` | [`PaymentRequirements`](x402.md#paymentrequirements) |

***

### XrplChargeChoice

The buyer's inputs to `build`: the paying account and the buyer's own reads of fee, sequence and ledger.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-account-1"></a> `account` | `string` |
| <a id="property-challenge-13"></a> `challenge` | [`MppChallenge`](#mppchallenge) & `object` |
| <a id="property-fee"></a> `fee` | `string` |
| <a id="property-lastledgersequence"></a> `lastLedgerSequence` | `number` |
| <a id="property-sequence"></a> `sequence` | `number` |

***

### XrplChargeUnsigned

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-request-6"></a> `request` | `object` |
| `request.kind` | `"xrpl-tx"` |
| `request.txJson` | [`XrplTxJson`](xrpl.md#xrpltxjson) |

#### Methods

##### complete()

> **complete**(`signedBlob`): `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>\>

The wallet's signed blob, hex, as a credential that names its payer by `source`, `did:pkh:xrpl:{network}:{account}`,
the challenge's network name and the account `build` was given, as the stock client writes it and the stock server
reads it first (`xrpl-mpp-sdk` 0.1.0-beta.4, `dist/client/index.js:376-385`, `dist/chunk-ZKD7D3D6.js:149-170`). It
is read as `bound` reads the credential, in its order: a credential over the credential size bound, 64 KiB, its
echoed challenge and `source` included, is `mpp/credential-malformed`; a blob that does not decode gets the refusal
`bound` gives it (one over 8,192 hex digits, the stock server's bound, is `xrpl/blob-too-large`, and one that is
not hex bytes `xrpl/blob-malformed`); and one whose `NetworkID` the challenge's network does not take is
`xrpl/network-mismatch`.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `signedBlob` | `string` |

###### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>\>

***

### XrplSessionUnsigned

An XRPL `PaymentChannelCreate` for the wallet to sign, and the first claim's bytes.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-request-7"></a> `request` | `object` |
| `request.claim` | `object` |
| `request.claim.bytes` | `Uint8Array`\<`ArrayBuffer`\> |
| `request.claim.channelId` | `string` |
| `request.claim.drops` | `bigint` |
| `request.kind` | `"xrpl-session-open"` |
| `request.txJson` | [`XrplTxJson`](xrpl.md#xrpltxjson) |

#### Methods

##### complete()

> **complete**(`signed`): `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>\>

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `signed` | \{ `claimSignature`: `string`; `signedBlob`: `string`; \} |
| `signed.claimSignature` | `string` |
| `signed.signedBlob` | `string` |

###### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>\>

## Type Aliases

### EvmMoved

> **EvmMoved** = [`Moved`](index.md#moved) & `object`

One transfer an act made, named by its transaction and its `Transfer` log's position among the receipt's logs.

#### Type Declaration

| Name | Type |
| ------ | ------ |
| `place` | `number` |
| `transaction` | [`Hex`](evm.md#hex) |

***

### GatewayPreimage

> **GatewayPreimage** = `Pick`\<[`GatewaySaltInput`](#gatewaysaltinput), `"id"` \| `"realm"` \| `"requestHash"` \| `"recipient"`\>

The salt's inputs a Gateway signing request carries from the chosen challenge.

***

### HederaNetwork

> **HederaNetwork** = `"hedera:mainnet"` \| `"hedera:testnet"` \| `"hedera:previewnet"` \| `"hedera:devnet"`

***

### HederaQuery

> **HederaQuery** = [`StatusQuery`](index.md#statusquery)\<[`LcpHederaRef`](#lcphederaref), `string`, `"consensus"`, [`HederaCursor`](hedera.md#hederacursor)\>

What the rail's read takes with the reference and the reader: its search position a `HederaCursor`, as `hederaStatus` takes it.

***

### HederaStockStatus

> **HederaStockStatus** = [`StatusAnswer`](index.md#statusanswer)\<`bigint`, `"finalized"`, `bigint`\>

What `status` answers: positions are the relay's block numbers, and its one mark `finalized`, which is final.

***

### LcpHederaRef

> **LcpHederaRef** = [`HederaRef`](hedera.md#hederaref) & `object`

The read keys of a presented payment: `HederaRef`; for a `transaction` credential `bodyDigest`, the SHA-256 of the
signed body's bytes, which with the network, the debited account and the transaction id names the instrument; and
`named` where the credential is a `hash` one, which presents the transaction its payer broadcast and nothing beside it.

#### Type Declaration

| Name | Type |
| ------ | ------ |
| `bodyDigest?` | [`AtrHash`](index.md#atrhash) |
| `named?` | `true` |

***

### LcpRail

> **LcpRail** = `"hedera"` \| `"stellar"`

The rails the method names in `methodDetails.rail`.

***

### MppEvmReader

> **MppEvmReader** = [`EvmSearchReader`](#evmsearchreader) & `object`

The reader of an MPP EVM charge's read: `EvmSearchReader`, and `archival`, set where the seller declares the endpoint
archival, by which a lookup at coverage `none` shows that it holds the history its transaction would be in.

#### Type Declaration

| Name | Type |
| ------ | ------ |
| `archival?` | `boolean` |

***

### MppEvmStatus

> **MppEvmStatus** = [`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`EvmMark`](ap2.md#evmmark), [`EvmCursor`](evm.md#evmcursor)\>

What an MPP EVM charge's `status` answers: `read-status`'s answer, with `presented` on `settled`, its search position
an `EvmCursor`.

***

### MppIntent

> **MppIntent** = `"charge"` \| `"session"` \| `"subscription"`

***

### MppMethod

> **MppMethod** = `"evm"` \| `"tempo"` \| `"solana"` \| `"lightning"` \| `"card"` \| `"stripe"` \| `"usdc"` \| `"nearintents"` \| `"stellar"` \| `"xrpl"` \| `"hedera"` \| `"lcp"`

The MPP payment methods this package knows a challenge's `method` as: the methods of a checked challenge
(`Checked.method`) and the keys of `CARRIER`.

***

### MppPairingId

> **MppPairingId** = `"mpp/charge/evm/permit2"` \| `"mpp/charge/evm/authorization"` \| `"mpp/charge/evm/transaction"` \| `"mpp/charge/evm/hash"` \| `"mpp/session/evm"` \| `"mpp/charge/tempo/split-memo"` \| `"mpp/charge/tempo/split-memo/push"` \| `"mpp/session/tempo"` \| `"mpp/subscription/tempo"` \| `"mpp/charge/lightning"` \| `"mpp/session/lightning"` \| `"mpp/charge/solana"` \| `"mpp/charge/solana/unsponsored"` \| `"mpp/subscription/solana"` \| `"mpp/session/solana/memo"` \| `"mpp/session/solana/stock"` \| `"mpp/charge/xrpl"` \| `"mpp/charge/nearintents"` \| `"mpp/session/xrpl"` \| `"mpp/session/xrpl/stock"` \| `"mpp/session/hedera/stock"` \| `"mpp/charge/lcp/hedera"` \| `"mpp/charge/card"` \| `"mpp/charge/stripe"` \| `"mpp/subscription/stripe"` \| `"mpp/charge/usdc/evm"` \| `"mpp/charge/usdc/solana"` \| `"mpp/charge/usdc/stacks"` \| `"mpp/charge/usdc/gateway"`

The id of each MPP pairing `pairingsOf` can name.

***

### MppReceipt

> **MppReceipt** = `object`

MPP's `Payment-Receipt` payload: `status` `success`, the payment `method`, the RFC 3339 `timestamp` of settlement and
the method's `reference`, such as a transaction hash. A method's specification may define other members.

#### Indexable

> \[`k`: `string`\]: [`Json`](index.md#json) \| `undefined`

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-method-3"></a> `method` | `string` |
| <a id="property-reference-1"></a> `reference` | `string` |
| <a id="property-status-1"></a> `status` | `"success"` |
| <a id="property-timestamp-1"></a> `timestamp` | `string` |

***

### MppUnsigned

> **MppUnsigned** = \{ `request`: \{ `kind`: `"eip712"`; `typedData`: [`Eip3009TypedData`](evm.md#eip3009typeddata) \| [`Permit2TypedData`](evm.md#permit2typeddata); \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \} \| \{ `request`: \{ `broadcast`: `boolean`; `call`: \{ `data`: [`Hex`](evm.md#hex); `to`: [`Hex`](evm.md#hex); \}; `chainId`: `number`; `kind`: `"evm-call"`; \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}

What the buyer's signer is handed for each EVM charge, and how its answer completes the credential. Each
`complete` measures the credential it would return as `bound` measures every credential, its echoed challenge
included, and refuses one over the credential size bound, 64 KiB, with `mpp/credential-malformed`, the code `bound`
gives it.

#### Union Members

##### Type Literal

\{ `request`: \{ `kind`: `"eip712"`; `typedData`: [`Eip3009TypedData`](evm.md#eip3009typeddata) \| [`Permit2TypedData`](evm.md#permit2typeddata); \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}

***

##### Type Literal

\{ `request`: \{ `broadcast`: `boolean`; `call`: \{ `data`: [`Hex`](evm.md#hex); `to`: [`Hex`](evm.md#hex); \}; `chainId`: `number`; `kind`: `"evm-call"`; \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}

| Name | Type | Description |
| ------ | ------ | ------ |
| `request` | `object` | An EIP-1559 transaction of the call, or its hash once broadcast. Unbroadcast, `complete` takes the signed transaction: one that is not 1 to 65,536 bytes of hex, or whose credential is over the credential size bound, is `mpp/credential-malformed`, the code `bound` gives that credential before its verdict, `mpp/no-signed-place`; then one that is not an EIP-1559 transaction (`0x02` and the RLP list of its twelve fields) is `mpp/credential-malformed`, and one signed for a chain other than `chainId` is `evm/chain-mismatch`. |
| `request.broadcast` | `boolean` | - |
| `request.call` | `object` | - |
| `request.call.data` | [`Hex`](evm.md#hex) | - |
| `request.call.to` | [`Hex`](evm.md#hex) | - |
| `request.chainId` | `number` | - |
| `request.kind` | `"evm-call"` | - |
| `complete()` | (`signedTxOrHash`) => [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\> | - |

***

### Presentation

> **Presentation** = [`Seen`](#seen)\<`bigint`, [`EvmMark`](ap2.md#evmmark)\>\[`"presented"`\]

Whether an act is the payment the reference was built from, `Seen.presented`.

***

### RailSessionUnsigned

> **RailSessionUnsigned** = [`HederaSessionUnsigned`](#hederasessionunsigned) \| [`SolanaSessionUnsigned`](#solanasessionunsigned) \| [`XrplSessionUnsigned`](#xrplsessionunsigned)

***

### ReceiveTypedData

> **ReceiveTypedData** = `Omit`\<[`Eip3009TypedData`](evm.md#eip3009typeddata), `"primaryType"` \| `"types"`\> & `object`

EIP-3009's `ReceiveWithAuthorization`: the same fields as `TransferWithAuthorization`, for a payee contract.

#### Type Declaration

| Name | Type |
| ------ | ------ |
| `primaryType` | `"ReceiveWithAuthorization"` |
| `types` | `object` |
| `types.EIP712Domain` | [`Field`](evm.md#field)[] |
| `types.ReceiveWithAuthorization` | [`Field`](evm.md#field)[] |

***

### SessionStatus

> **SessionStatus** = [`EvmBreadthStatus`](evm.md#evmbreadthstatus)

What these pairings' `status` answers, in the terms of `EvmBreadthStatus`.

***

### SessionUnsigned

> **SessionUnsigned** = `object`

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-funding-2"></a> `funding` | \{ `kind`: `"eip712"`; `opening?`: \{ `authorizedSigner`: [`Hex`](evm.md#hex); `payee`: [`Hex`](evm.md#hex); `salt`: [`Hex`](evm.md#hex); \}; `typedData`: [`ReceiveTypedData`](#receivetypeddata) \| [`Permit2TypedData`](evm.md#permit2typeddata); \} \| \{ `approve?`: \{ `data`: [`Hex`](evm.md#hex); `to`: [`Hex`](evm.md#hex); \}; `broadcast`: `false`; `call`: \{ `data`: [`Hex`](evm.md#hex); `to`: [`Hex`](evm.md#hex); \}; `chainId`: `number`; `kind`: `"tempo-call"`; `validBefore`: `number`; \} |

#### Methods

##### complete()

> **complete**(`funded`, `voucherSignature`): [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

The opening's credential for `funded` and the voucher signature. On every funding it is measured as `bound`
measures every credential, its echoed challenge included: one over the credential size bound, 64 KiB, is
`mpp/credential-malformed`, the code `bound` gives it.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `funded` | `` `0x${string}` `` |
| `voucherSignature` | `` `0x${string}` `` |

###### Returns

[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>

##### voucher()

> **voucher**(`funded`): [`Refusal`](index.md#refusal) \| [`VoucherTypedData`](#vouchertypeddata)

`funded`: the funding signature, transaction hash or signed `0x76` transaction. A `tempo-call` funding's `complete`
returns no credential `bound` refuses: it gives the code `bound` gives the credential it would give for the signed
transaction, and `voucher` refuses the same transactions, with the shortest voucher signature `complete` takes, one
byte. So both refuse a transaction that does not decode, an empty one among them, is signed for a chain other than
`funding.chainId`, whose signature gives no sender (a keychain signature of type `0x03` among them), or whose
`aa_authorization_list` holds an entry that is not a list of four items ending in a signature or one signed with
a keychain signature of type `0x03` (`tempo/tx-malformed`); one without the `open` call `funding.call` describes,
to its escrow with H as its salt; one whose sender is not the build's `from`, or whose `open` call names another
payee, operator, token or authorizedSigner, which the credential's descriptor or channel id names; and one whose
credential is over the credential size bound (`mpp/credential-malformed`). On an `eip712` funding,
`voucher` likewise gives what `complete` gives `funded` with a one-byte voucher signature where that is a refusal:
a funding signature or hash not in the form `complete` takes, or a credential over the credential size bound,
each `mpp/credential-malformed`.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `funded` | `` `0x${string}` `` |

###### Returns

[`Refusal`](index.md#refusal) \| [`VoucherTypedData`](#vouchertypeddata)

***

### Signed

> **Signed** = `Readonly`\<`Record`\<`string`, `string`\>\>

The members of what the payer signed, as read from a landed act or as presented, each a lowercase string.

***

### StockQuery

> **StockQuery** = [`StatusQuery`](index.md#statusquery)\<[`HederaStockRef`](#hederastockref), `bigint`, `"finalized"`, `bigint`\>

***

### TempoSplitQuery

> **TempoSplitQuery** = [`EvmQuery`](ap2.md#evmquery)\<[`TempoSplitRef`](#temposplitref)\>

What `status` takes beside the reference and the reader: its search position is an `EvmCursor`, from whose block the
search resumes, whose span its first page asks twice of, and whose `found` it reads again by its hash.

***

### TempoSplitStatus

> **TempoSplitStatus** = [`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`EvmMark`](ap2.md#evmmark), [`EvmCursor`](evm.md#evmcursor)\>

What `status` answers: block numbers, EVM marks, the search position an `EvmCursor`.

***

### UsdcUnsigned

> **UsdcUnsigned** = \{ `request`: \{ `kind`: `"eip712"`; `typedData`: [`Eip3009TypedData`](evm.md#eip3009typeddata); \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \} \| \{ `request`: \{ `anchorMode`: `"onChainOnly"`; `args`: \{ `amount`: `string`; `memo`: [`AtrHash`](index.md#atrhash); `recipient`: `string`; `sender`: `string`; \}; `chainId`: `number`; `contract`: `string`; `functionName`: `"transfer"`; `kind`: `"stacks-contract-call"`; `postCondition`: `"SentEq"`; `postConditionMode`: `"deny"`; \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \} \| \{ `request`: \{ `challengeRequest`: `string`; `kind`: `"gateway-burn-intent"`; `maxBlockHeight`: `string`; `preimage`: [`GatewayPreimage`](#gatewaypreimage); \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}

What the signer is handed for each `usdc` profile, and how its answer completes the credential. Each `complete`
measures the credential it would return as `bound` measures every credential, its echoed challenge included, and
refuses one over the credential size bound, 64 KiB, with `mpp/credential-malformed`, the code `bound` gives it.

#### Union Members

##### Type Literal

\{ `request`: \{ `kind`: `"eip712"`; `typedData`: [`Eip3009TypedData`](evm.md#eip3009typeddata); \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}

***

##### Type Literal

\{ `request`: \{ `anchorMode`: `"onChainOnly"`; `args`: \{ `amount`: `string`; `memo`: [`AtrHash`](index.md#atrhash); `recipient`: `string`; `sender`: `string`; \}; `chainId`: `number`; `contract`: `string`; `functionName`: `"transfer"`; `kind`: `"stacks-contract-call"`; `postCondition`: `"SentEq"`; `postConditionMode`: `"deny"`; \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}

| Name | Type | Description |
| ------ | ------ | ------ |
| `request` | `object` | The transfer to sign for the challenge's chain, `chainId`, at that network's version: 0x00 on chain 1, mainnet, and 0x80 on any other. `complete` takes the signed transaction's bytes, and refuses a value that is not a `Uint8Array` with `mpp/credential-malformed`. It then checks in `bound`'s order: a credential over the credential size bound, its echoed challenge included, is `mpp/credential-malformed`, read first; then bytes that are empty, over 16,384 bytes or that a Stacks node does not decode are `mpp/stacks-tx-malformed`, and a transaction of another chain id or version is `stacks/chain-mismatch`, as `bound` refuses them. |
| `request.anchorMode` | `"onChainOnly"` | - |
| `request.args` | `object` | - |
| `request.args.amount` | `string` | - |
| `request.args.memo` | [`AtrHash`](index.md#atrhash) | - |
| `request.args.recipient` | `string` | - |
| `request.args.sender` | `string` | - |
| `request.chainId` | `number` | - |
| `request.contract` | `string` | - |
| `request.functionName` | `"transfer"` | - |
| `request.kind` | `"stacks-contract-call"` | - |
| `request.postCondition` | `"SentEq"` | - |
| `request.postConditionMode` | `"deny"` | - |
| `complete()` | (`serializedTx`) => [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\> | - |

***

##### Type Literal

\{ `request`: \{ `challengeRequest`: `string`; `kind`: `"gateway-burn-intent"`; `maxBlockHeight`: `string`; `preimage`: [`GatewayPreimage`](#gatewaypreimage); \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}

| Name | Type | Description |
| ------ | ------ | ------ |
| `request` | `object` | The salt's preimage from the chosen challenge, and the `maxBlockHeight` the burn intent signs, a decimal string. `complete` refuses a burn intent whose `maxBlockHeight`, read as a decimal, is not that value, with `mpp/max-block-height-changed`. `challengeRequest` is the chosen challenge's `request` parameter as issued (base64url): `usdcRequestHash(challengeRequest)` is `preimage.requestHash`, and it holds the amount, the currency, the destination network and the `maxFee` the burn intent grants, so a client can show them and hold the hash to them. |
| `request.challengeRequest` | `string` | - |
| `request.kind` | `"gateway-burn-intent"` | - |
| `request.maxBlockHeight` | `string` | - |
| `request.preimage` | [`GatewayPreimage`](#gatewaypreimage) | - |
| `complete()` | (`c`) => [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\> | - |

***

### WithinSigningRequest

> **WithinSigningRequest** = \{ `kind`: `"eip712"`; `typedData`: [`VoucherTypedData`](#vouchertypeddata) \| [`HederaVoucherTypedData`](hedera.md#hederavouchertypeddata) \| [`CloseAuthorizationTypedData`](#closeauthorizationtypeddata); \} \| \{ `kind`: `"ed25519-raw"`; `message`: `Uint8Array`\<`ArrayBuffer`\>; `signer`: `string`; \} \| \{ `bytes`: `Uint8Array`\<`ArrayBuffer`\>; `channelId`: `string`; `drops`: `bigint`; `kind`: `"xrpl-claim"`; \}

A request to the buyer's signer for an in-channel payment.

***

### XrplQuery

> **XrplQuery**\<`Ref`\> = [`StatusQuery`](index.md#statusquery)\<`Ref`, `number`, [`XrplMark`](xrpl.md#xrplmark), [`XrplCursor`](xrpl.md#xrplcursor)\>

What an XRPL status read takes with the reference and the reader.

#### Type Parameters

| Type Parameter |
| ------ |
| `Ref` |

## Variables

### CARRIER

> `const` **CARRIER**: \{ readonly \[i in MppIntent\]: \{ readonly \[m in MppMethod\]?: readonly string\[\] \| null \} \} = `CARRIERS.byMethod`

The request member a pairing writes H into, by intent and method; null where no request member carries it. It is
derived from the MPP entries' `carrier` datum: each pairing's `carrier.member`, keyed by the intent and method its
id names. `usdc` carries H in a request member only on its Solana profile, which `USDC_CARRIER` keys by profile.

***

### chargeCard

> `const` **chargeCard**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`_choice`, `_h`) => `Promise`\<[`Refusal`](index.md#refusal)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/card"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/card`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller submits the card payment the
payer's credential authorizes to its processor; nothing here reads it.

***

### chargeLcpHedera

> `const` **chargeLcpHedera**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`, `_act?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`LcpHederaUnsigned`](#lcphederaunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\> & `object`\>; `id`: `"mpp/charge/lcp/hedera"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`LcpHederaRef`](#lcphederaref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`HederaStatus`](hedera.md#hederastatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); `validate`: (`input`, `now`, `_reader?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`LcpValidation`](#lcpvalidation)\>; \}\>

`mpp/charge/lcp/hedera`. `broadcaster` answers by the credential's `type`: `transaction`, `"payee"`, the party that
submits sends the buyer's bytes unchanged, and `status` reads them; `hash`, `"payer"`, the payer broadcast the body,
which `fetchPresented` reads. A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.
`validate` is the method's validation that moves nothing.

***

### chargeNearIntents

> `const` **chargeNearIntents**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`, `named?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `advertiseBeforeCarrier`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`credential`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/nearintents"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`credential`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`NearIntentsRef`](#nearintentsref)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/nearintents`. The payer broadcasts (`broadcaster` answers `"payer"` for a credential of `type` `hash`):
it sends its deposit before presenting the deposit's hash. Settlement is the resource server's report: no
`fetchPresented`, `status` or `recover` reads it, and `reference` names the deposit by its origin network and hash. A
credential of any other type gets `near/not-hash-credential`, as `bound` refuses it.

***

### chargeSolana

> `const` **chargeSolana**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SolanaChargeUnsigned`](#solanachargeunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`credential`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\> & `object`\>; `id`: `"mpp/charge/solana"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/solana`: a challenge whose `methodDetails.feePayer` is `true`, under which the stock client refuses to
broadcast from `@solana/mpp` 0.6.0. A `signature` credential, which an older client pushes, is a payment that
already moved.

***

### chargeSolanaUnsponsored

> `const` **chargeSolanaUnsponsored**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SolanaChargeUnsigned`](#solanachargeunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`credential`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\> & `object`\>; `id`: `"mpp/charge/solana/unsponsored"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/solana/unsponsored`: a challenge of the `solana` method that does not set `feePayer: true`.

***

### chargeStripe

> `const` **chargeStripe**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`_choice`, `_h`) => `Promise`\<[`Refusal`](index.md#refusal)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/stripe"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/stripe`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's server creates the Stripe
payment with the payer's shared payment token; nothing here reads it.

***

### chargeUsdcEvm

> `const` **chargeUsdcEvm**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `authorizer`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`UsdcUnsigned`](#usdcunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/usdc/evm"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`EvmRef`](evm.md#evmref) & [`MppEip3009Ref`](#mppeip3009ref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`EvmMark`](ap2.md#evmmark), [`EvmCursor`](evm.md#evmcursor)\>\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/usdc/evm`. The payee broadcasts (`broadcaster` answers `"payee"` for a credential of `type`
`authorization`): the payer signs an EIP-3009 authorization, and the seller's server submits it and pays the gas;
`status` reads that transaction. A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.

***

### chargeUsdcGateway

> `const` **chargeUsdcGateway**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `request`: \{ `challengeRequest`: `string`; `kind`: `"gateway-burn-intent"`; `maxBlockHeight`: `string`; `preimage`: [`GatewayPreimage`](#gatewaypreimage); \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/usdc/gateway"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/usdc/gateway`. The payee broadcasts (`broadcaster` answers `"payee"` for a credential of `type`
`transfer`): the seller's server submits the burn intent the payer signed through Circle Gateway, which settles it;
no `status` reads it. A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.

***

### chargeUsdcSolana

> `const` **chargeUsdcSolana**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SolanaChargeUnsigned`](#solanachargeunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/usdc/solana"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/usdc/solana`, which takes only `type="transaction"` credentials. The payee broadcasts (`broadcaster`
answers `"payee"` for them): the seller's server broadcasts the transaction the payer signed, and `status` reads it.
A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.

***

### chargeUsdcStacks

> `const` **chargeUsdcStacks**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `request`: \{ `anchorMode`: `"onChainOnly"`; `args`: \{ `amount`: `string`; `memo`: `` `0x${string}` ``; `recipient`: `string`; `sender`: `string`; \}; `chainId`: `number`; `contract`: `string`; `functionName`: `"transfer"`; `kind`: `"stacks-contract-call"`; `postCondition`: `"SentEq"`; `postConditionMode`: `"deny"`; \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/usdc/stacks"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| `Omit`\<[`StacksRef`](stacks.md#stacksref), `"payee"`\> & `object`\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`StacksStatus`](stacks.md#stacksstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/usdc/stacks`. The payee broadcasts (`broadcaster` answers `"payee"` for a credential of `type`
`transaction`): the seller's server sponsors and broadcasts the Stacks transaction the payer signed; `status` reads
it. A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.

***

### chargeXrpl

> `const` **chargeXrpl**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`XrplChargeUnsigned`](#xrplchargeunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`credential`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\> & `object`\>; `id`: `"mpp/charge/xrpl"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`XrplRef`](xrpl.md#xrplref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`XrplStatus`](xrpl.md#xrplstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/xrpl`. `broadcaster` answers by the credential's `type`. `transaction`, `"payee"`: the seller's server
submits the signed blob, and `status` reads it. `hash`, `"payer"`: the payer broadcast the transaction, which
`fetchPresented` reads, then `status`. A credential of any other type gets `mpp/credential-type`, as `bound` refuses
it.

***

### evmAuthorization

> `const` **evmAuthorization**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `authorizer`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppUnsigned`](#mppunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/evm/authorization"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`EvmRef`](evm.md#evmref) & [`MppEip3009Ref`](#mppeip3009ref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`EvmMark`](ap2.md#evmmark), [`EvmCursor`](evm.md#evmcursor)\>\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>

`mpp/charge/evm/authorization`. The payee broadcasts (`broadcaster` answers `"payee"` for a credential of `type`
`authorization`): the payer signs an EIP-3009 authorization, and the seller's server submits
`transferWithAuthorization` with it; `status` reads that transaction. A credential of any other type gets
`mpp/credential-type`, as `bound` refuses it.

***

### evmHash

> `const` **evmHash**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppUnsigned`](#mppunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/evm/hash"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`EvmRef`](evm.md#evmref) & [`MppNamedRef`](#mppnamedref) & `object`\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`MppEvmStatus`](#mppevmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>

`mpp/charge/evm/hash`, whose `build` writes `broadcast: true`. `broadcaster` answers by the credential's `type`, as
`reference` and `status` take either: `hash`, `"payer"`, a transaction the payer broadcast, which `status` reads by
that hash; `transaction`, `"payee"`, a signed transaction the seller's server broadcasts, naming its hash to
`status`. A credential of any other type gets `mpp/credential-type`, as `bound` refuses it; `bound` gives every
credential of either type `mpp/no-signed-place`.

***

### evmPermit2

> `const` **evmPermit2**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `authorizer`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppUnsigned`](#mppunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/evm/permit2"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`, `_given?`, `issue?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`EvmRef`](evm.md#evmref) & [`MppPermit2Ref`](#mpppermit2ref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`MppEvmStatus`](#mppevmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>

`mpp/charge/evm/permit2`. The payee broadcasts (`broadcaster` answers `"payee"` for a credential of `type` `permit2`):
the payer signs a Permit2 transfer, and the seller's server, the `spender` it names, submits it to Permit2; `status`
reads that transaction. A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.

***

### evmTransaction

> `const` **evmTransaction**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppUnsigned`](#mppunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/evm/transaction"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`EvmRef`](evm.md#evmref) & [`MppNamedRef`](#mppnamedref) & `object`\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`MppEvmStatus`](#mppevmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>

`mpp/charge/evm/transaction`, whose `build` writes `broadcast: false`. `broadcaster` answers by the credential's
`type`, as `reference` and `status` take either: `transaction`, `"payee"`, a signed transaction the seller's server
broadcasts, naming its hash to `status`; `hash`, `"payer"`, a transaction the payer broadcast, which `status` reads
by that hash. A credential of any other type gets `mpp/credential-type`, as `bound` refuses it; `bound` gives every
credential of either type `mpp/no-signed-place`.

***

### LEGAL\_CONTEXT\_METADATA\_KEY

> `const` **LEGAL\_CONTEXT\_METADATA\_KEY**: `"legal_context"` = `"legal_context"`

The Stripe metadata key the seller places H under: at most 40 characters, no square brackets.

***

### MPP\_BINDINGS

> `const` **MPP\_BINDINGS**: readonly \[`Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `authorizer`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppUnsigned`](#mppunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/evm/authorization"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`EvmRef`](evm.md#evmref) & [`MppEip3009Ref`](#mppeip3009ref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`EvmMark`](ap2.md#evmmark), [`EvmCursor`](evm.md#evmcursor)\>\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `authorizer`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppUnsigned`](#mppunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/evm/permit2"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`, `_given?`, `issue?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`EvmRef`](evm.md#evmref) & [`MppPermit2Ref`](#mpppermit2ref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`MppEvmStatus`](#mppevmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppUnsigned`](#mppunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/evm/transaction"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`EvmRef`](evm.md#evmref) & [`MppNamedRef`](#mppnamedref) & `object`\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`MppEvmStatus`](#mppevmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppUnsigned`](#mppunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/evm/hash"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`EvmRef`](evm.md#evmref) & [`MppNamedRef`](#mppnamedref) & `object`\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`MppEvmStatus`](#mppevmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/tempo/split-memo"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`TempoSplitRef`](#temposplitref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`TempoSplitStatus`](#temposplitstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`presented`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`TempoLandedCredential`](#tempolandedcredential)\>; `id`: `"mpp/charge/tempo/split-memo/push"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`TempoSplitRef`](#temposplitref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`TempoSplitStatus`](#temposplitstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionUnsigned`](#sessionunsigned)\>; `buildWithin`: (`w`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionWithinUnsigned`](#sessionwithinunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| `"close"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `true`; `closeRef`: (`chosen`, `channel`) => [`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref); `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/evm"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`EvmBreadthStatus`](evm.md#evmbreadthstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionUnsigned`](#sessionunsigned)\>; `buildWithin`: (`w`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionWithinUnsigned`](#sessionwithinunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| `"close"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `true`; `closeRef`: (`chosen`, `channel`) => [`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref); `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/tempo"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`EvmBreadthStatus`](evm.md#evmbreadthstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`KeyAuthorizationUnsigned`](tempo.md#keyauthorizationunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| `"close"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`presented`) => `number` \| `undefined`; \}\>; `claims`: `true`; `closeRef`: (`chosen`, `_channel`, `account?`) => [`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref); `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/subscription/tempo"`; `keyProves`: `string`; `keySearch`: (`ref`, `receipt`, `h`) => [`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref); `pattern`: \{ `forwardIndexable`: `true`; `onChain`: `true`; `pattern`: `"native-field"`; `profile`: `string`; `zeroPartyRecoverable`: `true`; \}; `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`EvmBreadthStatus`](evm.md#evmbreadthstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `advertiseBeforeCarrier`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`LnMppUnsigned`](lightning.md#lnmppunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/lightning"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`LnRef`](lightning.md#lnref)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`c`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `advertiseBeforeCarrier`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`LnMppUnsigned`](lightning.md#lnmppunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| `"close"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/lightning"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`LnRef`](lightning.md#lnref)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`c`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SolanaChargeUnsigned`](#solanachargeunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`credential`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\> & `object`\>; `id`: `"mpp/charge/solana"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SolanaChargeUnsigned`](#solanachargeunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`credential`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\> & `object`\>; `id`: `"mpp/charge/solana/unsponsored"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`presented`) => `number` \| `undefined`; \}\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/subscription/solana"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SolanaSessionUnsigned`](#solanasessionunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| `"close"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `true`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/solana/memo"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| [`Refusal`](index.md#refusal); `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `false`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`credential`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\> & `object`\>; `id`: `"mpp/session/solana/stock"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`XrplChargeUnsigned`](#xrplchargeunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`credential`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\> & `object`\>; `id`: `"mpp/charge/xrpl"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`XrplRef`](xrpl.md#xrplref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`XrplStatus`](xrpl.md#xrplstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`, `named?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `advertiseBeforeCarrier`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`credential`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/nearintents"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`credential`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`NearIntentsRef`](#nearintentsref)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`XrplSessionUnsigned`](#xrplsessionunsigned)\>; `buildWithin`: (`w`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionWithinUnsigned`](#sessionwithinunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => [`Refusal`](index.md#refusal) \| [`ChannelKind`](index.md#channelkind); `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`presented`) => `number` \| `undefined`; \}\>; `claims`: `true`; `closeRef`: (`chosen`, `channel`) => [`Refusal`](index.md#refusal) \| `Omit`\<[`XrplCloseRef`](xrpl.md#xrplcloseref), `"transaction"`\>; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/xrpl"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`XrplRef`](xrpl.md#xrplref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`XrplStatus`](xrpl.md#xrplstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => [`Refusal`](index.md#refusal) \| [`ChannelKind`](index.md#channelkind); `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: () => `number` \| `undefined`; \}\>; `claims`: `false`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/xrpl/stock"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`XrplChannelRef`](xrpl.md#xrplchannelref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`XrplStatus`](xrpl.md#xrplstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => [`Refusal`](index.md#refusal) \| [`ChannelKind`](index.md#channelkind); `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: () => `number` \| `undefined`; \}\>; `claims`: `false`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/hedera/stock"`; `pattern`: \{ `forwardIndexable`: `false`; `onChain`: `false`; `pattern`: `"opaque-challenge"`; `profile`: `string`; `zeroPartyRecoverable`: `false`; \}; `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`HederaStockRef`](#hederastockref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`HederaStockStatus`](#hederastockstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`, `_act?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`LcpHederaUnsigned`](#lcphederaunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\> & `object`\>; `id`: `"mpp/charge/lcp/hedera"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`LcpHederaRef`](#lcphederaref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`HederaStatus`](hedera.md#hederastatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); `validate`: (`input`, `now`, `_reader?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`LcpValidation`](#lcpvalidation)\>; \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`_choice`, `_h`) => `Promise`\<[`Refusal`](index.md#refusal)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/card"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`_choice`, `_h`) => `Promise`\<[`Refusal`](index.md#refusal)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/stripe"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`_choice`, `_h`) => `Promise`\<[`Refusal`](index.md#refusal)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`_presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`_presented`) => `"open"`; `ref`: (`_presented`, `receipt?`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/subscription/stripe"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `authorizer`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`UsdcUnsigned`](#usdcunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/usdc/evm"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`EvmRef`](evm.md#evmref) & [`MppEip3009Ref`](#mppeip3009ref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`EvmMark`](ap2.md#evmmark), [`EvmCursor`](evm.md#evmcursor)\>\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SolanaChargeUnsigned`](#solanachargeunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/usdc/solana"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `request`: \{ `anchorMode`: `"onChainOnly"`; `args`: \{ `amount`: `string`; `memo`: `` `0x${string}` ``; `recipient`: `string`; `sender`: `string`; \}; `chainId`: `number`; `contract`: `string`; `functionName`: `"transfer"`; `kind`: `"stacks-contract-call"`; `postCondition`: `"SentEq"`; `postConditionMode`: `"deny"`; \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/usdc/stacks"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| `Omit`\<[`StacksRef`](stacks.md#stacksref), `"payee"`\> & `object`\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`StacksStatus`](stacks.md#stacksstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>, `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `request`: \{ `challengeRequest`: `string`; `kind`: `"gateway-burn-intent"`; `maxBlockHeight`: `string`; `preimage`: [`GatewayPreimage`](#gatewaypreimage); \}; `complete`: [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppChallenge`](#mppchallenge)\>; \}\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/usdc/gateway"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>\]

Every MPP pairing this entry point implements.

***

### sessionEvm

> `const` **sessionEvm**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionUnsigned`](#sessionunsigned)\>; `buildWithin`: (`w`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionWithinUnsigned`](#sessionwithinunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| `"close"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `true`; `closeRef`: (`chosen`, `channel`) => [`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref); `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/evm"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`EvmBreadthStatus`](evm.md#evmbreadthstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>

`mpp/session/evm`. `broadcaster` answers by the payment's action and type (`evmBroadcasts`), for the actions
`channel.kind` takes, and every answer is `"payee"`: an opening or a top-up of type `authorization` or `permit2`,
which the seller's server submits to the escrow; a voucher, which it redeems when it settles or closes; and the
close, the escrow call it sends, which `closeRef` and `status` read. An opening funded by a `hash`, a transaction
the buyer's client broadcasts, is no part of the pairing: it gets the refusal `bound` gives it, `mpp/credential-type`,
as an opening of any other type does, and `mpp/not-an-opening` for a top-up of another type or any other action.

***

### sessionHederaStock

> `const` **sessionHederaStock**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => [`Refusal`](index.md#refusal) \| [`ChannelKind`](index.md#channelkind); `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: () => `number` \| `undefined`; \}\>; `claims`: `false`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/hedera/stock"`; `pattern`: \{ `forwardIndexable`: `false`; `onChain`: `false`; `pattern`: `"opaque-challenge"`; `profile`: `string`; `zeroPartyRecoverable`: `false`; \}; `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`HederaStockRef`](#hederastockref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`HederaStockStatus`](#hederastockstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/session/hedera/stock`, the stock client's session at coverage `none`, served after the agreement. `broadcaster`
answers `"payer"` for the opening and a top-up, which the buyer's client sends, and `"payee"` for a voucher and the
close; `status` reads the opening (`hederaStockStatus`).

***

### sessionSolanaMemo

> `const` **sessionSolanaMemo**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SolanaSessionUnsigned`](#solanasessionunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| `"close"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `true`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/solana/memo"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/session/solana/memo`. The payee broadcasts every payment the session takes (`broadcaster` answers `"payee"`
for the actions `channel.kind` takes: the opening, which the seller's server co-signs as the operator and submits,
a voucher, a commit and the close). A top-up, which the payer's client broadcasts, and any other action get
`mpp/not-an-opening`, as `bound` refuses them.

***

### sessionSolanaStock

> `const` **sessionSolanaStock**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| [`Refusal`](index.md#refusal); `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `false`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`credential`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\> & `object`\>; `id`: `"mpp/session/solana/stock"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/session/solana/stock`, at coverage `none`: the buyer's client broadcasts the stock opening, which carries no
H, after the agreement is recorded. `broadcaster` answers `"payer"` for the opening; every later credential is
`mpp/not-an-opening`. The opening's account is the `open`'s payer (account 0), never its `authorizedSigner`.

***

### sessionTempo

> `const` **sessionTempo**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionUnsigned`](#sessionunsigned)\>; `buildWithin`: (`w`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionWithinUnsigned`](#sessionwithinunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| `"close"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `true`; `closeRef`: (`chosen`, `channel`) => [`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref); `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/tempo"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`EvmBreadthStatus`](evm.md#evmbreadthstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>

`mpp/session/tempo`, whose `build` writes `broadcast: false`. The payee broadcasts every payment the session takes
(`broadcaster` answers `"payee"` for the actions `channel.kind` takes, and an opening of `type` `transaction`), as
draft-tempo-session-00 has it: the seller's server broadcasts the signed transaction of an opening or a top-up, which
`status` reads, redeems vouchers when it settles or closes, and sends the close, which `closeRef` and `status` read.
Any other credential gets `mpp/not-an-opening`, as `bound` refuses it.

***

### sessionXrpl

> `const` **sessionXrpl**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`XrplSessionUnsigned`](#xrplsessionunsigned)\>; `buildWithin`: (`w`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionWithinUnsigned`](#sessionwithinunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => [`Refusal`](index.md#refusal) \| [`ChannelKind`](index.md#channelkind); `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`presented`) => `number` \| `undefined`; \}\>; `claims`: `true`; `closeRef`: (`chosen`, `channel`) => [`Refusal`](index.md#refusal) \| `Omit`\<[`XrplCloseRef`](xrpl.md#xrplcloseref), `"transaction"`\>; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/xrpl"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`XrplRef`](xrpl.md#xrplref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`XrplStatus`](xrpl.md#xrplstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/session/xrpl`. The payee broadcasts every payment the session takes (`broadcaster` answers `"payee"` for the
actions `channel.kind` takes: the opening, a voucher and the close): the seller's server submits the signed
`PaymentChannelCreate` the opening carries, which `status` reads, redeems claims when it closes, and sends the close,
which `closeRef` and `status` read. Any other action, a top-up among them, gets `mpp/session-action`, as `bound`
refuses it.

***

### sessionXrplStock

> `const` **sessionXrplStock**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => [`Refusal`](index.md#refusal) \| [`ChannelKind`](index.md#channelkind); `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: () => `number` \| `undefined`; \}\>; `claims`: `false`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/session/xrpl/stock"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`input`, `option`, `_given?`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`XrplChannelRef`](xrpl.md#xrplchannelref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`XrplStatus`](xrpl.md#xrplstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/session/xrpl/stock`, a stock client's session at coverage `none`, served after the agreement. The buyer's client
opens the channel itself, out of band, which is no credential of the pairing, and presents vouchers that name it. The
payee broadcasts every payment the pairing takes: it redeems the vouchers and submits the close's
`PaymentChannelClaim` from the recipient's wallet (`xrpl-mpp-sdk` 0.1.0-beta.4, `dist/channel/server/index.js:686-697`),
so `broadcaster` answers `"payee"` for a voucher and for a close; an `open` is `mpp/session-action`. `status` reads
the channel's create (`xrplChannelStatus`).

***

### subscriptionSolana

> `const` **subscriptionSolana**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`presented`) => `number` \| `undefined`; \}\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/subscription/solana"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SvmRef`](svm.md#svmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`SvmStatus`](svm.md#svmstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/subscription/solana`. The payee broadcasts (`broadcaster` answers `"payee"` for a `type="transaction"`
credential): the activation's `transfer_subscription` needs the signature of the challenge's `puller`, the seller's
key, which the payer's client does not hold (`@solana/pay-kit` 0.13.1 `dist/chunk-SSATEZ72.js:2393-2394`,
`:2431-2443`), so the seller's server co-signs and submits it. A credential of any other type is
`mpp/credential-type`, as `bound` refuses it.

***

### subscriptionStripe

> `const` **subscriptionStripe**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`_choice`, `_h`) => `Promise`\<[`Refusal`](index.md#refusal)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`_presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`_presented`) => `"open"`; `ref`: (`_presented`, `receipt?`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`_presented`) => `number` \| `undefined`; \}\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/subscription/stripe"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/subscription/stripe`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's server creates the
Stripe subscription with the payer's shared payment token and reports its activation; nothing here reads it.

***

### subscriptionTempo

> `const` **subscriptionTempo**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`input`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`choice`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`KeyAuthorizationUnsigned`](tempo.md#keyauthorizationunsigned)\>; `channel`: `Readonly`\<\{ `boundWithin`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `kind`: (`presented`) => `"open"` \| `"close"` \| [`Refusal`](index.md#refusal) \| `"within"`; `ref`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \}\>; `until`: (`presented`) => `number` \| `undefined`; \}\>; `claims`: `true`; `closeRef`: (`chosen`, `_channel`, `account?`) => [`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref); `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/subscription/tempo"`; `keyProves`: `string`; `keySearch`: (`ref`, `receipt`, `h`) => [`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref); `pattern`: \{ `forwardIndexable`: `true`; `onChain`: `true`; `pattern`: `"native-field"`; `profile`: `string`; `zeroPartyRecoverable`: `true`; \}; `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`input`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`EvmBreadthStatus`](evm.md#evmbreadthstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`Json`](index.md#json); \}\>

`mpp/subscription/tempo`. The payee broadcasts (`broadcaster` answers `"payee"` for a credential of `type`
`keyAuthorization`, the one `channel.kind` takes): the payer's account signs a key authorization, and the seller's
server sends the activation transaction that registers its access key, and each later transfer under that key;
`status` reads the activation, and `keySearch` the transfers. A credential of any other type gets
`mpp/not-an-opening`, as `bound` refuses it.

***

### tempoSplitMemo

> `const` **tempoSplitMemo**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"mpp/charge/tempo/split-memo"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`TempoSplitRef`](#temposplitref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`TempoSplitStatus`](#temposplitstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/tempo/split-memo`, the pull form. The payee broadcasts (`broadcaster` answers `"payee"` for a credential
of `type` `transaction`): the resource server's settler broadcasts the signed transaction the credential carries. A
credential of any other type gets `mpp/credential-type`, as `bound` refuses it.

***

### tempoSplitMemoPush

> `const` **tempoSplitMemoPush**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `position`, `act?`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]; `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `fetchPresented`: (`presented`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`TempoLandedCredential`](#tempolandedcredential)\>; `id`: `"mpp/charge/tempo/split-memo/push"`; `landedTx`: (`presented`) => `string` \| `undefined`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`TempoSplitRef`](#temposplitref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`TempoSplitStatus`](#temposplitstatus)\>; `tie`: (`options`) => \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge); \}\>

`mpp/charge/tempo/split-memo/push`. The payer broadcasts (`broadcaster` answers `"payer"` for a credential of `type`
`hash`) and names the transaction by its hash: `fetchPresented` reads it, then `bound` reads H in its signed bytes, a
Tempo transaction's calls, or, for a transaction of another type, its signed bytes and its receipt (`pushRead`).
A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.

## Functions

### agreementOf()

> **agreementOf**(`challenge`): [`Refusal`](index.md#refusal) \| [`StatedAgreement`](index.md#statedagreement) \| `undefined`

The agreement an MPP challenge's payment follows, where the challenge states one (read-status rule 7): its `opaque`'s
`legalContextAgreement`, one string holding the JSON text of an object of exactly `transaction`, the agreement's
transaction on the challenge's own network in the spelling its reads name one by, or exactly `position`, the final
block of that network's ledger when an agreement on another network settled, `{ number, hash }` as the position at
issue is written (`statedAgreementIn`); in one form, `{"transaction":"…"}` or
`{"position":{"number":"…","hash":"…"}}`, what `JSON.stringify` writes: no space, `number` first, no member named
twice or written with an escape. Undefined where the challenge states none. A challenge that is not one, or whose
`opaque` or `request` does not decode, is `mpp/challenge-malformed`, `mpp/opaque-malformed` or
`mpp/request-malformed`; a member that is present and is not such a text is `mpp/agreement-malformed`. The `reference`
of every MPP pairing at coverage `none` that has a read takes the agreement from the challenge it is given as the one
the payment answers, the seller's, through this one function; a pairing at coverage `full` reads none. `pairingsOf`,
`advertise`, `place`, `build`, `bound` and `reference` refuse a challenge whose member is malformed with
`mpp/agreement-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `challenge` | `unknown` |

#### Returns

[`Refusal`](index.md#refusal) \| [`StatedAgreement`](index.md#statedagreement) \| `undefined`

***

### attributionMemo()

> **attributionMemo**(`realm`, `challengeId`, `clientId?`): `` `0x${string}` ``

MPP's 32-byte attribution memo: keccak256("mpp")[0..3], `0x01`, keccak256(realm)[0..9], keccak256(clientId)[0..9]
or ten zero bytes, then keccak256(challengeId)[0..6], each over the string's UTF-8. A string that is not well-formed
is written as `TextEncoder` writes it, with U+FFFD for each lone surrogate. No pairing in this package calls it.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `realm` | `string` |
| `challengeId` | `string` |
| `clientId?` | `string` |

#### Returns

`` `0x${string}` ``

***

### challengeBound()

> **challengeBound**(`c`, `recorded`): [`Refusal`](index.md#refusal) \| \{ `h`: `` `0x${string}` ``; `request`: \{\[`k`: `string`\]: [`Json`](index.md#json); \}; \}

H from an echoed challenge: its id derives from H in the form its intent and method take and equals, whole, `recorded`,
the id the resource server recorded when it issued that challenge, else `mpp/id-not-ours`; its `opaque` names H; and
its `request` decodes. A `recorded` that is not an id in a form `challengeId` writes, or the bare base64url of H, is
`mpp/input-malformed`, before the credential is read.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `c` | `unknown` |
| `recorded` | `string` |

#### Returns

[`Refusal`](index.md#refusal) \| \{ `h`: `` `0x${string}` ``; `request`: \{\[`k`: `string`\]: [`Json`](index.md#json); \}; \}

***

### checkAttribution()

> **checkAttribution**(`memo`, `realm`, `challengeId`): `true` \| [`Refusal`](index.md#refusal)

Checks a memo's tag, version, server id for `realm` and nonce for `challengeId`. The client id is not read. A `realm`
or `challengeId` that is not well-formed is hashed as `attributionMemo` hashes it, with U+FFFD for each lone
surrogate. No pairing in this package calls it.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `memo` | `string` |
| `realm` | `string` |
| `challengeId` | `string` |

#### Returns

`true` \| [`Refusal`](index.md#refusal)

***

### decodeCredential()

> **decodeCredential**(`fieldValue`): [`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\>

The credential a `Payment` credential field value carries: `Payment`, matched without regard to case, one or more
spaces, then base64url without padding in its canonical form, of at most 65,536 bytes, that are well-formed UTF-8 of
a JSON object, held to `credentialShape`'s gate, which every MPP `bound` applies first. It reads a field's value,
not its name: the caller holds a credential to the field its challenge selected, `Authorization`, or
`Payment-Authorization` where the challenge carries `header`, and `issuedDigest` compares the `header` the
credential echoes with the one issued. Any other value is `mpp/credential-malformed`, but that a credential whose
only fault is an `opaque` object that is not a map of strings of at most 8 KiB as RFC 8785 text is
`mpp/opaque-malformed`, as `challengeBound` refuses the base64url of the same object; `problem` answers both 402
`malformed-credential`. Nothing else is read: H, the challenge's id and the payment are the reads of
`challengeBound`, `issuedDigest` and the pairing's `bound`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `fieldValue` | `string` |

#### Returns

[`Refusal`](index.md#refusal) \| [`MppCredential`](#mppcredential)\<[`MppEchoedChallenge`](#mppechoedchallenge)\>

***

### decodeReceipt()

> **decodeReceipt**(`fieldValue`): [`Refusal`](index.md#refusal) \| [`MppReceipt`](#mppreceipt)

The receipt a `Payment-Receipt` field value carries, the inverse of `encodeReceipt`: base64url without padding in its
canonical form only, the form `mppx` 0.22.10's `Receipt.serialize` writes and the one `decodeCredential` reads (padded
base64 is refused), of at most 65,536 bytes (`MAX_HEADER_BYTES`, the bound lcp applies to a header field value),
measured before it decodes, of well-formed UTF-8 of one JSON object nested at most 64 levels deep, held to the
receipt `encodeReceipt` writes: `status` `success`, a `method` of lowercase ASCII letters, an RFC 3339 `timestamp`
and a string `reference`; every other member is kept as given. A value that does not decode so, a longer one among
them, and a receipt `encodeReceipt` refuses, is `mpp/receipt-malformed`. A buyer's client reads it from a successful
response; the receipt says what the seller reports, and nothing here reads the payment.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `fieldValue` | `string` |

#### Returns

[`Refusal`](index.md#refusal) \| [`MppReceipt`](#mppreceipt)

***

### encodeChallenge()

> **encodeChallenge**(`challenge`): `string` \| [`Refusal`](index.md#refusal)

One `Payment` challenge as a `WWW-Authenticate` field value: `Payment`, a space, then each member the challenge holds
as an auth-param whose value is a quoted-string, `"` and `\` written as quoted-pairs, joined by `, `, in the order
`id`, `realm`, `method`, `intent`, `request`, `description`, `digest`, `expires`, `header`, `opaque`: the form
`mppx` 0.22.10's `Challenge.serialize` writes. The challenge is read as its JSON form carries it, its own members only
(as a pairing's `build` reads a chosen challenge), and each member is written as given: `request` and `opaque` stay
the base64url that `place` and each pairing's `advertise` write. `parseChallenges` reads the value back as the same
members. A challenge that is not an object, carries a `refused` member, lacks a string `id`, `realm`, `method`,
`intent` or `request` or holds one empty, has another member that is not a string, has a `header` other than
`Payment-Authorization` in any ASCII case, the one value MPP allows it, written as given, holds a character no
quoted-string carries (a control
character other than tab, DEL, or one above U+00FF), or whose field value is over 8,192 characters, which
`parseChallenges` refuses, is `mpp/challenge-malformed`. A response offering several challenges sends one
`WWW-Authenticate` field line for each.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `challenge` | [`MppChallenge`](#mppchallenge) |

#### Returns

`string` \| [`Refusal`](index.md#refusal)

***

### encodeCredential()

> **encodeCredential**(`credential`): `string` \| [`Refusal`](index.md#refusal)

A credential as a `Payment` credential field value, which `decodeCredential` reads back: `Payment`, a space, then
base64url without padding of the UTF-8 of its JSON, in the form `mppx` 0.22.10's `Credential.serialize` writes:
`challenge`, its own members in their order but `meta`, which is left out, with `opaque` and then `request` last,
then `payload`, then `source` where the credential has one that is not empty, an empty `source` being left out. Each
other member is written as given: `request` stays the base64url the challenge carries, and a member whose value is
`undefined` is left out of the challenge. `opaque` is written as the base64url string the Payment scheme's credential
carries: the string the challenge carries, or for one that carries the object of its members, base64url of its RFC
8785 form (`asWire`), the string `mppx` 0.22.10's `Credential.deserialize` normalizes that object to. The client
sends it in the field its challenge selects, `Authorization`, or `Payment-Authorization` where the challenge carries
`header`. A credential `credentialShape`'s gate refuses gets its refusal; one that is not then JSON (an `undefined`
inside the payload, a function, a `bigint`, a non-finite number, a lone surrogate or an instance of a class), and one
whose value `decodeCredential` refuses, over 65,536 bytes among them, is `mpp/credential-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `credential` | [`MppCredential`](#mppcredential) |

#### Returns

`string` \| [`Refusal`](index.md#refusal)

***

### encodeReceipt()

> **encodeReceipt**(`receipt`): `string` \| [`Refusal`](index.md#refusal)

A receipt as a `Payment-Receipt` field value: `JSON.stringify` of the receipt, in its own member order, as UTF-8, in
base64url without padding, the form `mppx` 0.22.10's `Receipt.serialize` writes. A member whose value is `undefined`
is left out, as `JSON.stringify` leaves it out, and every other member is written as given. A receipt is issued on
success alone: one whose `status` is not `success`, whose `method` is not a method identifier (lowercase ASCII
letters), whose `timestamp` is not an RFC 3339 date-time or whose `reference` is not a string, one that carries a
`refused` member or an enumerable symbol-keyed member, and one that is not then a JSON object (no other `undefined`,
function, `bigint`, non-finite number, lone surrogate or instance of a class, and at most 64 levels deep) is
`mpp/receipt-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `receipt` | [`MppReceipt`](#mppreceipt) |

#### Returns

`string` \| [`Refusal`](index.md#refusal)

***

### evmChannelId()

> **evmChannelId**(`c`): [`Refusal`](index.md#refusal) \| `` `0x${string}` ``

keccak256(abi.encode(payer, payee, token, salt, authorizedSigner, escrow, chainId)); also Tempo v1's.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `c` | \{ `authorizedSigner`: `` `0x${string}` ``; `chainId`: `number`; `escrow`: `` `0x${string}` ``; `payee`: `` `0x${string}` ``; `payer`: `` `0x${string}` ``; `salt`: `` `0x${string}` ``; `token`: `` `0x${string}` ``; \} |
| `c.authorizedSigner` | `` `0x${string}` `` |
| `c.chainId` | `number` |
| `c.escrow` | `` `0x${string}` `` |
| `c.payee` | `` `0x${string}` `` |
| `c.payer` | `` `0x${string}` `` |
| `c.salt` | `` `0x${string}` `` |
| `c.token` | `` `0x${string}` `` |

#### Returns

[`Refusal`](index.md#refusal) \| `` `0x${string}` ``

***

### evmSessionAuthorizationNonce()

> **evmSessionAuthorizationNonce**(`c`): [`Refusal`](index.md#refusal) \| `` `0x${string}` ``

The nonce an `mpp/session/evm` opening funded by an EIP-3009 `authorization` signs:
keccak256(abi.encode(address from, address payee, address token, bytes32 salt, address authorizedSigner)), which the
escrow recomputes in `openWithAuthorization` before it receives the deposit. Any value that is not an address, or a
salt that is not a 32-byte hash, is `mpp/input-malformed`, and an address whose letters mix cases and are not its
EIP-55 checksum `eip155/address-checksum`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `c` | \{ `authorizedSigner`: `` `0x${string}` ``; `from`: `` `0x${string}` ``; `payee`: `` `0x${string}` ``; `salt`: `` `0x${string}` ``; `token`: `` `0x${string}` ``; \} |
| `c.authorizedSigner` | `` `0x${string}` `` |
| `c.from` | `` `0x${string}` `` |
| `c.payee` | `` `0x${string}` `` |
| `c.salt` | `` `0x${string}` `` |
| `c.token` | `` `0x${string}` `` |

#### Returns

[`Refusal`](index.md#refusal) \| `` `0x${string}` ``

***

### hederaStockStatus()

> **hederaStockStatus**(`ref`, `reader`, `query`): `Promise`\<[`HederaStockStatus`](#hederastockstatus)\>

The read of a stock opening, as the profile `read-status` answers it at coverage `none` (the profile
`mpp/session/hedera-solana-xrpl`): the transaction the credential names, by its receipt through the relay, at its one
mark, `finalized`, every block the relay serves being final. A revert took the sender nonce it signed only where it
was executed in the EVM, the mirror's contract result for the hash being `CONTRACT_REVERT_EXECUTED`, one that failed
the node's validations before the EVM leaving the nonce as it was (HIP-844, *Rationale*). Such a revert is the act's
own failed result, `transaction-failed`, where its sender signed the escrow's `open` to the challenge's recipient, as
`eth_getTransactionByHash` gives the call; an `open` to another account consumed the opening's nonce,
`instrument-consumed`, and so does a revert of any other call. Any other failed result, or none on the mirror, shows
no nonce taken, `INSUFFICIENT_GAS` coming both before and in the EVM (HIP-844, *Backward Compatibility*), and the
same signed bytes can still land under the same hash: with the value unread, it is `pending`, `search-incomplete`,
never `failed`, the lookup read whole and no range left, since only a later block can show more. A receipt that succeeded holding exactly one `ChannelOpened` from the
escrow naming the channel, whose members give the channel id it names, is the opening: its signer is the account id
the mirror resolves its payer to, or the payer's address where the mirror resolves none, an address of no account; it
is the payee's own act where that account is the one the challenge's `recipient` resolves to; and it names the
payee's account where its `payee` is the `recipient` or resolves to the same account. What moved is the deposit, its
beneficiary the log's `payee` (no contract, the read resolving no id for the escrow), by the transaction and the
log's place among the receipt's logs. Any other receipt that succeeded consumed the opening's
transaction and is no opening of the channel. No receipt is, where the reference states a position at issue,
`not-found` where the mirror holds the blocks after it, or is archival, and `history-gap` otherwise, and where it
states none, `absence-unproven`, no history asked (read-status rule 18). The position is the one the reference
states, which `reference` takes from the challenge the payment answers (read-status rule 4), and never an `after` a
caller writes into its query. After the receipt, a read that finds one or whose reference states a position reads
the relay's newest block (`eth_blockNumber`); the head the read reached is that block, or the receipt's where the
receipt's is higher. With no receipt, a position above that head is a range the relay has not reached: `pending`,
`search-incomplete`, with range left, the read reading nothing more (read-status rules 18 and 19). An opening found
is placed against the agreement the reference states (`agreedOf`): after it, as above; at or before it, `failed`,
`before-position`; with none stated, or one not shown, not the opening's payer's, or in the opening's own block,
`pending`, `agreement-unshown`. A `failed` answer states as `through` the head the
read reached. The read reads no nonce state and makes no search, the named transaction's receipt, and for a revert
its contract result, being all it reads of the opening's sender nonce; an agreement stated as a position names no
account, and the caller then compares the signer with the account that signed it.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`HederaStockRef`](#hederastockref) |
| `reader` | [`HederaStockReader`](#hederastockreader) |
| `query` | [`StockQuery`](#stockquery) |

#### Returns

`Promise`\<[`HederaStockStatus`](#hederastockstatus)\>

***

### issuedDigest()

> **issuedDigest**(`given`): `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

The core's `digestJson` over the bound members of a challenge as issued or as echoed: `realm`, `method` and
`intent`; `request` decoded (`decodeObject`) with its carrier removed (`asIssued`), or its string where it does not
decode; `expires`, `digest` and `header` where present; and, where present, `opaque` decoded (`opaqueMembers`)
without the LCP members `legalContext`, `legalContextUrl` and `legalContextAgreementUrl`, left out where that leaves
it empty, or its string where it does not decode to a map of strings. An `opaque` that is the object of its members,
as a credential may echo it, is read by those members, as its base64url is. The `id` and `description` are not
hashed. A challenge of a pairing whose quote or invoice the seller writes after H is read as `unplacedChallenge`
gives it, so that the digest covers the members fixed at issue alone. A value that is not a challenge as a
credential may echo it (`MppEchoedChallenge`), an `opaque` object that is not a map of strings of at most 8 KiB as
RFC 8785 text among them, is `mpp/challenge-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `given` | [`MppEchoedChallenge`](#mppechoedchallenge) |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

***

### keySearch()

> **keySearch**(`ref`, `receipt`, `h`): [`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref)

The read keys of a transfer made under the subscription's access key, from a receipt of the key's registration: the
account whose key authorization carried `h` and registered the key, then `accessKey` with that account, the token's
`Transfer` to the recipient's digest, and the keychain's `AccessKeySpend` filter for the account, the key and the
token. Refused when `ref` carries no access key (`tempo/no-access-key`), or one whose `keyId` or `token` is an
address whose checksum fails (`eip155/address-checksum`), when `h` is not a 32-byte hash (`mpp/input-malformed`), or
when the receipt did not register the key under `h`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`SessionRef`](#sessionref) |
| `receipt` | [`EvmReceipt`](evm.md#evmreceipt) |
| `h` | `` `0x${string}` `` |

#### Returns

[`Refusal`](index.md#refusal) \| [`SessionRef`](#sessionref)

***

### network()

> **network**(`challenge`): `string` \| [`Refusal`](index.md#refusal)

The CAIP-2 network an MPP challenge pays on, read from its method, intent and `methodDetails` as each method defines
it, with that method's default where it names one. A method whose challenge names no network is refused.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `challenge` | [`MppChallenge`](#mppchallenge) |

#### Returns

`string` \| [`Refusal`](index.md#refusal)

***

### opaqueMembers()

> **opaqueMembers**(`v`): \{\[`k`: `string`\]: `string`; \} \| `undefined`

The members of a challenge's `opaque`: the flat string-to-string map its base64url decodes to, or, where a credential
echoes `opaque` as that map itself, as `mppx` releases before 0.6.4 write it (0.6.3's `Credential.serialize` spreads
the challenge with `opaque` decoded; 0.6.5's `Credential.deserialize` reads both), the object's own members, each a
string, at most 8 KiB as RFC 8785 text (`MAX_CHALLENGE_MEMBER_BYTES`), as a decoded one is. Undefined for any other
value.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `v` | `unknown` |

#### Returns

\{\[`k`: `string`\]: `string`; \} \| `undefined`

***

### pairingsOf()

> **pairingsOf**(`c`): [`Refusal`](index.md#refusal) \| readonly [`MppPairingId`](#mpppairingid)[]

Checks a challenge as issued (no LCP member in `opaque`) and names its pairings, in the order they are offered. An
`expires` that is present must be an RFC 3339 date-time, else `mpp/expires-required`. Without `expires`, the pairings
whose `build` writes it into what the payer signs, and the NEAR Intents and XRP Ledger charges, whose drafts require
it, are left out, and a challenge left with no pairing is `mpp/expires-required`; a `charge` on the `lcp` method whose
`rail` is `hedera` or `stellar` is `mpp/expires-required` without it, by the method's own filter. A `header` other
than `Payment-Authorization`, matched without regard to ASCII case, is `mpp/challenge-malformed`: it selects a field
MPP does not carry the credential in. These checks are each pairing's one filter: they include every check its
`build`, `bound` and `reference` make on the challenge alone, and those take only a challenge `pairingsOfPlaced` names
for the pairing, refusing any other with the code these checks give it (`mpp/not-this-pairing` where they name only
other pairings), save that the Tempo charge's push form also reads a payment that already moved by push under a
challenge offering no push form (profile `mpp/charge/tempo/split-memo`, rule 3).

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `c` | [`MppChallenge`](#mppchallenge) |

#### Returns

[`Refusal`](index.md#refusal) \| readonly [`MppPairingId`](#mpppairingid)[]

***

### pairingsOfPlaced()

> **pairingsOfPlaced**(`c`): readonly [`MppPairingId`](#mpppairingid)[]

The pairings a placed challenge offers: `pairingsOf`'s checks over the challenge with the LCP members `place` writes
allowed in its `opaque`, which must decode as a map of strings, so they are not read as an occupied carrier, and
with the carrier the seller writes after `place` required where `pairingsOf` takes a challenge without it (the
Lightning invoice). These are the pairings whose `build` takes the challenge and whose `bound` and `reference` take it
echoed. None when the challenge does not read.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `c` | [`MppChallenge`](#mppchallenge) |

#### Returns

readonly [`MppPairingId`](#mpppairingid)[]

***

### parseChallenges()

> **parseChallenges**(`fieldValues`): [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]

Reads `WWW-Authenticate` field values by RFC 9110's challenge grammar and keeps the `Payment` challenges, with
quoted-strings unescaped and unknown parameters dropped. At most 8,192 characters per `Payment` challenge, from its
scheme to its last character (the separators before the next challenge not counted), the size the MPP core draft asks a server to keep a challenge under ("Servers SHOULD
keep challenges under 8KB"); at most 32 `Payment` challenges; and at most 65,536 characters per value
(`MAX_HEADER_BYTES`, the bound lcp applies to a header field value), since a client reading a 402 with fetch gets
every `WWW-Authenticate` line joined into one value (`Headers.get`), which mppx's `Challenge.deserializeList` reads.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `fieldValues` | readonly `string`[] |

#### Returns

[`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]

***

### place()

> **place**(`doc`, `h`, `link`, `option`, `position`, `act?`, `agreementUrl?`): [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]

A copy of `doc` in which the challenge whose bound members equal `option` carries the id derived from H at
`position` and an `opaque` holding the seller's map, the position at issue `legalContextPosition` and the agreement
`legalContextAgreement` among its members where the challenge states them (`positionOf`, `agreementOf`), plus `legalContext`, `legalContextUrl` and, when given,
`legalContextAgreementUrl`. A position at issue that is malformed is `mpp/issue-position-malformed`. The caller gives each challenge of a sale its own position, 0 to 31, the charge and
agreement challenges of the sale together; a Tempo subscription challenge takes `null`, its id being the bare
base64url of H. A position out of that range, a number for a Tempo subscription challenge or `null` for any other is
`mpp/challenge-malformed`, and a position whose id another challenge of `doc` already carries is
`mpp/position-taken`. A `doc` holding a challenge that carries a `refused` member is `mpp/challenge-malformed`, as one
holding a challenge without the required members is. `act` names what the challenge asks for: `payment`, the
default, or `agreement`; any other value is `mpp/input-malformed`. An agreement challenge states `expires`, else
`mpp/expires-required`: composed again for a re-challenge, it takes the position, and so the id, of the challenge it
replaces.

#### Parameters

| Parameter | Type | Default value |
| ------ | ------ | ------ |
| `doc` | readonly [`MppChallenge`](#mppchallenge)[] | `undefined` |
| `h` | `` `0x${string}` `` | `undefined` |
| `link` | `string` | `undefined` |
| `option` | [`MppChallenge`](#mppchallenge) | `undefined` |
| `position` | `number` \| `null` | `undefined` |
| `act` | [`Act`](index.md#act) | `"payment"` |
| `agreementUrl?` | `string` | `undefined` |

#### Returns

[`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)[]

***

### positionOf()

> **positionOf**(`challenge`): [`Refusal`](index.md#refusal) \| [`IssuePosition`](index.md#issueposition) \| `undefined`

The position at issue an MPP challenge states (read-status rule 4): its `opaque`'s `legalContextPosition`, one string
holding the JSON text of an object of exactly `number`, the block's position in the pairing's own spelling as a
decimal string with no sign and no leading zero, and `hash`, that block's hash as the ledger the challenge pays on
writes it (`issuePositionIn`); `opaque` holds strings only, so the object rides as its text, in one form,
`{"number":"…","hash":"…"}`, what `JSON.stringify({ number, hash })` writes: no space, `number` first, no member named
twice or written with an escape. Undefined where the challenge states none. A challenge that is not one, or whose
`opaque` or `request` does not decode, is `mpp/challenge-malformed`, `mpp/opaque-malformed` or
`mpp/request-malformed`; a member that is present and is not such a text is `mpp/issue-position-malformed`. An
`opaque` echoed as the object of its members is read by those members. Every MPP
pairing's `reference` reads the position from the challenge it is given as the one the payment answers, the seller's,
through this one function, and `pairingsOf`, `advertise`, `place`, `build`, `bound` and `reference` refuse a challenge
whose member is malformed with `mpp/issue-position-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `challenge` | `unknown` |

#### Returns

[`Refusal`](index.md#refusal) \| [`IssuePosition`](index.md#issueposition) \| `undefined`

***

### problem()

> **problem**(`code`): `object`

The Payment scheme's problem type and HTTP status for a refusal code this package returns, from the scheme's Status
Codes and Error Codes tables, under `https://paymentauth.org/problems/`:
- 402 `malformed-credential`: `mpp/credential-malformed`, `mpp/request-malformed`, `mpp/opaque-malformed` and
  `eip155/address-checksum`;
- 402 `invalid-challenge`: `mpp/id-not-ours`;
- 500 `internal-payment-error`: a read to repeat, a code `readToRepeat` answers true for, so the seller asks again
  later: a reader that failed or answered out of its form (`<rail>/unreadable`), no landed transaction yet
  (`<rail>/not-found`), or a transaction not final yet, such as a revert above the reader's `finalized` mark
  (`tempo/not-final`) or one not in a validated ledger (`xrpl/not-validated`);
- 500 `internal-payment-error`: a call that cannot read the payment, which gives the same code until the seller
  changes the call: a reader that is not for the network the challenge or reference names, or a ref `recover`
  cannot read (`tempo/wrong-reader`, `svm/wrong-reader`, `xrpl/wrong-reader` and `hedera/wrong-reader`), and `bound`
  or `reference` on a push credential before `fetchPresented` has read it (`svm/read-first`, `xrpl/read-first`,
  `hedera/read-first` and `tempo/read-first`);
- 402 `verification-failed`: every other code this package returns;
- 500 `internal-payment-error`: a code this package does not return. The caller answers its own codes itself.

The seller answers a 402 with a fresh challenge and a 500 with no challenge: a challenge goes out only with a 402.
Neither carries `Payment-Receipt`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `code` | `string` |

#### Returns

`object`

| Name | Type |
| ------ | ------ |
| `status` | `402` \| `500` |
| `type` | `string` |

***

### read()

> **read**(`doc`): [`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}

The buyer's reading: the challenges whose `opaque` carries an LCP hash and an `https` link and whose id derives from
that hash, in document order. `agreement` is their agreement URL when one is present. A link or agreement URL of at
most 2048 characters that parses as an absolute URL with a scheme other than `https` is `mpp/link-not-https`, and
any other value that is not a link is `mpp/legal-context-malformed`; with no challenge read, a link of another scheme
in any challenge gives `mpp/link-not-https`, else a malformed link gives `mpp/legal-context-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `doc` | readonly [`MppChallenge`](#mppchallenge)[] |

#### Returns

[`Refusal`](index.md#refusal) \| \{ `agreement?`: `string`; `h`: `` `0x${string}` ``; `link`: `string`; `offer`: \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}; \}

***

### sessionResume()

> **sessionResume**(`c`): [`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \} \| `null`

The network and channel a session challenge names for the client to resume, spelled as the pairing's `channel.ref`
spells it: EVM, Tempo and Hedera in `methodDetails.channelId` (a bytes32, lowercase), XRPL in the request's
`channelId` (64 hex characters, upper case). Null
when the challenge names no channel; refused for a challenge of no session pairing, or a channel or network that
cannot be read.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `c` | [`MppChallenge`](#mppchallenge) |

#### Returns

[`Refusal`](index.md#refusal) \| \{ `channel`: `string`; `network`: `string`; \} \| `null`

***

### sessionStatus()

> **sessionStatus**(`ref`, `reader`, `query`): `Promise`\<[`EvmBreadthStatus`](evm.md#evmbreadthstatus)\>

The status of an opening or a close of any of the three pairings, answered as the profile `read-status` does at the
coverage of the pairing whose keys the ref names. The read is `evmStatus`'s on the named logs, then, where
`ref.opened` is present, one `ChannelOpened` log from `opened.address` naming the channel: on v2 its data word 3 (the
salt) is `h`; on v1 the channel id recomputed from the event with salt `h` is the channel. A ref with `opens` is the
EVM session's opening, read by its funding (`mppSessionOpeningStatus`), not by the named transaction. Where `ref.closes`
is present, the succeeded transaction must be a call to that escrow whose calldata starts with one of
`EVM_CLOSE_SELECTORS` and whose first argument is that channel. Where `ref.accessKey.account` is present, the
succeeded receipt must also hold the account keychain's `AccessKeySpend` log naming that account, key and token.
Where `ref.revokes` is present, the succeeded receipt must hold the account keychain's `KeyRevoked` log naming that
account and key. A transaction that fails one of these checks (an open call for another channel, any other
transaction, one sent through an ERC-4337 EntryPoint included, a call that is not the close, a missing log) is no
act, and with no search for H yet answers `pending` `search-incomplete`, as `evmStatus`'s reasons do. Settled carries
the highest mark reached and the receipt's block. An `opened` that is not one whose `address` is an
address, `version` `v1` or `v2`, `channel` and `h` 32-byte hashes and `chainId` a positive integer, a `closes` that
is not an object whose `escrow` is an address and `channel` a 32-byte hash, an `accessKey` that is not an object
whose `keyId` and `token` are addresses, `to` a 32-byte hash and `account`, when present, an address, or a `revokes`
that is not an object whose `account` and `keyId` are addresses, is unreadable `unparseable`, with no call made; so
is a ref that names none of the keys the three pairings' `reference`, `closeRef` and `keySearch` write for the
opening or the close (`opens`, `opened`, `closes`, `revokes`, an `accessKey` with `account`, or a binding log under
`ChannelClosed` or `KeyAuthorizationWitness`), and a query that is not one `status` takes. A
reader that is not an object is unreadable `transport`; what `evmStatus` reads as unreadable is unreadable for the
same reason. At most four calls.

This function accepts a key of any of the three pairings. Each pairing's own `status` reads a ref only when it names
one of the keys that pairing writes and none of the other two pairings' keys: on `mpp/session/evm` `opens` or
`closes`; on `mpp/session/tempo` `opened` or a binding log under `ChannelClosed`;
on `mpp/subscription/tempo` `revokes`, an `accessKey` with `account` or a binding log under
`KeyAuthorizationWitness`. Any other ref is unreadable `unparseable` there, with no call made.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`SessionRef`](#sessionref) & `object` |
| `reader` | [`EvmReader`](evm.md#evmreader) |
| `query` | [`EvmQuery`](ap2.md#evmquery)\<[`SessionRef`](#sessionref) & `object`\> |

#### Returns

`Promise`\<[`EvmBreadthStatus`](evm.md#evmbreadthstatus)\>

***

### tie()

> **tie**(`options`): \[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]

The binding slot: the distinct challenges among `options`, each with exactly MPP's bound members, as issued. A
challenge of a pairing whose quote or invoice the seller writes after H is bound as `unplacedChallenge` gives it.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `options` | readonly [`MppChallenge`](#mppchallenge)[] |

#### Returns

\[`"mpp"`, \{ `challenges`: [`MppChallenge`](#mppchallenge)[]; \}\]

***

### toX402()

> **toX402**(`credential`, `token`, `issued`): [`Refusal`](index.md#refusal) \| [`X402Mapped`](#x402mapped)

The x402 `exact` EIP-3009 payment and requirements of an MPP `evm` `authorization` credential or `usdc` EVM
credential: `scheme` `exact`, `network` `eip155:<chainId>`, `amount`, `asset` and `payTo` the request's `amount`,
`currency` and `recipient`, `extra` the token's EIP-712 `name` and `version` the caller gives, and
`maxTimeoutSeconds` the echoed challenge's `expires` less `issued`, the Unix second at which the resource server
issued the challenge, never the window the payer signed; the payload's `authorization` is the credential's `from`,
`to`, `value`, `validAfter`, `validBefore` and `nonce`, with its `signature`. The echoed challenge is held to the
pairing's filter as an issued one is, so it need not carry H. A credential of any other form, a Permit2 witness, a
Gateway burn intent, a challenge with splits and every non-EVM form among them, is `mpp/no-x402-twin`; a challenge
with no `expires`, which offers neither form, is `mpp/expires-required`; a payload member out of its form, or a
`validBefore` not after `validAfter`, is `mpp/credential-malformed`, and a `from` or `to` whose letters mix cases and
are not its EIP-55 checksum `eip155/address-checksum`; a token domain that is not two strings of 1 to
256 characters, or an `issued` that is not a non-negative safe integer before `expires`, is `mpp/input-malformed`. It
compares nothing the payment pays with the challenge: the facilitator's verification does.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `credential` | `unknown` |
| `token` | [`TokenDomain`](#tokendomain) |
| `issued` | `number` |

#### Returns

[`Refusal`](index.md#refusal) \| [`X402Mapped`](#x402mapped)

***

### transferPresent()

> **transferPresent**(`ref`, `reader`, `query`): `Promise`\<[`MppEvmStatus`](#mppevmstatus)\>

The `status` of the EVM `transaction` and `hash` charges, whose data both give coverage `none`: the act is the
transaction the reference names, which the credential carries (`transaction`, by the hash of its signed bytes) or
names (`hash`). Found, it is read whole: its signer, the transaction's `from`, against the reference's payer and the
option's payee, so that one the payee signed is no act of the payer's; what it moved, each `Transfer` from its signer
by its log, with its token, amount and recipient, never the system emitter's log that Arc adds beside each USDC
transfer; the account test, a transfer to the challenge's `recipient`, its token and amount compared with nothing,
and for a reverted one, which moved nothing, the recipient of the `transfer` call that is the transaction's own; and
its result, the payer's account nonce consumed by its inclusion. So a reverted one whose call pays the `recipient` is
`failed`, `transaction-failed`, any other reverted one `failed`, `instrument-consumed`, and one that succeeded with
no transfer to the `recipient` `failed`, `instrument-consumed`, `other-account`, each at the final mark, and
`pending`, `below-mark`, under it, each `failed` answer stating as `through` the final head the call reached. Not
found, it is `pending`, `not-found`, where the reader shows it holds the history the transaction would be in: an
endpoint the seller declares archival (`archival`), or one that answers a read at the block of the position at issue
the reference states (`position`, which `reference` takes from the challenge the payment answers); otherwise
`unreadable`, `history-gap`. Where the reference states no position, a transaction not found is `pending`,
`absence-unproven`, never `not-found` or `history-gap`; and a position at issue above the reader's `finalized` block,
one the reader has not reached, places nothing: `pending`, `search-incomplete`, with range left. `settled` states
`presented: "yes"`, the act being the transaction the credential names.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`MppNamedRef`](#mppnamedref) |
| `reader` | [`MppEvmReader`](#mppevmreader) |
| `query` | [`EvmQuery`](ap2.md#evmquery)\<`unknown`\> |

#### Returns

`Promise`\<[`MppEvmStatus`](#mppevmstatus)\>

***

### usdcGatewaySalt()

> **usdcGatewaySalt**(`i`): [`Refusal`](index.md#refusal) \| `` `0x${string}` ``

`usdc`'s Gateway salt: keccak256 of the JCS of the inputs with `method` "usdc", `intent` "charge", `type` "gateway".

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `i` | [`GatewaySaltInput`](#gatewaysaltinput) |

#### Returns

[`Refusal`](index.md#refusal) \| `` `0x${string}` ``

***

### usdcNonce()

> **usdcNonce**(`id`, `realm`, `requestHash`): [`Refusal`](index.md#refusal) \| `` `0x${string}` ``

`usdc`'s EIP-3009 nonce: keccak256 of the JCS of `{id, method: "usdc", realm, intent: "charge", requestHash}`, with
`requestHash` written as `0x` and 64 lowercase hex.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `id` | `string` |
| `realm` | `string` |
| `requestHash` | `` `0x${string}` `` |

#### Returns

[`Refusal`](index.md#refusal) \| `` `0x${string}` ``

***

### usdcRequestHash()

> **usdcRequestHash**(`requestParam`): `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

keccak256 of the challenge's `request` parameter's decoded bytes, as `0x` and lowercase hex. The bytes must be the
RFC 8785 form of their own parse, else `mpp/request-not-jcs`; they are hashed as received.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `requestParam` | `string` |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

***

### withAgreement()

> **withAgreement**(`challenge`, `agreement`): [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)

A copy of an MPP challenge whose `opaque` states `agreement` as the one its payment follows, `legalContextAgreement`
holding its one JSON text (`agreementOf`), every other member of `opaque` and of the challenge kept, `opaque` written
as base64url of its RFC 8785 form. The seller writes it once the agreement is recorded, after H and before `place`,
so the challenge the ATR's binding slot holds does not state it (`withoutAgreement`), and the digest the seller records
for the sale (`issuedDigest`) is that of the challenge that states it; and it states the same one in every challenge
of the sale that answers it, reproduced exactly. `mpp/agreement-malformed` where
`agreement` is not one in the spelling of the ledger the challenge pays on; a challenge that is not one, or whose
`opaque` does not decode or would pass 8 KiB, is `mpp/challenge-malformed` or `mpp/opaque-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `challenge` | [`MppChallenge`](#mppchallenge) |
| `agreement` | [`StatedAgreement`](index.md#statedagreement) |

#### Returns

[`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)

***

### withPosition()

> **withPosition**(`challenge`, `position`): [`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)

A copy of an MPP challenge whose `opaque` states `position` as its position at issue, `legalContextPosition` holding
the JSON text `{"number":"…","hash":"…"}`, every other member of `opaque` and of the challenge kept, `opaque` written
as base64url of its RFC 8785 form: the seller writes it before `tie`, so that the challenge the ATR's binding slot
holds states it, and `place` keeps it in the `opaque` it writes. `mpp/issue-position-malformed` where `position` is not one
in the spelling of the ledger the challenge pays on (`positionOf`); a challenge that is not one, or whose `opaque` does
not decode or would pass 8 KiB, is `mpp/challenge-malformed` or `mpp/opaque-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `challenge` | [`MppChallenge`](#mppchallenge) |
| `position` | [`IssuePosition`](index.md#issueposition) |

#### Returns

[`Refusal`](index.md#refusal) \| [`MppChallenge`](#mppchallenge)

## References

### AgreedAt

Re-exports [AgreedAt](index.md#agreedat)

***

### AtIssue

Re-exports [AtIssue](index.md#atissue)

***

### Broadcaster

Re-exports [Broadcaster](index.md#broadcaster)

***

### challengeH

Re-exports [challengeH](index.md#challengeh)

***

### challengeHash

Re-exports [challengeHash](index.md#challengehash)

***

### challengeId

Re-exports [challengeId](index.md#challengeid)

***

### ChannelKind

Re-exports [ChannelKind](index.md#channelkind)

***

### EvmMark

Re-exports [EvmMark](ap2.md#evmmark)

***

### EvmQuery

Re-exports [EvmQuery](ap2.md#evmquery)

***

### FETCHED

Re-exports [FETCHED](index.md#fetched)

***

### HederaCursor

Re-exports [HederaCursor](hedera.md#hederacursor)

***

### HederaVoucherTypedData

Re-exports [HederaVoucherTypedData](hedera.md#hederavouchertypeddata)

***

### IssuePosition

Re-exports [IssuePosition](index.md#issueposition)

***

### LEGAL\_CONTEXT\_AGREEMENT

Re-exports [LEGAL_CONTEXT_AGREEMENT](index.md#legal_context_agreement)

***

### LEGAL\_CONTEXT\_POSITION

Re-exports [LEGAL_CONTEXT_POSITION](index.md#legal_context_position)

***

### StatedAgreement

Re-exports [StatedAgreement](index.md#statedagreement)
