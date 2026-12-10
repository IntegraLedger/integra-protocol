// The Solana search through a node that serves one page of getSignaturesForAddress a call, as a rate limit makes it:
// each call's second page is refused. A handle holds two ranges, the range below its `before` left to read and the head
// range above its `head`. A pass that read the head range first spent the call's one page there, the head range
// holding nothing new, and the page below `before` was refused at the handle the call began from: the read answered
// `unreadable`, `transport`, at every call after the first, and the search never moved on. Each call must move the
// search on (read-status rule 19): read the range left first, so the call's one page is spent there. And where the head
// range itself needs more pages than a call serves, the search must read on below where it stopped, down to the head an
// earlier call kept, never again through the range it read to the position, or a busy account would never be read to
// its end.
//
// The ledger is constructed: the buyer's listing, newest first, of 2,500 signatures with no memo above the position
// given, the payment carrying H among them where the third page reaches it, and one signature of the buyer's below
// the position, which shows the listing's end. The payment is a legacy wire transaction this file encodes (Solana's
// documented message layout), a `TransferChecked` from the buyer's token account to the payee's and one Memo holding
// H's LCP string, with the token balances `getTransaction` gives.
import { base58 } from "@scure/base";
import { describe, expect, it } from "vitest";
import type { AtrHash } from "../src/core.js";
import { svmStatus, type SvmCursor, type SvmLanded, type SvmReader, type SvmRef, type SvmSignature, type SvmStatus } from "../src/internal/svm-read.js";
import { decodeSvmTx, svmDigest } from "../src/internal/svm.js";
import { chainOf, issuedAt, slotsFrom } from "./svm-chain.js";

const NETWORK = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const H = `0x${"5a".repeat(32)}` as AtrHash;
const MEMO_TEXT = `lcp:sha256:${H}`;
const key = (b: number): string => base58.encode(new Uint8Array(32).fill(b));
const FEE_PAYER = key(1);
const BUYER = key(2);
const PAYEE = key(3);
const MINT = key(5);
const BUYER_TOKEN = key(6);
const PAYEE_TOKEN = key(7);
const BLOCKHASH = key(12);
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const POSITION = 1000n;

/** A distinct signature for the listing's entry `n`. */
function sig(n: number): string {
  const b = new Uint8Array(64).fill(7);
  new DataView(b.buffer).setUint32(0, n + 1);
  return base58.encode(b);
}

function compact(n: number): number[] {
  const out: number[] = [];
  for (;;) {
    if (n < 0x80) return [...out, n];
    out.push((n & 0x7f) | 0x80);
    n >>= 7;
  }
}

/** The payment: the fee payer and the buyer sign; the buyer's token account pays the payee's, and one Memo carries H. */
function payment(signature: string): { wire: Uint8Array; keys: string[] } {
  const keys = [FEE_PAYER, BUYER, BUYER_TOKEN, PAYEE_TOKEN, MINT, TOKEN, MEMO];
  const amount = new Uint8Array(8);
  new DataView(amount.buffer).setBigUint64(0, 1000n, true);
  const memo = [...new TextEncoder().encode(MEMO_TEXT)];
  const message = [
    2, 0, 3,
    ...compact(keys.length),
    ...keys.flatMap((k) => [...base58.decode(k)]),
    ...base58.decode(BLOCKHASH),
    ...compact(2),
    keys.indexOf(TOKEN), ...compact(4), 2, 4, 3, 1, ...compact(10), 12, ...amount, 6,
    keys.indexOf(MEMO), ...compact(0), ...compact(memo.length), ...memo,
  ];
  return { wire: Uint8Array.from([...compact(2), ...base58.decode(signature), ...new Uint8Array(64), ...message]), keys };
}

