/**
 * Whether a different transaction took a nonce of a key, from what one finalized block, named by its hash, states.
 *
 * The answer rests on positive facts only. A node that finds nothing by a hash, or answers a count from one block and
 * nothing for the block, is no evidence of anything, so it gives no answer. Every read that decides names its block by
 * hash (EIP-1898, with `requireCanonical`), which has one answer on every node that holds it, or none: the key's count
 * at the finalized block has passed the nonce; the key's count passes the nonce in block B, above it at B and at or
 * below it at B's parent; B is an ancestor of the finalized block, shown from the finalized block's own hash
 * (`ancestor`); and B, read by its hash, holds the key's transaction at that nonce, whose hash is the answer. Reads of
 * the count by block number only choose which block B to read. The counts at B and its parent need the node to hold
 * the state of those blocks, which a node that keeps recent state only drops: B, once those counts show it, is kept
 * (`Search`), and so is the range a search narrows, so that the proof is had where any one proof found B while the node
 * held that state.
 *
 * A node may serve no count where the proof asks one: it keeps less state than its finalized block lies below its head,
 * or its endpoint refuses state by block number, or at all. A count it does not serve is no evidence, and the proof
 * then rests on what it does serve, which shows the same: a block that is an ancestor of the finalized block
 * (`ancestor`) and, read by its hash, holds the key's transaction at the nonce, took the nonce there, whatever counts
 * the node serves. Such a block is found by the counts the node does serve (above the blocks it serves none at; from
 * its latest block where it serves none at the finalized one, so that B is kept while its state is held, before it is
 * final); from a transaction of ours that the node shows mined, which names its block; or among the blocks above the
 * one given (`NonceProofAt.from`), read whole, a few on each proof. The counts by hash at B and its parent are asked
 * however B was found, until the node has served both, and one it serves never contradicts B. Where nothing finds B the proof gives no answer
 * and names the reads the node did not serve (`detail`); what it kept is no obstacle to a later proof at a node that
 * serves them.
 *
 * Kept blocks (anchors, `Anchors`) are trusted on the node's own answer, by number, that each is its block at that number:
 * a proof that goes on from one rests on that answer and not on the finalized block's hash alone. So the proof assumes the
 * node gives one view of the chain: an endpoint that answers from backends on different chains (one still on a history
 * since replaced, as after a reset) can show a block of that other history as final.
 */
import { ReaderError, type Hex } from "@integraledger/lcp/evm";
import { Refusal, rpcCall } from "./node.js";

/**
 * What the finalized chain shows of a key's nonce: `taken-by-another`, a transaction whose hash is none of `ours` took
 * it, in the block named; `ours`, one of `ours` took it, in the block named; `no-answer`, where the chain as read shows
 * neither. `no-answer` says nothing about the chain: the key's count at the finalized block has not passed the nonce
 * (`not-finalized`), a read failed or the node does not hold the block or its state (`unreadable`), or the block in
 * which the count passed the nonce, read by its hash, holds no transaction of the key at the nonce (`unshown`).
 * `detail` names the reads the node did not serve, for the operator: a node that serves them (one that keeps the state
 * of older blocks) gives the proof on a later repeat.
 */
export type NonceProof =
  | { readonly answer: "taken-by-another"; readonly block: Hex; readonly transaction: Hex }
  | { readonly answer: "ours"; readonly block: Hex; readonly transaction: Hex }
  | { readonly answer: "no-answer"; readonly reason: "not-finalized" | "unreadable" | "unshown"; readonly detail?: string };

/** Where the search for the block starts, and when each node call ends. */
export interface NonceProofAt {
  /** A `performance.now()` time by which every node call ends. */
  readonly deadline: number;
  /**
   * A block at or below which the nonce was not yet taken, as the block the node's head was when the first transaction
   * at the nonce was signed. It only chooses where the search reads first, and which blocks are read whole where the
   * node serves no count: a block at which the nonce was already taken (a number read from a node on another fork)
   * costs reads, and changes no answer.
   */
  readonly from?: bigint;
}

const HASH = /^0x[0-9a-fA-F]{64}$/;
const QUANTITY = /^0x[0-9a-fA-F]{1,64}$/;

class Unreadable extends Error {}

/** A proof that ends where it is, what it found kept: its deadline is spent, or the node answers that it is asked too fast. */
class Stopped extends Error {}

/** The most blocks one proof reads whole for the key's transaction at the nonce, and the most above the block given. */
const SCAN_BLOCKS = 8;
const SCAN_MOST = 256;

/** The most calls this module has under way at one endpoint at once, whatever number of proofs run. */
export const CALLS_AT_ONCE = 4;
/** The pause between this module's calls to an endpoint that answered it is asked too fast: the first, and the longest, in ms. */
const PAUSE_FIRST = 100;
const PAUSE_MOST = 1_000;
/** How long after its last such answer an endpoint's pause is halved, in ms. */
const PAUSE_EASES = 10_000;
/** How often one call is asked again after such an answer, where the proof's deadline leaves the time. */
const ASKED_AGAIN = 3;
/**
 * A node's answer that it is asked too fast, in words: HTTP 429, or a JSON-RPC error that says so. The node call's own
 * reading of a rate limit (`Refusal` `why` "rate"), by HTTP status 429, JSON-RPC code 429 or such words, comes first.
 */
const TOO_FAST = /status 429|rate.?limit|request limit|too many requests/i;

