// Runs V5 of the Algorand vector file, the walk of algod's blocks on the real blocks of vectors/algorand-blocks.json
// (the profile x402-exact-algorand-note.md, rules 14 to 16): every recorded block held to its header's transaction
// commitment, by the Merkle rule (v26 on) or the flat rule (v11 to v25), under algod's own transaction ids where they
// were recorded; each constructed control, a one-field edit of the whole answer for TestNet round 70043020, refused by
// the one check it fails; A3's blocks, whose entries and inner transactions the header's txn counter counts; and the
// read's answers over the recorded blocks. Every expected value is the file's.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { avmStatus, type AlgorandNetwork, type AvmIndexed, type AvmReader, type AvmRef } from "../src/avm.js";
import { toLcpString } from "../src/core.js";
import { blockOf, membersOf, parseAnswer } from "../src/internal/avm-block.js";
import { indexedOf } from "../src/internal/avm-read.js";
import { PAYMENT, STORE, show, storedAnswer, storedWholeAnswer, testnetReader } from "./avm-blocks.js";
import { rowsOf } from "./rows.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-algorand.json", import.meta.url), "utf8")).V5;
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const net = (n: string) => n.slice("algorand:".length);
const entries = (r: ReturnType<typeof blockOf>) => (typeof r === "string" ? r : r.entries.map((e) => e.txid));
const runOf = (name: string) => STORE.runs.find((r) => r.name === name)!;

describe("V5 · blocks: each recorded block held to its header", () => {
  for (const row of rowsOf(V.blocks as { case: string; run?: string; answer?: string; round?: string; txids?: string[] }[], "x402-exact-algorand.json V5.blocks", { exact: 5 })) {
    it(row.case, () => {
      if (row.answer !== undefined) {
        const whole = storedWholeAnswer(row.answer);
        expect(entries(blockOf(whole.bytes, whole.round, net(V.reference.network)))).toEqual(row.txids);
        return;
      }
      const run = runOf(row.run!);
      const rounds = row.round === undefined ? run.lengths.map((_, i) => BigInt(run.first) + BigInt(i)) : [BigInt(row.round)];
      for (const r of rounds) {
        const read = blockOf(storedAnswer(run.network, r)!, r, net(run.network));
        expect(typeof read, `round ${r}`).toBe("object");
        if (row.txids !== undefined) expect(entries(read)).toEqual(row.txids);
      }
    });
  }
});

describe("V5 · controls: one-field edits of the whole answer for round 70043020", () => {
  type Edit = { at: number; delete: number; insert: string };
  const rows = rowsOf(V.controls as { case: string; of: string; round: string; edits: Edit[]; sha256: string; expect: unknown }[], "x402-exact-algorand.json V5.controls", { exact: 7 });
  for (const row of rows) {
    it(row.case, () => {
      const whole = storedWholeAnswer(row.of);
      let b = Buffer.from(whole.bytes);
      for (const e of [...row.edits].sort((x, y) => y.at - x.at)) b = Buffer.concat([b.subarray(0, e.at), Buffer.from(e.insert, "hex"), b.subarray(e.at + e.delete)]);
      expect(sha256(b)).toBe(row.sha256);
      expect(entries(blockOf(b, BigInt(row.round), net(V.reference.network)))).toEqual(row.expect);
    });
  }
});

describe("V5 · counts: A3, each block's entries and inner transactions, which its header's txn counter counts", () => {
  const run = runOf("mainnet-67746400-67746409");
  const tcOf = (round: bigint): bigint => {
    const root = membersOf(parseAnswer(storedAnswer(run.network, round)!) ?? undefined);
    const tc = membersOf(root?.get("block"))?.get("tc");
    if (tc?.k !== "int") throw new Error(`no tc in ${round}`);
    return tc.v;
  };
  const innerOf = (t: AvmIndexed): number => t.inner.reduce((n, i) => n + 1 + innerOf(i), 0);
  for (const row of rowsOf(V.counts as { case: string; round: string; entries: number; inner: number; tc: [string, string] }[], "x402-exact-algorand.json V5.counts", { exact: 9 })) {
    it(row.case, () => {
      const round = BigInt(row.round);
      const read = blockOf(storedAnswer(run.network, round)!, round, net(run.network));
      if (typeof read === "string") throw new Error(read);
      const inner = read.entries.reduce((n, e) => n + innerOf(indexedOf(e, round)!), 0);
      expect([read.entries.length, inner]).toEqual([row.entries, row.inner]);
      expect([tcOf(round - 1n), tcOf(round)].map(String)).toEqual(row.tc);
      expect(BigInt(row.tc[1]) - BigInt(row.tc[0])).toBe(BigInt(row.entries + row.inner));
    });
  }
});

