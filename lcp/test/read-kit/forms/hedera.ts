// The Hedera forms: each case of read-status.json made on a Mirror Node, its entries constructed in the shape of the
// Mirror Node REST interface's OpenAPI description 0.163.1, and run through the pairing's own `status`. A case's
// positions are consensus timestamps that many seconds after 1700000000, its one final mark the mirror's `consensus`,
// and its transactions Hedera transaction ids; the answer is put back in the case's terms. The stock session's cases
// are made on the network's JSON-RPC relay and its mirror's account and contract-result reads, from HS7's rows of
// mpp-session-hedera-solana-xrpl.json, its positions block numbers and the relay's newest block the head the case
// gives. An agreement a case at coverage `none` states is, as the case gives it, a transfer whose memo is H's LCP string
// or the block it settled by, the mirror's for the transfer-executor and the relay's for the session; one whose position
// is above the final head is a block the mirror or the relay does not yet list. The cases that cannot arise on these pairings are
// listed with the reason each profile states (x402-exact-hedera.md, rule 17; the lcp method's Hedera rail's in
// mpp-method-lcp.md, rule 24; the session's in mpp-session-hedera-solana-xrpl.md, clause 1). A charge's case whose facts
// give a search read whole that proves absence runs with a position, through the walk of the mirror's blocks the case
// describes, each with its count (x402-exact-hedera.md, rule 13): the block the walk starts after, one block that holds
// the case's transactions and ends at the head with a transaction the case names nowhere, and the newest block after it.
// The position is the reference's, as the option states it: a mirror block, whose end the read takes as its start, the
// block 99 ending at the case's position, or with none the block the walk starts after, at or below the chain as it
// stood when H was made; a case whose position is above the head names block 103, past the newest. A payer's
// act carrying H that credits no payee is made, on a walk read whole or not, in a token, its fee in HBAR, so that the
// entry shows both tables a mirror may drop (rule 14). Every other case, a search read whole that proves no absence
// among them, runs with a reference that states no position, whatever position the case gives, through the listing
// search, which the read makes only where the reference states none. The lcp method's
// Hedera rail reads its reference from mpp-method-lcp-hedera.json's first accepted credential through its own
// `reference`.
import { readFileSync } from "node:fs";
import {
  executorStatus,
  hederaIdDigest,
  hederaStatus,
  type HederaReader,
  type HederaRef,
  type HederaStatus,
  type MirrorBlock,
  type MirrorEntry,
} from "../../../src/hedera.js";
import type { AtrHash } from "../../../src/core.js";
import { hederaStockStatus, type HederaStockReader, type HederaStockRef, type HederaStockStatus } from "../../../src/hedera-session.js";
import { chargeLcpHedera, type LcpHederaRef, type MppChallenge, type MppCredential } from "../../../src/mpp.js";
import type { EvmLog, EvmReceipt } from "../../../src/internal/evm.js";
import type { Act, ForeignItem } from "../../../src/internal/read.js";
import type { CaseAgreement, CaseAnswer, DeclaredForm, Inapplicable, ReadCase } from "../form.js";
import { ACTS, answering, READ_STATUS } from "../harness.js";

const V = JSON.parse(readFileSync(new URL("../../../vectors/x402-exact-hedera.json", import.meta.url), "utf8"));
const H_MEMO = Buffer.from(V.fixed.L, "utf8").toString("base64");
const OTHER_MEMO = Buffer.from("not this hash", "utf8").toString("base64");
const BASE = 1700000000n;
const PAYER = "0.0.5555";
const PAYEE = "0.0.1234";
const OTHER = "0.0.7777";
const ELSEWHERE = "0.0.4444";
const SETTLER = "0.0.1235";
const ID = `${SETTLER}-${BASE}-000000000`;
const TOKEN = "0.0.6000";
/** The token a payer's act carrying H that credits no payee is made in, in a walk (rule 14). */
const SHOWN = "0.0.6001";

/** Why a case cannot be made on the mirror; the form states it, and only a declared case may be skipped. */
class Cannot extends Error {}

const ts = (p: number, nanos = 0): string => `${BASE + BigInt(p)}.${String(nanos).padStart(9, "0")}`;
/** A block's hash as the mirror writes it, `0x` and the hex of 48 bytes, and another: the position's, and the one the mirror lists where a case gives the position under another. */
const BLOCK_HASH = `0x${"c0ffee".repeat(16)}` as const;
const ANOTHER_HASH = `0x${"decade".repeat(16)}` as const;
/** A reference stating, as its position at issue, the mirror block numbered `number`, where one is given. */
const stating = <R extends HederaRef>(ref: R, number: number | undefined): R =>
  number === undefined ? ref : { ...ref, position: { number: BigInt(number), hash: BLOCK_HASH } };

/** The mapping of one case: its transactions and positions to the mirror's and back. */
class Mapping {
  readonly ids = new Map<string, string>();
  /** The case's names for the mirror's assets and credited accounts, where its transactions name them. */
  readonly names = new Map<string, string>();
  /** The case's places of its transfers, by the mirror's place `<asset>/<account>`. */
  readonly places = new Map<string, number | string>();
  private n = 0;
  idOf(name: string): string {
    let id = this.ids.get(name);
    if (id === undefined) {
      id = `${SETTLER}-${BASE - 1000n + BigInt(++this.n)}-000000000`;
      this.ids.set(name, id);
    }
    return id;
  }
  nameOf(id: string): string {
    for (const [k, v] of this.ids) if (v === id) return k;
    return id;
  }
  positionOf(t: string): number | string {
    const m = /^(\d+)\.(\d{9})$/.exec(t);
    return m === null || m[2] !== "000000000" ? t : Number(BigInt(m[1]!) - BASE);
  }
}

type Seen = ReadCase["facts"]["seen"][number];

/**
 * A Mirror Node entry made from a case's transaction; where `shown`, a payer's act carrying H that credits no payee is
 * made in the token `SHOWN`, its HBAR rows the fee's, so that it lists both tables.
 */
