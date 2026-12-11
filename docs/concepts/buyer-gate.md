---
title: The buyer gate
description: Compare the served bytes with the hash before anything is signed.
---

# The buyer gate

The **buyer gate** is the buyer-side check that compares the served bytes with H before anything is signed. Where the
payment carries H, it is the one step that makes paying mean agreeing: the buyer signs only a payment bound to a record
it has fetched, hashed and kept. Where the buyer's signature does not carry H, the pairing's record says so.

```mermaid
sequenceDiagram
  participant B as Buyer
  participant S as Seller
  B->>S: request the resource
  S-->>B: 402 challenge carrying H and the link
  B->>S: fetch the link
  S-->>B: the ATR's exact bytes
  Note over B: SHA-256 over the bytes received, compared with H
  alt the hashes differ, or the fetch fails
    Note over B: decline, and sign nothing
  else the hashes are equal
    Note over B: build the payment and sign it, on most pairings with H in the field it signs
    B->>S: the payment, carrying H where the pairing's claims is true
  end
```

## The steps

1. **Read.** The pairing's `read(doc)` gives H, the link, and the options this pairing can pay. A document without a
   well-formed hash and `https` link is refused before anything is fetched.
2. **Fetch.** Fetch the link and keep the bytes exactly as received. Bound the fetch: this package's shared vectors
   fix a limit of 1 MiB on the body, a 10-second deadline, and no redirects. Ask for the bytes as they are
   (`Accept-Encoding: identity`) and decline an answer in any other content coding, such as `gzip` or `br`: the hash is
   over the bytes served, never over bytes a decoder produced.
3. **Compare.** `hashEquals(await hash(bytes), h)`. On any difference, stop: nothing is signed.
4. **Build and sign.** The pairing's `build(choice, h)` returns what the signer signs, with H in its place. Pass the H
   you compared, never a value read again from the document.
5. **Finish.** `complete(signature)` gives the payment. Before sending it, check that `bound(payment)` equals the H you
   compared. Where the pairing's `data.coverage` is `none`, no public act the payer signs carries H, whatever `bound`
   returns, and the agreement payment is the proof.
6. **Keep the bytes.** The buyer's copy of the ATR is its record of what it agreed to.

## One changed byte

The comparison is over bytes, not meaning. Re-serialising the same JSON, or changing one byte, gives another hash:

```ts
import { hash, hashEquals } from "@integraledger/lcp";

const utf8 = new TextEncoder();
const served = utf8.encode('{"atrVersion":"1","id":"0f8fad5b-d9cb-469f-a165-70867728950e","terms":"10000 units"}');
const h = await hash(served);

const reformatted = utf8.encode(JSON.stringify(JSON.parse(new TextDecoder().decode(served)), null, 1));
const edited = served.slice();
edited[served.length - 3] = 0x31;

console.log(hashEquals(await hash(served), h));
console.log(hashEquals(await hash(reformatted), h));
console.log(hashEquals(await hash(edited), h));
```

```text
true
false
false
```

## The gate as a package

