/**
 * The read of `x402/exact/ccd`, as the profiles `read-status` and `x402/exact/ccd` state it: the sender's signed
 * sequence number read at the last finalized height and at the latest head, the item that consumed it found by a
 * bisection of finalized heights, and the search for H over the sender's numbers. `../ccd.ts` exports it as
 * `ccdStatus`; no entry point exports this module.
 */
import type { CcdBlockItem, CcdItem, CcdReader, CcdRef, CcdSearch, CcdStatus } from "../ccd.js";
import { isObject, normalHash } from "../fields.js";
import { isRefusal } from "../refusal.js";
import {
  accountBytes,
  accountText,
  decodePayload,
  memoCarries,
  sameAccount,
  signedDigest,
  transferMemo,
  type CcdPayload,
} from "./ccd.js";
import { CCD } from "./data/ccd.js";
import { decide, fromReference, type Facts, type Ledger, type Moved, type OtherAct, type StatusQuery, type Undecoded, type UnreadableReason } from "./read.js";
import { heldToLedger, issuedIs } from "./issue-hash.js";
import { isAtIssue } from "./position.js";

/**
 * lcp's own resource bound on one read: the search for H locates at most 16 of the sender's sequence numbers in one
 * call, and an answer that stops there carries the next number to locate, from which the next call resumes.
 */
export const CCD_SEARCH_NUMBERS = 16;

const ID = "x402/exact/ccd" as const;
type CcdMark = "committed" | "finalized";
type Seen = Facts<bigint, CcdMark, CcdSearch>["seen"][number];
type Query = StatusQuery<CcdRef, bigint, "finalized", CcdSearch>;
const ITEM_HASH = /^[0-9a-f]{64}$/;
const DECIMAL = /^[1-9][0-9]{0,19}$/;
const MARKS: readonly CcdMark[] = ["committed", "finalized"];
const LEDGER: Ledger<bigint, CcdMark> = {
  coverage: CCD[ID].coverage,
  final: "finalized",
  markOrder: (a, b) => MARKS.indexOf(a) - MARKS.indexOf(b),
  positionOrder: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
};

/** A read that established nothing, by its reason. */
class Stop extends Error {
  constructor(readonly reason: UnreadableReason) {
    super(reason);
  }
}

/** A rejected read: a `ReaderError` by its kind, anything else `transport`. */
function rejected(e: unknown): UnreadableReason {
  if (e instanceof Stop) return e.reason;
  const kind = e instanceof Error && e.name === "ReaderError" ? (e as { kind?: unknown }).kind : undefined;
  return kind === "too-large" ? "too-large" : kind === "malformed" ? "unparseable" : "transport";
}

/** An item in a block, with its outcome. */
type InBlock = Exclude<CcdItem, { state: "received" }>;
const unreadable = (reason: UnreadableReason): CcdStatus => ({ state: "unreadable", reason, foreign: [] });

