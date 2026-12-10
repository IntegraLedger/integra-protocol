// The body a read classifies a transaction the block walk met by (the profile eip155-block-walk, rule 8): read from the
// signed bytes the walk held to the transaction's hash (`signedBody`), never from an answer by its hash. Held here to
// viem 2.58.10's own decoding of the same bytes, its recipient, call data and recovered sender, over every signed
// transaction lcp's fixtures hold as a public endpoint served it: the transactions of the walk's recorded blocks
// (fixtures/evm-blocks.json.gz: Base, Ethereum, OP Mainnet, Polygon PoS and Tempo Moderato, read on 2026-12-10) and those
// that precede the Tempo vectors' transactions in their blocks (vectors/tempo-transactions.json). A type lcp does not
// read, an OP Stack deposit (`0x7e`), a Polygon state-sync (`0x7f`) or a Tempo transaction (`0x76`), gives no body, and
// the transaction is an item the search could not decode (`walkedBody`).
import { readFileSync } from "node:fs";
import { keccak256, parseTransaction, recoverTransactionAddress, type Hex as ViemHex } from "viem";
import { describe, expect, it } from "vitest";
import { bytesOf, type Hex } from "../src/evm-abi.js";
import { signedBody } from "../src/internal/evm-transaction.js";
import { walkedBody } from "../src/internal/evm-x402.js";
import { RECORDED_TXS } from "./evm-blocks.js";

const TEMPO = JSON.parse(readFileSync(new URL("../vectors/tempo-transactions.json", import.meta.url), "utf8")) as {
  rows: { preceding?: Record<string, Hex> }[];
};

/** Every recorded signed transaction, by its hash. */
const SIGNED: readonly (readonly [string, Hex, Hex])[] = [
  ...RECORDED_TXS.flatMap((t) => (t.raw === null ? [] : [[`${t.endpoint} ${t.hash}`, t.hash, t.raw] as const])),
  ...TEMPO.rows.flatMap((r) => Object.entries(r.preceding ?? {}).map(([hash, raw]) => [`tempo preceding ${hash}`, hash as Hex, raw] as const)),
];

/** The EIP-2718 type of signed bytes, 0 for a legacy transaction. */
const typeOf = (raw: Hex): number => {
  const first = parseInt(raw.slice(2, 4), 16);
  return first >= 0xc0 ? 0 : first;
};

describe("signedBody, over every recorded signed transaction", () => {
  it("holds transactions of the types it reads and of others", () => {
    const types = new Set(SIGNED.map(([, , raw]) => typeOf(raw)));
    for (const t of [0, 2, 0x76, 0x7e, 0x7f]) expect(types).toContain(t);
  });

  it.each(SIGNED)("%s: the bytes are the transaction's own, and its body is the one viem decodes, or none for a type lcp does not read", async (_name, hash, raw) => {
    expect(keccak256(raw)).toBe(hash.toLowerCase());
    const body = signedBody(bytesOf(raw)!);
    if (![0, 1, 2, 3, 4].includes(typeOf(raw))) {
      expect(body).toBeUndefined();
      expect(walkedBody(hash, bytesOf(raw)!)).toEqual({ undecodable: true });
      return;
    }
    const viem = parseTransaction(raw as ViemHex);
    const from = (await recoverTransactionAddress({ serializedTransaction: raw as never })).toLowerCase();
    const to = viem.to === undefined || viem.to === null ? null : viem.to.toLowerCase();
    const input = (viem.data ?? "0x").toLowerCase();
    expect(body).toEqual({ type: typeOf(raw), from, to, input });
    expect(walkedBody(hash, bytesOf(raw)!)).toEqual({ hash, from, to, input });
  });
});
