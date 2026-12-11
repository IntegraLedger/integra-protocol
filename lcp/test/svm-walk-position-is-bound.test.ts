// The walk's search position is bound to the read it was made for (the Solana read's position; read-status rules 5 and
// 19). Over Solana devnet's recorded blocks (fixtures/svm-walk-devnet.json): the payment 2pNakib… of
// fixtures/svm-search-devnet.json, whose blockhash is block 531,155,835's, landed in block 531,155,852. H′ is that
// payment's memo with one hex digit of H changed, constructed, so that its message never landed. The walk's state in a
// position (`top`, `base`, `walk`) carried nothing that tied it to the payment or to the position it was made for: a
// position made for another payment, or edited in one member, answered `failed` on a payment that landed, the worst
// answer the read gives. Each such position is now `unreadable`, `unparseable`.
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmBlock, type SvmCursor, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { checkOf, forOf } from "../src/internal/svm-read.js";
import { decodeSvmTx, keyString } from "../src/internal/svm.js";
import { RECORDED, blockOf, recordedAt, recordedBlock } from "./svm-devnet-blocks.js";
import { F, at, readerFor, unnamed } from "./svm-devnet-replay.js";
import { untilWalked } from "./svm-chain.js";

const PAYMENT = F.reads[0]!;
const POSITION = 531_155_834n;
const LANDING = 531_155_852n;

function recorded(slot: bigint): SvmBlock {
  const b = blockOf(RECORDED.get(slot)!);
  if ("noBlock" in b) throw new Error(`no block at ${slot}`);
  return b;
}
const landing = recorded(LANDING);
const index = landing.transactions.findIndex((t) => {
  const tx = decodeSvmTx(t.wire);
  return !("code" in tx) && keyString(tx.signatures[0]!) === PAYMENT.transaction;
});
const wire = landing.transactions[index]!.wire;
/** Constructed: the payment's memo with H's first hex digit changed (H′), so that its message never landed. */
const memoAt = Buffer.from(wire).indexOf(Buffer.from("lcp:sha256:0x")) + 13;
const hPrime = Uint8Array.from(wire);
hPrime[memoAt] = hPrime[memoAt] === 0x37 ? 0x38 : 0x37;

/** The reference of a wire, stating the position at issue `at` (POSITION, by default), as the option states it. */
async function refOf(w: Uint8Array, at: bigint | null = POSITION): Promise<SvmRef> {
  const tx = decodeSvmTx(w);
  if ("code" in tx) throw new Error(tx.code);
  const ref = await unnamed(tx, PAYMENT.payee);
  return at === null ? ref : { ...ref, position: recordedAt(at) };
}
/** The recorded node read at `head`. */
const node = (head: bigint): SvmReader => ({ ...at(readerFor([]), head), block: recordedBlock });
/** A node whose listing leaves the payment out, so that only the walk can find it. */
const leaving = (inner: SvmReader): SvmReader => ({
  ...inner,
  signatures: async (a, p) => (await inner.signatures(a, p)).filter((e) => e.signature !== PAYMENT.transaction),
});
type Query = Parameters<typeof svmStatus>[2];
const query: Query = { act: "payment", finality: "finalized" };
const walked = (ref: SvmRef, reader: SvmReader, q: Query = query, first?: unknown) =>
  untilWalked<SvmStatus>((search) => svmStatus(ref, reader, search === undefined ? q : { ...q, search: search as never }), first);
const last = <T>(a: T[]): T => a[a.length - 1]!;
const UNPARSEABLE = { state: "unreadable", reason: "unparseable", foreign: [] };
const positionOf = (a: SvmStatus): SvmCursor => {
  if (a.state !== "pending" || a.search === undefined) throw new Error(`no position: ${JSON.stringify(a.state)}`);
  return a.search as SvmCursor;
};