/**
 * The read of the act asked about. The sender's next sequence number at the last finalized height and at the latest
 * head reads the signed number unconsumed or consumed; the last finalized block's own time, against the signed
 * `expiry`, reads it lapsed. The last finalized height is the head the read reached (`through`). The read starts from
 * the position at issue the reference states (`ref.position`), which `reference` takes from the option the payment
 * answers, as the seller issued it, and from no position a caller writes into its query (read-status rule 4). A
 * position at issue above the last finalized height is one the node has not reached: the read reads nothing more, and
 * the answer is `pending`, `search-incomplete`, with range left, a search position given carried back; where the
 * reference states none, the read has no position (`start` `none`), and its bisections and its search start from the
 * chain's first block and the sender's first number, a listing from the earliest history the node serves: a height
 * whose block the node does not hold is below that history, and a number located at the earliest block the node holds,
 * whose items do not list it, passed below it, which is no fault: at the signed number its item is not found, and
 * elsewhere the search reads on past it. A reference whose `position` is not a block height below 2^64 with a hash of
 * 64 hex digits is `unparseable`, with nothing read, and so is a search position that carries another. Any position at or
 * below the last finalized height is held to the ledger by its block's hash (`CcdReader.block`), once a search, whose
 * position carries it held: a block the node holds under another hash proves nothing from the position, and the answer
 * is `unreadable`, `position-mismatch`, unless the act is found (read-status rule 19); one it does not hold is
 * `unreadable`, `history-gap`, and a read of it that fails `unreadable` by its reason, unless the act is found. Where
 * the number was consumed by the last finalized height, the
 * bisection of finalized heights finds the block at which it passed, and that block's items the one at the number. The
 * search for H reads the sender's items at every other number from the position at issue, or from the number the search
 * position carries, to the latest head, at most `CCD_SEARCH_NUMBERS` a call, wherever an item at another number could
 * change the answer: unless the item at the signed number is the act asked about whose signed digest is the presented
 * one's, it runs, while the number is unconsumed, lapsed or not, as where it was consumed, at or before the position at
 * issue included, so that the sender's act at another number settles the read wherever the signed number stands. A
 * hash the reference names is a hint: an item it names that is committed and not finalized is read at `committed`,
 * below the final mark. The facts the search rests on are not yet shown by a run (the profile's rule 15), so a search
 * read to its end proves no absence: the read reports it whole and not proven, at the number it reached, and answers
 * `pending`, `absence-unproven`, where it would answer `failed`, `before-position` included (`read-status`, rules 16 and
 * 25). An item of the sender's the search cannot decode, its payload or its outcome, is named, and the search reads on
 * past it. A read of the search's that the node rejects, that answers out of the reader's form, or that finds a block or
 * an item's outcome the node does not hold ends the search at the number it was reading, and inside that number's
 * bisection where the probes before it narrowed its range or the position carried one, from which the next call reads
 * it again, and what was read stands; where the position it answers is the one it began from, it is `unreadable` by its
 * reason, unless what was read decides the answer: the act found, `settled` or `pending`, `below-mark`. So does a block,
 * located by the bisection as the one at which the sender's next number passed a number, that lists no item of the
 * sender's at that number and none the reader cannot decode: the node's own state names an item there that its block
 * does not hold, `history-gap`, save where the reference states no position and the node holds no block below it. A
 * number not passed at the last finalized height stops the search with no range left: only a later finalized height
 * lets the bisection locate it. A failure of a read before the search, the bisection that locates the signed number and
 * the read of its block among them, is `unreadable` by its reason.
 */
