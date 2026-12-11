---
title: "@integraledger/lcp/polkadot"
description: "Polkadot Asset Hub: the profile pairing `x402/exact/polkadot/lcp-assets-remark`, in which the payer signs one extrinsic that transfers an asset and remarks the ATR hash's LCP string."
---

# @integraledger/lcp/polkadot

Polkadot Asset Hub: the profile pairing `x402/exact/polkadot/lcp-assets-remark`, in which the payer signs one
extrinsic that transfers an asset and remarks the ATR hash's LCP string.

Its call is `utility.batch_all([assets.transfer_keep_alive, system.remark_with_event])`, the remark the hash's LCP
string; the settlement is read by the signer's account nonce through polkadot-rest-api. An extrinsic is decoded by
the metadata of the runtime that executed its block, and the profile's call is built by the metadata of the runtime
it is built for (`polkadotRuntime`): lcp holds no pallet or call index and no list of runtimes.

## Interfaces

### PolkadotCursor

The search's position, which a `pending` answer of a search returns and the next call takes: the next block to read,
never above the finalized height's next, the one a search read whole gives, so that the next call reads on from it and
reads again only the blocks the chain can still change; the items of that block already read; the timepoint of
the signer's extrinsic at the signed nonce where the search found it at or below the finalized height, which the next
call reads again; and `undecoded`, the items the search could not decode, by their timepoints, which `decide` writes
(read-status rule 19): the search reads on past each, and the next call names it again without reading it again.

#### Extends

