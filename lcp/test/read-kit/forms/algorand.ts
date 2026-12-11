// The read kit's form for x402/exact/algorand: each case of read-status.json made on a ledger and run through the
// pairing's own read. A case whose search, read whole, proves absence runs through the walk of algod's blocks, which
// the read makes where the reference states a position, as the option it was built from states it: the form writes
// into the reference the case's position, or a round below every transaction where the case gives none, and writes each
// transaction the case names into the block of its round, each block's `txn` its payset's Merkle root; algod's head is
// the one the case gives (`through`), where it gives one, which a failed answer states, and, where the case's position
// is above the head the reader serves, that head below it. A case whose search, read whole, proves no absence runs
// through the Indexer's listing, which the read makes where the reference states no position, with a reference that
// states none, whatever position the case gives. The claimed transaction id is the one the case's
// value consumed, where it lands; otherwise it is absent. Positions are rounds above a base; the search's positions are
// the cursors the ledger gives, each mapped to the case's number whatever items it carries that the search could not
// decode.
import { sha512_256 } from "@noble/hashes/sha2.js";
import { base32 } from "@scure/base";
import { encodeAddress } from "algosdk";
import { avmStatus, type AvmCursor, type AvmIndexed, type AvmPage, type AvmReader, type AvmRef } from "../../../src/avm.js";
import { toLcpString, type AtrHash } from "../../../src/core.js";
import type { Act, Moved } from "../../../src/internal/read.js";
import { testnetBlock, txidOf, type Msgpack } from "../../avm-blocks.js";
import type { CaseAnswer, CaseSeen, DeclaredForm, Inapplicable, ReadCase } from "../form.js";
import { ACTS, answering, giving, READ_STATUS } from "../harness.js";

const NETWORK = "algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe" as const;
const H = "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" as AtrHash;
const CARRIER = new TextEncoder().encode(toLcpString(H));
const OTHER_NOTE = new TextEncoder().encode("another note");
const keyOf = (label: string) => sha512_256(new TextEncoder().encode(label));
const account = (label: string) => encodeAddress(keyOf(label));
const PAYER = account("read kit payer");
const PAYEE = account("read kit payee");
const STRANGER = account("read kit another signer");
const ELSEWHERE = [account("read kit another receiver 1"), account("read kit another receiver 2")];
const NO_ACCOUNT = encodeAddress(new Uint8Array(32));
const txid = (name: string) => base32.encode(sha512_256(new TextEncoder().encode(`read kit ${name}`))).replace(/=+$/, "");
const CLAIMED_ABSENT = txid("the claimed id, absent");
const BASE = 1000n;
/** The hash of the block at the position, and one of another block, which the block after the position names where the case gives its position under another hash. */
const POSITION = sha512_256(new TextEncoder().encode("read kit position"));
const ANOTHER = sha512_256(new TextEncoder().encode("read kit another block at the position"));
const POSITION_HASH = base32.encode(POSITION).replace(/=+$/, "");

// --- The cases this read cannot meet, as the profile's rule 18 states them: by a reason, every case whose answer on the
// act carries it; by the opening words of a case's text, every case that opens so; and by the fact its facts give.
// Each case and act is stated once, under the first statement that takes it.
const RULE = "x402-exact-algorand-note.md, rule 18, cases this read cannot meet";
const ONE_ROUND = "since the read's one round is the final mark and the latest head";
const NO_FAILED = "since no failed transaction is included";
const BY_TXID =
  "since the walk computes every entry's transaction id, so that the id is read consumed only in the entry that " +
  "consumed it, which the read names, or names as an entry it cannot read; and a walk read whole reads the id at the " +
  "head it reached";
const PLACED = "since every transaction is in a round";
const HOLDS =
  "since the read holds the single-use value, the transaction id within its validity rounds, by the lookup and the " +
  "search (rule 11)";
const WALKED =
  "since where the option states a position the search is the walk of algod's blocks, which proves absence (rule " +
  "16), and the Indexer's listing is the search only where it states none";
/**
 * The cases the read answers otherwise by a rule of its own (read-status.md rule 28): it counts the transaction id
 * unconsumed only by its walk, so where the walk is not read whole, or an item it could not decode stands, it answers
 * `pending`, `search-incomplete` (read-status rule 22).
 */
const COUNTED =
  "x402-exact-algorand-note.md, rules 14 and 18: the read counts the transaction id unconsumed only by its walk, so " +
  "where the walk is not read whole, or an entry it could not read stands, a case answering `instrument-live` is " +
  "answered `pending`, `search-incomplete` (read-status rule 22)";

