// What each x402 EVM pairing's profile says its stock client does with an address whose letters mix cases and are not
// its EIP-55 checksum (the profile's **Addresses** sentence), held to that client itself: `@x402/evm` 2.31.0's
// `exact`, `upto`, `batch-settlement` and `auth-capture` clients, `@circle-fin/x402-batching` 4.0.0's `BatchEvmScheme`
// and `mppx` 0.22.10's x402 `exact` client, each a devDependency this package pins, run offline with a viem account.
// Before lcp 0.9.0's fix every one of the eight profiles said that stock `@x402/evm` re-checksums `payTo` and `asset`
// and pays such an option and that stock `mppx` refuses such an address: the `batch-settlement` and `auth-capture`
// clients refuse it, `@x402/evm` has no `erc7710` client, and mppx's x402 client pays it. The address is real: USDC on
// Base Sepolia as Circle publishes it, checksummed, and the same with one letter in the other case.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { BatchEvmScheme } from "@circle-fin/x402-batching/client";
import { AuthCaptureEvmScheme } from "@x402/evm/auth-capture/client";
import { BatchSettlementEvmScheme } from "@x402/evm/batch-settlement/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { UptoEvmScheme } from "@x402/evm/upto/client";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";

const GOOD = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const BAD = "0x036cbD53842c5426634e7929541eC2318f3dCF7e";
/** Another checksummed address, for the members a case leaves as they should be. */
const OTHER = "0x742d35Cc6634C0532925a3b844Bc454e4438f44e";
/** Anvil's published development key #0. */
const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const base = { scheme: "exact", network: "eip155:84532", amount: "1000", maxTimeoutSeconds: 60 } as const;
const profile = (file: string): string => readFileSync(new URL(`../profiles/${file}`, import.meta.url), "utf8");
/** What a client does with the option: `pays`, its signed payload built, or `refuses`, its build thrown. */
const verdict = async (build: () => Promise<unknown>): Promise<"pays" | "refuses"> => {
  try {
    await build();
    return "pays";
  } catch {
    return "refuses";
  }
};
const at = Math.floor(Date.UTC(2026, 11, 10) / 1000);
const captureExtra = { name: "USDC", version: "2", captureAuthorizer: OTHER, feeRecipient: OTHER, captureDeadline: at + 3600, refundDeadline: at + 7200, minFeeBps: 0, maxFeeBps: 100 };