function entryOf(s: Seen, id: string, memoOverride?: string, m?: Mapping, shown = false): MirrorEntry {
  if (s.position === undefined) throw new Cannot("every Mirror Node entry carries its consensus timestamp");
  if (s.mark !== "final") throw new Cannot("every record the mirror serves is final");
  const signer = s.party === "payer" ? PAYER : s.party === "payee" ? PAYEE : OTHER;
  const moved = s.moved?.[0];
  if (moved !== undefined && moved.amount === "0") throw new Cannot("a transfer of zero debits no account, and the mirror lists no row for it");
  if ((s.moved?.length ?? 0) > 2) throw new Cannot("the form makes at most two transfers of one act");
  const amount = moved === undefined ? 1000 : Number(moved.amount);
  // An account's transfer to itself nets to nothing on the mirror: the payee's own act names another account.
  const credit = s.account === "payee" && signer !== PAYEE ? PAYEE : s.account === "none" ? "0.0.98" : ELSEWHERE;
  const inToken = shown && s.party === "payer" && s.account !== "payee" && s.carries && s.result === "succeeded" && s.kind === "same";
  const asset = inToken ? SHOWN : "0.0.0";
  if (moved !== undefined && m !== undefined) {
    if (moved.asset !== "A" && moved.asset !== m.names.get(asset) && m.names.has(asset)) throw new Cannot("one asset per case");
    m.names.set(asset, moved.asset);
    m.names.set(credit, moved.to);
  }
  // A second transfer of the act to the same account: the mirror holds one row per account and asset, so it is made in
  // a token, its place `<token>/<account>` (x402-exact-hedera.md, rule 14).
  const second = s.moved?.[1];
  const tokenRows: NonNullable<MirrorEntry["token_transfers"]>[number][] =
    second === undefined || s.result !== "succeeded" || s.kind === "other"
      ? []
      : [
          { token_id: TOKEN, account: signer, amount: -Number(second.amount), is_approval: false },
          { token_id: TOKEN, account: credit, amount: Number(second.amount), is_approval: false },
        ];
  if (m !== undefined && s.moved !== undefined) {
    const tx = s.moved.map((x) => x.transaction).find((t) => t !== undefined);
    if (tx !== undefined) m.ids.set(tx, m.ids.get(tx) ?? id);
    s.moved.forEach((x, i) => x.place !== undefined && m.places.set(`${i === 0 ? asset : TOKEN}/${credit}`, x.place));
    if (second !== undefined) m.names.set(TOKEN, second.asset);
  }
  const fee = 96926;
  const kindOther = s.kind === "other";
  const feePayer = kindOther ? signer : id.split("-")[0]!;
  const rows = [{ account: feePayer, amount: -fee, is_approval: false }];
  if (s.result === "succeeded" && !kindOther && !inToken) {
    rows.push({ account: signer, amount: -amount, is_approval: false }, { account: credit, amount, is_approval: false });
  }
  if (inToken) {
    (tokenRows as unknown[]).unshift(
      { token_id: SHOWN, account: signer, amount: -amount, is_approval: false },
      { token_id: SHOWN, account: credit, amount, is_approval: false },
    );
  }
  rows.push({ account: "0.0.802", amount: fee, is_approval: false });
  const [, secs] = id.split("-");
  const transaction = kindOther ? `${signer}-${secs}-000000000` : id;
  if (m !== undefined && kindOther) m.ids.set(m.nameOf(id), transaction);
  return {
    transaction_id: transaction,
    name: kindOther ? "CONSENSUSSUBMITMESSAGE" : "CRYPTOTRANSFER",
    result: s.result === "succeeded" ? "SUCCESS" : "INSUFFICIENT_PAYER_BALANCE",
    nonce: 0,
    scheduled: false,
    memo_base64: memoOverride ?? (s.carries ? H_MEMO : OTHER_MEMO),
    consensus_timestamp: ts(s.position),
    valid_start_timestamp: `${secs}.000000000`,
    valid_duration_seconds: "120",
    // The body presented names 100000000; a case whose act differs from it in a member differs here.
    max_fee: s.presented === "no" ? "200000000" : "100000000",
    node: "0.0.3",
    charged_tx_fee: fee,
    transfers: rows,
    token_transfers: tokenRows,
    staking_reward_transfers: [],
    assessed_custom_fees: [],
  };
}

/** The reference of the payment presented: V2's, its transaction id the case's single-use value. */
const REF: HederaRef = { ...V.V5.reference, payer: PAYER, payee: PAYEE };

/** The answer in the case's terms: transactions by their case names, positions as integers, the one mark `final`. */
function back(answer: HederaStatus, m: Mapping): CaseAnswer {
  const out: Record<string, unknown> = { ...answer };
  if ("transaction" in answer && answer.transaction !== undefined) out["transaction"] = m.nameOf(answer.transaction);
  if ("position" in answer && answer.position !== undefined) out["position"] = m.positionOf(answer.position);
  if ("finality" in answer && answer.finality !== undefined) out["finality"] = "final";
  if ("search" in answer && answer.search !== undefined) out["search"] = m.positionOf(answer.search.at);
  if ("through" in answer && answer.through !== undefined) out["through"] = m.positionOf(answer.through);
  if ("undecoded" in answer && answer.undecoded !== undefined) out["undecoded"] = answer.undecoded.map((t) => m.nameOf(t));
  if ("moved" in answer && answer.moved !== undefined) {
    out["moved"] = answer.moved.map((x) => ({
      asset: m.names.get(x.asset) ?? x.asset,
      amount: x.amount,
      to: m.names.get(x.to) ?? x.to,
      ...(x.transaction === undefined ? {} : { transaction: m.nameOf(x.transaction) }),
      ...(x.place === undefined ? {} : { place: m.places.get(String(x.place)) ?? x.place }),
    }));
  }
  out["foreign"] = answer.foreign.map((f: ForeignItem<string>) => ({ transaction: m.nameOf(f.transaction), reason: f.reason }));
  return out as unknown as CaseAnswer;
}

/**
 * The mirror a case describes, for the x402 pairing, and the query in its terms; the account the body presented
 * credits, `other` where the case's failed result under the id names another account, since the read names a failed
 * result's account from the body presented (x402-exact-hedera.md, rule 11); and, where the case gives the head its read
 * reached and its validity passed, the valid duration that ends the validity before that head.
 */