/** Every case whose expected answer on an act carries `reason`, on those acts. */
const byReason = (reason: string, why: string): Inapplicable[] =>
  READ_STATUS.cases.flatMap((c) => {
    const acts = ACTS.filter((a) => "reason" in c.expect[a] && c.expect[a].reason === reason);
    return acts.length === 0 ? [] : [{ case: c.case, acts, stated: `${RULE}: \`${reason}\`, ${why}` }];
  });
/** Every case whose text opens with `words`, on both acts; words that open no case throw. */
const byWords = (words: string, why: string): Inapplicable[] => {
  const found = READ_STATUS.cases.filter((c) => c.case.startsWith(words));
  if (found.length === 0) throw new Error(`no case of read-status.json opens with "${words}"`);
  return found.map((c) => ({ case: c.case, stated: `${RULE}: *${words}*, ${why}` }));
};

/** The statements, the first that takes a case and act holding it. */
function once(statements: readonly Inapplicable[]): Inapplicable[] {
  const seen = new Set<string>();
  const out: Inapplicable[] = [];
  for (const d of statements) {
    const acts = (d.acts ?? ACTS).filter((a) => !seen.has(`${d.case}\u0000${a}`));
    for (const a of acts) seen.add(`${d.case}\u0000${a}`);
    if (acts.length > 0) out.push(acts.length === ACTS.length ? { case: d.case, stated: d.stated } : { ...d, acts });
  }
  return out;
}

const inapplicable: Inapplicable[] = once([
  ...byReason("below-mark", "since the read reads confirmed rounds alone"),
  ...byReason(
    "not-found",
    "since the read holds the single-use value, the transaction id within its validity rounds, and answers its absence " +
      "`failed`, `pending` or `unreadable`, `history-gap`, never `not-found`",
  ),
  ...byReason("transaction-failed", "since Algorand includes no failed transaction"),
  ...byWords("an act read at the finality asked for, below the final mark", ONE_ROUND),
  ...byWords("a value unconsumed at the final mark and consumed at the latest head", ONE_ROUND),
  ...byWords("a value whose validity passed, unconsumed at the final mark and consumed at the latest head", ONE_ROUND),
  ...byWords("transactions carrying H with a failed result", NO_FAILED),
  ...byWords("a failed result that left the value unconsumed", NO_FAILED),
  ...byWords("a failed result that consumed the value", NO_FAILED),
  ...byWords("the payer's own transaction with a failed result", NO_FAILED),
  ...byWords("a read with no means to read the single-use value", HOLDS),
  ...byWords("a value read consumed whose transaction the search has not found", BY_TXID),
  ...byWords("a read that did not read the value at the latest head", BY_TXID),
  ...byWords("an act the read cannot place against the position given", PLACED),
  ...byWords("a transaction that consumed the value at or before the position given, the search for H read whole through a listing", WALKED),
  ...byWords("an item the search could not decode that gives no position", PLACED),
  ...answering("instrument-live", COUNTED),
]);
const declared = (c: ReadCase, act: Act): Inapplicable | undefined =>
  inapplicable.find((d) => d.case === c.case && (d.acts === undefined || d.acts.includes(act)));
/** The cases whose search, read whole, proves no absence: the read makes such a search where no position is given. */
const LISTING = new Set(giving("a search read whole that proves no absence", "the Indexer's listing").map((d) => d.case));

