---
title: "@integraledger/lcp/registry"
description: "The registry's types: what a pairing is (`Binding`), its id and surface, what the buyer presents to one (`Presented`), a pairing's data and codec, and the read of a landed payment or agreement (`Act`, `StatusQuery`, `StatusAnswer`), with no pairing."
---

# @integraledger/lcp/registry

The registry's types: what a pairing is (`Binding`), its id and surface, what the buyer presents to one
(`Presented`), a pairing's data and codec, and the read of a landed payment or agreement (`Act`, `StatusQuery`,
`StatusAnswer`), with no pairing.

It exports types alone, and names each pairing through an import of its type alone, so a module that imports it loads
nothing at run time. Its declarations import each pairing's declarations, as the root's do, and those import only the
package's dependencies. The package root exports the same types; `BINDINGS` and `pairingOf`, which load every pairing,
are the root's alone.

## Interfaces

### Authorizer

The optional member of a pull pairing whose payer signs an authorization that the chain executes later: the account
whose signature authorises the pull, from the presented payment, as lowercase hex. With a `reference` that records
the authorization as `authorization` (its scheme, the contract that records its use, its nonce, deadline and token),
as the MPP EVM `authorization` and `permit2` charges' and the `usdc` EVM charge's do, it is what `authorizationUsed`
(`@integraledger/lcp/evm`) needs to read the authorization's use before any transaction is named. The x402 pull
pairings' references record no `authorization`.

#### Methods

##### authorizer()?

