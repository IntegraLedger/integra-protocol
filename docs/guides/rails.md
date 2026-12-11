---
title: Rails
description: Where the ATR hash rides on each chain and on Lightning, and how each rail's settlement is read.
---

# Rails

A **rail** is where the payment settles: an EVM chain, Solana, the XRP Ledger, a Lightning node. x402 and MPP each
define how a payment is authorized on a rail, and each rail offers different fields a payment can carry: a nonce, a
memo, a note, a salt, an invoice field. This page gives, for every rail the package's x402 and MPP pairings use, the
field H rides in, the pairings that use it, and how the settlement is read. It is for a seller or settler that reads a
payment on chain: at the end you know what each rail carries and what your reader must answer. The checkout pairings
are in [Agentic checkouts](./checkouts.md).

Each rail's pieces are in their own entry point, such as `@integraledger/lcp/evm` or `@integraledger/lcp/sui`: the
signed form the payer produces, where H sits in it, and the settlement read. The pairings that use a rail are
exported from the protocol's entry point or the rail's own, as the
[pairings reference](../reference/pairings.md) lists.

The package reads each standard base64 text on a rail as padded standard base64 (RFC 4648 §4) in its canonical form
only (RFC 4648 §3.5): what the payer signs (a Sui, Cardano, Aptos, Algorand, Hedera, Solana, Stellar or Stacks
transaction, a NEAR signed delegate action, a TON message), a TON option's forward payload and the TON state init
`build` takes, and what a node answers (an Algorand genesis hash, a Hedera Mirror Node memo, NEAR function-call
arguments, Stellar event topics and values). A text whose last character before the padding has a bit set past the last
byte spells the same bytes in another form, and each reader answers it as it answers any other malformed text.

Each byte array the package returns is a `Uint8Array<ArrayBuffer>` that shares no memory with any input: the bytes
`assemble` writes, `toRawBytes` and the base64 readers, each rail's decoded fields, and the bytes each `build` hands the
payer's signer. It passes as a `BlobPart` or a `BufferSource` (to `Blob`, `Response`, `crypto.subtle` or `TextDecoder`)
as it is. The one exception is the TON cell `lcpComment` gives: it is `@ton/core`'s own `Cell`, whose `hash()` answers a
Node `Buffer`. Each function that reads bytes takes any `Uint8Array`, a Node `Buffer` included. A decoded type that a
function also reads (`Bolt11`, `ProfileCall`, `SuiTx`, `SvmTx`, `TronRaw`) takes its bytes' backing as a type
parameter: `ArrayBuffer` where the package decoded it, any backing where a function reads it.

## The forms H takes on a rail

A rail field holds H in one of these forms:

| Form | Size | Used where |
|---|---|---|
| H's 32 bytes | 32 bytes | EVM nonces and salts (the Circle Gateway batched authorization's nonce among them), the Tempo `transferWithMemo` memo, the Casper nonce, Sui's unused `Pure` input, the Stacks memo, the MPP XRPL `InvoiceID`, the Lightning invoice's description hash `h`. |
| H's LCP string, `lcp:sha256:0x…` | 77 bytes | Memos and notes: Solana, Algorand, Hedera, NEAR, Tron, TON, Concordium, the Polkadot remark, Cardano's CIP-20 message, the XRPL session memo. |
| H's low 250 bits | one felt | The Starknet nonce. |
| SHA-256 of H's LCP string | 32 bytes | The x402 XRPL `InvoiceID`. |
| H's 32 bytes, then the signer's 8-byte nonce | 40 bytes | The Stellar signed-payload precondition (CAP-40): the buyer's Soroban authorization entry's `nonce`, an XDR `int64`. |
| A value derived from the challenge id | varies | The MPP `authorization` and `permit2` charges on EVM, and `usdc` on EVM and Gateway, whose nonce, salt or memo derives from the challenge id that carries H. |

The 77 bytes of H's LCP string are the string itself. Concordium writes it as a CBOR text string of 79 bytes, 83
inside a PLT transfer's CBOR tag 24, and Cardano's CIP-20 message holds it as two strings of 13 and 64 bytes, since a
CIP-20 string holds at most 64 bytes.

A field that holds a value derived from H, such as a digest over a preimage that holds it, lets anyone holding the
ATR confirm H, but does not let anyone recover H from the chain alone. Each pairing's `pattern` says which it is:
`zeroPartyRecoverable` is true only where the chain keeps H itself. No pairing takes part of H as proof: a field too
small for H carries none of it.

This example prints the forms for one H, using each rail's own helper:

```ts
import { hash, toLcpString } from "@integraledger/lcp";
import { challengeId } from "@integraledger/lcp/mpp";
import { snNonce } from "@integraledger/lcp/starknet";
import { mppInvoiceId, x402InvoiceId } from "@integraledger/lcp/xrpl";

const h = await hash(new TextEncoder().encode("abc"));

console.log("H:                     ", h);
console.log("LCP string (memos):    ", toLcpString(h));
console.log("Starknet nonce:        ", snNonce(h));
console.log("x402 XRPL InvoiceID:   ", await x402InvoiceId(h));
console.log("MPP XRPL InvoiceID:    ", mppInvoiceId(h));
console.log("MPP challenge id:      ", challengeId(h, 0));
```

```text
H:                      0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
LCP string (memos):     lcp:sha256:0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
Starknet nonce:         0x27816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
x402 XRPL InvoiceID:    FD9AF578DE2AF5DFC44BE5821EEF4EFE048BB2268AC8F59D58162E8310A3AB73
MPP XRPL InvoiceID:     BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD
MPP challenge id:       ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0.0
```

## Rail by rail