export async function ccdRead(ref: CcdRef & { transaction?: string }, reader: CcdReader, query: Query): Promise<CcdStatus> {
  if (!isRef(ref)) return unreadable("unparseable");
  // The position the read starts from is the reference's (read-status rule 4).
  const after = startOf(ref);
  if (after === null || !isObject(query)) return unreadable("unparseable");
  const q = fromReference(query, after);
  const cursor = q.search;
  if (cursor !== undefined && !(isSearch(cursor) && issuedIs(cursor, ref))) return unreadable("unparseable");
  if (!isObject(reader) || reader.network !== ref.network) return unreadable("chain-mismatch");
  const sender = accountBytes(ref.sender) as Uint8Array;
  const payee = accountBytes(ref.payee) as Uint8Array;
  const nonce = BigInt(ref.nonce);
  const others = Array.isArray(q.others) ? (q.others as readonly OtherAct<CcdRef>[]) : [];
  const givenHashes = new Set(
    others.flatMap((o) => (isObject(o) && "transaction" in o && typeof o.transaction === "string" ? [o.transaction.toLowerCase()] : [])),
  );
  const givenRefs = others.flatMap((o) => {
    if (!isObject(o) || !("ref" in o) || !isObject(o.ref)) return [];
    const r = o.ref as Partial<CcdRef>;
    const account = typeof r.sender === "string" ? accountBytes(r.sender) : null;
    return account !== null && !isRefusal(account) && typeof r.nonce === "string" && DECIMAL.test(r.nonce)
      ? [{ account, nonce: BigInt(r.nonce) }]
      : [];
  });
  const isGiven = (hash: string, account: Uint8Array | null, n: bigint | undefined): boolean =>
    givenHashes.has(hash.toLowerCase()) || givenRefs.some((g) => g.nonce === n && sameAccount(g.account, account));

  // Set where the position at issue is under another hash than the node's block at its number: a fault no call passes,
  // whatever read fails beside it (read-status rule 19).
  let mismatch = false;
  try {
    const final = await reader.lastFinal();
    if (typeof final !== "bigint" || final < 0n) throw new Stop("unparseable");
    // A position at issue above the last finalized height is one the node has not reached (read-status rules 4 and 19):
    // the read reads nothing more, and a search position given is carried back for the next call to take.
    if (after !== undefined && after > final) {
      const at = cursor === undefined ? {} : { at: cursor };
      const facts = { seen: [], search: { whole: false, ...at }, history: true, through: final, start: "above-head" as const };
      return decide(facts, q, LEDGER) as CcdStatus;
    }
    // The account's next number at a height: an account the node holds no state for at a block it holds has used none;
    // null at a finalized height whose block the node does not hold.
    const heldNextAt = async (height: bigint | "best"): Promise<bigint | null> => {
      const n = await reader.nextNonce(ref.sender, height);
      if (n === null) return height !== "best" && (await blockAt(height)) === null ? null : 1n;
      if (typeof n !== "bigint" || n < 1n) throw new Stop("unparseable");
      return n;
    };
    // The same, a block the node does not hold being one it shows it does not hold the history of, `history-gap`.
    const nextAt = async (height: bigint | "best"): Promise<bigint> => {
      const n = await heldNextAt(height);
      if (n === null) throw new Stop("history-gap");
      return n;
    };
    const blockAt = async (height: bigint): Promise<{ slotTime: bigint; hash: unknown } | null> => {
      const b: unknown = await reader.block(height);
      if (b === null) return null;
      if (!isObject(b) || typeof b["slotTime"] !== "bigint") throw new Stop("unparseable");
      return { slotTime: b["slotTime"], hash: b["hash"] };
    };
    // Any other position at issue is held to the ledger by its block's hash before anything rests on it
    // (`heldToLedger`). Where it is not held the read goes on, since an act it finds stands, and states no absence.
    const hashAt = async (height: bigint): Promise<unknown> => {
      const b = await blockAt(height);
      return b === null ? null : b.hash;
    };
    const { issued, ...position } = await heldToLedger(ref.position, ref.network, cursor, hashAt, rejected);
    mismatch = position.start === "mismatch";
    const tied = issued === undefined ? {} : { issued };
    const finalBlock = await blockAt(final);
    if (finalBlock === null) throw new Stop("history-gap");
    const nFinal = await nextAt(final);
    const nHead = await nextAt("best");
    const nAfter = after === undefined ? undefined : await nextAt(after);
    // A bound is compared with the final head's own time: `slot_time` is in milliseconds, the expiry in seconds.
    const lapsed = finalBlock.slotTime > BigInt(ref.expiry) * 1000n;
    const value = { consumed: nFinal > nonce, lapsed, mark: "finalized" as const, head: { consumed: nHead > nonce } };

    // The first finalized height in (lo, hi] at which the next number has passed n, its passing at hi known and at lo
    // not, lo -1 for the chain's first block. Each probe narrows the range it is given, so that what a probe read
    // stands where a later one fails. Where the reference states no position the bisection is a listing from the
    // earliest history the node serves (read-status rule 18): a height whose block the node does not hold is below that
    // history, which a node holds from its earliest block on, and the bisection goes on above it, as from a height not
    // passed; where it states one it is `history-gap`.
    const locate = async (n: bigint, range: { lo: bigint; hi: bigint }): Promise<bigint> => {
      while (range.hi - range.lo > 1n) {
        const mid = range.lo + (range.hi - range.lo) / 2n;
        const next = after === undefined ? await heldNextAt(mid) : await nextAt(mid);
        if (next !== null && next > n) range.hi = mid;
        else range.lo = mid;
      }
      return range.hi;
    };
    const blocks = new Map<bigint, readonly CcdBlockItem[]>();
    const itemsAt = async (height: bigint): Promise<readonly CcdBlockItem[]> => {
      let items = blocks.get(height);
      if (items === undefined) {
        items = await reader.items(height);
        if (!Array.isArray(items) || !items.every(isBlockItem)) throw new Stop("unparseable");
        blocks.set(height, items);
      }
      return items;
    };
    // The outcome of an item a finalized block lists: one the node does not hold is `history-gap`, and one out of the
    // reader's form, or not finalized, `unparseable`. Either ends the search, so that the next call reads it again: an
    // item is one the search could not decode only by what it holds (read-status rule 19).
    const outcomeOf = async (hash: string): Promise<InBlock> => {
      const o = await reader.item(hash);
      if (o === null) throw new Stop("history-gap");
      if (!isItem(o) || o.state !== "finalized") throw new Stop("unparseable");
      return o;
    };

    const seen: Seen[] = [];
    const undecoded: Undecoded[] = [];

    // The item at a number of the sender's, located at a height: its Seen; `passed`, an item of the search's that
    // carries no H; `undecoded`, an item the read could not decode, which may be it: it is named, and the search reads
    // on past it; or, where the reference states no position, `below`, a number the bisection located at the earliest
    // block the node holds whose block does not list its item, the node holding no block below: the number passed below
    // the history the node serves, which with no position is no fault, and the search reads on past it. A block that
    // lists neither an item of the sender's at that number nor one the reader cannot decode is `history-gap`: the
    // bisection located the number there by the node's own state, and the scheduler moves an account's next number only
    // by committing the sender's transaction at it to a block, success or reject (concordium-node
    // `concordium-consensus/src/Concordium/Scheduler.hs` at 57ab504c, L202-206 and L320-325), so the node does not hold
    // an item its own state names, and the next call, reading the same finalized block, would find the same
    // (read-status rule 19).
    const readAt = async (
      n: bigint,
      height: bigint,
      outcomeUnknown: "unparseable" | "name",
    ): Promise<Seen | "passed" | "undecoded" | "below"> => {
      const items = await itemsAt(height);
      const it = items.find((i): i is Extract<CcdBlockItem, { sender: Uint8Array }> => !("undecoded" in i) && i.nonce === n && sameAccount(i.sender, sender));
      if (it === undefined) {
        const unread = items.filter((i) => "undecoded" in i);
        if (unread.length === 0) {
          if (after === undefined && height > 0n && (await blockAt(height - 1n)) === null) return "below";
          throw new Stop("history-gap");
        }
        for (const u of unread) undecoded.push({ transaction: u.hash });
        return "undecoded";
      }
      const payload = decodePayload(it.payload);
      if (payload === null) {
        if (outcomeUnknown === "unparseable") throw new Stop("unparseable");
        undecoded.push({ transaction: it.hash });
        return "undecoded";
      }
      const signed = carriesOf(payload, ref.h);
      // The search passes over an item of the sender's that carries no H; the item at the signed number is read whole.
      if (n !== nonce && !signed.carries) return "passed";
      const outcome = await outcomeOf(it.hash);
      if (outcome.unknown === true) {
        if (outcomeUnknown === "unparseable") throw new Stop("unparseable");
        undecoded.push({ transaction: it.hash });
        return "undecoded";
      }
      const presented =
        (await signedDigest({ sender: it.sender, nonce: it.nonce, expiry: it.expiry, energy: it.energy, sponsor: it.sponsor, payload: it.payload })) ===
        ref.signed.toLowerCase();
      return {
        transaction: it.hash,
        position: height,
        mark: "finalized",
        result: outcome.success ? "succeeded" : "failed",
        consumed: n === nonce,
        carries: signed.carries,
        party: sameAccount(it.sender, payee) ? "payee" : sameAccount(it.sender, sender) ? "payer" : "other",
        kind: signed.transfer ? "same" : "other",
        // The account the signed payload names, whatever its result moved: the payee's where one of its transfers names it.
        account: signed.receivers.length === 0 ? "none" : signed.receivers.some((r) => sameAccount(r, payee)) ? "payee" : "other",
        ...(isGiven(it.hash, it.sender, n) ? { given: true } : {}),
        presented: presented ? "yes" : "no",
        moved: movedOf(outcome, it.hash),
        signer: accountText(it.sender),
      };
    };

    // The hint: an item a hash names, taken where the reader gives the height of the block that holds it and its
    // outcome names no effect or event kind the reader does not know. One committed and not yet finalized is read below
    // the final mark; one finalized under another account's signature, which no number of the sender's reaches, is read
    // at the final mark. The sender's own finalized items are read by their numbers, which prevail.
    if (typeof ref.transaction === "string" && ITEM_HASH.test(ref.transaction.toLowerCase())) {
      const hinted = await reader.item(ref.transaction.toLowerCase());
      if (hinted !== null && !isItem(hinted)) throw new Stop("unparseable");
      if (
        hinted !== null &&
        hinted.state !== "received" &&
        hinted.height !== undefined &&
        hinted.unknown !== true &&
        (hinted.state === "committed" || !sameAccount(hinted.sender, sender))
      ) {
        seen.push(hintSeen(ref, hinted as InBlock & { height: bigint }, sender, payee, nonce, isGiven));
      }
    }

    // The item at the signed number, where the last finalized height reads it consumed: a lookup before the search, whose
    // failure, a block that does not list the item the node's state names among them, is `unreadable` by its reason.
    const before = nAfter !== undefined && nAfter > nonce;
    let atNumber: Seen | "passed" | "undecoded" | "below" | undefined;
    if (value.consumed) {
      const height = await locate(nonce, before ? { lo: -1n, hi: after! } : { lo: after ?? -1n, hi: final });
      atNumber = await readAt(nonce, height, "unparseable");
      if (typeof atNumber === "object") seen.push(atNumber);
    }

    const settles = (s: Seen | "passed" | "undecoded" | "below" | undefined): boolean =>
      typeof s === "object" &&
      s.result === "succeeded" &&
      s.carries &&
      s.party === "payer" &&
      s.kind === "same" &&
      s.given !== true &&
      (q.act === "agreement" || s.account === "payee");
    // The search for H runs wherever an act of the sender's carrying H at another number could change the answer
    // (read-status rules 7, 15 and 16): while the signed number is unconsumed, lapsed or not, since the sender's retry
    // at an earlier number can land while the signed one stays open; where it was consumed above the last finalized
    // height; and where the item at it decides nothing on its own, consumed at or before the position at issue included,
    // since an act found decides before any failure reason. The item at the signed number decides only where it is the
    // act asked about and its signed digest is the presented one's (`presented` `yes`), which the one order of rule 15
    // settles on before any item at another number, each `presented` `no`.
    const decides = typeof atNumber === "object" && settles(atNumber) && atNumber.presented === "yes";
    const needSearch = !decides;
    // Where no search runs, a position the caller gave is carried back unchanged, for the next call to take.
    let search: { whole: boolean; at?: CcdSearch; rangeLeft?: false } = cursor === undefined ? { whole: false } : { whole: false, at: cursor };
    // The reason of a read of the search's that ended it at the position the call began from, where one did: the next
    // call would make the reads this one made, so `decide` answers `unreadable` by it unless what was read decides.
    let ended: UnreadableReason | undefined;
    if (needSearch) {
      const begun = cursor?.next ?? nAfter ?? 1n;
      let n = begun;
      let located = 0;
      // Where a read ends the search inside a number's bisection, the range the probes before it narrowed.
      let within: { lo: bigint; hi: bigint } | undefined;
      // Whether the search stopped before the number after the sender's last at the latest head; and whether it stopped
      // at a number not passed at the last finalized height, which only a later finalized height lets it locate.
      let stopped = false;
      let waits = false;
      // A position past the number after the sender's last at the latest head the node serves: an earlier call located
      // numbers, each passed at a finalized height, that this node's state at its head does not hold, so the node is
      // behind what the search read, and its answer shows it does not hold what the read asks. The search reads nothing
      // and ends where the call began: `decide` answers `unreadable`, `history-gap`, unless what was read decides
      // (read-status rule 19).
      if (cursor !== undefined && cursor.next > nHead) {
        ended = "history-gap";
        stopped = true;
        if (cursor.to !== undefined) within = { lo: cursor.from! - 1n, hi: cursor.to };
      }
      for (; !stopped && n < nHead && located < CCD_SEARCH_NUMBERS; n++) {
        if (n === nonce) continue;
        // A number not passed at the last finalized height has its item above it, which the bisection does not reach:
        // the search waits there, with no range left the next call can read, until a later finalized height.
        if (nFinal <= n) {
          stopped = true;
          waits = true;
          break;
        }
        located++;
        // The bisection's range: the one the position carries, where the search resumes inside it at this number and
        // the range is at or below the last finalized height; otherwise from the position at issue to that height.
        const carried = cursor !== undefined && cursor.next === n && cursor.to !== undefined && cursor.to <= final;
        const range = carried ? { lo: cursor.from! - 1n, hi: cursor.to! } : { lo: after !== undefined && nAfter! <= n ? after : -1n, hi: final };
        const wide = range.hi - range.lo;
        let found: Seen | "passed" | "undecoded" | "below";
        try {
          found = await readAt(n, await locate(n, range), "name");
        } catch (e) {
          // Whatever ends a number's reads, a rejection, an answer out of the reader's form, a block the node does not
          // hold, or a block that does not list the item the node's state names at this number, ends the search at this
          // number, inside its bisection where a probe narrowed the range or the position carried one, from which the
          // next call reads it again; the numbers and the probes read before it stand, so a node that serves fewer
          // reads a call than the search needs, as a rate limit makes it, still moves the search on. It moved on where
          // the position it answers is past the one it began from: a number before this one read or passed over, the
          // signed number among them, or the range narrowed. Where it did not, the next call would make the reads this
          // one made: `decide` answers `unreadable` by the reason of the read that ended it, a block that does not list
          // the item its node's state names `history-gap`, unless what was read decides (read-status rule 19).
          within = carried || range.hi - range.lo < wide ? range : undefined;
          if (n === begun && range.hi - range.lo >= wide) ended = rejected(e);
          stopped = true;
          break;
        }
        if (typeof found === "object") seen.push(found);
      }
      // Read to its end where it reached the number after the sender's last at the latest head, it proves no absence all
      // the same, never `proven`, until a run shows the facts it rests on (the profile's rule 15): `decide` answers it
      // `pending`, `absence-unproven`, where it would answer `failed`, `before-position` included.
      const whole = !stopped && n >= nHead;
      search = {
        whole,
        ...(waits ? { rangeLeft: false } : {}),
        at: { next: n, ...(within === undefined ? {} : { from: within.lo + 1n, to: within.hi }), ...tied },
      };
    }

    const facts = {
      seen,
      value,
      search,
      history: true,
      through: final,
      ...(undecoded.length === 0 ? {} : { undecoded }),
      ...(ended === undefined ? {} : { ended }),
      ...position,
    };
    return decide(facts, q, LEDGER) as CcdStatus;
  } catch (e) {
    return unreadable(mismatch ? "position-mismatch" : rejected(e));
  }
}

