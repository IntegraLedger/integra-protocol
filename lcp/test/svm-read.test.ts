// Runs vectors/svm-read.json: the Solana read's own rules, each row a constructed ledger read through the pairing's
// `status`. The transactions are legacy wire transactions this file encodes (Solana's documented message layout: the
// header's three counts, the compact-u16 key list, the recent blockhash, the compiled instructions); the reader answers
// as the JSON-RPC methods it stands for document their results (getSignaturesForAddress newest first, `before`
// exclusive, its memo rendered `[length] text`; getTransaction with `meta.err`, the token balances and the inner
// instructions; isBlockhashValid with its context slot; getFirstAvailableBlock; getAccountInfo of a nonce account).
// A row names its transactions by id and its keys by role; the answer is put back in those names, slots as decimal
// strings. A position writes its `for` as `ref` and its `check` as `sealed`: this file puts in
// the reference's digest and the position's check for a position a row gives, and writes an answer's back so only where
// each is the reference's and the position's own. A row's `asks` holds what the read must and must not call. A row's
// reader may stand for a load-balanced endpoint whose nodes differ (`behind`), for a node that does not hold the
// signature a page is asked below (`emptyFrom`), for a node whose history begins at a slot (`floor`), for a rate limit
// (`failFrom`, `lookupFailFrom`), or for a reader whose page is out of its form (`malformedFrom`).
import { readFileSync } from "node:fs";
import { base58 } from "@scure/base";
import { describe, expect, it } from "vitest";
import { BINDINGS, type AtrHash } from "../src/index.js";
import { checkOf, forOf, type SvmCursor, type SvmLanded, type SvmReader, type SvmRef, type SvmSignature, type SvmStatus } from "../src/internal/svm-read.js";
import { decodeSvmTx, svmDigest } from "../src/internal/svm.js";
import { rowsOf } from "./rows.js";
import { blockhashAt, chainOf, slotsFrom, untilWalked } from "./svm-chain.js";

const V = JSON.parse(readFileSync(new URL("../vectors/svm-read.json", import.meta.url), "utf8"));

type Role = "feePayer" | "payer" | "payee" | "other" | "mint" | "payerToken" | "payeeToken" | "otherToken" | "channel" | "nonceAccount";
interface Tx {
  id: string;
  signer?: "payer" | "payee" | "other";
  to?: "payee" | "other" | "none";
  asset?: "token" | "sol";
  amount?: string;
  memo?: "H" | "H-upper" | "none";
  kind?: "transfer" | "channel";
  inner?: boolean;
  nonce?: boolean;
  blockhash?: "own" | "other";
  /**
   * Where the node holds it; `undecodable`, its wire one that does not decode; `malformed`, held at `finalized` and
   * answered out of the reader's form, its slot a number, as a reader that does not convert the RPC's integer gives it;
   * `dropped`, listed, and found by neither lookup, as a node that does not hold what its listing names answers.
   */
  at: "finalized" | "confirmed" | "missing" | "undecodable" | "malformed" | "dropped";
  err?: unknown;
  slot: number;
  listed?: "payer" | "feePayer" | "none";
  /** The token balances name no owner, as a node that omits `owner` gives them. */
  ownerless?: boolean;
  /** A second signer beside the fee payer and `signer`, neither the buyer nor the payee. */
  cosigned?: boolean;
}
interface Row {
  case: string;
  rules: string;
  pairing: string;
  /**
   * `message`: the message presented, its id and its blockhash; `unsigned`: the same with its fee payer's signature slot
   * empty, as a buyer presents an x402 Solana payment its settler signs as fee payer, so the reference names no
   * transaction; `transaction`: a transaction alone; `nonce`: a durable-nonce message. `position`: the position at issue
   * the option states, as the reference carries it, its slot as a decimal string and that slot's blockhash.
   * `agreement`: at coverage `none`, the one the challenge states, its transaction by its id in `txs`, or a position.
   */
  ref: {
    holds: "message" | "unsigned" | "transaction" | "nonce";
    tx: string;
    digestOf?: string;
    position?: { number: string; hash: string };
    agreement?: { transaction: string } | { position: { number: string; hash: string } };
  };
  query: { act: "payment" | "agreement"; finality: string; search?: Record<string, unknown>; others?: string[] };
  txs: Tx[];
  reader: {
    firstAvailableBlock: number;
    finalized: number;
    confirmed: number;
    /**
     * The chain of finalized blocks the walk reads: one block at each slot from `from` to `finalized` but those
     * `skipped`, each transaction the node holds at `finalized` in the block at its slot, in the order of `txs`; `base`, the slot of the block
     * whose blockhash is the presented message's, absent where no block's is. Absent, the row's read walks no block.
     */
    chain?: { from: number; base?: number; skipped?: number[] };
    /** The slot whose block is answered out of the reader's form, its slot a number. */
    malformedBlock?: number;
    nonceMoved?: boolean;
    filler?: number;
    /** The most signatures a page of `getSignaturesForAddress` holds, where an endpoint pages shorter than it is asked. */
    page?: number;
    /** The page of `getSignaturesForAddress`, counted from 1, from which the node fails the call. */
    failFrom?: number;
    /**
     * The page of `getSignaturesForAddress`, counted from 1, from which a page asked with `before` lists nothing, as a
     * node that does not hold that signature answers below Agave 4.0.0 (`get_confirmed_signatures_for_address2`).
     */
    emptyFrom?: number;
    /**
     * The page of `getSignaturesForAddress`, counted from 1, from which the answer is out of the reader's form: each
     * entry's slot a number, as a reader that does not convert the RPC's integer gives it.
     */
    malformedFrom?: number;
    /** The `getTransaction` call, counted from 1, from which the node fails the call, as a rate limit does. */
    lookupFailFrom?: number;
    /**
     * The `confirmed` slot of a node of the endpoint's pool that is behind the others: it answers each page of
     * `getSignaturesForAddress` asked with a `minContextSlot` at or below that slot, listing no signature above it; a
     * node that has reached a higher one answers the others.
     */
    behind?: number;
    /**
     * The first slot the node that answers `getSignaturesForAddress` holds, with no long-term storage: it lists no
     * signature below it, as Agave's `get_confirmed_signatures_for_address2` stops at its first available block.
     */
    floor?: number;
  };
  asks?: { never?: string[]; signaturesOf?: string[] };
  expect: unknown;
}

