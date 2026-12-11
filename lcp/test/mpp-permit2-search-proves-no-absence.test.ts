// mpp/charge/evm/permit2 (mpp-charge.md rule 15): its search for H is a log listing, which proves no absence, and an
// invalidation consumed the payer's nonce only where its bit was unset before it. On a constructed ledger
// (eip155-tempo-mpp-ledger.ts). The Permit2 call and its events are encoded by viem 2.57.4 over the functions and events
// Uniswap/permit2 publishes (src/SignatureTransfer.sol, src/interfaces/ISignatureTransfer.sol): `permitWitnessTransferFrom`,
// `UnorderedNonceInvalidation(address indexed owner, uint256 word, uint256 mask)` and `nonceBitmap(address, uint256)`,
// whose `invalidateUnorderedNonces` ORs the mask into the word and does not revert on a bit already set.
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { ReaderError, type Hex } from "../src/evm.js";
import type { EvmQuery } from "../src/internal/evm.js";
import { mppPermit2Status } from "../src/internal/mpp-evm-read.js";
import { ledgerReader, type LedgerSpec, type LedgerTx } from "./eip155-tempo-mpp-ledger.js";
import { issuedAt } from "./evm-blocks.js";

const ABI = parseAbi([
  "function permitWitnessTransferFrom(((address token, uint256 amount) permitted, uint256 nonce, uint256 deadline) permit, (address to, uint256 requestedAmount) transferDetails, address owner, bytes32 witness, string witnessTypeString, bytes signature)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event UnorderedNonceInvalidation(address indexed owner, uint256 word, uint256 mask)",
]);
// BNB Smart Chain: a network the block walk does not cover (the profile eip155-block-walk, rule 4), so that the read's
// search is its log listing, the subject of these tests; the walk's own are evm-block-walk-proves-absence.test.ts.
const NETWORK = "eip155:56" as const;
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3" as Hex;
const CURRENCY = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const PAYER = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266" as Hex;
const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
const WITNESS = `0x${"77".repeat(32)}` as Hex;
/** The presented permit's nonce, and the retry's, in the same bitmap word. */
const NONCE = `0x${"ab".repeat(31)}05` as Hex;
const RETRY_NONCE = `0x${"ab".repeat(31)}06` as Hex;
/** Block b is at 1,000 + 12b seconds: the final head (block 40) is at 1,480, past the presented deadline. */
const DEADLINE = "1400";
const HEADS = { finalized: 40n, safe: 45n, latest: 50n };

const ref = {
  network: NETWORK,
  payee: PAYEE,
  payer: PAYER,
  authorization: { at: PERMIT2, nonce: NONCE, deadline: DEADLINE },
  presented: { permitted: `${CURRENCY}:1000`, nonce: NONCE, deadline: DEADLINE, owner: PAYER, transfers: `${PAYEE}:1000`, witness: WITNESS },
};

/** The payer's Permit2 witness transfer of 1,000 to the payee under `nonce`, carrying the challenge's witness, at `block`. */
function transfer(hash: Hex, block: bigint, nonce: Hex): LedgerTx {
  return {
    hash,
    block,
    status: 1,
    from: `0x${"fa".repeat(20)}` as Hex,
    to: PERMIT2,
    input: encodeFunctionData({
      abi: ABI,
      functionName: "permitWitnessTransferFrom",
      args: [
        { permitted: { token: CURRENCY, amount: 1000n }, nonce: BigInt(nonce), deadline: BigInt(DEADLINE) },
        { to: PAYEE, requestedAmount: 1000n },
        PAYER,
        WITNESS,
        "PaymentWitness witness)PaymentWitness(bytes32 challengeHash,string externalId)TokenPermissions(address token,uint256 amount)",
        "0x",
      ],
    }) as Hex,
    logs: [
      {
        address: CURRENCY,
        topics: encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: PAYER, to: PAYEE } }) as Hex[],
        data: encodeAbiParameters([{ type: "uint256" }], [1000n]) as Hex,
      },
    ],
  };
}

/** The payer's invalidation of the presented nonce's bit, at `block`. */
function invalidation(block: bigint): LedgerTx {
  return {
    hash: `0x${"1b".repeat(32)}`,
    block,
    status: 1,
    from: PAYER,
    to: PERMIT2,
    input: "0x",
    logs: [
      {
        address: PERMIT2,
        topics: encodeEventTopics({ abi: ABI, eventName: "UnorderedNonceInvalidation", args: { owner: PAYER } }) as Hex[],
        data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [BigInt(NONCE) >> 8n, 1n << (BigInt(NONCE) & 0xffn)]) as Hex,
      },
    ],
  };
}