interface Pace {
  flying: number;
  waiting: Array<() => void>;
  /** The pause between two calls' starts, in ms; 0 until the endpoint answers that it is asked too fast. */
  pause: number;
  /** The `performance.now()` time before which no call starts, and the time of the last too-fast answer. */
  next: number;
  slowed: number;
}

/** Each endpoint's pace, by its URL. */
const PACES = new Map<string, Pace>();

function paceOf(rpc: string): Pace {
  let p = PACES.get(rpc);
  if (p === undefined) {
    p = { flying: 0, waiting: [], pause: 0, next: 0, slowed: 0 };
    PACES.set(rpc, p);
  }
  return p;
}

/** Runs one node call at the endpoint's pace: at most `CALLS_AT_ONCE` under way, each started after the pause. */
async function paced<T>(rpc: string, deadline: number, f: () => Promise<T>): Promise<T> {
  const p = paceOf(rpc);
  for (;;) {
    const now = performance.now();
    if (now >= deadline) throw new Stopped("the proof's time is spent");
    if (p.pause > 0 && now - p.slowed > PAUSE_EASES) {
      p.pause = p.pause > PAUSE_FIRST ? p.pause / 2 : 0;
      p.slowed = now;
    }
    if (p.flying < CALLS_AT_ONCE && now >= p.next) break;
    // Until a call under way ends, the pause is over, or the proof's time is spent, whichever is first.
    await new Promise<void>((resolve) => {
      const until = p.flying >= CALLS_AT_ONCE ? deadline : Math.min(deadline, p.next);
      const timer = setTimeout(done, Math.max(0, until - now));
      function done(): void {
        clearTimeout(timer);
        resolve();
      }
      if (p.flying >= CALLS_AT_ONCE) p.waiting.push(done);
    });
  }
  p.flying += 1;
  p.next = performance.now() + p.pause;
  try {
    return await f();
  } finally {
    p.flying -= 1;
    for (const w of p.waiting.splice(0)) w();
  }
}

/** What an error says, for a reason an operator reads. */
function textOf(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 160);
}

/** The reads a proof's node did not serve, as one line: each once, the first few. */
function detailOf(unserved: readonly string[]): string {
  return `the node did not serve: ${[...new Set(unserved)].slice(0, 4).join("; ")}`;
}

/**
 * This module's calls to the endpoint `rpc`, each ending by `deadline`: paced (`paced`), and asked again after the
 * endpoint's pause where it answers that it is asked too fast, which slows every later call to it. A call whose time
 * is spent, or that is still refused as too fast, ends the proof (`Stopped`); any other failure rejects as the node
 * call does.
 */
function callOf(rpc: string, deadline: number): Call {
  return async (method, params) => {
    for (let again = 0; ; again++) {
      try {
        return await paced(rpc, deadline, () => rpcCall(rpc, method, params, deadline));
      } catch (e) {
        if (e instanceof Stopped) throw e;
        const text = e instanceof Error ? e.message : String(e);
        if ((e instanceof Refusal && e.why === "rate") || TOO_FAST.test(text)) {
          const p = paceOf(rpc);
          const now = performance.now();
          // Longer only where the endpoint refuses a call that waited the pause: calls refused at one moment count once.
          if (p.pause === 0 || now - p.slowed >= p.pause) p.pause = Math.min(Math.max(p.pause * 2, PAUSE_FIRST), PAUSE_MOST);
          p.slowed = now;
          p.next = Math.max(p.next, now + p.pause);
          if (again < ASKED_AGAIN) continue;
          throw new Stopped(`the node answers that it is asked too fast: ${textOf(e)}`, { cause: e });
        }
        if ((e instanceof ReaderError && e.kind === "timeout") || /\bspent\b/.test(text)) throw new Stopped(`the proof's time is spent: ${textOf(e)}`, { cause: e });
        throw e;
      }
    }
  };
}

/**
 * EIP-2935's history contract: `get(n)` answers the hash of block n, for the 8191 blocks below the block it is read at.
 * Each block's first act writes its parent's hash into a ring of 8191 slots, at the parent's number modulo 8191, so the
 * slot of the block 8191 below a block is the one the next block writes over with that block's own hash. A node that
 * runs a call at a block over the state the next block starts from answers that hash, the block's own, for the block
 * 8191 below it. So this module asks for a block at most 8190 below the block it reads at (`HISTORY_REACH`), whose slot
 * no block up to and including the next has written since.
 */
export const HISTORY_CONTRACT = "0x0000F90827F1C53a10cb7A02335B175320002935";
const HISTORY_REACH = 8190n;
/** A walk by headers of more than this many blocks is first asked of the history contract read at the node's latest block. */
const WALK_SHORT = 32n;
/** The most hops one proof makes through the history contract; below them the proof walks on by headers. */
const HISTORY_HOPS = 1024;
/**
 * The most block headers one proof reads one by one, by each one's parent's hash, where the history contract does not
 * answer. A walk that stops short keeps where it stopped as an anchor (`Anchors`), and the next proof walks on from it.
 */
export const ANCESTRY_WALK = 1024;

/**
 * A block shown on the finalized chain: reached by parent hashes from a finalized block, or answered by the history
 * contract read at a block so shown, so finalized for ever.
 */
export interface Anchor {
  readonly number: bigint;
  readonly hash: Hex;
}

/**
 * Where a network's proven anchors are kept between proofs (the module's durable state): where a walk from a finalized
 * block by parent hashes stopped, and the lowest block the history contract showed on a proof that walks on. The walk
 * starts from the lowest one at or above its target, and the hops from it where it lies 8190 or more below the finalized
 * block, so that a block any depth below the finalized one is shown on a later proof, `ANCESTRY_WALK` headers further
 * each time. Each key's nonce's search (`Search`) is kept there too, so that a later proof needs no state the node has
 * since dropped.
 */
