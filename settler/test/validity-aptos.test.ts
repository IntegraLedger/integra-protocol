// The Aptos module's validity of a payment x402's own client builds against lcp's vector option, read from a REST
// endpoint stub that answers the sender's account with its sequence number and the ledger's version and time in the
// headers the endpoint sets: open while the sequence number is the one signed and the ledger time is before the
// expiration, passed once the time reaches it or the sequence number is past the one signed.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { exactAptos } from "@integraledger/lcp/aptos";
import { createClientSigner, ExactAptosScheme, type FacilitatorAptosSigner } from "@x402/aptos";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { X402Payment } from "../src/module.js";
import { aptosModule } from "../src/modules/aptos/index.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-aptos.json", import.meta.url), "utf8"));
const NETWORK = V.fixed.O.network as `aptos:${number}`;
const FEE_PAYER: string = V.fixed.fixtureF.feePayer;
const OPTION: PaymentRequirements = { ...V.fixed.O, extra: { feePayer: FEE_PAYER } };

const signer: FacilitatorAptosSigner = {
  getAddresses: () => [FEE_PAYER],
  signAndSubmitAsFeePayer: async () => {
    throw new Error("validity signs nothing");
  },
  submitTransaction: async () => {
    throw new Error("validity submits nothing");
  },
  simulateTransaction: async () => {
    throw new Error("validity simulates nothing");
  },
  waitForTransaction: async () => {
    throw new Error("validity waits for nothing");
  },
};

/** The endpoint's state: the sender's sequence number and the ledger's time in microseconds. */
const ledger = { sequence: "0", timeUsec: 0n };
const calls: string[] = [];
const server = createServer((req, res) => {
  const path = req.url ?? "";
  calls.push(path);
  const headers = {
    "content-type": "application/json",
    "x-aptos-ledger-version": "1",
    "x-aptos-ledger-timestampusec": ledger.timeUsec.toString(),
    "x-aptos-ledger-oldest-version": "0",
  };
  let body: unknown;
  if (path === "/v1/accounts/0x1/module/primary_fungible_store") {
    const transfer = { name: "transfer", visibility: "public", is_entry: true, is_view: false, generic_type_params: [{ constraints: ["key"] }], params: ["&signer", "0x1::object::Object<T0>", "address", "u64"], return: [] };
    body = { bytecode: "0x", abi: { address: "0x1", name: "primary_fungible_store", friends: [], exposed_functions: [transfer], structs: [] } };
  } else if (path === "/v1/estimate_gas_price") body = { gas_estimate: Number(V.fixed.fixtureF.gasUnitPrice) };
  else if (path.startsWith("/v1/accounts/")) body = { sequence_number: ledger.sequence, authentication_key: `0x${"00".repeat(32)}` };
  else {
    res.writeHead(404, headers);
    res.end("{}");
    return;
  }
  res.writeHead(200, headers);
  res.end(JSON.stringify(body));
});
let base = "";
let payment: X402Payment;
let signed: { sender: string; sequenceNumber: bigint; expiresAt: bigint };

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  ledger.sequence = V.fixed.fixtureF.sequenceNumber;
  vi.useFakeTimers({ toFake: ["Date"], now: Number(V.fixed.fixtureF.expiresAt) * 1000 });
  try {
    const built = await new ExactAptosScheme(await createClientSigner(`0x${"11".repeat(32)}`), { rpcUrl: `${base}/v1` }).createPaymentPayload(2, OPTION);
    const payload = { ...built, accepted: OPTION, resource: V.fixed.resource, extensions: { legalContext: { info: { type: "sha256", value: V.fixed.H, legalContextUrl: V.fixed.link } } } } as PaymentPayload;
    payment = { payload, requirements: OPTION };
  } finally {
    vi.useRealTimers();
  }
  const ref = await exactAptos.reference(payment.payload as never, OPTION as never);
  if ("refused" in ref) throw new Error(`lcp refused the built payment: ${ref.code}`);
  signed = { sender: ref.sender, sequenceNumber: BigInt(ref.sequenceNumber), expiresAt: BigInt(ref.expiresAt) };
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function validityAt(sequence: bigint, timeUsec: bigint): Promise<string> {
  ledger.sequence = sequence.toString();
  ledger.timeUsec = timeUsec;
  calls.length = 0;
  const answer = await aptosModule({ network: NETWORK, signer, node: base }).record.validity!(payment, { deadline: performance.now() + 5_000 });
  expect(calls).toEqual([`/v1/accounts/${signed.sender}`]);
  return answer;
}

describe("the Aptos module's validity, by the sender's account at the endpoint's latest ledger", () => {
  it("is open before the expiration with the signed sequence number unused, and passed at the expiration", async () => {
    const at = signed.expiresAt * 1_000_000n;
    expect(await validityAt(signed.sequenceNumber, at - 1_000_000n)).toBe("open");
    expect(await validityAt(signed.sequenceNumber, at - 1n)).toBe("open");
    expect(await validityAt(signed.sequenceNumber, at)).toBe("passed");
  });

  it("is passed where the account's sequence number is past the one signed, before the expiration", async () => {
    const before = (signed.expiresAt - 10n) * 1_000_000n;
    expect(await validityAt(signed.sequenceNumber + 1n, before)).toBe("passed");
  });
});
