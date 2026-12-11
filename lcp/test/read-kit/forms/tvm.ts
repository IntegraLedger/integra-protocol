// The form of x402/exact/tvm: each case of read-status.json arranged as a TON ledger (tvm-ledger.ts, a constructed
// fixture) and read through the pairing's own `status`. A transaction of the case is a transaction of the payer's W5
// wallet named as the case names it: the payer's own act is the presented request, found by its body hash, or another
// request of the wallet's key, at the signed sequence number where it consumed the value and at another where it did
// not; one signed by the payee or another account is an installed extension's actions from that account; an act of
// another kind sends a plain comment carrying H. A case whose transactions are all the payee's is read for a wallet
// that is the option's payee. The value is the W5 wallet's sequence number, read from its state, which the read counts
// unconsumed only on the index's word, so no case answers `instrument-live` (profile rule 9); a case with no value
// is read for a wallet that is not W5, which gets no expiry read and makes no search beyond the request's body hash,
// except where the case names a transaction or an item only the search meets, or holds its search at a position, which
// a W5 wallet whose number has moved with no consumer found is read for (the answer is the same: a value consumed with
// no consumer found decides nothing a case without a value would not). A transaction another account signed that
// consumed the value cannot arise, since only a run of a request the wallet's key signed consumes it (profile rule 9),
// and the cases that give one are stated, those answering `before-position` by their reason. A case whose facts give no
// position runs with a reference that states none, and one whose position is above the final head the reader serves
// runs through an index whose stated last block is the one before it (read-status rule 28); every other case is read
// from the position at issue its reference states, the case's, or block 1, with the root hash the index serves that
// block under, or, where the case gives the position under another hash, with another. A search held at a position is a
// list that ends, after a transaction it read, at a transaction the index gives without the account's states, which
// shows it does not hold them (`history-gap`), so that the search moved on and holds there (profile rule 6, *The search
// position*); and an item it could not decode that gives no position is the request itself, found by its body alone,
// whose delivery the read cannot decode. A W5 wallet's list holds a transaction that runs nothing where the case gives
// none before the one that holds it, so that a search read to its end has a transaction to give as the position it
// reached. Marks: `included` and `safe` are `confirmed`, `final` is `finalized`, and each comes back as the case's own;
// positions are masterchain block sequence numbers, and a search position, a `TvmSearch`, comes back as the case's
// number of the transaction it reads next, or, read to its end, as the case's own position where it gives one. A wallet
// that is not W5 makes no search beyond the request's body hash, and gives no position.
import { exactTvm, type TvmRef, type TvmStatus } from "../../../src/tvm.js";
import { isObject } from "../../../src/fields.js";
import type { Act } from "../../../src/internal/read.js";
import { ELSEWHERE, MASTERS, OTHER_ROOT_HASH, ROOT_HASH, STRANGER, TVM_REF, ledgerReader, type LedgerSpec, type LedgerTx } from "../../tvm-ledger.js";
import type { Arranged, CaseAnswer, CaseMark, CaseSeen, DeclaredForm, Inapplicable, ReadCase } from "../form.js";
import { ACTS, answering, opening, READ_STATUS } from "../harness.js";

const VU = TVM_REF.validUntil;
const STATED =
  "x402-exact-tvm.md, rule 9, declared inapplicable to the read kit: while the expiry read proves no absence (rule 6, " +
  "*Not yet shown, and what the search proves*; read-status.md rules 25 and 28), each case at coverage `full` whose " +
  "answer is `instrument-unused`, `instrument-consumed`, `transaction-failed` or `before-position`, which this read " +
  "answers `pending`, `absence-unproven`";
/** The failed answers whose search rests on the expiry read, at coverage full: the cases it proves no absence for. */
const UNPROVEN = new Set(["instrument-unused", "instrument-consumed", "transaction-failed", "before-position"]);
const OWN_RUN =
  "x402-exact-tvm.md, rule 9, declared inapplicable to the read kit: *a transaction that consumed the value at or " +
  "before the position given, the search for H* (its two cases), whose transaction another account signed, since only " +
  "a run of a request the wallet's key signed consumes the sequence number, and an installed extension's actions, the " +
  "transactions another account sends the wallet, consume none (rule 6, *The expiry read*)";
const COUNTED =
  "x402-exact-tvm.md, rule 9, declared inapplicable to the read kit: each case whose answer is `instrument-live`, the " +
  "number being read unconsumed only on the index's word (rule 6, *The expiry read*; read-status.md rules 22 and 25), " +
  "which this read answers `pending`, `absence-unproven` where its search is read whole, and `pending`, " +
  "`search-incomplete` where it is not or an item it could not decode stands";