> `optional` **authorizer**(`presented`): `Promise`\<`string` \| [`Refusal`](index.md#refusal)\>

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `presented` | `unknown` |

###### Returns

`Promise`\<`string` \| [`Refusal`](index.md#refusal)\>

***

### CarrierAfterH

The optional member of a pairing whose carrier the seller writes after H: `advertise`'s checks and placement, without
the checks on that carrier. It takes the arguments its pairing's `advertise` takes.

#### Methods

##### advertiseBeforeCarrier()?

> `optional` **advertiseBeforeCarrier**(`doc`, `h`, `link`, `offer`, ...`rest`): `unknown`

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `doc` | `never` |
| `h` | `` `0x${string}` `` |
| `link` | `string` |
| `offer` | `never` |
| ...`rest` | `never`[] |

###### Returns

`unknown`

***

### PresentedOn

What the buyer presents as payment, per surface: the union of the payment types of every pairing on it. Every
pairing's `bound` and `reference` take `unknown` and check what they are given. `Presented` indexes it by every
surface, so a pairing on a surface it does not name does not compile.

#### Properties

| Property | Type | Description |
| ------ | ------ | ------ |
| <a id="property-ack"></a> `ack` | [`Json`](index.md#json) | ACK defines no payer signature; its `bound` refuses whatever is presented. |
| <a id="property-acp"></a> `acp` | [`Presented`](acp.md#presented) | - |
| <a id="property-ap2"></a> `ap2` | [`Presented`](ap2.md#presented) \| [`X402Presented`](ap2.md#x402presented) | - |
| <a id="property-card"></a> `card` | [`TapPresented`](card.md#tappresented) \| [`VicPresented`](card.md#vicpresented) \| [`ViImmediate`](card.md#viimmediate) \| [`ViAutonomous`](card.md#viautonomous) | - |
| <a id="property-mpp"></a> `mpp` | [`MppCredential`](mpp.md#mppcredential) | - |
| <a id="property-spend-permissions"></a> `spend-permissions` | [`SpendPermissionReturn`](spend-permissions.md#spendpermissionreturn) | - |
| <a id="property-ucp"></a> `ucp` | [`Presented`](ap2.md#presented) \| [`AgentSignedPresented`](ucp.md#agentsignedpresented) | - |
| <a id="property-x402"></a> `x402` | [`PaymentPayload`](x402.md#paymentpayload) \| [`LnPaymentPayload`](lightning.md#lnpaymentpayload) \| [`SvmPaymentPayload`](index.md#svmpaymentpayload) \| [`UptoSvmPaymentPayload`](index.md#uptosvmpaymentpayload) \| [`XrplPaymentPayload`](index.md#xrplpaymentpayload) \| [`HederaPaymentPayload`](index.md#hederapaymentpayload) \| [`ExecutorPaymentPayload`](index.md#executorpaymentpayload) \| [`AptosPaymentPayload`](index.md#aptospaymentpayload) \| [`AvmPaymentPayload`](index.md#avmpaymentpayload) \| [`CardanoPaymentPayload`](index.md#cardanopaymentpayload) \| [`CasperPaymentPayload`](index.md#casperpaymentpayload) \| [`CcdPaymentPayload`](index.md#ccdpaymentpayload) \| [`NearPayment`](index.md#nearpayment) \| [`PolkadotPaymentPayload`](index.md#polkadotpaymentpayload) \| [`StarknetPayment`](index.md#starknetpayment) \| [`StellarPaymentPayload`](index.md#stellarpaymentpayload) \| [`SuiPaymentPayload`](index.md#suipaymentpayload) \| [`TronPayment`](index.md#tronpayment) \| [`TvmPayment`](index.md#tvmpayment) \| [`BatchPaymentPayload`](index.md#batchpaymentpayload) \| [`CloudflarePaymentPayload`](index.md#cloudflarepaymentpayload) \| [`UptoXrplPaymentPayload`](x402-upto-xrpl.md#uptoxrplpaymentpayload) | - |

***

### PushMode

The optional member of a push-mode pairing: the transaction its credential names, or undefined.

#### Methods

##### landedTx()?

> `optional` **landedTx**(`presented`): `string` \| `undefined`

###### Parameters

| Parameter | Type |
| ------ | ------ |
| `presented` | `unknown` |

###### Returns

`string` \| `undefined`

## Type Aliases

### Binding

> **Binding** = [`X402Binding`](#x402binding) \| [`MppBinding`](#mppbinding) \| *typeof* [`paymentRequest`](ack.md#paymentrequest) \| *typeof* [`delegated`](acp.md#delegated) \| *typeof* [`undelegated`](acp.md#undelegated) \| *typeof* [`checkoutMandate`](ap2.md#checkoutmandate) \| *typeof* [`viAutonomous`](card.md#viautonomous-1) \| *typeof* [`viImmediate`](card.md#viimmediate-1) \| *typeof* [`sellerReference`](card.md#sellerreference) \| *typeof* [`visaTap`](card.md#visatap) \| *typeof* [`agentPay`](card.md#agentpay) \| *typeof* [`visaVic`](card.md#visavic) \| *typeof* [`bookingAp2Mandate`](ucp.md#bookingap2mandate) \| *typeof* [`bookingUnsigned`](ucp.md#bookingunsigned) \| *typeof* [`ap2Mandate`](ucp.md#ap2mandate) \| *typeof* [`unsigned`](ucp.md#unsigned-1) \| *typeof* [`checkoutMandateX402`](ap2.md#checkoutmandatex402) \| *typeof* [`agentSigned`](ucp.md#agentsigned) \| *typeof* [`spendPermissionsEip155`](spend-permissions.md#spendpermissionseip155) & [`PushMode`](#pushmode) & [`CarrierAfterH`](#carrierafterh) & [`Authorizer`](#authorizer)

A pairing of protocol, scheme and rail.

***

### MppBinding

> **MppBinding** = *typeof* [`MPP_BINDINGS`](mpp.md#mpp_bindings)\[`number`\]

An MPP pairing of intent and method.

***

### PairingId

> **PairingId** = [`Binding`](#binding)\[`"id"`\]

The id of a pairing this package implements: the `id` of an entry of `BINDINGS`.

***

### PairingOn

> **PairingOn**\<`S`\> = `Extract`\<[`PairingId`](#pairingid), `` `${S}/${string}` ``\>

The pairing ids of one surface.

#### Type Parameters

| Type Parameter |
| ------ |
| `S` *extends* [`Surface`](#surface) |

***

### Presented

> **Presented** = [`PresentedOn`](#presentedon)\[[`Surface`](#surface)\]

What the buyer presents as payment.

***

### Surface

> **Surface** = [`SurfaceOf`](#surfaceof)\<[`PairingId`](#pairingid)\>

The surfaces: each pairing id's first "/" segment.

***

### SurfaceOf

> **SurfaceOf**\<`I`\> = `I` *extends* `` `${infer S}/${string}` `` ? `S` : `never`

#### Type Parameters

| Type Parameter |
| ------ |
| `I` |

***

### X402Binding

> **X402Binding** = *typeof* [`exactEip3009`](x402.md#exacteip3009) \| *typeof* [`authCaptureEip3009`](x402.md#authcaptureeip3009) \| *typeof* [`authCapturePermit2`](x402.md#authcapturepermit2) \| *typeof* [`batchCloudflare`](x402-batch-settlement.md#batchcloudflare) \| *typeof* [`batchEvm`](x402-batch-settlement.md#batchevm) \| *typeof* [`batchSvm`](x402-batch-settlement.md#batchsvm) \| *typeof* [`exactAvm`](avm.md#exactavm) \| *typeof* [`exactAptos`](aptos.md#exactaptos) \| *typeof* [`exactCardano`](cardano.md#exactcardano) \| *typeof* [`exactCardanoLock`](cardano.md#exactcardanolock) \| *typeof* [`exactCasper`](casper.md#exactcasper) \| *typeof* [`exactCcd`](ccd.md#exactccd) \| *typeof* [`exactErc7710`](x402.md#exacterc7710) \| *typeof* [`exactErc7710Salt`](x402.md#exacterc7710salt) \| *typeof* [`exactPermit2`](x402.md#exactpermit2) \| *typeof* [`exactHedera`](hedera.md#exacthedera) \| *typeof* [`exactHederaExecutor`](hedera.md#exacthederaexecutor) \| *typeof* [`exactLnbtcPaymentHash`](lightning.md#exactlnbtcpaymenthash) \| *typeof* [`exactNear`](near.md#exactnear) \| *typeof* [`exactPolkadotRemark`](polkadot.md#exactpolkadotremark) \| *typeof* [`exactSvm`](x402-exact-solana.md#exactsvm) \| *typeof* [`exactStarknet`](starknet.md#exactstarknet) \| *typeof* [`exactStellarPrecondition`](x402-exact-stellar.md#exactstellarprecondition) \| *typeof* [`exactSui`](sui.md#exactsui) \| *typeof* [`exactTronMemo`](tron.md#exacttronmemo) \| *typeof* [`exactTvm`](tvm.md#exacttvm) \| *typeof* [`exactXrpl`](x402-exact-xrpl.md#exactxrpl) \| *typeof* [`uptoPermit2`](x402.md#uptopermit2) \| *typeof* [`uptoSvm`](x402-upto-solana.md#uptosvm) \| *typeof* [`exactGatewayBatched`](x402.md#exactgatewaybatched) \| *typeof* [`exactTempoSettlement`](x402.md#exacttemposettlement) \| *typeof* [`uptoXrpl`](x402-upto-xrpl.md#uptoxrpl)

An x402 pairing of scheme and rail.

## References

### Act

Re-exports [Act](index.md#act)

***

### AgreementData

Re-exports [AgreementData](index.md#agreementdata)

***

### AtIssue

Re-exports [AtIssue](index.md#atissue)

***

### Carrier

Re-exports [Carrier](index.md#carrier)

***

### CarriesUndecoded

Re-exports [CarriesUndecoded](index.md#carriesundecoded)

***

### ChannelKind

Re-exports [ChannelKind](index.md#channelkind)

***

### Codec

Re-exports [Codec](index.md#codec)

***

### Coverage

Re-exports [Coverage](index.md#coverage)

***

### DataMembers

Re-exports [DataMembers](index.md#datamembers)

***

### EndpointKind

Re-exports [EndpointKind](index.md#endpointkind)

***

### Entry

Re-exports [Entry](index.md#entry)

***

### FailedReason

Re-exports [FailedReason](index.md#failedreason)

***

### Family

Re-exports [Family](index.md#family)

***

### FeeParty

Re-exports [FeeParty](index.md#feeparty)

***

### FeePayer

Re-exports [FeePayer](index.md#feepayer)

***

### ForeignItem

Re-exports [ForeignItem](index.md#foreignitem)

***

### ForeignReason

Re-exports [ForeignReason](index.md#foreignreason)

***

### IsNever

Re-exports [IsNever](index.md#isnever)

***

### IssuePosition

Re-exports [IssuePosition](index.md#issueposition)

***

### Life

Re-exports [Life](index.md#life)

***

### Moved

Re-exports [Moved](index.md#moved)

***

### Named

Re-exports [Named](index.md#named)

***

### NoneWhereNever

Re-exports [NoneWhereNever](index.md#nonewherenever)

***

### NonZeroDigit

Re-exports [NonZeroDigit](index.md#nonzerodigit)

***

### OptionData

Re-exports [OptionData](index.md#optiondata)

***

### OtherAct

Re-exports [OtherAct](index.md#otheract)

***

### PairingData

Re-exports [PairingData](index.md#pairingdata)

***

### PendingReason

Re-exports [PendingReason](index.md#pendingreason)

***

### ReadData

Re-exports [ReadData](index.md#readdata)

***

### RecoverInput

Re-exports [RecoverInput](index.md#recoverinput)

***

### StatusAnswer

Re-exports [StatusAnswer](index.md#statusanswer)

***

### StatusQuery

Re-exports [StatusQuery](index.md#statusquery)

***

### UnreadableReason

Re-exports [UnreadableReason](index.md#unreadablereason)
