# @integraledger/profile-facilitator

The settler: an x402 facilitator that holds each payment to its pairing's LCP profile (hence the package name), for
the x402 pairings that [`@integraledger/lcp`](https://www.npmjs.com/package/@integraledger/lcp) ships. A resource server
calls it over x402's facilitator API, one HTTP surface: `GET /supported`, `POST /verify` and `POST /settle`. It checks
each payment against its pairing's profile and the requirements it answers, submits what the payer signed, records each
payment once in Postgres, and answers what the chain shows.

This page is for the operator who runs it: at the end you can install it, configure each module with its keys, nodes
and database, put it behind TLS, and read every answer it gives.

## What it is

In x402, a **facilitator** is the role that verifies a payment and settles it on its network. The resource server, the
seller's x402 server, sends it the buyer's payment and the requirements that payment answers. `POST /verify` says
whether the payment is valid, `POST /settle` submits it and answers with the transaction, and `GET /supported` lists the
kinds of payment it serves. The seller chooses its facilitator.

The Legal Context Protocol (LCP) binds a payment to the agreement's record: the payer's signed act carries the **ATR
hash (H)**, SHA-256 over the exact bytes of the Agentic Transaction Record (ATR). A **pairing** is one protocol, scheme
and rail, and its profile, published with `@integraledger/lcp`, fixes where H rides
([the pairing registry](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/reference/pairings.md)).

The settler runs x402's own facilitator class, `x402Facilitator` of `@x402/core` 2.31.0, with one registration for each
scheme on each configured network. Behind each registration is a **module**: x402's published facilitator class for
that chain, registered unchanged, or the settler's own facilitator where x402 publishes no class. Around the class the
settler adds three things:

- **lcp's checks of the pairing**, made from the payment and its requirements alone before the class is asked: the
  payment carries H in its profile's form, and its form is one the kind declares.
- **The record**: one row per payment in Postgres, keyed as its profile names the payment (the single-use value its
  signer signed, or its transaction id), so that one payment is submitted once and answered success once, across
  every process that shares the database.
- **lcp's read of the chain**, which decides whether a payment the class did not answer success for is final, and
  makes final a payment an EVM class answered success for on one receipt at the head: the success is given at once,
  and the row stays open, naming its transaction, until a read shows the payment on the finalized chain.

```mermaid
sequenceDiagram
    participant R as Resource server
    participant S as Settler
    participant P as Postgres
    participant N as Node
    R->>S: POST /verify
    Note over S: lcp's checks, the record, the class's verify, lcp's read
    S-->>R: isValid, payer
    R->>S: POST /settle
    S->>P: claim the payment
    S->>N: the class submits what the payer signed
    S->>N: lcp's read, where the class did not answer success
    S->>P: store the answer
    S-->>R: success, transaction, payer
```

**What it checks, and what it does not.** It checks that the payment carries H in its profile's form. It does not check
that this H is the one the resource server issued for the request, or that the resource server has not accepted it
before: those are the resource server's own records
([the seller guide](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/guides/seller.md)). It checks the
amount, asset and payee against the requirements because x402 requires that of a facilitator, and carries no business
or legal logic beyond that.

## Install

```sh
npm install @integraledger/profile-facilitator @integraledger/lcp@~0.9.0
```

It needs Node.js `>=24.22.1`, Postgres 11 or later ([The database](#the-database)), and, for each network it serves,
the node its module reads. It is ESM only. `@integraledger/lcp` is its peer dependency, at `~0.9.0`: install it with
the settler ([Versions](#versions)). A module that holds a key takes it as the signer object of x402's class for that
chain; make it with that chain's x402 package at 2.31.0, the release the settler's classes are pinned to
(`@x402/evm`, `@x402/svm`, `@x402/avm`, and so on).

Two packages in its dependency tree have install scripts that it runs without: `protobufjs` (through `@hiero-ledger/sdk`
and `@concordium/web-sdk`) and `secp256k1` (through `@x402/near`). This repository installs with both denied, and runs
the settler's tests so. pnpm 12 stops an install at a build script it has no decision for (`ERR_PNPM_IGNORED_BUILDS`);
deny both in your `pnpm-workspace.yaml`:

```yaml
permissions:
  protobufjs: {build: false}
  secp256k1: {build: false}
```

With npm, `npm install --ignore-scripts` runs neither.

A project that installs under pnpm's `trustPolicy: no-downgrade`, as this repository does, excludes exactly two
versions from it, and nothing wider:

```yaml
trustPolicy: no-downgrade
trustPolicyExclude:
  - '@noble/ed25519@1.7.5'
  - '@noble/secp256k1@1.7.2'
```

The Casper module registers `@x402/casper` 2.31.0, which pins `casper-js-sdk` 5.1.1; every `casper-js-sdk` from 5.1.1
to 5.3.1 requires `@noble/ed25519` `^1.7.5` and `@noble/secp256k1` `^1.7.2`, with which it verifies a payer's ed25519
and secp256k1 signatures and signs with the settler's key, and no version of either package avoids them. Both were
published in April 2025 as maintenance releases of the packages' 1.x lines without provenance, after each package's
2.1.0 had been published with it in March 2024, so `no-downgrade` refuses them. Every other version of the two
packages, and every other package, stays under the policy.

A pnpm project that turns hoisting off (`hoist: false`) also declares, for the Concordium module, the one dependency
`@concordium/web-sdk` 12.0.2 imports without declaring it, `@protobuf-ts/runtime`; without it the module does not load
("Cannot find package '@protobuf-ts/runtime'"). With hoisting on, pnpm's default, and with npm, nothing is needed.

```yaml
packageExtensions:
  "@concordium/web-sdk@12.0.2":
    dependencies:
      "@protobuf-ts/runtime": "2.11.1"
```

## Quickstart

Start the settler for Tron mainnet and Polkadot Asset Hub, and read what it supports. Neither module holds a key, so
this deployment needs no credential. The node URLs are your own nodes; the settler calls them only when a payment
arrives. `DATABASE_URL` is your Postgres connection string.

```ts no-check title="supported.ts"
import { serveProfileFacilitator } from "@integraledger/profile-facilitator";

const settler = await serveProfileFacilitator({
  listen: "127.0.0.1:4020",
  store: { url: process.env.DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/postgres" },
  settleWaitMs: 30_000,
  tron: [{ network: "tron:728126428", fullNode: "http://127.0.0.1:8090", solidityNode: "http://127.0.0.1:8091" }],
  polkadot: [{ network: "polkadot:68d56f15f85d3136970ec16946040bc1", rpc: "http://127.0.0.1:9944" }],
});

const supported = await (await fetch("http://127.0.0.1:4020/supported")).json();
console.log(JSON.stringify(supported, null, 2));
await settler.close();
```

```text
{
  "kinds": [
    {
      "x402Version": 2,
      "scheme": "exact",
      "network": "polkadot:68d56f15f85d3136970ec16946040bc1",
      "extra": {
        "assetTransferMethod": "lcp-assets-remark",
        "key": "none",
        "acceptsZero": [],
        "pairings": [
          "x402/exact/polkadot/lcp-assets-remark"
        ]
      }
    },
    {
      "x402Version": 2,
      "scheme": "exact",
      "network": "tron:728126428",
      "extra": {
        "assetTransferMethod": "lcp-trc20-memo",
        "key": "none",
        "acceptsZero": [],
        "pairings": [
          "x402/exact/tron/lcp-trc20-memo"
        ]
      }
    }
  ],
  "extensions": [],
  "signers": {
    "polkadot:*": [],
    "tron:*": []
  }
}
```

## Run it as a service

The package exports one function that starts the server; it has no command-line entry. It reads no environment variable
and no file: every setting is a member of the configuration, and the variable names in these samples are the samples'
own. A service is a short module that reads its configuration, makes the signer objects its keyed modules take, and
stops cleanly on a signal. This one serves x402's `exact` scheme on Base Sepolia through the `evm` module, whose key,
the seller's gas key, sends each transaction and pays its gas:

```ts no-check title="settler.ts"
import { serveProfileFacilitator } from "@integraledger/profile-facilitator";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { createWalletClient, http, publicActions, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

const rpc = process.env.BASE_SEPOLIA_RPC ?? "http://127.0.0.1:8545";
const credential = process.env.SETTLER_CREDENTIAL;
const gasKey = process.env.SELLER_GAS_KEY as Hex | undefined;
if (credential === undefined || gasKey === undefined) throw new Error("set SETTLER_CREDENTIAL and SELLER_GAS_KEY");

// The seller's gas key, as x402's EVM classes take it.
const account = privateKeyToAccount(gasKey);
const client = createWalletClient({ account, chain: baseSepolia, transport: http(rpc) }).extend(publicActions);
const signer = toFacilitatorEvmSigner(
  {
    address: account.address,
    getCode: (a) => client.getCode(a),
    readContract: (a) => client.readContract({ ...a, args: a.args ?? [] } as never),
    verifyTypedData: (a) => client.verifyTypedData(a as never),
    writeContract: (a) => client.writeContract({ ...a, args: a.args ?? [] } as never),
    sendTransaction: (a) => client.sendTransaction(a as never),
    waitForTransactionReceipt: (a) => client.waitForTransactionReceipt(a) as never,
    simulateCalls: (a) => client.simulateCalls(a as never) as never,
  },
  // Below settleWaitMs, so /settle answers settlement_pending instead of waiting up to x402's default 180 s.
  { confirmationTimeoutMs: 25_000 },
);
// For auth-capture, the key also signs without sending, and sends what it signed, so that the settler names each
// escrow call before it is sent.
Object.assign(signer, {
  signTransaction: async (r: { to: Hex; data: Hex; gas?: bigint; nonce?: number }) =>
    client.signTransaction((await client.prepareTransactionRequest({ ...r })) as never),
  sendRawTransaction: (r: { serializedTransaction: Hex }) => client.sendRawTransaction(r as never),
});

const listen = process.env.LISTEN ?? "127.0.0.1:4021";
const settler = await serveProfileFacilitator({
  listen,
  store: { url: process.env.DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/postgres" },
  settleWaitMs: 30_000,
  credential,
  evm: [{ network: "eip155:84532", rpc, signer, schemes: ["exact"] }],
  // At most 0.01 ETH of gas in any 24 hours; past it, payments whose gas the key pays are refused.
  feeBudgets: [{ network: "eip155:84532", amount: "10000000000000000", periodSeconds: 86_400 }],
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void settler.close().then(() => process.exit(0));
  });
}
console.log(`settler listening on ${listen}`);
```

```text
settler listening on 127.0.0.1:4021
```

Run it with `node settler.ts`: Node.js 26 runs TypeScript directly. Every call must then carry
`Authorization: Bearer <credential>`. Its `/supported` states:

```json
{
  "kinds": [
    {
      "x402Version": 2,
      "scheme": "exact",
      "network": "eip155:84532",
      "extra": {
        "key": "relayer",
        "acceptsZero": ["x402/exact/eip155/eip3009"],
        "pairings": ["x402/exact/eip155/eip3009", "x402/exact/eip155/permit2"],
        "feeBudget": true
      }
    }
  ],
  "extensions": [],
  "signers": { "eip155:*": ["<the gas key's address>"] }
}
```

`close()` stops accepting requests, closes open connections, closes what each module opened (the Polkadot nodes'
connections among them), stops the sweep and closes the Postgres pool. If the settler cannot start, it closes what it
opened and rejects with the error that stopped it, such as the listen's `EADDRINUSE` or a configuration it refuses
([What stops the start](#what-stops-the-start)).

## Configuration

`serveProfileFacilitator(config)` takes a `ProfileFacilitatorConfig`: the core's members, and one member for each module
the deployment starts, named for the module. A module whose member is absent is neither loaded nor started.

### The core's members

| Member | Type | Meaning |
|---|---|---|
| `listen` | `string` | `"host:port"`; an IPv6 host may be written in brackets. |
| `store` | `{ url: string }` | The Postgres connection string. Postgres holds the record, the fee count and the modules' durable state; the settler creates its tables at start where they do not exist ([The database](#the-database)). |
| `settleWaitMs` | `number` | How long `/settle` waits for the chain before it answers `settlement_pending`. A value that is not a positive finite number means 30 000. |
| `credential` | `string`, optional | The credential every call must present as `Authorization: Bearer <credential>`; required where a configured module holds a key ([The credential](#the-credential)). Its characters are those RFC 6750 admits in a bearer token: letters, digits and `-._~+/`, then any `=`. |
| `feeBudgets` | `{ network, amount, periodSeconds }[]`, optional | At most one per network, each on a network a configured module serves ([The fee budget](#the-fee-budget)). `amount` is in the smallest unit of the network's fee asset, a `bigint` or its decimal digits, and positive; `periodSeconds` is a positive whole number. |
| `operatorLog` | `(entry, cause?) => void`, optional | Receives every entry for the operator ([Bounds and logs](#bounds-and-logs)). The default writes one JSON line per entry on standard error. |

### The database

The settler needs Postgres 11 or later: nothing it runs is newer than `hashtextextended`, which Postgres 11 added. Its
tests run on Postgres 18. At every start it runs `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` for its
three tables and two indexes ([Storage](#storage)), so the role in `store.url` needs `CREATE` on the schema they live
in and owns them. From Postgres 15, the schema `public` grants `CREATE` to no role but its owner by default: grant it,
or create a schema named for the role and owned by it, which Postgres's default `search_path` (`"$user", public`) puts
first. The role then reads and writes only those tables, and takes transaction-level advisory locks. Each process holds
at most 10 connections.

Every settler process that may settle the same payments uses the same database: the record is what keeps one payment
submitted once and answered success once. Do not truncate or replace its tables while payments they hold can still
land, and back them up as you back up payment records.

### The modules

Each module's member lists the networks it serves. Its keys reach it inside that member, as the signer objects its
classes take; the settler reads no key material of its own. A network is the CAIP-2 id lcp's type for the chain
names, and the table gives the ones each module takes.

| Member | Chain | Networks | Scheme: pairings (`confirmed`) | `extra.key` | `extra.acceptsZero` | Facilitator |
|---|---|---|---|---|---|---|
| `algorand` | Algorand | `algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73k` (mainnet), `algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe` (testnet), the two `@x402/avm`'s class takes | `exact`: `x402/exact/algorand` (yes) | `fee-payer` | `x402/exact/algorand` | `@x402/avm`'s class; the settler's own path for a rekeyed payer signing with one key and a Falcon-key payer |
| `aptos` | Aptos | `aptos:1`, `aptos:2`, the two `@x402/aptos`'s class takes | `exact`: `x402/exact/aptos` (yes) | `fee-payer`, or `none` with `sponsor: false` | `[]` | `@x402/aptos`'s class |
| `cardano` | Cardano | `cardano:mainnet`, `cardano:preprod`, `cardano:preview` | `exact`: `x402/exact/cardano` (yes), `x402/exact/cardano/lock` (yes) | `none` | `[]` | `@x402/cardano`'s class |
| `casper` | Casper | `casper:casper-test` | `exact`: `x402/exact/casper` (no) | `relayer` | `[]` | `@x402/casper`'s class |
| `concordium` | Concordium | `ccd:<genesis hash prefix>` | `exact`: `x402/exact/ccd` (no) | `fee-payer` | `x402/exact/ccd` | `@x402/concordium`'s class |
| `evm` | EVM | `eip155:<chain id>` | `exact`: `x402/exact/eip155/eip3009` (yes), `x402/exact/eip155/permit2` (yes); `upto`: `x402/upto/eip155/permit2` (yes); `auth-capture`: `x402/auth-capture/eip155/eip3009` (yes), `x402/auth-capture/eip155/permit2` (yes); `batch-settlement`: `x402/batch-settlement/eip155` (yes) | `relayer` | `x402/exact/eip155/eip3009` on `exact`; `[]` on the others | `@x402/evm`'s classes |
| `erc7710` | EVM | `eip155:<chain id>`, where `evm` registers `exact` | `exact` with `erc7710`: `x402/exact/eip155/erc7710` (yes), `x402/exact/eip155/erc7710-salt` (yes) | `relayer` | `[]` | the settler's own, behind the `evm` module's `exact` |
| `hedera` | Hedera | `hedera:mainnet`, `hedera:testnet`, the two `@x402/hedera`'s class takes | `exact`: `x402/exact/hedera` (yes) | `fee-payer` | `[]` | `@x402/hedera`'s class |
| `lnbtc` | Lightning | `lnbtc:000000000019d6689c085ae165831e93`, `lnbtc:000000000933ea01ad0ee984209779ba` | `exact`: `x402/exact/lnbtc/payment-hash` (yes) | `none` | `[]` | the settler's own |
| `near` | NEAR | `near:mainnet`, `near:testnet` | `exact`: `x402/exact/near` (yes) | `relayer` | `[]` | `@x402/near`'s class |
| `polkadot` | Polkadot Asset Hub | `polkadot:68d56f15f85d3136970ec16946040bc1`, `polkadot:67f9723393ef76214df0118c34bbbd3d` | `exact`: `x402/exact/polkadot/lcp-assets-remark` (yes) | `none` | `[]` | the settler's own |
| `solana` | Solana | `solana:<genesis hash prefix>`; `upto` and `batch-settlement` not on `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` | `exact`: `x402/exact/solana` (yes); `upto`: `x402/upto/solana` (no); `batch-settlement`: `x402/batch-settlement/solana` (no) | `fee-payer` | `x402/exact/solana` on `exact`; `[]` on the others | `@x402/svm`'s classes |
| `starknet` | Starknet | `starknet:SN_MAIN`, `starknet:SN_SEPOLIA` | `exact`: `x402/exact/starknet` (yes) | `relayer` | `x402/exact/starknet` on `starknet:SN_SEPOLIA`; `[]` on `starknet:SN_MAIN` | the settler's own |
| `stellar` | Stellar | `stellar:pubnet`, `stellar:testnet` | `exact` with `lcp-precondition`: `x402/exact/stellar/precondition` (yes) | `relayer` | `x402/exact/stellar/precondition` | the settler's own |
| `sui` | Sui | `sui:mainnet`, `sui:testnet`, `sui:devnet` | `exact`: `x402/exact/sui` (yes) | `none` | `x402/exact/sui` | the settler's own |
| `ton` | TON | `tvm:-239`, `tvm:-3` | `exact`: `x402/exact/tvm` (yes) | `relayer` | `x402/exact/tvm` | `@x402/tvm`'s class |
| `tron` | Tron | `tron:<chain id in decimal>` | `exact`: `x402/exact/tron/lcp-trc20-memo` (yes) | `none` | `[]` | the settler's own |
| `xrpl` | XRP Ledger | `xrpl:<NetworkID>` | `exact`: `x402/exact/xrpl` (yes); `upto`: `x402/upto/xrpl` (yes) | `none` | `[]` | `@x402/xrpl`'s class for a payer signing with one key; the settler's own for a multisigned payer and for `upto` |

`confirmed` is lcp's registry's: whether something outside lcp has shown the form as its profile defines it
([the pairing registry](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/reference/pairings.md)). The
settler serves the forms marked `no` as their profiles define them, but no recorded run outside lcp has yet shown one.
The `casper` and `concordium` modules serve only such forms: run them on a test network, and do not offer those forms
to buyers until the registry says `yes`.

Each member, one entry per network unless it says otherwise:

- **`algorand`**: `network`; `signer`, the seller's fee payer as `@x402/avm`'s class takes it (`FacilitatorAvmSigner`),
  with its algod node; `indexer`, the seller's Indexer, which lcp's read uses; `algod`, optional, the seller's archival
  algod, whose blocks lcp's walk reads (`GET /v2/status` and `GET /v2/blocks/{round}?format=msgpack`) where the read is
  given a position; `algodToken`, optional, that algod's API token, sent as `X-Algo-API-Token`, a secret that no log and
  no error names. The read starts at the position at issue the option states, a round and its block's hash, which
  lcp's `reference` takes from the option as the seller issued it; the module reads no position of its own, since one
  read at the claim would read a payer's body that landed before the claim as `before-position`, or not at all. From
  the option's position lcp's walk of algod's blocks can prove absence; with none, the read searches the Indexer's
  listing, which proves none: an Algorand payment that never landed reads `pending`, `absence-unproven`, never
  `failed`. The settler trusts
  its algod for the size of an answer: it caps none, a block's payset alone reaching 5 MiB. An algod read ends only on
  inactivity, after 5 s with no byte, before algod begins its answer or within it, whatever the call's deadline, so
  that a block that keeps arriving is read to its end; none is sent once the deadline has passed. The fee payer pools the group's fee by its own zero-amount payment in
  the same atomic group. The class signs every entry of the group that one of the key's addresses sends, so a group may
  hold one such entry, and only where the option's `extra.feePayer` names its sender: a group with two, or with one the
  option's `extra.feePayer` does not name, is refused `invalid_exact_avm_invalid_fee_payer`; with no `extra.feePayer`
  the buyer pays its own fee. An entry a logic signature authorises, and one that names `asnd`, are refused before
  anything moves.
- **`aptos`**: `network`; `signer`, the seller's account (`FacilitatorAptosSigner`); `sponsor`, optional, whether the
  key pays the payer's gas as its fee payer (default true, the class's own default); `node`, the seller's REST endpoint,
  its base without `/v1`. With `sponsor: false` the payer pays its own gas and the key signs nothing: the kind states
  `extra.key` `none` and `/supported` names no signer for it, and an option that names an `extra.feePayer` is refused
  `invalid_payment_requirements` before the class is asked, since the class pays the gas of any payment whose option
  names one of the key's addresses. The pairing is at coverage `none`: the option states the agreement its payment
  follows (`extra.legalContextAgreement`), and a success is answered only where lcp's read places the payment after it
  ([At coverage `none`](#at-coverage-none)).
- **`cardano`**: `network`; `signer`, the chain-query object `@x402/cardano`'s class takes over the seller's provider (a
  provider's project id is its configuration, not a key); `reader`, lcp's `CardanoReader` over the seller's indexer. The
  class broadcasts the transaction the buyer signed, whose fee the buyer pays. `@x402/cardano` 2.31.0 reads a
  transaction's confirmations from Blockfrost alone: over Koios alone it sees none, so an option it settles there
  states `extra.confirmationPolicy` as `{ "l1Confirmations": 0 }`, and an option that states none, whose default asks
  one confirmation, is refused at `/verify`. A provider with a Blockfrost project serves an option that asks
  confirmations. Blockfrost closes Preview on 2026-12-15, Preprod on 2026-12-30 and Mainnet on 2027-01-31: in its place
  the provider is a Blockfrost-compatible API, such as Demeter's, against which no settler run is recorded, or Koios,
  over which the class sees no confirmation, as above. `/settle` answers success where the class does, and
  otherwise once lcp's read through `reader` shows the transaction final, at the ledger's security parameter of
  confirmations (2,160 on mainnet and Preprod, some 12 hours; 432 on Preview); until then it answers
  `settlement_pending` naming the transaction. The position at issue an option states is a block at least that deep
  below the tip: the chain's final head. Over Koios alone the class's settle gives no success, so a payment is answered at that mark. Its guard
  against broadcasting one transaction twice is kept in the settler's database, so a repeat after a restart resumes
  observing what was broadcast.
- **`casper`**: `network`, `casper:casper-test` (the settler does not start on `casper:casper`: see *What it does not
  serve*); `signer`, the seller's key as `@x402/casper`'s class takes it (`FacilitatorCasperSigner`, made with its
  `toFacilitatorCasperSigner` and an `rpcUrlConfig` that names `rpc` for the network), which sends the transaction that
  calls the token package's `transfer_with_authorization` with the payer's CEP-3009 authorization, and pays its gas;
  `rpc`, the seller's node, through which the class reads the token before it settles, lcp's read finds the payment and
  the fee count reads its cost. The settler does not start where the signer names another node, as `@x402/casper`'s
  signer does for a network its `rpcUrlConfig` leaves out, falling back to a public node, nor where its
  `speculativeRpcUrlConfig` names a node other than `rpc`: with one, the class's check has the key sign a deploy of the
  payer's authorization at every `/verify` and `/settle` and sends it there for speculative execution. `paymentMotes`,
  optional, is the most the transaction can pay, in motes (`@x402/casper`'s default, 2.5 CSPR, where absent), which the
  fee budget counts from the transaction's submission until the node shows the cost. The class refuses a zero amount.
  `signers` lists the key's account hash, 64 hex digits without the `00` tag a payload's address carries. The class's
  node calls and lcp's read carry no header of the seller's, so a node credential reaches the node only within `rpc`'s
  URL; and the class waits up to a minute for its transaction, its node calls without a timeout of their own, so its
  settle can run past `settleWaitMs`. lcp's read takes the token's used nonces from its dictionary
  `used_nonces`, as lcp's profile names it, where the class's check before it settles reads `authorization_state`.
- **`concordium`**: `network`, the one the signer is connected to; `signer`, the seller's sponsor account and its key
  with its node (`FacilitatorConcordiumSigner`), which co-signs the payer's sponsored transaction and pays its energy;
  `reader`, lcp's `CcdReader` over the seller's node. The record names each payment by the digest of what its sender
  signed, so a payment is never sent twice.
- **`evm`**: `network`; `rpc`, the seller's JSON-RPC endpoint, which lcp's reads and the fee's read go through; `signer`,
  the seller's gas key (`FacilitatorEvmSigner`, made with `toFacilitatorEvmSigner` over the same node; for
  `auth-capture` also `signTransaction` and `sendRawTransaction`, `EvmSender`, as the example composes them); `schemes`,
  optional, the schemes registered (`exact`, `upto`, `auth-capture`, `batch-settlement`; all four where absent);
  `eip6492AllowedFactories`, optional, the ERC-6492 factories `exact` and `batch-settlement` may call to deploy a payer's
  wallet (none where absent); `authCapture`, optional, `auth-capture`'s own configuration, passed to its class
  unchanged. Before the class is asked, `exact` refuses an option that pays several payees (a non-empty
  `extra.splits`), Circle's batched option (`extra.name` `GatewayWalletBatched`, or an `extra.verifyingContract`
  other than the asset), which no published EVM class settles, and an option that names a settlement on Tempo
  (`extra.tempoSettlement` or `extra.tempoSettlementBinding`), which Tempo's own facilitator settles. An EIP-3009 authorization that has already landed, by
  whatever route, is answered at `/verify` as the class answers it where the record holds no row for it: within its
  validity window, `invalid_exact_evm_nonce_already_used`. At `/settle`, `upto` settles the amount its requirements
  state, the charge: requirements that are the option the payment accepted in every member but an `amount` at or below
  the accepted one are held as that option, and the class checks the permit against the accepted maximum, as its own
  settle does; any other requirements are refused `invalid_payload`. Where another transaction
  of the gas key took the nonce of a settle's transaction, viem's `waitForTransactionReceipt` answers that
  transaction's receipt. A settle of `exact` (Permit2 or EIP-3009), `upto` or a `batch-settlement` claim takes it as
  its own only where the node shows that transaction, by its hash, as the same call (the same contract and call data)
  of the same account at the same nonce: the transaction sent, signed again at another fee, which executed this
  payment, and which the answer names. Any other receipt executed nothing of this payment, and the settle is answered
  `settlement_pending` naming its own transaction; so is a settle whose receipt names no transaction (x402's own
  receipt type, a status and logs), unless the node shows the receipt of the transaction waited for. Where the gas key
  gives `signTransaction` and `sendRawTransaction`, as the example composes them, each call of these classes is signed
  before it is sent, so that its account, nonce and call are known whatever the node later shows of it; with a key that
  does not, they are learnt from the node's answer by the transaction's hash, and of a transaction the node never showed
  only the account and nonce are known, once viem answers the receipt of the transaction that took its nonce: any
  transaction a finalized block shows there then lets it go. The transaction `exact` and `upto` keep as a pending settlement, and wait for again on a repeat
  instead of sending, is let go only where one finalized block, read by its hash, shows a different transaction of the
  gas key at its nonce that did not execute its call (another call, or the same call reverted), searched from the node's head as it was signed, so that a node that
  keeps recent state only can show it; the repeat then checks the payment again and sends the same signed
  authorization, which the token or Permit2 executes once. Where that block shows the same call there, executed, nothing is let
  go, and lcp's read answers the payment. Where no finalized block shows it, a repeat waits for the transaction the
  class keeps. The module's own node calls hold a settle at most two seconds before the class's wait for a receipt (the
  proof, on a repeat of a pending settlement; one that takes longer goes on beside the wait, and the next repeat has
  its answer) and at most two seconds after a wait that ended with a receipt that does not name the transaction waited
  for; a wait that ends with the transaction's own receipt, or with none, is held by none. A `batch-settlement` deposit
  whose transaction the node dropped while another transaction of the gas key took its nonce stays `settlement_pending`
  on every repeat, and nothing is sent for it again: the settler gives a deposit's repeat back to no class. `exact`'s `extra.acceptsZero` names
  `x402/exact/eip155/eip3009` alone, and every other kind's is `[]`. On Base Sepolia, USDC's EIP-3009
  `transferWithAuthorization` of 0 succeeds, emitting `AuthorizationUsed` and a `Transfer` of 0 (`eth_simulateV1` at
  block 61198157); at block 61194449, x402's `exact` and `upto` Permit2 proxies revert `InvalidAmount` and the
  commerce-payments escrow's `authorize` reverts `ZeroAmount`; batch settlement's facilitator requires a deposit above
  0. The later messages of the two multi-step schemes, which a resource server sends after the payment opened, go to
  the class as x402's own code sends them: `auth-capture`'s `capture`, `void` and `refund` (x402's lifecycle manager,
  and the hold's own payload the resource server stamps `capture` after its handler or `void` on cancel), and
  `batch-settlement`'s `claim`, `settle` and `refund` (x402's channel manager, whose requirements are its own, at
  amount `"0"`). The class checks each (the receiver authorizer's signature, or its own where `authCapture` delegates
  that authorizer to it; the escrow's or the channel's state), and the escrow or the channel contract bounds what it
  moves by what the opening funded. An escrow message is its own row, keyed by the message its receiver authorizer signs,
  every member it signs and nothing else (the typed-data domain: its name and version, the chain id and the
  `captureAuthorizer`; the payment's hash as the chain id, the escrow and the twelve members of `PaymentInfo` it
  commits to; its type; for a capture its amount, fee receiver, fee and the escrow amounts it expects; for a refund its
  amount, the deployment's refund collector and the amounts it expects), each number as `BigInt` reads it, as the
  class and viem's encoder read it. The void of the payment's remainder a capture may carry is another message the
  receiver authorizer signs, over the payment's hash alone, which the escrow's event of the capture does not show: a
  capture with it and the same capture without it are one row and one body. That message is also
  the row's body (`Instrumented.body`): one message, its numbers spelt in any way `BigInt` reads, or signed again by a
  receiver authorizer whose signatures differ each time, is one row and one body, sent once, and another signature
  over it goes to the class's check, which judges the signature; a message with any other signed member, its fee terms
  among them, is another row. A channel's refund is keyed by the digest of its payload.
  A channel's `refund` is admitted as a later message by its payload's type alone, whoever sends it, the buyer's own
  refund request too (x402's client `refundChannel` sends it under the route's own option, and x402's resource server
  has it verified before it adds the receiver authorizer's signatures and settles): lcp's option filter, lcp's channel
  read and the zero-amount rule are not applied to it. The record (a repeat is answered from its row), what the kind
  declares and the fee budget still hold it, and the class makes the payment's own checks, its `verify` at `/verify`
  and its `settle` at `/settle`. The class settles a refund only with the receiver authorizer's signature, and the
  settler holds no receiver authorizer key. Where `authCapture` delegates the receiver authorizer to the class
  (`authorizerSigner`, `resolveCallerIdentity`), nothing the settler passes authenticates the caller: the context the
  class gives `resolveCallerIdentity` holds the payment, its requirements and x402's facilitator context, in which the
  settler registers no extension. A resolver that identifies the caller by an extension finds none, and the class
  refuses each call it would sign (`invalid_auth_capture_evm_unauthenticated_authorizer_request`); one that derives an
  identity from the payment or its requirements, which the caller writes, makes holding the settler's credential the
  whole authority for a void or a refund the class signs as that authorizer.
  A channel's `claim` and `settle` are not recorded: the manager sends the same settle in every round, and the
  contract claims only above the channel's recorded total and settles only what is claimed and unpaid, to the
  channel's receiver. At `/settle` of a `claim`, `settle` or `refund`, which the batch class's `verify` does not take
  under the manager's requirements, the class's `settle` makes the check, simulating the call before it sends; at
  `/verify` the class's `verify` answers them, as without the settler. An escrow refund for the default `delegated`
  operator is funded by the operator's own address, the seller's gas key: the class refuses it unless `authCapture`
  sets `refundFunding`. An escrow message is read from the escrow itself, by the hash its `getHash` gives the
  message's `PaymentInfo`, since the escrow takes a second identical capture or refund while enough is capturable or
  refundable (a second void reverts). The gas key signs each auth-capture call, the hold's among them, before it is sent
  (`EvmSender`; the settler does not start where `auth-capture` is registered with a key without it): the signed bytes of a capture's, void's or refund's calls are kept in the settler's database until the class answers the message success or the read shows it final, and deleted then; and the transaction is named in the message's
  row by one write that holds only while no later settle has taken the claim (each take of a claim gets the next
  fencing number); where it does not hold, nothing is sent. A repeat's read and its `settlement_pending` answer start
  from the transaction the row names once its sends and namings are done. A repeat reads the transaction the row names first (where
  it replaced another at its nonce, whichever of them the node shows a receipt for):
  reverted, the message is final, `invalid_transaction_state` naming it; executed with the escrow's event of the
  message, settled; held by the node (shown by its hash with no block), `settlement_pending` naming it. One the node
  shows in a block while it answers no receipt for it (a node that dropped old receipts) is not held. Where the node
  shows it, or another signed for the message at its nonce, in a block, and one finalized block shows the gas key's
  transaction at that nonce to be one of them, and the events of the block that holds it, read by that block's hash,
  hold the escrow's event of the message by it, settled, naming it. Before that read, where the network's fee budget
  is not spent, a repeat that passes the
  class's checks (for the void of a capture's remainder, the class's check of that void) treats each transaction the row names, as the `erc7710` module treats a redemption: where the node
  shows one of them by its hash unmined and underpriced, and shows none signed after it at their nonce, its fee cap
  below the base fee of the node's latest block, or its tip (for one priced by `gasPrice` alone, that price less the
  base fee) below the tip the node suggests (`eth_maxPriorityFeePerGas`) a whole settle wait after the last at that
  nonce was signed, the repeat replaces it by the same call at the same nonce, the tip the larger of the tip it offers
  (for one priced by `gasPrice` alone, that price) raised by an eighth and the node's suggestion, the fee cap the
  larger of its own raised by an eighth and twice the base fee and the tip, naming the replacement in the row before
  it is sent, and sending nothing where that naming fails. A replacement whose send fails and that the node does not
  show by its hash is judged only once the node shows it: the row names again the one the node holds, which a later repeat replaces again (on the
  tip alone, a whole settle wait after that replacement was signed). Where the node shows none of the transactions
  signed at a nonce, its `pending` count shows no transaction of the key at that nonce (none held, none mined), and
  the fee cap of the last one signed there is below the base fee of the node's latest block, so that the node would
  refuse its same bytes for their price, the repeat signs the same call again at that nonce with a replacement's fees,
  names it in the row, and sends it. No replacement is signed whose own bound (its gas limit times its fee cap) is
  above the network's whole fee budget, where it has one: the transaction signed before stays the last at its nonce.
  Repeats alone never raise the fees again. Either can land, and the nonce lets one. Nothing else is sent before the read. Then the `pending` transaction count of the gas key's addresses is read, then one block is fixed for the payment's
  `paymentState` and the key's mined count. Where the amounts are still those the message expects (for a void, an
  amount still capturable) and nothing of the key is unmined, a repeat of the identical message, the lifecycle
  manager's own included, goes to the class again once its checks pass again. Before its call is sent, every
  transaction signed for the message is judged. One the settler marked, when it signed it, as not yet named, and that
  the row does not name, was never given to the node (another settle took the claim before its naming, or a stop came
  between the two; the mark is deleted once the naming holds, before its only send that is not a repeat), so it can
  never land and is passed over. One the node shows mined or holds stops the send (another call, a
  capture's before the void that releases its remainder, does not). One the node does not show is no fact about the
  chain: the block the node names `finalized` is read by its hash (EIP-1898) for the gas key's transaction count and
  the escrow's `paymentState` there. Where the count has not passed its nonce, its same signed bytes are sent again,
  and no other (nothing, where the node's `pending` count shows a transaction at that nonce). Where the count has
  passed its nonce and the escrow's amounts there are still those the message expects, it can never execute: the
  escrow's pair of amounts falls strictly with every call that executes, so a pair once left never returns, though the
  escrow itself executes the same capture or refund call twice. Only where every other transaction signed for the
  message is shown so is the call signed at a new nonce: a first send that never reached the node lands on the repeat once
  another transaction of the key at its nonce is finalized. Where the amounts no longer stand, the escrow's events for the
  payment after the position at issue the hold's option states (asked for 2,000 blocks at a time) are replayed from the
  amounts at that block, which are those at the fixed block with the events since undone: this message's event, settled; else the
  event after which the message can never be taken as signed, `invalid_transaction_state` naming it. Where the amounts
  at that block were already past the message, `invalid_transaction_state` naming nothing (`before-position`), once
  that block is finalized. The escrow executes a call whatever amounts its message expects, so neither refusal is
  given while a transaction the settler signed for the message's call may have executed it, or still may: each is
  given only where one finalized block, read by its hash, shows of every such transaction that its nonce is not taken
  there while the amounts there let no call of the message execute any more (nothing capturable for a void, less
  capturable than a capture's amount, less capturable and refundable together than a refund's), or that its nonce is
  taken and what took it is another transaction of the key, or one signed at that nonce that reverted. Where the
  finalized chain shows one of them executed with the message's event, settled, naming it; otherwise
  `settlement_pending` naming the row's transaction. A lookup that finds nothing decides neither. Where
  the replay settles nothing, `settlement_pending` (`search-incomplete`), which is not final. x402's lifecycle manager
  builds a later message's requirements anew, without the hold option's position, so the module keeps it: at the
  hold's settle, the position at issue the hold's option states, as the seller issued it, in its state by the payment's
  payer and salt, from which each later message whose requirements state none is read; it goes once the last later
  message read is final and the payment is drained at the finalized block. Where the hold's option stated none, no
  events are read, the settler reading no block of its own: the message is read by the transactions the record names,
  and one that another transaction consumed stays `settlement_pending` (`search-incomplete`), never refused. Each final answer is given at the `finalized` block, and one that rests on a transaction's receipt only where that
  receipt's block, named by its hash, is shown on the finalized chain (an ancestor of the finalized block, from that
  block's own hash: by EIP-2935's history contract, in at most 1,024 hops of 8,190 blocks, each read at the block the
  last one showed, a proof's hops going on from the lowest block an earlier proof showed; then, below the lowest block it shows (where the node does not hold the state the next hop reads, or
  the contract answers no hash, as for a block from before its activation), or on a node without it, by reading headers
  by their parents' hashes, at most 1,024 per proof, each proof walking on from the lowest block an earlier one or the
  contract showed, which the module's state keeps, one per 1,024 blocks of the chain; a block deeper than that becomes final over as many
  repeats as the walk takes, and is `settlement_pending` until then; a kept block is used only where the node's own block at its number is that block: one the node does not hold is dropped, and where the node holds another block there, as after a network whose history was replaced, every kept block of the network is dropped; a proof that goes on from a kept block rests on the node's answer by number, so it assumes the node gives one view of the chain: an endpoint answering from backends on different chains can show a block of a replaced history as final); before it, `settlement_pending` naming the
  transaction. So the first answer to a send the escrow reverted is `settlement_pending` naming it while its block is
  above the finalized one, and `invalid_transaction_state` naming it once that block is finalized; only where the
  block is already finalized when the send's answer is read is the first answer the class's own
  (`invalid_auth_capture_evm_transaction_reverted`). The class's own store of a settlement it waited for in vain keeps
  nothing here, in place of any `authCapture.pendingSettlementStore`, so a repeat is decided by the record and the
  read. A capture that releases its remainder (a `voidAuthorizerSignature` that is not empty beside the capture's
  signature, or, for a receiver authorizer the class signs for, `voidRemainder` true) is answered success only once
  its void is mined, or the escrow reverted it, as the class sends that void once its capture settled: where the class
  answers the capture a success and the node holds the void unmined, the answer is `settlement_pending` naming the
  capture and the row stays open until the void is mined, so that a void the node drops is sent again on a repeat;
  where the node does not show the void, it is judged as above at once (its same signed bytes sent again, or nothing),
  and where that fails, or the node cannot say whether it holds it (nothing more is then sent), the answer is
  `settlement_pending` naming the capture; where the class's capture fails
  after a send the escrow took (its answer lost), the void is sent at once; where the capture is read landed and
  finalized, the remainder still capturable at the finalized block, and nothing of the key unmined, a repeat sends only
  the void, its check the class's check of that void, made only where a transaction the claim itself named holds the
  capture's event, and answers success naming the capture. A success the module gives for such a capture carries the
  capture's own amount, never the void's; one the core gives from its read of the chain (a repeat once a void held
  unmined is mined) carries no amount, as for any payment it answers from the read. A void the escrow reverted is not sent again, and the
  capture is answered as landed. The void a capture's claim carries is recorded before anything is sent for it, so
  that while it is due, whichever body of the row is presented next (the same capture without it among them) sends it,
  and the row is not final before it. A capture with the void presented after the same capture without it was answered
  is answered from that row, and its void is not sent. A transaction the settler names for an escrow message and
  sends is answered `settlement_pending` naming it, whatever failure the class answers, until the read shows the
  message final.
  Limits: a node that does not answer reads at a block named by its hash (EIP-1898) never lets a message be signed at
  a new nonce, so a first send that never reached it stays `settlement_pending`; a message whose own transaction never
  reached a node, and whose expected amounts another sender's call left while the escrow would still execute it, stays
  `settlement_pending` until another transaction of the gas key at its nonce is finalized; a node that holds neither
  the receipt of an old transaction nor the events and state of its block (a node that keeps recent history only)
  leaves a message that landed by it `settlement_pending`; and where the hold's option stated no position at issue, a
  message that another transaction consumed, or that landed by a transaction whose receipt the node cannot find, stays
  `settlement_pending` (`search-incomplete`) on every repeat; so does one first presented after the payment was drained
  and its kept position dropped. A channel refund (`batch-settlement`'s `refund`) is read by its
  receipt: one that mined and reverted is answered `settlement_pending` naming it by every repeat, whatever the depth of
  its block, since a revert moves nothing and consumes nothing, and lcp's `transaction-failed` needs a failed result
  that consumed the single-use value (read-status rule 12); the cost: its row stays live for as long as it is kept. One
  the finalized chain shows mined and executed, whose own receipt in that block holds the channel contract's
  `Refunded` for the channel its `channelConfig` names, is answered the same way while its block is above the finalized
  one, and once it is finalized is the success, naming it, the row final, so that a refund whose first answer was lost
  is answered once it is shown; any other refund not answered a success stays `settlement_pending`. The refund is sent by x402's class, once, for its
  row: a repeat of the same refund payload sends nothing, and x402's channel manager signing the refund of the same
  channel again, with a receiver authorizer that signs deterministically, makes the same payload, so a refund the chain
  reverted is never sent again by the settler, whether or not the reason it reverted has passed. A refund signed over
  other members is another row, sent once the class's own simulation of it passes.
- **`erc7710`**: `network`; `rpc`; `signer`, the seller's gas key, whose node must answer `eth_simulateV1`. The key
  sends from its first address, so that address is the delegate the leaf delegation must name (or the reference
  implementation's wildcard delegate), and the account the simulation runs from. It registers nothing of its own: on
  each of its networks it is offered to the `evm` module's `exact` registration, which hands it every payment whose
  option names `erc7710`. Where the delegation carries no H, issue that option after the agreement, stating it in
  `extra.legalContextAgreement` (lcp's `withAgreement`): the read settles no redemption otherwise. The settler does not start where the `evm` module does not register `exact` on such a
  network. It simulates the redemption the payment names, then calls `redeemDelegations` on the delegation manager the
  payload names, with one execution that transfers the option's amount to `payTo`. The signer must also give
  `signTransaction` (a transaction to `to` with `data`, signed and not sent, its nonce, gas and fees filled; with viem,
  `signTransaction: async (r) => client.signTransaction(await client.prepareTransactionRequest(r))`) and
  `sendRawTransaction` (viem's, `(r) => client.sendRawTransaction(r)`): the module signs the redemption first, keeps
  the signed bytes in its state, and the record holds their hash before they are sent, since the level that signs no H
  (`x402/exact/eip155/erc7710`) is found only by the transaction the record holds. A send that fails is read on by
  that hash whatever the failure, a lost answer, a send that never reached the node or the node's JSON-RPC error alike,
  since none shows that the node took nothing. A repeat that takes the claim sends the same bytes again where the
  transaction count of the key that signed them, at the finalized block, has not passed their nonce, its pending count
  is not above that nonce (the node holds no transaction of the key there), and no other sale's redemption under the same root delegator is in flight (the repeat then holds that mark, naming them),
  so a send that never reached the node, or a stop before it, is made by the repeat; a nonce is taken once, so the
  bytes land at most once. Where the node shows one of them by its hash unmined and underpriced, and shows none signed
  after it at their nonce, its fee cap below the base fee of the node's latest block, or its tip (for one priced by
  `gasPrice` alone, that price less the base fee) below the tip the node suggests (`eth_maxPriorityFeePerGas`) a whole
  settle wait after the last at that nonce was signed, the repeat replaces it by the same call at the same nonce, the
  tip the larger of the tip it offers (for one priced by `gasPrice` alone, that price) raised by an eighth and the
  node's suggestion, the fee cap the larger of its own raised by an eighth and twice the base fee and the tip, naming
  the replacement in the row before it is sent. A replacement whose send fails and that the node does not show by its
  hash is judged only once the node shows it: the row names again the one the node holds, which a later repeat replaces again (on the
  tip alone, a whole settle wait after that replacement was signed); where the node shows it later, the next repeat
  of the sale names it in the row. A replacement the node refuses stays named, since it may have reached another node:
  with a signer whose signatures differ each time (one that draws its own k), each refused repeat adds one name to the
  row, for as long as the node refuses. Repeats alone never raise the fees again, only a base fee or a suggested tip that rises. The signer's
  `signTransaction` must sign with the fee members the request names. Either can land, and the nonce lets one. The
  same bytes are named in the row again before they are sent, and neither they nor a replacement is sent on a repeat
  where the network's fee budget is spent ([the fee budget](#the-fee-budget)). A new
  nonce is signed only where one finalized block shows that a different transaction took the nonce: the key's count,
  read by the finalized block's hash (EIP-1898), has passed the nonce; the block in which it passed it, found by
  halving the range from the block the node's head was when the redemption was signed, is read by its hash, the
  count is above the nonce there and not at its parent, both read by hash; that block is an ancestor of the finalized
  block, shown from the finalized block's hash through EIP-2935's history contract and, below the lowest block it
  shows or on a node without it, by reading headers by their parents' hashes, at most 1,024 per proof, each proof
  walking on from the lowest block an earlier one or the contract showed (a kept block used only where the node's
  own block at its number is that block, as the `evm` module's passage states); and that block holds the key's transaction at the nonce,
  whose hash is none of those signed at it. The row then stops naming the hash, nothing is sent on that
  repeat, and the claim is answered `unexpected_settle_error`; the next repeat finds the row naming none and redeems
  the sale by a new transaction. Where that block holds one of those signed at the nonce, it landed, and nothing is
  sent again. The search for the block in which the count passed the nonce runs on the first repeat that finds the
  count at the finalized block past it, and the module's state keeps what it found: the range it narrowed, and the
  block itself once the counts by its hash show it, so that later repeats read no count there again and need only
  the finalized block's state, headers and that block's transactions. A lookup by hash that finds nothing is no part
  of the proof: where the node does not hold the finalized block, the block in which the count passed the nonce, or
  the state the search reads, the ancestry is not yet shown, or a read fails, the row keeps naming the hash and
  nothing is sent on that repeat. A block more than 1,024 blocks below the lowest block the history contract shows, or
  below the finalized one on a node without it, is shown over as many repeats as the walk takes, once the block has
  been found. The search reads the key's count at blocks from the one the node's head was when the redemption was
  signed up to the finalized one, which a node that keeps the state of recent blocks only, as a pruning node does,
  holds only for its last blocks. Where the node does not serve a count, the proof rests on what it does serve, never
  on a lookup that found nothing: the search goes on above the blocks whose count it does not serve, and from the
  node's latest block where it serves none at the finalized one, so that the block is found, and kept, while the node
  holds its state, before it is final; a transaction signed at the nonce that the node shows mined names its block;
  and the blocks above the one the node's head was at signing are read whole, at most 8 on a repeat and 256 in all,
  for the key's transaction at the nonce. A block so found is read by its hash, holds the key's transaction at the
  nonce, and is shown an ancestor of the finalized block as above, or through the history contract read at the node's
  latest block, before anything rests on it; the counts by its hash and its parent's are read too and, where the node
  serves them, never contradict it. Where none of these finds the block (no head was noted at signing, or the nonce
  was taken more than 256 blocks above it, on a node that no longer holds that state), the redemption stays
  `settlement_pending` and nothing more is sent for that sale, until a node that holds that state is the seller's
  `rpc`; the proof's answer names the reads the node did not serve. The module's calls for these proofs are at most
  four at once at an endpoint, and are spaced after it answers that it is asked too fast. A
  named redemption the node mined and reverted, at whatever depth below the finalized block, is never a failure of
  the sale: it moved nothing and consumed nothing, and the delegation is left usable. Neither level holds a
  single-use value, so nothing the module reads shows the sale unpaid or the delegation unconsumed (a simulation shows
  only that a redemption would execute, as it would through a delegation that already paid the sale by another
  transaction). The settle that waited for its receipt, and every repeat while its block is above the finalized one,
  answer `settlement_pending` naming it: on the level that signs no H, lcp's lookup of the named transaction reads it
  `pending`, `search-incomplete` (the profile, rule 8; `read-status` rules 12, 20 and 23), and the module answers that
  read, composing nothing beside it; on the salt level it holds no act, and lcp's search for H answers as it reads.
  Once the finalized chain shows the redemption mined and reverted (its receipt's block, by its hash, shown on the
  finalized chain), it took its nonce and moved nothing, so it can never pay the sale: the repeat that reads it so
  takes it out of the row, sending nothing, and is answered `unexpected_settle_error`; a success given on its receipt at
  the head, before a reorganisation made it revert, is withdrawn then (`success-withdrawn` in the operator log). The
  next repeat finds the row naming nothing and redeems the sale by a transaction of its own, after the simulation
  passes again, whose success names in `extra.supersedes` the one given before, as for a redemption the chain dropped.
  The cost, stated: each redemption the chain reverts after its simulation passed costs the gas key its fee, and the
  sale is redeemed again only on a repeat. One transaction is one sale's payment, before its receipt and after
  it: the module keeps, by the hash of each redemption it signs, the sale it was signed for, and where a signing gives
  a sale the bytes of another sale's redemption (the level that signs no H gives two sales of one price the same call;
  a signer answered by a node behind signs it at a nonce already taken, which is then the same transaction) nothing is
  sent or named for that sale, and it is answered `unexpected_settle_error`; its repeat signs again, and is redeemed by
  its own transaction once the signer is answered the key's next nonce. That record goes only once the key's
  transaction count at the block the node names `finalized`, read by that block's hash, is above the redemption's
  nonce; the module keeps that count as the key's floor, which never falls, and sends nothing signed below it. So the
  records kept are one for each redemption signed at a nonce the finalized chain had not passed when the module last
  sent a redemption, and one list of them for each key. Where several redemptions were signed at one nonce and the
  node shows one of them mined, a repeat names that one in the row, so that the read is of the one that landed. A
  redemption whose buyer never asks again does not hold back the other sales: where it never reached the node and the
  next sale of the same price signs the same bytes, that sale's settle sends those bytes for the sale that owns them,
  as that sale's own repeat would (their nonce still the key's next, the finalized chain not past it, the node holding
  nothing there, under the mark, which passes to their sale), and is itself answered `unexpected_settle_error`, its
  repeat redeemed by its own transaction; and where the node holds it unmined and underpriced, at the lowest unmined
  nonce of the gas key or under the mark a later sale of the same root delegator waits on, that sale's settle or
  repeat replaces it by the rule above, for the sale that owns it. Such a replacement is not in the other sale's row
  when it is sent: it is kept, with the sale it is for, among those signed at its nonce, and that sale's next repeat
  names it in its row before it judges any of them, and counts it against the fee budget then. Only a redemption the
  key that signed it still signs for is replaced. One redemption
  per sale: each sale through a delegation is its own row, keyed by the delegation and the H the payment echoes, and
  the same sale presented again, in sequence or at once, is answered from its row. x402's ERC-7710 is one-time or
  multi-use, its caveats the limit, so a second sale through a multi-use delegation is redeemed where its simulation
  shows the transfer. On the level that signs no H the H is not signed, so whoever presents the payload chooses it:
  what can be redeemed through one delegation, beyond what the delegator holds, is bounded by the caveats the
  delegator signed, and by nothing else. One
  redemption per root delegator (the payload's `delegator`, whose funds the transfer moves) is in flight at a time on
  a network, whatever delegation it comes through: a second sale's settle waits, up to half the settle wait, until
  the first's is mined or can never land, and only then simulates its own, so that two leaves under one root
  delegation, or two delegations of one delegator, are simulated one after the other and a delegation with one use
  left is sent once; where the wait ends first, nothing is sent and the answer is `unexpected_settle_error`. The
  first's mark ends only on what the node shows, never on its age once it names a redemption: the redemption, or
  another signed at its nonce (one it replaced, or its replacement), mined (a receipt, or the node's answer for its
  hash naming a block), or, where the gas key signed it, the key's count at the node's latest block past that nonce;
  one finalized block showing that it or another transaction took its nonce, or the signing key's count at the
  finalized block, read by its hash, past its nonce; or, where the gas key signed it, the node's pending count showing
  no transaction of the key at that nonce, which is still the key's next, and then the second sale's redemption is
  signed at that same nonce, so that of the two one can land. Where the second sends nothing, the mark keeps naming
  that nonce for the next sale, which is signed at it only where the node's pending count, read just before signing,
  shows no transaction of the key held there, whichever scheme sent it. That mark ends once the nonce is taken: the
  gas key's count at the node's latest block past it, or, for a key the settler no longer signs with, that key's count
  at the finalized block past it; meanwhile a repeat of the sale whose redemption it names may still send, or replace,
  those kept bytes at that nonce. So the module never signs at a nonce at which the node holds a transaction of the
  gas key, other than its own replacement of the sale's own held redemption, and a pending count it could not read
  signs nothing. A lookup by hash that finds nothing ends nothing: while the node's pending count shows a transaction
  at that nonce, the second sale is sent nothing, however long the first waits unmined. A redemption signed by a key
  the settler no longer signs with ends its mark only on a receipt, the node's answer naming its block, or a finalized
  fact about that key's nonce. A mark whose settle named no redemption,
  which therefore sent none, lapses after the settle wait; that settle then sends nothing, since it names its
  redemption by swapping the mark it holds. A transaction is one
  sale's: two sales of one price on the level that signs no H are one call, and signed at one nonce the same bytes,
  so such a redemption is not sent for the second sale, answered `unexpected_settle_error`; its repeat, which is
  submitted again since nothing of it was sent, redeems it by its own transaction once the key's nonce has moved on.
- **`hedera`**: `network`; `signer`, the seller's fee-payer account and its key (`FacilitatorHederaSigner`): the class
  takes only a payment whose transaction id names an account it manages as `extra.feePayer`; `mirror`, the seller's
  Mirror Node REST base URL, which lcp's read and the fee count use; `archival`, optional, true where it holds every
  record since the network began. `@x402/hedera` 2.31.0 makes the signer from its parts rather than from a key alone:
  `toFacilitatorHederaSigner` over `signAndSubmitTransaction` from `createHederaSignAndSubmitTransaction` (a client per
  network, such as `createHederaClient`'s, and the fee payer's `PrivateKey`), `verifyPayerSignature` from
  `createHederaVerifyPayerSignature`, and `preflightTransfer` from `createHederaPreflightTransfer`.
- **`lnbtc`**: `network`, x402's `lnbtc` id of Bitcoin mainnet (`lnbtc:000000000019d6689c085ae165831e93`) or testnet3
  (`lnbtc:000000000933ea01ad0ee984209779ba`). The buyer's node paid the invoice before the preimage reached the buyer,
  so settling moves nothing: the module makes the scheme's validation through lcp's `validateExactLnbtc`, answers the
  invoice's payment hash as the transaction, names no payer, and reads nothing. x402's scheme forbids `/verify` for
  this flow, so `/verify` answers `unsupported_scheme`; `/settle` makes the validation before the record's claim.
- **`near`**: `network`; `signer`, the seller's relayer account and key with its RPC node (`FacilitatorNearSigner`),
  which wraps the payer's NEP-366 delegate action in a transaction of its own and pays its gas and one-yoctoNEAR
  deposit; `rpc`, the seller's RPC node. lcp's read reads a transaction the settler relayed with the relayer's account
  as its signer, and a node that reads a receipt back to its transaction (`EXPERIMENTAL_receipt_to_tx`, nearcore 2.12.0
  and later, on a node that tracks every shard) lets the read name the payer's every relayed act, the ones another
  relayer sent among them; a change the node does not read back, and that no transaction the read read lists, ends the
  read there with `history-gap`.
- **`polkadot`**: `network`, `polkadot:68d56f15f85d3136970ec16946040bc1` (Polkadot Asset Hub) or
  `polkadot:67f9723393ef76214df0118c34bbbd3d` (Westend Asset Hub); `rpc`, an HTTP JSON-RPC endpoint. The payer signs
  and pays every fee. A node that keeps the state of every block (an archive node) gives the events of any block; a
  pruning node discards the state of older blocks, and a block that holds the extrinsic and whose state is discarded
  keeps the answer `settlement_pending`. The runtime metadata is loaded on the first payment for the network, and again
  whenever the node's runtime version changes. A success names `<block hash>-<extrinsic index>`; a pending answer
  names the extrinsic's hash. Before it submits, the module keeps in its state the head at which the chain answered the
  extrinsic valid, which proves the era's last block, and, where the option states no position, the block after the
  finalized head it read then, from which its read's search starts: a place to start, never a bound, from which the
  search proves nothing. What it kept goes once a read shows the payment final. The kind's `extra.acceptsZero` is `[]`: lcp's option filter takes a positive amount only
  (its profile's rule 1), and a `transfer_keep_alive` of 0, dry-run on Westend Asset Hub at block 19635446, dispatches
  and emits no event.
- **`solana`**: `network`; `node`, the seller's JSON-RPC endpoint, one whose `getFirstAvailableBlock` is at or below the
  slot at which each payment was issued. The read starts at the position at issue the option states, a finalized slot
  and its block's hash, which lcp's `reference` takes from the option; the module reads no position of its own: a slot
  read at the claim lies above any earlier transaction under the same H, a client retry's first among them, which a read
  given that slot answered `failed` for a paid sale. From the option's position the read can walk the chain's blocks and
  prove absence, as its profile states; with none, it lists the buyer's account to the end the node lists, settles on
  any act under H it finds, makes no walk, and answers `pending`, `absence-unproven`, where it would otherwise state
  absence. `signer`, the seller's fee payer (`FacilitatorSvmSigner`), which co-signs every
  transaction the payer signed and, on the channel forms, pays the channel's rent; `transactionVersions`, optional, the
  message versions the classes accept (their default `[0, 1]`). `upto` and `batch-settlement` need the payment-channels
  program, which is deployed on devnet and testnet and not on mainnet: on Solana mainnet
  (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`) only `exact` is registered. Their channels are kept in the settler's
  database. `upto` is settled in the order x402's `upto` resource server sends it: `/verify` of the opening as the buyer
  sent it, then `/settle` of its deposit before the resource server's handler runs and of its claim after, each
  carrying the `type` (`deposit`, `claim`) that server adds. A claim needs the voucher of the option's
  `extra.receiverAuthorizer`, which the module does not sign: the resource server signs it with its own key. A claim
  is read from its channel: it has landed where a finalized transaction on the channel succeeded with the
  payment-channels program's `settle_and_seal` of it and, for a positive amount, the voucher the program checked is
  the claim's own: the instruction just before `settle_and_seal`, which alone the program reads, is the ed25519
  precompile's check of the claim's voucher signature by the authorized signer the payload names over the channel,
  the amount and the expiry, byte for byte in the one layout the program takes; and it has not landed while the
  channel account reads `Open`. A claim landed by another route, a
  transaction the settler did not name, that carries the presented claim's voucher signature is read as the body
  presented only for a row the settler gave to the class at a `confirmed` slot below the slot the transaction landed
  in, which the module keeps when it first gives the row to the class, and of those, for the first row read against
  the transaction: the voucher covers the channel, the amount and the expiry and no other member of the body. So the
  identical claim, given to the class before it landed by another route, is answered success where it is the first
  such row read against the transaction; any other body carrying the same voucher, and a body first given at a
  `confirmed` slot at or past the one the transaction landed in, is answered `invalid_transaction_state`. A body given
  after the transaction landed but while `node`'s `confirmed` slot was still below it counts as given before: how wide
  that window is depends on how far `node` lags the cluster. A transaction the settler named is decided by the row
  that named it. Each transaction the class sends for a claim is kept in the claim's row, with its blockhash in the
  module's state, before it is sent; it is not sent where either cannot be kept or another settle has taken the claim.
  A transaction sent for a claim can no longer land where the node shows it landed and failed at `finalized`, or where
  the node holds no status for it and its blockhash has ended: `isBlockhashValid` answers `false` at `finalized` at a
  `finalized` slot at least 150 past the context slot of the first answer of `true` at `confirmed`, the rule of lcp's
  `x402-upto-solana` profile. The module asks `node` for that first `true` just before the send, and at each read
  until one comes. A node answers `false` at `finalized` for a blockhash its `finalized` bank does not hold yet as
  well (a signer that builds on a `confirmed` blockhash, or a `node` behind the signer's node), so until such a `true`
  is seen, and until the bound is passed, the claim stays `settlement_pending` naming the transaction, and nothing is
  sent again. x402's `upto` class (`@x402/svm` 2.31.0) keeps each channel's claim in a window of its own process for
  120 seconds from the settle that opened it, released only where that settle's simulation failed or it failed
  outright: within the window, that process answers another settle of the channel `duplicate_settlement` and sends
  nothing. So after a claim whose send never reached the node, the settler that sent it answers the repeats
  `settlement_pending` naming that transaction until its blockhash has ended, then gives the claim to its class again,
  which answers `duplicate_settlement`, sending nothing, until the window closes; another settler process on the same
  database has a window of its own. A claim's voucher expires at the opening's time plus the route's
  `maxTimeoutSeconds`, after which the class refuses it (`invalid_upto_svm_payload_expired`): where it expires inside
  the window, that settler can no longer make the claim, and the channel stays open with nothing paid to the seller.
  The settler enforces no floor on `maxTimeoutSeconds`. On a local validator (Agave 4.4.1), with one settler process
  and a claim whose first send never reached the node, the claim was paid about 122 seconds after its first settle, at
  blocks of about 125 ms and of about 420 ms alike, and the voucher counts from the opening: at blocks of about 420 ms,
  a route of 150 seconds paid a claim made 16 seconds after the opening and did not pay one made 40 seconds after it,
  and a route of 60 seconds was not paid. So, as guidance, give a Solana `upto` route at least about 125 seconds more
  than the longest time from the opening to the claim: 150 seconds covers a claim made within about 25 seconds of the
  opening, and the 300 that x402's resource server sets where the route names none (`@x402/core` 2.31.0,
  `buildPaymentRequirements`) one made within about 175 seconds.
  The read lists one page of the channel's signatures, the latest 1,000 at `finalized`: where more than 1,000
  transactions name the channel's address after the claim's, which anyone can add, a landed claim reads not shown
  (`search-incomplete`), and its repeats are never answered success. `batch-settlement`'s `claim`, `seal` and
  `settle`, which x402's channel manager sends, go to the class's `settle`, which checks each before it sends anything
  (the channel, its status, and the payer authorizer's voucher), each time they are sent: they are not recorded, and
  the program moves nothing twice for them; the class's `verify`, which takes only what a buyer sends, answers them at
  `/verify`.
- **`starknet`**: an object `{ networks }`, one entry per network: `network`; `rpc`, a JSON-RPC node (specification 0.9
  or later) that serves `starknet_traceTransaction` and `starknet_simulateTransactions`; `executor`, an `address` and
  its `signer`, the account the payer's outside execution names as its caller, stated as `extra.feePayer`, which
  sends and pays for the transaction that executes it; `maxFee`, optional, the most one settlement's resource bounds
  may pay, in fri; `skewMarginSeconds` (default 60) and `minSettleMarginSeconds` (default 30), optional, the scheme's
  margins. x402 specifies Starknet and publishes no code for it, so the module is written to x402's scheme text and
  lcp's profile. On `starknet:SN_SEPOLIA` the kind's `extra.acceptsZero` names `x402/exact/starknet`, and an option of
  amount `"0"` is taken on STRK (`0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d`) and USDC
  (`0x53b40a647cedfca6ca84f542a0fe36736031905a9639a7f19a3c1e66bfd5080`), the tokens on which lcp's `starknetFloor`
  answers 0 (its profile's rule 24): a `transfer` of 0 of each, simulated on Starknet Sepolia at block 18422698, emits a
  `Transfer` of 0. lcp refuses `"0"` on any other token, `starknet/option-malformed`, which the module answers
  `invalid_payment_requirements`. On `starknet:SN_MAIN` the list is `[]`.
- **`stellar`**: an object `{ networks }`: `network`; `rpc`, a Stellar RPC endpoint that holds the history the read
  searches; `source`, the seller's funded account as a signer (`address` and `signTransaction`, such as x402's
  `createEd25519Signer` of `@x402/stellar` or a SEP-43 wallet), the transaction's source, which pays its fee;
  `maxTransactionFeeStroops`, optional (default 50,000); `inclusionFeeStroops`, optional (at least 100, default
  100); and `eventsTimeoutMs`, optional, the most one `getEvents` call of the read may take (without it, each is bounded
  by the read's deadline alone, since an RPC scans up to 10,000 ledgers per call). It serves the agreement form, the option whose `extra.assetTransferMethod` is `lcp-precondition`: the module
  builds the transaction around the buyer's operation and preconditions, unchanged, signs it as its source, and carries
  the buyer's payload signature with its own.
- **`sui`**: an object `{ networks }`: `network` (`sui:mainnet`, `sui:testnet` or `sui:devnet`); `graphql`, the seller's
  GraphQL endpoint. It serves the path where the buyer pays gas and the gasless path (`extra.gasless`), and holds no
  key. A transaction already executed is refused at `/verify`, `invalid_transaction_state` (`sui/executed-by-payer`),
  whoever presents it, since `isValid: true` tells the caller that a settle may follow; its `/settle` answers a failure
  naming it. One not executed is refused `invalid_transaction`
  (`sui/object-version-unavailable`) where the GraphQL endpoint shows an object it names at a version (its gas payment,
  each owned or immutable input, each object it receives) at a later version, no longer live, or held under another
  digest at that version: Sui's simulation answers success for it, and execution refuses it. The kind's `extra.acceptsZero` names `x402/exact/sui`: a
  transfer of 0 executes where the buyer pays gas (Sui testnet transaction
  `7EjfN1kqGng3phZjqgCzy8RRRXCP2Ybt7mikGgjBUwKA`, status `SUCCESS`, its only balance change the sender's gas), and at
  0 the signed transfer must name the option's payee. lcp's option filter refuses 0 on the gasless path.
- **`ton`**: `network`; `signer`, the seller's highload-v3 wallet and its node (`FacilitatorTvmSigner`), which relays
  the payer's W5 request in a message of its own and pays its gas; `reader`, lcp's `TvmReader` over the seller's TON
  Center v3 index.
- **`tron`**: `network`, `tron:<chain id in decimal>`; `fullNode` and `solidityNode`, the base URLs of a FullNode that
  keeps the block history (not a lite FullNode) and of a Solidity node, with java-tron's HTTP API. The payer signs and
  pays every fee.
- **`xrpl`**: `network`; `node`, the seller's rippled or Clio JSON-RPC endpoint, holding the ledgers from each payment's
  issue to the validated ledger; `waitMs`, optional, how long a settle waits for its transaction in a validated ledger
  (default 30 000); `maxFeeDrops`, optional, the most fee a payment may sign (the class's default, 10 000). The node may
  answer in API version 1's members or version 2's (`tx` answers `tx` and `meta`, or `tx_blob` and `meta_blob`). lcp's
  read searches the payer's history to the validated ledger `server_info` names. A `tx` answer in no validated ledger
  and with no metadata, as rippled answers for a submission it refused and keeps (`tefPAST_SEQ`, `tefMAX_LEDGER`) or for
  one no closed ledger holds yet, reads as not found, never as a search read whole: lcp's read then decides by the
  payer's account. Both paths refuse a payment that names a `Delegate` or carries `Memos`, as x402's scheme requires.
  The multisigned path checks the `Payment`'s `Destination`, `DestinationTag` and `Amount` against the requirements, the
  tag by the class's rule (where the requirements name one, a 32-bit unsigned integer the `Payment` carries; where they
  name none, any); `SendMax` by the class's rule (none on XRP; on an issued currency, required, of the `Amount`'s
  currency and issuer and no less than it); no `Paths`, no `DeliverMin` and no partial-payment flag; the fee against
  `maxFeeDrops`; and `LastLedgerSequence` by the class's rule (`verifyLedgerExpiry`): above the validated ledger,
  else `invalid_exact_xrpl_payload_expired`, and at most the class's `getMaxLastLedgerSequence`, the validated ledger
  plus the requirements' `maxTimeoutSeconds` divided by 5 and rounded up, plus 2, else
  `invalid_exact_xrpl_payload_lastledgersequence_too_large`. Each signer is held to rippled's rule for its key: its
  regular key, or its master key where that is not disabled; a signer list's
  entry need not be a funded account, and one that is not signs with the key its address derives from. For `upto`, the
  payer opens a payment channel to `payTo` and signs one claim off the ledger; at `/settle` the resource server adds
  `settlementTransaction`, a `PaymentChannelClaim` its `payTo` key signed for the actual charge with `tfClose`, which
  the module checks and submits unchanged; `/verify` refuses a payload that already carries one, and `/settle` refuses
  one that carries none with `invalid_upto_xrpl_missing_settlement_transaction` at any charge, as the scheme requires.
  A settle-time `amount` that is not a string of canonical drops (zero, or a positive decimal with no sign, space or leading zero,
  below 10^17) is refused `invalid_payment_requirements` (`x402/option-malformed`) before anything is submitted. A
  claim in a validated ledger with `tesSUCCESS` is a success only where its metadata shows the channel's `Balance` at or
  above the charge: a claim on a channel that expired by the ledger it lands in closes it delivering nothing and still
  answers `tesSUCCESS`. Metadata that shows no node of the channel does not show what the claim did, and is unreadable,
  never a failure: `/settle` answers `settlement_pending` naming the claim, and a repeat reads it again. Against such
  metadata a bare close is judged by the presented `amount`; a repeat whose `amount` is not canonical drops is
  unreadable as well, answered `settlement_pending` naming the claim, and the row stays open. Nothing bounds that
  state: a validated transaction's metadata does not change, so on a node that leaves the channel's node out, every
  repeat of a claim that carries a `Balance`, and every repeat of a bare close at a charge above zero or one that is
  not canonical drops, is answered `settlement_pending`, until an answer that shows the node, from another server or a
  corrected one; a bare close repeated at a charge of `"0"` asks nothing, and is answered by the read. `/settle`
  answers a claim short of the charge `transaction_failed`; a repeat of the payment, after that answer or after a lost
  one, is answered `invalid_transaction_state` naming the claim, and the row is final. A repeat after a lost answer is
  judged by the charge of the claim the record holds, the `Balance` it carries, whoever presents the payment next; one
  that presents another claim is answered `invalid_transaction_state` naming the record's, and the row is left as it
  was. `upto` is at coverage `none`: a claim that delivered the charge is answered success only where lcp's read of the
  channel's create places it after the agreement the option states (`extra.legalContextAgreement`), as
  [at coverage `none`](#at-coverage-none) says.

The `cardano`, `concordium` and `ton` modules take an lcp reader in `reader` rather than a node's URL, and lcp ships the
interface but no implementation: `CardanoReader` of `@integraledger/lcp/cardano`, `CcdReader` of
`@integraledger/lcp/ccd` and `TvmReader` of `@integraledger/lcp/tvm`, each documented member by member on its API page
([`cardano`](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/reference/api/cardano.md),
[`ccd`](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/reference/api/ccd.md),
[`tvm`](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/reference/api/tvm.md)), with the calls each
makes in
[Rails: reading settlement](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/guides/rails.md#reading-settlement).
Write one over your own indexer or node. Its `network` is the module's `network`: the module refuses to start where they
differ. Each call is read-only and bounded by your own timeout and byte limit, and rejects on any failure, with lcp's
`ReaderError` (`@integraledger/lcp/evm`) where the kind is known: a rejection reads as `unreadable`, never as absence.
An item the endpoint does not hold is answered only in the form the interface names for it (`null`, or
`{ notFound: true, ... }` with the point the interface asks for), and only where the endpoint answered in the form it
documents for a missing item. lcp makes no other call, so the endpoint, its credentials, its timeouts and its retries
are yours.

### What stops the start

`serveProfileFacilitator` rejects with the first of these it meets, in this order, having closed what it opened; each
message starts as shown:

| The configuration | The message |
|---|---|
| `listen` is not `host:port` | `listen must be "host:port"` |
| `credential` holds a character RFC 6750 does not admit | `credential must be a bearer token` |
| A fee budget whose amount is not a positive integer, or whose period is not a positive whole number of seconds | `the fee budget of <network>: its amount is not a positive integer`, `the fee budget of <network>: its period is not a positive number of seconds` |
| Two fee budgets on one network | `<network> has two fee budgets` |
| Postgres cannot be reached, or the tables cannot be created ([The database](#the-database)) | the driver's own error |
| A module's member it refuses, the modules taken in the order of their names | `casper on <network>: not served` (`casper:casper`), `casper on <network>: the signer reads`, `casper on <network>: the signer's speculative execution goes to`, `casper on <network>: the signer names the chain`; `the Cardano reader serves`; `the Concordium signer and reader must serve`; `lnbtc: <network> is not an lnbtc network`; `not a Starknet network`, `the executor's address is not an account address`; `not a Stellar network`, `the source account's address is not an account strkey`, `the fee ceiling must be positive, and the inclusion fee at least 100 stroops`; `not a Sui network`; `the TON reader serves` |
| An `evm` network registering `auth-capture` whose signer does not give `signTransaction` and `sendRawTransaction` | `evm on <network>: auth-capture needs a signer` |
| An `erc7710` signer that does not give `signTransaction` and `sendRawTransaction` | `erc7710 on <network>: the signer must give` |
| An `erc7710` network where the `evm` module does not register `exact` | `an own module is offered to exact on <network>, which no module registers` |
| A module's class that states `pairings`, `key`, `acceptsZero` or `feeBudget` in its `extra` | `<network>: a module's facilitator states` |
| Two registrations of one scheme on one network | `two registrations of <scheme> <network>` |
| Two modules behind one registration whose keys sign for different purposes | `<scheme> on <network>: its modules' keys sign for` |
| A fee budget on a network no module serves | `the fee budget of <network>: no module serves it` |
| A fee budget on a network where a keyed module neither counts nor shows its fees (`ton`, `concordium`) | `the fee budget of <network>: the <module> module's key pays fees it neither meters nor shows` |
| A keyed module, and no `credential` | `a module holds a key (<scheme> on <network>, ...): credential is required` |

Any other rejection is the error of a call the start makes, such as the listen's `EADDRINUSE`.

## Keys

`extra.key` states what the module's key signs, by one of three values:

| `extra.key` | The key | Modules |
|---|---|---|
| `none` | The module holds no key and signs nothing: it submits what the payer signed, and the payer pays the fee. | `cardano`, `lnbtc`, `polkadot`, `sui`, `tron`, `xrpl`, and `aptos` with `sponsor: false` |
| `relayer` | The key sends the transaction and pays its network fee. | `casper`, `erc7710`, `evm`, `near`, `starknet`, `stellar`, `ton` |
| `fee-payer` | The key co-signs the payer's transaction as the account that pays its fee. | `algorand`, `aptos`, `concordium`, `hedera`, `solana` |

Each chain's own name for the role (a gas key, a sponsor, a source account, an executor) stays in its module's notes
above. The key is always the seller's: the operator's code makes the signer object the module's class takes and passes
it in the configuration, and its address is in `/supported`'s `signers`. One kind states one purpose: two modules
behind one registration whose keys sign for different purposes are refused at start.

## The credential

The resource server names the payee and the amount, and a keyed module pays a fee for whatever it submits, so an open
settler would spend the seller's money on payments between other parties. A deployment with a module whose key is not
`none` therefore does not start without `credential`. Every call, `GET /supported` included, must then present it as
`Authorization: Bearer <credential>`; the settler compares the SHA-256 of what is presented with that of the credential
in constant time, and answers a call without it `401` `{"error":"unauthorized"}` with `WWW-Authenticate: Bearer`,
before it reads the body, closing the connection. A keyless deployment may set one too, with the same effect.

## Security

The settler serves plain HTTP (`node:http`, no TLS option): the credential and every payment cross the network in clear
unless TLS is in front of it. Bind `listen` to loopback or a private interface and terminate TLS in a proxy before it,
or run the settler on the resource server's own host. The credential is its only gate: anyone who holds it can have a
keyed module pay fees for payments between other parties, without limit unless a fee budget caps them ([The fee
budget](#the-fee-budget)), so keep it as you keep the keys, and set a budget on each network whose fees a key pays (the
`ton` and `concordium` modules take none). The keys live in the operator's process, as the signer objects passed in; the
settler reads no key material itself, and names a node in an error by its origin alone. It does not check that H is the
one the resource server issued, nor that the resource server has not accepted it before ([What it is](#what-it-is)):
those checks are the resource server's.

## What `/supported` states

`GET /supported` answers `{kinds, extensions, signers}` as x402's facilitator class gives it. Each kind is
`{x402Version: 2, scheme, network, extra}`, one per scheme on each configured network, and its `extra` holds:

| Member | Value |
|---|---|
| `extra.pairings` | The lcp pairing ids the kind submits. A scheme on one network can hold several forms, so the scheme alone does not name them. |
| `extra.key` | `none`, `relayer` or `fee-payer` ([Keys](#keys)). |
| `extra.acceptsZero` | The pairings of `extra.pairings` the kind settles at an amount of zero; `[]` where none does. An option of amount zero whose pairing it does not name is refused `invalid_payment_requirements`. |
| `extra.feeBudget` | `true` on each kind of a network whose fee budget the operator set; absent otherwise. Neither the amount nor what remains is stated. |
| The class's own members | Kept unchanged, such as `assetTransferMethod` on Tron and Polkadot, `feePayer` where a fee payer co-signs, and `areFeesSponsored` on the XRP Ledger and Stellar. No module's class may state one of the four members above: the settler refuses one that does at start. |

`signers` is keyed as x402's class keys it, by CAIP family (`eip155:*`, `solana:*`, ...), and holds the address of every
key that signs on that family. A seller reads `extra.key` to know what a deployment must hold, `extra.pairings` to know
which forms it can offer with this settler, and `extra.acceptsZero` before choosing a zero agreement amount.

## Verify and settle

Both `POST /verify` and `POST /settle` take x402's facilitator request,
`{x402Version: 2, paymentPayload, paymentRequirements}`, with `paymentPayload.x402Version` 2. A refusal answers `200`
with the refusal in its body.

```ts no-check title="verify.ts"
import { serveProfileFacilitator } from "@integraledger/profile-facilitator";

const settler = await serveProfileFacilitator({
  listen: "127.0.0.1:4022",
  store: { url: process.env.DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/postgres" },
  settleWaitMs: 30_000,
  tron: [{ network: "tron:728126428", fullNode: "http://127.0.0.1:8090", solidityNode: "http://127.0.0.1:8091" }],
});

const requirements = {
  scheme: "exact",
  amount: "10000",
  asset: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
  payTo: "TCwX1UeSkVfu43HD5xNMmFqDR2Xgjdxihx",
  maxTimeoutSeconds: 60,
  extra: { assetTransferMethod: "lcp-trc20-memo" },
};
// The first network is configured, and its payload is not a Tron transaction; the second is not configured.
for (const network of ["tron:728126428", "tron:3448148188"]) {
  const body = {
    x402Version: 2,
    paymentPayload: { x402Version: 2, payload: { transaction: "0a02" } },
    paymentRequirements: { ...requirements, network },
  };
  for (const path of ["/verify", "/settle"]) {
    const res = await fetch(`http://127.0.0.1:4022${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    console.log(path, res.status, JSON.stringify(await res.json()));
  }
}
await settler.close();
```

```text
/verify 200 {"isValid":false,"invalidReason":"invalid_payload"}
/settle 200 {"success":false,"errorReason":"invalid_payload","transaction":"","network":"tron:728126428"}
/verify 200 {"isValid":false,"invalidReason":"invalid_network"}
/settle 200 {"success":false,"errorReason":"invalid_network","transaction":"","network":"tron:3448148188"}
```

### The position at issue, and the agreement

The settler reads no position of its own. Each read starts from the **position at issue** the option the payment
answers states, `extra.legalContextPosition`: a final block of the option's network, its number and its hash, which
lcp's `reference` takes from the option as the seller issued it, never from the buyer's `accepted`. At coverage `none`
the read also places the payment against the **agreement** the option states, `extra.legalContextAgreement`. The
seller writes both into the option before H is made ([the starting point](https://github.com/IntegraLedger/integra-protocol/blob/main/docs/guides/seller.md#the-starting-point)):

- **One per H.** Every option issued under one H states the same position, the paid request's among them:
  `reference` refuses a payment whose `accepted` states another, `x402/accepted-not-option`.
- **Read in the background.** A timer reads the chain's latest final block and keeps it; an option takes the one kept
  when its H is made. An older block is as right as the newest, and only lengthens an unpaid sale's search.
- **Solana.** Refresh it every second or two: the search reads every block whole, and each second of the block's age
  adds about 7 to 17 MB to an unpaid sale's. Take the slot and its hash from one `finalized` `getLatestBlockhash`
  answer, its `context.slot` and `value.blockhash`: two calls can name the slot of one block and the hash of
  another, which the read answers `unreadable`, `position-mismatch`, at every call.
- **Cardano.** The final head is the block the ledger's security parameter below the tip: 2,160 blocks on mainnet and
  Preprod, 432 on Preview.

An option that states no position is read as its pairing reads with none: only a read of the chain's state can then
prove an unpaid sale absent, as on x402's Permit2 pairings, and otherwise it reads `pending`, `absence-unproven`, where
it would read `failed`. The one
position a module keeps of its own is Polkadot's: where the option states none, the `polkadot` rail keeps, before it
submits the extrinsic, the block its search starts from, a place to start and never a bound, from which the search
proves nothing.

### At coverage `none`

A pairing at coverage `none` carries H in nothing the payer signs: only an agreement shown before the payment binds it
to the sale ([read-status](https://github.com/IntegraLedger/integra-protocol/blob/main/lcp/profiles/read-status.md),
rule 7), and lcp's read settles it only once it shows the payment after the agreement the option states. The settler
answers what that read shows, never what the class's success alone says. The settler's such pairings are
`x402/exact/eip155/erc7710`, `x402/exact/aptos`, `x402/exact/hedera/transfer-executor` and `x402/upto/xrpl`:

- **A success only once placed.** The class's success shows only that the payment landed, so the settler keeps its
  transaction in the row and reads it. `/settle` answers `success` only where lcp's read places the payment after its
  agreement: `settled`, and the row is final; or `pending`, `below-mark`, finality alone left, and the row stays open
  as a success at the head does on every other pairing. `failed`, a payment at or before the agreement, is answered
  `invalid_transaction_state` naming it.
- **Until the read places it** (`pending`, `agreement-unshown`: no agreement stated, or none shown yet; or a read that
  tells nothing), no success is answered: the row stays open naming the transaction, `/settle` and every repeat answer
  `settlement_pending` naming it, nothing is sent again, and the operator log has `success-withheld`. The repeat whose
  read settles it is answered the success. An option that states no agreement is never placed, so its payment is never
  answered `success`.
- **A payment the read shows landed is never refused**, at any coverage: where it is above the final mark
  (`below-mark`) or not yet shown after its agreement (`agreement-unshown`), `/settle` answers `settlement_pending`
  naming its transaction, whatever the class's checks answer, the payer's own broadcast among them, so that a buyer is
  never told it did not pay when it did.

### `/verify`

`/verify` moves nothing. In order; the first refusal is the answer:

1. The request's shape: `invalid_x402_version`, `invalid_payload`.
2. The network is one a module serves, else `invalid_network`, and the scheme one a module registers on it, else
   `unsupported_scheme`. Where an own module claims the payment (by a member of the option, or by what the payment
   holds), it goes to that module, else to the registration's class. On `lnbtc` the answer is `unsupported_scheme`.
3. lcp's checks of the pairing, from the payment and its requirements alone. A refusal carries x402's reason and, on
   the `algorand`, `aptos`, `casper`, `hedera`, `solana`, `starknet` and `sui` modules, lcp's refusal code as
   `invalidMessage` (on `starknet` and `sui`, the module's own code where its own check refused).
4. The record: a payment it holds, claimed or final, is refused `invalid_transaction_state`, since `isValid: true`
   tells the caller that a settle may follow. A later message the record does not hold (a batch settlement's `claim`
   and `settle`, and `seal` on `solana`) is not looked up.
5. What the kind declares: an amount of zero whose pairing `extra.acceptsZero` does not name, and a form outside the
   pairings of the module the payment goes to, are refused `invalid_payment_requirements`. A later message of a
   multi-step scheme (an escrow's capture, void or refund; a channel's claim, settle or refund) pays no option's
   amount, and the zero rule does not hold it.
6. The fee budget, where the module's key pays the fee: a spent budget is refused `fee_budget_spent`.
7. The class's verify, unchanged, with its own reasons.
8. lcp's read of the chain: a payment the chain shows final (landed, or consumed by another act) is refused
   `invalid_transaction_state`. A read that fails goes to the operator log and leaves the class's answer.

Step 8 is not made for a later message the record does not hold, which the class's verify answers.
The answer is `{isValid: true, payer}` or `{isValid: false, invalidReason, invalidMessage?, payer?}`.

### `/settle`

1. Steps 1 to 3 of `/verify`, with `errorMessage` for `invalidMessage`; `lnbtc` is served here.
2. The record: a final row is answered `invalid_transaction_state` naming the transaction it holds, never a second
   success. A batch settlement's `claim` and `settle` (and `seal` on `solana`), which carry no single-use value and
   which the channel contract or program makes inert on a repeat, are not recorded: what the kind declares, the fee
   budget, the class's check and its settle are made each time, and the answer is the class's; a refusal by its check
   is answered with its reason alone, with no `errorMessage`. Where the check leaves the request's wait no time, the
   settle is not made, and the answer is `unexpected_settle_error`.
3. What the kind declares, as `/verify` checks it.
4. A claim the record holds that is not final, which another settle holds or whose hold has ended: it is answered as
   [the record](#the-record-and-what-a-repeat-answers) says, and no step below is made.
5. The class's verify. On `evm` and `solana`, batch settlement's `claim` and `settle` (`seal` too on `solana`, and
   `refund` on `evm`), which x402's channel manager sends and the class's verify does not take under the manager's
   requirements, are checked by the class's settle before it sends anything. Where it refuses, lcp's read of the chain:
   a payment the chain shows landed, or whose value another act consumed, is stored final and answered
   `invalid_transaction_state` naming its transaction; one it shows landed and not yet final, above the final mark or
   not yet shown after its agreement, is answered `settlement_pending` naming it, never the refusal; otherwise the
   class's refusal is the answer, its reason and, where it gave one, its message as `errorMessage`. Nothing is stored
   but a final answer, and a repeat is checked again.
6. Nothing of the chain is read for the claim: every read searches from the position at issue the option states, or
   as its pairing does with none ([The position at issue, and the agreement](#the-position-at-issue-and-the-agreement)).
   The `polkadot` rail alone keeps, in its module's state before it submits, what its read starts with.
7. The claim: one conditional insert of the payment's row, held by this settle for `settleWaitMs`, so that of two
   settles of one payment only one submits.
8. The fee budget, where the module's key pays the fee: a spent budget answers `fee_budget_spent`, sends nothing, and
   leaves the claim, not final.
9. The class's settle, which submits what the payer signed. A success that names a transaction is stored final, then
   answered as the class gave it (on `evm`, and on the pairings at coverage `none`, it is stored open instead, as
   below), `{success: true, transaction, network, payer}` with any member the class adds (x402's
   Solana `upto` class adds `amount`). Anything else is classified by lcp's read: a payment the
   chain shows final is stored final and answered (success only where the read shows a transaction this settler sent,
   or the payment it presented, settled); one still live is answered `settlement_pending` naming the transaction sent,
   or the class's own failure where it named no transaction or its failure consumed nothing. Where the module named a
   transaction before sending it (`beforeSend`: Solana's `upto` claim, an escrow's capture, void or refund) and the
   class's answer names none, the answer is `settlement_pending` naming that transaction, unless the read shows it
   unable to land. The read is given the
   transaction the settler sent; on `stellar` it is made by that transaction, so that a second payment of the buyer
   under one H which this settler sent answers success once it lands, where the first act under H would be another
   payment. The `stellar` module keeps the transaction's hash in the row before it sends it, so that a settler that
   stops before the send's answer leaves the row naming it, and takes it back out where the node refuses the send.
   On `ton` the read is made by the request the payment presents, which the payer's signature names by its body hash
   before anything is sent, so that a second payment of the buyer under one H, at its own sequence number, is
   answered by its own run, never by the first payment's.
   On `evm`'s `exact` EIP-3009 payment the read is made by the authorization the payment presents, its use on the
   asset, so that a second payment of the buyer under one H on another EIP-3009 token, whose nonce H is unused there,
   never answers the payment presented.

A success is answered once, only by the settle whose write stored it: of two settles of one payment, only one answers
success, and the other answers `invalid_transaction_state` naming the transaction, or `settlement_pending` where its
wait ends first. A success that cannot be stored is answered `settlement_pending` naming its transaction, and a later
`/settle` reads the chain again.

On `evm` and `erc7710` the class's success rests on one receipt at the chain's head, whose block a node on another
fork can show and the chain then drop. That success is still answered at once, but the row is stored open, naming the
transaction and holding the success given, and is made final only once lcp's read shows the payment on the finalized
chain (a read made at once, for at most a second, or a later `/settle`'s). On a pairing at coverage `none` (`erc7710`,
`aptos`, the transfer-executor and `upto` on `xrpl`) the success is answered only where lcp's read places the payment
after its agreement ([At coverage `none`](#at-coverage-none)), and is then held so. What a repeat is answered:

- **Between the receipt and finality:** `settlement_pending` naming the same transaction. Nothing is sent again while
  the read shows that transaction in a block above the finalized one.
- **Once the finalized chain holds it:** the row is final, and every repeat is answered `invalid_transaction_state`
  naming that transaction, as for any final row. No second success is given for it.
- **Where the transaction left the chain** (its block was dropped, another transaction of the gas key took its nonce):
  repeats are answered `settlement_pending` while the existing rules decide, on facts read at a finalized block, and
  the same signed payment is sent again where they allow it (`erc7710`: the repeat that retires the redemption is
  answered `unexpected_settle_error` naming none, and the next redeems the sale by a transaction of its own). If it then lands, the repeat that finds it is answered
  `success` naming the new transaction, with `extra.supersedes` naming the transaction of the success given before,
  and the operator log has `success-superseded`. If the read instead shows the payment can never land (its value
  consumed by another act, its validity passed), the answer is that final read's: `invalid_transaction_state` naming
  what the read shows, and the operator log has `success-withdrawn`. A success naming another transaction than one
  given before is never answered without `extra.supersedes`.
- A row left open, because no repeat came, is dropped by the sweep once past its keep, as a final row is.

This does not close a fork that outlasts the backend's own finality: an endpoint whose backends follow different
chains past their `finalized` blocks can still show a dropped transaction as final. The settler's finality is its
endpoint's: it holds final what the endpoint shows on the chain at or below the block it names `finalized`, and reads no
second source. An operator puts behind one endpoint only backends that agree on every block at or below their
`finalized` ones; and on a chain whose `finalized` block its consensus does not make irreversible, a reorganisation
below that block can leave a dropped payment final in the record. That risk is the operator's.

## The record, and what a repeat answers

The record is one row per payment, its **instrument**, within its network: the single-use value its signer signed (an
authorization nonce, a sequence number, an account nonce, with the token or nonce key it counts in), or the transaction
id where the chain derives it from the signed content alone, or the digest of the signed payment where the pairing's
single-use value is not shown. It is never the single-use value alone, which two payers can share, and never a hash
that a copy signed again would change. An agreement and a payment of one payer under one H are two instruments.

A row is **final** once its answer can never change: a success; a failed result that consumed the single-use value; a
value another act consumed; a validity that passed with the value unconsumed; or a payment that landed by another
route. Another body under a claim never makes its row final where the read shows that body failed, nor where it
shows it settled and a settle gave the claim's body to the class. A refused submission, one that cannot have reached
the node, and a failed result that consumed nothing leave the row a claim, which a repeat reads again. A claim is never
removed.

| A repeated `/settle` finds | It answers |
|---|---|
| A final row | `invalid_transaction_state` naming the transaction the row holds. Never a second success, as x402's `exact` family requires: a consumed payment produces a settlement failure. |
| A claim another settle holds | It reads the row every second and sends nothing, until that settle answers or its hold ends; then the row's answer, or lcp's read, answered as for a claim whose hold has ended, except that it never takes the claim, sends nothing and ends no hold. It answers `settlement_pending` naming the transaction where one is known, and `unexpected_settle_error` where none is known when its wait ends. |
| A claim whose hold has ended | It takes the claim, with the next fencing number, and reads the chain. A payment the chain shows final is stored and answered. It is a success where a settle holding the claim gave the body that claimed the row to the class's settle, this call presents that body, and the read shows it settled, whatever the class answered. A failure naming no transaction is the same answer whether or not the node took the send (its answer lost, a class that names nothing on any failure after its broadcast), and so is no answer (the settler stopped, or the class's settle outlasted the hold). So that body landing by another route after it was given to the class is answered success too. That success needs the read to show the presented body (`presented` `yes`) where it names none of the transactions the settler's submissions named: a read that answers `presented` `unshown`, as lcp's reads do where they cannot read every member of the landed act, never reaches it, and is answered `invalid_transaction_state` naming the transaction, the row made final. The identical signed payment is submitted again only where the body is the one that claimed the row, the class's verify passes again, and either the pairing's `nonce` is `single-use` in lcp's registry and the row is not named by the digest of the signed payment, or the module's read shows whether a message keyed by its digest landed (an escrow's capture, void or refund), and in both the read shows nothing of it landed (no transaction found above the mark) and the module reads the payment's own validity open from the chain's state at its latest head (`validity`: the bound the payer signed not passed, a blockhash, `validBefore`, `LastLedgerSequence`, round, slot, epoch, era or expiry, and the single-use value unused where the chain keeps it in state the module reads; for the escrow's hold, also nothing of the gas key unmined, since one that is may be the hold's own send; for an escrow's message, the escrow's amounts still those it expects and nothing of the gas key unmined), whatever the read's reason: a payment whose value the read cannot prove unconsumed (`absence-unproven`, `search-incomplete`, `not-found`) is sent again while the chain would still take it, the same signed bytes landing once whatever is sent, and a module that gives no validity, or whose read of it fails, sends nothing; or the row is named by the digest of the signed payment, its module keeps each transaction in the row before sending it (Solana's `upto` claim), the read shows it not landed, and either no transaction was sent for it or the read shows the last one sent unable to land; or its module names each transaction before sending it and keeps what it signed (`erc7710`), the row is named by the digest of the signed payment, and the row, as taken, names none. Before the read, unless the network's fee budget is spent, such a module sends again each transaction the row names where the chain could still take it, or replaces one the node holds unmined and underpriced at the same nonce, naming the replacement first, and takes out of the row one the chain shows can never land (a block read by its hash and shown an ancestor of the finalized block holds a different transaction at its nonce); that repeat sends nothing more, and the next finds the row naming none and submits it again. A lookup by hash that finds nothing takes nothing out of the row. A module that keeps each transaction in the row before sending it (these two, and `erc7710`) does so by one write that holds only while the row's fencing number is still the one its settle took the claim with; where it does not hold, nothing is sent, so a settle whose hold lapsed and was taken by another sends nothing after it. The settle's other writes to the claim hold on the same fencing number: it takes back a transaction it named and did not send, and ends its hold, only while the number is still its own, so it never removes the name another settle wrote for the same bytes or ends another settle's hold; a settle that watches a claim another holds ends no hold. A transaction sent for it that may still land is answered `settlement_pending` naming it, and nothing is sent again; so is a transaction the read shows landed, above the final mark or, at coverage `none`, not yet shown after its agreement, never a refusal. The read resumes from the search position the row holds, stored whole as a live read gave it: lcp binds a position to the payment it was made for, not to the body's every member, so a repeat whose requirements the server built again resumes from it too; where another body's read refuses it as another payment's, that body is read from its own option, and its position never replaces the row's. Another body under the same instrument is answered `invalid_transaction_state`, naming the transaction the read found, and the row stays a claim: the settler never gave that body to the class, so it is not this settler's payment even where the read shows it settled, and a read that shows it failed (its own validity passed, or its value consumed) is of that body and never makes the row final. The body is the payload with its requirements, so the same payload under changed requirements is another body; where the payment's module states what makes two payments one body (`Instrumented.body`), that is the body, and another signature over it is given to the class, whose check judges the signature. Otherwise `settlement_pending` naming the transaction sent, or `unexpected_settle_error` where none is known. |
| No row, and the store cannot be read | `settlement_pending` where the payment's transaction id is known before it is sent, else `unexpected_settle_error`: the settler cannot know whether it was sent. |

When the wait ends first, `/settle` answers `{success: false, errorReason: "settlement_pending", transaction}`; x402
requires that `transaction` not be empty. Call `/settle` again with the same request: it reads the chain from where the
last read stopped, never sends what it sent before unless the rule above admits it, and returns the final answer once
there is one. A final row is kept at least 24 hours past the time its payment can last land (its signed validity, or
the longest the rail keeps a signed payment payable), and for the settler's life where neither is known or the
pairing's `nonce` is not `single-use`; a claim that is not final is kept until a repeat makes it final.

## The fee budget

A keyed module pays fees for what it submits. `feeBudgets` caps them per network: an amount of the network's fee asset,
in its smallest unit, over a period of seconds. The count holds every transaction a module whose key pays the fee
submitted on the network over the last period: its bound until the chain shows it included, then the fee it paid.
Where the count has reached the amount:

- `/verify` and `/settle` refuse a payment whose fee the module's key would pay, `fee_budget_spent`, before anything is
  sent. A payment whose payer pays the fee is never refused for it.
- A repeat of a payment the record holds sends nothing before its read: no transaction its row names is sent again,
  and none is replaced at its nonce (`auth-capture`, `erc7710`). A repeat whose read shows the payment unsent (an
  `auth-capture` message whose amounts still stand, another form's unconsumed value, or a row that names none) is
  refused `fee_budget_spent`, naming nothing, as a first settle is, unless its row names a transaction an earlier
  settle gave to the class, which may still land: that repeat is `settlement_pending` naming it. Any other is answered
  from its read, which, as any repeat's, starts from the transaction the row names, `settlement_pending` while nothing
  final is shown.
- Each kind of the network states `extra.feeBudget: true`, so that a resource server learns that the settler may refuse
  every payment on that network for a period.

The fee counted is what the chain shows. On an EVM network it is the gas used times its price and, on an OP Stack
network, the L1 data fee the receipt shows (`l1Fee`); before inclusion, the gas limit times the fee cap, with the L1
data fee the network's GasPriceOracle (`getL1Fee`) gives. On Hedera it is the fee the Mirror Node shows, asked for up
to five seconds after the settle answers; where the mirror shows none by then, the `maxFee` the payer signed. The
`evm`, `solana`, `aptos` and `casper` modules count each transaction their key sends as it is sent, one their class
does not name in its answer included: a payer's ERC-6492 wallet deployment on EVM, or a Solana or Casper transaction
whose send failed. A replacement at a nonce (`auth-capture`, `erc7710`) is counted as a transaction of its own, by its
hash, at its whole bound and then at the fee it paid; the transaction it replaced keeps the count it had, its bound
where the chain never shows it included. The same signed bytes sent again are the same transaction, counted once.

At start the settler refuses a budget on a network no configured module serves, and one on a network where a module
whose key pays fees can neither show the fee of what it sent nor count it as it sends: the `ton` and `concordium`
modules, whose classes and lcp's reads give no fee.

Its stated costs:

- A transaction is counted once it is sent (`evm`, `solana`, `aptos`, `casper`) or once its settle answers (`algorand`,
  `erc7710`, `hedera`, `near`), and one an `auth-capture` or `erc7710` repeat names before it sends it once that
  repeat's sends are done, so settles that run at once on a nearly spent budget can each pass the check before the
  first is counted. The `starknet` and `stellar` modules count each send before it is made, one at a time per network.
  The `evm` module's count at the send is what its node shows then: a transaction the node does not show yet (the
  operator log's `fee-not-counted`, reason `not-shown`) is not counted until a later read shows it, when the class's
  wait for its receipt ends or when the settle answers, and one the node never shows, never mined, is not counted.
- A transaction whose id is not known before it is sent is counted at its bound for the whole period, as well as at
  the fee it paid once included. The count can exceed what was paid; it never falls short of it.

## What it does not serve

- **MPP.** The settler answers x402's facilitator calls only, and serves none of MPP's calls.
- **Sui's sponsored path.** x402's Sui scheme needs a gas station, whose wire its scheme does not state and whose caller
  is the buyer's client, which does not hold the resource server's credential. An option that names one is refused
  `invalid_payment_requirements`; the `sui` module holds no key.
- **Hedera's transfer executor** (`x402/exact/hedera/transfer-executor`). No member of the configuration names an
  executor, and x402's specification of the method admits none by default.
- **Solana's channel forms on mainnet.** `x402/upto/solana` and `x402/batch-settlement/solana` need the payment-channels
  program, which is not deployed on Solana mainnet; there only `exact` is registered.
- **Solana batch settlement with server-signed vouchers.** x402's Solana batch server signs each voucher itself
  (`extra.voucherSigner` `"server"`, naming its `operator`), and does so by default once an operator is configured.
  `x402/batch-settlement/solana` is client-signed: the payer signs each voucher. The settler refuses a server-signed
  option `invalid_payment_requirements` (`x402/option-not-this-pairing`) at `/verify` and `/settle` of a deposit that
  opens a channel, and sends nothing for it. lcp's checks read only that opening: under a server-signed option, a
  voucher, a deposit into a channel already open, and the claim, seal, settle and refund the resource server sends,
  reach x402's class, as every later message does: the class's settle checks a claim, seal or settle before it
  sends.
  `/supported` names no voucher mode, and `@x402/svm` 2.31.0's server reads none at start-up: it checks the
  facilitator's `feePayer` and `receiverAuthorizer` only, so a server with an operator starts against the settler and
  then refuses every buyer at the first deposit. A seller with an operator sets `extra.voucherSigner` `"client"` on the
  route, which the stock server keeps: its deposit then passes lcp's checks at the settler and reaches x402's class.
- **Casper mainnet.** x402's Casper scheme names `casper:casper`, but no token there has yet been shown to execute
  `transfer_with_authorization`, so the `casper` module does not start on it; it serves `casper:casper-test`.
- **lcp's x402 pairings that another party settles.** `x402/exact/eip155/gateway-batched`, Circle's batched option,
  and `x402/exact/eip155/tempo-settlement`, Tempo's, which the `evm` module refuses, and
  `x402/batch-settlement/cloudflare`, on Cloudflare's `cloudflare:402` network, which no module serves.

## HTTP API

| Request | Answer |
|---|---|
| `GET /supported` | `200` `{kinds, extensions, signers}`. |
| `POST /verify` | `200` `{isValid: true, payer}` or `{isValid: false, invalidReason, invalidMessage?, payer?}`; `400` `{isValid: false, invalidReason: "invalid_payload"}` when the body is not JSON. |
| `POST /settle` | `200` `{success: true, transaction, network, payer}` (with any member the class's success adds) or `{success: false, errorReason, errorMessage?, transaction, network}`; `400` with `errorReason` `invalid_payload` when the body is not JSON. |
| A call without the credential, where one is configured | `401` `{error: "unauthorized"}` with `WWW-Authenticate: Bearer`, before the body is read; the connection is closed. |
| A body over 132,096 bytes | `413`, and the connection is closed. |
| Another method on a served path | `405` `{error}`. |
| Any other path | `404` `{error}`. |
| An error outside every answer | `500` `{error: "internal error"}`, once its entry is in the operator log. |

The body bound is twice lcp's `MAX_HEADER_BYTES` (65,536), the largest payment payload and the largest option lcp's
x402 codec reads, and 1,024 bytes for the envelope.

### Reasons

| Reason | `/verify` | `/settle` | Meaning |
|---|---|---|---|
| `invalid_x402_version` | yes | yes | `x402Version` is not 2 in the request or the payload. |
| `invalid_network` | yes | yes | No configured module serves the network. |
| `unsupported_scheme` | yes | yes | No module registers the scheme on the network. On `lnbtc`, every `/verify`. |
| `invalid_payment_requirements` | yes | yes | The requirements are not ones the pairing's profile admits; an amount of zero whose pairing the kind's `extra.acceptsZero` does not name; a form outside the kind's pairings; an option the module refuses (each module's notes). |
| `invalid_payload` | yes | yes | The payload does not match the profile or the requirements. |
| `unsupported_permission` | yes | yes | Tron: the owner's permission does not accept the transaction's signatures. |
| `invalid_transaction` | yes | yes | The node refuses the transaction in simulation or validation, in a module of the settler's own. |
| `invalid_transaction_state` | yes | yes | `/verify`: the record or the chain already holds the payment. `/settle`: a repeat of a final row, or a payment the chain shows failed, consumed by another act, lapsed or landed by another route; each names the transaction where one is known. The one exception: where a settle holding the claim gave the body that claimed the row to the class's settle and this call presents that body, a transaction the settler sent shown landed and not read as another body, or the presented body shown landed (`presented` `yes`), is a success, whatever route it landed by (see *A claim whose hold has ended*). |
| `fee_budget_spent` | yes | yes | The network's fee budget is spent, and the module's key would pay the fee. |
| `settlement_pending` | no | yes | Submitted, or possibly submitted, and not yet final or not yet stored when the wait ended; `transaction` names it. |
| `unexpected_verify_error` | yes | no | A node or the store could not be read. |
| `unexpected_settle_error` | no | yes | A node or the store could not be read before submission, the settle's wait ended before it, or the submission failed with nothing sent. `erc7710`, with nothing sent: where its signer could not sign the redemption; where its own state could not be written before the send; where its send failed and the node then shows the bytes can never land; on the repeat that retires a named redemption as unable to land; where the wait for another sale's redemption in flight under the same root delegator ends; and for a sale whose redemption is the same bytes as another sale's, or was signed at a nonce the finalized chain has passed. A repeat settles it. |

`unsupported_permission`, `invalid_transaction` and `fee_budget_spent` are the settler's own; the others are x402's. A
published class's own reasons, such as `invalid_exact_evm_payload_signature`, pass unchanged.

## Storage

Postgres holds three tables, created at start where they do not exist:

```sql
CREATE TABLE IF NOT EXISTS instrument (
  network text NOT NULL,
  key text NOT NULL,
  pairing text NOT NULL,
  claimed bigint NOT NULL,
  held_until bigint NOT NULL,
  final boolean NOT NULL DEFAULT false,
  outcome text,
  answer jsonb,
  transaction text,
  sent text[] NOT NULL DEFAULT '{}',
  body text,
  payer text,
  search jsonb,
  keep_until bigint,
  submitted boolean NOT NULL DEFAULT false,
  fence bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (network, key)
);
CREATE INDEX IF NOT EXISTS instrument_final_keep ON instrument (keep_until) WHERE final AND keep_until IS NOT NULL;
CREATE TABLE IF NOT EXISTS fee (
  network text NOT NULL,
  transaction text NOT NULL,
  at bigint NOT NULL,
  fee numeric(78, 0) NOT NULL,
  included boolean NOT NULL,
  PRIMARY KEY (network, transaction)
);
CREATE INDEX IF NOT EXISTS fee_at ON fee (network, at);
CREATE TABLE IF NOT EXISTS module_state (
  module text NOT NULL,
  key text NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (module, key)
)
```

- `instrument` is the record: `key` is the instrument, its kind and parts as a JSON array. `held_until` is when the
  settle holding the claim may no longer send (0 once it answered); `answer` is the answer as first given, once
  `final`; `transaction` the transaction the row names; `sent` every transaction the settler's submissions for the
  claim named, any of which can be the one that lands; `body` the SHA-256 of the body that claimed the row (what its
  module states makes two payments one body, else the payload with its requirements), the only body sent again and the
  only body a landed payment is this settler's for; `search` the search position the last live read gave, stored
  whole as lcp's answer gave it and given back unchanged to the next read, which resumes from it; `submitted` whether a settle holding the claim gave the
  claim's body to the class's settle, set before it sends; `fence` the claim's fencing number, 1 for the settle
  that claimed the row and one more each time a settle takes it again, the one number under which the holding settle
  names a transaction, takes one back or ends its hold; times are Unix milliseconds. A limit: the wait for the write
  that sets `submitted` ends at what is left before the call's deadline or at 5 seconds, counted from before the store
  hands the write a connection, while the statement's own bound starts once it is sent, so it can commit after the call
  answered
  `unexpected_settle_error` with nothing sent. The row is then marked though the class's settle was never
  called, and a later settle answers success where the claim's body is shown landed by another route.
- `fee` is the fee count: one row per transaction a keyed module submitted on a network with a budget.
- `module_state` is the modules' durable state, under each module's name: a class's pending settlements, Cardano's
  broadcast guard, Solana's channels, the `erc7710` module's signed redemptions (each removed once the finalized
  chain shows its receipt, by a later settle of the module that sends a redemption on that network, and kept
  otherwise, a settle that sends nothing included: one whose nonce another transaction took is kept after its
  retirement), the sale each was signed for (removed once the finalized chain has passed its nonce and shows what took
  it, or was read eight times without showing it), for each key on a network the list of those and the nonce below
  which it sends nothing, for each network the keys so listed (one the settler no longer signs with among them), and, for each root delegator on a network, the redemption in flight.
- A sweep every minute drops the final rows kept 24 hours past their keep, and the fees older than the longest budget
  period. The pool holds at most 10 connections; acquiring one, each query and each statement are bounded by 5 seconds.

## Bounds and logs

- Each node call the settler makes itself has a timeout of at most 5 seconds and an answer of at most 4 MiB, except
  Polkadot's block reads, bounded by the runtime's `System.BlockLength` (at most 4 of them at once in a process),
  Stellar's `getEvents`, bounded by the read's deadline (or `eventsTimeoutMs`); and the reads of what the chain sizes,
  each one request of the settler's transport (`requestWhileActive`): the EVM reader's reads for lcp's block walk
  (`headers`, 100 blocks a JSON-RPC batch, `blockReceipts` and `raw`), its receipt by hash, whose logs the walk's
  label check reads, and its transaction by hash, whose call data any contract can make as large as a block takes;
  Solana's `getBlock`; NEAR's `EXPERIMENTAL_changes` and `EXPERIMENTAL_tx_status`, the second read one receipt at a
  time with only what lcp reads of each kept, since one payer can make it some 300 MB long; and Algorand's algod reads
  (`/v2/status` and `/v2/blocks`), by which lcp walks the chain's blocks where a read is given a position. These reads take no total deadline and no bound on an
  answer's size, and fail only where the node sends nothing for 5 seconds, before its answer begins or within it: a
  block's answer, or a receipt's, is as large and as slow as the chain and the node make it, and a fixed bound would
  fail every read at a busier block. The settler trusts its configured node, the operator's own, for the size of what
  it answers. None starts once the read's deadline has passed, so a read overruns it by at most the answer it was
  reading; but the EVM reader finishes the block whose receipts it read: the receipt and signed bytes by hash of its
  transactions, which lcp's label check reads, and the `eth_call`s at that block and the one before it, by which lcp
  classifies them before it reads the next block (Permit2's bitmap, an EIP-3009 token's domain and a payer's ERC-1271
  answer), are read past the deadline, as Solana's `getBlock` finishes its block, so that a block whose receipts take the
  whole budget still passes, or fails, the check, has its transactions classified, and no call stalls at it. A
  published class's calls are bounded by the class, and its settle takes no deadline: `settleWaitMs` bounds the
  settler's own reads and store calls, and a class's settle runs on its own bounds. x402's EVM signer waits up to
  180 s for a receipt unless `toFacilitatorEvmSigner`'s `confirmationTimeoutMs` is set: set it below `settleWaitMs`,
  as the service above does, or a `/settle` can outlast its wait. Where it is not, a repeat made after the hold ends
  while the first settle still waits can submit the same signed `exact` payment again, at the key's next nonce:
  x402's class records a sent payment only once its wait ends. The second transaction reverts once the first lands, and
  its fee is spent.
- `/settle`'s reads and submission end a second before `settleWaitMs` (a quarter of a shorter wait), the time kept for
  storing the answer. The server's request timeout is `settleWaitMs` plus 60 seconds.
- An error names a node by its origin alone, since a URL's path or query can hold an API key.
- The operator log (`operatorLog`; by default one JSON line on standard error) receives what the operator should see
  and the answer does not carry, each entry with `network`, `payer` and `transaction` where they are known, and the
  error that caused it as `cause`. The answer to the client is the same either way and carries nothing from the cause.
  A log that throws, or returns a promise that rejects, changes no answer: the entry is written by the default, with an
  `operator-log-failed` entry. The core's entries are `verify-error`, `settle-error` and `request-error` (an error the
  handling threw); `read-failed` (lcp's read could not be made);
  `store-call-failed` (with the `call`), `store-connection-error` and `answer-not-stored`; `settle-deadline-passed`
  (with `before`, the step not started); `claim-unread` (a held claim whose read told nothing); `refusal-withheld`
  (with the `reason` a refusal was not answered: the row names a transaction that may still land, or the read shows the
  payment landed); `success-withheld` (with the read's `reason`: a class's success at coverage `none` the read does
  not yet place after its agreement); `success-not-stored`;
  and `fee-not-counted`. Each module adds its own, such as `node-call-failed` and `settlement-failed`. Every
  `unexpected_verify_error` and `unexpected_settle_error` has an entry that names why, written when it is first given.

## Versions

0.8.0 takes `@integraledger/lcp` `~0.9.0` as its peer dependency: install `@integraledger/lcp@~0.9.0` beside it. A
later lcp minor release needs a settler release that names it. While both packages are 0.x, a minor release may change
the configuration, the answers or the storage; [the CHANGELOG](./CHANGELOG.md) lists what each release changes. It
needs Node.js 24.22.1 or later.

## Tests (in a clone of this repository)

The package ships no tests: they run in a clone of [the repository](https://github.com/IntegraLedger/integra-protocol).
They feed lcp's vectors for each module's pairings through the settler's `/verify` and `/settle`, against local node
stubs that replay recorded node answers (`test/fixtures/tron-mainnet-answers.json`, Polkadot Asset Hub's runtime
metadata in `test/fixtures/polkadot-asset-hub-2005000.json.gz`) or answers derived from the pairing's profile. They
need Postgres: set `INTEGRA_DATABASE_URL` to a connection string whose user may create databases. Each test file makes
and drops its own database, so test runs share one server. CI runs them against a Postgres 18 service.

```sh
INTEGRA_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres pnpm --filter @integraledger/profile-facilitator test
```

## Contributing

See the [repository's README](https://github.com/IntegraLedger/integra-protocol#readme) and
[CONTRIBUTING.md](https://github.com/IntegraLedger/integra-protocol/blob/main/CONTRIBUTING.md). The settler's
documentation is also at [lcp.integraledger.com](https://lcp.integraledger.com/guides/settler).

## License

[Apache-2.0](./LICENSE).