/** A case's names, assets, accounts and rounds on this ledger, and the maps back. */
function namesOf(c: ReadCase) {
  const f = c.facts;
  const toName = new Map<string, string>();
  const assets = new Map<string, bigint>();
  const tos = new Map<string, string>([["payee", PAYEE]]);
  for (const m of f.seen.flatMap((s) => s.moved ?? [])) {
    if (!assets.has(m.asset)) assets.set(m.asset, 1001n + BigInt(assets.size));
    if (!tos.has(m.to)) tos.set(m.to, ELSEWHERE[tos.size - 1]!);
  }
  // Each transfer's place in the case's spelling, by the member it is read from: the first `arcv`, the second `aclose`.
  const places = new Map<string, number | string>();
  const assetName = new Map([...assets].map(([n, i]) => [i.toString(), n]));
  const toNameOf = new Map([...tos].map(([n, a]) => [a, n]));
  const nameOf = (t: string) => toName.get(t) ?? t;
  const movedBack = (ms: readonly Moved[]) =>
    ms.map((m) => ({
      asset: assetName.get(m.asset) ?? m.asset,
      amount: m.amount,
      to: toNameOf.get(m.to) ?? m.to,
      ...(m.transaction === undefined ? {} : { transaction: nameOf(m.transaction) }),
      ...(m.place === undefined ? {} : { place: places.get(`${m.transaction}\u0000${m.place}`) ?? m.place }),
    }));
  const cursors = new Map<string, number>();
  /** An answer put back in the case's terms, its search position mapped by `cursorKey`. */
  const back = (a: Record<string, unknown>, cursorKey: (c: AvmCursor) => string): CaseAnswer => {
    const out: Record<string, unknown> = { ...a };
    if (typeof a["transaction"] === "string") out["transaction"] = nameOf(a["transaction"]);
    if (typeof a["position"] === "bigint") out["position"] = Number(a["position"] - BASE);
    if (typeof a["through"] === "bigint") out["through"] = Number(a["through"] - BASE);
    if (Array.isArray(a["moved"])) out["moved"] = movedBack(a["moved"] as Moved[]);
    if (a["search"] !== undefined) out["search"] = cursors.get(cursorKey(a["search"] as AvmCursor)) ?? a["search"];
    if (Array.isArray(a["undecoded"])) out["undecoded"] = (a["undecoded"] as string[]).map(nameOf);
    out["foreign"] = (a["foreign"] as Record<string, unknown>[])
      .map((i) => back({ ...i, foreign: [] }, cursorKey))
      .map(({ foreign: _, ...i }) => i);
    return out as unknown as CaseAnswer;
  };
  return { toName, assets, tos, places, cursors, back };
}

/** The reference and query of a case, the claimed id given. */
function refOf(claimed: string, firstValid: bigint, lastValid: bigint): AvmRef {
  return {
    network: NETWORK,
    txid: claimed,
    firstValid: firstValid.toString(),
    lastValid: lastValid.toString(),
    h: H,
    sender: PAYER,
    signer: PAYER,
    payee: PAYEE,
  };
}

/** The reader's failure the case's facts name, where they name one. */
/**
 * Where the case's read established nothing, by the reason it gives: the walk's first read, algod's status, rejected,
 * or answered out of the reader's form. The Indexer's lookup that precedes it decides nothing there, failed or not:
 * where the reference states a position, a lookup that fails is unread and the walk decides alone.
 */
function failing(c: ReadCase): (() => Promise<bigint>) | undefined {
  switch (c.facts.unreadable) {
    case "transport":
      return async () => {
        throw new Error("transport");
      };
    case "too-large":
      return async () => {
        throw Object.assign(new Error("too large"), { name: "ReaderError", kind: "too-large" });
      };
    case "unparseable":
      return async () => "not a round" as never;
    default:
      return undefined;
  }
}
const readerNetwork = (c: ReadCase) => (c.facts.unreadable === "chain-mismatch" ? "algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73k" : NETWORK);

/** The case's transaction, as the Indexer reports it, with the id it was given. */
function indexedOf(s: CaseSeen, id: string, n: ReturnType<typeof namesOf>): AvmIndexed {
  const m = s.moved?.[0];
  const receiver = s.account === "payee" ? PAYEE : s.account === "none" ? NO_ACCOUNT : m !== undefined ? n.tos.get(m.to)! : ELSEWHERE[0]!;
  return {
    id,
    confirmedRound: BASE + BigInt(s.position!),
    type: s.kind === "same" ? "axfer" : "pay",
    sender: s.party === "other" ? STRANGER : PAYER,
    authAddr: s.party === "payee" ? PAYEE : null,
    signature: "sig",
    note: s.carries ? CARRIER : OTHER_NOTE,
    transfer:
      s.kind === "same"
        ? {
            assetId: m === undefined ? 1001n : n.assets.get(m.asset)!,
            receiver,
            amount: m === undefined ? 1n : BigInt(m.amount),
            // A second transfer of the case is the close of the holding to its account.
            closeTo: s.moved?.[1] === undefined ? null : n.tos.get(s.moved[1].to)!,
            closeAmount: s.moved?.[1] === undefined ? 0n : BigInt(s.moved[1].amount),
            assetSender: null,
          }
        : null,
    inner: [],
  };
}

