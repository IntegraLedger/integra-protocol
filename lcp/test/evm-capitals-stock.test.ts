// An option naming its payTo and asset in capitals, which EIP-55 allows and x402 does not forbid, built by each lcp
// EVM builder that writes those addresses into Permit2 or EIP-3009 typed data, then signed with a viem wallet and
// checked by @x402/evm 2.31.0's own facilitator verify (npm, a devDependency this package pins). viem refuses an
// address that is neither lower case nor correctly checksummed, so typed data written with the seller's capitals cannot
// be signed. The facilitator's signer is offline: the payer has no code, so the stock verify recovers the signature
// itself (ECDSA over its own typed data); every contract has code, and every read and simulation succeeds. Each case
// takes its fixed input from its pairing's vector file, signed with that file's key at its `now`.
import { readFileSync } from "node:fs";
import { AuthCaptureEvmScheme } from "@x402/evm/auth-capture/facilitator";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { UptoEvmScheme } from "@x402/evm/upto/facilitator";
import type { TypedDataDefinition } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEGAL_CONTEXT_SCHEMA,
  authCaptureEip3009,
  authCapturePermit2,
  exactPermit2,
  uptoPermit2,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
} from "../src/x402.js";
import type { Hex } from "../src/evm.js";

const vector = (name: string) => JSON.parse(readFileSync(new URL(`../vectors/${name}.json`, import.meta.url), "utf8"));
const caps = (a: string) => `0x${a.slice(2).toUpperCase()}`;

type Builder = Pick<typeof exactPermit2, "build">;
type Stock = { verify(p: unknown, r: unknown): Promise<{ isValid: boolean; invalidReason?: string; payer?: string }> };

/** A facilitator signer with no node: `addresses` are its own; the payer has no code; reads and simulations succeed. */
function offline(payer: string, addresses: string[]): never {
  const own: Record<string, unknown> = {
    address: addresses[0],
    getAddresses: () => addresses,
    getCode: async ({ address }: { address: string }) => (address.toLowerCase() === payer.toLowerCase() ? "0x" : "0x6080604052"),
    readContract: async () => (1n << 255n),
    simulateCalls: async ({ calls }: { calls: unknown[] }) => ({ results: calls.map(() => ({ status: "success", result: "0x" })) }),
  };
  return new Proxy(own, {
    get: (target, key) =>
      key in target
        ? target[key as string]
        : async () => {
            throw new Error(`offline: ${String(key)}`);
          },
  }) as never;
}

/**
 * Each pairing, its vector file, lcp's builder and the stock facilitator's scheme. `checksummed`: the stock facilitator
 * hashes the requirements' own addresses with viem, so it throws on an option in capitals whatever the payment; it is
 * given the option with the same 20-byte addresses in their EIP-55 form, the form its own server writes.
 */
const CASES: {
  pairing: string;
  file: string;
  builder: Builder;
  stock: (payer: string, option: PaymentRequirements) => Stock;
  checksummed?: true;
}[] = [
  { pairing: "x402/exact/eip155/permit2", file: "x402-exact-eip155-permit2", builder: exactPermit2, stock: (p) => new ExactEvmScheme(offline(p, [p])) as unknown as Stock },
  {
    pairing: "x402/upto/eip155/permit2",
    file: "x402-upto-eip155-permit2",
    builder: uptoPermit2,
    stock: (p, o) => new UptoEvmScheme(offline(p, [o.extra!["facilitatorAddress"] as string])) as unknown as Stock,
  },
  {
    pairing: "x402/auth-capture/eip155/permit2",
    file: "x402-auth-capture-eip155-permit2",
    builder: authCapturePermit2 as unknown as Builder,
    stock: (p, o) => new AuthCaptureEvmScheme(offline(p, [o.extra!["captureAuthorizer"] as string])) as unknown as Stock,
    checksummed: true,
  },
  {
    pairing: "x402/auth-capture/eip155/eip3009",
    file: "x402-auth-capture-eip155-eip3009",
    builder: authCaptureEip3009 as unknown as Builder,
    stock: (p, o) => new AuthCaptureEvmScheme(offline(p, [o.extra!["captureAuthorizer"] as string])) as unknown as Stock,
    checksummed: true,
  },
];

describe("an option naming its payTo and asset in capitals, signed by a viem wallet and verified by the stock facilitator", () => {
  let now = 0;
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now }));
  afterEach(() => vi.useRealTimers());

  for (const c of CASES) {
    it(`${c.pairing}: the wallet signs lcp's typed data, and the stock verify takes the payment as its payer's`, async () => {
      const f = vector(c.file).fixed;
      now = f.now * 1000;
      vi.setSystemTime(now);
      const option = { ...f.option, payTo: caps(f.option.payTo), asset: caps(f.option.asset) } as PaymentRequirements;
      const required: PaymentRequired = {
        x402Version: 2,
        resource: f.resource,
        accepts: [option],
        extensions: { legalContext: { info: { type: "sha256", value: f.H, legalContextUrl: f.link }, schema: LEGAL_CONTEXT_SCHEMA } },
      };
      const u = await c.builder.build({ required, accepted: option, from: f.payer, now: f.now }, f.H);
      if ("refused" in u || u.request.kind !== "eip712") throw new Error(`not an eip712 request: ${JSON.stringify(u)}`);
      const signature = await privateKeyToAccount(f.payerKey as Hex).signTypedData(u.request.typedData as TypedDataDefinition);
      const p = (u.complete as (s: Hex) => PaymentPayload | { refused: true })(signature);
      if ("refused" in p) throw new Error("complete refused");
      const verified = c.checksummed ? (f.option as PaymentRequirements) : option;
      expect(await c.stock(f.payer, verified).verify(p, verified)).toMatchObject({ isValid: true, payer: f.payer });
    });
  }
});