/**
 * What a signed payload carries: whether it holds H's memo; whether it is a transfer of the sender's, of CCD or of a
 * token, scheduled or encrypted or not, of one transfer or several, and so of the pairing's kind; and the accounts its
 * transfers name. An act of the payer's carrying H that names the payee's account is the act asked about whatever
 * instrument, asset or amount it moved, and whatever else it holds (read-status rules 7 to 10): a scheduled transfer, or
 * a token update of several transfers one of which pays the payee, is never another kind for its form.
 */
function carriesOf(p: CcdPayload, h: CcdRef["h"]): { carries: boolean; transfer: boolean; receivers: readonly Uint8Array[] } {
  switch (p.kind) {
    case "ccd":
    case "memo":
      return { carries: memoCarries(p.memo, h), transfer: true, receivers: [p.receiver] };
    case "plt":
      return { carries: p.transfers.some((t) => memoCarries(t.memo, h)), transfer: true, receivers: p.transfers.flatMap((t) => (t.receiver === null ? [] : [t.receiver])) };
    case "other":
      return { carries: false, transfer: false, receivers: [] };
  }
}

/**
 * What an item's outcome moved: each transfer it lists, named by the item's hash and its index among them, with the
 * decimals of its amount: six for CCD, in microCCD, and a PLT's own.
 */
