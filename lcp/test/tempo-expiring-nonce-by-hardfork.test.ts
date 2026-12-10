// A transaction under nonce key 2^256 - 1 is marked as the hardfork in force at its block marks it: from T1B under its
// replay hash, before T1B under its transaction hash, and before T1 as a 2D lane's use (tempoxyz/tempo `tempo/v1.19.3`
// crates/evm/src/handler.rs:1173-1192). The `byHardfork` rows of vectors/tempo-transactions.json are real transactions on
// either side of those forks, with the marks the chain served at the block before and at the including block. A read of
// the replay hash alone read every transaction before T1B as never having consumed its value.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bytesOf, type Hex } from "../src/evm-abi.js";
import { ReaderError } from "../src/evm.js";
import { EXPIRING_NONCE_KEY, NONCE_PRECOMPILE, consumedAt, expiringMarks, tempoValueOf, type TempoSearchReader, type TempoValue } from "../src/internal/tempo-nonce.js";
import { rowsOf } from "./rows.js";

interface Mark {
  slot?: Hex;
  before: Hex;
  at: Hex;
}
interface Row {
  network: `eip155:${number}`;
  hash: Hex;
  raw: Hex;
  from: Hex;
  block: string;
  blockTimestamp: string;
  validBefore: string;
  feePayerSigned: boolean;
  state: { transactionSlot?: Mark; replaySlot?: Mark; laneNonce?: Mark };
}

const V = JSON.parse(readFileSync(new URL("../vectors/tempo-transactions.json", import.meta.url), "utf8")) as { byHardfork: { rows: Row[] } };
const ROWS = rowsOf(V.byHardfork.rows, "tempo-transactions.json byHardfork rows", { exact: 9 });
/** T1B on both chains, and T1 on each (tempoxyz/tempo `tempo/v1.19.3` crates/hardfork/src/constants.rs:196-208, :266-284). */
const T1B = 1_771_858_800n;
const T1: Record<string, bigint> = { "eip155:4217": 1_770_908_400n, "eip155:42431": 1_770_303_600n };

/** A reader that serves the row's marks at its block and the block before, and refuses anything else. */
function served(r: Row): TempoSearchReader {
  const block = BigInt(r.block);
  const pick = (m: Mark, at: bigint): Hex => (at === block ? m.at : at === block - 1n ? m.before : refuse(`at ${at}`));
  const refuse = (what: string): never => {
    throw new ReaderError("transport", `not recorded: ${what}`);
  };
  const reader: Pick<TempoSearchReader, "network" | "storageAt" | "call"> = {
    network: r.network,
    async storageAt(address, slot, at) {
      if (address.toLowerCase() !== NONCE_PRECOMPILE) return refuse(`storageAt ${address}`);
      const m = [r.state.transactionSlot, r.state.replaySlot].find((s) => s?.slot?.toLowerCase() === slot.toLowerCase());
      return m === undefined ? refuse(`slot ${slot}`) : pick(m, at);
    },
    async call(to, _data, at) {
      if (to.toLowerCase() !== NONCE_PRECOMPILE || r.state.laneNonce === undefined) return refuse(`call ${to}`);
      return pick(r.state.laneNonce, at);
    },
  };
  return reader as TempoSearchReader;
}

const valueOf = (r: Row, transaction?: Hex): TempoValue => {
  const v = tempoValueOf(bytesOf(r.raw)!);
  if (v === undefined) throw new Error(`${r.hash}: tempoValueOf read nothing`);
  return transaction === undefined ? v : { ...v, transaction };
};
const kinds = (v: TempoValue, network: string): string[] | undefined => expiringMarks(v, network)?.map((m) => ("lane" in m ? "lane" : m.slot));

describe("vectors/tempo-transactions.json `byHardfork`: the expiring nonce read by the hardfork in force at its block", () => {
  for (const r of ROWS) {
    const vb = BigInt(r.validBefore);
    const when = vb <= T1B ? "before T1B" : vb < T1B + 30n ? "within 30 seconds of T1B" : "after T1B";
    describe(`${r.network} ${r.hash} (${r.state.laneNonce !== undefined ? "a lane's use before T1" : when}${r.feePayerSigned ? ", sponsored" : ""})`, () => {
      it("is the node's transaction under key 2^256 - 1, signed by the node's sender, before its validBefore", () => {
        const v = valueOf(r);
        expect([v.key, v.sender, v.validBefore]).toEqual([EXPIRING_NONCE_KEY, r.from.toLowerCase(), vb]);
        expect(BigInt(r.blockTimestamp) < vb && vb - BigInt(r.blockTimestamp) <= 30n).toBe(true);
      });

      it("consumedAt reads it unconsumed at the block before and consumed at its block, from the marks the chain made", async () => {
        const v = valueOf(r, r.hash.toLowerCase() as Hex);
        const block = BigInt(r.block);
        expect([await consumedAt(v, served(r), block - 1n), await consumedAt(v, served(r), block)]).toEqual([false, true]);
      });

      it("the marks read are the ones the hardfork in force where it can be included makes", () => {
        const v = valueOf(r, r.hash.toLowerCase() as Hex);
        const expected = [
          ...(vb < T1[r.network]! + 30n ? ["lane"] : []),
          ...(vb > T1[r.network]! && vb < T1B + 30n ? [r.state.transactionSlot!.slot!] : []),
          ...(vb > T1B ? [r.state.replaySlot!.slot!] : []),
        ];
        expect(kinds(v, r.network)).toEqual(expected);
      });

      if (vb > T1[r.network]! && vb < T1B + 30n) {
        it("without the transaction's hash its mark is not read, and consumedAt rejects with no call", async () => {
          const v = valueOf(r);
          expect(expiringMarks(v, r.network)).toBeUndefined();
          await expect(consumedAt(v, served(r), BigInt(r.block))).rejects.toThrow(ReaderError);
        });
      }
    });
  }

  it("covers both sides of T1B, the 30 seconds that straddle it, sponsored and not, and a lane's use before T1", () => {
    const at = (r: Row) => BigInt(r.validBefore);
    expect(ROWS.some((r) => at(r) <= T1B && r.state.transactionSlot !== undefined && !r.feePayerSigned)).toBe(true);
    expect(ROWS.some((r) => at(r) <= T1B && r.feePayerSigned)).toBe(true);
    const straddle = ROWS.filter((r) => at(r) > T1B && at(r) < T1B + 30n);
    expect(straddle.map((r) => [BigInt(r.state.transactionSlot!.at) !== 0n, BigInt(r.state.replaySlot!.at) !== 0n])).toEqual([
      [true, false],
      [false, true],
    ]);
    expect(ROWS.some((r) => at(r) >= T1B + 30n && r.feePayerSigned)).toBe(true);
    expect(ROWS.filter((r) => r.state.laneNonce !== undefined).length).toBe(2);
  });

  it("on a chain whose schedule lcp does not hold, the replay hash's slot alone, the transaction's hash not needed", () => {
    const r = ROWS[0]!;
    const v = valueOf(r);
    expect(kinds(v, "eip155:1337")).toEqual([r.state.replaySlot!.slot!]);
  });
});