| Rail | Entry point | Pairings | Where H rides |
|---|---|---|---|
| EVM chains (`eip155`) | `evm` | `x402/exact/eip155/eip3009`, `x402/exact/eip155/permit2`, `x402/upto/eip155/permit2` | The nonce of the EIP-3009 authorization, or of the Permit2 witness transfer, the payer signs. |
| | | `x402/auth-capture/eip155/eip3009`, `x402/auth-capture/eip155/permit2` | The escrow payment's salt, or a commitment over it with the receiver authorizer and policy, which the token authorization's nonce commits to. |
| | | `x402/exact/eip155/erc7710-salt`, `x402/exact/eip155/erc7710` | The salt of the redeemed leaf delegation; or, where the delegation signs no hash, the echoed extension only. |
| | | `x402/batch-settlement/eip155`, `mpp/session/evm` | The channel's salt. See [Channels, sessions and subscriptions](./sessions.md). |
| | | `mpp/charge/evm/authorization`, `mpp/charge/evm/permit2`, `mpp/charge/usdc/evm`, `mpp/charge/usdc/gateway` | A nonce or salt derived from the MPP challenge id. |
| | | `mpp/charge/evm/transaction`, `mpp/charge/evm/hash` | The challenge only; the payment transaction carries nothing. |
| | `x402` | `x402/exact/eip155/tempo-settlement` | The nonce of the EIP-3009 authorization the payer signs to Tempo's deposit address: a digest over the chain, the seller's address on Tempo and H. The read shows the payment reaching that address; Tempo's facilitator pays out on Tempo. |
| | `x402` | `x402/exact/eip155/gateway-batched` | The nonce of the Circle Gateway batched authorization the payer signs: H. Circle settles it in batches, and no public ledger shows it. |
| Tempo | `tempo` | `mpp/session/tempo`, `mpp/subscription/tempo` | The channel's salt, or the key authorization's witness. |
| | `mpp` | `mpp/charge/tempo/split-memo`, `mpp/charge/tempo/split-memo/push` | The memo of one `transferWithMemo` call in the payer's signed Tempo transaction: H's 32 bytes, which the challenge places as one split's memo. |
| Solana | `svm`, `x402-exact-solana`, `x402-upto-solana` | `x402/exact/solana`, `x402/upto/solana`, `x402/batch-settlement/solana`, `mpp/charge/solana`, `mpp/charge/solana/unsponsored`, `mpp/charge/usdc/solana`, `mpp/session/solana/memo`, `mpp/subscription/solana` | The one Memo instruction holding H's LCP string; on the MPP charges, Memo instructions whose data is not an LCP string are not read. An `x402/batch-settlement/solana` opening also carries x402's receiver-authorizer binding memo. On `mpp/session/solana/memo` the memo is in the channel's `open`, and on `mpp/subscription/solana` in the activation. |
| | | `mpp/session/solana/stock` | Nothing: the opening carries no H. An agreement transaction carrying H precedes it. |
| XRP Ledger | `xrpl`, `x402-exact-xrpl`, `x402-upto-xrpl` | `x402/exact/xrpl` | The Payment's `InvoiceID`: SHA-256 of H's LCP string. The blob is single-signed or multisigned: the payment is found by the payer's `Account` and signed `Sequence` or ticket, so a copy signed by another quorum, under another hash, is the same payment. The blob carries `NetworkID` as rippled requires of the option's network, none where its id is at most 1024 and that id above 1024, else `xrpl/network-mismatch`, which `build`'s `complete` also gives. |
| | | `mpp/charge/xrpl` | The Payment's `InvoiceID`: H. The blob is single-signed or multisigned, as on `x402/exact/xrpl`, and the payment is found by the payer's `Account` and signed `Sequence` or ticket. |
| | | `mpp/session/xrpl` | The `PaymentChannelCreate`'s one memo holding an LCP string: H's. The payer signs the opening, single-signed or multisigned. |
| | | `x402/upto/xrpl` | Nothing: the payer opens a payment channel itself, after an agreement on the same network, and presents the channel and its account; the read finds the channel's create. |
| | | `mpp/session/xrpl/stock` | Nothing: the channel's create carries no H. An agreement transaction carrying H precedes it. |
| Hedera | `hedera` | `x402/exact/hedera` | The signed transaction body's memo: H's LCP string. |
| | `mpp` | `mpp/charge/lcp/hedera` | The memo of the payer's signed crypto transfer: H's LCP string. |
| | `hedera` | `x402/exact/hedera/transfer-executor` | The challenge only. |
| | `mpp` | `mpp/session/hedera/stock` | Nothing: the opening carries no H. An agreement transaction carrying H precedes it. |
| Algorand | `avm` | `x402/exact/algorand` | The asset transfer's `note`: H's LCP string. The payment entry is read as the x402 facilitator decodes it and as algod decodes the bytes the facilitator submits: an entry either reader refuses, or that the two read as different signed transactions, is `avm/txn-malformed`, and the transaction id is the one algod computes, from the transaction's canonical encoding. The facilitator decodes an entry's base64 with Node's `Buffer.from(entry, "base64")`, which takes other spellings of the same bytes; `avmCarrier` reads the canonical form only (RFC 4648 §3.5). |
| Aptos | `aptos` | `x402/exact/aptos` | The challenge only. No field of a standard Aptos transfer carries H; the seller ties the payment to H when it claims it for the request. `build`'s `complete` reads the signed transaction as `reference` reads it and gives `reference`'s code for each fault: a `transaction` that is not a string is `x402/payload-malformed`; text that is not base64 of a transaction prefix that reads to the end of its fields, or that names a module, function or struct with a name that is not a Move identifier, is `aptos/tx-malformed`; a transaction over the size bound, 64 KiB decoded, is `aptos/tx-too-large`; a payload that is not an entry function call is `aptos/not-entry-function`; a call that is not the framework `primary_fungible_store::transfer` or `fungible_asset::transfer` with one struct type argument and three arguments is `aptos/not-an-x402-transfer`; and a transaction for a chain other than the option's network is `aptos/chain-mismatch`. |
| Cardano | `cardano` | `x402/exact/cardano`, `x402/exact/cardano/lock` | A CIP-20 message (metadata label 674) holding H's LCP string as two strings, `lcp:sha256:0x` and the 64 lowercase hex digits, which the signed body commits to through `auxiliary_data_hash`. A message that repeats a key, or holds a second line reading as the marker in any case or behind a byte-order mark, is refused, so every reader of the chain sees one hash. |
| Casper | `casper` | `x402/exact/casper` | The CEP-3009 authorization's `nonce`. |
| Concordium | `ccd` | `x402/exact/ccd` | The one transfer's memo: H's LCP string as a CBOR text string, which a PLT transfer wraps in CBOR tag 24. The signed transaction travels in x402's wire form, which `@concordium/web-sdk` gives as `JSON.parse(Transaction.toJSONString(tx))`. |
| NEAR | `near` | `x402/exact/near` | The `memo` of the one NEP-141 `ft_transfer` in the NEP-366 delegate action the payer signs. |
| | `mpp` | `mpp/charge/nearintents` | The challenge's `externalId`. The deposit carries nothing. |
| Polkadot Asset Hub | `polkadot` | `x402/exact/polkadot/lcp-assets-remark` | A `system.remark_with_event` holding H's LCP string with lowercase hex, byte for byte, batched atomically with the asset transfer in one signed extrinsic. |
| Starknet | `starknet` | `x402/exact/starknet` | The SNIP-9 outside execution's nonce: H's low 250 bits. |
| Stellar | `stellar`, `x402-exact-stellar` | `x402/exact/stellar/precondition` | The transaction's one signed-payload precondition (CAP-40): 40 bytes, H then the nonce of the buyer's Soroban authorization entry, signed by the buyer's key. The form is an agreement, never a charge. |
| Sui | `sui` | `x402/exact/sui` | One `Pure` input, H's 32 bytes, that no command uses. |
| Tron | `tron` | `x402/exact/tron/lcp-trc20-memo` | The TRC-20 transfer's memo, `raw_data.data`: H's LCP string. |
| TON | `tvm` | `x402/exact/tvm` | The Jetton transfer's forward payload: a TEP-74 text comment holding H's LCP string. The pairing serves `tvm:-239` (mainnet) and `tvm:-3` (testnet). The settlement BoC is read as TON deserializes a bag of cells, and each message in it as TON's action phase sends it at the configuration lcp holds for the option's network, which for both is mainnet's: bytes or a settlement message TON refuses are `tvm/boc-malformed`, an outgoing message TON would not send is `tvm/not-jetton-transfer`, a send mode other than 1 or 3, the two x402's TON scheme admits, is `tvm/actions`, and the wallet and Jetton wallet `reference` names are the addresses TON sends to. The W5 request is read as W5's `internal_signed` path reads it: its signature is the body's last 512 bits, and nothing after `has_other_actions` 0 is read. `build` refuses a state init TON deploys no wallet from: one that holds libraries, whose fixed prefix is longer than 8 bits, or whose hash, the bits of its fixed prefix aside, is not the wallet's address, and an attached value above the option's forward TON amount plus 30,000,000 nanotons, the cap of x402's TON facilitator (`@x402/tvm`) (`tvm/value-too-high`). `advertise` reads the stock server's forward payload, the cell of one zero bit, as an empty carrier. |
| Stacks | `stacks` | `mpp/charge/usdc/stacks` | The SIP-010 `transfer`'s memo: H's 32 bytes. The signed transaction is read as a Stacks node decodes it: bytes a node does not decode and serialize back to themselves are `mpp/stacks-tx-malformed`. |
| Lightning | `lightning` | `mpp/charge/lightning`, `mpp/session/lightning` | The BOLT11 invoice's description hash `h`, which the seller's node signs. |
| | | `x402/exact/lnbtc/payment-hash` | Nothing on the invoice: the ATR commits the invoice's payment hash. |
| Cloudflare (`cloudflare:402`) | `x402-batch-settlement` | `x402/batch-settlement/cloudflare` | No ledger: the request echoes H in x402's `legalContext` extension and is signed with an HTTP message signature key registered with Cloudflare, which bills off chain. |

Where a profile defines the binding, the [pairings reference](../reference/pairings.md) links it, and the profile
states the rail's rules clause by clause.

## Peer dependencies

Some rails parse or write their wire formats with the rail's own library, which the package declares as an optional
peer dependency. Install the one for each rail you use, within the range the package declares:

