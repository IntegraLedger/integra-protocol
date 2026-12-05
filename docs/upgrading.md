---
title: Upgrading
description: What a 0.x release of @integraledger/lcp may change, the ranges to pin, each change a caller of 0.6.x makes for 0.7.0, what 0.6's patch releases added, and each change a caller of 0.5.x makes for 0.6.0.
---

# Upgrading

This page is for a developer whose code already uses `@integraledger/lcp` and who is moving it to a newer release. At
the end you know what a release may change, how to pin the package and its peers, and each change your code makes to
move from 0.6.x to 0.7.0, and from 0.5.x to 0.6.0. The [changelog](../lcp/CHANGELOG.md) records every release.

## What 0.x means for this package

While the version is 0.x, a minor release, such as 0.6 to 0.7, may remove or rename exports and pairing ids and change
a function's arguments or answers. A patch release does not. Pin the package with a tilde range, which takes patch
releases only, and read the changelog before you move to the next minor:

```sh
npm install @integraledger/lcp@~0.7.0
```

## The ranges

| What | Range |
|---|---|
| Node.js | `>=24.22.1`, the package's `engines.node`. CI runs the package's tests on Node.js 24.22.1 and on 26. |
| The settler, `@integraledger/profile-facilitator` 0.6.0 | Its peer dependency on this package is `~0.7.0`, so install the two together with `npm install @integraledger/profile-facilitator @integraledger/lcp@~0.7.0`. The settler 0.5.1 takes `~0.6.3`. Without the range, npm takes the newest lcp, which a later minor puts outside the settler's peer range. |
| The buyer packages, `@integraledger/terms` 0.5.x | Their peer dependency is `~0.6.0`, which 0.7.0 is outside: beside them, keep this package at `~0.6.3` until a release of theirs names `~0.7.0`. |
| The optional rail peers | `@solana/kit` `^8.3.0`, `@stellar/stellar-sdk` `^17.1.0`, `ripple-binary-codec` `~2.11.0`, `@mysten/sui` `^2.31.3`, `borsh` `^2.0.0`, `@ton/core` `^0.63.1` and `algosdk` `^3.8.0`. `~2.11.0` admits 2.11.x only and `^0.63.1` admits 0.63.x only, so install those two with their range ([the package README](../lcp/README.md#install)). |

## From 0.6.x to 0.7.0

The core, the x402 flow and every pairing id are as in 0.6.3. Three calls change, one MPP form changes on the wire, and
several reads answer differently; the [changelog](../lcp/CHANGELOG.md) lists every change.

### Calls that change

- **`mpp/subscription/tempo`.** `KeyAuthorizationUnsigned.complete` (`@integraledger/lcp/tempo`) takes
  `accountSignature`, the payer's account's signature over the key authorization's `digest`: by the account's own key,
  or, for a Tempo configurable account, by its owners' approvals.
- **`mpp/session/tempo`, the close.** On the v2 reserve, `buildWithin`'s close has two requests, the final voucher and
  then `CloseAuthorizationTypedData`, and `complete` takes the two signatures in that order; given one, it answers
  `mpp/credential-malformed`. A v2 voucher, and a v1 close, are one request as before.
- **An XRPL reader of your own.** `XrplServer` (`@integraledger/lcp/xrpl`) has no `latest`: a reader states
  `validated`, `completeLedgers` and `networkId`. Every search of `account_tx` reads to `validated`, and a
  transaction the server knows that no validated ledger holds is answered as not found, `searchedAll` false.

### `mpp/session/tempo` on the wire

lcp builds what the stock `mppx` 0.17.6 and 0.21.1 client and server take, so the buyer and the seller of a Tempo
session both need 0.7.0:

- `build`'s opening signs its voucher at the challenge's `amount`, the request the opening pays; a `deposit` below the
  `amount` is `mpp/input-malformed`, and the choice's `now` must be a non-negative safe integer.
- `build`'s `funding.validBefore` is the challenge's `expires`, or `now` plus 240 seconds where that is earlier.
- `buildWithin`'s voucher and close carry `source`, the payer's DID.

### Reads

- Three references take an optional member that names what the read is made by: `Eip3009Ref.byAuthorization`
  (`x402/exact/eip155/eip3009`), `TvmByRequest.byRequest` (`x402/exact/tvm`) and `StellarLanded.transaction`
  (`x402/exact/stellar/precondition`). Without the member a read answers as in 0.6.3.
- `mpp/charge/tempo/split-memo`: each hit of the search is tested against the act asked about, so two charges of one
  payer under one H read `settled` naming the second's transaction for the second's reference, where 0.6.x settled on
  the first.
- An XRPL channel the validated ledger does not show reads `pending`, `not-found`.

## Within 0.6

0.6.1, 0.6.2 and 0.6.3 added exports and registry members and corrected reads; no call your code makes changes, and the
[changelog](../lcp/CHANGELOG.md) lists each addition. One addition in 0.6.2 is visible on the wire. An agreement
option's served member may name the charge options of any ATR binding slot as `<slot>/<i>`, such as `card/0` or
`acp/1`, where 0.6.0 and 0.6.1 read only `x402/<i>` and `mpp/<i>`. Their `servesOf` refuses an agreement option
that names another slot's options (`return/serves-malformed`), so a buyer that reads a card or checkout sale's
agreement option needs 0.6.2.

0.6.3 corrects three of lcp's MPP forms to what the stock library on the other side takes, each visible on the wire.
`mpp/session/tempo`'s v1 funding carries `approve`, the currency's `approve(escrow, deposit)`, which the opening sends
before `call`, the escrow's `open`. `mpp/session/xrpl`'s voucher and close carry `source`, naming the channel's payer.
`mpp/subscription/solana` reads `@solana/pay-kit` 0.13.1's request, with `planAddress` and `subscriptionProgram`, and
refuses one in the earlier form (`mpp/request-malformed`), so the seller and the buyer of a Solana subscription both
need 0.6.3.

## From 0.5.x to 0.6.0

The core is unchanged in use: `assemble`, `hash`, `hashEquals`, the forms of H, and the x402 flow of
[Getting started](./getting-started.md) run as they did, except that `assemble` refuses more party JSON
([Stricter checks](#stricter-checks)). The changes are in the pairings, in the read of a settlement, and in MPP's
placement.

### Removed pairings

| 0.5.x | Use instead |
|---|---|
| `x402/exact/stellar` (`exactStellar`) | `x402/exact/stellar/precondition` (`exactStellarPrecondition`), from the same entry point, `@integraledger/lcp/x402-exact-stellar`: H rides in the transaction's signed-payload precondition, all of H. |
| `x402/exact/lnbtc` (`exactLnbtc`), `x402/exact/lnbtc/invoice-named` (`exactLnbtcNamed`) | `x402/exact/lnbtc/payment-hash` (`exactLnbtcPaymentHash`, from `@integraledger/lcp/lightning`), at coverage `none`. |
| `mpp/charge/tempo/memo` (`tempoMemo`), `mpp/charge/tempo/push` (`tempoPush`) | `mpp/charge/tempo/split-memo` (`tempoSplitMemo`) and `mpp/charge/tempo/split-memo/push` (`tempoSplitMemoPush`): H is the memo of a split `{recipient, amount: 1, memo: H}` the challenge carries. Neither has `build`: the payer's own client builds the payment. |
| `mpp/session/solana` (`sessionSolana`) | `mpp/session/solana/memo` (`sessionSolanaMemo`), whose opening carries H's LCP string in a Memo instruction the payer signs, or `mpp/session/solana/stock` (`sessionSolanaStock`), the stock client's session, at coverage `none`. |
| `mpp/session/hedera` (`sessionHedera`) | `mpp/session/hedera/stock` (`sessionHederaStock`, with `HederaStockRef`, `HederaStockReader` and `hederaStockStatus` from `@integraledger/lcp/mpp`), at coverage `none`. |
| `mpp/charge/hedera` (`chargeHedera`, from `@integraledger/lcp/hedera` and `@integraledger/lcp/mpp`) | `mpp/charge/lcp/hedera` (`chargeLcpHedera`, choice `LcpHederaChoice`, from `@integraledger/lcp/mpp`): MPP's `lcp` method on Hedera, whose signed memo is H's LCP string. |
| `mpp/charge/stellar` (`chargeStellar`) | No MPP pairing on Stellar. Stellar is served on x402, by `x402/exact/stellar/precondition`. |

At coverage `none`, no public act the payer signs carries H, so the sale is served only after an agreement payment
([the agreement URL](./concepts/buyer-gate.md#the-agreement-url)).

### Removed exports

| 0.5.x | Instead |
|---|---|
| `card`: `TAP_FIELD` | None. Visa TAP carries H in the `nonce` of the agent's `agent-payer-auth` message signature, or in the checkout path that signature covers, and no longer in an `lcp-hash` field. |
| `ccd`: `ccdIdDigest`; `near`: `nearLapsed`; `polkadot`: `polkadotLocate`; `svm`: `svmLocate`, `svmNonceMoved` | None. The pairing's `status` runs its own search for the payer's acts and reads the lapse, and answers in the read-status shape. |
| `hedera`: `chargeHedera`, `ESCROW_OPEN_SELECTOR`, and the types `HederaChargeChoice`, `HederaEvmReader`, `HederaSessionRef` | The Hedera MPP pairings above, from `@integraledger/lcp/mpp`. |
| `lightning`: `atrNamesInvoice`, `exactLnbtc`, `exactLnbtcNamed` | `exactLnbtcPaymentHash`, `checkPreimage` and `validateExactLnbtc`. |
| `mpp`: `chargeHedera`, `chargeStellar`, `sessionHedera`, `sessionSolana`, `tempoMemo`, `tempoPush` | The pairings above. |
| `stellar`: `muxedId` | None: no pairing carries H's first 8 bytes as a muxed id. `muxedFor(payee, position)` now writes the muxed address of a transaction's position. |
| `svm`: `sessionSalt` | None: it was the salt of the removed `mpp/session/solana`. |
| `x402-exact-stellar`: `exactStellar` | `exactStellarPrecondition`. |

### The pattern record and the pairing's data

Every pairing now has `data`, typed `PairingData`, and `pattern` keeps only where the binding is seen
([what each binding proves](./concepts/binding.md#what-each-binding-proves)).

| 0.5.x | 0.6.0 |
|---|---|
| `pattern.proves` | `data.proves` |
| `pattern.buyerSigns` | `data.carrier.signed !== null`: the field of what the payer signs that carries H, or null. |
| `pattern.publicProof` | `data.coverage === "full"` |
| `pattern.canonical` | Removed. Nothing read it. |
| `pattern.pattern` `"truncated-field"` | Removed with the pairings that used it. `pattern.pattern` is absent on `x402/exact/starknet`. |
| A pairing's `carrier` member | `data.carrier.member`: the path of the option or request member the seller writes H into. |
| `mpp/charge/hedera`'s `network` member | Removed with the pairing. |

### Reading a settlement

| 0.5.x | 0.6.0 |
|---|---|
| `reference(presented)` | `reference(presented, option)`: `option` is the x402 option or MPP challenge the payment answers, from which the reference takes the payee. |
| `status(ref, reader)`; on Sui `status(ref, reader, position)`; on Cardano `status(ref, reader, depth)` | `status(ref, reader, query)`, where `query` is `{ act, finality, after?, search?, others? }`: the act (`"payment"` or `"agreement"`), the finality asked for, a final position the transaction must come after, the search position an earlier answer returned, and other acts under the same H. Sui's `position` is `after`; Cardano's `depth` is `finality`, a count of confirmations. |
| An answer `{ state, why }`, `settled`, `pending` or `failed` | An answer `{ state, reason, ... }`: `settled`, with `transaction`, `finality` and `presented`; `pending`, with `below-mark`, `instrument-live`, `search-incomplete` or `not-found`; `failed`, with `instrument-unused`, `instrument-consumed`, `transaction-failed` or `before-position`; or `unreadable`, with `history-gap`, `transport`, `unparseable`, `too-large` or `chain-mismatch`. Every answer lists the `foreign` items it met. The `why` values are gone. |
| A read that did not complete answered `pending` | It answers `unreadable`, `transport`; a reader for another network, `unreadable`, `chain-mismatch`. Neither is ever `failed`. |
| `recover(tx, reader)` | `recover({ network, tx, option }, reader)`, `option` being the option or challenge the ATR's binding slot holds. |
| A rail's `…Status(ref, reader)` and `…Recover(ref, reader)`, such as `evmStatus` and `eip3009Recover` | `…Status(ref, reader, query)` and `…Recover(input, reader)`, as above. |

The [read-status profile](../lcp/profiles/read-status.md) states each answer and the rules that choose it, and
[Refusals](./concepts/refusals.md#readers) what a failed reader gives.

### MPP placement

| 0.5.x | 0.6.0 |
|---|---|
| `place(doc, h, link, option, agreementUrl?)`, and each MPP pairing's `advertise(doc, h, link, offer, agreementUrl?)` | `place(doc, h, link, option, position, act?, agreementUrl?)` and `advertise(doc, h, link, offer, position, act?, agreementUrl?)`. `position` is the challenge's place in the sale, 0 to 31, each challenge of the sale its own, the charge and the agreement challenges together, and `null` for a Tempo subscription. 0.5.x took the challenge's index in `doc`: pass that index to keep the same ids. An agreement URL passed where `position` now stands is refused, `mpp/challenge-malformed`. |
| An agreement challenge without `expires` | Refused, `mpp/expires-required`. |
| `challengeBound(c)` | `challengeBound(c, recorded)`: the echoed id must equal, whole, the one the seller recorded. |

Each MPP pairing's `advertise` also refuses an offer of another pairing.

### Other calls

| 0.5.x | 0.6.0 |
|---|---|
| `x402/exact/cardano`'s `advertise(doc, h, link, offer, agreementUrl?)` | `advertise(doc, h, link, offer, coinsPerUtxoByte, agreementUrl?)`: the protocol parameter, read when the offer is issued, from which the output's floor is computed; a lovelace offer below it is `cardano/amount-below-floor`. |
| `mpp/charge/usdc/gateway`'s `build({ challenge, from, now }, h)` | `build({ challenge, sourceNetwork, burnIntentExpirationHeight, withdrawalDelay }, h)`: the network the burn intent spends from, the height Circle Gateway's `GET /v1/info` serves for it and that network's Gateway Wallet's `withdrawalDelay()`, each a decimal string. `complete` refuses a signed burn intent whose `maxBlockHeight` differs, `mpp/max-block-height-changed`. |
| `stellar`: `muxedFor(base, h)`, `stellarLocate(ref, reader)`, `transferEventTopics(toBase)` | `muxedFor(payee, position)`, `stellarLocate(q, reader)`, `transferEventTopics(buyer)`. |

### Stricter checks

- `assemble` refuses, as `core/content-not-json`, a party slot whose JSON two JSON readers read differently: an object
  that repeats a member name, a number that overflows a double, or an integer beyond 2^53 - 1 either way. Write such a
  number as a string ([the rules `assemble` enforces](./concepts/atr.md#the-rules-assemble-enforces)).
- `requestCommitment` refuses a method that is not an RFC 9110 token, `x402/request-target-invalid`.
- Node.js `>=24.22.1`, where 0.5.x took `>=24`.

25 refusal codes are gone with the forms that returned them; the [changelog](../lcp/CHANGELOG.md) lists them. A
caller that matches one can drop that branch.