const key = (b: number): string => base58.encode(new Uint8Array(32).fill(b));
const KEYS: Record<Role, string> = {
  feePayer: key(1),
  payer: key(2),
  payee: key(3),
  other: key(4),
  mint: key(5),
  payerToken: key(6),
  payeeToken: key(7),
  otherToken: key(8),
  channel: key(9),
  nonceAccount: key(10),
};
const NONCE_VALUE = key(11);
/** The position at issue at slot 1,000, with that slot's constructed blockhash (`blockhashAt`). */
const AT_1000 = { number: "1000", hash: blockhashAt(1000n) };
/** A program of the signer's whose call runs a transfer as an inner instruction. */
const WRAPPER = key(20);
const BLOCKHASH = key(12);
/** A signer that is neither the buyer nor the payee, beside another such signer. */
const COSIGNER = key(14);
const OTHER_BLOCKHASH = key(13);
const H = V.fixed.H as AtrHash;
const MEMO_TEXT = `lcp:sha256:${H}`;
const PROGRAMS = {
  token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  memo: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  system: "11111111111111111111111111111111",
  channels: "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX",
  recentBlockhashes: "SysvarRecentB1ockHashes11111111111111111111",
};
/** The signature, and so the transaction id, of a transaction by its row id. */
const sigOf = (id: string): string => {
  const b = new Uint8Array(64);
  new TextEncoder().encode(id).forEach((x, i) => (b[i] = x));
  b[63] = 1;
  return base58.encode(b);
};

function compact(n: number): number[] {
  const out: number[] = [];
  for (;;) {
    if (n < 0x80) return [...out, n];
    out.push((n & 0x7f) | 0x80);
    n >>= 7;
  }
}
function u64(v: bigint): number[] {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return [...b];
}
type Ix = { program: string; accounts: string[]; data: number[] };

/**
 * A legacy wire: the fee payer and the signers first, then the writable keys, then the read-only ones in first use; the
 * fee payer's signature slot holds the transaction's id, the others zero.
 */