export interface Anchors {
  get(): Promise<readonly Anchor[]>;
  add(a: Anchor): Promise<void>;
  /** Drops an anchor the node no longer holds (a node that never held it): it starts no walk. */
  remove(a: Anchor): Promise<void>;
  /**
   * Drops every anchor kept: where the node's own block at a kept anchor's number is another block, the chain those
   * anchors were shown on is not the node's (a network whose history was replaced, as a reset), and none is trusted.
   */
  clear(): Promise<void>;
  /** The search kept for `key`'s nonce `nonce`; undefined where none is. */
  search(key: Hex, nonce: bigint): Promise<Search | undefined>;
  /**
   * Keeps the search for `key`'s nonce `nonce`; undefined drops it. A range never replaces a block kept (`passedIn`),
   * which another proof of the same nonce may have kept since this one read the search; nor does a drop, unless the
   * block kept is `dropping`, the one the proof that drops it read and refused.
   */
  keepSearch(key: Hex, nonce: bigint, s: Search | undefined, dropping?: Anchor): Promise<void>;
}

/**
 * What a proof's search for the block in which a key's count passed a nonce found, kept so that a later proof goes on
 * from it: a node that keeps recent state only answers no count at an older block, so a search repeated from the start
 * on each proof finds nothing once the node has dropped that state. `below` and `above` are the range it narrowed, by
 * block number, the count read by number at or below the nonce at `below` and above it at `above`: they only choose
 * which block the next proof reads. `passedIn` is the block itself, where the reads by its hash showed the count above
 * the nonce there and at or below it at its parent (a block named by its hash has those counts for ever), or, where
 * the node served one of them no more, the block's own transactions showed the key's at the nonce. It may be kept
 * before it is final. Every other fact a proof rests on (that the block is at or below the finalized one; its ancestry
 * from it; its transactions) is read on every proof.
 */
export interface Search {
  readonly below?: bigint;
  readonly above?: bigint;
  readonly passedIn?: Anchor;
  /** Whether the counts by `passedIn`'s hash and its parent's were served and agreed: they are read no more. */
  readonly counted?: boolean;
  /** The highest block above `below` at which the node served no count: the search goes on above it. */
  readonly unserved?: bigint;
  /** The blocks read whole for the key's transaction at the nonce, above the block `from` a proof was given. */
  readonly scanned?: { readonly from: bigint; readonly to: bigint };
}

/** The anchors of each node endpoint, by its URL, as the module that reads it registered them. */
const ANCHORS = new Map<string, Anchors>();

/** Registers where the proven anchors of the endpoint `rpc` are kept; undefined, none. */
export function registerAnchors(rpc: string, anchors: Anchors | undefined): void {
  if (anchors === undefined) ANCHORS.delete(rpc);
  else ANCHORS.set(rpc, anchors);
}

/**
 * The most anchors kept per network. A proof keeps one only where its walk stops short of its target, or where the
 * history contract showed a block it walks on from, and one per `ANCESTRY_WALK` blocks of the chain (the one of the
 * same span replaces it), so a deep walk under way keeps its own progress whatever other proofs run. Past this many, the highest are dropped: a block that high is reached again
 * from the finalized block.
 */
const KEPT_ANCHORS = 16_384;

/** The most times a change to the kept anchors is read and swapped in before it is given up (`anchorsIn`). */
const ANCHOR_WRITES = 16;

/**
 * Anchors kept as a list in a module's durable state under `key`, and each search under `key`, the key's address and
 * the nonce, as JSON (numbers as decimal strings).
 */
