# integra-protocol

The reference implementation of the **Legal Context Protocol (LCP)**: an agreement's record, its hash, and that hash
bound into the payment, so that where the payment the buyer approves carries the hash, that approval is the buyer's
acceptance of that exact record; where it does not, the pairing's statement of what it proves says so.

An AI agent that buys from another agent reads terms, negotiates and pays. LCP binds the payment to the agreement's
record: where the payment carries the record's hash, it shows which exact record the buyer approved. The seller
assembles the agreement's record, the **Agentic Transaction Record (ATR)**, and advertises its SHA-256 hash, **H**, in
the payment challenge. The buyer fetches the record, checks that it hashes to H, and, on most pairings, signs a payment
that carries H in the field its protocol or rail provides. Where the pairing's `data.coverage` is `none`, no public act
the payer signs carries H, whatever the buyer signs, and the agreement payment, made first, is the proof. Anyone holding
the record can then match it to the payment, and on most rails to the settlement on chain.

This repository holds [`@integraledger/lcp`](./lcp), which implements that binding for x402, MPP, ACP, UCP, AP2, ACK,
Spend Permissions and card networks (Visa TAP, Visa Intelligent Commerce, Mastercard Agent Pay, Mastercard Verifiable
Intent and a plain card checkout), and carries H in A2A task metadata, across EVM chains, Solana, Stellar, the XRP
Ledger, Hedera, Algorand, Aptos, Cardano, Casper, Concordium, NEAR, Polkadot Asset Hub, Starknet, Sui, Tron, TON,
Tempo, Stacks and Lightning; the settler, [`@integraledger/profile-facilitator`](./settler), an x402 facilitator for
the x402 pairings it settles; its [documentation](./docs); and the shared test vectors that fix the rules byte for
byte across languages. Each pairing's `data.confirmed` says whether anything outside this package has yet shown its
form; the [pairings reference](./docs/reference/pairings.md) names the confirmed ones.

## How the pieces fit

```mermaid
flowchart LR
  subgraph protocol["integra-protocol"]
    lcp["@integraledger/lcp<br>ATR bytes, H, every pairing's binding, vectors"]
  end
  subgraph terms["integra-agentic-terms"]
    gate["Buyer gate<br>TypeScript, Python, MCP"]
  end
  server["A resource server<br>the seller's side"]
  gate -->|imports| lcp
  server -->|imports| lcp
  gate -. "same vectors" .- lcp
```

