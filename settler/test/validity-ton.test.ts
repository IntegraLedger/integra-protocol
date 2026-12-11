// The TON module's validity of a payment lcp recorded (lcp/test/fixtures/tvm-two-payments-one-hash.json,
// `second-payment-unsent`: a W5 request the stock @x402/tvm client signed at sequence number 6 with `valid_until`
// 1796002995, never sent), read through a reader that answers the latest masterchain block's time and the wallet's
// state as the recording holds them, then with each moved past the request's own bound.
import { readFileSync } from "node:fs";
import type { TonWalletState, TvmNetwork, TvmReader } from "@integraledger/lcp/tvm";
import type { FacilitatorTvmSigner } from "@x402/tvm";
import { describe, expect, it } from "vitest";
import type { X402Payment } from "../src/module.js";
import { tonModule } from "../src/modules/ton/index.js";

interface Recorded {
  ref: { wallet: string; validUntil: number; seqno: number };
  payment: X402Payment;
  calls: { call: string; args: unknown[]; answer: unknown }[];
}
const FIXTURE = JSON.parse(readFileSync(new URL("../../lcp/test/fixtures/tvm-two-payments-one-hash.json", import.meta.url), "utf8")) as Record<string, Recorded>;
const R = FIXTURE["second-payment-unsent"]!;
const recorded = (call: string) => R.calls.find((c) => c.call === call)!.answer;
const HEAD = recorded("headUtime") as number;
const WALLET = recorded("walletState") as TonWalletState;

/** A reader answering `headUtime` and `walletState` as given, each call recorded; any other call rejects. */
function reader(head: number, wallet: TonWalletState, calls: string[]): TvmReader {
  const none = (call: string) => async () => {
    calls.push(call);
    throw new Error(`${call} is not read`);
  };
  return {
    network: "tvm:-239" as TvmNetwork,
    byInBody: none("byInBody"),
    byInMessage: none("byInMessage"),
    byHash: none("byHash"),
    transactions: none("transactions"),
    indexed: none("indexed"),
    masterchainRootHash: none("masterchainRootHash"),
    jettonMaster: none("jettonMaster"),
    jettonWallet: none("jettonWallet"),
    async headUtime() {
      calls.push("headUtime");
      return head;
    },
    async walletState(account) {
      calls.push(`walletState ${account}`);
      return wallet;
    },
  };
}
const signer = { getAddresses: () => [], getAddressesForNetwork: () => [] } as unknown as FacilitatorTvmSigner;
const validity = (head: number, wallet: TonWalletState, calls: string[]) =>
  tonModule({ network: "tvm:-239" as TvmNetwork, signer, reader: reader(head, wallet, calls) }).record.validity!(R.payment, { deadline: performance.now() + 5_000 });

describe("the TON module's validity of a signed W5 request", () => {
  it("is open where the head's time is before valid_until and the wallet is at the signed sequence number, reading both", async () => {
    expect([HEAD < R.ref.validUntil, WALLET.seqno]).toEqual([true, R.ref.seqno]);
    const calls: string[] = [];
    expect(await validity(HEAD, WALLET, calls)).toBe("open");
    expect(calls).toEqual(["headUtime", `walletState ${R.ref.wallet}`]);
  });

  it("is passed once the head's time reaches valid_until, reading no wallet", async () => {
    const calls: string[] = [];
    expect(await validity(R.ref.validUntil, WALLET, calls)).toBe("passed");
    expect(calls).toEqual(["headUtime"]);
  });

  it("is passed where the wallet's sequence number is past the signed one, the request's own used", async () => {
    const calls: string[] = [];
    expect(await validity(HEAD, { ...WALLET, seqno: R.ref.seqno + 1 }, calls)).toBe("passed");
    expect(calls).toEqual(["headUtime", `walletState ${R.ref.wallet}`]);
  });
});