/** The payset entry of an Indexer transaction, as a block holds it, its lease `lx` the label's hash so each id differs. */
function entryOf(t: AvmIndexed, label: string): { readonly [key: string]: Msgpack | undefined } {
  const key = (address: string) => Uint8Array.from(Buffer.from(base32.decode(address + "======").slice(0, 32)));
  const nonZero = (address: string | null) => (address === null || address === NO_ACCOUNT ? undefined : key(address));
  const tr = t.transfer;
  const txn = {
    type: t.type,
    snd: key(t.sender),
    lx: keyOf(label),
    note: t.note.length === 0 ? undefined : t.note,
    ...(tr === null
      ? { rcv: key(ELSEWHERE[0]!), amt: 1n }
      : { xaid: tr.assetId, aamt: tr.amount === 0n ? undefined : tr.amount, arcv: nonZero(tr.receiver), aclose: nonZero(tr.closeTo) }),
  };
  return {
    txn,
    sig: new Uint8Array(64).fill(1),
    ...(t.authAddr === null ? {} : { sgnr: key(t.authAddr) }),
    ...(tr !== null && tr.closeAmount > 0n ? { aca: tr.closeAmount } : {}),
  };
}

/**
 * A case whose search, read whole, proves absence, on algod's blocks, its reference stating the case's position, or the
 * base: the first valid round one past the base, the last valid round past the head unless the case's value lapsed,
 * and the head past every round the case names. The claimed id is the transaction that consumed the value, where the case reads
 * it consumed, or where it names no other transaction beside it and is the payment presented; the Indexer's lookup
 * finds it, and its block holds it. Every other transaction the case names is an entry of its round's block; each item
 * the case's search could not decode is an entry the walk cannot read (its `snd` 31 bytes), in the round it gives; and
 * where the case's search is not read whole, algod holds no block past the last round the case names. The block after
 * the position names the position's hash as its parent's, or another, where the case gives the position under another.
 */
function arrangeWalk(c: ReadCase, act: Act): { run: () => Promise<CaseAnswer> } {
  const f = c.facts;
  const n = namesOf(c);
  const entries = new Map<bigint, { readonly [key: string]: Msgpack | undefined }[]>();
  const put = (round: bigint, entry: { readonly [key: string]: Msgpack | undefined }) => entries.set(round, [...(entries.get(round) ?? []), entry]);
  const named = (name: string, entry: { readonly [key: string]: Msgpack | undefined }) => {
    const id = txidOf(entry["txn"] as { readonly [key: string]: Msgpack | undefined });
    n.toName.set(id, name);
    return id;
  };

  const consumer = f.seen.find((s) => s.consumed && s.result === "succeeded");
  const others = f.seen.filter((s) => s !== consumer && s.carries);
  const lands = consumer !== undefined && (f.value?.consumed === true || (others.length === 0 && consumer.presented !== "no"));
  const after = BASE + BigInt(c.position ?? 0);
  const rounds = [...f.seen.map((s) => s.position!), ...(f.undecoded ?? []).map((u) => u.at ?? 1), 1];
  const named_ = BASE + BigInt(Math.max(...rounds));
  // The head the case gives (`through`), where it gives one: the latest round algod holds, or, where the case's position
  // is above the head the reader serves, the head below it.
  const given = f.through === undefined ? undefined : BASE + BigInt(f.through);
  // The last round algod holds: past every round the case names, past the position, and at least the head the case gives.
  const past = named_ > after ? named_ : after + 1n;
  const last = given !== undefined && given > past ? given : past;
  const head = f.start === "above-head" ? given! : f.search.whole ? last : last + 1n;
  const needsSearch = f.seen.some((s) => !(lands && s === consumer)) || !f.search.whole || (f.undecoded ?? []).length > 0;
  const lapsed = f.value !== undefined ? f.value.lapsed : !lands && needsSearch;

  let found: AvmIndexed | null = null;
  for (const [i, s] of f.seen.entries()) {
    const t = indexedOf(s, "", n);
    const entry = entryOf(t, `${s.transaction} ${i}`);
    const id = named(s.transaction, entry);
    s.moved?.forEach((m, k) => m.place !== undefined && n.places.set(`${id}\u0000${k === 0 ? "arcv" : "aclose"}`, m.place));
    put(t.confirmedRound, entry);
    if (lands && s === consumer) found = { ...t, id };
  }
  for (const u of f.undecoded ?? []) {
    const entry = { txn: { type: "axfer", snd: new Uint8Array(31), lx: keyOf(u.transaction) }, sig: new Uint8Array(64).fill(1) };
    put(BASE + BigInt(u.at ?? 1), entry);
    named(u.transaction, entry);
  }
  const claimed = found === null ? CLAIMED_ABSENT : (found as AvmIndexed).id;
  const firstValid = BASE + 1n;
  const lastValid = lapsed ? after + 1n : head + 100n;
  const idOfName = new Map([...n.toName].map(([id, name]) => [name, id]));
  const fail = failing(c);
  // The walk ends past the last round the case names, where its search is not read whole; it is held there.
  if (!f.search.whole) n.cursors.set((last).toString(), f.search.at as number);
  const reader: AvmReader = {
    network: readerNetwork(c),
    transaction: async () => ({ currentRound: head, found }),
    accountPage: async () => {
      throw new Error("the walk reads no account page");
    },
    head: fail ?? (async () => head),
    block: async (round) => {
      // A ledger whose history the case does not show holds no block the walk asks.
      if (!f.history || round > last) return null;
      const prev = round !== after + 1n ? undefined : f.start === "mismatch" ? ANOTHER : POSITION;
      return testnetBlock(round, entries.get(round) ?? [], prev);
    },
  };
  const ref: AvmRef = { ...refOf(claimed, firstValid, lastValid), position: { number: after, hash: POSITION_HASH } };
  const othersGiven = (c.query.others ?? []).map((o) => ("transaction" in o ? { transaction: idOfName.get(o.transaction) ?? txid(o.transaction) } : o));
  const query = { act, finality: "final" as const, ...(othersGiven.length === 0 ? {} : { others: othersGiven }) };
  const key = (cursor: AvmCursor) => ("walked" in cursor ? cursor.walked.toString() : JSON.stringify(cursor));
  return { run: async () => n.back((await avmStatus(ref, reader, query as never)) as unknown as Record<string, unknown>, key) };
}