function movedOf(outcome: InBlock, hash: string): Moved[] {
  return outcome.transfers.map((t, place) => ({
    asset: t.kind === "ccd" ? "CCD" : (t.tokenId ?? ""),
    amount: t.amount.toString(),
    to: accountText(t.receiver),
    transaction: hash,
    place,
    decimals: t.kind === "ccd" ? CCD_DECIMALS : t.decimals!,
  }));
}

/**
 * An item a hint names, read from its outcome alone at the mark the node answers and the height of the block that holds
 * it: committed and not yet finalized, or finalized under another account's signature. It carries H where exactly one
 * transfer's memo is H; it consumed the signed number where the reader read its header's number in that block and its
 * sender is the reference's.
 */
function hintSeen(
  ref: CcdRef & { transaction?: string },
  it: InBlock & { height: bigint },
  sender: Uint8Array,
  payee: Uint8Array | null,
  nonce: bigint,
  isGiven: (hash: string, account: Uint8Array | null, n: bigint | undefined) => boolean,
): Seen {
  const hash = ref.transaction!.toLowerCase();
  const carrying = it.transfers.filter((t) => memoCarries(transferMemo(t), ref.h));
  const t = carrying.length === 1 ? carrying[0]! : undefined;
  const from = it.sender ?? new Uint8Array(32);
  return {
    transaction: hash,
    position: it.height,
    mark: it.state,
    result: it.success ? "succeeded" : "failed",
    consumed: it.nonce === nonce && sameAccount(from, sender),
    carries: t !== undefined,
    party: sameAccount(from, payee) ? "payee" : sameAccount(from, sender) ? "payer" : "other",
    kind: "same",
    account: t === undefined ? "none" : sameAccount(t.receiver, payee) ? "payee" : "other",
    ...(isGiven(hash, it.sender, it.nonce) ? { given: true } : {}),
    // The outcome shows neither the signed header nor the payload, so no member of the payment presented.
    presented: "unshown",
    moved: movedOf(it, hash),
    ...(it.sender === null ? {} : { signer: accountText(it.sender) }),
  };
}

