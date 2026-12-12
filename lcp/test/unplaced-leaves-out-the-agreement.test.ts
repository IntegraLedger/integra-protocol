// `unplaced` gives an option as the ATR's binding slot holds it, without the agreement its payment follows, which the
// seller writes after H (docs/concepts/pairings.md; `withAgreement` of x402 and of MPP). A buyer that compares the
// option it pays with the slot takes the option as `unplaced` gives it, so an option that states its agreement, as the
// guides say the seller writes it, is the slot's option. On every x402 and MPP pairing in BINDINGS: an option from the
// pairing's own vector file, which the pairing offers, stated with an agreement in the spelling of the ledger it pays on
// by its protocol's `withAgreement`, is given by `unplaced` as the same option without it, with no agreement left in
// it. The other protocols' options hold no member that states an agreement.
import { readFileSync } from "node:fs";
import { base58 } from "@scure/base";
import { describe, expect, it } from "vitest";
import { BINDINGS, isRefusal } from "../src/index.js";
import {
  MPP_BINDINGS,
  agreementOf as mppAgreementOf,
  pairingsOf,
  pairingsOfPlaced,
  withAgreement as mppWithAgreement,
  type MppChallenge,
} from "../src/mpp.js";
import { agreementOf, withAgreement, type PaymentRequirements } from "../src/x402.js";
import { rowsOf } from "./rows.js";
import { collect, docOf, isOption } from "./x402-presentations.js";

/** Each x402 and MPP pairing, and the vector file of its own whose options it is checked with. */
const OWN_FILE: Readonly<Record<string, string>> = {
  "x402/exact/eip155/eip3009": "x402-exact-eip155-eip3009.json",
  "x402/auth-capture/eip155/eip3009": "x402-auth-capture-eip155-eip3009.json",
  "x402/auth-capture/eip155/permit2": "x402-auth-capture-eip155-permit2.json",
  "x402/batch-settlement/cloudflare": "x402-batch-settlement.json",
  "x402/batch-settlement/eip155": "x402-batch-settlement.json",
  "x402/batch-settlement/solana": "x402-batch-settlement.json",
  "x402/exact/algorand": "x402-exact-algorand.json",
  "x402/exact/aptos": "x402-exact-aptos.json",
  "x402/exact/cardano": "x402-exact-cardano.json",
  "x402/exact/cardano/lock": "x402-exact-cardano.json",
  "x402/exact/casper": "x402-exact-casper.json",
  "x402/exact/ccd": "x402-exact-ccd.json",
  "x402/exact/eip155/erc7710": "x402-exact-eip155-erc7710.json",
  "x402/exact/eip155/erc7710-salt": "x402-exact-eip155-erc7710-salt.json",
  "x402/exact/eip155/permit2": "x402-exact-eip155-permit2.json",
  "x402/exact/hedera": "x402-exact-hedera.json",
  "x402/exact/hedera/transfer-executor": "x402-exact-hedera-transfer-executor.json",
  "x402/exact/lnbtc/payment-hash": "x402-exact-lnbtc.json",
  "x402/exact/near": "x402-exact-near.json",
  "x402/exact/polkadot/lcp-assets-remark": "x402-exact-polkadot-lcp-assets-remark.json",
  "x402/exact/solana": "x402-exact-solana.json",
  "x402/exact/starknet": "x402-exact-starknet.json",
  "x402/exact/stellar/precondition": "x402-exact-stellar-precondition.json",
  "x402/exact/sui": "x402-exact-sui.json",
  "x402/exact/tron/lcp-trc20-memo": "x402-exact-tron-lcp-trc20-memo.json",
  "x402/exact/tvm": "x402-exact-tvm.json",
  "x402/exact/xrpl": "x402-exact-xrpl.json",
  "x402/upto/eip155/permit2": "x402-upto-eip155-permit2.json",
  "x402/upto/solana": "x402-upto-solana.json",
  "x402/exact/eip155/gateway-batched": "x402-exact-eip155-gateway-batched.json",
  "x402/exact/eip155/tempo-settlement": "x402-exact-eip155-tempo-settlement.json",
  "x402/upto/xrpl": "x402-upto-xrpl.json",
  "mpp/charge/evm/authorization": "mpp-charge-evm-authorization.json",
  "mpp/charge/evm/permit2": "mpp-charge-evm-permit2.json",
  "mpp/charge/evm/transaction": "mpp-charge-evm-transaction.json",
  "mpp/charge/evm/hash": "mpp-charge-evm-hash.json",
  "mpp/charge/tempo/split-memo": "mpp-charge-tempo-split-memo.json",
  "mpp/charge/tempo/split-memo/push": "mpp-charge-tempo-split-memo.json",
  "mpp/session/evm": "mpp-session-evm.json",
  "mpp/session/tempo": "mpp-session-tempo.json",
  "mpp/subscription/tempo": "mpp-subscription-tempo.json",
  "mpp/charge/lightning": "mpp-charge-lightning.json",
  "mpp/session/lightning": "mpp-session-lightning.json",
  "mpp/charge/solana": "mpp-charge-solana.json",
  "mpp/charge/solana/unsponsored": "mpp-charge-solana.json",
  "mpp/subscription/solana": "mpp-subscription-solana.json",
  "mpp/session/solana/memo": "mpp-session-solana.json",
  "mpp/session/solana/stock": "mpp-session-solana.json",
  "mpp/charge/xrpl": "mpp-charge-xrpl.json",
  "mpp/charge/nearintents": "mpp-charge-nearintents.json",
  "mpp/session/xrpl": "mpp-session-hedera-solana-xrpl.json",
  "mpp/session/xrpl/stock": "mpp-session-hedera-solana-xrpl.json",
  "mpp/session/hedera/stock": "mpp-session-hedera-solana-xrpl.json",
  "mpp/charge/lcp/hedera": "mpp-method-lcp-hedera.json",
  "mpp/charge/card": "mpp-charge-card.json",
  "mpp/charge/stripe": "mpp-charge-stripe.json",
  "mpp/subscription/stripe": "mpp-subscription-stripe.json",
  "mpp/charge/usdc/evm": "mpp-charge-usdc-evm.json",
  "mpp/charge/usdc/solana": "mpp-charge-usdc-solana.json",
  "mpp/charge/usdc/stacks": "mpp-charge-usdc-stacks.json",
  "mpp/charge/usdc/gateway": "mpp-charge-usdc-gateway.json",
};

