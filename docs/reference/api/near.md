---
title: "@integraledger/lcp/near"
description: "NEAR: the pairing `x402/exact/near`. The payer signs a NEP-366 delegate action for one NEP-141 `ft_transfer` whose `memo` argument is the ATR hash's LCP string; a facilitator's relayer submits it."
---

# @integraledger/lcp/near

NEAR: the pairing `x402/exact/near`. The payer signs a NEP-366 delegate action for one NEP-141 `ft_transfer` whose
`memo` argument is the ATR hash's LCP string; a facilitator's relayer submits it.

The read finds the payer's act by the payer's access key, through a bounded reader, and searches every access key of
the payer's account for H.

## Interfaces

### NearChoice

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-accepted"></a> `accepted` | [`PaymentRequirements`](x402.md#paymentrequirements) | - |
| <a id="property-accesskeynonce"></a> `accessKeyNonce` | `bigint` | `view_access_key`'s nonce for the key. |
| <a id="property-finalheight"></a> `finalHeight` | `bigint` | `block` at finality "final": its height. |
| <a id="property-payer"></a> `payer` | `string` | The payer's account: a NEAR account id, as nearcore reads a delegate action's sender, or `x402/option-malformed`. |
| <a id="property-publickey"></a> `publicKey` | `string` | The access key, read as nearcore's `PublicKey::from_str` reads it: the key type before the first `:`, `ed25519` or `secp256k1` in ASCII letters of either case, or no key type, which is Ed25519; then the base58 of exactly that type's key size, 32 bytes or 64. Any other text is `x402/option-malformed`. |
| <a id="property-required"></a> `required` | [`PaymentRequired`](x402.md#paymentrequired) | - |

***

### NearCursor

The search's position, which a `pending` answer returns and the next call takes as `query.search`. `height` is the
block height through which the search read every change of the payer's account's keys, never above the final
height, and the next call reads on from the block after it. `read`, where the search stopped inside that next block,
is the number of its changes it read, in the order the read takes a block's changes (by key, then by nonce, then by
transaction), which the next call passes over, so that a block holding more changes than a node serves reads in one
call is read across calls. `consumed` is the change that carried the key's nonce to or past the signed one, its
height at or below the final height and the transaction that carried it, which the next call reads again by its
hash, since the range it resumes from no longer lists it, so that a search resumed across calls answers as one read
whole in one call, a node that no longer gives it ending the read where the call began, `history-gap`; absent where
no call read it. `undecoded` holds the transactions the search could not decode, by
their hashes, which `decide` writes (the profile `read-status`, rule 19), so that each later call names them again.

#### Extends