function wire(signers: string[], ixs: Ix[], blockhash: string, id: string): { wire: Uint8Array; keys: string[] } {
  const keys = [KEYS.feePayer, ...signers];
  for (const k of [KEYS.payerToken, KEYS.payeeToken, KEYS.otherToken, KEYS.channel, KEYS.nonceAccount, KEYS.payee, KEYS.other]) {
    if (!keys.includes(k) && ixs.some((ix) => ix.accounts.includes(k))) keys.push(k);
  }
  const writable = keys.length;
  for (const ix of ixs) for (const k of [...ix.accounts, ix.program]) if (!keys.includes(k)) keys.push(k);
  const message = [
    1 + signers.length,
    0,
    keys.length - writable,
    ...compact(keys.length),
    ...keys.flatMap((k) => [...base58.decode(k)]),
    ...base58.decode(blockhash),
    ...compact(ixs.length),
    ...ixs.flatMap((ix) => [keys.indexOf(ix.program), ...compact(ix.accounts.length), ...ix.accounts.map((a) => keys.indexOf(a)), ...compact(ix.data.length), ...ix.data]),
  ];
  const slots = [...base58.decode(sigOf(id)), ...new Uint8Array(64 * signers.length)];
  return { wire: Uint8Array.from([1 + signers.length, ...slots, ...message]), keys };
}

/** A row's transaction: its instructions, as landed with the balances and inner instructions getTransaction gives. */
function landedOf(t: Tx): { landed: SvmLanded; memo: string | null } {
  const signer = KEYS[t.signer ?? "payer"];
  const to = t.to ?? "payee";
  const amount = BigInt(t.amount ?? "5");
  const ixs: Ix[] = [];
  if (t.nonce) ixs.push({ program: PROGRAMS.system, accounts: [KEYS.nonceAccount, PROGRAMS.recentBlockhashes, signer], data: [4, 0, 0, 0] });
  let transfer: Ix | undefined;
  if (to !== "none" && (t.kind ?? "transfer") === "transfer") {
    transfer =
      t.asset === "sol"
        ? { program: PROGRAMS.system, accounts: [signer, KEYS[to]], data: [2, 0, 0, 0, ...u64(amount)] }
        : { program: PROGRAMS.token, accounts: [KEYS.payerToken, KEYS.mint, to === "payee" ? KEYS.payeeToken : KEYS.otherToken, signer], data: [12, ...u64(amount), 6] };
  }
  if (t.kind === "channel") {
    const recipients = to === "none" ? [] : [KEYS[to]];
    ixs.push({
      program: PROGRAMS.channels,
      accounts: [signer, KEYS.feePayer, KEYS.payee, KEYS.mint, signer, KEYS.channel],
      data: [1, ...u64(7n), ...u64(amount), 0, 0, 0, 0, ...u64(0n), recipients.length, 0, 0, 0, ...recipients.flatMap((r) => [...base58.decode(r), 0x10, 0x27])],
    });
  }
  // An inner transfer runs under the transaction's first instruction, a program call of the signer's.
  if (transfer !== undefined && !t.inner) ixs.push(transfer);
  if (transfer !== undefined && t.inner) ixs.push({ program: WRAPPER, accounts: [...transfer.accounts, transfer.program], data: [9] });
  const memo = t.memo === "none" ? null : t.memo === "H-upper" ? `lcp:sha256:0x${H.slice(2).toUpperCase()}` : MEMO_TEXT;
  if (memo !== null) ixs.push({ program: PROGRAMS.memo, accounts: [], data: [...new TextEncoder().encode(memo)] });
  const blockhash = t.nonce ? NONCE_VALUE : t.blockhash === "other" ? OTHER_BLOCKHASH : BLOCKHASH;
  const built = wire(t.cosigned ? [signer, COSIGNER] : [signer], ixs, blockhash, t.id);
  const index = (k: string) => built.keys.indexOf(k);
  const inner =
    transfer !== undefined && t.inner
      ? [{ index: ixs.findIndex((ix) => ix.data[0] === 9), program: index(transfer.program), accounts: transfer.accounts.map(index), data: Uint8Array.from(transfer.data) }]
      : [];
  const post = [
    { account: index(KEYS.payerToken), mint: KEYS.mint, owner: KEYS.payer },
    { account: index(KEYS.payeeToken), mint: KEYS.mint, owner: KEYS.payee },
    { account: index(KEYS.otherToken), mint: KEYS.mint, owner: KEYS.other },
  ]
    .filter((b) => b.account >= 0)
    .map(({ owner, ...b }) => (t.ownerless ? b : { ...b, owner }));
  return {
    landed: { wire: built.wire, err: t.err ?? null, slot: BigInt(t.slot), loaded: { writable: [], readonly: [] }, inner, post },
    memo: memo === null ? null : `[${memo.length}] ${memo}`,
  };
}