function x402Mirror(
  c: ReadCase,
  act: Act,
  m: Mapping,
): { reader: HederaReader; query: object; credits: "payee" | "other"; duration?: number; position: number | undefined } {
  const f = c.facts;
  // A search read whole that proves absence is the walk, which a position starts, and so is a case's search that gives a
  // position and is not read whole, or a position above the head (x402-exact-hedera.md, rule 13). A search read whole
  // that proves no absence is the listing, which the read makes only where the reference states no position: such a
  // case runs with a reference that states none, whatever position it gives.
  const given = f.search.whole && f.search.proven !== true ? undefined : c.position;
  const walks = c.coverage === "full" && f.search.whole && f.search.proven === true;
  const walkPart = c.coverage === "full" && !f.search.whole && given !== undefined && f.start === undefined;
  const after = given ?? (walks ? 0 : undefined);
  // The block the reference's position names: the case's position, block 99, ending there, which the mirror lists; with
  // none, for a walk, the block the walk starts after, 100, which it lists where it shows its history; above the head,
  // block 103, past the newest, which it does not yet list.
  const position = f.start === "above-head" ? 103 : given !== undefined ? 99 : after !== undefined ? 100 : undefined;
  const issued: MirrorBlock | undefined =
    given === undefined ? undefined : { number: 99, count: 1, timestamp: { from: ts(given), to: ts(given) }, hash: f.start === "mismatch" ? ANOTHER_HASH : BLOCK_HASH };
  if (f.start === "above-head") return { reader: aboveHead(c, m), query: q(), credits: "payee", position };
  if (f.unreadable !== undefined) {
    if (f.unreadable === "unparseable") return { reader: readerOf({ byId: [entryOf(own(), ID, "bGNw=")] }), query: q(), credits: "payee", position };
    if (f.unreadable === "too-large") return { reader: readerOf({ byId: Array(65).fill(entryOf(own(), ID)) }), query: q(), credits: "payee", position };
    if (f.unreadable === "chain-mismatch") return { reader: readerOf({ byId: null }, "hedera:mainnet"), query: q(), credits: "payee", position };
    if (f.unreadable === "transport") return { reader: readerOf({ byId: null, latest: "throw" }), query: q(), credits: "payee", position };
    throw new Cannot("the read answers history-gap from its own reads alone");
  }
  // The chain takes one transaction under a transaction id: a case's second act that consumed the value is made as the
  // payer's act under its own id, which read-status rule 15 treats alike, being an act that meets every test.
  const consumers = f.seen.filter((s) => s.consumed);
  const under = consumers[0];
  if (f.value !== undefined) {
    if (f.value.mark !== "final") throw new Cannot("every record the mirror serves is final");
    if (f.value.consumed !== (under !== undefined)) throw new Cannot("the id is read consumed only by an entry under it, which names the transaction");
    if (f.value.head !== undefined && f.value.head.consumed !== f.value.consumed) {
      throw new Cannot("the mirror's one mark is its latest consensus timestamp: the value reads alike at the final mark and the head");
    }
  }
  if (under !== undefined) m.ids.set(under.transaction, ID);
  const credits = under !== undefined && under.result === "failed" && under.account === "other" ? "other" : "payee";
  const lapsed = f.value === undefined ? under === undefined : f.value.lapsed;
  // A walk whose case gives the head its read reached ends at it, the validity, where it passed, ending a second before.
  const head_ = walks && f.through !== undefined ? f.through : undefined;
  const latest = head_ !== undefined ? ts(head_) : lapsed ? ts(1000) : ts(100);
  const duration = head_ !== undefined && lapsed ? head_ - 1 : undefined;
  // The search is read to a witness, an account's creation one second before the latest timestamp, which a page lists
  // after the payer's entries, and then to the transaction at the latest timestamp, which the next page lists: a search
  // read whole is read to the head (x402-exact-hedera.md, rule 13).
  const witness = witnessOf(lapsed ? ts(999) : ts(99));
  const head = headOf(latest);
  const page: MirrorEntry[] = [];
  // On a walk, read whole or not, a payer's act carrying H that credits no payee is made so that it lists both tables
  // rule 14 reads, since the walk holds one that may hide the act.
  const shown = walks || walkPart;
  for (const s of f.seen.filter((x) => x !== under)) page.push(entryOf(s, m.idOf(s.transaction), undefined, m, shown));
  // An entry the read cannot decode, one nanosecond after the case's place for it: it holds no position, so one the case
  // places nowhere is placed first of all, just after the search's start.
  const start = c.query.search ?? after ?? 0;
  for (const [i, u] of (f.undecoded ?? []).entries()) {
    const id = m.idOf(u.transaction);
    page.push({ ...entryOf(own(), id, "bGNw="), consensus_timestamp: u.at === undefined ? ts(start, 1 + i) : ts(u.at, 1) });
  }
  // No two transactions share a consensus timestamp: a case's second transaction at one position is placed a nanosecond
  // after the first.
  const taken = new Set<string>(under === undefined || under.position === undefined ? [] : [ts(under.position)]);
  for (const [i, e] of page.entries()) {
    let t = e.consensus_timestamp;
    while (taken.has(t)) t = `${t.split(".")[0]}.${String(Number(t.split(".")[1]) + 1).padStart(9, "0")}`;
    taken.add(t);
    page[i] = { ...e, consensus_timestamp: t };
  }
  page.sort((a, b) => (a.consensus_timestamp < b.consensus_timestamp ? -1 : 1));
  const byId = under === undefined ? null : [entryOf(under, ID, undefined, m, shown)];
  if (walks) {
    // The walk: the block it starts after, ending before the valid start; one block of every transaction in its range,
    // the id's entry among them, ending at the head's transaction; and the newest block after it.
    const listing = [...(byId ?? []), ...page, head].sort((a, b) => (a.consensus_timestamp < b.consensus_timestamp ? -1 : 1));
    const start: MirrorBlock = { number: 100, count: 1, timestamp: { from: ts(-2), to: ts(-1) }, hash: BLOCK_HASH };
    const held: MirrorBlock = { number: 101, count: listing.length, timestamp: { from: ts(0), to: latest }, hash: BLOCK_HASH };
    const newest: MirrorBlock = { number: 102, count: 0, timestamp: { from: ts(Number(BigInt(latest.split(".")[0]!) - BASE) + 1), to: ts(Number(BigInt(latest.split(".")[0]!) - BASE) + 1) }, hash: BLOCK_HASH };
    const reader = readerOf({ byId, issued, walk: { start: f.history ? start : null, blocks: [held], newest, listing } });
    return { reader, query: q(), credits, position, ...(duration === undefined ? {} : { duration }) };
  }
  if (walkPart) {
    // A walk not read whole: one block of every transaction of the case, ending at the case's search position; the next
    // block, of one transaction the case names nowhere, which the walk lists to close the first; and the newest block.
    // The page after that transaction is refused, so the walk, having moved on, answers at the end of the first block.
    const at = f.search.at ?? 50;
    const listing = [...(byId ?? []), ...page].sort((a, b) => (a.consensus_timestamp < b.consensus_timestamp ? -1 : 1));
    const filler = headOf(ts(at + 1));
    const start: MirrorBlock = { number: 100, count: 1, timestamp: { from: ts(-2), to: ts(-1) }, hash: BLOCK_HASH };
    const held: MirrorBlock = { number: 101, count: listing.length, timestamp: { from: ts(0), to: ts(at) }, hash: BLOCK_HASH };
    const next: MirrorBlock = { number: 102, count: 2, timestamp: { from: ts(at + 1), to: ts(at + 2) }, hash: BLOCK_HASH };
    const newest: MirrorBlock = { number: 103, count: 0, timestamp: { from: ts(at + 3), to: ts(at + 3) }, hash: BLOCK_HASH };
    const reader = readerOf({ byId, issued, walk: { start, blocks: [held, next], newest, listing: [...listing, filler], refusedAfter: filler.consensus_timestamp } });
    return { reader, query: q(), credits, position };
  }
  const pages: ({ transactions: MirrorEntry[]; next: string | null } | "refused")[] = [];
  if (f.search.whole) pages.push({ transactions: [...page, witness], next: null }, { transactions: [head], next: null });
  else if (f.search.at !== undefined) {
    const filler: MirrorEntry = { ...entryOf({ ...own(), carries: false, position: f.search.at, consumed: false }, `${PAYER}-${BASE + 5000n}-000000000`) };
    pages.push({ transactions: [...page, filler], next: "more" }, "refused");
  } else pages.push("refused");
  const reader = readerOf({
    byId,
    latest,
    oldest: f.history ? "archival" : ts((after ?? 0) + 1),
    created: [witness],
    ...(f.search.whole ? { newest: [head] } : {}),
    pages,
  });
  return { reader, query: q(), credits, position };

  function q(): object {
    return {
      act,
      finality: "consensus",
      ...(c.query.search === undefined ? {} : { search: { at: ts(c.query.search) } }),
      ...(c.query.others === undefined
        ? {}
        : { others: c.query.others.map((o) => ("transaction" in o ? { transaction: m.ids.get(o.transaction) ?? m.idOf(o.transaction) } : o)) }),
    };
  }
}

