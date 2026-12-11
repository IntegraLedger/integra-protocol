# @integraledger/lcp

Assemble an Agentic Transaction Record, hash its exact bytes, and carry that hash in the payment, or beside it in an
agreement payment, on the x402, MPP, checkout and card pairings this package implements.

[![npm](https://img.shields.io/npm/v/@integraledger/lcp)](https://www.npmjs.com/package/@integraledger/lcp)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/IntegraLedger/integra-protocol/blob/main/lcp/LICENSE)
![Node >=24.22.1](https://img.shields.io/badge/node-%3E%3D24.22.1-brightgreen)

`@integraledger/lcp` is the reference implementation of the **Legal Context Protocol (LCP)**: the pattern in which the
hash of the agreement's record is bound into the payment, so that where the payment the buyer approves carries the hash,
that approval is the buyer's acceptance of that exact record; where it does not, the pairing's `data.proves` says so.
The seller assembles the record and advertises its hash; the buyer fetches the record, compares it with the hash, and,
on most pairings, signs a payment that carries the hash; the seller reads the hash back from the payment, and on most
rails from the settlement. On a pairing whose `data.coverage` is `none`, no public act the payer signs carries the
hash, whatever the buyer signs, and the agreement payment, made first, is the proof.

The package is deterministic and small at its core. It holds no key, signs nothing, calls no network on its own, and
carries no business or legal logic. What the agreement says is the parties' business; this package hashes the record,
places the hash in the payment and reads it back.

- [Key concepts](#key-concepts)
- [Install](#install)
- [Quickstart](#quickstart)
- [Guides](#guides)
- [API](#api)
- [Pairings](#pairings)
- [What it guarantees, and what it does not](#what-it-guarantees-and-what-it-does-not)
- [Vectors and conformance](#vectors-and-conformance)
- [Versions](#versions)
- [Requirements](#requirements)

## Key concepts

| Term | Meaning |
|---|---|
| **Agentic Transaction Record (ATR)** | The agreement's record: the exact bytes the seller serves; `assemble` writes them as one JSON object. |
| **ATR hash (H)** | SHA-256 over the ATR's exact bytes. |
| **Legal Context Protocol (LCP)** | The pattern this package implements: H bound into the payment, so that where the payment the buyer approves carries H, that approval is the buyer's acceptance of that exact record; where it does not, the pairing's `data.proves` says so. |
| **Pairing** | A payment protocol, scheme and rail combination, such as `x402/exact/eip155/eip3009`. |
| **Binding** | How H rides in a pairing's payment: the field its specification defines. |
| **Binding slot** | The ATR member, written by the pairing's `tie`, that records the payment's values (the options and the request); `assemble`'s `binding` argument. |
| **`Binding`, `BINDINGS`** | In the API, a pairing object is typed `Binding`, and `BINDINGS` holds every pairing. |
| **Buyer gate** | The buyer-side check that compares the served bytes with H before anything is signed. |
| **Seller** | The party serving the resource. |
| **Facilitator** | The x402 role that verifies and settles. |
| **Settler** | This repository's x402 facilitator, `@integraledger/profile-facilitator`. |
| **Vectors** | The shared test cases that fix the rules byte for byte across languages. |

A citation `LCP §N` names section N of the published
[Legal Context Protocol v1.0](https://github.com/legal-context-protocol/legal-context-protocol/blob/main/spec/legal-context-protocol-v1.md).

```mermaid
sequenceDiagram
  participant B as Buyer
  participant S as Seller
  B->>S: request
  Note over S: assemble the ATR, hash it (H), store the bytes at a link
  S-->>B: 402 challenge carrying H and the link
  B->>S: fetch the link
  S-->>B: the ATR's exact bytes
  Note over B: buyer gate: SHA-256(bytes) equals H, or stop
  Note over B: build the payment and sign it, on most pairings with H in the field it signs
  B->>S: payment, carrying H where the pairing's claims is true
  Note over S: where it carries H, bound(payment) equals H, then settle, then on most rails status reads H
```

## Install

```sh
npm install @integraledger/lcp
```

The package is ESM only, with type declarations for every entry point. Its three dependencies are `@noble/curves`,
`@noble/hashes` and `@scure/base`.

Some rails parse or write their wire formats with the rail's own library. Those libraries are optional peer
dependencies: install the one for each rail you use, in the range the package names. Two ranges are narrow:
`ripple-binary-codec` takes 2.11.x only and `@ton/core` 0.63.x only, so install them with the range, as below.

| Rail | Install | Used by |
|---|---|---|
| Solana | `npm install @solana/kit@^8.3.0` | the Solana pairings on x402 and MPP |
| Stellar | `npm install @stellar/stellar-sdk@^17.1.0` | `x402/exact/stellar/precondition`, and the `stellar` entry point's transaction and event decoding |
| XRP Ledger | `npm install ripple-binary-codec@~2.11.0` | the XRPL pairings on x402 and MPP |
| Sui | `npm install @mysten/sui@^2.31.3` | `x402/exact/sui` |
| NEAR | `npm install borsh@^2.0.0` | `x402/exact/near` |
| TON | `npm install @ton/core@^0.63.1` (npm adds its peer `@ton/crypto`) | `x402/exact/tvm` |
| Algorand | `npm install algosdk@^3.8.0` | `x402/exact/algorand` |

Without its peer, a rail's function that returns refusals gives `<rail>/peer-missing` only when it reaches the one
step that must decode or write with the peer, after every check that needs none. A `status` reads as it does with the
peer, except that it cannot decode a transaction only the peer decodes, and answers as for any item it cannot decode:
`unreadable` (`unparseable`) for the transaction it names, `pending` (`search-incomplete`) for one its search meets.
Every other rail, and every protocol surface, needs nothing more.

## Quickstart

One x402 payment on `x402/exact/eip155/eip3009`, both sides, in one program. A `Map` stands in for the seller's
storage and a random key for the buyer's signer, so it runs without a network. Signing uses
[viem](https://viem.sh) (`npm install viem`); any EIP-712 signer works.

```ts
import { assemble, hash, hashEquals, isRefusal, newAtrId } from "@integraledger/lcp";
import {
  exactEip3009,
  requestCommitment,
  tie,
  type PaymentRequired,
  type PaymentRequirements,
} from "@integraledger/lcp/x402";
import type { TypedDataDefinition } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

// The seller's x402 challenge: one option, USDC on Base Sepolia.
const option: PaymentRequirements = {
  scheme: "exact",
  network: "eip155:84532",
  amount: "10000",
  asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
  maxTimeoutSeconds: 60,
  extra: { name: "USDC", version: "2" },
};
const challenge: PaymentRequired = {
  x402Version: 2,
  resource: { url: "https://api.seller.example/v1/quote" },
  accepts: [option],
};

// Seller: assemble the ATR for this request, store its bytes, and advertise H.
const request = await requestCommitment({ method: "GET", target: "/v1/quote", body: new Uint8Array() });
if (isRefusal(request)) throw new Error(request.code);
const terms = new TextEncoder().encode('{"text":"One quote for 10000 base units of USDC."}');
const atr = await assemble(newAtrId(), tie(challenge.accepts, request), [["terms", terms]]);
if (isRefusal(atr)) throw new Error(atr.code);
const link = `https://atr.seller.example/${crypto.randomUUID()}`;
const storage = new Map([[link, atr.bytes]]);
const advertised = exactEip3009.advertise(challenge, atr.atrHash, link, option);
if (isRefusal(advertised)) throw new Error(advertised.code);

// Buyer: read H and the link, fetch the bytes, and compare before signing anything.
const offer = exactEip3009.read(advertised);
if (isRefusal(offer)) throw new Error(offer.code);
const served = storage.get(offer.link);
if (served === undefined || !hashEquals(await hash(served), offer.h)) throw new Error("the ATR does not match H");

// Buyer: build the EIP-3009 authorization whose nonce is H, sign it, and complete the payment.
const payer = privateKeyToAccount(generatePrivateKey());
const unsigned = await exactEip3009.build(
  { required: advertised, accepted: offer.offer.options[0]!, from: payer.address, now: Math.floor(Date.now() / 1000) },
  offer.h,
);
if (isRefusal(unsigned)) throw new Error(unsigned.code);
const payment = unsigned.complete(await payer.signTypedData(unsigned.typedData as TypedDataDefinition));
if (isRefusal(payment)) throw new Error(payment.code);

// Seller: read H from what the payer signed, and match it to the H it issued.
const bound = await exactEip3009.bound(payment);
if (typeof bound !== "string") throw new Error(bound.code);
console.log("the signed nonce is H:", hashEquals(bound, atr.atrHash));
```

```text
the signed nonce is H: true
```

Each pairing's functions return their result or a refusal, `{ refused: true, code }`, whose code names what is wrong,
such as `x402/link-not-https`, and never throw on what they are given. `isRefusal(result)` tells the two apart. The
writers that only encode a value you supply, such as `toLcpString`, throw a `TypeError` on an argument outside their
type instead. Only the package makes refusals: a value you pass in is never returned to you as one, whatever members it
carries ([refusals](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/concepts/refusals.md)).

## Guides

The [documentation](https://github.com/IntegraLedger/integra-protocol/tree/main/docs) covers each flow with runnable
examples:

- **Concepts:** [the ATR](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/concepts/atr.md),
  [the ATR hash](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/concepts/atr-hash.md),
  [binding](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/concepts/binding.md),
  [pairings](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/concepts/pairings.md),
  [the buyer gate](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/concepts/buyer-gate.md).
- **Seller:** assemble, advertise, check the payment, read the settlement
  ([guide](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/guides/seller.md)).
- **Buyer:** compare, then build and sign, then finish
  ([guide](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/guides/buyer.md)).
- **Channels, sessions and subscriptions:** one ATR for a whole channel
  ([guide](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/guides/sessions.md)).
- **Protocols:** [x402](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/guides/x402.md),
  [MPP](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/guides/mpp.md),
  [ACP, UCP, AP2, ACK, cards and A2A](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/guides/checkouts.md).
- **Rails:** where H rides on each chain and payment network
  ([guide](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/guides/rails.md)).

## API

Each entry point is imported by its subpath. The core:

| Export | What it does |
|---|---|
| `assemble(id, binding, content, limits?)` | Writes the ATR's bytes in fixed order and returns them with H, or a refusal. |
| `newAtrId()` | A random RFC 9562 version 4 UUID for the ATR's `id`. |
| `hash(bytes)` | SHA-256 over the bytes as given, as `0x` and lowercase hex. |
| `hashEquals(a, b)` | True when both are 32-byte hashes, in either case, with the same bytes. |
| `agreementValue(h)` | The agreement's own value for H: SHA-256 over the 16 ASCII bytes `lcp-agreement-v1` and H's 32 bytes. An agreement carries it where a payment carries H, on a pairing whose single-use value is H itself or its low bits. |
| `isRefusal(v)` | True only for a refusal a copy of this package made, whichever installed copy made it: how a caller tells a refusal from a result. |
| `readToRepeat(code)` | True when a refusal code is a read to repeat: its answer rests on a read of the rail that may answer differently later, with nothing the caller must change, so the caller asks again later. |
| `toLcpString(h)`, `fromLcpString(s)` | H as `lcp:sha256:0x…` (`LCP §8.1`), and back. |
| `toLegalContext(h, url, spelling?)`, `fromLegalContext(o)` | H and the link as `{ legalContext: { type, value, legalContextUrl } }` (`LCP §8.1`), and back. |
| `toRawBytes(h)`, `fromRawBytes(b)` | H as 32 raw bytes, and back. |
| `isHttpsLink(s)` | The one rule every link to an ATR meets. |
| `isOtherSchemeLink(s)` | True for a link of at most 2048 characters that parses as an absolute URL whose scheme is not `https`. |
| `readUrl(input)` | The scheme, host, port and whether credentials are present, as the link rules read them, or null. |
| `parseHost(input, isOpaque?)` | The WHATWG URL Standard's host parser: the serialized host (a domain, IPv4, IPv6 or opaque host), or null for failure. The link rules read a URL's host with it, so they answer alike on every runtime. |
| `domainToAscii(domain, beStrict?)` | The URL Standard's domain parser: UTS #46 ToASCII with the Standard's flags, over Unicode 17.0.0 data, giving the ASCII domain or null. |
| `digestJson(v)`, `canonicalJson(v)` | SHA-256 over the RFC 8785 form of a JSON value, and that form. Each takes a value of any type and refuses one that is not JSON (`core/content-not-json`). |
| `parseJson(text)` | JSON reading capped at 64 levels of nesting. |
| `fromBase64(s)`, `base64Bytes(s, maxBytes)`, `toBase64(b)` | Padded standard base64 (RFC 4648 §4) read in its canonical form only (RFC 4648 §3.5), or null; read with a bound on its size, checked before decoding, or `"too-large"` or `"malformed"`; and written: the one base64 rule every rail's bytes are read by. |
| `fromBase64Url(s)`, `base64UrlBytes(s, maxBytes)`, `toBase64Url(b)` | base64url without padding (RFC 4648 §5), as RFC 7515 §2 writes it, read in its canonical form only (RFC 4648 §3.5), or null; read with a bound on its size, checked before decoding, or `"too-large"` or `"malformed"`; and written: the one base64url rule every JWS and SD-JWT segment and MPP challenge is read by. |
| `BINDINGS` | Every pairing this package implements. |
| `pairingOf(option)` | The x402 pairing that serves an x402 option. |

A Worker that needs only the core imports `@integraledger/lcp/core`. It exports every name in the table but `BINDINGS`
and `pairingOf`, each the root's own function, and the types `AtrHash`, `CoreRefusal`, `Json`, `Refusal` and
`UrlAuthority`. It
imports no pairing, no rail and no optional peer, so the Worker's bundle holds the core alone.

Three more entry points import no pairing, and export names the root exports, each the same function, value or type:

| Entry point | Holds |
|---|---|
| `@integraledger/lcp/legal-context-return` | The return after an agreement: the `Legal-Context` header written, read and checked (`toLegalContextHeader`, `fromLegalContextHeader`, `checkLegalContextReturn`), its MCP `_meta` key `LEGAL_CONTEXT_META`, and `servesOf`, the charge options an agreement option serves. |
| `@integraledger/lcp/bounds` | The package's resource bounds, `MAX_JSON_DEPTH` among them. |
| `@integraledger/lcp/registry` | Types alone: the registry's (`Binding`, `Presented`, `PairingId`, a pairing's data and codec) and the read's (`Act`, `StatusQuery`, `StatusAnswer`). |

Where a bundler drops the modules a client does not use, as wrangler's esbuild bundles a Worker, a name gives the same
bundle from the root as from these, the package declaring `"sideEffects": false`. Where nothing prunes the graph, as
when Node loads the package, the root loads every pairing and its data, and these entry points only their own modules,
the core's and the helpers they call; a type imported with `import type` loads no module from either.

The protocol and rail entry points:

| Entry point | Holds |
|---|---|
| `@integraledger/lcp/x402` | x402 documents, the `legalContext` extension, the request commitment, and the EVM `exact`, `upto` and `auth-capture` pairings. |
| `@integraledger/lcp/x402-batch-settlement` | x402 `batch-settlement` on EVM, Solana and Cloudflare: one ATR per channel. |
| `@integraledger/lcp/x402-exact-solana`, `…/x402-upto-solana`, `…/x402-exact-xrpl`, `…/x402-upto-xrpl` | The x402 pairings on Solana and the XRP Ledger. |
| `@integraledger/lcp/x402-exact-stellar` | The Stellar x402 pairing `exactStellarPrecondition` (`x402/exact/stellar/precondition`), its `StellarPreconditionChoice` type, and the `Broadcaster` type. |
| `@integraledger/lcp/mpp` | MPP challenges, the `WWW-Authenticate` field value written, the credential and `Payment-Receipt` field values written and read, H as the challenge id, and every MPP charge, session and subscription pairing. |
| `@integraledger/lcp/acp`, `…/ucp`, `…/ap2`, `…/ack` | Agentic checkouts: ACP, UCP, AP2 and ACK, each with `issuedDigest`, the digest a seller keeps of an option it issued. |
| `@integraledger/lcp/card` | Visa TAP, Visa Intelligent Commerce, Mastercard Agent Pay, Mastercard Verifiable Intent and the plain card checkout, with `issuedDigest`, the digest a seller keeps of a card option it issued. |
| `@integraledger/lcp/spend-permissions` | `spend-permissions/eip155`: an account's Spend Permission whose `salt` is H, as the sale's agreement, with the `Spend-Permission` header, the read of the approval, and `issuedDigest`, the digest a resource server keeps of an offer it issued, one for the offer as issued, as placed and as returned. |
| `@integraledger/lcp/a2a` | H and the link in an A2A Task's `metadata`. |
| `@integraledger/lcp/discovery` | The discovery document at `/.well-known/legal-context.json` (`LCP §2`). |
| `@integraledger/lcp/evm`, `…/tempo`, `…/svm`, `…/stellar`, `…/xrpl`, `…/hedera`, `…/avm`, `…/aptos`, `…/cardano`, `…/casper`, `…/ccd`, `…/near`, `…/polkadot`, `…/starknet`, `…/sui`, `…/tron`, `…/tvm`, `…/lightning`, `…/stacks` | Each rail's pieces and pairings: its signed form, where H rides, and the settlement read. |

The [entry point reference](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/reference/entry-points.md)
lists every export of every entry point, and the
[API reference](https://github.com/IntegraLedger/integra-protocol/tree/main/docs/reference/api) gives each signature.

Every pairing has these members: `id`, `pattern` (its binding record, which on `x402/exact/starknet` names no binding
pattern), `data` (its data, typed `PairingData`, with `data.proves`, what a payment through it proves), `claims`
(whether what the buyer presents carries a value bound to H), `unplaced` (the option as the seller issued it), `tie`
(the ATR's binding slot), `advertise` and `read` (H into and out of the challenge), `build` (what the buyer signs, with
H in its place), `bound` (H back out of the payment), and `broadcaster` (who broadcasts what the buyer presents:
`"payer"`, which sent it before presenting it, or `"payee"`, which sends or executes it after; a payment of a type, kind
or shape the pairing does not take gets `bound`'s refusal). `build` is absent where the payer's own client builds the
payment and the package builds nothing: on `mpp/charge/nearintents`, `mpp/charge/tempo/split-memo`,
`mpp/charge/tempo/split-memo/push`, `mpp/session/hedera/stock`, `mpp/session/solana/stock`, `mpp/session/xrpl/stock`,
`mpp/subscription/solana` and `x402/upto/xrpl`; check that it is defined before you call it on a pairing taken from
`BINDINGS`. Pairings that settle on a readable rail add `reference`, `status` and, where the rail keeps H, `recover`.
EVM pull pairings add `authorizer`, the account whose signature authorises the pull.

## Pairings

Generated from `BINDINGS` by `scripts/docs-reference.mjs`, which CI runs to check this list against the registry.

<!-- pairings:start -->
78 pairings on 8 surfaces.

| Surface | Pairings |
|---|---|
| `ack` (1) | `ack/payment-request` |
| `acp` (2) | `acp/checkout/delegated`, `acp/checkout/undelegated` |
| `ap2` (2) | `ap2/checkout-mandate`, `ap2/checkout-mandate/x402` |
| `card` (6) | `card/mastercard-agent-pay`, `card/mastercard-vi/autonomous`, `card/mastercard-vi/immediate`, `card/seller-reference`, `card/visa-tap`, `card/visa-vic` |
| `mpp` (29) | `mpp/charge/card`, `mpp/charge/evm/authorization`, `mpp/charge/evm/hash`, `mpp/charge/evm/permit2`, `mpp/charge/evm/transaction`, `mpp/charge/lcp/hedera`, `mpp/charge/lightning`, `mpp/charge/nearintents`, `mpp/charge/solana`, `mpp/charge/solana/unsponsored`, `mpp/charge/stripe`, `mpp/charge/tempo/split-memo`, `mpp/charge/tempo/split-memo/push`, `mpp/charge/usdc/evm`, `mpp/charge/usdc/gateway`, `mpp/charge/usdc/solana`, `mpp/charge/usdc/stacks`, `mpp/charge/xrpl`, `mpp/session/evm`, `mpp/session/hedera/stock`, `mpp/session/lightning`, `mpp/session/solana/memo`, `mpp/session/solana/stock`, `mpp/session/tempo`, `mpp/session/xrpl`, `mpp/session/xrpl/stock`, `mpp/subscription/solana`, `mpp/subscription/stripe`, `mpp/subscription/tempo` |
| `spend-permissions` (1) | `spend-permissions/eip155` |
| `ucp` (5) | `ucp/booking/ap2-mandate`, `ucp/booking/unsigned`, `ucp/checkout/agent-signed`, `ucp/checkout/ap2-mandate`, `ucp/checkout/unsigned` |
| `x402` (32) | `x402/auth-capture/eip155/eip3009`, `x402/auth-capture/eip155/permit2`, `x402/batch-settlement/cloudflare`, `x402/batch-settlement/eip155`, `x402/batch-settlement/solana`, `x402/exact/algorand`, `x402/exact/aptos`, `x402/exact/cardano`, `x402/exact/cardano/lock`, `x402/exact/casper`, `x402/exact/ccd`, `x402/exact/eip155/eip3009`, `x402/exact/eip155/erc7710`, `x402/exact/eip155/erc7710-salt`, `x402/exact/eip155/gateway-batched`, `x402/exact/eip155/permit2`, `x402/exact/eip155/tempo-settlement`, `x402/exact/hedera`, `x402/exact/hedera/transfer-executor`, `x402/exact/lnbtc/payment-hash`, `x402/exact/near`, `x402/exact/polkadot/lcp-assets-remark`, `x402/exact/solana`, `x402/exact/starknet`, `x402/exact/stellar/precondition`, `x402/exact/sui`, `x402/exact/tron/lcp-trc20-memo`, `x402/exact/tvm`, `x402/exact/xrpl`, `x402/upto/eip155/permit2`, `x402/upto/solana`, `x402/upto/xrpl` |
<!-- pairings:end -->

Each pairing follows its LCP profile. Its `data.confirmed` says whether anything outside this package has yet shown
the form as the profile defines it; most pairings are not yet confirmed, `x402/exact/ccd` and `x402/exact/casper`
among them. The [pairings reference](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/reference/pairings.md)
gives each one's coverage, whether it is confirmed, its binding pattern, whether the binding is visible on a public
ledger, and the sentence its record states about what the payment proves.

## What it guarantees, and what it does not

**It does:**

- write an ATR's bytes deterministically, and hash exactly those bytes;
- compare hashes by their 32 bytes, in either case;
- place H, and the link to the seller's copy, where each pairing's specification provides a place;
- build what the buyer signs with H in its place, and read H back from what was signed;
- read settlement through a reader you supply, with a bounded number of calls, and answer a read that did not
  complete `unreadable`, never `failed`;
- state, for every pairing, what a payment through it proves, and never claim more. Where the buyer's approval does
  not sign H, the record says so.

**It does not:**

- decide what an ATR contains, or read the parties' content;
- check amount, payee, asset, timing or payer against the ATR's content: a discrepancy is between the parties, and the
  record is what they agreed;
- hold keys, sign, move funds, call a facilitator or fetch anything on its own;
- store ATRs: the seller and the buyer each keep their own copy;
- verify every signature it reads; each pairing's `data.proves` says what the payment shows.

## Vectors and conformance

The package ships its test vectors in `vectors/`: one JSON file per entry point or pairing, each with an `about` that
names where its expected values come from (published specification examples, standard test values, live network reads
and independent tools). They fix the ATR's exact bytes and hash, the link rule, the buyer gate's rows, and for each
pairing the placed challenge, what the payer signs, H read back and the settlement read, with the refusals they name.
The package's own tests load every file and run every row they can check; `buyer.json`'s gate rows run in the buyer
packages. The buyer packages in
[`integra-agentic-terms`](https://github.com/IntegraLedger/integra-agentic-terms) run every row of `buyer.json` and the
`buyer` rows of every other vector file, from TypeScript and from Python, at the version of this package they pin.

`profiles/` ([on GitHub](https://github.com/IntegraLedger/integra-protocol/tree/main/lcp/profiles)) holds the LCP
profiles, one Markdown file per profile, each stating its binding's rules. The profile of UCP's x402 payment handler,
[`ucp-payment-handler-x402.md`](https://lcp.integraledger.com/ucp/x402/2026-12-11) with its schema, is a
specification with no code in this package.
The documents among them that have an address are served at it, byte for byte, on `lcp.integraledger.com`: the A2A
extension at its URI, `https://lcp.integraledger.com/a2a/legal-context/v1`, and UCP's x402 payment handler at
`https://lcp.integraledger.com/ucp/x402/2026-12-11`, with its schema at
`https://lcp.integraledger.com/ucp/x402/2026-12-11/schema.json`. A dated address keeps its bytes: the handler's
specification and schema first published, at `/ucp/x402/2026-10-02` and `/ucp/x402/2026-10-02/schema.json`, stay there
unchanged.

## Versions

While the version is 0.x, a minor release may remove or rename exports and pairing ids and change a function's
arguments or answers; a patch release does not. Pin the package with a tilde range, such as `~0.8.0`, which takes patch
releases only; the [changelog](https://github.com/IntegraLedger/integra-protocol/blob/main/lcp/CHANGELOG.md) records
each release. The settler, `@integraledger/profile-facilitator`, names this package as a peer dependency with such a
range.

## Requirements

- Node.js `>=24.22.1`. CI runs the package's tests on Node.js 24.22.1 as well as on the toolchain's 26.
- ESM. TypeScript users set `"module"` and `"moduleResolution"` to `"nodenext"` (or `"moduleResolution"` to
  `"bundler"`) to resolve the subpath exports.
- Cloudflare Workers, with or without the `nodejs_compat` flag, except the TON entry point, which needs it: it uses
  Node's `Buffer`. Workers turns the flag on by default from compatibility date 2026-08-04. A bundle needs none of the
  optional peer dependencies: the package loads each with `import()`, which wrangler's bundler leaves to run time when
  the peer is not installed, and a rail whose peer is absent answers as it does in Node without it.
- Bundlers: the package declares `"sideEffects": false`, and the root builds `BINDINGS` in a call marked pure, so a
  bundle holds only the modules its imports use. A Worker that imports the core functions from the root bundles the
  core and the root's own module, and no pairing.

## Related packages

- [`integra-agentic-terms`](https://github.com/IntegraLedger/integra-agentic-terms): the buyer gate as packages for
  TypeScript, Python and MCP clients.
- [`@integraledger/profile-facilitator`](https://github.com/IntegraLedger/integra-protocol/tree/main/settler): the
  settler, an x402 facilitator (`/supported`, `/verify`, `/settle`) for the x402 pairings this package implements,
  except the three another party settles (`x402/exact/eip155/gateway-batched`, `x402/exact/eip155/tempo-settlement`
  and `x402/batch-settlement/cloudflare`).

## Contributing

See the [repository README](https://github.com/IntegraLedger/integra-protocol#readme) and
[CONTRIBUTING.md](https://github.com/IntegraLedger/integra-protocol/blob/main/CONTRIBUTING.md).

## License

[Apache-2.0](https://github.com/IntegraLedger/integra-protocol/blob/main/lcp/LICENSE).