/**
 * An answer with a position, in the row's terms: its `for`, where it is the reference's, written `ref`,
 * and its `check`, where it is the check of the position's members, written `sealed`; any other value stays as it is.
 */
function sealedAs(a: SvmStatus, ref: SvmRef): SvmStatus {
  if (a.state !== "pending" || a.search === undefined) return a;
  const s = a.search as SvmCursor;
  const search = {
    ...s,
    ...(s.for === forOf(ref) ? { for: "ref" } : {}),
    ...(s.check !== undefined && s.check === checkOf(s) ? { check: "sealed" } : {}),
  };
  return { ...a, search };
}

/** The answer in the row's names: transaction ids, key roles, slots as decimal strings. */
function named(a: unknown, ids: Map<string, string>): unknown {
  const roles = new Map<string, string>(Object.entries(KEYS).map(([r, k]) => [k, r]));
  return JSON.parse(
    JSON.stringify(a, (_, x) => (typeof x === "bigint" ? x.toString() : x)),
    (_, x) => (typeof x === "string" ? (ids.get(x) ?? roles.get(x) ?? x) : x),
  );
}

async function run(row: Row): Promise<{ answer: unknown; asked: string[] }> {
  const asked: string[] = [];
  const ids = new Map<string, string>();
  const held = new Map<string, { landed: SvmLanded | "undecodable"; at: Tx["at"] }>();
  const listings: Record<"payer" | "feePayer", SvmSignature[]> = { payer: [], feePayer: [] };
  for (const t of row.txs) {
    const sig = sigOf(t.id);
    ids.set(sig, t.id);
    const { landed, memo } = landedOf(t);
    held.set(sig, { landed: t.at === "undecodable" ? "undecodable" : landed, at: t.at });
    const listed = t.listed ?? "payer";
    if (listed !== "none" && t.at !== "missing") listings[listed].push({ signature: sig, slot: BigInt(t.slot), memo });
  }
  // Filler signatures of the buyer's account with no memo, newer than every row's transaction.
  for (let i = 0; i < (row.reader.filler ?? 0); i++) {
    const sig = sigOf(`f${i}`);
    ids.set(sig, `f${i}`);
    listings.payer.push({ signature: sig, slot: BigInt(5000 + (row.reader.filler ?? 0) - i), memo: null });
  }
  for (const l of Object.values(listings)) l.sort((x, y) => (x.slot > y.slot ? -1 : x.slot < y.slot ? 1 : 0));
  const r = row.reader;
  const nonceData = (moved: boolean) => {
    const data = new Uint8Array(80);
    data.set([1, 0, 0, 0, 1, 0, 0, 0]);
    data.set(base58.decode(moved ? OTHER_BLOCKHASH : NONCE_VALUE), 40);
    return data;
  };
  const inBlocks = new Map<bigint, SvmLanded[]>();
  for (const t of row.txs) {
    const h = held.get(sigOf(t.id));
    if (h?.at === "finalized" && typeof h.landed === "object") inBlocks.set(BigInt(t.slot), [...(inBlocks.get(BigInt(t.slot)) ?? []), h.landed]);
  }
  const c = r.chain;
  const blocks = chainOf(
    c === undefined ? [] : slotsFrom(BigInt(c.from), BigInt(r.finalized)).filter((s) => !(c.skipped ?? []).includes(Number(s))),
    inBlocks,
    new Map(c?.base === undefined ? [] : [[BigInt(c.base), BLOCKHASH]]),
  );
  const reader: SvmReader = {
    network: V.fixed.network,
    transaction: async (sig, commitment) => {
      asked.push(`getTransaction ${ids.get(sig) ?? sig} ${commitment}`);
      if (r.lookupFailFrom !== undefined && asked.filter((a) => a.startsWith("getTransaction")).length >= r.lookupFailFrom) {
        throw new Error("rate limited");
      }
      const h = held.get(sig);
      if (h === undefined || h.at === "missing" || h.at === "dropped" || (commitment === "finalized" && h.at === "confirmed")) {
        return { notFound: true };
      }
      if (h.at === "malformed") return { ...(h.landed as SvmLanded), slot: Number((h.landed as SvmLanded).slot) } as never;
      return h.landed === "undecodable" ? ({ wire: Uint8Array.of(0xff), err: null, loaded: { writable: [], readonly: [] }, inner: [] } as SvmLanded) : h.landed;
    },
    signatures: async (address, page) => {
      const who = address === KEYS.payer ? "payer" : address === KEYS.feePayer ? "feePayer" : address;
      asked.push(`getSignaturesForAddress ${who}`);
      const n = asked.filter((a) => a.startsWith("getSignaturesForAddress")).length;
      if (r.failFrom !== undefined && n >= r.failFrom) throw new Error("rate limited");
      if (r.emptyFrom !== undefined && n >= r.emptyFrom && page.before !== undefined) return [];
      let list = who === "payer" ? listings.payer : who === "feePayer" ? listings.feePayer : [];
      if (r.behind !== undefined && (page.minContextSlot ?? 0n) <= BigInt(r.behind)) list = list.filter((e) => e.slot <= BigInt(r.behind!));
      if (r.floor !== undefined) list = list.filter((e) => e.slot >= BigInt(r.floor!));
      if (page.before !== undefined) list = list.slice(list.findIndex((e) => e.signature === page.before) + 1);
      list = list.slice(0, r.page ?? page.limit);
      if (r.malformedFrom !== undefined && n >= r.malformedFrom) return list.map((e) => ({ ...e, slot: Number(e.slot) })) as never;
      return list;
    },
    slot: async (commitment) => BigInt(commitment === "finalized" ? r.finalized : r.confirmed),
    block: async (slot, details) => {
      asked.push(`getBlock ${slot}${details === undefined ? "" : ` ${details}`}`);
      if (r.chain === undefined) throw new Error("the row's chain holds no block");
      return r.malformedBlock === Number(slot) ? ({ ...(await blocks(slot)), slot: Number(slot) } as never) : blocks(slot);
    },
    firstAvailableBlock: async () => BigInt(r.firstAvailableBlock),
    account: async (_a, commitment) => ({
      slot: BigInt(commitment === "finalized" ? r.finalized : r.confirmed),
      value: { owner: PROGRAMS.system, data: nonceData(r.nonceMoved === true) },
    }),
  };
  const base = { network: V.fixed.network, payer: KEYS.payer, payee: KEYS.payee, h: H, feePayer: KEYS.feePayer };
  const own = row.txs.find((t) => t.id === (row.ref.digestOf ?? row.ref.tx));
  const digestOf = async (t: Tx | undefined) => {
    const tx = decodeSvmTx(landedOf(t ?? { id: row.ref.tx, at: "missing", slot: 0 }).landed.wire);
    if ("refused" in tx) throw new Error(tx.code);
    return svmDigest(tx);
  };
  const at = row.ref.position;
  const agreed = row.ref.agreement;
  const stated = {
    ...base,
    ...(at === undefined ? {} : { position: { number: BigInt(at.number), hash: at.hash } }),
    ...(agreed === undefined
      ? {}
      : { agreement: "transaction" in agreed ? { transaction: sigOf(agreed.transaction) } : { position: { number: BigInt(agreed.position.number), hash: agreed.position.hash } } }),
  };
  const ref: SvmRef =
    row.ref.holds === "transaction"
      ? { ...stated, transaction: sigOf(row.ref.tx) }
      : row.ref.holds === "nonce"
        ? { ...stated, digest: await digestOf(own), nonce: { account: KEYS.nonceAccount, value: NONCE_VALUE } }
        : row.ref.holds === "unsigned"
          ? { ...stated, digest: await digestOf(own), blockhash: BLOCKHASH }
          : { ...stated, transaction: sigOf(row.ref.tx), digest: await digestOf(own), blockhash: BLOCKHASH };
  const entry = BINDINGS.find((e) => e.id === row.pairing)!;
  const status = (entry as unknown as { status: (r: SvmRef, rd: SvmReader, q: unknown) => Promise<SvmStatus> }).status;
  const given =
    row.query.search === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(row.query.search).map(([k, v]) => [
            k,
            k === "before" || k === "to" || k === "head"
              ? sigOf(v as string)
              : k === "met"
                ? (v as string[]).map(sigOf)
                : k === "above"
                  ? (v as { signature: string; slot: string }[]).map((a) => ({ ...a, signature: sigOf(a.signature) }))
                  : k === "for" && v === "ref"
                    ? forOf(ref)
                    : v,
          ]),
        );
  // A position the row gives sealed: its check written over its members as the read writes it.
  const search = given !== undefined && given["check"] === "sealed" ? { ...given, check: checkOf(given as SvmCursor) } : given;
  const query = {
    ...row.query,
    ...(search === undefined ? {} : { search }),
    ...(row.query.others === undefined ? {} : { others: row.query.others.map((id) => ({ transaction: sigOf(id) })) }),
  };
  // Read again with the position each answer gives while the walk's pass is in progress, as a caller does.
  const answers = await untilWalked((at) => status(ref, reader, at === undefined ? query : { ...query, search: at }), search);
  return { answer: named(sealedAs(answers.at(-1)!, ref), ids), asked };
}