/**
 * A mirror whose final head is below the case's position: its newest block starts a nanosecond after the head the case
 * gives, at or before the position, so the walk's head, the end of the block before it, is below the position
 * (x402-exact-hedera.md, rule 13). The read makes no walk, and a walk read would fail the case.
 */
function aboveHead(c: ReadCase, m: Mapping): HederaReader {
  const head = c.facts.through ?? c.position! - 1;
  const consumer = c.facts.seen.find((s) => s.consumed);
  if (consumer !== undefined) m.ids.set(consumer.transaction, ID);
  const byId = consumer === undefined ? null : [entryOf(consumer, ID, undefined, m)];
  const newest: MirrorBlock = { number: 102, count: 1, timestamp: { from: ts(head, 1), to: ts(head, 1) }, hash: BLOCK_HASH };
  return readerOf({ byId, walk: { start: null, blocks: [], newest, listing: [] } });
}

/** An account's creation at `t`, crediting the account it creates: the search's witness. */
function witnessOf(t: string): MirrorEntry {
  return {
    transaction_id: `0.0.2-${t.split(".")[0]}-000000000`,
    name: "CRYPTOCREATEACCOUNT",
    entity_id: "0.0.9999",
    result: "SUCCESS",
    nonce: 0,
    scheduled: false,
    memo_base64: "",
    consensus_timestamp: t,
    transfers: [
      { account: "0.0.2", amount: -100096926, is_approval: false },
      { account: "0.0.9999", amount: 100000000, is_approval: false },
      { account: "0.0.802", amount: 96926, is_approval: false },
    ],
    token_transfers: [],
    staking_reward_transfers: [],
  };
}

/** The transaction at the latest timestamp `t`, a transfer between two accounts the case names nowhere: the head's witness. */
function headOf(t: string): MirrorEntry {
  return {
    transaction_id: `0.0.8000-${BigInt(t.split(".")[0]!) - 10n}-000000000`,
    name: "CRYPTOTRANSFER",
    result: "SUCCESS",
    nonce: 0,
    scheduled: false,
    memo_base64: "",
    consensus_timestamp: t,
    transfers: [
      { account: "0.0.8000", amount: -101926, is_approval: false },
      { account: "0.0.8001", amount: 5000, is_approval: false },
      { account: "0.0.802", amount: 96926, is_approval: false },
    ],
    token_transfers: [],
    staking_reward_transfers: [],
  };
}

/** The reference with the body presented crediting `ELSEWHERE` in place of the payee, where `credits` is `other`. */
function crediting<R extends HederaRef>(ref: R, credits: "payee" | "other"): R {
  if (credits === "payee") return ref;
  const moved = (rows: HederaRef["presented"]["transfer"]["hbar"]) => rows.map((r) => (r.account === ref.payee ? { ...r, account: ELSEWHERE } : r));
  const transfer = ref.presented.transfer;
  return {
    ...ref,
    presented: { ...ref.presented, transfer: { hbar: moved(transfer.hbar), tokens: transfer.tokens.map((t) => ({ ...t, rows: moved(t.rows) })) } },
  };
}

/** The reference with the body presented valid for `duration` seconds from its valid start, where given. */
function lasting<R extends HederaRef>(ref: R, duration: number | undefined): R {
  return duration === undefined ? ref : { ...ref, validDuration: duration };
}

function own(): Seen {
  return { transaction: "own", position: 3, mark: "final", result: "succeeded", consumed: true, carries: true, party: "payer", kind: "same", account: "payee", presented: "yes" };
}

/** A consensus timestamp as nanoseconds. */
const key = (t: string): bigint => BigInt(t.replace(".", ""));

function readerOf(
  m: {
    byId: MirrorEntry[] | null;
    latest?: string;
    oldest?: string;
    created?: MirrorEntry[];
    newest?: MirrorEntry[];
    pages?: ({ transactions: MirrorEntry[]; next: string | null } | "refused")[];
    /**
     * The walk's blocks: the one it starts after (null where none ends at or before the start), those it reads, and the
     * newest; and, where given, the last entry a transaction page lists, the next page asked after it refused.
     */
    walk?: { start: MirrorBlock | null; blocks: MirrorBlock[]; newest: MirrorBlock; listing: MirrorEntry[]; refusedAfter?: string };
    /** The block the reference's position names, where the mirror lists it apart from the walk's. */
    issued?: MirrorBlock | undefined;
  },
  network = "hedera:testnet",
): HederaReader {
  let page = 0;
  const w = m.walk;
  return {
    network: network as HederaReader["network"],
    created: async () => m.created ?? [],
    newest: async () => m.newest ?? [],
    transactions: async () => m.byId,
    newestBlock: async () => {
      if (m.latest === "throw") throw new Error("transport");
      return w?.newest ?? { number: 1, count: 1, timestamp: { from: m.latest ?? ts(100), to: m.latest ?? ts(100) }, hash: BLOCK_HASH };
    },
    blockEndingBy: async () => {
      if (w === undefined) throw new Error("no walk");
      return w.start;
    },
    blocks: async ({ first, last }) => {
      if (w === undefined && m.issued === undefined) throw new Error("no walk");
      const listed = [...(m.issued === undefined ? [] : [m.issued]), ...(w === undefined ? [] : [...(w.start === null ? [] : [w.start]), ...w.blocks, w.newest])];
      return listed.filter((b) => b.number >= first && b.number <= last);
    },
    transactionsIn: async ({ after, until }) => {
      if (w === undefined) throw new Error("no walk");
      const cut = w.refusedAfter;
      if (cut !== undefined && key(after) >= key(cut)) throw new Error("refused");
      const left = w.listing.filter((e) => key(e.consensus_timestamp) > key(after) && key(e.consensus_timestamp) <= key(until));
      const listed = cut === undefined ? left.slice(0, 100) : left.filter((e) => key(e.consensus_timestamp) <= key(cut));
      return { transactions: listed, next: cut !== undefined || left.length > listed.length ? "/api/v1/transactions?limit=100" : null };
    },
    oldest: async () => m.oldest ?? "archival",
    accountTransactions: async () => {
      const p = m.pages?.[page++];
      if (p === undefined || p === "refused") throw new Error("refused");
      return p;
    },
  };
}