function isBlockItem(v: unknown): v is CcdBlockItem {
  if (!isObject(v) || typeof v["hash"] !== "string") return false;
  if (v["undecoded"] === true) return true;
  return (
    v["sender"] instanceof Uint8Array &&
    v["sender"].length === 32 &&
    typeof v["nonce"] === "bigint" &&
    typeof v["expiry"] === "bigint" &&
    typeof v["energy"] === "bigint" &&
    (v["sponsor"] === null || (v["sponsor"] instanceof Uint8Array && v["sponsor"].length === 32)) &&
    v["payload"] instanceof Uint8Array
  );
}

/** An answer of `GetBlockItemStatus` in the reader's form. */
export function isItem(v: unknown): v is CcdItem {
  if (!isObject(v)) return false;
  if (v["state"] === "received") return true;
  if ((v["state"] !== "finalized" && v["state"] !== "committed") || typeof v["success"] !== "boolean") return false;
  const sender = v["sender"];
  if (sender !== null && !(sender instanceof Uint8Array)) return false;
  if (v["unknown"] !== undefined && typeof v["unknown"] !== "boolean") return false;
  if (v["height"] !== undefined && typeof v["height"] !== "bigint") return false;
  if (v["nonce"] !== undefined && typeof v["nonce"] !== "bigint") return false;
  const transfers = v["transfers"];
  return (
    Array.isArray(transfers) &&
    transfers.every(
      (t: unknown) =>
        isObject(t) &&
        (t["kind"] === "ccd" ? t["decimals"] === undefined : t["kind"] === "plt" && isDecimals(t["decimals"])) &&
        t["receiver"] instanceof Uint8Array &&
        typeof t["amount"] === "bigint" &&
        (t["memo"] === null || t["memo"] instanceof Uint8Array),
    )
  );
}