describe("svm-read.json: the Solana read's own rules", () => {
  for (const row of rowsOf<Row>(V.rows, "svm-read.json rows", { exact: 72 })) {
    it(`${row.case} (${row.rules})`, async () => {
      const { answer, asked } = await run(row);
      expect(answer).toEqual(row.expect);
      for (const call of row.asks?.never ?? []) expect(asked.filter((a) => a.startsWith(call)), `never ${call}`).toEqual([]);
      if (row.asks?.signaturesOf !== undefined) {
        expect([...new Set(asked.filter((a) => a.startsWith("getSignaturesForAddress")).map((a) => a.split(" ")[1]))]).toEqual(row.asks.signaturesOf);
      }
    });
  }

  it("asks the block an agreement settled by for its blockhash alone, with no transaction", async () => {
    const row = (V.rows as Row[]).find((r) => r.case.startsWith("at coverage none, the stock session's named opening, which carries no H, after the agreement"))!;
    const { asked } = await run(row);
    expect(asked.filter((a) => a.startsWith("getBlock "))).toEqual(["getBlock 1000 none"]);
  });
});

describe("the Solana read: a listing that ends above the position at issue (read-status rules 18 and 25)", () => {
  // A node lists the buyer's signatures only down to the end of what it holds, above the position at issue: its first
  // available block, or the account's first transaction. The read held its listing there, on every call, so that it
  // never walked the chain's blocks, and answered `search-incomplete` for ever for an account created after the
  // position. The listing only finds, and proves nothing wherever it ends: the read walks.
  const fresh = (txs: Tx[], query: Row["query"] = { act: "payment", finality: "finalized" }): Row => ({
    case: "a buyer's account first funded after the position at issue, the payment presented not landed",
    rules: "the Solana read's search and its walk; read-status 18, 25",
    pairing: "x402/exact/solana",
    ref: { holds: "message", tx: "p0", position: { number: "1005", hash: blockhashAt(1005n) } },
    query,
    txs,
    reader: { firstAvailableBlock: 0, finalized: 1160, confirmed: 1160, chain: { from: 990, base: 1000 } },
    expect: undefined,
  });
  const none = { memo: "none", to: "none", at: "finalized" } as const;
  const FAILED = { state: "failed", reason: "instrument-unused", finality: "finalized", through: "1160", foreign: [] };

  it("an account with no transaction at all, whose listing is empty: the walk proves the message landed nowhere", async () => {
    expect((await run(fresh([]))).answer).toEqual(FAILED);
  });

  it("a handle whose head the node no longer lists, as one whose history has moved past it: its listing ends where the node's does, and the walk goes on", async () => {
    const txs: Tx[] = [{ id: "o1", ...none, slot: 1050 }, { id: "o2", ...none, slot: 1060 }];
    expect((await run(fresh(txs, { act: "payment", finality: "finalized", search: { head: "o0", for: "ref", check: "sealed" } }))).answer).toEqual(FAILED);
  });
});