describe("each x402 EVM profile's stock client, as its Addresses sentence states it", () => {
  it.each(["x402-exact-eip155-eip3009.md", "x402-exact-eip155-tempo-settlement.md", "x402-exact-eip155-gateway-batched.md", "x402-exact-eip155-permit2.md", "x402-upto-eip155-permit2.md", "x402-exact-eip155-erc7710.md", "x402-exact-eip155-erc7710-salt.md", "x402-batch-settlement-eip155.md", "x402-auth-capture-eip155.md"])(
    "%s: no profile says stock mppx refuses such an address",
    (file) => {
      expect(profile(file)).toContain("**Addresses.**");
      expect(profile(file)).not.toContain("stock `mppx` refuses such an address");
    },
  );

  it("x402/exact/eip155/eip3009: @x402/evm's exact client and mppx's x402 exact client re-checksum payTo and asset and pay", async () => {
    expect(profile("x402-exact-eip155-eip3009.md")).toContain("Stock clients pay such an option: `@x402/evm` 2.31.0's `exact` client re-checksums `payTo` and `asset`");
    const r = await new ExactEvmScheme(account).createPaymentPayload(2, { ...base, asset: BAD, payTo: BAD, extra: { name: "USDC", version: "2" } } as never);
    expect((r.payload as { authorization: { to: string } }).authorization.to).toBe(GOOD);
    // mppx's x402 exact client, which its EVM charge client runs for an x402 challenge; mppx exports no path to it.
    const dist = dirname(createRequire(import.meta.url).resolve("mppx"));
    const mppx = (await import(pathToFileURL(join(dist, "x402/client/Exact.js")).href)) as { createCredential(p: unknown): Promise<string> };
    const header = await mppx.createCredential({
      challenge: { request: { ...base, asset: BAD, payTo: BAD, extra: { name: "USDC", version: "2" }, resource: { url: "https://seller.example/x" } } },
      config: { account },
    });
    const sent = JSON.parse(Buffer.from(header, "base64").toString()) as { accepted: { payTo: string }; payload: { authorization: { to: string } } };
    expect(sent.payload.authorization.to).toBe(GOOD);
    expect(sent.accepted.payTo).toBe(BAD);
  });

  it("x402/exact/eip155/tempo-settlement: mppx's x402 exact client re-checksums payTo, asset and extra.tempoSettlement and pays", async () => {
    expect(profile("x402-exact-eip155-tempo-settlement.md")).toContain("The stock client pays such an option: it re-checksums `payTo`, `asset` and `extra.tempoSettlement`");
    const dist = dirname(createRequire(import.meta.url).resolve("mppx"));
    const load = (file: string): Promise<unknown> => import(pathToFileURL(join(dist, "x402", file)).href);
    const client = (await load("client/Exact.js")) as { createCredential(p: unknown): Promise<string> };
    const settlement = (await load("internal/TempoSettlement.js")) as { nonce(p: { chainId: number; recipient: string; salt: string }): string };
    const extra = { name: "USDC", version: "2", tempoSettlement: BAD, tempoSettlementBinding: "nonce-v1" };
    const header = await client.createCredential({
      challenge: { request: { ...base, asset: BAD, payTo: BAD, extra, resource: { url: "https://seller.example/x" } } },
      config: { account },
    });
    const sent = JSON.parse(Buffer.from(header, "base64").toString()) as { payload: { authorization: { to: string; nonce: string }; tempoSettlementSalt: string } };
    expect(sent.payload.authorization.to).toBe(GOOD);
    expect(sent.payload.authorization.nonce).toBe(settlement.nonce({ chainId: 84532, recipient: GOOD, salt: sent.payload.tempoSettlementSalt }));
  });

  it("x402/exact/eip155/permit2: @x402/evm's exact Permit2 client re-checksums asset and payTo and pays", async () => {
    expect(profile("x402-exact-eip155-permit2.md")).toContain("The stock client pays such an option: `@x402/evm` 2.31.0's `exact` Permit2 client re-checksums `asset` and `payTo`");
    const r = await new ExactEvmScheme(account).createPaymentPayload(2, { ...base, asset: BAD, payTo: BAD, extra: { assetTransferMethod: "permit2" } } as never);
    const a = (r.payload as { permit2Authorization: { permitted: { token: string }; witness: { to: string } } }).permit2Authorization;
    expect([a.permitted.token, a.witness.to]).toEqual([GOOD, GOOD]);
  });

  it("x402/upto/eip155/permit2: @x402/evm's upto client re-checksums asset, payTo and the facilitator and pays", async () => {
    expect(profile("x402-upto-eip155-permit2.md")).toContain("The stock client pays such an option: `@x402/evm` 2.31.0's `upto` client re-checksums `asset`, `payTo` and `extra.facilitatorAddress`");
    const option = { ...base, scheme: "upto", asset: BAD, payTo: BAD, extra: { assetTransferMethod: "permit2", facilitatorAddress: BAD } };
    const r = await new UptoEvmScheme(account).createPaymentPayload(2, option as never);
    const a = (r.payload as { permit2Authorization: { permitted: { token: string }; witness: { to: string; facilitator: string } } }).permit2Authorization;
    expect([a.permitted.token, a.witness.to, a.witness.facilitator]).toEqual([GOOD, GOOD, GOOD]);
  });

  it("x402/exact/eip155/gateway-batched: Circle's client re-checksums payTo, verifyingContract and asset and pays", async () => {
    expect(profile("x402-exact-eip155-gateway-batched.md")).toContain("Circle's client pays such an option: it re-checksums `payTo`, `extra.verifyingContract` and, in the domain's version 2, `asset`");
    const option = { ...base, asset: BAD, payTo: BAD, extra: { name: "GatewayWalletBatched", version: "2", verifyingContract: BAD } };
    const r = await new BatchEvmScheme(account).createPaymentPayload(2, option as never);
    expect((r.payload as { authorization: { to: string } }).authorization.to).toBe(GOOD);
  });

  it("x402/exact/eip155/erc7710 and erc7710-salt: @x402/evm 2.31.0 has no erc7710 client", () => {
    for (const file of ["x402-exact-eip155-erc7710.md", "x402-exact-eip155-erc7710-salt.md"]) {
      expect(profile(file)).toContain("`@x402/evm` 2.31.0 has no `erc7710` client: its package exports `exact`, `upto`, `batch-settlement` and `auth-capture`");
    }
    // The package's own manifest, found from its entry point: its exports name no `package.json`.
    let dir = dirname(createRequire(import.meta.url).resolve("@x402/evm"));
    while (!existsSync(join(dir, "package.json"))) dir = dirname(dir);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name: string; version: string; exports: Record<string, unknown> };
    expect(pkg.name).toBe("@x402/evm");
    expect(pkg.version).toBe("2.31.0");
    expect(Object.keys(pkg.exports).filter((k) => k.includes("7710"))).toEqual([]);
    expect(Object.keys(pkg.exports).filter((k) => k.endsWith("/client")).sort()).toEqual(["./auth-capture/client", "./batch-settlement/client", "./exact/client", "./exact/v1/client", "./upto/client"]);
  });

  it("x402/batch-settlement/eip155: @x402/evm's batch-settlement client refuses such a payTo or asset, and re-checksums receiverAuthorizer", async () => {
    expect(profile("x402-batch-settlement-eip155.md")).toContain("The stock client refuses such a `payTo` or `asset`");
    const scheme = new BatchSettlementEvmScheme(account);
    const option = (o: Record<string, string>, receiverAuthorizer = OTHER) =>
      ({ ...base, scheme: "batch-settlement", asset: GOOD, payTo: GOOD, ...o, extra: { name: "USDC", version: "2", receiverAuthorizer } }) as never;
    expect(await verdict(() => scheme.createPaymentPayload(2, option({ payTo: BAD })))).toBe("refuses");
    expect(await verdict(() => scheme.createPaymentPayload(2, option({ asset: BAD })))).toBe("refuses");
    expect(await verdict(() => scheme.createPaymentPayload(2, option({})))).toBe("pays");
    const r = await scheme.createPaymentPayload(2, option({}, BAD));
    expect((r.payload as { channelConfig: { receiverAuthorizer: string } }).channelConfig.receiverAuthorizer).toBe(GOOD);
  });

  it("x402/auth-capture/eip155: @x402/evm's auth-capture client refuses such a payTo, asset, captureAuthorizer, feeRecipient or escrow, and drops such a receiverAuthorizer", async () => {
    expect(profile("x402-auth-capture-eip155.md")).toContain("The stock client refuses such an address in most places");
    const scheme = new AuthCaptureEvmScheme(account);
    const option = (top: Record<string, string>, extra: Record<string, string> = {}) =>
      ({ ...base, scheme: "auth-capture", asset: GOOD, payTo: GOOD, ...top, extra: { ...captureExtra, ...extra } }) as never;
    for (const [top, extra] of [[{ payTo: BAD }, {}], [{ asset: BAD }, {}], [{}, { captureAuthorizer: BAD }], [{}, { feeRecipient: BAD }], [{}, { authCaptureEscrow: "0xf96815976523E00e65Be8f34cA5e64b4f41EB19C" }]] as const) {
      expect(await verdict(() => scheme.createPaymentPayload(2, option(top, extra)))).toBe("refuses");
    }
    expect(await verdict(() => scheme.createPaymentPayload(2, option({})))).toBe("pays");
    // A receiverAuthorizer in a wrong case is read as none: no salt bound to it, as one in its checksum is.
    const bound = await scheme.createPaymentPayload(2, option({}, { receiverAuthorizer: OTHER }));
    const unbound = await scheme.createPaymentPayload(2, option({}, { receiverAuthorizer: `0x742d35cC6634C0532925a3b844Bc454e4438f44e` }));
    expect(["saltNonce" in (bound.payload as object), "saltNonce" in (unbound.payload as object)]).toEqual([true, false]);
  });
});