/** The hash of the block a case's agreement settled by, as the mirror writes it, and the id of its own transaction. */
const AGREED_HASH = `0x${"ab".repeat(48)}` as const;
const AGREED_ID = `0.0.9001-${BASE}-000000000`;

/**
 * The agreement a case at coverage `none` states: as its reference states it, its own transaction or the block `number`;
 * and the mirror's entries under its id, where it holds one, a transfer of `payer`'s, or of another account's, whose
 * memo is H's LCP string, or not.
 */
function agreementOf(a: CaseAgreement | undefined, payer: string, number: bigint): { ref: object; byId: MirrorEntry[] | null } {
  if (a === undefined) return { ref: {}, byId: null };
  if (a.transaction === undefined) return { ref: { agreement: { position: { number, hash: AGREED_HASH } } }, byId: null };
  const signer = a.signer === "other" ? OTHER : payer;
  const entry = a.at === undefined ? undefined : entryOf({ ...AGREED, position: a.at, carries: a.carries !== false }, AGREED_ID);
  return {
    ref: { agreement: { transaction: AGREED_ID }, h: V.fixed.H as AtrHash },
    byId:
      entry === undefined
        ? null
        : [
            {
              ...entry,
              consensus_timestamp: ts(a.at!, a.index ?? 0),
              transfers: [
                { account: "0.0.9001", amount: -96926, is_approval: false },
                { account: signer, amount: -1, is_approval: false },
                { account: PAYEE, amount: 1, is_approval: false },
                { account: "0.0.802", amount: 96926, is_approval: false },
              ],
            },
          ],
  };
}
const AGREED: Seen = { transaction: "a1", mark: "final", result: "succeeded", consumed: true, carries: true, party: "payer", kind: "same", account: "payee" };

/**
 * The mirror a case describes, for the transfer-executor: the named transaction and the mirror's statements. Its
 * transactions at one of the case's positions have consensus timestamps as many nanoseconds past it as their indexes.
 */
async function executorRun(c: ReadCase, act: Act): Promise<CaseAnswer> {
  const m = new Mapping();
  const f = c.facts;
  const named = `0.0.9000-${BASE}-000000000`;
  const idDigest = await hederaIdDigest("0.0.5001");
  const ref = { network: "hedera:testnet" as const, asset: "0.0.0", payee: PAYEE, idDigest, settleBy: 0, transaction: named };
  const s = f.seen[0];
  let byId: MirrorEntry[] | null = null;
  if (s !== undefined) {
    m.ids.set(s.transaction, named);
    const signer = s.party === "payer" ? "0.0.5001" : s.party === "payee" ? PAYEE : OTHER;
    const e = entryOf({ ...s, party: "other" }, named);
    const rows = s.result === "succeeded" ? [
      { account: "0.0.9000", amount: -96926, is_approval: false },
      { account: signer, amount: -1000, is_approval: false },
      { account: s.account === "payee" ? PAYEE : ELSEWHERE, amount: 1000, is_approval: false },
      { account: "0.0.802", amount: 96926, is_approval: false },
    ] : e.transfers!;
    byId = [{ ...e, consensus_timestamp: ts(s.position!, Number(s.index ?? 0)), transfers: rows }];
  }
  // The agreement the reference states: its own transaction, or the mirror block numbered 50, which ends at the case's
  // position for it, and which the mirror lists, where its newest block has reached it, under the hash stated or another.
  const a = c.agreement;
  const agreed = agreementOf(a, "0.0.5001", 50n);
  const settled: MirrorBlock | undefined =
    a === undefined || a.transaction !== undefined || (a.mark ?? "final") !== "final"
      ? undefined
      : { number: 50, count: 1, hash: a.hash === "other" ? BLOCK_HASH : AGREED_HASH, timestamp: { from: ts(a.at!), to: ts(a.at!) } };
  // The mirror's latest consensus timestamp is the head the case gives, where it gives one. A case that gives no position
  // in its facts runs with none (read-status rule 18); every other runs with the case's, or one below every transaction
  // the case names.
  // The reference's position, a mirror block: block 0, ending at the case's position, or one below every transaction the
  // case names, which the mirror lists below its newest, block 1; or, where the position is past the mirror's latest
  // consensus timestamp, block 2, past the newest, which it does not yet list.
  const after = c.position ?? (f.start === "none" ? undefined : 0);
  const above = after !== undefined && after > (f.through ?? 100);
  const issued: MirrorBlock | undefined = after === undefined || above ? undefined : { number: 0, count: 1, timestamp: { from: ts(after), to: ts(after) }, hash: BLOCK_HASH };
  const mirror = readerOf({ byId, oldest: f.history ? "archival" : ts(1), ...(f.through === undefined ? {} : { latest: ts(f.through) }), ...(issued === undefined ? {} : { issued }) });
  const reader: HederaReader = {
    ...mirror,
    transactions: async (id) => (id === AGREED_ID ? agreed.byId : byId),
    blocks: async ({ first, last }) => [issued, settled].filter((b) => b !== undefined && b.number >= first && b.number <= last) as MirrorBlock[],
  };
  const query = { act, finality: "consensus" };
  const position = after === undefined ? undefined : { number: above ? 2n : 0n, hash: BLOCK_HASH };
  const answer = back(await executorStatus({ ...ref, ...agreed.ref, ...(position === undefined ? {} : { position }) }, reader, query as never), m);
  // A transaction placed some nanoseconds past the case's position is at it.
  return s?.index !== undefined && "position" in answer ? ({ ...answer, position: s.position } as CaseAnswer) : answer;
}

/**
 * The session's rows of mpp-session-hedera-solana-xrpl.json, HS7: the opening that settles (HS3's `ChannelOpened` behind
 * the token's `Transfer`, constructed, marked so there), the revert whose sender signed the escrow's `open` (HS2's
 * calldata) with the mirror's contract result, and the recipient another address resolving to another account.
 */
