// x402/exact/eip155/eip3009: the payer's use of H as the EIP-3009 nonce on another token, an act the read counts (it
// verifies the payer's signature in that token's own domain), landed and final, read through an endpoint whose
// `eth_getLogs` answers every range it is asked in form and leaves that use out, as a node behind the range or an index
// with a hole answers it. The search for H is that listing, which proves no absence (read-status rule 25): the read
// never answers `failed` from it. Constructed ledger (eip155-tempo-mpp-ledger.ts); the signature and calls come from
// viem 2.57.4 over EIP-3009's function and events as FiatTokenV2_2 publishes them.
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi, parseSignature } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import type { Hex } from "../src/evm.js";
import type { EvmQuery } from "../src/internal/evm.js";
import { eip3009Read } from "../src/internal/evm-x402-reads.js";
import { ledgerReader, type LedgerSpec } from "./eip155-tempo-mpp-ledger.js";
import { issuedAt } from "./evm-blocks.js";

const ABI = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
// BNB Smart Chain: a network the block walk does not cover (the profile eip155-block-walk, rule 4), so that the read's
// search is its log listing, the subject of these tests; the walk's own are evm-block-walk-proves-absence.test.ts.
const NETWORK = "eip155:56" as const;
/** The presented token, on which H is never used; another EIP-3009 token on which the payer used it. */
const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const OTHER = `0x${"0b".repeat(20)}` as Hex;
const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
const H = `0x${"e1".repeat(32)}` as Hex;
// Hardhat's first development key: a published test key that holds nothing.
const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const PAYER = account.address.toLowerCase() as Hex;
/** Blocks are 1000 + 12 s apart, so the final head, block 40, is past `validBefore`, 1400. */
const HEADS = { finalized: 40n, safe: 45n, latest: 50n };
const query: EvmQuery<unknown> = { act: "payment", finality: "finalized" };
const USE = `0x${"3a".repeat(32)}` as Hex;
const word = (s: string): Hex => encodeAbiParameters([{ type: "string" }], [s]);

/** The payer's use of H on the other token, to the payee, at block 20, sent by a relayer. */
async function useOnOther(): Promise<LedgerSpec["txs"][number]> {
  const message = { from: account.address, to: PAYEE, value: 1000n, validAfter: 0n, validBefore: 1400n, nonce: H };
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
      message,
    }),
  );
  return {
    hash: USE,
    block: 20n,
    status: 1,
    from: `0x${"fa".repeat(20)}` as Hex,
    to: OTHER,
    input: encodeFunctionData({ abi: ABI, functionName: "transferWithAuthorization", args: [account.address, PAYEE, 1000n, 0n, 1400n, H, Number(sig.v ?? 27n + BigInt(sig.yParity)), sig.r, sig.s] }),
    logs: [
      { address: OTHER, topics: encodeEventTopics({ abi: ABI, eventName: "AuthorizationUsed", args: { authorizer: account.address, nonce: H } }) as Hex[], data: "0x" as Hex },
      { address: OTHER, topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: account.address, to: PAYEE } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [1000n]) },
    ],
  };
}

/** The reads of `authorizationState` on the presented token, by block. */
const stateReads: bigint[] = [];
/** `authorizationState` on the presented token: never used. The other token's `name()` and `version()`. */
const call: NonNullable<LedgerSpec["call"]> = (to, data, block) => {
  if (to.toLowerCase() === ASSET && data.startsWith("0xe94a0102")) {
    stateReads.push(block);
    return `0x${"0".repeat(64)}` as Hex;
  }
  if (to.toLowerCase() === OTHER && data === "0x06fdde03") return word("USD Coin");
  if (to.toLowerCase() === OTHER && data === "0x54fd4d50") return word("2");
  throw new Error("execution reverted");
};
const ref = {
  network: NETWORK,
  payee: PAYEE,
  h: H,
  asset: ASSET,
  payer: PAYER,
  validBefore: "1400",
  presented: { token: ASSET, from: PAYER, to: PAYEE, value: "1000", nonce: H },
};

describe("x402/exact/eip155/eip3009: the payer's use of H on another token, left out of the log listing", () => {
  it("control, an endpoint that lists it: settled on the use, presented no", async () => {
    const reader = ledgerReader({ network: NETWORK, heads: HEADS, txs: [await useOnOther()], call });
    expect(await eip3009Read(issuedAt(ref as never, 10n), reader, query)).toMatchObject({ state: "settled", transaction: USE, presented: "no" });
  });

  it("answers absence-unproven, never failed, where the listing leaves the use out", async () => {
    const whole = ledgerReader({ network: NETWORK, heads: HEADS, txs: [await useOnOther()], call });
    stateReads.length = 0;
    let ranges = 0;
    const holed = {
      ...whole,
      logs: async (f: Parameters<typeof whole.logs>[0]) => {
        ranges++;
        return (await whole.logs(f)).filter((e) => e.transactionHash.toLowerCase() !== USE);
      },
    };
    const a = await eip3009Read(issuedAt(ref as never, 10n), holed, query);
    // The exercise: the read asked the listing for the range, and read the presented nonce unused at both heads.
    expect(ranges).toBeGreaterThan(0);
    expect(stateReads).toEqual([HEADS.finalized, HEADS.latest]);
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { block: HEADS.finalized + 1n }, foreign: [] });
  });
});