export function anchorsIn(
  state: { get(key: string): Promise<unknown>; set(key: string, value: never): Promise<void>; swap(key: string, expected: never, value: never): Promise<boolean> },
  key: string,
): Anchors {
  const searchAt = (k: Hex, nonce: bigint) => `${key}:search:${k.toLowerCase()}:${nonce.toString(10)}`;
  const number = (v: unknown) => (typeof v === "string" && /^[0-9]+$/.test(v) ? BigInt(v) : undefined);
  const read = async (): Promise<Anchor[]> => listOf(await state.get(key));
  const listOf = (v: unknown): Anchor[] => {
    if (!Array.isArray(v)) return [];
    const out: Anchor[] = [];
    for (const e of v) {
      if (isObject(e) && typeof e["number"] === "string" && /^[0-9]+$/.test(e["number"]) && typeof e["hash"] === "string" && HASH.test(e["hash"])) {
        out.push({ number: BigInt(e["number"]), hash: e["hash"].toLowerCase() as Hex });
      }
    }
    return out;
  };
  /**
   * Writes the list `f` makes of the list stored, swapped from the value read, so that two proofs writing at once never
   * lose one's change, nor bring back an anchor the other dropped: where another wrote between the read and the write,
   * it reads again. After `ANCHOR_WRITES` tries it gives up: an anchor is progress only, never a proof by itself
   * (`ancestor` reads the node's own block at its number before it uses one).
   */
  const change = async (f: (all: Anchor[]) => Anchor[]): Promise<void> => {
    for (let i = 0; i < ANCHOR_WRITES; i++) {
      const now = await state.get(key);
      const next = f(listOf(now)).map((x) => ({ number: x.number.toString(10), hash: x.hash }));
      if (await state.swap(key, now as never, next as never)) return;
    }
  };
  return {
    get: read,
    async add(a) {
      const span = a.number / BigInt(ANCESTRY_WALK);
      await change((all) => {
        const next = all.filter((x) => x.number / BigInt(ANCESTRY_WALK) !== span);
        next.push(a);
        next.sort((x, y) => (x.number < y.number ? -1 : x.number > y.number ? 1 : 0));
        return next.slice(0, KEPT_ANCHORS);
      });
    },
    async remove(a) {
      await change((all) => all.filter((x) => !(x.number === a.number && x.hash === a.hash)));
    },
    async clear() {
      await change(() => []);
    },
    async search(k, nonce) {
      const v = await state.get(searchAt(k, nonce));
      if (!isObject(v)) return undefined;
      const below = number(v["below"]);
      const above = number(v["above"]);
      const p = v["passedIn"];
      const at = isObject(p) ? number(p["number"]) : undefined;
      const passedIn = isObject(p) && at !== undefined && typeof p["hash"] === "string" && HASH.test(p["hash"]) ? { number: at, hash: p["hash"].toLowerCase() as Hex } : undefined;
      const unserved = number(v["unserved"]);
      const sc = v["scanned"];
      const scannedFrom = isObject(sc) ? number(sc["from"]) : undefined;
      const scannedTo = isObject(sc) ? number(sc["to"]) : undefined;
      return {
        ...(below === undefined ? {} : { below }),
        ...(above === undefined ? {} : { above }),
        ...(passedIn === undefined ? {} : { passedIn }),
        ...(passedIn !== undefined && v["counted"] === true ? { counted: true } : {}),
        ...(unserved === undefined ? {} : { unserved }),
        ...(scannedFrom === undefined || scannedTo === undefined ? {} : { scanned: { from: scannedFrom, to: scannedTo } }),
      };
    },
    async keepSearch(k, nonce, s, dropping) {
      const v =
        s === undefined
          ? null
          : {
              ...(s.below === undefined ? {} : { below: s.below.toString(10) }),
              ...(s.above === undefined ? {} : { above: s.above.toString(10) }),
              ...(s.passedIn === undefined ? {} : { passedIn: { number: s.passedIn.number.toString(10), hash: s.passedIn.hash } }),
              ...(s.counted === true ? { counted: true } : {}),
              ...(s.unserved === undefined ? {} : { unserved: s.unserved.toString(10) }),
              ...(s.scanned === undefined ? {} : { scanned: { from: s.scanned.from.toString(10), to: s.scanned.to.toString(10) } }),
            };
      // Swapped from the value read, so that a range written by one proof never lands over a block another kept.
      for (;;) {
        const now = await state.get(searchAt(k, nonce));
        const there = isObject(now) && isObject(now["passedIn"]) ? now["passedIn"] : undefined;
        if (there !== undefined && (s === undefined ? !(dropping !== undefined && there["number"] === dropping.number.toString(10) && there["hash"] === dropping.hash) : s.passedIn === undefined)) return;
        if (await state.swap(searchAt(k, nonce), now as never, v as never)) return;
      }
    },
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function quantity(v: unknown): bigint {
  if (typeof v !== "string" || !QUANTITY.test(v)) throw new Unreadable("not a quantity");
  return BigInt(v);
}

function hash(v: unknown): Hex {
  if (typeof v !== "string" || !HASH.test(v)) throw new Unreadable("not a hash");
  return v.toLowerCase() as Hex;
}

function hex(v: bigint): string {
  return `0x${v.toString(16)}`;
}

/** A block as `eth_getBlockBy*` answers it: its hash, number and parent's hash, and its transactions where asked whole. */
function headerOf(b: unknown): { hash: Hex; number: bigint; parentHash: Hex; transactions: unknown[] } {
  if (!isObject(b)) throw new Unreadable("no block");
  const transactions = Array.isArray(b["transactions"]) ? b["transactions"] : [];
  return { hash: hash(b["hash"]), number: quantity(b["number"]), parentHash: hash(b["parentHash"]), transactions };
}

/** The transaction of `key` (in lower case) at `nonce` among a block's transactions, as the block read whole states them. */
function takerOf(b: { transactions: unknown[] }, key: Hex, nonce: bigint): Hex | undefined {
  for (const t of b.transactions) {
    if (!isObject(t) || typeof t["from"] !== "string" || t["from"].toLowerCase() !== key) continue;
    if (quantity(t["nonce"]) !== nonce) continue;
    return hash(t["hash"]);
  }
  return undefined;
}

/**
 * What the finalized chain shows of `key`'s nonce `nonce`, `ours` being the hashes of every transaction signed at that
 * nonce. Never rejects: a read that fails is `no-answer`.
 */
export async function nonceProof(rpc: string, key: Hex, nonce: bigint, ours: readonly string[], at: NonceProofAt): Promise<NonceProof> {
  const unserved: string[] = [];
  try {
    return await prove(rpc, key.toLowerCase() as Hex, nonce, new Set(ours.map((h) => h.toLowerCase())), at, unserved);
  } catch (e) {
    unserved.push(textOf(e));
    return { answer: "no-answer", reason: "unreadable", detail: detailOf(unserved) };
  }
}

async function prove(rpc: string, key: Hex, nonce: bigint, ours: ReadonlySet<string>, at: NonceProofAt, unserved: string[]): Promise<NonceProof> {
  const call = callOf(rpc, at.deadline);
  const countByHash = async (block: Hex) => quantity(await call("eth_getTransactionCount", [key, { blockHash: block, requireCanonical: true }]));
  const countAt = async (block: bigint) => quantity(await call("eth_getTransactionCount", [key, hex(block)]));
  const anchors = ANCHORS.get(rpc);
  const keep = async (s: Search | undefined, dropping?: Anchor) => {
    await anchors?.keepSearch(key, nonce, s, dropping).catch(() => {});
  };
  // A read the node does not serve (state it dropped, a method or a block it refuses) is no answer, and no evidence:
  // it is noted for the reason given, and the proof goes on to what the node does serve. A deadline spent or a rate
  // limit ends the proof (`Stopped`).
  const served = async <T>(what: string, f: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof Stopped) throw e;
      unserved.push(`${what}: ${textOf(e)}`);
      return undefined;
    }
  };
  const taker = (b: ReturnType<typeof headerOf>) => takerOf(b, key, nonce);
  const none = (reason: "not-finalized" | "unreadable" | "unshown"): NonceProof => ({ answer: "no-answer", reason, ...(unserved.length === 0 ? {} : { detail: detailOf(unserved) }) });

  const finalized = headerOf(await call("eth_getBlockByNumber", ["finalized", false]));
  // Whether the key's count at the finalized block has passed the nonce; undefined where the node does not serve that
  // block's state (a node that keeps less state than the finalized block lies below its head).
  const final = await served("the key's count at the finalized block", () => countByHash(finalized.hash));
  const passed = final === undefined ? undefined : final > nonce;

  // What an earlier proof's search found. A kept block that is not the node's own at its number (a fork the node no
  // longer follows) is searched for again; one the node does not answer by number stands, and the reads below decide.
  let kept = anchors === undefined ? undefined : await anchors.search(key, nonce).catch(() => undefined);
  if (kept?.passedIn !== undefined) {
    const there = await call("eth_getBlockByNumber", [hex(kept.passedIn.number), false]);
    if (there !== null && headerOf(there).hash !== kept.passedIn.hash) {
      const refused = kept.passedIn;
      kept = undefined;
      await keep(undefined, refused);
    }
  }

  let passedIn = kept?.passedIn;
  let read: ReturnType<typeof headerOf> | undefined;
  /** Whether the counts by the block's hash and its parent's were served, and showed the count passing the nonce there. */
  let counted = kept?.passedIn !== undefined && kept.counted === true;
  /** The search as this proof leaves it kept, where it found no block. */
  let narrowed: Search = { ...kept };
  // The block at which the search by counts ends: the finalized one where its count has passed the nonce; else the
  // node's latest, whose state a node that keeps recent state only holds, so that the block is found, and kept, while
  // its state is held, before it is final. A count at the latest block at or below the nonce shows the same of every
  // ancestor of it: the finalized block's count has not passed the nonce where that block is shown one of them.
  let top: { number: bigint; hash: Hex } | undefined = passed === true ? finalized : undefined;
  if (passedIn === undefined && top === undefined) {
    const latest = await served("the latest block", async () => headerOf(await call("eth_getBlockByNumber", ["latest", false])));
    if (latest !== undefined && latest.number > finalized.number) {
      const now = await served("the key's count at the latest block", () => countByHash(latest.hash));
      if (now !== undefined && now > nonce) top = latest;
      else if (now !== undefined && (passed === false || (await ancestor(call, latest, finalized)))) return none("not-finalized");
    }
    if (top === undefined && passed === false) return none("not-finalized");
  }

  if (passedIn === undefined && top !== undefined) {
    // The first block at or below `top` at which the count has passed the nonce: passed at `b`, not at `a`, or `a` lies
    // below the network's first block. Going on from the range an earlier proof narrowed, and keeping the range this
    // one narrows, whatever stops it. `floor` is the highest block of the range at which the node served no count (a
    // node that dropped that state serves none below it either): the search goes on above it, and ends unfound where
    // the count has passed the nonce at the lowest block whose count the node serves.
    let a = passed === false ? finalized.number : -1n;
    let b = top.number;
    if (kept?.above !== undefined && kept.above < b && kept.above > a) b = kept.above;
    if (kept?.below !== undefined && kept.below < b && kept.below > a) a = kept.below;
    let floor = kept?.unserved !== undefined && kept.unserved > a && kept.unserved < b ? kept.unserved : undefined;
    const countOr = (block: bigint) => served(`the key's count at block ${block.toString(10)}`, () => countAt(block));
    try {
      if (at.from !== undefined && at.from > a && at.from < b) {
        const c = await countOr(at.from);
        if (c === undefined) floor = floor === undefined || at.from > floor ? at.from : floor;
        else if (c > nonce) b = at.from;
        else a = at.from;
        if (floor !== undefined && (floor >= b || floor <= a)) floor = undefined;
      }
      // A block kept as unserved is asked once more where it is all that is left: a node that serves it now (a
      // better node) is searched on. No block is asked twice by one proof.
      const asked = new Set<bigint>();
      for (;;) {
        const low: bigint = floor !== undefined && floor > a ? floor : a;
        let m: bigint;
        if (b - low > 1n) m = low + (b - low) / 2n;
        else if (low > a && !asked.has(low)) m = low;
        else break;
        asked.add(m);
        const c = await countOr(m);
        if (c === undefined) {
          floor = m;
        } else if (c > nonce) {
          b = m;
          if (floor !== undefined && floor >= b) floor = undefined;
        } else {
          a = m;
          floor = undefined;
        }
      }
    } finally {
      narrowed = { ...(a < 0n ? {} : { below: a }), above: b, ...(floor === undefined ? {} : { unserved: floor }), ...(kept?.scanned === undefined ? {} : { scanned: kept.scanned }) };
      if (a !== (kept?.below ?? -1n) || b !== kept?.above || floor !== kept?.unserved) await keep(narrowed);
    }
    if (b === 0n) return none("unshown");

    if (b - a === 1n) {
      // The facts that decide, each read by the block's hash. Where they do not hold, the range read by number led
      // nowhere (a node that answered it from another block), and the next proof searches from the start.
      const named = headerOf(await call("eth_getBlockByNumber", [hex(b), false]));
      read = headerOf(await call("eth_getBlockByHash", [named.hash, true]));
      if (read.hash !== named.hash || read.number !== b) return none("unreadable");
      // The counts at the block and at its parent, by their hashes, where the node serves them: they never contradict
      // the block. Where it serves one of them no more, the block's own transactions, read by its hash, show the key's
      // transaction at the nonce, or the block is not kept.
      const here = await served("the key's count at the block the count by number names", () => countByHash(read!.hash));
      const before = await served("the key's count at that block's parent", () => countByHash(read!.parentHash));
      if ((here !== undefined && here <= nonce) || (before !== undefined && before > nonce)) {
        await keep(undefined);
        return none("unreadable");
      }
      if ((here === undefined || before === undefined) && taker(read) === undefined) {
        // Neither the counts by hash nor the block's transactions show the nonce taken there: the block is not kept.
        read = undefined;
      } else {
        // Kept at once, before the ancestry's walk, which may take several proofs: those need no count here again.
        passedIn = { number: b, hash: read.hash };
        counted = here !== undefined && before !== undefined;
        await keep({ passedIn, ...(counted ? { counted } : {}) });
      }
    }
  }

  if (passedIn === undefined) {
    // The node serves no count that finds the block. A transaction of ours that the node shows mined names its block
    // by hash: that block, read by its hash, holds it at the key's nonce, or shows nothing.
    for (const h of ours) {
      const block = await served("a transaction signed at the nonce", async () => {
        const t = await call("eth_getTransactionByHash", [h]);
        if (!isObject(t) || typeof t["blockHash"] !== "string") return undefined;
        const b = headerOf(await call("eth_getBlockByHash", [hash(t["blockHash"]), true]));
        return b.hash === hash(t["blockHash"]) && taker(b) === h ? b : undefined;
      });
      if (block === undefined) continue;
      read = block;
      passedIn = { number: block.number, hash: block.hash };
      await keep({ passedIn });
      break;
    }
  }

  if (passedIn === undefined && at.from !== undefined) {
    // Nor is the key's own transaction shown. The blocks above the one given, in which the nonce was not yet taken,
    // are read whole, a few on each proof, for the key's transaction at the nonce: the block that holds it is read
    // again by its hash. Blocks read by number only choose which block that is, and none above the finalized block is
    // read, so that a block noted as read is never replaced.
    const done = kept?.scanned !== undefined && kept.scanned.from === at.from ? kept.scanned.to : at.from;
    const end = [done + BigInt(SCAN_BLOCKS), at.from + BigInt(SCAN_MOST), finalized.number].reduce((x, y) => (x < y ? x : y));
    let to = done;
    try {
      for (let n = done + 1n; n <= end; n++) {
        const block = await served(`block ${n.toString(10)}`, async () => {
          const got = await call("eth_getBlockByNumber", [hex(n), true]);
          return got === null ? undefined : headerOf(got);
        });
        if (block === undefined || block.number !== n) break;
        if (taker(block) === undefined) {
          to = n;
          continue;
        }
        const again = headerOf(await call("eth_getBlockByHash", [block.hash, true]));
        if (again.hash !== block.hash || again.number !== n || taker(again) === undefined) break;
        read = again;
        passedIn = { number: n, hash: again.hash };
        break;
      }
    } finally {
      if (passedIn !== undefined) await keep({ passedIn });
      else if (to !== done) await keep({ ...narrowed, scanned: { from: at.from, to } });
    }
  }

  if (passedIn === undefined) return none(passed === false ? "not-finalized" : "unreadable");

  if (passedIn.number > finalized.number) {
    // The block is above the finalized one: nothing final is shown yet. Where the finalized block's count has passed
    // the nonce, the block is of another chain than the finalized one, and is searched for again; where the node does
    // not serve that count, the finalized block is shown an ancestor of the block, or the proof says nothing.
    if (passed === true) {
      await keep(undefined, passedIn);
      return none("unreadable");
    }
    if (passed === false || (await ancestor(call, passedIn, finalized))) return none("not-finalized");
    return none("unreadable");
  }
  const block = read ?? headerOf(await call("eth_getBlockByHash", [passedIn.hash, true]));
  if (block.hash !== passedIn.hash || block.number !== passedIn.number) return none("unreadable");
  // A count the node serves never contradicts the block, however it was found: the finalized block's count has passed
  // the nonce, and the count passes it in the block. Where one does, the block is dropped and searched for again.
  let against = passed === false;
  if (!against && !counted) {
    const here = await served("the key's count at the block that holds its transaction at the nonce", () => countByHash(block.hash));
    const before = await served("the key's count at that block's parent", () => countByHash(block.parentHash));
    against = (here !== undefined && here <= nonce) || (before !== undefined && before > nonce);
    if (!against && here !== undefined && before !== undefined) await keep({ passedIn, counted: true });
  }
  if (against) {
    await keep(undefined, passedIn);
    return none("unreadable");
  }
  if (!(await ancestor(call, finalized, block, anchors))) return none("unreadable");
  const transaction = taker(block);
  if (transaction === undefined) return none("unshown");
  return { answer: ours.has(transaction) ? "ours" : "taken-by-another", block: block.hash, transaction };
}

