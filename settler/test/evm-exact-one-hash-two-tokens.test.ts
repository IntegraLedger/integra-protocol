// The `evm` module's `exact` EIP-3009 payment where the payer paid under one H twice, each authorization on its own
// EIP-3009 token: x402's `ExactEvmScheme` of @x402/evm 2.31.0 through the settler's /settle over HTTP, against the node
// stub (test/evm-node.ts), which keeps each token's `authorizationState` by the `AuthorizationUsed` logs it mined. The
// first payment is lcp's vector payment signed again by its payer, with lcp's build, for a second token whose domain
// is its own address under the same name and version; another account sends it. The second is the vector's own
// payment, on the asset, which the settler relays. Every act of the payer under H that meets every test of the act
// asked about is that act, under whatever single-use value it spends (read-status rules 7 and 15). Where both landed,
// lcp's read settles on the payment presented, `presented` `yes`, so that the second is answered by its own use though
// the settler, whose send's answer was lost, names no transaction; where the second never landed, it settles on the
// first token's use, `presented` `no`, the payment under H having landed as that use.
import { exactEip3009, type PaymentPayload as LcpPayload } from "@integraledger/lcp/x402";
import type { PaymentPayload } from "@x402/core/types";
import { encodeAbiParameters, parseSignature, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { eip3009ABI, x402ExactPermit2ProxyAddress } from "@x402/evm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainOf, evmNode, type EvmChain } from "./evm-node.js";
import { gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import type { Stub } from "./support.js";

const E3009 = lcpVector("x402-exact-eip155-eip3009");
const NETWORK = "eip155:84532";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const FIXED = pointer<{ H: Hex; payer: Hex; payerKey: Hex; now: number }>(E3009, "/fixed");
const PAYMENT_3009 = pointer<PaymentPayload>(E3009, "/buyer/rows/1/input/presented");
const TOKEN = PAYMENT_3009.accepted.asset;
/** A second EIP-3009 token on the chain, as EURC beside USDC: its own contract, so its own domain and nonce state. */
const TOKEN2 = "0x000000000000000000000000000000000000e0c0";
const NAME = "0x06fdde03";
const VERSION = "0x54fd4d50";

let node: Stub | undefined;
let settler: Settler | undefined;
let chain: EvmChain;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: FIXED.now * 1000 });
});
afterEach(async () => {
  vi.useRealTimers();
  await settler?.close();
  await node?.close();
  settler = node = undefined;
}, 60_000);

/** The settler with the evm module's `exact`; the second token answers its name and version as the asset's option names them. */
async function exactOn(): Promise<Settler> {
  chain = chainOf(FIXED.now, [TOKEN, TOKEN2, x402ExactPermit2ProxyAddress, PERMIT2]);
  const extra = PAYMENT_3009.accepted.extra as { name: string; version: string };
  chain.answers = (to, input) => {
    if (to !== TOKEN2) return undefined;
    if (input === NAME) return encodeAbiParameters([{ type: "string" }], [extra.name]);
    if (input === VERSION) return encodeAbiParameters([{ type: "string" }], [extra.version]);
    return undefined;
  };
  node = await evmNode(chain);
  settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer: gasKey(node.url), schemes: ["exact"] }] });
  return settler;
}

/** The first payment: the payer's authorization under the same H for the second token, sent to it by another account. */
async function firstOnToken2(): Promise<Hex> {
  const accepted = { ...PAYMENT_3009.accepted, asset: TOKEN2 };
  const required = { x402Version: 2 as const, resource: PAYMENT_3009.resource!, accepts: [accepted] };
  const unsigned = await exactEip3009.build({ required, accepted, from: FIXED.payer, now: FIXED.now } as never, FIXED.H);
  if ("refused" in unsigned) throw new Error(String(unsigned.code));
  const signed = unsigned.complete(await privateKeyToAccount(FIXED.payerKey).signTypedData(unsigned.typedData as never)) as LcpPayload as unknown as PaymentPayload;
  const a = (signed.payload as { authorization: Record<string, string> }).authorization;
  expect(a["nonce"]).toBe(FIXED.H);
  const sig = parseSignature((signed.payload as { signature: Hex }).signature);
  await gasKey(node!.url).writeContract({
    address: TOKEN2 as Hex,
    abi: eip3009ABI,
    functionName: "transferWithAuthorization",
    args: [a["from"], a["to"], BigInt(a["value"]!), BigInt(a["validAfter"]!), BigInt(a["validBefore"]!), a["nonce"], Number(sig.v), sig.r, sig.s],
  });
  return chain.sent.at(-1)!.hash;
}

describe("x402/exact/eip155/eip3009: a second payment of the payer under one H, on another token", () => {
  it("answers the second payment success naming its own transaction where the node took it and its answer was lost, never invalid_transaction_state naming the first", async () => {
    await exactOn();
    const first = await firstOnToken2();
    chain.lost = 1;
    const answer = await settler!.settle(PAYMENT_3009);
    const second = chain.sent.at(-1)!.hash;
    expect(second).not.toBe(first);
    expect(answer).toEqual({ success: true, transaction: second, network: NETWORK, payer: FIXED.payer });
    expect((await settler!.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, second]]);
    // A repeat is answered from the record, which answers a success once: invalid_transaction_state naming the second's
    // own transaction, never the first's, and nothing is sent.
    expect(await settler!.settle(PAYMENT_3009)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: second, network: NETWORK });
    expect(chain.sent).toHaveLength(2);
  });

  it("answers invalid_transaction_state naming the first token's use where the node refused the second's send, and sends nothing more", async () => {
    await exactOn();
    const first = await firstOnToken2();
    chain.refuse = 1;
    const refused = await settler!.settle(PAYMENT_3009);
    // Nothing of the second landed. The read after the class's failure finds the payer's use of H on the first token,
    // the act under another nonce, final and presented `no`: the payment under H landed, as another body than this one,
    // and the row is final naming it, so that no repeat pays the payee again.
    expect(refused).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: first, network: NETWORK });
    expect((await settler!.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, first]]);
    expect(await settler!.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: first });
    expect(chain.sent).toHaveLength(1);
  });
});
