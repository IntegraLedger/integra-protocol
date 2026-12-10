/**
 * The TON module for `x402/exact/tvm` on each configured network: `@x402/tvm` 2.31.0's facilitator class, registered
 * unchanged. The payer signs a W5 request; the seller's highload-v3 wallet relays it in a message of its own, which it
 * signs and whose gas it pays (`extra.key` `relayer`). The wallet reaches the module as the `FacilitatorTvmSigner` the
 * class takes, its address in `signers`. lcp's checks name the instrument, the payer's wallet and the sequence number
 * the request was signed against; lcp's read goes through the reader the configuration gives over the seller's TON
 * Center v3 index, as the class's signer is given over its node.
 */
import { isRefusal, type Refusal } from "@integraledger/lcp";
import { exactTvm, type TvmNetwork, type TvmReader, type TvmRef } from "@integraledger/lcp/tvm";
import type { PaymentRequirements as LcpOption } from "@integraledger/lcp/x402";
import type { Network } from "@x402/core/types";
import type { FacilitatorTvmSigner } from "@x402/tvm";
import { ExactTvmScheme } from "@x402/tvm/exact/facilitator";
import { within } from "../../http.js";
import { outcomeOf, type Instrumented, type Module, type ModuleStarter, type Refused, type Registration, type X402Payment } from "../../module.js";

export interface TonConfig {
  /** The network, exactly one. */
  readonly network: TvmNetwork;
  /** The seller's highload-v3 wallet and its node, as `@x402/tvm`'s facilitator class takes them. */
  readonly signer: FacilitatorTvmSigner;
  /** lcp's reader over the seller's TON Center v3 index for the network (`TvmReader` of `@integraledger/lcp/tvm`). */
  readonly reader: TvmReader;
}

function reasonOf(r: Refusal): string {
  if (r.code === "x402/not-v2") return "invalid_x402_version";
  if (r.code.startsWith("x402/option") || r.code === "tvm/option-malformed") return "invalid_payment_requirements";
  return "invalid_payload";
}

async function checked(p: X402Payment): Promise<TvmRef | Refusal> {
  const bound = await exactTvm.bound(p.payload);
  if (isRefusal(bound)) return bound;
  // The requirements arrive as JSON, which lcp's option type names.
  return exactTvm.reference(p.payload, p.requirements as LcpOption);
}

/** The module of `x402/exact/tvm` on the configured network. */
export function tonModule(c: TonConfig): Module {
  const network = c.network as Network;
  if (c.reader.network !== c.network) throw new TypeError(`the TON reader serves ${c.reader.network}, not ${c.network}`);
  return {
    descriptor: { name: "ton", key: "relayer", pairings: [exactTvm.id], acceptsZero: [exactTvm.id] },
    network,
    facilitator: new ExactTvmScheme(c.signer),
    record: {
      async instrument(p): Promise<Instrumented | Refused> {
        const ref = await checked(p);
        if (isRefusal(ref)) return { refused: reasonOf(ref) };
        return {
          pairing: exactTvm.id,
          // The W5 wallet takes one request at each sequence number.
          instrument: { by: "single-use", network, signer: ref.wallet, value: String(ref.seqno) },
          nonce: exactTvm.data.nonce,
          keep: { until: "lapse", at: ref.validUntil * 1000 },
        };
      },
      /**
       * lcp's read of the payment presented: the payer's signed W5 request, found by its body hash, which names it before
       * anything is sent, is `presented` `yes`, so lcp settles on it first among the payer's acts under H read finalized,
       * and on another, presented `no`, only where it is not read so (lcp's read-status rule 15).
       */
      async read(p, at) {
        const ref = await checked(p);
        if (isRefusal(ref)) return outcomeOf({ state: "unreadable", reason: "unparseable", foreign: [] });
        const search = at.search as Parameters<typeof exactTvm.status>[2]["search"];
        return outcomeOf(await exactTvm.status(ref, c.reader, { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) }));
      },
      /**
       * The W5 request's validity, from the reader's index: `passed` where the latest masterchain block's `gen_utime`
       * (`headUtime`) is at or past the request's `valid_until`, the wallet refusing a request whose `valid_until` the
       * block time has reached, a block that runs a message sent now being no earlier; or where the wallet's sequence
       * number (`walletState`) is past the one signed, the wallet taking a request only at its current number; else
       * `open`, as for a wallet that holds no data yet, which the request's own state init deploys. The configured reader
       * takes no deadline, so the wait for each answer ends at `deadline`, a rejection. A payment lcp's checks refuse is
       * `passed`.
       */
      async validity(p, at) {
        const ref = await checked(p);
        if (isRefusal(ref)) return "passed";
        if ((await within(c.reader.headUtime(), at.deadline - performance.now())) >= ref.validUntil) return "passed";
        const wallet = await within(c.reader.walletState(ref.wallet), at.deadline - performance.now());
        return wallet.seqno !== null && wallet.seqno > ref.seqno ? "passed" : "open";
      },
    },
    fees: {
      // The highload wallet pays the relay's gas and the value it attaches to the payer's wallet.
      paysFee: () => true,
      payerBroadcast: () => false,
    },
  };
}

export function tonRegistration(c: TonConfig): Registration {
  return { network: c.network as Network, module: tonModule(c), own: [] };
}

/** The module's start: one registration of `exact` per configured network. */
export const starter: ModuleStarter<readonly TonConfig[]> = {
  name: "ton",
  async start(config) {
    return { registrations: config.map(tonRegistration) };
  },
};