/**
 * Whether the key's count at the block the node names `finalized`, read by that block's hash, has passed `nonce`: then
 * a transaction of the key at that nonce is in a finalized block, and no other at it can ever land. Where the node does
 * not serve that block's state, the same is shown by other facts or not at all: passed, where the block a proof kept
 * for that nonce (`Search`), read by its hash, holds the key's transaction at it and is an ancestor of the finalized
 * block; not passed, where the count at the node's latest block, by its hash, is at or below the nonce and the
 * finalized block is an ancestor of that block. A read that fails, and a count neither shows, rejects. `at`, where
 * given, is the finalized block the caller read, by its number and hash, which the answer is then about.
 */
export async function passedAtFinalized(rpc: string, key: Hex, nonce: bigint, deadline: number, at?: { readonly number: bigint; readonly hash: Hex }): Promise<boolean> {
  const call = callOf(rpc, deadline);
  const count = async (block: Hex) => quantity(await call("eth_getTransactionCount", [key, { blockHash: block, requireCanonical: true }]));
  try {
    const finalized = at === undefined ? headerOf(await call("eth_getBlockByNumber", ["finalized", false])) : { number: at.number, hash: at.hash.toLowerCase() as Hex };
    let unserved: unknown;
    try {
      return (await count(finalized.hash)) > nonce;
    } catch (e) {
      if (e instanceof Stopped) throw e;
      unserved = e;
    }
    try {
      const anchors = ANCHORS.get(rpc);
      const kept = (await anchors?.search(key.toLowerCase() as Hex, nonce).catch(() => undefined))?.passedIn;
      if (kept !== undefined && kept.number <= finalized.number) {
        const block = headerOf(await call("eth_getBlockByHash", [kept.hash, true]));
        const holds = block.hash === kept.hash && block.number === kept.number && takerOf(block, key.toLowerCase() as Hex, nonce) !== undefined;
        const before = holds ? await count(block.parentHash).catch((e: unknown) => (e instanceof Stopped ? Promise.reject(e) : undefined)) : undefined;
        if (holds && (before === undefined || before <= nonce) && (await ancestor(call, finalized, block, anchors))) return true;
      }
      const latest = headerOf(await call("eth_getBlockByNumber", ["latest", false]));
      if (latest.number > finalized.number && (await count(latest.hash)) <= nonce && (await ancestor(call, latest, finalized))) return false;
    } catch (e) {
      if (e instanceof Stopped) throw e;
    }
    throw unserved;
  } catch (e) {
    // The node call's own failure, as before this module paced its calls.
    throw e instanceof Stopped && e.cause !== undefined ? e.cause : e;
  }
}