/** The listing, newest first: 2,500 signatures with no memo, the payment at `at` among them where given, and one below the position. */
function listingOf(at?: number): SvmSignature[] {
  const out: SvmSignature[] = [];
  for (let i = 0; i < 2500; i++) {
    out.push({ signature: sig(i), slot: 1100n - BigInt(Math.floor(i / 25)), memo: null });
    if (i === at) out.push({ signature: sig(9000), slot: 1100n - BigInt(Math.floor(i / 25)), memo: `[77] ${MEMO_TEXT}` });
  }
  out.push({ signature: sig(9999), slot: POSITION - 1n, memo: null });
  return out;
}

interface Asked {
  call: number;
  before?: string;
  served: boolean;
}

/**
 * The node: a fresh reader for each call, which serves the first page of getSignaturesForAddress the call asks and
 * refuses every later one; every other read it answers, its blocks one at each slot from 990 to its finalized slot, the
 * block at 1,000 having the payment's blockhash, so that the payment's window has lapsed at 1,151. `asked` records each
 * page asked, and `looked` each lookup.
 */
function node(listing: SvmSignature[], ledger: { finalized: bigint; confirmed: bigint }, landed: Map<string, SvmLanded>) {
  const block = chainOf(slotsFrom(990n, ledger.finalized), new Map(), new Map([[1000n, BLOCKHASH]]));
  const asked: Asked[] = [];
  const looked: string[] = [];
  let calls = 0;
  const reader = (): SvmReader => {
    const call = ++calls;
    let pages = 0;
    return {
      network: NETWORK,
      async transaction(signature) {
        looked.push(signature);
        return landed.get(signature) ?? { notFound: true };
      },
      async signatures(address, page) {
        const served = ++pages === 1;
        asked.push({ call, ...(page.before === undefined ? {} : { before: page.before }), served });
        if (!served) throw new Error("429 Too Many Requests");
        if (address !== BUYER) return [];
        const from = page.before === undefined ? 0 : listing.findIndex((e) => e.signature === page.before) + 1;
        return listing.slice(from, from + page.limit);
      },
      async slot(commitment) {
        return commitment === "finalized" ? ledger.finalized : ledger.confirmed;
      },
      block,
      async firstAvailableBlock() {
        return 0n;
      },
      async account() {
        throw new Error("no nonce account in this ledger");
      },
    };
  };
  return { reader, asked, looked };
}

/**
 * Reads the payment across calls, its reference stating the position at issue, the block at 1,000, each call given the
 * handle the last one answered, until one answers otherwise than search-incomplete; `between` runs after each call,
 * before the next.
 */
async function across(ref: SvmRef, n: ReturnType<typeof node>, first: SvmCursor | undefined, between?: (call: number) => void): Promise<SvmStatus[]> {
  const answers: SvmStatus[] = [];
  const stated: SvmRef = { ...ref, position: issuedAt(POSITION, BLOCKHASH) };
  let search = first;
  for (let i = 0; i < 24; i++) {
    const a = await svmStatus(stated, n.reader(), { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) });
    answers.push(a);
    if (a.state !== "pending" || a.reason !== "search-incomplete") break;
    search = a.search as SvmCursor;
    between?.(i + 1);
  }
  return answers;
}

const states = (answers: SvmStatus[]) => answers.map((a) => `${a.state}${"reason" in a && a.reason !== undefined ? `, ${a.reason}` : ""}`);