`@integraledger/lcp` is the one owner of each rule: assembling the ATR, hashing it, comparing hashes, and each
pairing's binding. The buyer packages in
[`integra-agentic-terms`](https://github.com/IntegraLedger/integra-agentic-terms) import it, as a resource server
does on the seller's side, and add nothing to those rules. The Python buyer gate implements the same rules a second
time. Both buyer gates run every row of `buyer.json` and the `buyer` rows of every other vector file, at the version
of `@integraledger/lcp` they pin.

## Packages

| Package | Install | What it is |
|---|---|---|
| [`@integraledger/lcp`](./lcp) | `npm install @integraledger/lcp` | Assemble and hash an ATR, and bind H into x402, MPP, agentic checkout and card payments on every supported rail. |
| [`@integraledger/profile-facilitator`](./settler) | `npm install @integraledger/profile-facilitator @integraledger/lcp@~0.6.3` | The settler: an x402 facilitator (`/supported`, `/verify`, `/settle`) for the x402 pairings `@integraledger/lcp` implements, except the two another party settles (`x402/exact/eip155/gateway-batched` and `x402/batch-settlement/cloudflare`). |

While the version is 0.x, a minor release may remove or rename exports and pairing ids, so pin each package with a
tilde range. [Upgrading](./docs/upgrading.md) gives the ranges and each change from 0.6.x to 0.7.0 and from 0.5.x to 0.6.0, and the
[changelog](./lcp/CHANGELOG.md) records each release of `@integraledger/lcp`.

## Quickstart

```sh
npm install @integraledger/lcp
```

The package needs Node.js `>=24.22.1` and ESM; the toolchain under [Building and testing](#building-and-testing) is for
working on this repository.

```ts
import { assemble, hash, hashEquals, isRefusal, newAtrId } from "@integraledger/lcp";

// The seller assembles the ATR: its bytes, and H over exactly those bytes.
const atr = await assemble(newAtrId(), ["x402", { accepts: [] }], [
  ["terms", new TextEncoder().encode('{"text":"One report for 10000 base units of USDC."}')],
]);
if (isRefusal(atr)) throw new Error(atr.code);

// The buyer fetches the bytes and compares their hash with H before it signs anything.
console.log(hashEquals(await hash(atr.bytes), atr.atrHash));
```

```text
true
```

The [package README](./lcp/README.md) walks one x402 payment through both sides, and
[Getting started](./docs/getting-started.md) goes step by step.

## Documentation

- [Getting started](./docs/getting-started.md) and [Upgrading](./docs/upgrading.md)
- Concepts: [the ATR](./docs/concepts/atr.md), [the ATR hash](./docs/concepts/atr-hash.md),
  [binding](./docs/concepts/binding.md), [pairings](./docs/concepts/pairings.md),
  [the buyer gate](./docs/concepts/buyer-gate.md), [refusals](./docs/concepts/refusals.md),
  [vectors](./docs/concepts/vectors.md), [the settler](./docs/concepts/settler.md)
- Guides: [seller](./docs/guides/seller.md), [buyer](./docs/guides/buyer.md),
  [channels, sessions and subscriptions](./docs/guides/sessions.md), [x402](./docs/guides/x402.md),
  [MPP](./docs/guides/mpp.md), [agentic checkouts](./docs/guides/checkouts.md), [rails](./docs/guides/rails.md),
  [discovery](./docs/guides/discovery.md), [running the settler](./docs/guides/settler.md)
- Reference: [entry points](./docs/reference/entry-points.md), [pairings](./docs/reference/pairings.md),
  [refusal codes](./docs/reference/refusals.md), [vector files](./docs/reference/vectors.md),
  [the settler](./docs/reference/settler.md), [API](./docs/reference/api)

A citation `LCP §N` names section N of the published
[Legal Context Protocol v1.0](https://github.com/legal-context-protocol/legal-context-protocol/blob/main/spec/legal-context-protocol-v1.md).

The same pages are published at [lcp.integraledger.com](https://lcp.integraledger.com), with `llms.txt`,
`llms-full.txt` and every page as Markdown for AI agents.

## Repository layout

| Path | Contents |
|---|---|
| [`lcp/`](./lcp) | The `@integraledger/lcp` package: `src/`, its tests, `vectors/` and `profiles/`. |
| [`settler/`](./settler) | The `@integraledger/profile-facilitator` package, the settler: `src/`, one folder per module under `src/modules/`, and its tests. |
| [`docs/`](./docs) | The documentation, in Markdown. It is the single source of the documentation site. |
| [`website/`](./website) | The documentation site app, built from `docs/`. It is not part of any published package. |
| [`scripts/`](./scripts) | The checks that compile and run the TypeScript samples in every README and in `docs/` not marked `no-check`, and regenerate the reference pages. |

## Building and testing

You need Node.js `26.13.1` (see `.node-version`) and pnpm `12.11.2`. CI takes Node.js as
`node-v26.13.1-linux-x64.tar.xz` from `nodejs.org/dist`, checked against the SHA-256 the workflow holds, and pnpm as
two tarballs checked against their SHA-512. These are the commands CI runs:

```sh
pnpm install --frozen-lockfile
pnpm -r --if-present run build
pnpm -r --if-present run typecheck
pnpm -r --if-present run test

# The shared vectors, byte-exact
pnpm --filter @integraledger/lcp exec vitest run test/vectors.test.ts test/core.test.ts

# The samples in every README.md and in docs/ not marked no-check are fenced ts, compile, run and print what the page shows
node scripts/docs-samples.mjs

# The generated reference pages and the README's pairing list match the package, lcp/src/internal/codes.ts holds the
# codes docs/reference/refusals.md lists, every refusal(…) call in the source passes its code as a string literal, and
# that page lists exactly those codes, each once, with a total and namespace counts that match its rows
node scripts/docs-reference.mjs --check
```

To build the documentation site:

```sh
cd website
pnpm install --frozen-lockfile
pnpm run browser # fetch the pinned Chrome Headless Shell the Mermaid diagrams are drawn in (Linux x64 only)
pnpm run api     # regenerate docs/reference/api/ from lcp/src; CI checks the committed pages match
pnpm build
```

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) first. Every commit is signed off under the
[Developer Certificate of Origin](https://developercertificate.org): add `Signed-off-by: Your Name <you@example.com>`
with `git commit -s`. On every push to `main`, CI reads every commit in `main`'s history except one merge commit, exempt
by its sha, and fails if a commit has no `Signed-off-by:` trailer, or if its message contains, anywhere and in any
case, one of the strings its commit-message step lists, `co-authored-by` and `generated with` among them; name a human
co-author in the pull request's description instead. The check runs after the merge, so check every message before
you open a pull request. The TypeScript samples in every README and in `docs/` not marked `no-check` are compiled and
run in CI after each push to `main`, so a change that alters behaviour updates the samples that show it.

This project follows the [Contributor Covenant](./CODE_OF_CONDUCT.md).

## Security

Report a bug in a public issue. Report a vulnerability privately, through
[GitHub's private vulnerability reporting](https://github.com/IntegraLedger/integra-protocol/security/advisories/new)
on this repository, never in a public issue. See [SECURITY.md](./SECURITY.md).

## License

[Apache-2.0](./LICENSE).