describe("the Solana read: the listing reads the position's own slot whole (read-status rule 16)", () => {
  it("an act in the position's slot, first on the page after the one that reaches that slot, is found: settled, wherever it lies", async () => {
    const row: Row = {
      case: "999 signatures above the position, then two in its own slot, the second the act's",
      rules: "the Solana read's search; read-status 16",
      pairing: "x402/exact/solana",
      ref: { holds: "unsigned", tx: "t1", position: AT_1000 },
      query: { act: "payment", finality: "finalized" },
      txs: [
        { id: "o1", memo: "none", to: "none", at: "finalized", slot: 1000 },
        { id: "t1", at: "finalized", slot: 1000 },
        { id: "o0", memo: "none", to: "none", at: "finalized", slot: 900 },
      ],
      // No block is read: the walk would look below the position for the message's blockhash, and meet the act there.
      reader: { firstAvailableBlock: 0, finalized: 1100, confirmed: 1100, filler: 999 },
      expect: undefined,
    };
    expect((await run(row)).answer).toMatchObject({ state: "settled", transaction: "t1", position: "1000" });
  });
});

describe("the Solana read: a failed answer states the search's fixed end as through (read-status rule 25)", () => {
  // The call that first shows that the message presented can no longer land fixes the search's end at its own latest
  // head. A later call ends a pass an earlier call began, while `confirmed`, the latest head, runs ahead of
  // `finalized`, as it does on a live node by about 32 slots: the walk waits for the blocks up to it to be final, and
  // reads no block above it once the chain's head has run on.
  it("the end is the latest head of the call that shows the window read, not the head its pass began at; and once final, the walk reads to it alone", async () => {
    const row = (V.rows as Row[]).find((r) => r.case.startsWith("a walk the handle carries reads on from its next block"))!;
    const ahead = { ...row, reader: { ...row.reader, confirmed: 1171 } };
    const held = (await run(ahead)).answer as { search: Record<string, unknown> };
    expect(held).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { top: { slot: "1151" }, end: "1171" } });
    const on = { ...row, query: { ...row.query, search: held.search }, reader: { ...row.reader, finalized: 1180, confirmed: 1180 } };
    const { answer, asked } = await run(on);
    expect(answer).toEqual({ state: "failed", reason: "instrument-unused", finality: "finalized", through: "1171", foreign: [] });
    expect(asked.filter((a) => a.startsWith("getBlock")).map((a) => Number(a.split(" ")[1]))).toEqual(Array.from({ length: 20 }, (_, i) => 1171 - i));
  });
});

