// The reads on eip155 chains that make no block walk, and the position at issue (read-status rules 4 and 19):
// `x402/exact/eip155/permit2` and `x402/upto/eip155/permit2`, whose absence is the bitmap's own state, which rests on no
// position, so that they read no block by its number, a node that no longer holds the position's block failing no read;
// and `x402/exact/eip155/erc7710-salt`, which shows its history by that block and holds the position to it by its hash.
// Constructed ledger (eip155-tempo-mpp-ledger.ts), its blocks' hashes evm-blocks.ts's.
import { pad, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { ReaderError, type Hex } from "../src/evm.js";
import type { EvmQuery } from "../src/internal/evm.js";
import { erc7710SaltRead, permit2ExactRead, permit2UptoRead } from "../src/internal/evm-x402-reads.js";
import { ledgerReader, type LedgerSpec } from "./eip155-tempo-mpp-ledger.js";
import { atIssueElsewhere, issuedAt } from "./evm-blocks.js";

const NETWORK = "eip155:84532" as const;
const PAYER = `0x${"a1".repeat(20)}` as Hex;
const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const H = `0x${"e1".repeat(31)}07` as Hex;
const HEADS = { finalized: 40n, safe: 45n, latest: 50n };
/** Blocks are 1000 + 12 s apart: a deadline the final head, block 40, at 1480 s, is past, and one it is not. */
const PASSED = "1400";
const OPEN = "9000";
const query: EvmQuery<unknown> = { act: "payment", finality: "finalized" };
const permit2 = (deadline: string) => ({
  network: NETWORK,
  payee: PAYEE,
  h: H,
  asset: ASSET,
  payer: PAYER,
  deadline,
  presented: { token: ASSET, amount: "1000", nonce: H, deadline, spender: `0x${"40".repeat(20)}`, owner: PAYER, to: PAYEE, validAfter: "0" },
});
const salt = { network: NETWORK, payee: PAYEE, h: H, payer: PAYER, asset: ASSET };
const elsewhere = <R extends object>(ref: R, n: bigint) => ({ ...ref, position: atIssueElsewhere(n) });

/** A ledger on which nothing landed, the payer's Permit2 bit for H unset, and the reads of a block by its number. */
function nothing(): { reader: ReturnType<typeof ledgerReader>; blocks: bigint[] } {
  const spec: LedgerSpec = { network: NETWORK, heads: HEADS, txs: [], call: () => pad(toHex(0n), { size: 32 }) };
  const reader = ledgerReader(spec);
  const blocks: bigint[] = [];
  return { reader: { ...reader, block: async (at) => (typeof at === "bigint" && blocks.push(at), reader.block(at)) }, blocks };
}

describe.each([
  ["x402/exact/eip155/permit2", permit2ExactRead],
  ["x402/upto/eip155/permit2", permit2UptoRead],
] as const)("%s", (_, status) => {
  // Before lcp 0.9.0's fix round the read held the position to the chain by a read of its block before a `failed`: a node
  // that pruned that block answered `unreadable`, `history-gap`, though the bitmap alone proves the absence.
  it("the bound passed, the position's block pruned or under another hash: failed, instrument-unused, through the final head, no block read by its number", async () => {
    for (const ref of [issuedAt(permit2(PASSED), 10n), elsewhere(permit2(PASSED), 10n)]) {
      for (const kind of [undefined, "history", "transport"] as const) {
        const { reader, blocks } = nothing();
        const pruned = kind === undefined ? reader : { ...reader, block: async (at: Parameters<typeof reader.block>[0]) => (at === 10n ? Promise.reject(new ReaderError(kind)) : reader.block(at)) };
        expect(await status(ref as never, pruned, query)).toEqual({ state: "failed", reason: "instrument-unused", finality: "finalized", through: 40n, foreign: [] });
        expect(blocks).toEqual([]);
      }
    }
  });

  it("the bound open: instrument-live, the position's block not read", async () => {
    const { reader, blocks } = nothing();
    expect(await status(issuedAt(permit2(OPEN), 10n) as never, reader, query)).toMatchObject({ state: "pending", reason: "instrument-live" });
    expect(blocks).toEqual([]);
  });

  it("the bound passed, with no position at issue: failed, by the bitmap's state alone, no block read", async () => {
    const { reader, blocks } = nothing();
    expect(await status(permit2(PASSED) as never, reader, query)).toMatchObject({ state: "failed", reason: "instrument-unused" });
    expect(blocks).toEqual([]);
  });
});

describe("x402/exact/eip155/erc7710-salt", () => {
  it("nothing found, the position's block under another hash: position-mismatch, never not-found", async () => {
    expect(await erc7710SaltRead(elsewhere(salt, 10n) as never, nothing().reader, query)).toEqual({ state: "unreadable", reason: "position-mismatch", foreign: [] });
    expect(await erc7710SaltRead(issuedAt(salt, 10n) as never, nothing().reader, query)).toMatchObject({ state: "pending", reason: "not-found" });
  });
});
