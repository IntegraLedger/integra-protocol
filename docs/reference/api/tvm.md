---
title: "@integraledger/lcp/tvm"
description: "TON: the pairing `x402/exact/tvm`. The ATR hash rides in the scheme's `extra.forwardPayload` as a TEP-74 text comment holding its LCP string."
---

# @integraledger/lcp/tvm

TON: the pairing `x402/exact/tvm`. The ATR hash rides in the scheme's `extra.forwardPayload` as a TEP-74 text comment
holding its LCP string.

The payer's W5 wallet signs a request whose one Jetton transfer carries that payload; settlement is read from the W5
wallet's transaction with that request and the Jetton wallets' transactions it led to, through a bounded reader.

## Interfaces

### TonAccountState

An account's status and data hash, as TON Center v3 states them before or after a transaction.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-datahash"></a> `dataHash` | `string` \| `null` | The representation hash of the account's data, in the index's spelling; null where the account holds none. |
| <a id="property-status"></a> `status` | [`TonAccountStatus`](#tonaccountstatus) | - |

***

### TonCell

A TON cell, as `@ton/core`'s `Cell` gives one: its data bits, its references and its representation hash. The entry
point's public types name this shape rather than the optional peer's class, and a `Cell` is one.

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-bits"></a> `bits` | `readonly` | `object` |
| `bits.length` | `readonly` | `number` |
| <a id="property-refs"></a> `refs` | `readonly` | readonly [`TonCell`](#toncell)[] |

#### Methods

##### hash()

> **hash**(`level?`): `Uint8Array`

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `level?` | `number` |

###### Returns

`Uint8Array`

***

### TonIndexed

The index's statement of the masterchain blocks it holds: every block from `first` through `last`, a finalized block.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-first"></a> `first` | `bigint` | - |
| <a id="property-last"></a> `last` | `bigint` | - |
| <a id="property-utime"></a> `utime` | `number` | `last`'s `gen_utime`. |

***

### TonLink

A transaction of the wallet's list by the two members its successor links it by: its hash and its logical time.

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-hash"></a> `hash` | `readonly` | `string` | - |
| <a id="property-lt"></a> `lt` | `readonly` | `string` | In decimal. |

***

### TonOutMsg

A transaction's out message: its hash, its body's opcode (null where it has none), and its body as a BoC.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-body"></a> `body?` | `Uint8Array`\<`ArrayBufferLike`\> \| `null` | The body as a bag of cells (`message_content.body`); absent or null where the index gives none. |
| <a id="property-hash-1"></a> `hash` | `string` | - |
| <a id="property-opcode"></a> `opcode` | `number` \| `null` | - |

***

### TonTx

A transaction as a TON Center v3 endpoint reports it. `inBody` is the inbound message body as a BoC
(`in_msg.message_content.body`), or null when the transaction has no inbound message (`in_msg` is null). TON Center
gives the body of every message it indexes, an empty cell's where the message carries none: its worker writes each
message's body in the database transaction that writes the message, and its API joins it to the message by the body's
hash (toncenter/ton-indexer at `609951b4`, `ton-index-worker/ton-index-postgres/src/InsertManagerPostgres.cpp`,
`collect_and_prepare_batch_rows` and `commit_prepared_batch`; `ton-index-go/index/crud/crud_transactions.go:232`). The members
after `outMsgs` are the ones the expiry read takes, from `/api/v3/transactions`. A listed transaction without
`mcSeqno`, `lt` or `prev` is out of the reader's form, and one without `before` or `after` shows that the index holds
no state for it: either ends the search there (`unparseable`, `history-gap`), as does an extension's action without
`inSource`.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-aborted"></a> `aborted` | `boolean` | - |
| <a id="property-account"></a> `account` | `string` | - |
| <a id="property-after"></a> `after?` | [`TonAccountState`](#tonaccountstate) | The account's state after it: its status TON Center v3's `end_status`, its data hash `account_state_after`'s `data_hash`; absent as `before` is. |
| <a id="property-before"></a> `before?` | [`TonAccountState`](#tonaccountstate) | The account's state before it: its status TON Center v3's `orig_status`, its data hash `account_state_before`'s `data_hash`. A transaction whose account did not exist before it, the account's deploy, carries it with the status `nonexist`, its `orig_status`, though `account_state_before` then states no `account_status`. Absent where the index holds no state for it: TON Center fills `account_state_before` and `account_state_after` from the account states it holds, and gives only their hash where it holds none. |
| <a id="property-finality"></a> `finality` | `0` \| `1` \| `2` | TON Center v3's `FinalityState`: 0 pending, 1 confirmed, 2 finalized. A pending transaction is one TON Center's emulator predicts for a message not yet in a block, which no block holds: the read takes none as a transaction of the ledger, so a message taken only by a pending one is not yet taken, and a request found only so has not run. The wallet's list holds none, and a listed one is out of the reader's form. |
| <a id="property-hash-2"></a> `hash` | `string` | - |
| <a id="property-inbody"></a> `inBody` | `Uint8Array`\<`ArrayBufferLike`\> \| `null` | - |
| <a id="property-inmsghash"></a> `inMsgHash?` | `string` | The inbound message's hash as the index names it (`in_msg.hash`), in its spelling: hex or base64. Each transaction `byInMessage` answers carries the hash asked, which commits to the message's destination and body; elsewhere it may be absent. |
| <a id="property-insource"></a> `inSource?` | `string` \| `null` | The inbound message's source, raw (`in_msg.source`); null for an external message. |
| <a id="property-lt-1"></a> `lt?` | `string` | Its logical time, in decimal (`lt`). |
| <a id="property-mcseqno"></a> `mcSeqno?` | `bigint` \| `null` | The masterchain block that holds it (`mc_block_seqno`); null while none does. |
| <a id="property-outmsgs"></a> `outMsgs` | readonly [`TonOutMsg`](#tonoutmsg)[] | - |
| <a id="property-prev"></a> `prev?` | \{ `hash`: `string`; `lt`: `string`; \} \| `null` | Its predecessor on the account (`prev_trans_hash`, `prev_trans_lt`); null for the account's first. |

***

### TonWalletState

A wallet's state as the index holds it (`walletStates`): status, code hash, sequence number, last transaction.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-codehash"></a> `codeHash` | `` `0x${string}` `` \| `null` | The representation hash of the account's code, `0x` and 64 hex digits; null where it holds none. |
| <a id="property-last-1"></a> `last` | \{ `hash`: `string`; `lt`: `string`; \} \| `null` | The account's last transaction; null where it has none. |
| <a id="property-seqno"></a> `seqno` | `number` \| `null` | The wallet's sequence number; null where the account holds no data. |
| <a id="property-status-1"></a> `status` | [`TonAccountStatus`](#tonaccountstatus) | - |

***

### TvmChoice

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-accepted"></a> `accepted` | [`PaymentRequirements`](x402.md#paymentrequirements) | - |
| <a id="property-attachnanotons"></a> `attachNanotons` | `bigint` | The value attached to the outgoing message, above `forwardTonAmount`. |
| <a id="property-jettonwallet"></a> `jettonWallet` | `string` | The payer's Jetton wallet for `asset`, raw (`get_wallet_address` on the master), on a workchain as `wallet` is. |
| <a id="property-now"></a> `now` | `number` | Seconds since the epoch. |
| <a id="property-required"></a> `required` | [`PaymentRequired`](x402.md#paymentrequired) | - |
| <a id="property-seqno-1"></a> `seqno` | `number` | - |
| <a id="property-stateinit"></a> `stateInit?` | `string` \| [`TonCell`](#toncell) | The wallet's state init, for a wallet not yet deployed: a cell, or a base64 BoC of one root cell. It must be exactly one `StateInit`, as TON reads a message's state init: no bit or reference after its fields, at most 1,024 cells read, and at most two Merkle proofs or updates nested in it. It must be one TON deploys a wallet from at the configuration of the option's network: no libraries dictionary (global version 15), a fixed prefix length of at most ConfigParam 43's `max_acc_fixed_prefix_length`, 8 (global version 10), and a representation hash that is `wallet`'s 256-bit address, except the first fixed-prefix-length bits, which may differ, since TON deploys an account only from a state init whose hash is its address (`check_in_msg_state_hash`). Else `x402/option-malformed`. The settlement message carries it as its `init` exactly as given. |
| <a id="property-wallet"></a> `wallet` | `string` | The payer's W5 wallet, raw, on a workchain TON's configuration holds (-1 or 0; else `x402/option-malformed`). |
| <a id="property-walletid"></a> `walletId` | `number` | `get_subwallet_id`. |

***

### TvmReader

Bounded, read-only calls against one network's TON Center v3 endpoint. Every failure rejects, for example with
`ReaderError` from `@integraledger/lcp/evm`: one of kind `too-large` reads as `too-large`, one of kind `malformed` as
`unparseable`, and any other rejection as `transport`.

#### Properties

| Property | Modifier | Type |
| ------ | ------ | ------ |
| <a id="property-network"></a> `network` | `readonly` | `` `tvm:${number}` `` |

#### Methods

##### byHash()

> **byHash**(`txHash`): `Promise`\<[`TonTx`](#tontx) \| `null`\>

GET /api/v3/transactions?hash=…: the transaction with this hash; one with another hash is out of the reader's form.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `txHash` | `string` |

###### Returns

`Promise`\<[`TonTx`](#tontx) \| `null`\>

##### byInBody()

> **byInBody**(`bodyHash`): `Promise`\<readonly [`TonTx`](#tontx)[]\>

GET /api/v3/transactionsByMessage?body_hash=…&direction=in: the transactions that took a message with this body,
each with `before` and `after` as `transactions` gives them, which TON Center's answer holds, and with its `inBody`,
which TON Center gives for every message it indexes (`TonTx`). An answer listing a transaction whose `inBody` is
absent, or has another representation hash, is out of the reader's form.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `bodyHash` | `` `0x${string}` `` |

###### Returns

`Promise`\<readonly [`TonTx`](#tontx)[]\>

##### byInMessage()

> **byInMessage**(`msgHash`): `Promise`\<readonly [`TonTx`](#tontx)[]\>

GET /api/v3/transactionsByMessage?msg_hash=…&direction=in: the transactions that took the message with this hash,
each with `inMsgHash`, its inbound message's hash (`in_msg.hash`). An answer listing a transaction whose `inMsgHash`
is absent, or names another message, is out of the reader's form.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `msgHash` | `string` |

###### Returns

`Promise`\<readonly [`TonTx`](#tontx)[]\>

##### headUtime()

> **headUtime**(): `Promise`\<`number`\>

GET /api/v3/masterchainInfo: the latest masterchain block's gen_utime, the latest head the endpoint serves.

###### Returns

`Promise`\<`number`\>

##### indexed()

> **indexed**(): `Promise`\<[`TonIndexed`](#tonindexed) \| `null`\>

The index's own statement of the masterchain blocks through which it holds every block, from the same index that
answers the other calls, or null where it states none. `masterchainInfo`'s `last` is no such statement: it can be
ahead of an earlier block the index has not finished writing.

###### Returns

`Promise`\<[`TonIndexed`](#tonindexed) \| `null`\>

##### jettonMaster()

> **jettonMaster**(`jettonWallet`): `Promise`\<`string`\>

`runGetMethod` `get_wallet_data` on a Jetton wallet: its master, raw.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `jettonWallet` | `string` |

###### Returns

`Promise`\<`string`\>

##### jettonWallet()

> **jettonWallet**(`master`, `owner`): `Promise`\<`string`\>

`runGetMethod` `get_wallet_address` on a Jetton master for an owner: the owner's Jetton wallet, raw.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `master` | `string` |
| `owner` | `string` |

###### Returns

`Promise`\<`string`\>

##### transactions()

> **transactions**(`account`, `from`, `limit`): `Promise`\<readonly [`TonTx`](#tontx)[]\>

GET /api/v3/transactions?account=…&end_lt=…&sort=desc&limit=…: the account's transactions from `from` back, newest
first, at most `limit`, each with the members the expiry read takes. The first is `from` itself, and each after it
the predecessor the one before it names: an answer that starts or goes on at another transaction of the account
shows the index does not hold the one named (`history-gap`), and a transaction of another account, or above the one
asked, is out of the reader's form.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `account` | `string` |
| `from` | \{ `hash`: `string`; `lt`: `string`; \} |
| `from.hash` | `string` |
| `from.lt` | `string` |
| `limit` | `number` |

###### Returns

`Promise`\<readonly [`TonTx`](#tontx)[]\>

##### walletState()

> **walletState**(`account`): `Promise`\<[`TonWalletState`](#tonwalletstate)\>

GET /api/v3/walletStates?address=…: the wallet's state as the index holds it.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `account` | `string` |

###### Returns

`Promise`\<[`TonWalletState`](#tonwalletstate)\>

***

### TvmRef

The read keys a payment's settlement is read by, the members of the payment presented, the payee, the `payTo` of the
option the payment answers, for both party tests and no search key, and the position at issue that option states,
where it states one. It names no asset.

#### Properties

| Property | Modifier | Type | Description |
| ------ | ------ | ------ | ------ |
| <a id="property-codehash-1"></a> `codeHash?` | `public` | `` `0x${string}` `` | The representation hash of the code in the state init the payment carries; absent where it carries none. |
| <a id="property-h"></a> `h` | `public` | `` `0x${string}` `` | H, which the request's Jetton transfer carries: the search for H looks for it in every run of the wallet. |
| <a id="property-jettonwallet-1"></a> `jettonWallet` | `public` | `string` | The payer's Jetton wallet, raw: the address TON sends the W5 request's one message to. |
| <a id="property-network-1"></a> `network` | `public` | `` `tvm:${number}` `` | - |
| <a id="property-payee"></a> `payee` | `public` | `string` | - |
| <a id="property-position"></a> `position?` | `readonly` | [`AtIssue`](index.md#atissue)\<`bigint`, `string`\> | The position at issue the option the payment answers states in `extra.legalContextPosition`, as the seller issued it (read-status rule 4): a masterchain block's sequence number and that block's `root_hash`, the base64 of its 32 bytes as TON Center v3 writes it, to which no read holds the index. `reference` takes it from that option alone; absent where it states none. `tvmStatus` reads the wallet's list back to the first transaction at or before its number, and reads with no position where it is absent. |
| <a id="property-requestbodyhash"></a> `requestBodyHash` | `public` | `` `0x${string}` `` | The representation hash of the signed W5 request: the whole body of the message to the payer's wallet, its signature and any bit or reference after `has_other_actions` 0, which W5 does not read, included. |
| <a id="property-seqno-2"></a> `seqno` | `public` | `number` | The sequence number the request was signed against: the single-use value. |
| <a id="property-signedhash"></a> `signedHash` | `public` | `` `0x${string}` `` | The representation hash of the W5 request with its signature removed, its last 512 bits: the hash the wallet's key signs. It holds the members of the payment presented, the request the payer signed, whole, its signature apart. |
| <a id="property-transferbodyhash"></a> `transferBodyHash` | `public` | `` `0x${string}` `` | The representation hash of the Jetton transfer body the W5 request sends. |
| <a id="property-validuntil"></a> `validUntil` | `public` | `number` | - |
| <a id="property-wallet-1"></a> `wallet` | `public` | `string` | The payer's W5 wallet, raw: the address TON sends the settlement message to. |

***

### TvmSearch

The search position of the expiry read, from which the next read resumes: `top`, the newest finalized transaction of
the wallet the search had listed, so that no transaction it names is one a reorganisation can drop; `next`, where the list below `top` is not read to its end, the transaction it reads
next, at or below which nothing is read yet; `until`, given only with `next`, the transaction at which the part from
`next` ends, that transaction and every one below it having been read; and `again`, the transactions at or below
`top`, newest first, that the next read reads again by their links. The next read first reads each of `again`, then
reads on from `next` to `until`, or to the list's end where `until` is absent, then lists the wallet's transactions
above `top`, which landed since; without `next`, every transaction from `top` down was read, so a call reads only
`again` and what landed above `top`. `again` holds each transaction the list read whose reading can still change, or
on which the answer rests: a run whose Jetton transfer is in flight, or whose deliveries are not all finalized, the
run at the signed number, and a transaction that changed the account's status. A read of one of them that fails, or that finds
its run still in flight, ends the call at this position, however far the list moved on, since every call given it
makes that read again (read-status rule 19). `undecoded` holds the items the search could not
decode, by their hashes, which `decide` writes (read-status rule 19): the search reads on past each, and the next call
names it again without reading it again.

#### Extends

- [`CarriesUndecoded`](index.md#carriesundecoded)

#### Properties

| Property | Modifier | Type | Inherited from |
| ------ | ------ | ------ | ------ |
| <a id="property-again"></a> `again?` | `readonly` | readonly [`TonLink`](#tonlink)[] | - |
| <a id="property-next"></a> `next?` | `readonly` | [`TonLink`](#tonlink) | - |
| <a id="property-top"></a> `top` | `readonly` | [`TonLink`](#tonlink) | - |
| <a id="property-undecoded"></a> `undecoded?` | `readonly` | readonly `string`[] | [`CarriesUndecoded`](index.md#carriesundecoded).[`undecoded`](index.md#property-undecoded) |
| <a id="property-until"></a> `until?` | `readonly` | [`TonLink`](#tonlink) | - |

***

### TvmUnsigned

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-request"></a> `request` | `object` | What the wallet key signs. `signedBoc` is the W5 request, its signature not in it, as a base64 bag of cells of one root; `hash` is that root cell's 32-byte representation hash. `tvmRequest` reads them. |
| `request.hash` | `Uint8Array`\<`ArrayBuffer`\> | - |
| `request.kind` | `"ton-w5"` | - |
| `request.signedBoc` | `string` | - |

#### Methods

##### complete()

> **complete**(`signature`): [`Refusal`](index.md#refusal) \| [`TvmPayment`](index.md#tvmpayment)

Takes the 64-byte Ed25519 signature.

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `signature` | `Uint8Array` |

###### Returns

[`Refusal`](index.md#refusal) \| [`TvmPayment`](index.md#tvmpayment)

## Type Aliases

### TonAccountStatus

> **TonAccountStatus** = `"active"` \| `"uninit"` \| `"nonexist"` \| `"frozen"`

An account's status as TON Center v3 states it.

***

### TvmMark

> **TvmMark** = `"confirmed"` \| `"finalized"`

***

### TvmNetwork

> **TvmNetwork** = `` `tvm:${number}` ``

tvm:<global_id>: tvm:-239 mainnet, tvm:-3 testnet.

***

### TvmStatus

> **TvmStatus** = [`StatusAnswer`](index.md#statusanswer)\<`bigint`, [`TvmMark`](#tvmmark), [`TvmSearch`](#tvmsearch)\>

The answer of `tvmStatus`, as the profile `read-status` gives it: each transfer of what moved named by the W5
transaction and, as its `place`, the hash of the Jetton `transfer` message that made it. Its marks are
`confirmed` and `finalized`, TON Center v3's finality states 1 and 2, in that order; a position is a masterchain
block's sequence number, and the search position a `TvmSearch`.

## Variables

### exactTvm

> `const` **exactTvm**: `Readonly`\<\{ `advertise`: (`doc`, `h`, `link`, `offer`, `agreementUrl?`) => [`Refusal`](index.md#refusal) \| [`PaymentRequired`](x402.md#paymentrequired); `bound`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `broadcaster`: (`presented`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`Broadcaster`](index.md#broadcaster)\>; `build`: (`c`, `h`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`TvmUnsigned`](#tvmunsigned)\>; `claims`: `boolean`; `data`: [`PairingData`](index.md#pairingdata); `id`: `"x402/exact/tvm"`; `pattern`: [`LcpPattern`](x402.md#lcppattern); `read`: (`doc`) => [`Refusal`](index.md#refusal) \| [`X402Read`](aptos.md#x402read); `recover`: (`input`, `reader`) => `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>; `reference`: (`presented`, `option`) => `Promise`\<[`Refusal`](index.md#refusal) \| [`TvmRef`](#tvmref)\>; `status`: (`ref`, `reader`, `query`) => `Promise`\<[`TvmStatus`](#tvmstatus)\>; `tie`: (`accepts`, `request`) => \[`"x402"`, \{ `accepts`: readonly [`PaymentRequirements`](x402.md#paymentrequirements)[]; `request`: [`RequestCommitment`](x402.md#requestcommitment) \| [`ToolCallCommitment`](x402.md#toolcallcommitment); \}\]; `unplaced`: (`option`) => [`Refusal`](index.md#refusal) \| [`PaymentRequirements`](x402.md#paymentrequirements); \}\>

`x402/exact/tvm`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's facilitator sends the request
the payer's W5 wallet signed; `status` reads the wallet's transaction and the Jetton transfers it led to.

***

### MAX\_TVM\_ATTACHED\_ABOVE\_FORWARD

> `const` **MAX\_TVM\_ATTACHED\_ABOVE\_FORWARD**: `30000000n` = `30_000_000n`

The most nanotons `build` attaches above the option's forward TON amount: x402's TON facilitator (`@x402/tvm`)
refuses a request whose attached value is above `forwardTonAmount` plus this (`@x402/tvm` 2.30.0,
`src/exact/facilitator/scheme.ts:326-329`, `DEFAULT_JETTON_WALLET_MESSAGE_AMOUNT` in `src/constants.ts:14`).

***

### MAX\_TVM\_BOC\_BYTES

> `const` **MAX\_TVM\_BOC\_BYTES**: `8192` = `8192`

The largest bag of cells the pairing reads from a payment, an option or a signed request, in bytes: lcp's own
resource bound, far above the settlement message of one W5 request with a deploying state init (a few hundred bytes).
`status` and `recover` read the message bodies they take from the index to TON's own bound on a message instead, so
that every message TON carries is read.

***

### MAX\_TVM\_CELLS

> `const` **MAX\_TVM\_CELLS**: `512` = `512`

The most distinct cells a bag of cells `MAX_TVM_BOC_BYTES` names may hold: lcp's own resource bound, as above.

***

### MAX\_TVM\_DEPTH

> `const` **MAX\_TVM\_DEPTH**: `32` = `32`

The deepest a bag of cells `MAX_TVM_BOC_BYTES` names may be: lcp's own resource bound, as above.

***

### MAX\_TVM\_LISTED

> `const` **MAX\_TVM\_LISTED**: `256` = `256`

The most transactions of the payer's wallet one read lists: lcp's own bound on the work of one call. Past it the
search is held at the transaction the list reads next, from which the next call reads on.

***

### OP

> `const` **OP**: `object`

#### Type Declaration

| Name | Type | Default value |
| ------ | ------ | ------ |
| <a id="property-internalsigned"></a> `internalSigned` | `1936289396` | `0x73696e74` |
| <a id="property-internaltransfer"></a> `internalTransfer` | `395134233` | `0x178d4519` |
| <a id="property-jettontransfer"></a> `jettonTransfer` | `260734629` | `0x0f8a7ea5` |
| <a id="property-sendmsg"></a> `sendMsg` | `247711853` | `0x0ec3c86d` |

***

### TVM\_EXPIRY\_MARGIN

> `const` **TVM\_EXPIRY\_MARGIN**: `60` = `60`

The seconds a masterchain block's time must pass `validUntil` by before the read takes the request's validity as
passed at that block: a W5 transaction runs at its shard block's time, and a masterchain block references that shard
block only later, so the masterchain head can pass `validUntil` before an index holds a transaction that ran in time.

***

### W5R1\_CODE\_HASH

> `const` **W5R1\_CODE\_HASH**: `"0x20834b7b72b112147e1b2fb457b84e74d1a30f04f737d4f62a668e9552d2b72f"` = `"0x20834b7b72b112147e1b2fb457b84e74d1a30f04f737d4f62a668e9552d2b72f"`

W5R1's code hash, the one entry of the scheme's list of wallets (`scheme_exact_ton.md:166` at `x402-foundation/x402@88b66dd4`).

## Functions

### lcpComment()

> **lcpComment**(`h`): [`Refusal`](index.md#refusal) \| [`TonCell`](#toncell)

TEP-74's text comment: 32 zero bits, then the UTF-8 of the hash's LCP string. A value that is not a 32-byte hash is
`x402/payload-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `h` | `` `0x${string}` `` |

#### Returns

[`Refusal`](index.md#refusal) \| [`TonCell`](#toncell)

***

### tvmCarrier()

> **tvmCarrier**(`settlementBoc`, `network`): [`Refusal`](index.md#refusal) \| \{ `codeHash?`: `` `0x${string}` ``; `h`: `` `0x${string}` ``; `jettonWallet`: `string`; `payload`: [`TonCell`](#toncell); `requestBodyHash`: `` `0x${string}` ``; `seqno`: `number`; `signedHash`: `` `0x${string}` ``; `transferBodyHash`: `` `0x${string}` ``; `validUntil`: `number`; `wallet`: `string`; \}

Reads the signed request in a settlement BoC: an internal message whose body is a W5 `internal_signed` request with
exactly one `action_send_msg` behind an empty list, carrying a Jetton transfer whose forward payload is a reference
to a text comment holding an LCP string. The request is read as W5's `internal_signed` path reads it
(ton-blockchain/wallet-contract-v5 `contracts/wallet_v5.fc`, `recv_internal`, `process_signed_request` and
`process_actions`): at least 640 bits, its signature the body's last 512 bits, and the signed part the rest with all
its references, in which the wallet id, `valid_until`, seqno, the action list's `Maybe ^Cell` and
`has_other_actions` are read; W5 reads nothing after `has_other_actions` 0, and neither does this, so bits and
references there are carried, not read. A body W5 does not run as a signed request, or whose signed part ends before
those fields, is `tvm/not-w5-signed`, and an empty action list or `has_other_actions` 1 is `tvm/actions`. The
signature is not verified. The BoC's bytes are read as TON deserializes a bag of cells, and bytes TON
refuses are `tvm/boc-malformed`. `requestBodyHash` and `transferBodyHash` are the representation hashes TON gives,
for any cell TON reads, a pruned branch of any level mask included. Each message is read as TON's action phase sends
it, at the configuration lcp holds for `network`, as `bound` and `reference` read the payment of an option on that
network: a source of `addr_none` or an `addr_std` with no anycast (the outgoing message's the W5 wallet's own), a
destination TON sends to, a value and an `extra_flags` of at most 3 each in its shortest form, its state init
validated as TON validates it, a referenced body that is an ordinary cell with nothing after it, and at most two
nested Merkle proofs or updates; the W5 action's send mode is one TON sends with. The network is `tvm:-239` (mainnet)
or `tvm:-3` (testnet), and any other is `tvm/network-malformed`. The settlement message TON would not send is
`tvm/boc-malformed`, and the outgoing one `tvm/not-jetton-transfer`; a send mode other than 1 or 3, the two the
scheme admits, is `tvm/actions`. It also gives the request's sequence number, `signedHash`, the representation hash of
the request less its signature, which the wallet's key signs, and, where the message carries a state init, the
hash of its code. The
settlement message's source names the account that relays it, which the BoC cannot show: one naming another account
is read, and TON sends it when that account relays it. `wallet` and `jettonWallet` are the addresses TON sends to: an
`addr_var` of 256 bits names its `addr_std`. The network, the base64, the 8 KiB bound, the bag-of-cells layout and
its CRC32C need no peer: without @ton/core they give the codes they give with it, and a BoC that passes them is
`tvm/peer-missing`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `settlementBoc` | `string` |
| `network` | `` `tvm:${number}` `` |

#### Returns

[`Refusal`](index.md#refusal) \| \{ `codeHash?`: `` `0x${string}` ``; `h`: `` `0x${string}` ``; `jettonWallet`: `string`; `payload`: [`TonCell`](#toncell); `requestBodyHash`: `` `0x${string}` ``; `seqno`: `number`; `signedHash`: `` `0x${string}` ``; `transferBodyHash`: `` `0x${string}` ``; `validUntil`: `number`; `wallet`: `string`; \}

***

### tvmRecover()

> **tvmRecover**(`input`, `reader`): `Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

Recovers the hash from the payer Jetton wallet's transaction: the comment in its inbound Jetton transfer. A
transaction with no inbound message body, or whose body is not a Jetton `transfer`, is `tvm/not-jetton-transfer`. A
transaction whose hash is not the one asked, whatever its spelling (hex or base64), or a body that is not a bag of
cells with one root, is an answer out of the reader's documented form, `tvm/unreadable`. A
ref that names no `transaction` string is `tvm/wrong-reader`, with nothing read. Without @ton/core the body's cells
cannot be read: a transaction with an inbound message body is `tvm/peer-missing`, after the ref, the reader, the read
and the body's size, bag-of-cells layout and CRC32C are checked, which need no peer, so an empty body is
`tvm/unreadable` and one over TON's own bound on a message `tvm/boc-too-large` either way: the body is a message TON
carried, read to that bound (8,193 cells, the bytes such a bag of cells takes, and a cell depth of 1,024, as the status
read takes a body), never to the bounds on a payment presented. The input's `tx` is the transaction's hash, and
its `option` the option the payment answers, an object, of which the read needs no member; an input whose `tx` is
not a non-empty string, or whose option is not an object, is `tvm/wrong-reader`, with nothing read. One call.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `input` | [`RecoverInput`](index.md#recoverinput)\<`` `tvm:${number}` ``, [`PaymentRequirements`](x402.md#paymentrequirements) \| [`MppChallenge`](mpp.md#mppchallenge)\> |
| `reader` | [`TvmReader`](#tvmreader) |

#### Returns

`Promise`\<[`Refusal`](index.md#refusal) \| `` `0x${string}` ``\>

***

### tvmRequest()

> **tvmRequest**(`signedBoc`, `network`): [`Refusal`](index.md#refusal) \| \{ `amount`: `string`; `attachNanotons`: `bigint`; `customPayload?`: `string`; `extraCurrencies`: `object`[]; `forwardTonAmount`: `string`; `h`: `` `0x${string}` ``; `hash`: `Uint8Array`\<`ArrayBuffer`\>; `jettonWallet`: `string`; `mode`: `number`; `payTo`: `string`; `queryId`: `bigint`; `responseDestination`: `string` \| `null`; `seqno`: `number`; `stateInit?`: `string`; `validUntil`: `number`; `walletId`: `number`; \}

Reads the W5 request a `ton-w5` request carries, `signedBoc`, as `tvmCarrier` reads the signed part of a settlement
message's body at the network's configuration, with its codes, and gives `hash`, the root cell's representation hash,
which is the request's `hash` when the text is its `signedBoc`. The root must be an ordinary cell whose op is
`internal_signed`, or it is `tvm/not-w5-signed`. It gives every member W5 reads: the wallet id, `validUntil`, the
sequence number and the one action's send mode; and of the one message that action sends, its destination
(`jettonWallet`), the nanotons it attaches, each extra currency it attaches by its id, and its state init, where it
carries one, as a base64 bag of cells; and of the Jetton `transfer` it carries, the query id, `amount`, the
destination (`payTo`), the response destination or null for `addr_none`, the custom payload where it carries one, as
a base64 bag of cells, the forward TON amount and the hash the forward payload's comment holds. Addresses are raw. A
request holds one action, sending one Jetton `transfer`, or it is refused, so nothing else runs under the signature;
W5 reads nothing after `has_other_actions`, and neither does this. The request names no wallet, so the message's
source is read as the settlement message's sender is, by its form alone.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `signedBoc` | `string` |
| `network` | `` `tvm:${number}` `` |

#### Returns

[`Refusal`](index.md#refusal) \| \{ `amount`: `string`; `attachNanotons`: `bigint`; `customPayload?`: `string`; `extraCurrencies`: `object`[]; `forwardTonAmount`: `string`; `h`: `` `0x${string}` ``; `hash`: `Uint8Array`\<`ArrayBuffer`\>; `jettonWallet`: `string`; `mode`: `number`; `payTo`: `string`; `queryId`: `bigint`; `responseDestination`: `string` \| `null`; `seqno`: `number`; `stateInit?`: `string`; `validUntil`: `number`; `walletId`: `number`; \}

***

### tvmStatus()

> **tvmStatus**(`ref`, `reader`, `query`): `Promise`\<[`TvmStatus`](#tvmstatus)\>

Answers the read of the request as the profile `read-status` gives it, from the facts the profile `x402-exact-tvm`
(rule 6) names, with `presented` on `settled`. The read takes, from one TON Center v3 index: the latest head's time;
the index's statement of the masterchain blocks it holds; the W5 wallet's transactions with the request's body; the
wallet's state; and, for a W5 wallet, its transactions from the latest back, each by its predecessor, to the first at
or before the position at issue the reference states, or, with a search position, each of its `again` by its link,
then its transactions on from its `next` and then those above its `top` (the expiry read, which is the search for H).
Every run of the wallet whose Jetton `transfer` carries H is followed to the payer's Jetton wallet and from its
`internal_transfer` to the Jetton wallet that took it, and tested by the two party tests: the W5 wallet is not the
option's payee, on either act; and, on the act `payment`, the delivering account is the payee's Jetton wallet of the
payer's Jetton wallet's master, read by `get_wallet_address` for `payTo` through the reader. Positions are
masterchain block sequence numbers. The single-use value is the signed sequence number: consumed where a listed run
is at it, where the active wallet's number is above it, or where a listed transaction removed or deployed the
account; lapsed where the latest head is more than 60 seconds past `validUntil`, and read at the final mark only
where the stated finalized block is too. The number is the index's own record of the wallet's latest state
(`walletStates`), which names no block and which an index behind the head answers with an earlier state, a lower
number, without saying so: it is counted unconsumed only on the index's word, as the search is read, so the read
never answers `instrument-live`, and where it would, it answers `pending`, `absence-unproven`, the search read whole,
or `search-incomplete` (`read-status` rules 22 and 25). The search, read to its end, is whole, and proves no absence
until a run shows that the index lists whole (profile `x402-exact-tvm`, rule 6), so where the read would answer any
`failed`, `before-position` among them, it answers `pending`, `absence-unproven`. A position at issue above the last
block the index states it holds through, its final head, is a range the index has not reached: the read makes no
search from it, neither the list nor the reads of a search position, and answers `pending`, `search-incomplete`, with
range left, an act the lookup by the request's body hash found standing. Where the reference states no position, the
list reads back to the wallet's first transaction, the listing from the earliest history the index serves, and where
the read would state an absence, `not-found` or, its history unshown, `history-gap` among them, it answers `pending`,
`absence-unproven` (read-status rule 18). The head the read reaches is that last block the index states, which a
`failed` answer states as `through`. On a `pending` answer it gives the position it reached, its `top` the wallet's
last finalized transaction, from which the next call reads only the transactions of `again` and what landed above it. A run
whose Jetton `transfer`, or whose `internal_transfer`, no transaction the index gives has taken is in flight: TON
delivers every internal message to its destination, so the index has not shown that it holds the history the run's
result is in (`read-status` rule 12, `history-gap`). The search reads on past it, and `again` carries it, the request
found by its body hash being found again by that lookup. One met in the call's own list ends the search after the
list: where the call moved the search on, the answer is `pending`, `search-incomplete`. Where such runs are all that
hold the search and the list is read to its end, the answer states no range left (`rangeLeft` false): only the index
recording the delivery moves it on. One the call reads apart from its list, a transaction of `again`, or the request
found by its body hash where the call's list did not read it, ends the search at the position the call began from
however far the list moved on, the next call making that read again (`read-status` rule 19): `unreadable`,
`history-gap` until the index records the delivery, unless what was read decides it. A transaction at TON Center's
finality 0 is no transaction of the ledger, and the read takes none. A wallet that is not W5 gets no expiry read: its
value is not read, and the body-hash lookup is its search, read whole where the stated block is at or past the latest
head, and otherwise not whole with no range left (`rangeLeft` false), the next call making the same lookup until a
later state of the index; it makes no list, so its request in flight is `unreadable`, `history-gap` on every call
until the index records the delivery. An installed extension's action (op `extn`) whose Jetton `transfer` carries H is followed as a run is,
and one whose plain comment carries H is an act of another kind; either is a foreign item signed by the extension's
account. The read decodes the cells it reads itself, without @ton/core, and compares raw addresses itself, so every
answer is the same with it and without it. A ref, a reader or a query that is not one, a ref whose hashes are not
`0x` and 64 hex digits, or a ref whose position is not a sequence number and a hash as `reference` writes them, is
unreadable `unparseable`, with nothing read; a reader for another network than the ref's is `chain-mismatch`; a
rejected read is `transport`, or `too-large` or `unparseable` for a `ReaderError` of that kind, and an answer out of
the reader's form is `unparseable`. A read inside the search that is rejected or answers out of the reader's form
ends the search there, keeping what was read, and so does a page that shows the index does not hold the transaction
it named, the wallet's last, a predecessor or one of `again` (`history-gap`), and a transaction the read cannot
place, link or classify for a member the index gave without (`unparseable`, or `history-gap` for an account state the
index does not hold). In the list, a page, a lookup that follows a listed run, or a listed transaction holds the list
at that read, from which the next call reads it again; where the call read past the position it started from, or read
again a transaction of `again` that the next call need not read again, it moved the search on, and the answer is
`pending`, `search-incomplete`, or the act found. A read of a transaction of `again`, or a lookup that follows one,
ends the search at the position the call began from, however far the list moved on, the transaction staying in
`again`. Where the search ended at the position the call began from, the answer is `unreadable` by the reason of the
first such read in the order the call made them, unless what was read answers `settled` or `pending` `below-mark`
naming a transaction, each decided by a transaction found, which no read left unread changes; such a `pending` answer
gives the position the call began from, so that the next call makes those reads again. The lookups that follow the
request found by its body hash, and its states where the read needs them, are read before the search, and their
failures are `unreadable` by their reason. A message body the read takes is read to TON's own bound on a message. A
frozen account, its code removed, runs no request until a message restores the state its hash fixes, its number among
it, so it reads as `uninit` and `nonexist` do: the number not passed. Every run of the payer that meets the tests of
the act asked about is that act, at whatever sequence number it ran (`read-status` rules 7 and 15): a retry under H
at another number answers `settled`, `presented` `no`. Where the read finds more than one, `decide` settles on one by
rule 15's one order, which the read does not choose for: of those read at the finality asked for, one whose
`presented` is `yes`, the request found by its body hash, or a listed run whose request, its signature apart, has the
reference's `signedHash`; then the first that landed, by masterchain block, and of two in one block the first the
read met; and with none at that finality, the first below it in the same order, `pending`, `below-mark`. So a caller
that relays the request is answered on it wherever it is read at the finality asked for. The reference names the
request by its body hash and names no transaction, so no act is `referenced`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `ref` | [`TvmRef`](#tvmref) |
| `reader` | [`TvmReader`](#tvmreader) |
| `query` | [`StatusQuery`](index.md#statusquery)\<[`TvmRef`](#tvmref), `bigint`, [`TvmMark`](#tvmmark), [`TvmSearch`](#tvmsearch)\> |

#### Returns

`Promise`\<[`TvmStatus`](#tvmstatus)\>

## References

### AtIssue

Re-exports [AtIssue](index.md#atissue)

***

### Broadcaster

Re-exports [Broadcaster](index.md#broadcaster)

***

### TvmPayment

Re-exports [TvmPayment](index.md#tvmpayment)

***

### X402Payment

Re-exports [X402Payment](index.md#x402payment)

***

### X402Read

Re-exports [X402Read](aptos.md#x402read)