describe("the Solana read: a candidate's lookup answered out of the reader's form ends the pass (read-status rule 19)", () => {
  // Such a lookup was taken as an item the search could not decode: the pass read on past it and its handle carried it,
  // so no later call read it again, and an act whose lookup a node once answered out of form was never settled on.
  const row = (at: Tx["at"], search?: Row["query"]["search"], newer = false): Row => ({
    case: "a candidate whose lookup the node answers out of the reader's form, then in it",
    rules: "the Solana read's search; read-status 19",
    pairing: "x402/exact/solana",
    ref: { holds: "transaction", tx: "p0" },
    query: { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) },
    txs: [
      { id: "t1", at, slot: 1010 },
      { id: "o0", memo: "none", to: "none", at: "finalized", slot: 900 },
      ...(newer ? [{ id: "o2", memo: "none" as const, to: "none" as const, at: "finalized" as const, slot: 1050 }] : []),
    ],
    reader: { firstAvailableBlock: 0, finalized: 1100, confirmed: 1120 },
    expect: undefined,
  });

  // read-status rule 19: the candidate is the first signature the pass lists, so the lookup ended the search at the
  // handle the call began from, and the answer is unreadable by its reason; the read answered pending there.
  it("is unreadable, unparseable, where the candidate is the first signature the call lists, and the next call, whose lookup the node answers in its form, settles on it", async () => {
    expect((await run(row("malformed"))).answer).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect((await run(row("finalized"))).answer).toMatchObject({ state: "settled", transaction: "t1", finality: "finalized" });
  });

  it("holds the pass at the candidate once the pass listed a signature before it, and the next call, whose lookup the node answers in its form, settles on it", async () => {
    const first = (await run(row("malformed", undefined, true))).answer as { search?: Record<string, string | string[]> };
    expect(first).toEqual({ state: "pending", reason: "search-incomplete", search: { head: "o2", before: "o2", for: "ref", check: "sealed" }, rangeLeft: true, foreign: [] });
    expect((await run(row("finalized", first.search, true))).answer).toMatchObject({ state: "settled", transaction: "t1", finality: "finalized" });
  });

  // read-status rule 19: a lookup the node always answers out of its form, which the call before met after it moved the
  // search on, ends the search at the handle the next call begins from: the read answered pending there on every call.
  it("is unreadable, unparseable, at the handle a call moved the search on to, where the candidate's lookup is out of form on every call", async () => {
    const first = (await run(row("malformed", undefined, true))).answer as { search?: Record<string, string | string[]> };
    expect(first).toMatchObject({ state: "pending", search: { head: "o2", before: "o2" } });
    expect((await run(row("malformed", first.search, true))).answer).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

describe("the Solana read: the named transaction's lookup, made before the search, moves it nowhere (read-status rule 19)", () => {
  // The transaction the reference names is looked up before the search, and the search's first page the node fails, as
  // a rate limit does. The read held the search pending at its start where the lookup found a transaction, call after
  // call, whatever that transaction decided.
  const row = (tx: string, txs: Tx[] = [{ id: "t1", at: "finalized", slot: 1050 }]): Row => ({
    case: "the named transaction, then the search's first page the node fails",
    rules: "the Solana read's search; read-status 19",
    pairing: "x402/exact/solana",
    ref: { holds: "transaction", tx, position: AT_1000 },
    query: { act: "payment", finality: "finalized" },
    txs,
    reader: { firstAvailableBlock: 0, finalized: 1100, confirmed: 1120, failFrom: 1 },
    expect: undefined,
  });

  it("answers the act the transaction the caller names is, where the search's first page fails", async () => {
    expect((await run(row("t1"))).answer).toMatchObject({ state: "settled", transaction: "t1", position: "1050", finality: "finalized" });
    // A named transaction the lookup does not find decides nothing: the failure is unreadable by its reason.
    expect((await run(row("p0"))).answer).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  it("is unreadable by the failed page's reason where the named transaction decides nothing, another's signature", async () => {
    expect((await run(row("t2", [{ id: "t2", signer: "other", at: "finalized", slot: 1050 }]))).answer).toEqual({
      state: "unreadable",
      reason: "transport",
      foreign: [],
    });
  });
});

describe("the Solana read: a node that does not hold what a listing named (read-status rule 19)", () => {
  // Each read held the search pending at the handle it began from, on every call: no read was rejected, but the node
  // answered that it does not hold what its own listing, or an earlier one, named, so the reason is history-gap.
  const rowOf = (opens: string) => (V.rows as Row[]).find((r) => r.case.startsWith(opens))!;

  it("a page below the handle's before that lists nothing, at the handle the call before moved the search on to: unreadable, history-gap", async () => {
    const row = rowOf("a node that does not hold the signature a page is asked below lists nothing");
    const first = (await run(row)).answer as { search: Record<string, string> };
    expect(first).toEqual(row.expect);
    // The next call reads the range below the handle's before first, on its first page, which the node that does not
    // hold that signature answers with nothing.
    const next = { ...row, reader: { ...row.reader, emptyFrom: 1 }, query: { ...row.query, search: first.search } };
    expect((await run(next)).answer).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  const dropped = (search?: Row["query"]["search"]): Row => ({
    case: "a candidate the node lists, and that neither lookup finds",
    rules: "the Solana read's search; read-status 19",
    pairing: "x402/exact/solana",
    ref: { holds: "transaction", tx: "p0", position: AT_1000 },
    query: { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) },
    txs: [
      { id: "t1", at: "dropped", slot: 1010 },
      { id: "o0", memo: "none", to: "none", at: "finalized", slot: 900 },
    ],
    reader: { firstAvailableBlock: 0, finalized: 1100, confirmed: 1120 },
    expect: undefined,
  });

  it("a candidate the node lists first and neither lookup finds: unreadable, history-gap", async () => {
    expect((await run(dropped())).answer).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("a transaction in the handle's met that neither lookup finds, with nothing else read past the handle: unreadable, history-gap", async () => {
    expect((await run(dropped({ head: "t1", met: ["t1"], for: "ref", check: "sealed" }))).answer).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