const DECLARED: readonly Inapplicable[] = [
  ...READ_STATUS.cases.flatMap((c): Inapplicable[] => {
    if (c.coverage !== "full") return [];
    const acts = ACTS.filter((a) => c.expect[a].state === "failed" && "reason" in c.expect[a] && UNPROVEN.has(c.expect[a].reason));
    return acts.length === 0 ? [] : [{ case: c.case, acts, stated: STATED }];
  }),
  ...answering("instrument-live", COUNTED),
  ...opening("a transaction that consumed the value at or before the position given, the search for H", OWN_RUN),
];

const tonMark = (m: CaseMark): "confirmed" | "finalized" => (m === "final" ? "finalized" : "confirmed");

/** Whether only the W5 wallet's list, the expiry read, meets the case's transaction. */
const listedOnly = (s: CaseSeen, payeeOnly: boolean): boolean =>
  (s.party !== "payer" && !payeeOnly) ||
  s.kind === "other" ||
  (s.result === "succeeded" && !s.consumed) ||
  s.presented === "no" ||
  s.presented === "unshown";

function txOf(s: CaseSeen, payeeOnly: boolean, payee: string): LedgerTx {
  const moved = s.moved?.[0];
  const base = {
    hash: s.transaction,
    mc: s.position === undefined ? null : BigInt(s.position),
    finality: s.mark === "final" ? (2 as const) : (1 as const),
    master: moved?.asset === "B" ? MASTERS.B : MASTERS.A,
    amount: moved?.amount ?? "1",
    delivery: s.result === "failed" ? ("bounced" as const) : s.account === "payee" ? ("payee" as const) : ("elsewhere" as const),
    ...(s.kind === "other" ? { sends: "comment" as const } : {}),
    ...(s.moved !== undefined && s.moved.length > 1 ? { transfers: s.moved.map((m, k) => ({ place: Number(m.place ?? k), amount: m.amount })) } : {}),
  };
  if (s.party === "other" || (s.party === "payee" && !payeeOnly)) {
    return { ...base, form: "extension", source: s.party === "payee" ? payee : STRANGER };
  }
  if (s.result === "failed" && !s.consumed) return { ...base, form: "aborted" };
  if (s.kind === "other") return { ...base, form: "run", seqno: s.consumed ? TVM_REF.seqno : 9 };
  // Another request at the signed number, whose signed part is not the presented one's, or holds an exotic cell.
  if (s.presented === "no" || s.presented === "unshown") return { ...base, form: "run", seqno: TVM_REF.seqno, exotic: s.presented === "unshown" };
  return s.consumed ? { ...base, form: "request" } : { ...base, form: "run", seqno: 9 };
}