| Rail | Install | Range |
|---|---|---|
| Solana | `@solana/kit` | `^8.3.0` |
| Stellar | `@stellar/stellar-sdk` | `^17.1.0` |
| XRP Ledger | `ripple-binary-codec` | `~2.11.0` |
| Sui | `@mysten/sui` | `^2.31.3` |
| NEAR | `borsh` | `^2.0.0` |
| TON | `@ton/core` and its peer `@ton/crypto` | `^0.63.1` (`@ton/core`) |
| Algorand | `algosdk` | `^3.8.0` |

`ripple-binary-codec` is pinned to a patch range: install `ripple-binary-codec@~2.11.0`.

Without its peer, a rail's function gives `<rail>/peer-missing` only when it reaches the one step that must decode or
write with the peer, after every check that needs none: every other input gets the answer it gets with the peer. Every
x402 pairing's option filter reads its options without the peer, so `pairingOf`, `read` and `advertise` need none:
Algorand reads its address text and TON its raw addresses, and TON's `advertise` writes the comment's BoC itself,
decoding only a forward payload the offer holds in other bytes. Algorand's `bound` and `reference` need no peer. The
other functions read or write the transaction with the peer and check everything else first: TON reads a BoC's base64,
size, layout and CRC32C before `@ton/core` decodes its cells; Sui's `build` writes its request without `@mysten/sui`,
and its `complete` decodes the signed transaction; and the Solana `build`s check every input, a blockhash the choice
gives included, before `@solana/kit` writes the message. A `status` or a locate reads as it does with the peer and gives
the same answer, after the same calls, wherever it decodes nothing with the peer; a step that must decode with the peer
makes a `status` `unreadable`, or a locate's search incomplete, when it is reached, after the reads before it.
Of the reads, Stellar's `status` and `stellarLocate` decode only a transaction that succeeded (a search that lists no
candidate decodes none), Sui's `status` only a present transaction's bytes that hash to the digest, and TON's `status`
decodes the cells it reads itself and compares raw addresses, without `@ton/core`. Every other rail needs nothing more than the package.

## Reading settlement

Which read comes first depends on who broadcast the payment. Each pairing's `broadcaster(presented)` answers
`"payer"` where the payer sent it before presenting it, so the seller reads the landed payment, and `"payee"` where the
seller sends or executes what the payer presents, then reads its settlement; the [pairings page](../concepts/pairings.md#who-broadcasts)
lists the pairings that answer by the kind of payment.

`status(ref, reader, query)` reads a payment, or an agreement, through a **reader** you supply: an object with a few
read-only calls against one network's endpoint. The package makes those calls and nothing else, so the endpoint, the
credentials, the timeouts and the retries are yours. Each `status` makes a bounded number of calls. `query` names the act
asked about (`payment` or `agreement`) and the finality asked for, one of the rail's marks below, and, where you have
them, the search position an earlier `pending` answer returned (`search`) and other acts under the same H (`others`),
which `status` never settles on. The read starts from the position at issue the reference states (`ref.position`), which
the pairing's `reference` takes from the option the payment answers, as the seller issued it; a reference with none is
read with no position ([read-status](../../lcp/profiles/read-status.md) rules 4 and 18).

`status` answers `settled`, `pending`, `failed` or `unreadable`. Every answer but `settled` carries one reason of the
closed list the [read-status profile](../../lcp/profiles/read-status.md) states (rule 12):

| State | Reasons |
|---|---|
| `pending` | `agreement-unshown`, `below-mark`, `instrument-live`, `search-incomplete`, `absence-unproven`, `not-found` |
| `failed` | `instrument-unused`, `instrument-consumed`, `transaction-failed`, `before-position` |
| `unreadable` | `history-gap`, `transport`, `unparseable`, `too-large`, `chain-mismatch`, `position-mismatch` |

With it the answer gives the transaction it names, with its ledger position and the mark it read, and the foreign items
it met: transactions that carry H and are not the act asked about, each with its reason. A `failed` answer also gives
`through`, the head the read reached, to which its absence is proven; a `pending` answer gives `rangeLeft`, `true` while
its search has range below the head it reads to that it has not read, and `false` once it is read to that head, so a
caller tells a search catching up from one that waits at the head. Match on these names: no other reason is answered.
The profile's rules choose the answer from what the rail's read observes, which the paragraphs below describe rail by
rail. Four of them shape every rail's answers. An act the read finds decides first: where the payer's own signed act
carries H, it is the act wherever it lies, before the position at issue included, and no reason of `failed` is answered
beside it (rule 16). `failed` comes only from a read at the rail's final mark; below it, the same facts answer
`pending`, `below-mark`. Where the payer's own signed act carries H, `failed`, `before-position` included, also needs
the search for H read whole, and proving absence (rule 25): a search proves it only where no read of it can come back
with less than the ledger holds, as a read of state or of a block cannot, and never through a listing that a node
behind the head, or an index that leaves an entry out, can answer short without saying so. Each rail's paragraph below
says which of its searches prove absence. On a rail whose search proves none, where the paragraphs below say a read
finds the single-use value lapsed (`instrument-unused`), consumed by another act (`instrument-consumed`) or consumed by
a failed transaction (`transaction-failed`), or consumed at or before the position at issue (`before-position`),
`status` answers `pending`, `absence-unproven` once the search is read whole, and `pending`, `search-incomplete`
before, with the search position where the next call resumes. An act of the payer that carries H and pays the option's payee is the act under
whatever single-use value it spends, a retry under another one among them, and settles with `presented` `no` (rule 7).
And an absence is `not-found` only where the reader shows it holds the history the payment would be in; otherwise it is
`unreadable`, `history-gap`. Given no position, a read finds the act where it can but proves absence only by reads of
state, so an absence nothing else proves is `pending`, `absence-unproven`; a position above the reader's final head is
`pending`, `search-incomplete`, with range left; and a position whose block the reader serves under another hash, where
the read holds the position to the ledger, is `unreadable`, `position-mismatch`, unless the act is found
(rules 16, 18 and 19).

At coverage `none`, where nothing the payer signs carries H, a payment is `settled` only after the agreement it follows,
which the seller states in the offer's `legalContextAgreement` ([x402](./x402.md#the-agreement-a-payment-follows),
[MPP](./mpp.md#the-agreement-a-payment-follows)). One at or before it is `failed`, `before-position`. Where the offer
states none, or the read does not show the one it states, or cannot order the two, the answer is `pending`,
`agreement-unshown`, naming the payment found (rules 7 and 16). The position at issue places no payment.

A reader that throws or times out never makes a payment failed: a rejected read of the transaction makes `status` answer
`unreadable`, with the reason `transport`, or, where the reader rejects with lcp's `ReaderError`, `too-large` for its
kind `too-large` and `unparseable` for its kind `malformed` (on EVM chains and the XRP Ledger, `history-gap` for its
kind `history`). A later read can settle it; a rejected read of a finality mark counts as that mark not reached. On EVM
chains and Tempo, a reader answer that is not a receipt (a `status` of 0 or 1, a bigint `blockNumber` and a list of
logs), or a receipt holding a log that is not an object with a string `address`, an array of string `topics` and a
string `data`, makes `status` answer `unreadable`, `unparseable`, and `recover` refuses it as `evm/unreadable` or
`tempo/unreadable`, the code its rail gives a failed read.
A reader that declares a network other than the reference's makes `status` answer `unreadable`, `chain-mismatch`, with nothing read,
so no later read through it settles the payment. The package compares only the `network` a reader declares and never
asks its endpoint which network it serves, so a reader declares its endpoint's own: one that declares the payment's
network over another network's endpoint finds nothing, and where a verdict rests on a point it reads, such as a head,
ledger, slot or round, it can read the single-use value as lapsed (`instrument-unused`) for a payment that landed.

A reference `status` cannot check is `unreadable`, `unparseable`, with nothing read, and no later read through it
settles the payment:

- On `x402/exact/eip155/erc7710-salt`, `x402/auth-capture/eip155/eip3009`, `x402/auth-capture/eip155/permit2`,
  `x402/batch-settlement/eip155`, `mpp/charge/evm/authorization` and `mpp/charge/usdc/evm`, whose `reference` always
  names the log carrying H or its commitment: a reference without a well-formed log of that event, since the hash
  cannot be checked.
- On the EVM rails and Tempo: a reference whose transaction is not a 32-byte hash, whose binding log or transfer log is
  not of the form its pairing writes, or whose `position`, the position at issue its `reference` takes from the option
  or challenge, is not a block number (a bigint at or above 0) and a 32-byte hash. `x402/exact/eip155/eip3009` and
  `x402/exact/eip155/tempo-settlement` read H and the token from the reference's `h` and `asset` rather than its binding
  log, so an `h` that is not a 32-byte hash or an `asset` that is not an address reads the same;
  `mpp/charge/evm/transaction` and `mpp/charge/evm/hash` read the token from the reference's `asset`, which their
  transfer log names, so an `asset` that is not an address reads the same.
- On an MPP EVM or Tempo session or a Tempo subscription: a reference whose `opens`, `opened`, `closes`, `accessKey` or
  `revokes` is not of its form, that names none of the keys its own pairing writes for the opening or the close, or that
  names a key another of the three writes (see [Channels, sessions and subscriptions](./sessions.md)).
- On Casper, Concordium, Starknet, Tron, TON, the XRP Ledger, NEAR, Stacks, Cardano, Aptos, Sui and Stellar, and in the
  XRP Ledger session close read: a reference that lacks a field `status` compares the landed payment with, or holds it
  malformed, such as a hash without the `0x` its pairing writes or an address in another encoding; and one whose
  transaction id on Tron, Cardano, Algorand, Aptos or the XRP Ledger, first or last valid round on Algorand, sender on Aptos,
  digest on Sui, request body hash on TON, or asset, recipient, nonce, payload or expiration ledger on Stellar, is
  malformed.
- On the XRP Ledger and Stellar, a reference whose position at issue is not a ledger index or sequence with a ledger hash
  in the ledger's own spelling.
- At coverage `none`, a reference whose `agreement` is not exactly a `transaction` or a `position` in the ledger's own
  spelling.

Hex digits in a hash or a hex address read the same in either case, but for an EVM address whose letters mix cases,
which must be its EIP-55 checksummed spelling, else it is malformed; and the hash of a position at issue, which reads
only in its ledger's own spelling, the one an option states it in. A NEAR account id and a Stacks address read only as
their pairing writes them.

`status` reads the settlement of the presented transaction. On Tron and NEAR, `reference` takes the token from
that transaction, so `status` reports the settlement on the contract the transaction called; on Stacks the reference
names the origin, the nonce it signed and the challenge's recipient, and no contract, and on Solana
the reference names no token: confirming that it is the token the challenge named is the seller's check.

On EVM chains and Tempo, a block above the `finalized` mark can be replaced, by one in which the same transaction
succeeds or holds other logs. So what `status` reads from a receipt (a revert, or no authorization use, transfer,
binding log, receive-policy guard, Permit2 nonce use or open call where the pairing looks for one) can decide a
`failed` answer only when the receipt's block is at or below the reader's `finalized` mark. A failed result read above
it, or where that mark cannot be read, is `pending`, `below-mark`, and a later read gives the verdict. An EVM
`recover` (`x402/exact/eip155/eip3009`, `x402/exact/eip155/tempo-settlement`, `x402/exact/eip155/erc7710-salt`,
`x402/exact/eip155/permit2`, `x402/upto/eip155/permit2`, `x402/batch-settlement/eip155` and `mpp/session/evm`) places by the same mark a revert and
each verdict it reads from the receipt, the settle call it finds with the receipt's `Transfer`, or Permit2's nonce
bitmap at the receipt's block (`evm/no-authorization-use`, `evm/no-leaf`, `evm/no-channel-created`,
`evm/no-permit2-settle`, `evm/nonce-not-used`, `evm/ambiguous`, and `evm/no-open-call` for an open call whose receipt
holds no `Transfer` from its payer): the verdict at or below it, and `evm/not-final`, a read to repeat, above it or
where it cannot be read. A transaction whose own call is not an escrow open call is `evm/no-open-call` on every read,
since its calldata is its own. A Tempo `recover` (`mpp/session/tempo` and `mpp/subscription/tempo`) places a revert,
`tempo/open-not-found`, `tempo/no-witness` and `tempo/ambiguous` by the same mark, with `tempo/not-final` above it or
where it cannot be read. Settled answers, and the hash a `recover` gives, are not held to the mark: they carry the mark
they reached, or none.

On Solana a block at `confirmed` has been voted on by a supermajority of the cluster but can still be replaced, and a
transaction in it can land in another block and execute otherwise; a block at `finalized` has reached maximum lockout.
So a Solana `status` takes a verdict that rests on how the transaction executed, an error (`err`) or no token or SOL
transfer among its instructions and inner instructions, only from the read at `finalized`, the one mark. A transaction
met at `confirmed` alone is `pending`, `below-mark`, and a later read gives the verdict. What rests only on the signed
message, which the signature fixes, holds from a read at either commitment: a message the payer did not sign, or no
single `open` or `top_up` payment-channels instruction, is not the act asked about. An
account a transaction takes from an address lookup table, such as an inner instruction's program, is read from the
addresses the landed transaction's tables loaded (`SvmLanded.loaded`, `getTransaction`'s `meta.loadedAddresses`), so no
table is read; a landed answer whose loaded addresses are not 32-byte keys in exactly the numbers the message's lookups
name, or repeat a static key or each other (the runtime refuses a transaction that loads one account twice), reads as
`unreadable`. The Solana `recover`s and `fetchPresented` read an error by the same rule: `svm/err` from the read
at `finalized`, and `svm/not-final`, a read to repeat, from the read at `confirmed` alone.