/** The decimals of a CCD amount, in microCCD (concordium-grpc-api `v2/concordium/types.proto` L328 at 30c79ca0). */
const CCD_DECIMALS = 6;

/** A `TokenAmount`'s `decimals`, a `uint32` (`v2/concordium/protocol-level-tokens.proto` L49 at 30c79ca0). */
function isDecimals(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
}

/**
 * A search position in the form `CcdSearch` states: a number from 1; where it carries a bisection's range, its two
 * heights, the first at or below the second; and where it carries items the search could not decode, their hashes.
 */
function isSearch(c: unknown): c is CcdSearch {
  if (!isObject(c) || typeof c["next"] !== "bigint" || c["next"] < 1n) return false;
  const u = c["undecoded"];
  if (u !== undefined && !(Array.isArray(u) && u.every((t) => typeof t === "string" && t !== ""))) return false;
  const { from, to } = c;
  if (from === undefined && to === undefined) return true;
  return typeof from === "bigint" && typeof to === "bigint" && from >= 0n && from <= to;
}

/**
 * The number of the position at issue a reference states, the finalized height the read starts from: undefined where it
 * states none, and null where its `position` is not one: an object whose `number` is a bigint below 2^64 and whose
 * `hash` is 64 hex digits in lower case, the spelling the option states it in (`isAtIssue`).
 */
function startOf(ref: CcdRef): bigint | undefined | null {
  const p: unknown = ref.position;
  if (p === undefined) return undefined;
  return isAtIssue(p, "ccd") ? p.number : null;
}

/** A reference in the form `reference` writes it. */
function isRef(ref: unknown): ref is CcdRef & { transaction?: string } {
  return (
    isObject(ref) &&
    typeof ref["network"] === "string" &&
    normalHash(ref["h"] as CcdRef["h"]) !== null &&
    typeof ref["sender"] === "string" &&
    !isRefusal(accountBytes(ref["sender"])) &&
    typeof ref["nonce"] === "string" &&
    DECIMAL.test(ref["nonce"]) &&
    BigInt(ref["nonce"]) < 1n << 64n &&
    typeof ref["expiry"] === "number" &&
    Number.isSafeInteger(ref["expiry"]) &&
    ref["expiry"] >= 0 &&
    typeof ref["payee"] === "string" &&
    !isRefusal(accountBytes(ref["payee"])) &&
    typeof ref["signed"] === "string" &&
    normalHash(ref["signed"] as CcdRef["h"]) !== null &&
    (ref["transaction"] === undefined || typeof ref["transaction"] === "string")
  );
}