/** Every leaf of a position, by its path, but `undecoded`, which `decide` writes. */
function leaves(v: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(v)) return v.flatMap((x, i) => leaves(x, [...path, i]));
  if (typeof v === "object" && v !== null) {
    return Object.entries(v).flatMap(([k, x]) => (path.length === 0 && k === "undecoded" ? [] : leaves(x, [...path, k])));
  }
  return [path];
}
/** One leaf edited: a slot or a count one more, a hex digest's last digit changed, a base58 string's middle character. */
function edit(position: SvmCursor, path: (string | number)[]): SvmCursor {
  const copy = structuredClone(position) as unknown as Record<string | number, unknown>;
  let at: Record<string | number, unknown> = copy;
  for (const k of path.slice(0, -1)) at = at[k] as Record<string | number, unknown>;
  const k = path.at(-1)!;
  const v = at[k];
  if (typeof v === "number") at[k] = v + 1;
  else if (typeof v === "string" && /^[0-9]+$/.test(v)) at[k] = (BigInt(v) + 1n).toString();
  else if (typeof v === "string" && v.startsWith("0x")) at[k] = v.slice(0, -1) + (v.endsWith("0") ? "1" : "0");
  else if (typeof v === "string") {
    const m = Math.floor(v.length / 2);
    at[k] = v.slice(0, m) + (v[m] === "2" ? "3" : "2") + v.slice(m + 1);
  } else throw new Error(`no edit for ${path.join(".")}`);
  return copy as unknown as SvmCursor;
}