- [`CarriesUndecoded`](index.md#carriesundecoded)

#### Properties

| Property | Modifier | Type | Description | Inherited from |
| ------ | ------ | ------ | ------ | ------ |
| <a id="property-instrument"></a> `instrument?` | `readonly` | `string` | The timepoint of the signer's extrinsic at the signed nonce, the one item that consumed the single-use value where the reference is confirmed (`polkadotStatus`), where the search found it at or below the finalized height, confirmed or not: the next call reads it again, the search being past it, since what the read answers of the value rests on it alone. The read never answers `failed` on it: once the search is read whole it answers `pending`, `absence-unproven`, where a search that proves absence would answer `failed`, `transaction-failed` or `instrument-consumed`, the search proving none, and `pending`, `search-incomplete` before. A read of it that fails ends that call at the position it began from, this one standing: one the endpoint rejects or answers out of its shape, and one that does not locate it, which the finalized chain holds, `history-gap` (read-status rule 19). No other item the search met is carried but those it could not decode (`undecoded`): each is named in the answer of the call that met it. | - |
| <a id="property-next"></a> `next` | `readonly` | `bigint` | - | - |
| <a id="property-skip"></a> `skip?` | `readonly` | `number` | The items of block `next` already read, in the block's order, where a read ended the search inside that block and it is at or below the finalized height: the next call passes over them where it reads that block at or below the finalized height. A positive integer; absent where no item of the block was read. | - |
| <a id="property-undecoded"></a> `undecoded?` | `readonly` | readonly `string`[] | - | [`CarriesUndecoded`](index.md#carriesundecoded).[`undecoded`](index.md#property-undecoded) |
| <a id="property-validated"></a> `validated?` | `readonly` | `bigint` | The head at which the chain's validation of the presented extrinsic answered valid, which proves the era's last block; kept in the position so that the next call takes it back. | - |

***

### PolkadotExtrinsic

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-at"></a> `at` | `object` |
| `at.hash` | `` `0x${string}` `` |
| `at.height` | `bigint` |
| <a id="property-events"></a> `events` | readonly `object`[] |
| <a id="property-hash"></a> `hash` | `` `0x${string}` `` |
| <a id="property-success"></a> `success` | `boolean` |

***

### PolkadotReader

Bounded, read-only calls against one network's `polkadot-rest-api`, and its declared `json-rpc` side endpoint for the
validation of a presented extrinsic and for a block's hash and a runtime's version and metadata. Every failure
rejects. A block is named by its hash, or by its height: the block the endpoint holds at that height.

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-network"></a> `network` | `readonly` | [`PolkadotNetwork`](#polkadotnetwork) |

#### Methods

##### accountNonce()

> **accountNonce**(`account`, `at`): `Promise`\<`bigint`\>

`GET /accounts/{account}/balance-info?at=` → nonce: the account's nonce at the finalized block, or at the head.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `account` | `` `0x${string}` `` |
| `at` | `"head"` \| `"finalized"` |

###### Returns

`Promise`\<`bigint`\>

##### blockHash()

> **blockHash**(`height`): `Promise`\<`` `0x${string}` `` \| `null`\>

The hash of the block the endpoint holds at `height` (`chain_getBlockHash`), `0x` and 64 hex digits; null where it
holds none. The read resolves each height it reads once, and reads that block's extrinsics, runtime and records by
the hash, so that a reorganisation between two reads cannot pair one block's items with another's runtime.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `height` | `bigint` |

###### Returns

`Promise`\<`` `0x${string}` `` \| `null`\>

##### extrinsic()

> **extrinsic**(`block`, `index`): `Promise`\<[`PolkadotExtrinsic`](#polkadotextrinsic) \| `null`\>

`GET /blocks/{block}/extrinsics/{index}`; null when the block or extrinsic does not exist.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `block` | `bigint` \| `` `0x${string}` `` |
| `index` | `number` |

###### Returns

`Promise`\<[`PolkadotExtrinsic`](#polkadotextrinsic) \| `null`\>

##### finalizedHeight()

> **finalizedHeight**(): `Promise`\<`bigint`\>

`GET /blocks/head/header` → number: the most recently finalized height.

###### Returns

`Promise`\<`bigint`\>

##### headHeight()

> **headHeight**(): `Promise`\<`bigint`\>

`GET /blocks/head/header?finalized=false` → number: the latest head the endpoint serves.

###### Returns

`Promise`\<`bigint`\>

##### metadata()

> **metadata**(`state`): `Promise`\<`` `0x${string}` `` \| `null`\>

The metadata of that runtime, read in the same state: the SCALE `RuntimeMetadataPrefixed` as hex, at version 16
where `Metadata_metadata_versions` lists 16 (`state_call` of `Metadata_metadata_at_version` with `0x10000000`), else
at 15 where it lists 15, else `state_getMetadata`'s, version 14; never the unstable version `u32::MAX`; the `Option`
and the length `Metadata_metadata_at_version` answers with stripped. `Metadata_metadata_versions` is the runtime's
from version 2 of its `Metadata` API, which its version's `apis` names; a runtime below it is read by
`state_getMetadata`. Null where the endpoint holds no such block, or answers that it no longer holds that state.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `state` | [`PolkadotState`](#polkadotstate) |

###### Returns

`Promise`\<`` `0x${string}` `` \| `null`\>

##### rawExtrinsics()

> **rawExtrinsics**(`block`): `Promise`\<readonly `` `0x${string}` ``[] \| `null`\>

`GET /blocks/{block}/extrinsics-raw`; null when the block does not exist.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `block` | `bigint` \| `` `0x${string}` `` |

###### Returns

`Promise`\<readonly `` `0x${string}` ``[] \| `null`\>

##### runtime()

> **runtime**(`state`): `Promise`\<\{ `codeHash`: `` `0x${string}` ``; `specName`: `string`; `specVersion`: `number`; \} \| `null`\>

The version of the runtime the state `state` holds (`PolkadotState`): for a block, the runtime that executed it,
which decoded its extrinsics, read in the state of the block's parent; for `{ after: block }`, the runtime that
executes the blocks after it, read in the state of that block. Its `specName` and `specVersion`
(`state_getRuntimeVersion` at that state's block hash; polkadot-rest-api: `GET /runtime/spec?at=` that hash), and
`codeHash`, the BLAKE2b-256 of the runtime's code in that state (`state_getStorageHash` of `:code`, the key
`0x3a636f6465`, at that hash), `0x` and 64 hex digits. Null where the endpoint holds no such block, or answers that it
no longer holds that state.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `state` | [`PolkadotState`](#polkadotstate) |

###### Returns

`Promise`\<\{ `codeHash`: `` `0x${string}` ``; `specName`: `string`; `specVersion`: `number`; \} \| `null`\>

##### validate()

> **validate**(`extrinsic`): `Promise`\<\{ `head`: `bigint`; `valid`: `boolean`; \}\>

`TaggedTransactionQueue_validate_transaction` of the extrinsic at the best block, through the `json-rpc` endpoint:
whether it answered valid, and the height of the block the call ran at, `state_call`'s `at`, pinned before the call,
never a head read apart from it.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `extrinsic` | `` `0x${string}` `` |

###### Returns

`Promise`\<\{ `head`: `bigint`; `valid`: `boolean`; \}\>

***

### PolkadotRef

The read keys of the presented extrinsic, from its signed bytes: the signer's 32-byte account, the account nonce and
the era it signed, and the extrinsic itself, which the read validates and compares with what landed; with the
accepted option's network, the payee, the `payTo` of the option the payment answers, the key of the two party tests
and no search key, and the position at issue that option states, where it states one.

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-era"></a> `era` | `public` | [`PolkadotEra`](#polkadotera) | - |
| <a id="property-extrinsic"></a> `extrinsic` | `public` | `` `0x${string}` `` | - |
| <a id="property-network-1"></a> `network` | `public` | [`PolkadotNetwork`](#polkadotnetwork) | - |
| <a id="property-nonce"></a> `nonce` | `public` | `string` | - |
| <a id="property-payee"></a> `payee` | `public` | `string` | - |
| <a id="property-position"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `` `0x${string}` ``\> | The position at issue the option the payment answers states in `extra.legalContextPosition`, as the seller issued it (read-status rule 4): a finalized block height and that block's hash, `0x` and 64 hex digits in lower case. `reference` takes it from that option alone; absent where it states none. `polkadotStatus` searches from the block after it, and reads with no position where it is absent. |
| <a id="property-signer"></a> `signer` | `public` | `` `0x${string}` `` | - |

***

### PolkadotRuntime

A runtime the profile's call is built for: the network, and the runtime `polkadotRuntime` read there, its `specName`,
`specVersion` and `codeHash` as the reader's `runtime` named them. Only `polkadotRuntime` makes one, holding what it
read of the runtime's metadata; `build`, `encodeProfileCall` and `decodeProfileCall` take no other.

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-codehash"></a> `codeHash` | `readonly` | `` `0x${string}` `` |
| <a id="property-network-2"></a> `network` | `readonly` | [`PolkadotNetwork`](#polkadotnetwork) |
| <a id="property-specname"></a> `specName` | `readonly` | `string` |
| <a id="property-specversion"></a> `specVersion` | `readonly` | `number` |

***

### PolkadotUnsigned

The call the payer's signer wraps in an extrinsic, and how that extrinsic completes the payment.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-request"></a> `request` | `object` |
| `request.call` | `Uint8Array`\<`ArrayBuffer`\> |
| `request.kind` | `"substrate-call"` |
| `request.network` | [`PolkadotNetwork`](#polkadotnetwork) |

#### Methods

##### complete()

> **complete**(`extrinsic`): [`Refusal`](index.md#refusal) \| [`PolkadotPaymentPayload`](index.md#polkadotpaymentpayload)

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `extrinsic` | `Uint8Array` |

###### Returns

[`Refusal`](index.md#refusal) \| [`PolkadotPaymentPayload`](index.md#polkadotpaymentpayload)

***

### ProfileCall

The profile's call. `B` is what its bytes are backed by: `decodeProfileCall` gives `ProfileCall<ArrayBuffer>`, each
byte field in its own fresh `ArrayBuffer`, and `encodeProfileCall` takes any backing.

#### Type Parameters

| Type Parameter | Default type |
| ------ | ------ |
| `B` *extends* `ArrayBufferLike` | `ArrayBufferLike` |

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-amount"></a> `amount` | `bigint` |
| <a id="property-assetid"></a> `assetId` | `number` |
| <a id="property-dest"></a> `dest` | `Uint8Array`\<`B`\> |
| <a id="property-remark"></a> `remark` | `Uint8Array`\<`B`\> |

## Type Aliases

### PolkadotEra

> **PolkadotEra** = \{ `period`: `number`; `phase`: `number`; \} \| `"immortal"`

A signed extrinsic's era: mortal, with its period and phase, or immortal.

***

### PolkadotLanded

> **PolkadotLanded** = [`PolkadotRef`](#polkadotref) & `object`

The reference with what the caller adds: H, and the timepoint a settler named, a hint.

#### Type Declaration

| Name | Type |
| ------ | ------ |
| `h` | [`AtrHash`](index.md#atrhash) |
| `transaction?` | `string` |

***

### PolkadotMark

> **PolkadotMark** = `"head"` \| `"finalized"`

***

### PolkadotNetwork

> **PolkadotNetwork** = `"polkadot:68d56f15f85d3136970ec16946040bc1"` \| `"polkadot:67f9723393ef76214df0118c34bbbd3d"`

***

### PolkadotQuery

> **PolkadotQuery** = [`StatusQuery`](index.md#statusquery)\<[`PolkadotLanded`](#polkadotlanded), `bigint`, [`PolkadotMark`](#polkadotmark), [`PolkadotCursor`](#polkadotcursor)\>

What `polkadotStatus` takes beside the reference and the reader: the profile `read-status`'s query.

***

### PolkadotState

> **PolkadotState** = [`Hex`](evm.md#hex) \| `bigint` \| \{ `after`: [`Hex`](evm.md#hex) \| `bigint`; \}

The state a runtime is read in: a block, by its hash or its height, names the runtime that executed it, read in the
state of the block's parent, the state a block is executed in; `{ after: block }` names the runtime that executes the
blocks after it, read in the state of that block itself, which holds a runtime upgrade the block enacted.

***

### PolkadotStatus

> **PolkadotStatus** = [`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`PolkadotMark`](#polkadotmark), [`PolkadotCursor`](#polkadotcursor)\>

The answer of `polkadotStatus`, as the profile `read-status` gives it. Its marks are `head` and `finalized`, in that
order, and its position the block height. A transaction is named by its timepoint, `<block hash>-<index>`. A
`settled` answer states `presented`: `yes` where the landed extrinsic's signed body, its signature apart, is the
presented one's, `no` where it is not. Each transfer of what moved is named by the timepoint and its place: the
event's index among the extrinsic's events, or, for a transfer call of zero, which emits no event, `call` and the
index of each call on the path from the extrinsic's own call down to it (`call 0` for the profile's own). Its
`signer` is the extrinsic's signer, and its `authority` the wrapper it acted through for the payer, `proxy.proxy` or
`multisig.as_multi_threshold_1`, absent where it signed as the payer. A `pending` answer that holds the head at which the chain's validation of the presented
extrinsic answered valid keeps it in its search position, `validated`, for the next call.

## Variables

### exactPolkadotRemark

> `const` **exactPolkadotRemark**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`PaymentRequired`](x402.md#paymentrequired); `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`c`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`PolkadotUnsigned`](#polkadotunsigned)\>; `claims`: `true`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"x402/exact/polkadot/lcp-assets-remark"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| [`X402Read`](aptos.md#x402read); `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`PolkadotRef`](#polkadotref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`PolkadotStatus`](#polkadotstatus)\>; `tie`: (`accepts`, `request`) => \[`"x402"`, \{ `accepts`: readonly [`PaymentRequirements`](x402.md#paymentrequirements)[]; `request`: [`RequestCommitment`](x402.md#requestcommitment) \| [`ToolCallCommitment`](x402.md#toolcallcommitment); \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`PaymentRequirements`](x402.md#paymentrequirements); \}\>

`x402/exact/polkadot/lcp-assets-remark`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's
facilitator submits the extrinsic the payer signed and names where it landed; `status` reads it by the signer's
account nonce, the timepoint the facilitator named being a hint.

***

### LCP\_ASSETS\_REMARK

> `const` **LCP\_ASSETS\_REMARK**: `"lcp-assets-remark"` = `"lcp-assets-remark"`

The profile's `assetTransferMethod`.

***

### POLKADOT\_BOUNDS

> `const` **POLKADOT\_BOUNDS**: `Readonly`\<\{ `call`: `141`; `extrinsic`: `4096`; `remark`: `77`; `searchBlocks`: `64`; \}\>

The pairing's bounds, each lcp's own with its reason. `extrinsic`: lcp's bound on the bytes of the presented
extrinsic, length prefix included, which the profile's extrinsic fits many times over. `remark`: the 77 ASCII bytes
`lcp:sha256:` and H. `call`: the longest profile call, both compacts in their widest form, a `u32` asset id and a
`u128` amount. `searchBlocks`: lcp's resource bound, the blocks one call of `polkadotStatus` reads of its search, so
that each call's reads are bounded; the next call takes the search's position. The search reads every item whatever
its size: an item's preamble is decoded by the metadata of the runtime that executed its block, in time linear in its
bytes, and so is its call. An act of the payer's holding the remark whose call it does not decode, holding a call it
does not read, and whose events name no transfer to the payee, is named among the items the search could not decode,
since a transfer of zero in its call would name the payee and emits no event. The era's longest life is the chain's
own `System.BlockHashCount`, read from the runtime's metadata.

## Functions

### decodeProfileCall()

> **decodeProfileCall**(`call`, `runtime`): [`Refusal`](index.md#refusal) \| [`ProfileCall`](#profilecall)\<`ArrayBuffer`\>

The profile's call, exactly, for `runtime`: by the pallet and call indices its metadata names, with canonical
compacts and no trailing byte. Its bytes are copies of `call`'s. A call that is not is `polkadot/call-not-profile`,
and a runtime `polkadotRuntime` did not make `polkadot/wrong-reader`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `call` | `Uint8Array` |
| `runtime` | [`PolkadotRuntime`](#polkadotruntime) |

#### Returns

[`Refusal`](index.md#refusal) \| [`ProfileCall`](#profilecall)\<`ArrayBuffer`\>

***

### encodeProfileCall()

> **encodeProfileCall**(`c`, `runtime`): `Uint8Array`\<`ArrayBuffer`\>

`batch_all([transfer_keep_alive(assetId, Id(dest), amount), remark_with_event(remark)])` for `runtime`, by the pallet
and call indices its metadata names for `Utility.batch_all`, `Assets.transfer_keep_alive` and
`System.remark_with_event`, the inverse of `decodeProfileCall`. Throws TypeError on a runtime `polkadotRuntime` did not
make, and on a call that `decodeProfileCall` never gives: `assetId` must be an integer from 0 to 2^32 − 1, `dest` 32
bytes, `amount` a bigint from 0 to 2^128 − 1, and `remark` 77 bytes.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `c` | [`ProfileCall`](#profilecall) |
| `runtime` | [`PolkadotRuntime`](#polkadotruntime) |

#### Returns

`Uint8Array`\<`ArrayBuffer`\>

***

### extrinsicHash()

> **extrinsicHash**(`xt`): `` `0x${string}` ``

BLAKE2b-256 of the extrinsic's bytes, its length prefix included. Throws TypeError when `xt` is not a
`Uint8Array`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `xt` | `Uint8Array` |

#### Returns

`` `0x${string}` ``

***

### polkadotRecover()

> **polkadotRecover**(`input`, `reader`): `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

The hash from the landed extrinsic alone, for anyone holding its timepoint. It reads the block's raw extrinsics, then
the chain's record of the extrinsic at the index, and ties the two before anything else: the raw bytes' BLAKE2b-256
must be the record's hash. A block or a record the reader does not have is `polkadot/not-found`, and a block whose
extrinsics hold no entry at the index is `polkadot/not-located`. Extrinsics that are not an array, an entry that is
not a hex string, a record that is not an extrinsic's, or raw bytes whose hash is not the record's are
`polkadot/unreadable`. The bytes so tied, whatever their size, must be a signed v4 extrinsic or a version 5 general
transaction under their length prefix (`polkadot/extrinsic-malformed`, `polkadot/not-signed-v4`), decoded whole by the
metadata of the runtime that executed the block (the reader's `runtime` and `metadata`), its call ending where it
ends: a read of either that rejects, an answer out of its shape, metadata that does not parse or names another
runtime, or bytes that do not decode whole by it, are `polkadot/unreadable`; a runtime or metadata the reader does
not hold is `polkadot/not-found`; metadata of a version lcp does not decode, or no decoding of the item's format, its
extension version or the runtime's call type, `polkadot/runtime-unsupported`. Its call, read by that metadata's
calls through every `proxy.proxy` and `multisig.as_multi_threshold_1` wrapper it holds, must end with the profile call
by that metadata's indices, the call the last wrapper holds or the extrinsic's own call, exactly
(`polkadot/call-not-profile`), whose remark is the hash's LCP string with lowercase hex. The record read is then
chosen as `polkadotStatus` chooses it, and a named block that the finalized chain does not hold, with no copy of the
extrinsic at that index of the canonical block at its height, is `polkadot/not-located`. That record must show the
extrinsic dispatched with the `Remarked` event for the remark, whatever it moved: one that does not is
`polkadot/no-remark` once the finalized chain holds its block, and `polkadot/not-final` while the block is above the
finalized height, since that block can be replaced. The input's `tx` is the timepoint, and its `option` the option
the payment answers, an object, of which the read needs no member. An input whose `tx` is not a `<block hash>-<index>`
timepoint, or whose option is not an object, is `polkadot/wrong-reader`, with nothing read. At most six calls.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `input` | [`RecoverInput`](index.md#recoverinput)\<[`PolkadotNetwork`](#polkadotnetwork), [`PaymentRequirements`](x402.md#paymentrequirements) \| [`MppChallenge`](mpp.md#mppchallenge)\> |
| `reader` | [`PolkadotReader`](#polkadotreader) |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

***

### polkadotRuntime()

> **polkadotRuntime**(`reader`, `block`): `Promise`\<[`Refusal`](index.md#refusal) \| [`PolkadotRuntime`](#polkadotruntime)\>

The runtime that executes the blocks after `block`, a block hash or a height, read through `reader` in that block's
own state (`{ after: block }`), for building the profile's call (`build`, `encodeProfileCall`): its version, and its
metadata, parsed and held to the runtime's own `System.Version`. A payer builds for the runtime the chain runs by
naming the latest block it knows, whose state holds the runtime that executes the next block, an upgrade that block
enacted included; a call built across a later runtime upgrade that changes the profile's calls is refused by a
facilitator's `/verify`, which decodes it with the network's metadata (the profile's rule 5). A reader or block that
is not one is `polkadot/wrong-reader`; a read that rejects, an answer
out of its shape, or metadata that does not parse or names another runtime, `polkadot/unreadable`; a block the
endpoint does not hold, `polkadot/not-found`; metadata of a version lcp does not decode, or one that does not name
the profile's calls (`Utility.batch_all`, `Assets.transfer_keep_alive` and `System.remark_with_event`) with the
arguments the profile's rule 3 encodes, `polkadot/runtime-unsupported`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `reader` | [`PolkadotReader`](#polkadotreader) |
| `block` | `bigint` \| `` `0x${string}` `` |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| [`PolkadotRuntime`](#polkadotruntime)\>

***

### polkadotStatus()

> **polkadotStatus**(`ref`, `reader`, `query`): `Promise`\<[`PolkadotStatus`](#polkadotstatus)\>

Answers the read of the act the query asks about as the profile `read-status` gives it, by the pairing's profile,
rule 8: the payment is read by the signer's account nonce, never by the extrinsic's hash. The read takes the
finalized height, the latest head, and the account's nonce at each; then reads the timepoint a settler named, the
hint, and the instrument's extrinsic an earlier call's search found (the search position's `instrument`), the one
item a search position carries that the read reads again; then searches every block after the position at issue the
reference states up to the latest head, at most `POLKADOT_BOUNDS.searchBlocks` blocks a call, each kept as it is
read, each height resolved to the hash of the block the endpoint holds there once (the reader's `blockHash`) and that
block read by it, decoding each signed v4 and v5 general item whole, whatever its size, by the metadata of the
runtime that executed its block (the reader's `runtime` and `metadata`, the runtime its parent's state holds): every
explicit type before the call skipped by its type, then the call by the runtime's call type, which must end where the
item ends before any value of it is read, and the signer, era and nonce read only from the extensions and the address
whose identifier and shape the metadata gives (`CheckMortality`, `CheckNonce`, a v4 item's `MultiAddress::Id`, a v5
item's `VerifyMultiSignature`); a v4 item whose first address byte is `MultiAddress::Id`'s and names another account,
holding no remark of H, is passed by that address before any metadata is read, and so is a v4 item whose address is
another variant. The signer's extrinsic at the signed nonce is the instrument's, and every extrinsic whose bytes hold
the remark of H is read for the search for H. An item whose preamble the read does not decode, which could be the
signer's, is named among the items the search could not decode, and the search reads on past it, its position
carrying it (read-status rule 19). An extrinsic meets the profile's success where it dispatched (`success`) with
`Remarked` for the remark, and it is the payer's act where the payer signed it or a `Remarked` for the remark names
the payer as its sender, whoever signed it; on the act `payment` it names the payee's account where a transfer it
made reaches `payTo`'s 32-byte account, a transfer of zero being read from its call. The call begins where the item's
extensions end and must end where the extrinsic ends; its pallet and call indices and argument shapes are the
metadata's, by name; a destination or a `proxy.proxy`'s `real` other than `MultiAddress::Id` leaves the call unread,
since the runtime's address lookup is not in its metadata. An act of the payer's whose call it does not decode,
holding a call it does not read, and whose events name no transfer to the payee, is named among the items the search
could not decode, and so is any item that does not decode whole by its runtime's metadata, whose signer, or, for the
signer's own, whose nonce, that metadata gives no single slot of the expected shape for, or that a runtime executed
whose metadata is of a version lcp does not decode. The reference's signer, era and nonce, read from the presented
bytes with no metadata, are held to the chain's own decoding of those bytes: a landed copy of the presented
extrinsic, its signed body the presented one's, as the runtime that executed its block decodes it whole; and, where
an answer needs the reference, where the search met the signer's item at the signed nonce or the lapse is asked, the
presented extrinsic as the runtime after the finalized block decodes it whole (the reader's `runtime` and `metadata`
of `{ after }` that block). A decoding that names another signer, era or nonce is unreadable `unparseable`; while
none names all three as the reference does, which a decoding that names none of them, a presented extrinsic that does
not decode whole, and a read of that runtime that fails leave so, no item is the instrument's consumer by the
reference's nonce, so none is answered as the transaction that consumed it, and the lapse is not answered. The
search, read whole, proves no absence (the profile's rule 8): an act of the payer can land through an XCM alias with
no extrinsic whose bytes hold the remark, so where the read would answer any `failed`, `before-position` among them,
it answers `pending`, `absence-unproven`; so it fixes no end, and at every call reads on to the latest head, and it
holds the position at issue to the chain by no hash, proving nothing from it. A position at issue above the finalized
height the endpoint serves is a range it has not reached: the read makes no search from it, and answers `pending`,
`search-incomplete`, with range left and the search position given as it was given, an act a lookup found standing.
Where the reference states no position, the read makes no search but the one a search position given resumes, the
account nonce, the validation and the hint being its reads, read whole, and where it would state an absence that no
read of state proves it answers `pending`, `absence-unproven` (read-status rule 18). The head the read reaches is the
latest the endpoint serves, to which the search reads, which a `failed` answer states as `through`. The era's last
block is proven only by the chain's validation of the presented extrinsic answering valid,
at the head it names (the search position's `validated`), and is no later than `System.BlockHashCount` + 1 blocks
after its birth, that of the runtime after the finalized block; the lapse is the finalized height past it with the
account nonce not past the signed one and the reference confirmed. A ref, a reader or a query that is not one, a ref
whose position is not a block height and its hash as `reference` writes them among them, is unreadable `unparseable`,
with nothing read; a reader for another network `chain-mismatch`; a read that rejects `transport`, and an answer out
of the endpoint's documented shape `unparseable`. A lookup before the search, of the hint or of the position's
`instrument`, that fails so ends the read at the position the call began from, the search not made: it is unreadable
by its reason unless what was read answers the act found, `settled` or `below-mark`; so does a read of the position's
`instrument` that does not locate it, an extrinsic the search found at or below the finalized height, which the
endpoint shows it does not hold, `history-gap`, and so does a search position past the block after the latest head
the endpoint serves, `history-gap`. A hint the endpoint does not locate is passed over, and one that names the
position's `instrument` is read as that. In the search, a read that ends it, one the endpoint rejects, one out of its
documented shape, or a block, or the record of an item of a block it served, or the runtime of such a block or its
metadata, that the endpoint answers it does not hold, `history-gap`, metadata that does not parse or whose own
`System.Version` is not the runtime the reader named, `unparseable`, and so a record of an item of a block at or
below the finalized height that is of another item, or that the finalized chain at its height does not hold, the
block being one the chain never gives up, keeps what was read and holds the search at that block, which the next call
reads again, and, where the block is at or below the finalized height, at the items of it read before that read,
which the next call passes over; it is unreadable by its reason only where that is not past the position the search
started from and what was read does not answer the act found, `settled` or `below-mark`. A record of another item
above the finalized height, as a reorganisation of the head between the read of the block and that of the record
answers, holds the search at that item with no reason, the search not read whole, and the search reads on: the
position, never above the finalized height's next, has a later call read the block again, and once the finalized
height reaches it, a record of another item there ends the search, `history-gap`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`PolkadotLanded`](#polkadotlanded) |
| `reader` | [`PolkadotReader`](#polkadotreader) |
| `query` | [`PolkadotQuery`](#polkadotquery) |

#### Returns

`Promise`\<[`PolkadotStatus`](#polkadotstatus)\>

***

### splitSigned()

> **splitSigned**(`xt`): [`Refusal`](index.md#refusal) \| \{ `end`: `number`; `signer`: `Uint8Array`\<`ArrayBuffer`\>; \}

The preamble of a signed v4 extrinsic: the length prefix, `0x84`, `MultiAddress::Id` and a `MultiSignature`. Gives
the signer, a copy, and the index after the signature; the extension bytes that follow are not decoded.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `xt` | `Uint8Array` |

#### Returns

[`Refusal`](index.md#refusal) \| \{ `end`: `number`; `signer`: `Uint8Array`\<`ArrayBuffer`\>; \}

***

### ss58Decode()

> **ss58Decode**(`address`): `Uint8Array`\<`ArrayBuffer`\> \| [`Refusal`](index.md#refusal)

A simple-format SS58 address: one prefix byte 0–63, a 32-byte account, and a two-byte checksum.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `address` | `string` |

#### Returns

`Uint8Array`\<`ArrayBuffer`\> \| [`Refusal`](index.md#refusal)

## References

### AtIssue

Re-exports [AtIssue](index.md#atissue)

***

### Broadcaster

Re-exports [Broadcaster](index.md#broadcaster)

***

### PolkadotPayload

Re-exports [PolkadotPayload](index.md#polkadotpayload)

***

### PolkadotPaymentPayload

Re-exports [PolkadotPaymentPayload](index.md#polkadotpaymentpayload)

***

### X402Payment

Re-exports [X402Payment](index.md#x402payment)

***

### X402Read

Re-exports [X402Read](aptos.md#x402read)