type Call = (method: string, params: readonly unknown[]) => Promise<unknown>;

/** A receipt the finalized chain shows: its status, and the block that holds it, by number and hash. */
export interface FinalizedReceipt {
  readonly status: 0 | 1;
  readonly blockNumber: bigint;
  readonly blockHash: Hex;
}

/**
 * The receipt of `transaction` where the finalized chain shows it: its block, named by the receipt's `blockHash`, at or
 * below the block the node names `finalized` and shown an ancestor of it from the finalized block's own hash
 * (`ancestor`), or that block itself. Undefined where the node shows no receipt, its block is above the finalized one,
 * or is not shown on the finalized chain (a node behind, or on another fork, answers so), or a read fails: nothing
 * final rests on it. Where the proof goes on from a kept anchor, it rests on the node's answer by number that the anchor
 * is its block there (see the module's note on one view of the chain).
 */
export async function finalizedReceipt(rpc: string, transaction: Hex, deadline: number): Promise<FinalizedReceipt | undefined> {
  const call = callOf(rpc, deadline);
  try {
    const r = await call("eth_getTransactionReceipt", [transaction]);
    if (r === null || !isObject(r)) return undefined;
    const status = quantity(r["status"]);
    if (status !== 0n && status !== 1n) return undefined;
    const at = { hash: hash(r["blockHash"]), number: quantity(r["blockNumber"]) };
    const finalized = headerOf(await call("eth_getBlockByNumber", ["finalized", false]));
    if (at.number > finalized.number) return undefined;
    if (!(await ancestor(call, finalized, at, ANCHORS.get(rpc)))) return undefined;
    return { status: status === 1n ? 1 : 0, blockNumber: at.number, blockHash: at.hash };
  } catch {
    return undefined;
  }
}