On Stellar the payer signs an authorization entry for the transfer, not the transaction that carries it, and a
transaction that fails leaves the entry unused. The reference names no transaction: `status` finds the agreement by a
search of the buyer's acts, `getEvents` on every contract for the buyer's SEP-41 `transfer` events, from the issue
ledger, the position at issue the option states in `extra.legalContextPosition`, which `reference` takes from that
option into the reference's `position`, that ledger included, through the latest closed ledger, which `getLatestLedger`
gives first, each candidate transaction read whole with `getTransaction`. A page whose `latestLedger` is below that first
read, or a `NOT_FOUND` whose `latestLedger` is below the ledger the event places the candidate in, shows the RPC behind
what the read asks and ends the search there, `history-gap`: at the position the call began from the answer is
`unreadable`, `history-gap`, so you read again through another RPC, and after the search moved on it is `pending`,
`search-incomplete`, at that read. It settles on every transaction of the buyer's under H that consumed an entry's
nonce under the five checks of the profile
[`x402-exact-stellar-precondition`](../../lcp/profiles/x402-exact-stellar-precondition.md), the one presented or
another, with `presented` `no` where it is another. The value is read lapsed where the latest closed ledger is above
the entry's expiration ledger. `getEvents` is a listing an RPC can answer short without saying so, and no run has yet
shown that an event search with no contract named holds every act of the buyer, so the search proves no absence: read
through to the latest closed ledger, every answer the read would decide as `failed`, `before-position` included, is
`pending`, `absence-unproven`, at its position, from which the next call reads on, and so is a nonce it finds
unconsumed before its expiration ledger, never `instrument-live`. Proving no absence, the
read does not hold the position at issue to the ledger by its hash. The reader's `events` takes `fromLedger` through `toLedger`, both
inclusive. Stellar RPC's `getEvents` treats `endLedger` as exclusive and takes a cursor or a ledger range but not both,
so a reader over it sends `startLedger: fromLedger` and `endLedger: toLedger + 1` on the first page and only the cursor
after that, returns a `cursor` while pages remain (until `getEvents` has scanned through `toLedger`, or through its own
`latestLedger` where that is lower), even when a page holds no events, and keeps only the events through `toLedger`,
since a cursor page can scan past it. Each page also returns `getEvents`' `oldestLedger` and `latestLedger`; an RPC
whose oldest ledger is above the search's start is `unreadable`, `history-gap`. Where the option states no position, the
search lists the buyer's acts from the oldest ledger the RPC holds, at most ten pages a call, across calls: it calls
`events` from ledger 1, then from the `oldestLedger` of the answer. Stellar RPC refuses a start below the oldest ledger it
holds, naming the range it holds, so a reader answers that refusal with no events and that range. Before it, `status`
looks up the transaction you name as `transaction` in the reference, by its hash, or, where the listing has more than
10,000 ledgers to read, the buyer's acts in the latest 10,000. It proves no absence either.