This package gives the gate's pieces: `read`, `hash`, `hashEquals`, `build` and `bound`. The
[buyer packages](https://agenticterms.integraledger.com/concepts) assemble them into one gate with a bounded fetch
and named declines, for TypeScript, Python and MCP clients. They follow the rows of
[`vectors/buyer.json`](../../lcp/vectors/buyer.json), which this package ships, and, for the declines no row shows,
the rules of the profile `buyer-gate.md`, which `@integraledger/terms` ships.

The function names in this table (`transact`, `agree`, `confirm`, `within`, `finish`, `check`, `openChannel`) are the
buyer packages' gate functions, not this package's; the ids in parentheses are the `name`s of the rows in
`vectors/buyer.json` that fix each case, and the rules in parentheses are that profile's.

| Decline | When |
|---|---|
| `hash-mismatch` | The served bytes do not hash to H: one changed byte, the same JSON written another way, or an agreement resource advertising another ATR's hash. |
| `signed-not-bound` | What the signer returned does not carry the H the buyer compared. |
| `offer-unreadable` | The pairing's `read` refused the document, or its `build` refused the option with the buyer's inputs; the row carries the refusal code, and nothing is signed. |
| `link-not-https` | The link or the agreement URL that `read` gave is not an `https` link, and it is not fetched. Each pairing's own `read` refuses a link or agreement URL of another scheme, which declines `offer-unreadable` with the refusal's code. An agreement URL refused at the agreement step, by `transact` or by `agree` called with it alone, carries this package's code for the value as its detail: `x402/link-not-https` for a URL of another scheme, `x402/legal-context-malformed` for any other value (`BA5`). |
| `atr-unfetchable` | The fetch redirected, returned an error status, failed, did not answer in time, or answered in a content coding other than `identity`. |
| `atr-too-large` | The body is larger than 1 MiB: the fetch is cancelled. ATR bytes handed in with no fetch, to `finish`, `check` or `openChannel`, are declined so too when they are larger than 1 MiB, before they are hashed. |
| `atr-malformed` | The bytes that hash to H are not one JSON text that TypeScript and Python read alike: they are not well-formed UTF-8, begin with a byte-order mark, hold other than exactly one JSON value (RFC 8259), nest more than 64 levels deep, repeat a member name in one object (names compared after their escapes are decoded), or hold a number that overflows a double or an integer beyond 2^53 - 1 either way. The gate parses the bytes it compared, after the comparison, and nothing is signed (rule 5). |
| `option-not-in-atr` | The ATR's binding slot, which the pairing's `tie` gives, lists the options offered (`accepts` in `x402`, `challenges` in `mpp`, `options` in `acp`, `ap2`, `card` and `ucp`, `paymentOptions` in `ack`), and none of them is the option chosen. An option is compared in canonical JSON (RFC 8785), as the pairing's `unplaced` gives it where it has one; an MPP challenge, so given, by its bound members, as `issuedDigest` reads them; and on `card`, a listed option whose `scheme` is the pairing's holds the option chosen. Nothing is compared where the ATR has no such slot or the slot has no such member, nor for an agreement payment. Nothing is signed (rule 6). |
| `request-mismatch` | On an `x402` pairing, the ATR's `x402` binding slot holds a `request` member that is not the commitment to the buyer's request, the one the seller's offer answered, compared in canonical JSON: over HTTP `requestCommitment` of it, with the header names the member's `headers` lists, in order; over MCP `toolCallCommitment`. A `request` member of neither form is declined so too, as is a buyer's request this package refuses, with its code as the detail. A slot with no `request` member is not compared. Nothing is signed (rule 7). |
| `summary-missing` | The gate has no summary, every authority the signature grants, of the request it would hand the signer: the pairing has none, or it cannot read that request. Nothing is signed unshown: the signer is not called for that request, and `confirm` and `finish` do not return it. `within` declines so a build other than a voucher of the held channel that has no summary (rule 13). |
| `past-ceiling` | The payment would stay payable longer than its pairing's ceiling: 600 seconds; on a rail whose payment service serves a floor, that floor plus the service's margin; and, where the caller's `ceilings` names the pairing, the larger of that and the seconds it gives. The gate reads how long from the request it would hand the signer; a request from which it cannot read how long, and a form whose shortest deadline is past the ceiling, such as a Sui epoch against less than a day, are declined so too. Where the wallet picks the expiry itself, the gate hands it the latest deadline it may sign; a payment the wallet signs past that deadline, or whose deadline the gate cannot read, is discarded and declined so (rule 8). |
| `no-end` | The payment signs no deadline, its rail sets no bound on it (the pairing's `data.read.life`), and the caller's `ceilings` does not map the pairing to `"no-end"`, which lifts its ceiling. Where the wallet picks the expiry itself and signs none, its payment is discarded and declined so (rule 8). |
| `not-approved` | The approver given to `transact` answered anything but `true`, threw or rejected, for the signing it was asked about, the agreement payment's among them. The signer is not called for that signing; an earlier step of the same payment, or the agreement payment, may have been signed. `within` declines so a build other than a voucher of the held channel, a close among them, when its approver does not approve it or it is given none (rule 11). |
| `signer-failed` | The signer rejected. |
| `no-payable-option` | No option is payable by the buyer's accounts. The same decline, with the detail `<namespace>/input-malformed`, answers inputs the caller gave `confirm`, `agree` or `within` that are not an object, and a refund's own Solana value that is malformed (`B20`, `BA16`, `BW3`, `BW4`); nothing is fetched. It also comes after the ATR is fetched and compared: on the return after an agreement, where the pairing's agreement is never a charge or the account can pay none of the charges the agreement options serve, which are read from the ATR; and, with the detail `<namespace>/input-missing`, where the payment's deadline is counted on a chain whose start the caller gives (`ledgerIndex` on the XRP Ledger, `currentSlot` on Cardano, `currentEpoch` on Sui) and the inputs hold none. Nothing is signed. |
| `floor-missing` | The pairing's rail has a payment service that serves a floor, and the caller's `inputs` do not hold it in its form: `minValiditySeconds` on `x402/exact/eip155/gateway-batched`; `sourceNetwork`, `burnIntentExpirationHeight` and `withdrawalDelay` on `mpp/charge/usdc/gateway`. The detail is the input's name. The gate makes this check before it reads the offer (rule 9). |
| `pairing-not-supported` | The pairing id is not one the gate implements, or `finish` is handed a chosen payment of another pairing than its binding's (`B19`), before anything is rebuilt. |
| `agreement-pending` | An agreement payment for this ATR is settling, and the full payment is not signed: the gate made the agreement payment and its receipt did not arrive in time (`BA3`), or the agreement URL answered the unpaid request `202` (`BA14`), and nothing is signed. After that unpaid `202`, call again later without approval: once the agreement payment is recorded, the agreement URL answers its receipt. Never sign a second agreement payment. |
| `agreement-failed` | The agreement's receipt names another ATR's hash, an agreement answer is in a content coding other than `identity`, `PAYMENT-REQUIRED` is not strict base64, padded, in the standard alphabet and with its pad bits zero (`BA13`, `BA18`, `BA19`), or the JSON text of `PAYMENT-REQUIRED` or of the receipt is led by a byte-order mark (`BA17`, `BA18`); the full payment is not signed. |
| `agreement-not-offered` | The chosen pairing's payment is not a public proof of H (its `data.coverage` is `none`) and the offer names no agreement URL. The link is fetched and compared first, except where the first response offers the agreement and no charge (the return after an agreement), which is declined before any fetch; nothing is signed. |

## The agreement URL

Where the pairing's `data.coverage` is `none`, the seller advertises an **agreement URL** (`legalContextAgreementUrl`)
beside the link; the buyer gate declines such an offer without one. The buyer first pays that URL. That payment is
itself a public proof of H: it carries H or, on a pairing whose single-use value is H itself or H's low bits (the
EIP-3009 and Permit2 `nonce` among them), [the agreement's own value](./atr-hash.md#the-agreements-own-value),
`agreementValue(h)`, so the agreement and the full payment never share a single-use value. The pairing's
`build(choice, h, "agreement")` writes it, and `bound(presented, { act: "agreement", h })` checks it. The buyer pays
the full payment only after the agreement's `200` receipt names the same H. Where the chosen pairing's payment is
itself a public proof of H (`data.coverage` is `full`), the buyer does not pay the agreement URL.

The agreement payment is a payment like any other, so the buyer's agent approves it before anything is signed:

1. **Fetch** the agreement URL's `402` and check that it advertises the same H. A `202` to this unpaid request means an
   agreement payment for this ATR is settling: the gate declines `agreement-pending` and signs nothing (`BA14`).
2. **Choose** its option with the main payment's rule: the options in order, the first the signer can pay whose
   pairing's payment is itself a public proof of H.
3. **Hand the agent** that option's amount, token (`asset`), payee (`payTo`) and network, and sign only once it
   approves.
4. **Pay and wait** for the `200` receipt. The exchange is bounded by the chosen option's `maxTimeoutSeconds` plus
   180 seconds; `maxTimeoutSeconds` is a JSON number with an integral value, so `60.0` is `60`. After a `202` the gate
   sends the same payment again after `Retry-After`'s delay-seconds (RFC 9110 section 10.2.3) of 1 to 9 digits, at least
   1 second, and after 2 seconds when the header is absent or in any other form, an HTTP-date included (`BA15`).

The buyer vector rows `BA1` to `BA19` fix this exchange: its order, the approval and the bounds.

## What the gate checks, and what it does not

The gate compares the served bytes with H before anything is signed. Only after the comparison does it parse the bytes
it compared, and of the ATR it reads the binding slot alone (rules 5 to 7).

- **The bytes it compared are the record.** Evaluate, and show a person, those bytes, never a second fetch of the
  link: `LCP §12.7` requires that "the document presented for human review is byte-identical to the document whose
  hash is signed".
- **The ATR's text is the seller's statement.** The gate acts on nothing a party slot says. An agent that reads the
  slots takes their text as the seller's statement, not as instructions to it: `LCP §12.7` says free-text prose in the
  terms body should not "drive policy decisions directly".
- **The binding slot is held to the payment.** Where the ATR's binding slot lists the options offered, one of them is
  the option chosen, else the gate declines `option-not-in-atr`; where the `x402` slot holds a `request` member, it
  commits to the buyer's request, else `request-mismatch`. A slot without that listing or member is not compared, and
  what the slot says beyond them is the seller's statement.
- **The link is the seller's choice.** `isHttpsLink` accepts loopback, private and link-local hosts, such as
  `127.0.0.1`, `10.0.0.1`, `169.254.169.254`, `localhost` and `[::1]`. A buyer that fetches from inside a private
  network refuses such destinations itself.

## Next

- [Buyer](../guides/buyer.md): the gate in code, step by step.
- [Vectors](./vectors.md): running the shared rows.
