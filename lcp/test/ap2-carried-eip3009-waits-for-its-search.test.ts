// ap2/checkout-mandate/x402: the carried EIP-3009 payment is read as x402/exact/eip155/eip3009's read reads it, the
// authorization's own nonce standing where H stands, and the payer's use of that nonce on another token is the act.
// A use past the eight pages one call reads leaves the search range: the read answers no `failed` until its search is
// read whole and proves absence, and its search is a log listing, which proves none (read-status rules 24 and 25).
// Constructed ledger (eip155-tempo-mpp-ledger.ts); the signature and calls come from viem 2.57.4.
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi, parseSignature } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { checkoutMandateX402 } from "../src/ap2.js";
import type { Hex } from "../src/evm.js";
import type { EvmQuery } from "../src/internal/evm.js";
import { ledgerReader, type LedgerSpec } from "./eip155-tempo-mpp-ledger.js";
import { issuedAt } from "./evm-blocks.js";

const ABI = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const OTHER = `0x${"0b".repeat(20)}` as Hex;
const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
/** The authorization's nonce: keccak-256 of a payment mandate chain, in AP2. */
const N = `0x${"c3".repeat(32)}` as Hex;
// Hardhat's first development key: a published test key that holds nothing.
const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const PAYER = account.address.toLowerCase() as Hex;
const word = (s: string): Hex => encodeAbiParameters([{ type: "string" }], [s]);
const HEADS = { finalized: 99_990n, safe: 99_995n, latest: 100_000n };
const query: EvmQuery<unknown> = { act: "payment", finality: "finalized" };
// BNB Smart Chain: a network the block walk does not cover (the profile eip155-block-walk, rule 4), so that the read's
// search is its log listing, the subject of these tests; the walk's own are evm-block-walk-proves-absence.test.ts.
const ref = { network: "eip155:56", payee: PAYEE, h: N, asset: ASSET, payer: PAYER, validBefore: "1400", presented: { token: ASSET, from: PAYER, to: PAYEE, value: "1000", nonce: N } };

/** The payer's use of N on the other token, to the payee, at `block`. */
async function useOnOther(block: bigint): Promise<LedgerSpec["txs"][number]> {
  const sig = parseSignature(
    await account.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId: 56, verifyingContract: OTHER },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message: { from: account.address, to: PAYEE, value: 1000n, validAfter: 0n, validBefore: 2_000_000n, nonce: N },
    }),
  );
  return {
    hash: `0x${"3a".repeat(32)}` as Hex,
    block,
    status: 1,
    from: `0x${"fa".repeat(20)}` as Hex,
    to: OTHER,
    input: encodeFunctionData({ abi: ABI, functionName: "transferWithAuthorization", args: [account.address, PAYEE, 1000n, 0n, 2_000_000n, N, Number(sig.v ?? 27n + BigInt(sig.yParity)), sig.r, sig.s] }),
    logs: [
      { address: OTHER, topics: encodeEventTopics({ abi: ABI, eventName: "AuthorizationUsed", args: { authorizer: account.address, nonce: N } }) as Hex[], data: "0x" as Hex },
      { address: OTHER, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: account.address, to: PAYEE } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [1000n]) },
    ],
  };
}

/** `authorizationState` on the asset: never used, each read counted. The other token's `name()` and `version()`. */
function callsOf(state: { reads: number }): NonNullable<LedgerSpec["call"]> {
  return (to, data) => {
    if (to.toLowerCase() === ASSET && data.startsWith("0xe94a0102")) {
      state.reads++;
      return `0x${"0".repeat(64)}` as Hex;
    }
    if (to.toLowerCase() === OTHER && data === "0x06fdde03") return word("USD Coin");
    if (to.toLowerCase() === OTHER && data === "0x54fd4d50") return word("2");
    throw new Error("execution reverted");
  };
}

describe("ap2/checkout-mandate/x402: the authorization lapsed unused on the asset, its search not proving absence", () => {
  it("answers search-incomplete, never failed, where the payer's use of the nonce on another token lies past the pages a call reads", async () => {
    const state = { reads: 0 };
    const reader = ledgerReader({ network: "eip155:56", heads: HEADS, txs: [await useOnOther(95_000n)], call: callsOf(state) });
    const a = await checkoutMandateX402.status(issuedAt(ref as never, 10n), reader, query);
    // The exercise: the value read at both heads, and eight pages of logs from block 11 asked.
    expect(state.reads).toBe(2);
    expect(reader.calls.filter((c) => c === "logs").length).toBeGreaterThanOrEqual(8);
    expect(a).toMatchObject({ state: "pending", reason: "search-incomplete", search: { block: 80_011n } });
  });

  it("answers absence-unproven, never failed, where the search is read whole through a listing that leaves the use out", async () => {
    const state = { reads: 0 };
    const whole = ledgerReader({ network: "eip155:56", heads: { finalized: 40n, safe: 45n, latest: 50n }, txs: [await useOnOther(20n)], call: callsOf(state) });
    const holed = { ...whole, logs: async (f: Parameters<typeof whole.logs>[0]) => (await whole.logs(f)).filter((e) => e.blockNumber !== 20n) };
    expect(await checkoutMandateX402.status(issuedAt(ref as never, 10n), whole, query)).toMatchObject({ state: "settled", presented: "no" });
    const a = await checkoutMandateX402.status(issuedAt(ref as never, 10n), holed, query);
    expect(a).toMatchObject({ state: "pending", reason: "absence-unproven" });
  });
});