describe("V5 · entries: real entries, read for the members the act test reads", () => {
  /** An entry as the walk reads it, written as V4 writes a transaction. */
  const written = (t: AvmIndexed): unknown => ({
    id: t.id,
    round: t.confirmedRound.toString(),
    type: t.type,
    sender: t.sender,
    authAddr: t.authAddr,
    signature: t.signature,
    note: Buffer.from(t.note).toString("base64"),
    transfer:
      t.transfer === null
        ? null
        : { ...t.transfer, assetId: t.transfer.assetId.toString(), amount: t.transfer.amount.toString(), closeAmount: t.transfer.closeAmount.toString() },
    inner: t.inner.map(written),
  });
  for (const row of rowsOf(V.entries as { case: string; network: AlgorandNetwork; round: string; txid: string; expect: unknown }[], "x402-exact-algorand.json V5.entries", { exact: 15 })) {
    it(row.case, () => {
      const round = BigInt(row.round);
      const read = blockOf(storedAnswer(row.network, round)!, round, net(row.network));
      if (typeof read === "string") throw new Error(read);
      const entry = read.entries.find((e) => e.txid === row.txid);
      expect(entry, row.txid).toBeDefined();
      expect(written(indexedOf(entry!, round)!)).toEqual(row.expect);
    });
  }
});

/** A row's reader: algod's head at every call, the store's blocks with the row's replaced, the lookup finding nothing. */
/** A transaction as V4 writes it; `note` is "H" for the reference's H. */
type Fx = Omit<AvmIndexed, "confirmedRound" | "note" | "transfer" | "inner"> & {
  round: string;
  note: string;
  transfer: null | { assetId: string; receiver: string; amount: string; closeTo: string | null; closeAmount: string; assetSender: string | null };
  inner: Fx[];
};
type ReaderFx = { head: string; heads?: string[]; lookup?: { currentRound: string; found: Fx | null }; blocks?: Record<string, null | "reject">; servesPerCall?: number };
const indexedFx = (t: Fx, h: AvmRef["h"]): AvmIndexed => ({
  ...t,
  confirmedRound: BigInt(t.round),
  note: t.note === "H" ? new TextEncoder().encode(toLcpString(h)) : Uint8Array.from(Buffer.from(t.note, "base64")),
  transfer:
    t.transfer === null
      ? null
      : { ...t.transfer, assetId: BigInt(t.transfer.assetId), amount: BigInt(t.transfer.amount), closeAmount: BigInt(t.transfer.closeAmount) },
  inner: t.inner.map((i) => indexedFx(i, h)),
});
type Row = {
  case: string;
  reference?: Partial<Omit<AvmRef, "position">> & { position?: { number: string; hash: string } };
  query: { search?: Record<string, unknown> };
  reader: ReaderFx;
  calls: unknown[];
  asked?: string[];
};
/** A search position as a row writes it, its rounds bigints: every member but what a consumer's entry read, the digests and the undecoded items. */
const positionFx = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" && /^[0-9]+$/.test(v) ? BigInt(v) : k === "consumer" ? { ...(v as object), round: BigInt((v as { round: string }).round) } : v]));

describe("V5 · rows: status over the recorded blocks", () => {
  for (const row of rowsOf(V.rows as Row[], "x402-exact-algorand.json V5.rows", { exact: 36 })) {
    it(row.case, async () => {
      // The position at issue the row's reference states, as `reference` takes it from the option: its round a bigint.
      const { position, ...members } = row.reference ?? {};
      const ref: AvmRef = { ...V.reference, ...members, ...(position === undefined ? {} : { position: { number: BigInt(position.number), hash: position.hash } }) };
      const asked: string[] = [];
      let search = row.query.search === undefined ? undefined : positionFx(row.query.search);
      const answers: unknown[] = [];
      for (const call of row.calls.keys()) {
        const head = BigInt(row.reader.heads?.[call] ?? row.reader.head);
        let served = 0;
        const reader: AvmReader = {
          ...testnetReader({
            head,
            network: ref.network as AlgorandNetwork,
            ...(row.reader.lookup === undefined
              ? {}
              : { lookup: { currentRound: BigInt(row.reader.lookup.currentRound), found: row.reader.lookup.found === null ? null : indexedFx(row.reader.lookup.found, ref.h) } }),
          }),
          block: async (round) => {
            asked.push(round.toString());
            const given = row.reader.blocks?.[round.toString()];
            if (row.reader.servesPerCall !== undefined && served++ >= row.reader.servesPerCall) throw new Error("rate limited");
            if (given === "reject") throw new Error("transport");
            if (given !== undefined) return given;
            return round > head ? null : (storedAnswer(ref.network as AlgorandNetwork, round) ?? null);
          },
        };
        const query = { act: "payment", finality: "final", ...(search === undefined ? {} : { search }) };
        const a = await avmStatus(ref, reader, query as never);
        answers.push(show(a));
        search = a.state === "pending" && a.search !== undefined ? (a.search as never) : undefined;
      }
      expect(answers).toEqual(row.calls);
      if (row.asked !== undefined) expect(asked).toEqual(row.asked);
    });
  }
});

describe("no position", () => {
  it("C11: the reference stating no position, the lookup finding nothing: the Indexer's listing, read whole, proves no absence", async () => {
    const r: AvmReader = {
      ...testnetReader({ head: 70043023n, lookup: { currentRound: 70046693n, found: null } }),
      accountPage: async (_account, q) => {
        expect(q).toEqual({ minRound: 0n });
        return { currentRound: 70046693n, transactions: [] };
      },
    };
    const otherH = "0xa0c80f14a0009359cbf8da5f1afde2a81952f675ed28cd570228366daa2ee954" as AvmRef["h"];
    const a = await avmStatus({ ...PAYMENT, h: otherH }, r, { act: "payment", finality: "final" });
    expect(show(a)).toEqual({ state: "pending", reason: "absence-unproven", search: { through: "70046693" }, rangeLeft: false, foreign: [] });
  });
});