function arrange(c: ReadCase, act: Act): Arranged | { inapplicable: string } {
  const declared = DECLARED.find((d) => d.case === c.case && (d.acts ?? ACTS).includes(act));
  if (declared !== undefined) return { inapplicable: declared.stated };
  const f = c.facts;
  const payeeOnly = f.seen.length > 0 && f.seen.every((s) => s.party === "payee");
  const ref: TvmRef = payeeOnly ? { ...TVM_REF, payee: TVM_REF.wallet } : TVM_REF;
  const undecoded = f.undecoded ?? [];
  const heldAt = f.search.whole ? undefined : f.search.at;
  const w5 = f.value !== undefined || undecoded.length > 0 || heldAt !== undefined || f.seen.some((s) => listedOnly(s, payeeOnly));
  const txs: LedgerTx[] = [
    ...f.seen.map((s) => txOf(s, payeeOnly, ref.payee)),
    ...undecoded.map((u): LedgerTx =>
      u.at === undefined
        ? { hash: u.transaction, form: "request", delivery: "garbled", unlisted: true }
        : // The list is read newest first: an item at an earlier position of the case is a newer transaction.
          { hash: u.transaction, form: "undecodable", mc: 1000n - BigInt(u.at) },
    ),
  ];
  const v = f.value;
  // A value unconsumed at the final mark and consumed at the latest head: the number moved by a transaction above the
  // stated block, which the search has not found to be a run.
  const movedAbove = v !== undefined && !v.consumed && v.head?.consumed === true;
  if (movedAbove) txs.push({ hash: "above", form: "incoming", mc: 60n });
  txs.sort((a, b) => Number((b.mc ?? 1000n) - (a.mc ?? 1000n)));
  // A W5 wallet's list with no transaction of the case: one that runs nothing, at the stated block, so that the search
  // has a transaction to give as the position it reached, and moves on before any transaction that holds it.
  if (w5 && txs.every((t) => t.unlisted === true)) txs.push({ hash: "lead", form: "incoming", mc: BigInt(heldAt ?? 50) });
  // A search held at a position: the list ends at a transaction the index gives without its states.
  if (heldAt !== undefined) txs.push({ hash: "hold", form: "incoming", mc: BigInt(heldAt), unlinked: true });
  /** The case's number of the transaction a search position reads next; an item the search could not decode is none. */
  const numbers = new Map<string, number>(heldAt === undefined ? [] : [["hold", heldAt]]);
  /** The items the case's search could not decode, which a search position carries, in the order the read meets them. */
  const carried = JSON.stringify(undecoded.map((u) => u.transaction));
  const lapsed = v?.lapsed ?? false;
  const final = v === undefined || v.mark === "final";
  const head = lapsed ? VU + 100 : VU - 100;
  const whole = f.search.whole;
  const statedUtime = lapsed ? (final ? head : VU) : w5 || whole ? head : head - 1;
  // A case whose facts give no position runs with a reference that states none (read-status rule 28); every other is
  // read from the position at issue its reference states, the case's, or block 1, below every transaction of the cases.
  const after = f.start === "none" ? undefined : (c.position ?? 1);
  const spec: LedgerSpec = {
    ref,
    head:
      f.unreadable === "transport" ? "reject" : f.unreadable === "unparseable" ? "malformed" : f.unreadable === "too-large" ? "too-large" : head,
    ...(f.unreadable === "chain-mismatch" ? { network: "tvm:-3" } : {}),
    indexed: {
      first: f.history ? 1n : after !== undefined ? BigInt(after) + 1n : 2n,
      // A position above the final head the reader serves: the index's stated last block the one before it.
      last: f.start === "above-head" ? BigInt(after!) - 1n : whole ? 50n : BigInt(f.search.at ?? 50),
      utime: statedUtime,
    },
    ...(f.start === "mismatch" ? { rootHash: OTHER_ROOT_HASH } : {}),
    wallet: w5
      ? { status: "active", code: "w5", seqno: v !== undefined && v.head === undefined && !v.consumed ? null : v === undefined || v.consumed || movedAbove ? TVM_REF.seqno + 1 : TVM_REF.seqno }
      : { status: "active", code: "other", seqno: 0 },
    txs,
  };
  const marks = new Map(f.seen.map((s) => [s.transaction, s.mark]));
  const back = (m: string, tx?: string): CaseMark => (m === "finalized" ? "final" : (tx !== undefined ? marks.get(tx) : undefined) ?? "safe");
  const named = (to: string): string => (to === ELSEWHERE ? "elsewhere" : "payee");
  const asset = (a: string): string => (a === MASTERS.B ? "B" : "A");
  const placeOf = (p: unknown): number => Number(String(p).slice(String(p).indexOf(":t") + 2));
  const movedBack = (m: readonly { asset: string; amount: string; to: string; transaction?: string; place?: unknown }[]) =>
    m.map((x) => ({
      asset: asset(x.asset),
      amount: x.amount,
      to: named(x.to),
      ...(x.transaction === undefined ? {} : { transaction: x.transaction }),
      ...(x.place === undefined ? {} : { place: placeOf(x.place) }),
    }));
  return {
    ...(w5 ? {} : { searched: false as const }),
    run: async () => {
      const query = {
        act,
        finality: tonMark(c.query.finality),
        ...(c.query.others === undefined ? {} : { others: c.query.others }),
      };
      const issued: TvmRef = after === undefined ? ref : { ...ref, position: { number: BigInt(after), hash: ROOT_HASH } };
      const a = (await exactTvm.status(issued, ledgerReader(spec), query as never)) as TvmStatus & Record<string, unknown>;
      const { signer: _s, ...rest } = a as Record<string, unknown>;
      const out: Record<string, unknown> = { ...rest };
      if (typeof a["finality"] === "string") out["finality"] = back(a["finality"], a["transaction"] as string | undefined);
      if (typeof a["position"] === "bigint") out["position"] = Number(a["position"]);
      if (isObject(a["search"])) {
        const at = a["search"] as { next?: { hash: string }; undecoded?: readonly string[] };
        const same = JSON.stringify(at.undecoded ?? []) === carried;
        // Held, the transaction it reads next; read to its end, the case's own position where the case's search is whole.
        const back = at.next !== undefined ? numbers.get(at.next.hash) : f.search.whole ? f.search.at : undefined;
        out["search"] = (same ? back : undefined) ?? a["search"];
      }
      if (Array.isArray(a["undecoded"])) out["undecoded"] = a["undecoded"];
      if (Array.isArray(a["moved"])) out["moved"] = movedBack(a["moved"] as never);
      out["foreign"] = a.foreign.map((x) => ({
        transaction: x.transaction,
        reason: x.reason,
        ...(x.position === undefined ? {} : { position: Number(x.position) }),
        ...(x.moved === undefined ? {} : { moved: movedBack(x.moved) }),
      }));
      return out as unknown as CaseAnswer;
    },
  };
}

export const forms: readonly DeclaredForm[] = [
  // A search read to its end answers the position it reached, the wallet's last transaction (profile rule 6, *The
  // search position*); and the read holds the position at issue to the ledger by its masterchain block's root hash
  // (profile rule 6, *The expiry read*).
  { form: { subject: "x402/exact/tvm", arrange, reached: true, ties: true }, inapplicable: DECLARED },
];