On the XRP Ledger `status` looks the presented transaction up by its hash, reads the payer's sequence number or ticket,
and searches the payer's `account_tx` from the issue ledger, the position at issue the option states, to the latest
validated ledger, or, once the payment can no longer land, to the ledger validated when the read first saw so, which each
position of the search carries. Where it finds no act that settles, it asks for the issue ledger (`ledger`, by its
index): another hash than the option states is `unreadable`, `position-mismatch`, and a server that does not hold that
ledger proves no absence from it. Where the option states none, it searches from the earliest ledger `complete_ledgers` holds with no gap
to the latest, and proves no absence: a payment that lapsed, or whose sequence number another transaction took, is
`pending`, `absence-unproven`, never `failed`.

On Sui, a node keeps only recent history, so an absent transaction can be one the endpoint has pruned.
`suiStatus(ref, reader, query)` reads from the position at issue the reference states (`ref.position`), the checkpoint
from which you need history, which the option states, as issued, in `extra.legalContextPosition`, such as the latest
checkpoint when the payment is requested, and which `reference` takes from that option. It reads an absent transaction as lapsed (`instrument-unused`) only when the
epoch is past the transaction's bound and the endpoint holds transactions from that checkpoint or earlier. Where the
endpoint does not hold them, the answer is `unreadable`, `history-gap`; where the epoch is not past the bound, an absent
transaction can still land, but no read shows that it has not landed, and the answer is `pending`, `absence-unproven`
once the search for H is read whole. The search for H reads the sender's
transactions between two checkpoints, a listing the endpoint can answer short without saying so, so it proves no
absence: read to the last checkpoint the endpoint states, a lapse, or a transaction found by the digest that is not the
act, is answered `pending`, `absence-unproven`, never `failed`, at that checkpoint, from which the next call reads on.
A range that ends before the checkpoint the search asks from shows the endpoint behind it, `history-gap`. A
transaction that sets no maximum epoch can execute in any later
epoch: `reference` records it with a null `untilEpoch`, and `suiStatus` never reads it as lapsed.

On Cardano, a recent block can still be rolled back. `cardanoStatus(ref, reader, query)` counts a transaction's
confirmations up to the ledger's security parameter, read from the endpoint's genesis, which is the final mark, and
reads the body's TTL as passed only when the block that many blocks below the tip is at or past its TTL slot, so a
rollback above that depth leaves a payment that landed pending, never failed. The ledger takes a transaction only in a
slot below its TTL (`invalid_hereafter`), so the TTL slot is the first in which it cannot land. The search for H lists
the transactions of the payer's payment credential through the indexer, a listing that can answer short without saying
so, so it proves no absence: read to the tip, every answer the read would decide as `failed`, `before-position`
included, is `pending`, `absence-unproven`, and an indexer behind the range it is asked for ends the search,
`history-gap` ([`x402-exact-cardano`](../../lcp/profiles/x402-exact-cardano.md), rules 19 and 20).

On Aptos, the ledger takes a transaction only while its time, in whole seconds, is below the transaction's
`expiration_timestamp_secs` (the prologue's `timestamp::now_seconds() < txn_expiration_time`), so that second is the
first in which it cannot commit. `aptosStatus(ref, reader, query)` reads the sender's transaction at the signed sequence
number; where there is none, it reads the sender's account, whose sequence number and ledger timestamp come in one
answer. A number the account has passed was consumed by a transaction the lookup did not return (`pending`,
`search-incomplete`); one it has not passed
is lapsed (`instrument-unused`) once that answer's ledger timestamp, in whole seconds, is at or past the reference's
`expiresAt`, and live (`instrument-live`) before. Where the option states a position at issue, which the reference
carries (`ref.position`), either verdict needs the history: where the endpoint's oldest version is above that position,
the answer is `unreadable`, `history-gap`, and where the position is above the latest version, `pending`,
`search-incomplete`, with range left. Where the option states none, the account's state decides, as a read of state.

On NEAR, `status` reads the payer's access-key nonce at the final block and at the latest head, and searches the changes
of every access key of the payer's account, each read through the transaction that carried it: one a
`transaction_processing` cause names, or, for a change a receipt caused, as a relayed delegate action's nonce change
is, the transaction `EXPERIMENTAL_receipt_to_tx` reads it back to, or a transaction the read read, such as a settler's
hint, whose outcome lists that receipt. A change no read names ends the search there, `history-gap`, so you read again
through a node that reads receipts back. Every act of the payer carrying H to the payee is the act: a NEP-366 delegate
action or a transaction of the payer's own, whatever its key or nonce, whose `ft_transfer` or `ft_transfer_call` memo
is H, whatever other actions it holds; an `ft_transfer_call` moved what its chain resolved with, marked `partial`, read
from its receipt's result where it is that receipt's last action and otherwise from its own callback's, which the
receipts the token's receipt made name. `recover` reads H back from that act by the same rule. No
run has yet shown that the changes of every key show every act of the account, so the search proves no absence: read
to the latest head, every answer the read would decide as `failed`, `before-position` included, is `pending`,
`absence-unproven` ([`x402-exact-near-memo`](../../lcp/profiles/x402-exact-near-memo.md), rules 5, 7 to 9).

On the rails in the table below, a verdict that a payment will never land rests on a reference point: a head time, a
ledger, a confirmed nonce, a final height, a chain tip or the context slot of a read of a Solana message's lapse. The reference point is
read before the lookup it judges, and
a lookup shows the payment absent only up to the point its own source had reached. So the reader's answer names that
point, in the answer itself or read from the source that answered before the lookup, and the verdict needs it at or
past the reference point. A payment that lands between the two reads stays pending, never failed. A lookup whose
source names a point behind the reference point, as one node behind a load-balanced endpoint can, shows that source
behind, and is never read as absence. On Tron (a lookup's time below the solidified head) and Stellar (an events page's
`latestLedger` below the ledger read first) it ends the read, `unreadable`, `history-gap`, at the call that begins
there, so you read again through another source; on Solana a node below the reference point refuses the page, and the
read ends by that refusal's reason. On Tron a lookup whose answer names no point reads no value. On NEAR, Cardano and
TON the answer read through a source behind stays `pending`: NEAR reads the delegate lapsed only from a key read at a
block past its `max_block_height`, Cardano's lookup counts as read whole only where the slot it names reaches the tip
read first, and TON reads a lapse at the final mark only where the index's stated finalized block is past the
request's validity. A later read, once that source has caught up, gives the verdict. The rule governs the reading of a
lapse (`instrument-unused`) on Tron, TON, Stellar, NEAR, Cardano and Solana. On each of them but Solana the search for H
proves no absence (rule 25), so a lapse read is answered `pending`, `absence-unproven` once the search is read whole, and
`pending`, `search-incomplete` while it has range left. Aptos needs no
second point: the account's sequence number and the ledger timestamp it is judged by come in one answer. Stacks reads
no absence this way: its read holds the
origin's nonce, read by the Stacks node in the state of the chain tip's block, so a nonce not consumed there is
`instrument-live`, and one consumed whose transaction no lookup finds is `search-incomplete`, never `not-found`. On
Solana neither the listing nor a lookup proves absence: `getSignaturesForAddress` names no slot, so the read asks each
of its pages with `minContextSlot` at or past the reference point, and a node below it refuses the page (JSON-RPC error
-32016) rather than list from below it; but a node at or past it can still list less than the ledger holds, so a lapse
is read, and absence proven, only from the chain's blocks, where the option states a position (the Solana `status`
paragraph below). A durable nonce read moved with no transaction found is `pending`, `search-incomplete`, never `instrument-consumed`.