- [`CarriesUndecoded`](index.md#carriesundecoded)

#### Properties

| Property | Modifier | Type | Inherited from |
| ------ | ------ | ------ | ------ |
| <a id="property-consumed"></a> `consumed?` | `readonly` | `object` | - |
| `consumed.height` | `readonly` | `bigint` | - |
| `consumed.transaction` | `readonly` | `object` | - |
| `consumed.transaction.hash` | `readonly` | `string` | - |
| `consumed.transaction.signer` | `readonly` | `string` | - |
| <a id="property-height"></a> `height` | `readonly` | `bigint` | - |
| <a id="property-read"></a> `read?` | `readonly` | `number` | - |
| <a id="property-undecoded"></a> `undecoded?` | `readonly` | readonly `string`[] | [`CarriesUndecoded`](index.md#carriesundecoded).[`undecoded`](index.md#property-undecoded) |

***

### NearFunctionCall

A function call of a delegate action: its method, its base64 arguments, its gas, and its deposit in yoctoNEAR.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-argsbase64"></a> `argsBase64` | `string` |
| <a id="property-deposit"></a> `deposit` | `bigint` |
| <a id="property-gas"></a> `gas` | `bigint` |
| <a id="property-methodname"></a> `methodName` | `string` |

***

### NearKeyChange

One change of an access key, as the RPC's `changes` answers it for `all_access_key_changes`
(https://docs.near.org/api-reference/post-changes, read 2026-11-16): the height of the block it is in; the key,
written as the RPC writes one; the key's nonce after it, or, for a gas key's nonce change (`gas_key_nonce_update`,
which nearcore stores under the account's access-key prefix), the nonce of the index it changed, or null where it
deleted the key (`access_key_deletion`);
`receipt`, the id of the receipt the change's `cause` names where it names one (`receipt_processing`, its
`receipt_hash`), as it does for a delegate action's nonce, which the receipt the relayer's transaction made changes;
and, where the reader can name them, the transaction that carried it and that transaction's signer: the one a
`transaction_processing` cause names by its `tx_hash`, with the account whose key it is, and for a receipt, the one
`EXPERIMENTAL_receipt_to_tx` reads it back to (https://docs.near.org/api-reference/post-experimental_receipt_to_tx,
nearcore 2.12.0 and later), its `transaction_hash` and `sender_account_id`. A transaction named for a receipt must list
that receipt among its outcome's receipts (the profile `x402-exact-near-memo`, rule 8).

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-height-1"></a> `height` | `readonly` | `bigint` |
| <a id="property-nonce"></a> `nonce` | `readonly` | `bigint` \| `null` |
| <a id="property-publickey-1"></a> `publicKey` | `readonly` | `string` |
| <a id="property-receipt"></a> `receipt?` | `readonly` | `string` |
| <a id="property-transaction"></a> `transaction?` | `readonly` | `object` |
| `transaction.hash` | `readonly` | `string` |
| `transaction.signer` | `readonly` | `string` |

***

### NearOutcome

A transaction as nearcore's `EXPERIMENTAL_tx_status` answers it (NEAR RPC, `RpcTransactionResponse`,
https://docs.near.org/api-reference/post-experimental_tx_status, read 2026-12-10).

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-delegate"></a> `delegate` | \{ `actions`: readonly ([`NearFunctionCall`](#nearfunctioncall) \| `null`)[]; `maxBlockHeight`: `bigint`; `nonce`: `bigint`; `publicKey`: `string`; `receiverId`: `string`; `senderId`: `string`; \} \| `null` | The delegate action among the transaction's actions, as the RPC writes a `Delegate` action's `delegate_action` (NEP-366), or a `DelegateV2` action's (nearcore 2.13.0), whose `nonce` names an access key's nonce or a gas key's nonce of one index, given here as that nonce: its `sender_id`, `public_key`, `nonce`, `max_block_height` and `receiver_id`, and its actions in order, each a `FunctionCall` or null for an action of any other kind. The sender and the receiver are NEAR account ids, and the key is written as the RPC writes one. Null: the transaction carries no delegate action. A transaction carries one at most: nearcore refuses an action list that holds two (`DelegateActionMustBeOnlyOne`). |
| <a id="property-receipts"></a> `receipts` | readonly [`NearReceipt`](#nearreceipt)[] | Each receipt of `receipts_outcome`, in the RPC's order: its `id`, its `executor_id`, a NEAR account id, its outcome (`SuccessValue` or `SuccessReceiptId` as `success`, `Failure` as `failure`, `Unknown` as `pending`), and the height of the block it executed in, which the reader reads from the outcome's `block_hash`, absent while it has not executed; and, where its outcome gives one, `value`, the `SuccessValue` the receipt returned, base64 as the RPC writes it, which the read reads only as an amount, so that a reader may leave out one too long to be one, or `next`, the receipt id a `SuccessReceiptId` names, whose outcome is this receipt's result. With them, where the reader gives them, what the RPC answers of the receipt itself, by which the read follows an `ft_transfer_call` that is not its receipt's last action (`NearReceipt`). |
| <a id="property-status"></a> `status` | `string` | `final_execution_status`: `FINAL` once the transaction and all its receipts are in final blocks. |
| <a id="property-transaction-1"></a> `transaction` | \{ `actions`: readonly ([`NearFunctionCall`](#nearfunctioncall) \| `null`)[]; `nonce`: `bigint`; `publicKey`: `string`; `receiverId`: `string`; `signerId`: `string`; \} \| `null` | The signed transaction, as the RPC writes `transaction`: its signer (`signer_id`), the public key it is signed with (`public_key`), written as the RPC writes one, its nonce, its receiver (`receiver_id`), and its actions in order, each a `FunctionCall` or null for an action of any other kind, a `Delegate` among them. The signer and the receiver are NEAR account ids. Null where the RPC's transaction is not a signed transaction. |

***

### NearReader

Bounded, read-only calls against one network's RPC (https://docs.near.org/api/rpc/introduction, read 2026-11-16).
Every failure rejects, for example with `ReaderError` from `@integraledger/lcp/evm`: a `ReaderError` reads by its
kind (`too-large` as `too-large`, `malformed` as `unparseable`), any other rejection as `transport`.

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-network"></a> `network` | `readonly` | [`NearNetwork`](#nearnetwork) |

#### Methods

##### accessKeyNonce()

> **accessKeyNonce**(`account`, `publicKey`, `finality`): `Promise`\<\{ `blockHeight`: `bigint`; `nonce`: `bigint` \| `null`; \}\>

`query` `view_access_key` at the finality asked, "final" or "optimistic" (the latest head), for the account and the
key, written as the RPC writes one: the key's nonce, or null where the account holds no such key, and the
`block_height` of the block whose state the answer reads, which the RPC gives in both answers.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `account` | `string` |
| `publicKey` | `string` |
| `finality` | [`NearMark`](#nearmark) |

###### Returns

`Promise`\<\{ `blockHeight`: `bigint`; `nonce`: `bigint` \| `null`; \}\>

##### accountKeyChanges()

> **accountKeyChanges**(`account`, `from`, `to`): `Promise`\<[`NearKeyChanges`](#nearkeychanges)\>

`changes` `all_access_key_changes` for every key of the account, block by block from `from` to `to`, each change
as `NearKeyChange` states it: the receipt its cause names, and the transaction that carried it where the reader can
name it.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `account` | `string` |
| `from` | `bigint` |
| `to` | `bigint` |

###### Returns

`Promise`\<[`NearKeyChanges`](#nearkeychanges)\>

##### earliestHeight()

> **earliestHeight**(): `Promise`\<`bigint` \| `null`\>

`status`'s `sync_info.earliest_block_height`: the lowest height whose block the node holds, from which it serves
history; null where the node names none, as nearcore's `StatusSyncInfo` admits (`Option<BlockHeight>`). The read
asks it only where the reference states no position, to start the search's listing there.

###### Returns

`Promise`\<`bigint` \| `null`\>

##### finalHeight()

> **finalHeight**(): `Promise`\<`bigint`\>

`block` at finality "final": its header's height.

###### Returns

`Promise`\<`bigint`\>

##### txStatus()

> **txStatus**(`txHash`, `sender?`): `Promise`\<[`NearOutcome`](#nearoutcome) \| `null`\>

`EXPERIMENTAL_tx_status` with `wait_until` "NONE", for the transaction's hash and its signer's account where the
read knows it (the RPC's `sender_account_id`); null: unknown. The RPC refuses a hash named without its signer,
so a reader resolves the signer itself, as a seller's reader can from the accounts that relayed its payments (the
profile `x402-exact-near-memo`, rule 9). The chain sizes the RPC's answer by what the transaction's payer bought,
some 300 MB at most, so a reader bounds what it keeps and not what it reads: what `NearOutcome` names of each
receipt, read as the answer arrives.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `txHash` | `string` |
| `sender?` | `string` |

###### Returns

`Promise`\<[`NearOutcome`](#nearoutcome) \| `null`\>

***

### NearReceipt

A receipt of a transaction's outcome, as `NearOutcome.receipts` states it. Beside its outcome, where the reader gives
them: `receiptIds`, the outcome's `receipt_ids`, the receipts it made, in the order it made them (nearcore lists a
receipt's new action receipts in the order its actions made them, and its result is its last action's); and, from
the RPC's `receipts`, the receipt with its `receipt_id` (`EXPERIMENTAL_tx_status` lists each receipt whose outcome
it gives, with its actions), `actions`, each a `FunctionCall` or null for an action of any other kind, `inputDataIds`,
its `input_data_ids`, the data it waits on, and `outputDataReceivers`, its `output_data_receivers`, each `data_id` and
`receiver_id`, the account its result is sent to as that data. The read needs them only for an `ft_transfer_call`
that is not its receipt's last action: without them it names such an act as an item it could not decode. Of a
receipt's actions it reads the methods, and the `sender_id` and the `amount` of an `ft_on_transfer`'s arguments, so a
reader may give those two alone, and no arguments of any other call.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-actions"></a> `actions?` | readonly ([`NearFunctionCall`](#nearfunctioncall) \| `null`)[] |
| <a id="property-executor"></a> `executor` | `string` |
| <a id="property-height-2"></a> `height?` | `bigint` |
| <a id="property-id"></a> `id` | `string` |
| <a id="property-inputdataids"></a> `inputDataIds?` | readonly `string`[] |
| <a id="property-next"></a> `next?` | `string` |
| <a id="property-outcome"></a> `outcome` | `"pending"` \| `"success"` \| `"failure"` |
| <a id="property-outputdatareceivers"></a> `outputDataReceivers?` | readonly `object`[] |
| <a id="property-receiptids"></a> `receiptIds?` | readonly `string`[] |
| <a id="property-value"></a> `value?` | `string` |

***

### NearRef

The read keys `reference` returns, JSON-serialisable save the number of `position`, a bigint: the option's payee
(`payTo`), the key of the read's two party tests; the network; the delegate action the payer signed, whole, its
signature apart: its sender (`payer`), its receiver (`asset`), its key, `nonce` and `maxBlockHeight` as decimal
strings, and its one function call, an `ft_transfer` whose arguments are held by their SHA-256 (`argsDigest`, `0x`
and lowercase hex) with its `gas` and `deposit` as decimal strings; `h`, the hash its memo carries; and the position
at issue the option states, where it states one, from which the search reads. `transaction` is a hint where a settler
names one: it shortens the search and proves nothing.

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-argsdigest"></a> `argsDigest` | `public` | `` `0x${string}` `` | - |
| <a id="property-asset"></a> `asset` | `public` | `string` | - |
| <a id="property-deposit-1"></a> `deposit` | `public` | `string` | - |
| <a id="property-gas-1"></a> `gas` | `public` | `string` | - |
| <a id="property-h"></a> `h` | `public` | `` `0x${string}` `` | - |
| <a id="property-maxblockheight"></a> `maxBlockHeight` | `public` | `string` | - |
| <a id="property-network-1"></a> `network` | `public` | [`NearNetwork`](#nearnetwork) | - |
| <a id="property-nonce-1"></a> `nonce` | `public` | `string` | - |
| <a id="property-payee"></a> `payee` | `public` | `string` | - |
| <a id="property-payer-1"></a> `payer` | `public` | `string` | - |
| <a id="property-position"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `string`\> | The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): the height of a block and that block's hash in base58. `reference` takes it from that option alone, and `status` reads from it and from nowhere else; absent where the option states none, which `status` reads with no position. No answer of `status` rests on the hash, to which it does not hold the ledger. |
| <a id="property-publickey-2"></a> `publicKey` | `public` | `string` | - |
| <a id="property-transaction-2"></a> `transaction?` | `public` | `string` | - |

***

### NearUnsigned

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-request"></a> `request` | `object` | What the key signs. `delegateAction` is the borsh of the NEP-366 `DelegateAction`; `hash` is the SHA-256 of the NEP-461 prefix, `NEP461_DELEGATE` as a little-endian u32, followed by those bytes. `nearRequest` reads them. |
| `request.delegateAction` | `Uint8Array`\<`ArrayBuffer`\> | - |
| `request.hash` | `Uint8Array`\<`ArrayBuffer`\> | - |
| `request.kind` | `"near-delegate"` | - |

#### Methods

##### complete()

> **complete**(`signature`): [`Refusal`](index.md#refusal) \| [`NearPayment`](index.md#nearpayment)

Takes the key type (0 Ed25519, 1 secp256k1) and its 64- or 65-byte signature. An Ed25519 signature whose last byte
is 0x20 or more is `x402/signature-malformed`: nearcore reads none, and a valid signature never has one.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `signature` | \{ `bytes`: `Uint8Array`; `keyType`: `0` \| `1`; \} |
| `signature.bytes` | `Uint8Array` |
| `signature.keyType` | `0` \| `1` |

###### Returns

[`Refusal`](index.md#refusal) \| [`NearPayment`](index.md#nearpayment)

## Type Aliases

### Answer

> **Answer** = [`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`NearMark`](#nearmark), [`NearCursor`](#nearcursor)\>

***

### NearKeyChanges

> **NearKeyChanges** = \{ `changes`: readonly [`NearKeyChange`](#nearkeychange)[]; `through`: `bigint`; \} \| \{ `history`: `"missing"`; \}

A range read of access-key changes: every change in the blocks from `from` to `through`, the last height the reader
read, at most the range's end, a height NEAR produced no block at holding none; or `history: "missing"` where the
node holds no block at the range's start (the RPC's `GARBAGE_COLLECTED_BLOCK` or `UNKNOWN_BLOCK` for a height it
should hold). The RPC answers `UNKNOWN_BLOCK` for a height NEAR skipped, for one whose block it pruned and for one it
has not reached, under HTTP 422 where it is below its own head: a height is skipped only where the next block's
header states a `prev_height` below it, and a range ends before any other. The read takes a block's changes in an
order of its own, whatever order the reader gives them in.

***

### NearMark

> **NearMark** = `"optimistic"` \| `"final"`

The marks of a NEAR read, lowest first: optimistic (the latest head) and `FINAL`, the final mark.

***

### NearNetwork

> **NearNetwork** = `"near:mainnet"` \| `"near:testnet"`

x402's NEAR network identifiers.

***

### NearQuery

> **NearQuery** = [`StatusQuery`](index.md#statusquery)\<[`NearRef`](#nearref), `bigint`, [`NearMark`](#nearmark), [`NearCursor`](#nearcursor)\>

What `status` takes beside the reference and the reader, as the profile `read-status` states it: positions are block
heights, and the search position a `NearCursor`.

***

### NearStatus

> **NearStatus** = [`Answer`](#answer)

The answer of `status`, as the profile `read-status` gives it, positions being block heights and the search position
a `NearCursor`. A `settled` answer states `presented`: `yes` where the delegate action it settled on is, member by
member, the one the reference was built from, `no` where a member differs, `unshown` where the read could not read
the delegate. Each transfer it names in `moved` is named by the transaction and, as `place`, the id of the receipt
the token contract executed for it and the index of its call among the act's actions, `<receipt>:<index>`.

## Variables

### exactNear

> `const` **exactNear**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`PaymentRequired`](x402.md#paymentrequired); `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`c`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`NearUnsigned`](#nearunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"x402/exact/near"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| [`X402Read`](aptos.md#x402read); `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`NearRef`](#nearref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`Answer`](#answer)\>; `tie`: (`accepts`, `request`) => \[`"x402"`, \{ `accepts`: readonly [`PaymentRequirements`](x402.md#paymentrequirements)[]; `request`: [`RequestCommitment`](x402.md#requestcommitment) \| [`ToolCallCommitment`](x402.md#toolcallcommitment); \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`PaymentRequirements`](x402.md#paymentrequirements); \}\>

`x402/exact/near`. The payee broadcasts (`broadcaster` answers `"payee"`): a relayer of the seller's facilitator
submits the delegate action the payer signed; `status` finds it by the payer's access key and searches every key of
the payer's account for H.

***

### FT\_TRANSFER\_GAS

> `const` **FT\_TRANSFER\_GAS**: `30000000000000n` = `30_000_000_000_000n`

***

### MAX\_FT\_TRANSFER\_ARGS\_BYTES

> `const` **MAX\_FT\_TRANSFER\_ARGS\_BYTES**: `4096` = `4096`

The longest `ft_transfer` arguments lcp reads in a payment presented to it, in bytes: lcp's own resource bound.
NEP-141 sets no size for a memo; the bound holds the arguments lcp's client writes, a NEAR account id, a 128-bit
amount and an LCP string, many times over, and bounds the JSON `bound`, `reference`, `nearCarrier` and `nearRequest`
parse. `status` and `recover` read the arguments of a transaction on the chain up to the protocol's own bound instead.

***

### MAX\_SIGNED\_DELEGATE\_BASE64

> `const` **MAX\_SIGNED\_DELEGATE\_BASE64**: `8192` = `8192`

The longest `signedDelegateAction` lcp decodes, in base64 characters: lcp's own resource bound. x402's NEAR scheme
sets no size for it; it bounds the text `bound`, `reference` and `nearCarrier` decode before anything is read, and
holds a delegate whose one `ft_transfer` carries arguments of `MAX_FT_TRANSFER_ARGS_BYTES`.

***

### NEP461\_DELEGATE

> `const` **NEP461\_DELEGATE**: `1073742190` = `1073742190`

The NEP-461 prefix for a delegate action: (1 << 30) + 366.

## Functions

### ftTransferArgs()

> **ftTransferArgs**(`payTo`, `amount`, `h`): `Uint8Array`\<`ArrayBuffer`\> \| [`Refusal`](index.md#refusal)

`ft_transfer`'s arguments: `receiver_id`, `amount` and `memo`, in that order, as `JSON.stringify` writes them. A
`payTo` that is not a NEAR account id, or an `amount` that is not the canonical decimal string of a positive integer
below 2^128, is `near/option-malformed`, as the option filter answers an option carrying it, since the token contract
reads `receiver_id` as an `AccountId` and `amount` as a `U128` and refuses anything else; then a value that is not a
32-byte hash is `x402/payload-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `payTo` | `string` |
| `amount` | `string` |
| `h` | `` `0x${string}` `` |

#### Returns

`Uint8Array`\<`ArrayBuffer`\> \| [`Refusal`](index.md#refusal)

***

### nearCarrier()

> **nearCarrier**(`signedDelegateAction`): [`Refusal`](index.md#refusal) \| \{ `asset`: `string`; `h`: `` `0x${string}` ``; `maxBlockHeight`: `bigint`; `nonce`: `bigint`; `payer`: `string`; `publicKey`: `string`; \}

Reads a base64 `SignedDelegateAction` whose one action is a `FunctionCall` of `ft_transfer` with a JSON object of
arguments whose `receiver_id` is a NEAR account id and whose `memo` is an LCP string. The bytes are read in the order
nearcore reads them: the sender and the receiver, where one that is not UTF-8, or not a NEAR account id, is
`near/sda-malformed`, then the count of actions, where a count other than one is `near/actions`, then the action's
variant index, where any index other than `FunctionCall`'s is `near/not-ft-transfer`, the bytes after it unread.
Otherwise the bytes must be exactly the borsh encoding of what is read, every string in it UTF-8, the key and the
signature each Ed25519 or secp256k1, and an Ed25519 signature's last byte below 0x20, as nearcore reads one, or they
are `near/sda-malformed`. The arguments are strict UTF-8 JSON text whose leading byte-order mark is kept as a
character, so arguments that begin with one are `near/args-malformed`. So are arguments the token contract refuses:
it reads them as near-sdk does, with serde's derived reader over `receiver_id: AccountId`, `amount: U128` and
`memo: Option<String>`. Those are arguments whose object names `receiver_id`, `amount` or `memo` more than once, each
key read with its escapes decoded, or has a key that decodes to a lone surrogate, or whose `receiver_id` is not a NEAR
account id, or whose `amount` is not a string of an optional `+` and one or more ASCII digits below 2^128, leading
zeros allowed (Rust's `u128::from_str`). Any other key is ignored, however often it repeats. Then a `memo` that is not
a string is `near/memo-missing`, and one that is not an LCP string `near/memo-not-lcp`. The amount is not compared
with the option's. A NEAR account id is 2 to 64 characters, each a lowercase ASCII letter, a digit, `-`, `_` or `.`,
where a separator (`-`, `_` or `.`) is never first, never last, and never follows another (near-account-id's
`AccountId`). borsh reads the bytes from the sender on, the action count and variant included. Without it, a value
that is not a string, is too long or is not base64 gets the code it gets with borsh, as those checks need no peer,
and any other value is `near/peer-missing`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `signedDelegateAction` | `string` |

#### Returns

[`Refusal`](index.md#refusal) \| \{ `asset`: `string`; `h`: `` `0x${string}` ``; `maxBlockHeight`: `bigint`; `nonce`: `bigint`; `payer`: `string`; `publicKey`: `string`; \}

***

### nearRecover()

> **nearRecover**(`input`, `reader`): `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

Recovers the hash from a transaction, from the act `status` reads it as holding, by the same rule: the transaction's
delegate action, a `Delegate` or a `DelegateV2`, where it holds one, and otherwise the transaction itself; the act
carries the hash in the `memo` of a NEP-141 transfer among its calls, an `ft_transfer` or an `ft_transfer_call`,
whatever other actions it holds, and its arguments are read up to the protocol's own bound on a function call's,
4,194,304 bytes, as `status` reads them. The input is `{network, tx, option}`: the network, the transaction's hash,
and the option the payment answers, an object, of which the read needs no member; the transaction is read by its hash
alone, its signer unknown. An act none of whose calls is a NEP-141 transfer is `near/not-ft-transfer`; one whose
NEP-141 transfers carry more than one hash, `near/ambiguous`; one the reader does not know is `near/not-found`. A
failed read, an outcome that is not well formed, or an act whose arguments are not base64 in its canonical form (RFC
4648 §3.5) is `near/unreadable`. An input that is not one, a reader for another network, a `tx` that is not a
non-empty string, or an option that is not an object, is `near/wrong-reader`, with nothing read. The arguments are
read as the token contract reads them: arguments not UTF-8 JSON, not an object, or that the contract refuses are
`near/args-malformed`; then a `memo` that is not a string is `near/memo-missing`, and one that is not an LCP string
`near/memo-not-lcp`. Where no transfer carries a hash, the answer is the first transfer's, in the act's order. The
hash is recovered whatever the transfer's outcome.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `input` | [`RecoverInput`](index.md#recoverinput)\<[`NearNetwork`](#nearnetwork), [`PaymentRequirements`](x402.md#paymentrequirements) \| [`MppChallenge`](mpp.md#mppchallenge)\> |
| `reader` | [`NearReader`](#nearreader) |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

***

### nearRequest()

> **nearRequest**(`delegateAction`): `Promise`\<[`Refusal`](index.md#refusal) \| \{ `amount`: `string`; `asset`: `string`; `deposit`: `bigint`; `gas`: `bigint`; `h`: `` `0x${string}` ``; `hash`: `Uint8Array`\<`ArrayBuffer`\>; `maxBlockHeight`: `bigint`; `nonce`: `bigint`; `payer`: `string`; `payTo`: `string`; `publicKey`: `string`; \}\>

Reads the delegate action a `near-delegate` request carries, its borsh bytes, as `nearCarrier` reads the delegate
action of a signed one, with its codes, and gives `hash`, the SHA-256 of the NEP-461 prefix followed by those bytes,
which is the request's `hash` when the bytes are its `delegateAction`. It gives every member the bytes hold: the
sender (`payer`) and its access key, the token contract (`asset`, the receiver), the one function call's gas and
attached deposit in yoctoNEAR, the nonce, `maxBlockHeight`, the last block height at which the action can run, and
the `ft_transfer` arguments' `receiver_id` (`payTo`), `amount` and the hash in `memo`. A delegate action holds one
action, an `ft_transfer`, or it is refused, so nothing else runs under the signature. A value that is not a
`Uint8Array` is `near/sda-malformed`, and bytes longer than those of the longest signed delegate action lcp decodes
are `near/sda-too-large`; without borsh, bytes within the bound are `near/peer-missing`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `delegateAction` | `Uint8Array` |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| \{ `amount`: `string`; `asset`: `string`; `deposit`: `bigint`; `gas`: `bigint`; `h`: `` `0x${string}` ``; `hash`: `Uint8Array`\<`ArrayBuffer`\>; `maxBlockHeight`: `bigint`; `nonce`: `bigint`; `payer`: `string`; `payTo`: `string`; `publicKey`: `string`; \}\>

***

### nearStatus()

> **nearStatus**(`ref`, `reader`, `query`): `Promise`\<[`Answer`](#answer)\>

Answers `status` as the profile `read-status` gives it, from what the read observed. The read starts from the
position at issue the reference states (`ref.position`), which `reference` takes from the option the payment answers,
as the seller issued it, and from nowhere else: the query gives none, and an `after` a caller writes into it is not
read (read-status rule 4). The read holds the single-use value, the payer's access key's nonce, read at `final` and
at the latest head; and reads:
- the search for H: the changes of every access key of the payer's account, each read through the transaction that
  carried it, from the search position an earlier answer returned where the caller gives one at or past the position
  at issue, and otherwise from the block after the position at issue (where the reference states none, the earliest
  block the node holds, as its status states it, `NearReader.earliestHeight`, a listing of every block since, its
  cost a read of each), up to the latest head the reader serves, a block's changes taken by key, then by nonce, then
  by transaction, whatever order the reader gives them in;
- among them, the access-key search's find: where the nonce is read at or past the signed one, the first change of
  the reference's key that carried it to or past the signed one, at or below the block it was read so at, and the
  transaction that carried it. Where an earlier answer's position carries that change, its transaction is read again
  by its hash, before the search, since the range resumed from no longer lists it; one the node no longer gives ends
  the read where the call began, `history-gap`, the search not made, the search position given still carrying it;
- the transaction the reference names as a hint, read before the search with no signer named, which the reader
  resolves; it proves nothing and stops no search.
The act a transaction holds is its delegate action, where it holds one, and otherwise the transaction itself: its
signer is the delegate's sender or the transaction's signer, its key and nonce theirs, and its calls the delegate's
actions or the transaction's own, all run by the one receipt the act's receiver executes. It carries H where one of
its calls is a NEP-141 `ft_transfer` or `ft_transfer_call`, this pairing's kind, or else a NEP-245 `mt_transfer` or
`mt_transfer_call`, another kind, whose memo is H's LCP string, read as the token contract reads the arguments,
whatever else the act holds. Its signer is compared with the reference's payer and the option's payee; the account it
names is the `receiver_id` of one of its transfers of its kind, the payee's where one is; it consumed the single-use
value where it carried the key's nonce to or past the signed one; it succeeded where it ran, a delegate where the
payer's account ran it, and the receipt its receiver executed for its calls succeeded, and failed where either
failed; and one whose receipt, or whose `ft_transfer_call`'s chain, has not run is kept below the final mark. Its
mark is `final` where the RPC's `final_execution_status` is `FINAL` and its change is at or below the final height,
`optimistic` otherwise. What it moved is each NEP-141 transfer of its calls the token contract ran: the token, the
amount and the `receiver_id`, named by the transaction and, as `place`, the id of the receipt that ran it and the
call's index among the act's actions, `<receipt>:<index>`. An `ft_transfer` moved the amount its arguments name; an
`ft_transfer_call` the amount its chain resolved with, which NEP-141's `ft_resolve_transfer` returns as what the
sender spent once it refunded what the receiver did not use, `partial`: read from the receipt's result where the call
is its receipt's last action, and otherwise from the result of the callback its own chain made, found through the
receipts the token's receipt made and the data the call's `ft_on_transfer` sends it (`NearReceipt`); where that
resolution failed, which refunds nothing, the amount its arguments name. An act whose chain resolved with a value that
is no such amount, or whose chain the receipts the reader gives do not hold, is named as one the search could not
decode. A transaction it is given as another act under the same H is matched by its
hash, or, given by its reference, by the act's signer, key and nonce; its arguments are read up to the protocol's own
bound on a function call's, 4,194,304 bytes. A change is named by the transaction the reader names for it, which,
where the change's cause is a receipt the reader names, must list that receipt among its outcome's receipts, or a
node that does not show it holds what the read asked ends the search, `history-gap`; or, where the reader names none,
by a transaction the read read whose outcome lists that receipt. A change it cannot name this way holds the search
at that change, `history-gap`, and the search reads on past it; a transaction whose
arguments are not base64 is named as one the search could not decode, and the search reads on past it (one the
caller gave is named `given`); a find above the final mark other than the access-key search's holds the search at
its change. A read of the search's that rejects, that answers out of the reader's form, whose range the node holds no
history for, or that asks a transaction the node does not know (`history-gap`), ends the search at the change it
read for, or where the search began for its range, from which the next call reads it again, and what was read
stands; a search position given above the latest head the node serves, which shows the node behind what an earlier
read read, ends it where it began, `history-gap`, the search reading nothing; where the position the answer gives is
where the search began, the answer is `unreadable` by the reason of the lower of that read and a change the reader
cannot name, unless what was read decides it: the act found, `settled` or `pending`, `below-mark`. A position at
issue above the final height the node serves is a range it has not reached: no read of the search is made, the change
a search position carries among them, and the answer is `pending`, `search-incomplete`, with range left, with the
search position given where one was, an act the hint names standing. Where the reference states no position, an
absence the read would state is `pending`, `absence-unproven`, and a node that names no earliest block, or answers
that it does not hold the one it names, shows no history from it, the listing not read. Every other `pending` answer
gives a search position (`NearCursor`), save where the search read no block: the place the search read to, the
latest head where it read to it, never past a change that held it and never above the final height, inside a block by
the count of its changes read, carrying the access-key search's find where it read it at or below the final height,
and the transactions it could not decode; it has range left only where the search did not read to the latest head.
The value is read at the final mark and at the latest head: consumed where the nonce is at or past the signed one;
lapsed where it is below the signed one at a block past `max_block_height`; a key that is absent at either read
leaves the value unread, since the value may have been taken before the key went: where it finds no act, such a read
with a position at issue answers `pending`, `search-incomplete`, never `not-found`, with no range left once its
search is read to the latest head, and with no position an absence it would state is `absence-unproven`. No run has
yet shown the search across the account's keys whole, so a search read to the latest head proves no absence, and
every `failed`, `before-position` among them, answers `pending`, `absence-unproven`; a `failed` answer would state as
`through` the latest head the node serves.
A `settled` answer states `presented`: `yes` where the delegate is, member by member, the one the reference holds,
`no` otherwise. A read before the search that rejects is unreadable by its reason, `transport`, or a `ReaderError`'s
`too-large` or `unparseable`; one that answers outside the reader's documented form, `unparseable`; and so is a read
of the search's that ends it where it began, as above, a change outside the range asked among its answers out of
form, and a range the node holds no history for `history-gap`. A reader for another network than the reference's,
`chain-mismatch`; a reference, reader or query that is not one, a search position that is not a `NearCursor` and a
reference whose position is not a block height below 2^64 as a bigint and a block hash in base58 among them,
`unparseable`, with nothing read.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`NearRef`](#nearref) |
| `reader` | [`NearReader`](#nearreader) |
| `query` | [`NearQuery`](#nearquery) |

#### Returns

`Promise`\<[`Answer`](#answer)\>

## References

### AtIssue

Re-exports [AtIssue](index.md#atissue)

***

### Broadcaster

Re-exports [Broadcaster](index.md#broadcaster)

***

### NearPayment

Re-exports [NearPayment](index.md#nearpayment)

***

### X402Payment

Re-exports [X402Payment](index.md#x402payment)

***

### X402Read

Re-exports [X402Read](aptos.md#x402read)