const S = JSON.parse(readFileSync(new URL("../../../vectors/mpp-session-hedera-solana-xrpl.json", import.meta.url), "utf8"));
type HsRow = {
  case: string;
  reference: HederaStockRef;
  relay: { receipt: { logs: EvmLog[] } | null; transaction?: { to: string | null; input: string } };
  mirror: { accounts: Record<string, string>; contractResult?: { result: string } | null };
};
const hs = (opens: string): HsRow => {
  const found = (S.HS7.rows as HsRow[]).filter((r) => r.case.startsWith(opens));
  if (found.length !== 1) throw new Error(`HS7 has ${found.length} rows beginning "${opens}"`);
  return found[0]!;
};
const OPENED = hs("the opening's receipt holds one ChannelOpened");
const REVERTED = hs("the opening reverted, its sender having signed");
const ELSEWHERE_PAYEE = hs("the opening reverted, the open it signed naming");
const FAILED = hs("the opening failed, its sender having signed");
/** The relay's block numbers: a case's position 10 is HS7's block 40845556. */
const BLOCK = 40845546n;

/** The relay and mirror a case describes for the stock session, the reference, and the query in their terms. */
function sessionRead(c: ReadCase, act: Act): { ref: HederaStockRef; reader: HederaStockReader; query: object; m: Mapping } {
  const m = new Mapping();
  const f = c.facts;
  if ((f.undecoded ?? []).length > 0) throw new Cannot("the read makes no search and decodes no item but the receipt of the hash the credential names");
  if (f.seen.length > 1) throw new Cannot("at coverage none the read reads the one transaction the credential names");
  if (c.query.search !== undefined || c.query.others !== undefined) throw new Cannot("the read makes no search, so it takes no search position and meets no other act");
  const s = f.seen[0];
  const hash = OPENED.reference.transaction;
  if (s !== undefined) m.ids.set(s.transaction, hash);
  const accounts = { ...OPENED.mirror.accounts };
  let ref: HederaStockRef = { ...OPENED.reference };
  // The receipt and the transaction the relay answers, each for the transaction asked.
  let receipt: Omit<EvmReceipt, "transactionHash"> | null | "throw" | "unparseable" = null;
  let signed: { to: string | null; input: string } | null = null;
  let result: string | null = null;
  if (f.unreadable === "transport") receipt = "throw";
  else if (f.unreadable === "unparseable") receipt = "unparseable";
  else if (f.unreadable === "history-gap") throw new Cannot("the read answers history-gap from its own reads alone");
  else if (s !== undefined) {
    if (s.position === undefined) throw new Cannot("every receipt names its block");
    if (s.mark !== "final") throw new Cannot("every block the relay serves is final");
    if (s.party === "other") throw new Cannot("the read names the account that opened the channel and compares it with none: the caller compares it with the account that signed the agreement");
    if (f.value === undefined ? false : !f.value.consumed || f.value.lapsed || f.value.head?.consumed === false) {
      throw new Cannot("the read reads no nonce state: the receipt of the named transaction is all it reads of the opening's sender nonce");
    }
    if ((s.moved?.length ?? 0) > 1) throw new Cannot("an opening makes one deposit");
    if (s.account === "none" && s.kind === "same") throw new Cannot("an opening names its payee, in its ChannelOpened log and in the open its sender signs");
    if (s.account === "other") {
      ref = { ...ref, payee: ELSEWHERE_PAYEE.reference.payee };
      Object.assign(accounts, ELSEWHERE_PAYEE.mirror.accounts);
    }
    // The payee's own act: the log's payer resolves to the account the challenge's recipient names.
    if (s.party === "payee") accounts[`0x${OPENED.relay.receipt!.logs[1]!.topics[2]!.slice(26)}`] = accounts[ref.payee]!;
    const block = BLOCK + BigInt(s.position);
    if (s.result === "failed") {
      receipt = { status: 0, blockNumber: block, logs: [] };
      signed = s.kind === "same" ? REVERTED.relay.transaction! : { to: ref.payee, input: "0x" };
      // A revert that consumed the value was executed in the EVM; one that did not failed with a status that comes
      // before it as well (HS7's rows, HIP-844).
      result = s.consumed ? REVERTED.mirror.contractResult!.result : FAILED.mirror.contractResult!.result;
    } else {
      const logs = OPENED.relay.receipt!.logs;
      const deposit = s.moved?.[0];
      if (deposit !== undefined) {
        m.names.set(`0x${logs[1]!.data.slice(2 + 64 * 0 + 24, 2 + 64 * 1)}`, deposit.asset);
        m.names.set(accounts[`0x${logs[1]!.topics[3]!.slice(26)}`]!, deposit.to);
        if (deposit.place !== undefined) m.places.set("1", deposit.place);
      }
      const opened: EvmLog = deposit === undefined ? logs[1]! : { ...logs[1]!, data: `0x${logs[1]!.data.slice(2, 2 + 64 * 3)}${BigInt(deposit.amount).toString(16).padStart(64, "0")}` };
      receipt = { status: 1, blockNumber: block, logs: s.kind === "same" ? [logs[0]!, opened] : [logs[0]!] };
    }
  } else if (f.value !== undefined) throw new Cannot("the read reads no nonce state: with no receipt it reads nothing consumed or lapsed");
  if (f.unreadable === "too-large") receipt = { status: 1, blockNumber: BLOCK, logs: Array(65).fill(OPENED.relay.receipt!.logs[0]!) };
  // A case that gives no position in its facts runs with none (read-status rule 18); every other with the case's, or with
  // the block before every block the case names, the bound below every opening.
  const position = c.position ?? (f.start === "none" ? undefined : 0);
  const after = position === undefined ? undefined : BLOCK + BigInt(position);
  // The reference states it as the challenge does: the relay's block number, and a hash as the relay writes one.
  if (after !== undefined) ref = { ...ref, position: { number: after, hash: `0x${"5e".repeat(32)}` } };
  // The agreement the reference states: its own transaction, in the relay's block at the case's position, or that block,
  // which the relay serves under the hash stated or another.
  const a = c.agreement;
  const opener = OPENED.relay.receipt!.logs[1]!.topics[2]!;
  const agreed = agreementOf(a, OPENED.mirror.accounts[`0x${opener.slice(26)}`]!, BLOCK + BigInt(a?.at ?? 0));
  ref = { ...ref, ...agreed.ref };
  // The relay's newest block: the head the case gives, below the position where the position is above the final head
  // the reader serves (read-status rule 28), and otherwise the highest of the position and every block the case names.
  const head = BLOCK + BigInt(f.through ?? Math.max(position ?? 0, ...f.seen.map((x) => x.position ?? 0)));
  const reader: HederaStockReader = {
    network: f.unreadable === "chain-mismatch" ? "hedera:mainnet" : ref.network,
    blockNumber: async () => head,
    receipt: async (tx) => {
      if (receipt === "throw") throw new Error("transport");
      if (receipt === "unparseable") return { transactionHash: tx, status: 2, blockNumber: BLOCK, logs: [] } as never;
      return receipt === null ? null : { transactionHash: tx, ...receipt };
    },
    transaction: async (tx) => (signed === null ? null : { hash: tx, ...signed }) as never,
    account: async (address) => accounts[address.toLowerCase()] ?? null,
    contractResult: async () => result,
    // A reference that states no position: the mirror holds the blocks only where the endpoint is declared archival.
    oldestBlock: async () => (f.history ? "archival" : (after ?? BLOCK) + 2n),
    transactions: async (id) => (id === AGREED_ID ? agreed.byId : null),
    blockOf: async (t) => BLOCK + (BigInt(t.split(".")[0]!) - BASE),
    blockHash: async () => (a?.hash === "other" ? BLOCK_HASH : AGREED_HASH),
  };
  return { ref, reader, query: { act, finality: "finalized" }, m };
}