| Rail | The reference point, read first | What the answer that finds nothing names |
|---|---|---|
| Tron | the latest solidified block's time | `{ notFound: true, timestamp }`: the time of the latest block at the lookup's level on the node that answered |
| TON | the masterchain head's `gen_utime` | `indexed()`: the index's statement of a finalized masterchain block through which it holds every block, with its `gen_utime`, on which the expiry read decides |
| Stellar | `getLatestLedger`, read before the events search | each events page's `latestLedger` |
| NEAR | the final block height | the key read's `blockHeight`, `view_access_key`'s `block_height` |
| Cardano | the chain tip's slot | `{ notFound: true, slot }`: the slot of the latest block the indexer that answered held |
| Solana | the highest of the latest head's slot and the context slots of the single-use value's reads, made before the search: the durable nonce account's `getAccountInfo` | nothing: each `getSignaturesForAddress` page of the search is asked with `minContextSlot` the reference point, which a node below it refuses |

On TON, `status` counts only a Jetton transfer that a run of the payer's W5 wallet sent, since W5 checks the
signature before it sends anything; an equal transfer body executed any other way never settles: an installed
extension's Jetton transfer or plain comment carrying H, and a run's plain comment carrying H, are named as foreign
items. TON delivers every internal message, so a run whose Jetton transfer the index gives as taken by no transaction
has not shown that the index holds the history its result is in: the search reads past it and its position carries
it, so each call reads it again, and it ends the search, `history-gap`. The call whose list meets the run answers
`pending`, `search-incomplete`, where it moved the search on; every later call reads the run again before its list and
answers `unreadable`, `history-gap`, whatever landed since, until the index records the delivery, and you read again
later, or through another index, from the position of the last `pending` answer. Its lapse is the
expiry read of the profile [`x402-exact-tvm`](../../lcp/profiles/x402-exact-tvm.md) (rule 6): the wallet's state, its
transactions linked back to the position, and the index's statement of the blocks it holds. A listed transaction
missing a member the read takes, or a link that does not hold, ends the search, `unreadable` at the call that begins
there, never `pending` for ever. A search read to its end gives the position it reached, from which the next call reads
what landed since and the transactions it carries. That an index lists whole is not yet shown by a run, so the search
proves no absence: read to its end, every answer the read would decide as `failed`, `before-position` included, is
`pending`, `absence-unproven`.