/** `nonceBitmap(payer, word)`, each nonce's bit set from the block given for it; and every block it was read at. */
function bitmap(from: readonly (readonly [Hex, bigint])[]): { call: NonNullable<LedgerSpec["call"]>; asked: bigint[] } {
  const asked: bigint[] = [];
  const call: NonNullable<LedgerSpec["call"]> = (_to, data, block) => {
    if (!data.startsWith("0x4fe02b44")) throw new ReaderError("transport", "no such call");
    asked.push(block);
    const bits = from.reduce((w, [n, at]) => (block >= at ? w | (1n << (BigInt(n) & 0xffn)) : w), 0n);
    return `0x${bits.toString(16).padStart(64, "0")}` as Hex;
  };
  return { call, asked };
}

/** The same ledger, but `eth_getLogs` answers every range it is asked, in form, with `hash`'s logs left out. */
function holed(spec: LedgerSpec, hash: Hex): ReturnType<typeof ledgerReader> {
  const whole = ledgerReader(spec);
  return { ...whole, logs: async (f) => (await whole.logs(f)).filter((e) => e.transactionHash.toLowerCase() !== hash) };
}

describe("mpp/charge/evm/permit2: a retry under another Permit2 nonce carrying the challenge's witness, which the log listing leaves out", () => {
  const RETRY = `0x${"5e".repeat(32)}` as Hex;
  const spec = (): LedgerSpec => ({ network: NETWORK, heads: HEADS, txs: [transfer(RETRY, 20n, RETRY_NONCE)], call: bitmap([[RETRY_NONCE, 20n]]).call });
  const query: EvmQuery<unknown> = { act: "payment", finality: "finalized" };

  it("settles on the retry through a node that lists it: the act under another nonce, presented no", async () => {
    expect(await mppPermit2Status(issuedAt(ref as never, 10n), ledgerReader(spec()), query)).toMatchObject({ state: "settled", transaction: RETRY, finality: "finalized", presented: "no" });
  });

  it("is pending, absence-unproven, never failed, through a node whose listing leaves it out, the presented nonce lapsed unused", async () => {
    const reader = holed(spec(), RETRY);
    expect(await mppPermit2Status(issuedAt(ref as never, 10n), reader, query)).toEqual({ state: "pending", reason: "absence-unproven", search: { block: 41n }, rangeLeft: false, foreign: [] });
    // The search was read, to the latest head, and the presented nonce's bit was read at both heads.
    expect(reader.calls).toContain("logs");
    expect(reader.calls.filter((c) => c === "call").length).toBeGreaterThanOrEqual(2);
  });
});

describe("mpp/charge/evm/permit2: an invalidation consumed the payer's nonce only where its bit was unset before it", () => {
  // The act at block 5, at or before the position given (10), took the presented nonce; at block 20 the payer
  // invalidated the bitmap word holding it, its bit already set.
  const ACT = `0x${"a7".repeat(32)}` as Hex;
  const query: EvmQuery<unknown> = { act: "payment", finality: "finalized" };

  it("reads the bit at the block before the invalidation's: set there, the invalidation consumed nothing, and the act below the position is found: settled", async () => {
    const { call, asked } = bitmap([[NONCE, 5n]]);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [transfer(ACT, 5n, NONCE), invalidation(20n)], call };
    const answer = await mppPermit2Status(issuedAt(ref as never, 10n), ledgerReader(spec), query);
    // The act decides wherever it lies, at or before the position given included (read-status rule 16).
    expect(answer).toMatchObject({ state: "settled", transaction: ACT, position: 5n });
    // The bit was read at block 19, the block before the invalidation's.
    expect(asked).toContain(19n);
  });

  it("names the invalidation the transaction that took the bit where the bit reads unset at the block before it", async () => {
    // No act took the nonce: the payer's invalidation at block 20 did, after the position given. It consumed the value,
    // which would answer instrument-consumed; the search proving no absence, the answer is absence-unproven, carrying it.
    const { call, asked } = bitmap([[NONCE, 20n]]);
    const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [invalidation(20n)], call };
    expect(await mppPermit2Status(issuedAt(ref as never, 10n), ledgerReader(spec), query)).toMatchObject({
      state: "pending",
      reason: "absence-unproven",
      search: { block: 41n, found: invalidation(20n).hash },
    });
    expect(asked).toContain(19n);
  });
});