/** The session's answer in the case's terms: the hash by its case name, block numbers as the case's positions. */
function sessionBack(answer: HederaStockStatus, m: Mapping): CaseAnswer {
  const out: Record<string, unknown> = { ...answer };
  if ("transaction" in answer && answer.transaction !== undefined) out["transaction"] = m.nameOf(answer.transaction);
  if ("position" in answer && answer.position !== undefined) out["position"] = Number(answer.position - BLOCK);
  if (answer.state === "failed") out["through"] = Number(answer.through - BLOCK);
  if ("finality" in answer && answer.finality !== undefined) out["finality"] = "final";
  if ("moved" in answer && answer.moved !== undefined) {
    out["moved"] = answer.moved.map((x) => ({
      asset: m.names.get(x.asset) ?? x.asset,
      amount: x.amount,
      to: m.names.get(x.to) ?? x.to,
      ...(x.transaction === undefined ? {} : { transaction: m.nameOf(x.transaction) }),
      ...(x.place === undefined ? {} : { place: m.places.get(String(x.place)) ?? x.place }),
    }));
  }
  out["foreign"] = answer.foreign.map((f) => ({ transaction: m.nameOf(f.transaction), reason: f.reason }));
  return out as unknown as CaseAnswer;
}

/**
 * What cannot arise on these pairings, each with the reason its profile states: x402-exact-hedera.md, rule 17, for the
 * charge and the transfer-executor, and mpp-session-hedera-solana-xrpl.md, clause 1, for the stock session.
 */
const BELOW = "every record the mirror serves and every block the relay serves is final (x402-exact-hedera.md, rules 11 and 17; mpp-session-hedera-solana-xrpl.md, clause 1)";
const NOT_FOUND =
  "the read holds the single-use value, the transaction id, and reads the entries under it, an id with no entry that decides being counted unconsumed only from the search, pending, absence-unproven or search-incomplete (x402-exact-hedera.md, rules 11 and 17)";
const ONE_MARK =
  "the mirror's one mark is its latest consensus timestamp, read first, at which the id is read (x402-exact-hedera.md, rules 11 and 17)";
const NAMES_IT = "the id is read consumed only by an entry under it, which names the transaction (x402-exact-hedera.md, rules 11 and 17)";
const HOLDS_ID = "the read holds the id (x402-exact-hedera.md, rules 9 and 17)";
const ZERO =
  "a transfer of zero debits no account and the buyer is the account the body debits (x402-exact-hedera.md, rules 8, 16 and 17)";
const UNDER_ID =
  "the search is made only where no deciding entry under the id is the act asked about, and the case's act is the entry under the id (x402-exact-hedera.md, rules 13 and 17)";
const PLACED = "every entry carries its consensus timestamp (x402-exact-hedera.md, rules 11 and 17)";
const WALKED =
  "where the option states a position the search is the walk of the mirror's blocks, which proves absence, and the listing, which proves none, is made only where it states none (x402-exact-hedera.md, rules 13 and 17)";
const SESSION =
  "the session's read takes the opening by the hash its credential names, reads no nonce state, makes no search and states no lapse (mpp-session-hedera-solana-xrpl.md, clause 1)";
const SESSION_SEARCH =
  "the session's read makes no search, decoding nothing but the receipt and the contract result of the hash its credential names (mpp-session-hedera-solana-xrpl.md, clause 1)";
const EXECUTOR =
  "the transfer-executor's read takes the transaction the facilitator names by its id, read as the charge reads its own, and makes no search (x402-exact-hedera.md, rules 15 and 17)";
const EXECUTOR_PLACED =
  "every transaction has its own consensus timestamp, by which the transfer-executor's read places any two (x402-exact-hedera.md, rules 15 and 17)";
const NO_BOTH =
  "a transfer-executor's payment and a channel's opening are contract calls, and an agreement a crypto transfer (x402-exact-hedera.md, rule 17; mpp-session-hedera-solana-xrpl.md, clause 1)";
const SESSION_PLACED =
  "the session's read orders no two transactions of one block, so that an opening in its agreement's block is agreement-unshown (mpp-session-hedera-solana-xrpl.md, clause 1)";
const COUNTED =
  "the read counts an id with no deciding entry unconsumed only by the search for H, which the walk of the mirror's blocks a position starts reads to the head and proves whole: it answers instrument-live only where that search is read whole with no item it could not decode standing, and pending, search-incomplete otherwise (x402-exact-hedera.md, rules 11 and 17; read-status rule 22)";

/** The case of read-status.json whose name begins with `prefix`, stated on both acts. */
function stated(prefix: string, statement: string): Inapplicable {
  const found = READ_STATUS.cases.filter((c) => c.case.startsWith(prefix));
  if (found.length !== 1) throw new Error(`read-status.json has ${found.length} cases beginning "${prefix}"`);
  return { case: found[0]!.case, stated: statement };
}

/** Every case of read-status.json whose name begins with `prefix`, stated on both acts. */
function statedAll(prefix: string, count: number, statement: string): Inapplicable[] {
  const found = READ_STATUS.cases.filter((c) => c.case.startsWith(prefix));
  if (found.length !== count) throw new Error(`read-status.json has ${found.length} cases beginning "${prefix}", not ${count}`);
  return found.map((c) => ({ case: c.case, stated: statement }));
}