/**
 * Whether `b` is an ancestor of the finalized block `f`, each named by its hash, shown from `f`'s hash down: through
 * EIP-2935's history contract read at a block by its hash, which answers the hash of a block up to 8191 below it, in
 * hops of 8190 blocks (`HISTORY_REACH`), at most `HISTORY_HOPS` of them, from the lowest kept anchor at or above `b` where it lies at
 * least 8190 below `f`, else from `f`; then, from the lowest block the contract showed or the lowest kept anchor at or
 * above `b`, by reading each header by its parent's hash, at most `ANCESTRY_WALK` of them. A hop the contract does not
 * answer with a hash (a read that fails, a revert, an empty or all-zero answer) shows nothing and ends the hops. False
 * where neither reaches `b` and finds its hash; a header read that fails rejects. A kept anchor is used only once the
 * node's own block at its number, read by number, is shown to be it; else it is dropped, and every kept anchor with it
 * where the node holds another block there.
 */
async function ancestor(call: Call, f: { hash: Hex; number: bigint }, b: { hash: Hex; number: bigint }, anchors?: Anchors): Promise<boolean> {
  if (b.number === f.number) return b.hash === f.hash;
  // The lowest kept anchor at or above `b`: a block once shown on the finalized chain stays on it.
  let low: Anchor | undefined;
  for (const a of anchors === undefined ? [] : await anchors.get()) {
    if (a.number >= b.number && a.number < f.number && (low === undefined || a.number < low.number)) low = a;
  }
  // A kept anchor is a memory of a proof, not a proof: it is used only where the node's own block at its number, which
  // lies below the finalized block, is that block. Where the node holds none there, that anchor goes; where it holds
  // another, the anchors were shown on a chain that is not the node's (a network whose history was replaced), and every
  // one goes. Either way this proof goes on from `f`. A read that fails rejects and drops nothing.
  if (low !== undefined) {
    const there = await call("eth_getBlockByNumber", [hex(low.number), false]);
    const own = there === null ? undefined : headerOf(there);
    if (own === undefined || own.number !== low.number) {
      await anchors?.remove(low).catch(() => {});
      low = undefined;
    } else if (own.hash !== low.hash) {
      await anchors?.clear().catch(() => {});
      low = undefined;
    }
  }
  // The hops go on from where earlier proofs' hops or walks reached, where that is below where `f`'s first hop reaches.
  const from: Anchor = low !== undefined && low.number > b.number && low.number <= f.number - HISTORY_REACH ? low : { hash: f.hash, number: f.number };
  let at: Anchor = from;
  for (let hop = 0; hop < HISTORY_HOPS; hop++) {
    const target = at.number - b.number <= HISTORY_REACH ? b.number : at.number - HISTORY_REACH;
    const word = await history(call, at.hash, target);
    if (word === undefined) break;
    if (target === b.number) return word === b.hash;
    at = { hash: word, number: target };
  }
  // The lowest block the contract showed is on the finalized chain for ever: it is kept as an anchor, and the walk
  // starts from it, or from a lower kept anchor at or above `b`.
  const shown = at.number < from.number;
  if (shown) await anchors?.add(at).catch(() => {});
  let start: Anchor = at;
  if (low !== undefined && low.number < start.number) start = low;
  const anchored = start.number < f.number;
  if (start.number === b.number) {
    // The anchor is the node's block at that number, read just now: `b` is on the finalized chain where it is that block,
    // and is not (a fork block) where it is another. The anchor stays.
    return start.hash === b.hash;
  }
  if (start.number - b.number > WALK_SHORT) {
    const through = await throughLatest(call, start, b);
    if (through !== undefined) return through;
  }
  let hash = start.hash;
  for (let n = start.number; n > b.number; n--) {
    // `hash` is block n's, committed to by the parent hash of the header above it, read by its own hash.
    if (start.number - n >= BigInt(ANCESTRY_WALK)) {
      await anchors?.add({ number: n, hash });
      return false;
    }
    let header: ReturnType<typeof headerOf> | undefined;
    try {
      const got = await call("eth_getBlockByHash", [hash, false]);
      header = got === null ? undefined : headerOf(got);
    } catch (e) {
      // The walk so far stands: where it stopped is kept, so the next proof walks on from it. A read that fails (a
      // deadline spent, a node that errs) is no answer that the node does not hold the block: no anchor goes.
      if (n < start.number) await anchors?.add({ number: n, hash }).catch(() => {});
      throw e;
    }
    if (header === undefined || header.hash !== hash || header.number !== n) {
      // An anchor the node does not hold as such starts no walk again.
      if (n === start.number && anchored) await anchors?.remove(start).catch(() => {});
      return false;
    }
    hash = header.parentHash;
  }
  return hash === b.hash;
}