const load = (name: string): unknown => JSON.parse(readFileSync(new URL(`../vectors/${name}`, import.meta.url), "utf8"));

/**
 * An agreement's transaction in the spelling of the ledger the option pays on, as each ledger names a transaction
 * (`legalContextAgreement`, legal-context-agreement.json): on EVM and Aptos 0x and 64 hex digits in lower case, on the
 * XRP Ledger 64 in upper case, on Hedera a transaction id, on Solana a signature, the base58 of 64 bytes; on any other
 * ledger 64 hex digits in lower case.
 */
function agreementFor(namespace: string): { readonly transaction: string } {
  switch (namespace) {
    case "eip155":
    case "aptos":
      return { transaction: `0x${"a1".repeat(32)}` };
    case "xrpl":
      return { transaction: "A1".repeat(32) };
    case "hedera":
      return { transaction: "0.0.5005@1765400000.000000001" };
    case "solana":
      return { transaction: base58.encode(new Uint8Array(64).fill(0xa1)) };
    default:
      return { transaction: "a1".repeat(32) };
  }
}

/** The namespace of the ledger an MPP challenge pays on: by its method, and for `lcp` and `usdc` by its methodDetails. */
function mppNamespace(c: MppChallenge): string {
  const request = JSON.parse(Buffer.from(c.request, "base64url").toString("utf8")) as { methodDetails?: { network?: string; type?: string } };
  const details = request.methodDetails ?? {};
  switch (c.method) {
    case "evm":
    case "tempo":
      return "eip155";
    case "lcp":
      return (details.network ?? "").split(":")[0]!;
    case "usdc":
      return details.type === "evm" || details.type === "gateway" ? "eip155" : (details.type ?? "");
    default:
      return c.method;
  }
}