/** `more`, less each case and act `listed` already states: a case is declared once on each act. */
function beside(listed: readonly Inapplicable[], more: readonly Inapplicable[]): Inapplicable[] {
  return more.flatMap((d) => {
    const acts = (d.acts ?? ACTS).filter((act) => !listed.some((x) => x.case === d.case && (x.acts ?? ACTS).includes(act)));
    return acts.length === 0 ? [] : [{ ...d, acts }];
  });
}

/** The charge's declarations, by reason and by the case's words, before those of its search. */
const chargeLedger: Inapplicable[] = [
  ...answering("below-mark", BELOW),
  ...beside(answering("below-mark", BELOW), answering("not-found", NOT_FOUND)),
  stated("an act read at the finality asked for, below the final mark", ONE_MARK),
  stated("a value unconsumed at the final mark and consumed at the latest head", ONE_MARK),
  stated("a value whose validity passed, unconsumed at the final mark and consumed at the latest head", ONE_MARK),
  stated("a read that did not read the value at the latest head", ONE_MARK),
  stated("a value read consumed whose transaction the search has not found", NAMES_IT),
  ...statedAll("a read with no means to read the single-use value", 4, HOLDS_ID),
  stated("a payment act carrying H that transferred zero", ZERO),
  stated("an act carrying H that transferred zero", ZERO),
  stated("the settled act's answer names every foreign item", UNDER_ID),
  ...statedAll("an act the read cannot place against the position given", 3, PLACED),
  stated("a transaction that consumed the value at or before the position given, the search for H read whole through a listing", WALKED),
];

/**
 * The charge's declarations: those of its ledger, then the two cases that answer `instrument-live` on a search not read
 * whole, or beside an item it could not decode, whose id the read counts unconsumed only from that search (read-status
 * rules 22 and 28), each case and act stated once.
 */
const charge: Inapplicable[] = [
  ...chargeLedger,
  ...beside(chargeLedger, [
    stated("instrument-live is answered before search-incomplete", COUNTED),
    stated("instrument-live is answered before an item the search could not decode", COUNTED),
  ]),
];

/** The lcp method's Hedera rail: the charge's declarations, each stated by the method's profile (mpp-method-lcp.md). */
const lcpCharge: Inapplicable[] = charge.map((d) => ({ ...d, stated: d.stated.replace(/\(x402-exact-hedera\.md, rules? [^)]*\)/, "(mpp-method-lcp.md, rules 21 and 24)") }));

const M = JSON.parse(readFileSync(new URL("../../../vectors/mpp-method-lcp-hedera.json", import.meta.url), "utf8"));
const MC = JSON.parse(readFileSync(new URL("../../../vectors/mpp-method-lcp.json", import.meta.url), "utf8"));
let lcpRef: Promise<LcpHederaRef> | undefined;
/** The reference `chargeLcpHedera.reference` gives for the file's credential under the challenge it answers. */
function lcpReference(): Promise<LcpHederaRef> {
  lcpRef ??= (async () => {
    const header = MC.credentials.transaction.header as string;
    const wire = JSON.parse(Buffer.from(header.replace(/^Payment /, ""), "base64url").toString("utf8")) as MppCredential<MppChallenge>;
    const ref = await chargeLcpHedera.reference({ ...wire, payload: { type: "transaction", transaction: M.accepted[0].transactionBase64 } }, wire.challenge);
    if ("refused" in ref) throw new Error(ref.code);
    return ref;
  })();
  return lcpRef;
}

/**
 * A form that states each case its declaration names, and runs every other; `reached` where its read gives, on a
 * `pending` answer of a search read whole, the position it reached, the head, and holds the position to the ledger by
 * its block's hash (x402-exact-hedera.md, rule 13).
 */
function declared(
  subject: DeclaredForm["form"]["subject"],
  arrange: DeclaredForm["form"]["arrange"],
  inapplicable: readonly Inapplicable[],
  reached?: true,
): DeclaredForm {
  return {
    form: {
      subject,
      arrange: (c, act) => {
        const d = inapplicable.find((x) => x.case === c.case && (x.acts === undefined || x.acts.includes(act)));
        return d === undefined ? arrange(c, act) : { inapplicable: d.stated };
      },
      ...(reached === undefined ? {} : { reached, ties: true }),
    },
    inapplicable,
  };
}

export const forms: readonly DeclaredForm[] = [
  declared(
    "x402/exact/hedera",
    (c, act) => {
      const m = new Mapping();
      try {
        const { reader, query, credits, duration, position } = x402Mirror(c, act, m);
        return { run: async () => back(await hederaStatus(stating(lasting(crediting(REF, credits), duration), position), reader, query as never), m) };
      } catch (e) {
        if (e instanceof Cannot) return { inapplicable: e.message };
        throw e;
      }
    },
    charge,
    true,
  ),
  declared(
    "mpp/charge/lcp/hedera",
    (c, act) => {
      const m = new Mapping();
      try {
        const { reader, query, credits, duration, position } = x402Mirror(c, act, m);
        return {
          run: async () =>
            back(await chargeLcpHedera.status(stating(lasting(crediting(await lcpReference(), credits), duration), position), reader, query as never), m),
        };
      } catch (e) {
        if (e instanceof Cannot) return { inapplicable: e.message };
        throw e;
      }
    },
    lcpCharge,
    true,
  ),
  declared("x402/exact/hedera/transfer-executor", (c, act) => ({ run: () => executorRun(c, act) }), [
    stated("at coverage none, a lookup read whole beside an item the search could not decode", EXECUTOR),
    stated("at coverage none, the agreement's own transaction below the final mark", BELOW),
    stated("at coverage none, the agreement's own transaction in the block of the transaction the reference names, which the read cannot order there", EXECUTOR_PLACED),
    stated("at coverage none, one transaction that holds both the agreement and the payment", NO_BOTH),
  ]),
  declared(
    "mpp/session/hedera/stock",
    (c, act) => {
      try {
        const { ref, reader, query, m } = sessionRead(c, act);
        return { run: async () => sessionBack(await hederaStockStatus(ref, reader, query as never), m) };
      } catch (e) {
        if (e instanceof Cannot) return { inapplicable: e.message };
        throw e;
      }
    },
    [
      ...answering("below-mark", BELOW),
      ...answering("instrument-live", SESSION),
      ...answering("instrument-unused", SESSION),
      stated("at coverage none, a lookup read whole beside an item the search could not decode", SESSION_SEARCH),
      stated("at coverage none, the agreement's own transaction below the final mark", BELOW),
      stated("at coverage none, the agreement's own transaction in the block of the transaction the reference names, before it", SESSION_PLACED),
      stated("at coverage none, the agreement's own transaction in the block of the transaction the reference names, after it", SESSION_PLACED),
      stated("at coverage none, one transaction that holds both the agreement and the payment", NO_BOTH),
    ],
  ),
];