describe("the Solana search through a node that serves one page a call", () => {
  it("moves on at each call, below the signature the last call stopped at, and settles on the payment its third page lists", async () => {
    const listing = listingOf(2200);
    const built = payment(sig(9000));
    const tx = decodeSvmTx(built.wire);
    if ("code" in tx) throw new Error(tx.code);
    const balances = [
      { account: built.keys.indexOf(BUYER_TOKEN), mint: MINT, owner: BUYER },
      { account: built.keys.indexOf(PAYEE_TOKEN), mint: MINT, owner: PAYEE },
    ];
    const landed = new Map<string, SvmLanded>([
      [sig(9000), { wire: built.wire, err: null, slot: 1012n, loaded: { writable: [], readonly: [] }, inner: [], pre: balances, post: balances }],
    ]);
    // The message presented, unsigned in its fee payer's slot, so that only the search reaches the payment.
    const ref: SvmRef = { network: NETWORK, digest: await svmDigest(tx), payer: BUYER, payee: PAYEE, h: H, feePayer: FEE_PAYER, blockhash: BLOCKHASH };
    const n = node(listing, { finalized: 1100n, confirmed: 1120n }, landed);
    const answers = await across(ref, n, undefined);
    expect(states(answers)).toEqual(["pending, search-incomplete", "pending, search-incomplete", "settled"]);
    expect(answers[2]).toMatchObject({ state: "settled", transaction: sig(9000), finality: "finalized", presented: "yes" });
    // Each call was served its one page, the second and third below the signature the call before stopped at.
    const served = n.asked.filter((a) => a.served);
    expect(served.map((a) => a.call)).toEqual([1, 2, 3]);
    expect(served.map((a) => a.before)).toEqual([undefined, sig(998), sig(1997)]);
    expect(n.asked.filter((a) => !a.served).length).toBeGreaterThan(0);
    // The payment was met by the third call's page, and looked up.
    expect(n.looked).toContain(sig(9000));
  });

  it("reads to the position across calls, then, each call, the head range down to the head it kept and the walk of the blocks, which proves the window lapsed: failed, instrument-unused", async () => {
    const listing = listingOf();
    // A message that never landed, its window of 151 blocks read with no landing.
    const ref: SvmRef = {
      network: NETWORK,
      digest: `0x${"66".repeat(32)}`,
      payer: BUYER,
      payee: PAYEE,
      h: H,
      feePayer: FEE_PAYER,
      blockhash: BLOCKHASH,
    };
    const n = node(listing, { finalized: 1200n, confirmed: 1200n }, new Map());
    const answers = await across(ref, n, undefined);
    expect(states(answers).slice(0, -1).every((a) => a === "pending, search-incomplete")).toBe(true);
    expect(states(answers).at(-1)).toBe("failed, instrument-unused");
    const served = n.asked.filter((a) => a.served);
    // The third call's page reached the position; each later call read the head range alone, one page, which lists the
    // head it kept, and walked on.
    expect(served.map((a) => a.before)).toEqual([undefined, sig(998), sig(1997), ...answers.slice(3).map(() => undefined)]);
    expect(served.map((a) => a.call)).toEqual(answers.map((_, i) => i + 1));
  });

  it("where 1,200 signatures land at the head after the first call, reads the head range on below where it stopped, down to the head it kept, and never again below it", async () => {
    const listing = listingOf();
    const ref: SvmRef = {
      network: NETWORK,
      digest: `0x${"66".repeat(32)}`,
      payer: BUYER,
      payee: PAYEE,
      h: H,
      feePayer: FEE_PAYER,
      blockhash: BLOCKHASH,
    };
    const n = node(listing, { finalized: 1200n, confirmed: 1200n }, new Map());
    const landed = Array.from({ length: 1200 }, (_, i): SvmSignature => ({ signature: sig(5000 + i), slot: 1101n + BigInt(Math.floor((1199 - i) / 25)), memo: null }));
    const answers = await across(ref, n, undefined, (call) => {
      if (call === 1) listing.unshift(...landed);
    });
    expect(states(answers).slice(0, -1).every((a) => a === "pending, search-incomplete")).toBe(true);
    expect(states(answers).at(-1)).toBe("failed, instrument-unused");
    // The range below the first call's stop, to the position; the head range's first page; the rest of the head range,
    // below where that page stopped, which ends where it lists the head the first call kept; and then, each call, the
    // head range down to the head the listing read whole kept, one page, as the walk goes on.
    const served = n.asked.filter((a) => a.served);
    expect(served.map((a) => a.before)).toEqual([undefined, sig(998), sig(1997), undefined, sig(5998), ...answers.slice(5).map(() => undefined)]);
    // No page was asked below a signature of the range the first three calls read to the position, after they read it.
    const old = new Set(Array.from({ length: 2500 }, (_, i) => sig(i)));
    expect(n.asked.filter((a) => a.call > 3 && a.before !== undefined && old.has(a.before))).toEqual([]);
  });
});