| Rail | Reader | Its calls | Marks (a settled answer carries the one it reached) |
|---|---|---|---|
| EVM chains, Tempo | `EvmReader` | `eth_getTransactionReceipt`, `eth_getBlockByNumber` for the `safe` and `finalized` marks, `eth_getTransactionByHash`, `eth_call` at a block number; and, where the reader gives them, `eth_getLogs` over a block range (without it a read that needs a search answers no `failed` that rests on one, but by the block walk of the profile `eip155-block-walk`, which needs none) and `eth_getBlockByNumber` for a block's timestamp (without it no lapse is read) and its hash, to which a read that would prove absence from the position at issue holds that position | `latest`, `safe` or `finalized` |
| Solana | `SvmReader` | `getTransaction` at a commitment, with encoding `base64` and `maxSupportedTransactionVersion: 1` (asked with 0, a node answers a version-1 transaction with an error, and a version-1 payment never reads settled), `{ notFound: true }` where the node answers null, `getSignaturesForAddress`, with the `minContextSlot` the search names on each page, `getFirstAvailableBlock` (read only by the stock session's read, at coverage `none`), `getAccountInfo` at `finalized` and at `confirmed` for a durable nonce account; `getSlot` at a commitment; and `getBlock` at `finalized` with `transactionDetails: "full"`, encoding `base64` and `maxSupportedTransactionVersion: 255`, `{ noBlock: true }` where the node answers it holds no block at the slot, by which the read walks the chain's blocks | `finalized`, the one mark |
| Stellar | `StellarReader` | `getNetwork` (the passphrase), `getLatestLedger`, `getTransaction`, `getEvents` on every contract for the buyer's SEP-41 `transfer` events, with each page's `oldestLedger` and `latestLedger`, and optionally `getLedgerEntries` of an account (its sequence number) | `finalized`, the one mark |
| XRP Ledger | `XrplReader` | `server_info`; `ledger` by index, for its hash; `tx` by hash, within a ledger range where one is given; `account_tx` of the payer, forward and binary, a page at a time; `account_info` and `ledger_entry` (a `Ticket`, a `PayChannel`) at a named ledger | `validated`, with the ledger index |
| Hedera | `HederaReader` | the Mirror Node's transaction by id, where a rejected duplicate or a node due-diligence failure (`INVALID_NODE_ACCOUNT`, `INVALID_PAYER_SIGNATURE`) leaves the id free for the transaction itself; its newest block (`newestBlock`), whose end is its latest consensus timestamp. Where the reference states a position, a mirror block as the option states it, the block it names by number (`blocks`), whose `hash` must be the one the position states and whose end is the read's start, and the walk of the search for H: the block that ends at or before a timestamp (`blockEndingBy`), blocks by number, 100 a page (`blocks`), and every transaction in a range, a page at a time (`transactionsIn`), each block's listing held to its `count`, taken from a page that also lists the block after it, which shows it whole against a replica behind and an index that leaves an entry out, so the walk proves absence, to the end of the block before the newest, or, once the id can land no more, before the newest it had read by then, at most 16 reads a call, the search position carrying the walk. Where it states none, the listing: its oldest consensus timestamp (`oldest`); an account's transactions, a page at a time, each page naming as well the account of a witness; the account creations at or before a consensus timestamp (`created`) and the newest transaction at or before one (`newest`), from which the listing takes its witnesses, a creation and then the transaction at the latest timestamp: a page that lists a witness's transaction shows that the replica answering it reached that transaction, which is how far the search's position moves, and nothing of a row the replica left out, so the listing proves no absence | `consensus`, with the consensus timestamp |
| Algorand | `AvmReader` | the Indexer's transaction by id with its `current-round`, read first; where the reference states a position, as the option states it, algod's `last-round` (`GET /v2/status`) and its blocks by round, `format=msgpack`, the bytes as algod sent them and `null` for its 404 (the search for H: the walk from the position, held to the ledger by the hash the next round's block names, to the head, or, once the id can land no more, to the head read then, each block held to its round, its genesis hash and its recomputed transaction commitment, which proves absence; an archival algod for a walk older than about 1,321 rounds, and no cap below the largest block); where it states none, an account's transactions by round range, a page at a time (the search for H: an index's listing, which an Indexer can answer short without saying so, so it proves no absence, and a page from an Indexer behind the round it asks ends it, `unreadable`, `history-gap`, where the call began there) | `final`, with the confirmed round |
| Aptos | `AptosReader` | the ledger info (`GET /v1`), read first; the block that holds a version (`GET /v1/blocks/by_version`): its `block_hash`, which holds the position at issue to the ledger, and, for an agreement stated by its position, its `last_version`, which bounds the payment; the transaction by hash; the sender's transaction by sequence number, with the ledger timestamp of its answer; the sender's account | `committed`, with the version |
| Cardano | `CardanoReader` | the security parameter from the endpoint's genesis; the chain tip, read first; the slot of the block at a height; the output an input names, with the transaction that spent it; the transaction by id, with the indexer's latest slot when it holds none; the addresses that hold a transaction's inputs; a payment credential's transactions, by page | counts of confirmations, the final one the ledger's security parameter |
| Casper | `CasperReader` | `info_get_transaction`; the newest executed block; the lowest block whose state the node serves; the token's `used_nonces` item with `state_get_dictionary_item` at a block's state root; a block's executed transactions, a page at a time | `finalized`, with the block height |
| Concordium | `CcdReader` | gRPC `GetConsensusInfo`, `GetBlockInfo` at a height, `GetAccountInfo` at a height or the latest head, `GetBlockItems` at a height, `GetBlockItemStatus` | `committed` or `finalized` |
| NEAR | `NearReader` | `EXPERIMENTAL_tx_status` by hash and the signer's account, with each receipt's outcome, the receipts it made (`receipt_ids`), and, from `receipts`, its actions and data ids, the final block height, `view_access_key` at final and at the latest head with its `block_height`, `changes` for every key of an account, each change's cause, and `EXPERIMENTAL_receipt_to_tx` for a change a receipt caused, where the node reads it back | `final` when the status is `FINAL` and the change is at or below the final height, else `optimistic` |
| Polkadot Asset Hub | `PolkadotReader` | `polkadot-rest-api`'s extrinsic by block and index, a block's raw extrinsics, the finalized head and the latest head, the account's nonce at the finalized block or the head (`/accounts/{account}/balance-info`); the hash of the block at a height (`chain_getBlockHash`), by which the read reads each block of its search; the runtime a block executed under, read at its parent, and the runtime after a block, read at the block itself: its version (`state_getRuntimeVersion`), its code hash (`state_getStorageHash` of `:code`) and its metadata (`Metadata_metadata_at_version` 16, else 15, where its `Metadata` API is at version 2 or later, else `state_getMetadata`), by which the read decodes each extrinsic; and `TaggedTransactionQueue_validate_transaction` through the JSON-RPC endpoint's `state_call` | `finalized` or `head` |
| Starknet | `StarknetReader` | the newest `ACCEPTED_ON_L1` and `ACCEPTED_ON_L2` blocks, the `block_hash` of the block the position at issue names (`starknet_getBlockWithTxHashes`), which holds the position to the ledger, `is_valid_outside_execution_nonce` on the payer's account at a block, the hash of the class that account runs at a block (`starknet_getClassHashAt`), `starknet_getEvents` on the asset a page at a time, `starknet_getTransactionReceipt` with its events, `starknet_traceTransaction` | `ACCEPTED_ON_L2` or `ACCEPTED_ON_L1` |
| Sui | `SuiReader` | the transaction by digest, with the current epoch and the first checkpoint the endpoint holds transactions from; the sender's transactions between two checkpoints, a page at a time (the search for H) | `executed` or `final`, with the checkpoint |
| Tron | `TronReader` | the latest solidified block, read first; `gettransactioninfobyid` at the solidified or head level, with the node's latest block time at that level when it finds nothing; `gettransactionbyid`; blocks by range (`getblockbylimitnext`) and by number (`getblockbynum`) at a level, the block at the position at issue, where a search begins there, among them | `solidified` or `head` |
| TON | `TvmReader` | the masterchain head, read first; the index's statement of the blocks it holds; Toncenter's transactions by message body hash (the signed W5 request's); the wallet's state and its transactions by account, each with its predecessor and the account's state before and after it; by message hash (the Jetton transfer a run sent, then the `internal_transfer` it led to) and by hash; and `runGetMethod`'s `get_wallet_data` and `get_wallet_address` | `confirmed` or `finalized` |
| Stacks | `StacksReader` | the chain tip's Stacks height, index block hash and Bitcoin height (`GET /extended`), read first; the reference's transaction by id with its events and bytes, a hint; the account's nonce in the state of the tip block and of the block the position at issue names, read by the Stacks node (`/v2/accounts/<principal>?tip=<index block hash>`, the hash with no `0x`, since the node answers any other text from its latest block); the origin's last executed nonce the API indexed at a height; the lookup by origin and nonce, or for nonce 0 a scan of the origin's transactions; a block's transactions, the lookup's fallback; the Bitcoin height of the burn block of the tenure after a block's | `block` or `bitcoin` |

On EVM chains, a reader rejects with `ReaderError` and one of the kinds `timeout`, `too-large`, `transport`, `malformed`
or `history` (the endpoint does not hold the range or block asked for). The other rails' readers may reject with it too,
as each interface's documentation states. An `XrplReader` rejects with the kind `history` where the server refuses a
call for ledgers it does not hold: rippled on API version 2 answers `account_tx` from a ledger below those it holds with
`lgrIdxMalformed`, and the read answers `unreadable`, `history-gap`, so you read again through a server that holds them.
The [seller guide](./seller.md#the-whole-flow) builds an `EvmReader` from one receipt and reads a settlement through it.

A Solana message lives until its recent blockhash's validity ends: it can land only in the 151 blocks after the blockhash's own block, unless it
uses a durable nonce: its first instruction is the System program's `AdvanceNonceAccount`, naming a writable nonce
account as a static key, the `RecentBlockhashes` sysvar and the nonce authority as a signer, and its blockhash field
holds the nonce value. Such a message lands only while the nonce account holds that value. Its reference records
`nonce`, the account and the value, and an empty `blockhash`. The sysvar may come from an address lookup table: the
runtime resolves it and checks it when `AdvanceNonceAccount` runs, and the reference records the nonce the same way. A
durable message names its nonce account as a static key (SIMD-0242), so `bound` and `reference` refuse a message whose
`AdvanceNonceAccount` takes its nonce account from a lookup table with `svm/nonce-account-not-static`.

A Solana `status` (`svmStatus`, `svmChannelStatus`, and each Solana pairing's `status`) reads one mark, `finalized`. It
reads a durable nonce's account at `finalized` and at the latest head first; a blockhash message's value it reads from
the blocks it walks (below), never from `isBlockhashValid` or a slot count: a skipped slot adds no block. It then searches for H in the memo-carrying signatures of the buyer's own account, which
every transaction the buyer signs loads, never the fee payer's, from the position at issue, the slot the option (or
challenge) states as issued, which `reference` gives with that slot's blockhash, to the latest head
(`confirmed`, which is no mark), 10 pages of 1,000 and 50 candidates a pass, each page asked with `minContextSlot` at or
past every slot the value was read at, so a node that has not reached each slot at which a blockhash message can still
land refuses the page. Each
page after a range's first is asked below the signature listed before the last one and must list that one first: a
node that does not hold the signature a page is asked below answers an error from Agave 4.0.0 and an empty page before
it, and neither ends the search. A listing ends where it lists a signature below the position at issue, or at the end of
what the node lists, a page that lists nothing below the last signature listed, as it does for an account whose first
transaction is after the position, and the next call then lists it again. It shows no history there; the walk below does, so with a position at issue the read never answers
`history-gap` for absence. A read whose option states no position reads the listing to the end the node lists, and makes
no walk: a payment presented as a transaction alone, whose value the read cannot read, that the read finds nowhere answers
`pending`, `absence-unproven`, since with no position a read proves absence only by reads of state. A pass not read
whole answers `pending`, `search-incomplete`, with the handle (`search`) the next call takes. Each call reads the
range its handle has left first, then the range from the head down to the newest signature an earlier call read, so a
node that serves fewer
pages a call than the search needs, as a rate limit makes it, still moves the search on at each call. A page or a lookup the node fails, or one
out of your reader's form, ends the pass there, keeping what it read. Where the pass moved the search on, resuming below
a signature it listed that the handle you gave did not already resume below, the answer is `pending` at that read.
Where it did not, the next call would make the same reads and fail where this one did, so the answer is `unreadable` by
the failed read's reason, `history-gap` where the node does not hold a signature a listing named, unless what was read
settles the act or finds it below the mark. The lookup of the transaction the reference
names, made before the search, moves it nowhere, and where it finds nothing it reads no value. A search read
whole proves no absence. The buyer's signatures list every transaction the buyer signs, whoever pays the fee, succeeded
or failed, each with its top-level Memo instructions rendered, as a recorded devnet run shows, but a node that has
reached the `minContextSlot` asked can still list less than the ledger holds and say nothing of it: Agave lists the
address index its transaction-status service writes behind replay, through 4.4 with no check that the index holds each
slot it lists; it passes over the slots a ledger that jumped to a newer snapshot lacks; and below its own ledger an
endpoint lists from long-term storage that its upload fills behind it. So where the option states a position and what the
listing found leaves absence to state, the read walks the chain's blocks: `getBlock` at `finalized` from the first block
above the position to a block at or past the latest head named when the walk's pass began, each block's parent read by
the slot and blockhash the block names, every transaction the buyer signed examined. A block is served whole or refused
and the walk asks only for slots the chain names, so
it proves absence, and the read answers `failed` where the ledger gives it: a blockhash message is unused once the walk
has read the 151 blocks after its blockhash's own block with no landing. The walk holds the position to the chain: the
first block above it must name the position's slot and blockhash as its parent's, and where it does not the answer is
`unreadable`, `position-mismatch`, unless an act is found. The call that first shows that the message can no longer land
fixes the search's end at the highest slot any call has reached: the walk reads to that end across calls, and a `failed`
answer states it as `through`. Pass each call the position the last answer gave: it carries each act met only above the
final head, which every later call looks up again, and that highest slot, so a call a node behind answers is `pending`,
never `failed`. Where the walk meets no block whose blockhash is the message's, it ends 151 slots past the head your
first call read, and the answer stays `pending`, `not-found`. Under a durable nonce, no run having shown the
rule by which a transaction consumes a nonce, the read makes no walk and answers `pending`, `absence-unproven`,
where it would answer `failed`, `before-position` included; so does a read whose option states no position. The walk
reads one `getBlock` for each
block of the whole chain from the position to that end, at most 32 reader calls a call, each moving the search on: on
mainnet about 0.35 GB for the earliest `failed`, and about 37 GB more for each hour between the position and the call
that first shows that the message can no longer land. Each second by which the position is stale when you state it adds about 7 to 17 MB to the walk of every sale
that is not paid, so refresh the final head you state every second or two. The
search position is bound to the payment it was made for, its reference and the position at issue
among its keys, and one that is not is `unreadable`, `unparseable`; it is the read's own state, so keep it as the read gave it. The proof rests on the
endpoint serving the chain's blocks as its node holds them: `getBlock` carries no commitment an RPC read can check, so an
endpoint, or an intermediary, that drops a transaction from both a `getBlock` answer and the listing can make the walk
prove absent a payment that landed. Where you rely on `failed`, read through your own node or a provider you trust.
`instrument-live` needs `finalized` to reach, within one call, the `confirmed` slot the walk's pass began at, which under
TowerBFT in practice never happens: while the window is open the read then answers `pending`, `search-incomplete`. The
profiles
`x402-exact-solana` and `read-status` state the read
whole.

Lightning has no settlement read: the invoice and its preimage, which the parties hold, show that the invoice was paid.
They do not show who paid it, and no public ledger shows the payment. Its pairings give `reference` and no `status`.

On Lightning, `build` checks the binding and the invoice's form: that the invoice carries H where its pairing places
it, that it answers this request, and that its currency is the one the network names. It verifies no signature and
does not compare the invoice's amount or payee with the offer: those checks are the payer's, done by its wallet or
node.

## Recovering H from the chain alone

On some pairings anyone can read H back from the settled transaction alone, without either party. Those pairings have
`recover({ network, tx, option }, reader)` and `pattern.zeroPartyRecoverable` set: the network, the settlement
transaction's id, and the x402 option or MPP challenge the ATR's binding slot holds, from which each rail's read takes
what it needs, as its profile states. This example lists them from the registry:

```ts
import { BINDINGS } from "@integraledger/lcp";

const recoverable = BINDINGS.filter((b) => "pattern" in b && b.pattern.zeroPartyRecoverable).map((b) => b.id);
console.log(recoverable.length);
console.log(recoverable.sort().join("\n"));
```

```text
32
mpp/charge/lcp/hedera
mpp/charge/solana
mpp/charge/solana/unsponsored
mpp/charge/usdc/solana
mpp/charge/usdc/stacks
mpp/charge/xrpl
mpp/session/evm
mpp/session/solana/memo
mpp/session/tempo
mpp/session/xrpl
mpp/subscription/solana
mpp/subscription/tempo
x402/batch-settlement/eip155
x402/batch-settlement/solana
x402/exact/algorand
x402/exact/cardano
x402/exact/cardano/lock
x402/exact/casper
x402/exact/ccd
x402/exact/eip155/eip3009
x402/exact/eip155/erc7710-salt
x402/exact/eip155/permit2
x402/exact/hedera
x402/exact/near
x402/exact/polkadot/lcp-assets-remark
x402/exact/solana
x402/exact/stellar/precondition
x402/exact/sui
x402/exact/tron/lcp-trc20-memo
x402/exact/tvm
x402/upto/eip155/permit2
x402/upto/solana
```

Three pairings that keep no H on chain have a `recover` that returns the value the transaction carries in H's place,
which a holder of the ATR computes from its own H and compares: `x402/exact/starknet` returns the outside execution's
nonce, H's low 250 bits, `x402/exact/xrpl` the `Payment`'s `InvoiceID`, the SHA-256 of H's LCP string, and
`x402/exact/eip155/tempo-settlement` the authorization's nonce, which `tempoSettlementNonce` makes of H, the option's
network and its `extra.tempoSettlement`.

Where H is only in calldata, `recover` reads the transaction as well as its receipt:

- `x402/exact/eip155/permit2` and `x402/upto/eip155/permit2` read the Permit2 nonce of the scheme's x402 proxy call
  (`settle` or `settleWithPermit`) found at any byte offset of the transaction's input, directly or inside a batched
  call or an ERC-4337 bundle, where the receipt holds a `Transfer` that the call's token emits from the call's owner
  (its recipient and value are not compared), and where Permit2 marks that nonce used for the owner in the receipt's
  block and not before, the Permit2 read `status` makes. No signature is checked, and Permit2's mark is per block,
  whether a settlement or the owner's `invalidateUnorderedNonces` set it: any transaction of that block whose input
  carries a call with the same nonce and owner, and whose receipt holds a `Transfer` from that owner emitted by the
  contract that call names as its token, gives H. `status` with the ATR's reference tells which transaction paid.
- `mpp/session/evm` reads the salt of the escrow's open call (`open`, `openWithAuthorization` or `openWithPermit2`)
  that the transaction itself makes, where the receipt holds a `Transfer` of the call's token, of any value, from the
  call's payer into the called contract. It refuses an opening sent through an ERC-4337 EntryPoint
  (`evm/no-open-call`), whose calldata does not show which contract the account called, and so one whose calldata is
  longer than 131,072 bytes, go-ethereum's transaction pool maximum, which the read does not decode.

`mpp/session/tempo` reads only the receipt: the salt is data word 3 of the `ChannelOpened` log of the TIP-20 channel
reserve (TIP-1034). A v1 escrow's `ChannelOpened` carries no salt, and the reader does not show a Tempo transaction's
calls, so a v1 opening is refused (`tempo/open-not-found`, once its block is at or below the reader's `finalized`
mark).

## Where the payment is not a public proof

On some pairings the settlement leaves no public record that commits to H: `data.coverage` is `none`. H still
rides in the challenge, and each pairing's record says what its payment shows. On most of them nothing the buyer signs
carries H either. On the MPP Lightning pairings the invoice carries H, and on x402's the ATR commits the invoice's
payment hash; the invoice and its preimage are held by the parties, and no public ledger shows them. On
`x402/exact/eip155/gateway-batched` the nonce of the authorization the payer signs is H; Circle Gateway settles it
in batches, and no public ledger shows it.

For these pairings the seller advertises an [agreement URL](../concepts/buyer-gate.md#the-agreement-url) beside the
link, and the buyer gate declines such an offer without one: the buyer first pays that URL, whose payment is a public
proof of H, and then the full payment. This example lists the x402 and MPP pairings it applies to:

```ts
import { BINDINGS } from "@integraledger/lcp";

const rails = BINDINGS.filter((b) => /^(x402|mpp)\//.test(b.id) && b.data.coverage === "none").map((b) => b.id);
console.log(rails.sort().join("\n"));
```

```text
mpp/charge/card
mpp/charge/evm/hash
mpp/charge/evm/transaction
mpp/charge/lightning
mpp/charge/nearintents
mpp/charge/stripe
mpp/charge/usdc/gateway
mpp/session/hedera/stock
mpp/session/lightning
mpp/session/solana/stock
mpp/session/xrpl/stock
mpp/subscription/stripe
x402/batch-settlement/cloudflare
x402/exact/aptos
x402/exact/eip155/erc7710
x402/exact/eip155/gateway-batched
x402/exact/hedera/transfer-executor
x402/exact/lnbtc/payment-hash
x402/upto/xrpl
```

The checkout pairings are the same where the buyer's approval does not sign H; see
[Agentic checkouts](./checkouts.md).

## Next

- [Binding](../concepts/binding.md): the binding patterns and the `pattern` record.
- [x402](./x402.md) and [MPP](./mpp.md): the protocols these rails settle under.