const isChallenge = (o: Record<string, unknown>): boolean => ["realm", "method", "intent", "request"].every((k) => typeof o[k] === "string");

interface Pairing {
  readonly id: string;
  read?(doc: unknown): unknown;
  unplaced(option: never): unknown;
}

/** An option of `p` from its own file: the first, in the file's order, that its `read` offers (x402) or that names it (MPP). */
function optionOf(p: Pairing): { readonly at: string; readonly option: Record<string, unknown> } {
  const file = OWN_FILE[p.id];
  if (file === undefined) throw new Error(`${p.id}: no vector file named`);
  const v = load(file);
  const found = p.id.startsWith("x402/")
    ? collect<PaymentRequirements>(v, file, isOption).find(([, o]) => !isRefusal(p.read!(docOf(o))))
    : collect<MppChallenge>(v, file, isChallenge).find(([, c]) => {
        const named = pairingsOf(c);
        return (!isRefusal(named) && named.includes(p.id as never)) || pairingsOfPlaced(c).includes(p.id as never);
      });
  if (found === undefined) throw new Error(`${p.id}: no option in ${file} that the pairing offers`);
  return { at: found[0], option: found[1] as unknown as Record<string, unknown> };
}

const REGISTRY = BINDINGS as unknown as readonly Pairing[];
const isX402OrMpp = (p: Pairing): boolean => p.id.startsWith("x402/") || p.id.startsWith("mpp/");
const CHECKED = rowsOf(REGISTRY, "BINDINGS", {
  exact: Object.keys(OWN_FILE).length,
  keep: ["the x402 and MPP pairings, whose options can state the agreement", isX402OrMpp],
  leave: ["the pairings of the other protocols (ack, acp, ap2, card, spend-permissions, ucp), whose options hold no member that states one", (p) => !isX402OrMpp(p)],
});

describe("unplaced leaves out the agreement the option states, on every x402 and MPP pairing", () => {
  it("checks every x402 and MPP pairing of the registry, each by an option of its own file, MPP_BINDINGS among them", () => {
    expect(CHECKED.map((p) => p.id).sort()).toEqual(Object.keys(OWN_FILE).sort());
    expect(CHECKED.length + REGISTRY.filter((p) => !isX402OrMpp(p)).length).toBe(BINDINGS.length);
    expect(CHECKED.filter((p) => p.id.startsWith("mpp/")).map((p) => p.id)).toEqual(MPP_BINDINGS.map((b) => b.id));
    expect(REGISTRY.filter((p) => !isX402OrMpp(p)).map((p) => p.id.split("/")[0]).sort()).toEqual(
      ["ack", "acp", "acp", "ap2", "ap2", "card", "card", "card", "card", "card", "card", "spend-permissions", "ucp", "ucp", "ucp", "ucp", "ucp"],
    );
  });

  it.each(CHECKED.map((p) => [p.id, p] as const))("%s", (_, p) => {
    const { at, option } = optionOf(p);
    if (p.id.startsWith("x402/")) {
      const o = option as unknown as PaymentRequirements;
      const stated = withAgreement(o, agreementFor(o.network.split(":")[0]!));
      expect(isRefusal(stated), `${at}: ${isRefusal(stated) ? stated.code : ""}`).toBe(false);
      const held = p.unplaced(stated as never);
      expect(held, at).toEqual(p.unplaced(o as never));
      expect(agreementOf(held), at).toBeUndefined();
    } else {
      const c = option as unknown as MppChallenge;
      const stated = mppWithAgreement(c, agreementFor(mppNamespace(c)));
      expect(isRefusal(stated), `${at}: ${isRefusal(stated) ? stated.code : ""}`).toBe(false);
      const held = p.unplaced(stated as never);
      expect(held, at).toEqual(p.unplaced(c as never));
      expect(mppAgreementOf(held as MppChallenge), at).toBeUndefined();
    }
  });
});