/** The hash of block `n` as EIP-2935's history contract answers it at the block `at`; undefined where it answers none. */
async function history(call: Call, at: Hex, n: bigint): Promise<Hex | undefined> {
  let word: unknown;
  try {
    word = await call("eth_call", [{ to: HISTORY_CONTRACT, data: `0x${n.toString(16).padStart(64, "0")}` }, { blockHash: at, requireCanonical: true }]);
  } catch {
    return undefined;
  }
  return typeof word === "string" && HASH.test(word) && !/^0x0{64}$/.test(word) ? (word.toLowerCase() as Hex) : undefined;
}

/**
 * Whether `b` is an ancestor of `s`, a block above it, from what the history contract states at the node's latest
 * block, read by that block's hash: a block that states `s`'s hash at `s`'s number descends from `s`, and the hash it
 * states at `b`'s number is then the hash of `s`'s ancestor there, which is `b`'s or another block's. A node that
 * keeps recent state only holds the latest block's state where it holds neither `s`'s nor any below it. Undefined
 * where the latest block is not above `s`, lies more than the contract's reach above `b`, or the contract answers
 * neither: nothing is shown, and the walk by headers goes on.
 */
async function throughLatest(call: Call, s: Anchor, b: { hash: Hex; number: bigint }): Promise<boolean | undefined> {
  let latest: ReturnType<typeof headerOf>;
  try {
    latest = headerOf(await call("eth_getBlockByNumber", ["latest", false]));
  } catch (e) {
    if (e instanceof Stopped) throw e;
    return undefined;
  }
  if (latest.number <= s.number || latest.number - b.number > HISTORY_REACH) return undefined;
  if ((await history(call, latest.hash, s.number)) !== s.hash) return undefined;
  const word = await history(call, latest.hash, b.number);
  return word === undefined ? undefined : word === b.hash;
}