/**
 * A case whose search, read whole, proves no absence, on the Indexer's listing, its reference stating no position: its
 * transactions on the payer's first page, each item it could not decode on a page of its own, then, where its search is
 * not whole, a page that answers a round below the top.
 */
function arrangeListing(c: ReadCase, act: Act): { run: () => Promise<CaseAnswer> } {
  const f = c.facts;
  const n = namesOf(c);
  const id = (name: string) => {
    n.toName.set(txid(name), name);
    return txid(name);
  };
  const consumer = f.seen.find((s) => s.consumed && s.result === "succeeded");
  const others = f.seen.filter((s) => s !== consumer && s.carries);
  const lands = consumer !== undefined && (f.value?.consumed === true || (others.length === 0 && consumer.presented !== "no"));
  const claimed = lands ? id(consumer.transaction) : CLAIMED_ABSENT;
  const hits = f.seen.filter((s) => !(lands && s === consumer)).map((s) => indexedOf(s, id(s.transaction), n));
  const lastValid = BASE + 100n;
  const lapsed = f.value !== undefined ? f.value.lapsed : !lands;
  const current = lands || !lapsed ? BASE + 60n : lastValid + 1n;
  const pages: AvmPage[] = [{ currentRound: current, transactions: hits, ...(hits.length > 0 || !f.search.whole ? { next: "p1" } : {}) }];
  if (!f.search.whole) {
    n.cursors.set(JSON.stringify({ through: "-1", top: current.toString(), next: "p1" }), f.search.at as number);
    pages.push({ currentRound: current - 1n, transactions: [], next: "p2" });
  } else if (hits.length > 0) pages.push({ currentRound: current, transactions: [] });
  const reader: AvmReader = {
    network: readerNetwork(c),
    transaction: async () => ({ currentRound: current, found: lands ? indexedOf(consumer, claimed, n) : null }),
    accountPage: async () => {
      const p = pages.shift();
      if (p === undefined) throw new Error("the form gives no more pages");
      return p;
    },
    head: async () => {
      throw new Error("the listing reads no algod");
    },
    block: async () => {
      throw new Error("the listing reads no algod");
    },
  };
  const ref = refOf(claimed, BASE + 1n, lastValid);
  const query = { act, finality: "final" as const };
  const key = (cursor: AvmCursor) => JSON.stringify(cursor, (_, v) => (typeof v === "bigint" ? v.toString() : v), 0).replace(/,"undecoded":\[[^\]]*\]/, "");
  return { run: async () => n.back((await avmStatus(ref, reader, query as never)) as unknown as Record<string, unknown>, key) };
}

export const forms: readonly DeclaredForm[] = [
  {
    form: {
      subject: "x402/exact/algorand",
      // A search read whole answers the round it reached (the profile's rule 15).
      reached: true,
      // The walk holds the position to the ledger by the block after it (the profile's rule 15).
      ties: true,
      arrange: (c, act) => {
        const stated = declared(c, act);
        if (stated !== undefined) return { inapplicable: stated.stated };
        // The listing is the search only where the reference states no position, so a case whose search is the listing
        // runs with none, its position, where it gives one, the start of a walk the read would make instead.
        if (LISTING.has(c.case)) return arrangeListing(c, act);
        return arrangeWalk(c, act);
      },
    },
    inapplicable,
  },
];