describe("the walk's position is bound to the read it was made for", () => {
  it("P1: a position made for another payment of the same blockhash, given for the payment that landed, is refused, never failed", async () => {
    // Payment A, under H′, never landed: read at head 531,155,940, it is pending with the walk's position.
    const a = last(await walked(await refOf(hPrime), node(531_155_940n)));
    expect(a).toMatchObject({ state: "pending", search: { top: { slot: "531155940" } } });
    // Payment B, the real one, landed at 852, the listing leaving it out; read at head 986 with A's position.
    const ref = await refOf(wire);
    const reader = leaving(node(531_155_986n));
    expect(last(await walked(ref, reader, { ...query, search: positionOf(a) }))).toEqual(UNPARSEABLE);
    // The control: with its own position, B settles at 852.
    expect(last(await walked(ref, reader))).toMatchObject({ state: "settled", transaction: PAYMENT.transaction, position: LANDING });
  });

  it.each(["a blockhash", "a durable nonce", "no position at issue"] as const)(
    "a position the read gave for one sale, with %s, given for another sale of the same payer's, the same position at issue stated, is refused",
    async (life) => {
      const of = async (w: Uint8Array): Promise<SvmRef> => {
        const ref = await refOf(w, life === "no position at issue" ? null : POSITION);
        if (life !== "a durable nonce") return ref;
        const { blockhash: _blockhash, ...rest } = ref;
        return { ...rest, nonce: { account: F.buyer, value: recorded(531_155_835n).blockhash } };
      };
      // The sale's own search, held at the payment its listing names, whose lookup the node fails.
      const newer = { signature: keyString(new Uint8Array(64).fill(9)), slot: 531_155_860n, memo: null };
      const reader: SvmReader = {
        ...node(531_155_986n),
        transaction: async () => Promise.reject(new Error("rate limited")),
        signatures: async (a, p) => [newer, ...(await node(531_155_986n).signatures(a, p))],
        account: async () => ({ slot: 531_155_986n, value: null }),
      };
      const own = await of(wire);
      const held = positionOf(await svmStatus(own, reader, query));
      expect(held).toMatchObject({ head: newer.signature, for: forOf(own) });
      expect(await svmStatus(await of(hPrime), reader, { ...query, search: held })).toEqual(UNPARSEABLE);
      // The control: the same position, given for its own sale, is read.
      expect(await svmStatus(own, node(531_155_986n), { ...query, search: held })).not.toEqual(UNPARSEABLE);
    },
  );

  it("P2: the position the read gave at head 531,155,900, its walk.read edited to 151 while the window is open, is refused, never failed", async () => {
    const ref = await refOf(hPrime);
    const first = await svmStatus(ref, node(531_155_900n), query);
    const p = positionOf(first);
    expect(p.walk?.read).toBeTypeOf("number");
    const edited = { ...p, walk: { ...p.walk!, read: 151 } };
    expect(last(await walked(ref, node(531_155_900n), query, edited))).toEqual(UNPARSEABLE);
  });

  it("P8: a position forged with a top at block 531,155,986 and a base 151 blocks below it, the payment landed, is refused, never failed", async () => {
    const ref = await refOf(wire);
    const forged = { top: { slot: "531155986", blockhash: recorded(531_155_986n).blockhash }, base: { slot: "531155835", above: 151 } };
    expect(await svmStatus(ref, leaving(node(531_155_986n)), { ...query, search: forged as never })).toEqual(UNPARSEABLE);
  });

  it("a position the read gave, given with a reference that states another position at issue, or none, is refused, so the range between the two is never skipped", async () => {
    const ref = await refOf(hPrime);
    const p = positionOf(await svmStatus(ref, node(531_155_900n), query));
    expect(await svmStatus(await refOf(hPrime, POSITION + 5n), node(531_155_900n), { ...query, search: p })).toEqual(UNPARSEABLE);
    expect(await svmStatus(await refOf(hPrime, null), node(531_155_900n), { ...query, search: p })).toEqual(UNPARSEABLE);
    // The same slot under another hash is another stated position: `for` binds the hash too.
    const otherHash = { ...ref, position: { number: POSITION, hash: recordedAt(POSITION + 6n).hash } };
    expect(await svmStatus(otherHash, node(531_155_900n), { ...query, search: p })).toEqual(UNPARSEABLE);
  });

  it("each member of each position the read gave, in the first descent, below the first block above the position, and in a later pass, edited alone, is refused, never failed", async () => {
    const hRef = await refOf(hPrime);
    const positions: { ref: SvmRef; reader: SvmReader; query: Query; position: SvmCursor }[] = [];
    const keep = (ref: SvmRef, reader: SvmReader, q: Query, answers: SvmStatus[]) => {
      for (const a of answers) if (a.state === "pending" && a.search !== undefined) positions.push({ ref, reader, query: q, position: a.search as SvmCursor });
    };
    // The first descent in progress, at head 531,155,900.
    keep(hRef, node(531_155_900n), query, [await svmStatus(hRef, node(531_155_900n), query)]);
    // Below the first block above the position 531,155,985, looking for the blockhash's own block: walk.below.
    const belowRef = await refOf(hPrime, 531_155_985n);
    keep(belowRef, node(531_155_992n), query, await walked(belowRef, node(531_155_992n), query));
    // A later pass: the pass read whole at head 531,155,940, then a pass from head 531,155,986 down to it.
    const whole = last(await walked(hRef, node(531_155_940n)));
    const later = await svmStatus(hRef, node(531_155_986n), { ...query, search: positionOf(whole) });
    keep(hRef, node(531_155_986n), query, [whole, later]);
    // The end fixed, the window read at 531,155,986, while the confirmed head, 531,155,987, is not yet final.
    const lagging: SvmReader = { ...node(531_155_986n), slot: async (c) => (c === "finalized" ? 531_155_986n : 531_155_987n) };
    keep(hRef, lagging, query, [last(await walked(hRef, lagging))]);

    const edited = new Set<string>();
    for (const { ref, reader, query: q, position } of positions) {
      for (const path of leaves(position)) {
        const answer = await svmStatus(ref, reader, { ...q, search: edit(position, path) });
        expect(answer, `${path.join(".")} edited`).toEqual(UNPARSEABLE);
        edited.add(path.filter((k) => typeof k === "string").join("."));
      }
    }
    for (const member of [
      "for",
      "check",
      "anchor.slot",
      "anchor.blockhash",
      "anchor.parent",
      "top.slot",
      "top.blockhash",
      "base.slot",
      "base.above",
      "began",
      "reached",
      "end",
      "walk.until",
      "walk.from.slot",
      "walk.from.blockhash",
      "walk.next.slot",
      "walk.next.blockhash",
      "walk.read",
      "walk.below",
    ]) {
      expect([...edited], `${member} is edited in some position`).toContain(member);
    }
  });

  it("a position of the walk given with a reference that holds a durable nonce, under which the read makes no walk, is refused, though it is bound to that reference", async () => {
    const ref = await refOf(hPrime);
    const whole = positionOf(last(await walked(ref, node(531_155_940n))));
    const { blockhash: _blockhash, ...rest } = ref;
    const nonceRef: SvmRef = { ...rest, nonce: { account: F.buyer, value: recorded(531_155_835n).blockhash } };
    const rebound: SvmCursor = { ...whole, for: forOf(nonceRef) };
    const reader: SvmReader = { ...node(531_155_940n), account: async () => ({ slot: 531_155_940n, value: null }) };
    expect(await svmStatus(nonceRef, reader, { ...query, search: { ...rebound, check: checkOf(rebound) } })).toEqual(UNPARSEABLE);
    // The control: the same read with no position given.
    expect(await svmStatus(nonceRef, reader, query)).toMatchObject({ state: "pending" });
  });

  it.each(["began", "reached", "end"] as const)("a position whose %s is no slot, its check its own, is refused", async (member) => {
    const ref = await refOf(hPrime);
    const whole = positionOf(last(await walked(ref, node(531_155_940n))));
    for (const value of ["x", "-1", "01", "0x10", 5]) {
      const edited = { ...whole, [member]: value } as unknown as SvmCursor;
      expect(await svmStatus(ref, node(531_155_940n), { ...query, search: { ...edited, check: checkOf(edited) } }), String(value)).toEqual(UNPARSEABLE);
    }
  });

  it("a position whose check is written again over an anchor that does not lie above the position, or a top below its anchor, is refused", async () => {
    const ref = await refOf(hPrime);
    const whole = positionOf(last(await walked(ref, node(531_155_940n))));
    expect(whole.anchor).toEqual({ slot: "531155835", blockhash: recorded(531_155_835n).blockhash, parent: "531155834" });
    expect(whole.for).toBe(forOf(ref));
    const resealed = (c: SvmCursor): SvmCursor => ({ ...c, check: checkOf(c) });
    // The control: the position written again as it is, read as given.
    expect(await svmStatus(ref, node(531_155_940n), { ...query, search: resealed(whole) })).toMatchObject({ state: "pending" });
    const anchorAt = (slot: bigint, parent: bigint) => resealed({ ...whole, anchor: { ...whole.anchor!, slot: slot.toString(), parent: parent.toString() } });
    // Its parent above the position, and the block itself at the position.
    expect(await svmStatus(ref, node(531_155_940n), { ...query, search: anchorAt(531_155_836n, 531_155_835n) })).toEqual(UNPARSEABLE);
    expect(await svmStatus(ref, node(531_155_940n), { ...query, search: anchorAt(POSITION, 531_155_833n) })).toEqual(UNPARSEABLE);
    // Its parent below the position, which the anchor must name as its parent, since the walk holds the position to it.
    expect(await svmStatus(ref, node(531_155_940n), { ...query, search: anchorAt(531_155_835n, 531_155_833n) })).toEqual(UNPARSEABLE);
    const lowTop = resealed({ ...whole, anchor: { ...whole.anchor!, slot: "531155941" } });
    expect(await svmStatus(ref, node(531_155_940n), { ...query, search: lowTop })).toEqual(UNPARSEABLE);
  });
});
