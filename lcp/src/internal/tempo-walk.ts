/**
 * The block walk of the profile `eip155-block-walk` on the searches of the pairings that live on Tempo alone
 * (`mpp/charge/tempo/split-memo`, `mpp/session/tempo`, `mpp/subscription/tempo`): whether a read walks, through what,
 * from where, and the walk position it takes. Tempo and Moderato are networks that profile lists from their first block
 * (`BLOCK_WALK_NETWORKS`). A read walks only from a position the caller gives, through a reader with `headers`,
 * `blockReceipts` and `raw`, which `TempoSearchReader` takes from `EvmReader`, from the block after that position; a walk
 * position given is this search's only where it began there and carries the digest of the network, of the search's
 * filters and of H (`searchDigest`), the filters being fixed by the reference alone, so that every call of one sale's read
 * gives the same digest and another sale's gives another, whether or not its filters name H: the session's search reads
 * every opening of the payer at the escrow, and two sales of one payer there have the same filters.
 */
import { isObject } from "../fields.js";
import type { Hex } from "../evm-abi.js";
import { rejected, type EvmCursor, type EvmReceipt } from "./evm.js";
import { searchDigest, walkFloor, type EvmBlockReader, type EvmProof, type WalkFilter, type WalkMet } from "./evm-block-walk.js";
import type { EvmSearchReader } from "./evm-search.js";
import type { StatusAnswer, UnreadableReason } from "./read.js";

/** Where a Tempo read walks, and the walk position it carries. */
export interface TempoWalk {
  /** The walk's start, the block after the position the caller gave; block 0 where it gave none. */
  readonly start: bigint;
  /** The digest of the network, the search's filters and H (`searchDigest`), which the walk's position carries. */
  readonly digest: Hex;
  /** The reader members the walk reads through; absent where the read makes no walk. */
  readonly reader?: EvmBlockReader;
  /** The walk position the search position given carries, where the read walks: the walk is then the search. */
  readonly carried?: EvmProof;
}

/**
 * Where a Tempo read for the sale whose ATR hash is `h`, whose search reads `filters`, walks. It walks only where the
 * caller gives a position (`after`), the network is one the profile `eip155-block-walk` lists from a block at or below the
 * walk's start, and the reader has `headers`, `blockReceipts` and `raw`: with no position given, no walk, as on every other
 * family. `unparseable` where the search position given carries a walk position that did not begin at this walk's start
 * or that walks another network, other filters or another H, one carried from another sale's search or given with another
 * position, refused before it is read.
 */
export function tempoWalk(
  reader: EvmSearchReader,
  network: string,
  h: Hex,
  after: bigint | undefined,
  filters: readonly WalkFilter[],
  search: EvmCursor | undefined,
): TempoWalk | "unparseable" {
  const start = after !== undefined ? after + 1n : 0n;
  const digest = searchDigest(network, filters, [h]);
  const given = search?.proof;
  if (given !== undefined && (given.from !== start || given.filters.toLowerCase() !== digest)) return "unparseable";
  const floor = walkFloor(network);
  const walks =
    after !== undefined &&
    floor !== undefined &&
    start >= floor &&
    filters.length > 0 &&
    typeof reader.headers === "function" &&
    typeof reader.blockReceipts === "function" &&
    typeof reader.raw === "function";
  if (!walks) return { start, digest };
  const members: EvmBlockReader = {
    headers: (a, b) => reader.headers!(a, b),
    blockReceipts: (h) => reader.blockReceipts!(h),
    receipt: (t) => reader.receipt(t),
    raw: (t) => reader.raw(t),
  };
  return { start, digest, reader: members, ...(given === undefined ? {} : { carried: given }) };
}

/**
 * The block a walk is held at, so that the next call meets again what this call's walk met and a lookup by hash in the
 * next call can miss: the lowest of `unread`, the block of a transaction the walk met and the read could not read, and
 * the blocks `met` of the transactions the walk met above the final head `final`, which can still change; undefined
 * where there is none.
 */
export function walkHold(unread: bigint | undefined, met: readonly bigint[], final: bigint): bigint | undefined {
  let hold = unread;
  for (const b of met) if (b > final && (hold === undefined || b < hold)) hold = b;
  return hold;
}

/**
 * Whether what a read classed contradicts its read of the value: a transaction it classed as taking the value
 * (`Seen.consumed`) at a block at or below the final head `final`, while the value reads unconsumed at the final mark.
 * Each Tempo value the reads hold keeps every take at or below the final mark: an expiring nonce's mark, read at the last
 * block below its `validBefore` once the final head is past it, is set by the only blocks that can include the
 * transaction and evicted only once `validBefore` has passed (tempoxyz/tempo `tempo/v1.19.3`
 * `crates/evm/src/handler.rs:466-471`, `crates/precompiles/src/nonce/mod.rs:123-171`); a nonce lane's and the protocol
 * nonce's count only grow; and the keychain never clears a key slot or a burn mark
 * (`crates/precompiles/src/account_keychain/mod.rs:316-334`, `:1245-1256`). So a receipt that places such a take at or
 * below the final head, read by the transaction's hash from an index that can keep a replaced block's receipt or answer
 * an edited one, is not of the chain the value was read on, and the search it stands in is not read whole. False where
 * the read holds no value read (`value` undefined).
 */
export function contradicts(
  value: { readonly consumed: boolean } | undefined,
  seen: readonly { readonly consumed: boolean; readonly position?: bigint }[],
  final: bigint,
): boolean {
  return value !== undefined && !value.consumed && seen.some((s) => s.consumed && s.position !== undefined && s.position <= final);
}

/**
 * Records in `placed` where the receipt a read classed the transaction `hash` by places it, for `offChain` and
 * `offEarlierChain`: the block hash a receipt read by the transaction's hash names, null where it names none, by the hash
 * in lowercase. A transaction classed by what the walk met of it (`met`, `walkMet`), its receipt held whole to its
 * block's header, is taken out of it, as its receipt by hash, where a read before the search placed it, is set aside.
 */
export function placeRead(placed: Map<string, string | null>, hash: string, receipt: EvmReceipt, met: WalkMet | undefined): void {
  if (met !== undefined) placed.delete(hash.toLowerCase());
  else placed.set(hash.toLowerCase(), typeof receipt.blockHash === "string" ? receipt.blockHash : null);
}

/**
 * The transactions a read classed by a receipt it read by their hash that names a block the walk read in this call under
 * another hash than the walk read for it, or under none, each with that block, the lowest first. Such a receipt is not of
 * the chain the walk read, each header of which is linked to the one before it: a receipt cache that kept a replaced
 * block's receipt, or an edit. `placed` holds the block hash each such receipt names (null where it names none), by the
 * transaction's hash in lowercase; a transaction read by the receipt the walk held whole to its block's header is not in
 * it, and the walk's own hashes are `hashes` (`Walked.hashes`).
 */
export function offChain(
  placed: ReadonlyMap<string, string | null>,
  seen: readonly { readonly transaction: string; readonly position?: bigint }[],
  hashes: ReadonlyMap<bigint, Hex>,
): { readonly transaction: string; readonly block: bigint }[] {
  const out: { transaction: string; block: bigint }[] = [];
  for (const s of seen) {
    const key = s.transaction.toLowerCase();
    if (!placed.has(key) || s.position === undefined || out.some((o) => o.transaction.toLowerCase() === key)) continue;
    const read = hashes.get(s.position);
    const named = placed.get(key);
    if (read !== undefined && (named === null || named === undefined || named.toLowerCase() !== read.toLowerCase())) out.push({ transaction: s.transaction, block: s.position });
  }
  return out.sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : 0));
}

/**
 * The transactions a read classed by a receipt it read by their hash that names a block the walk read in an earlier
 * call, from the start of the walk position the call was given (`carried.from`) to below the block it carries next
 * (`carried.next`), and did not read in this call, each with that block and the reason it does not hold: that block's
 * header is read again by its number, once in the call (`reader.headers(n, n)`), and the receipt holds only where the
 * hash it names is that header's, as `offChain` holds one to a block the walk read in the call. `unparseable` where the
 * hashes differ, the receipt names none, or the header is out of form; `history-gap` where the endpoint does not hold
 * the header; the reader's reason where the read fails. The walk position keeps no list of the hashes it read: one
 * header read for each such block, rarely more than one a call, holds the receipt instead.
 */
export async function offEarlierChain(
  placed: ReadonlyMap<string, string | null>,
  seen: readonly { readonly transaction: string; readonly position?: bigint }[],
  hashes: ReadonlyMap<bigint, Hex>,
  carried: EvmProof | undefined,
  reader: EvmBlockReader | undefined,
): Promise<{ readonly transaction: string; readonly block: bigint; readonly why: UnreadableReason }[]> {
  if (carried === undefined || reader === undefined) return [];
  const read = new Map<bigint, Hex | UnreadableReason>();
  const out: { transaction: string; block: bigint; why: UnreadableReason }[] = [];
  for (const s of seen) {
    const key = s.transaction.toLowerCase();
    const b = s.position;
    if (!placed.has(key) || b === undefined || b < carried.from || b >= carried.next || hashes.has(b)) continue;
    if (out.some((o) => o.transaction.toLowerCase() === key)) continue;
    if (!read.has(b)) {
      let got: Hex | UnreadableReason;
      try {
        const page: unknown = await reader.headers(b, b);
        const h: unknown = Array.isArray(page) ? page[0] : undefined;
        got =
          h === null
            ? "history-gap"
            : isObject(h) && h["number"] === b && typeof h["hash"] === "string" && /^0x[0-9a-fA-F]{64}$/.test(h["hash"])
              ? (h["hash"] as Hex)
              : "unparseable";
      } catch (e) {
        got = rejected(e);
      }
      read.set(b, got);
    }
    const got = read.get(b)!;
    const named = placed.get(key);
    if (!got.startsWith("0x")) out.push({ transaction: s.transaction, block: b, why: got as UnreadableReason });
    else if (named === null || named === undefined || named.toLowerCase() !== got.toLowerCase()) out.push({ transaction: s.transaction, block: b, why: "unparseable" });
  }
  return out.sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : 0));
}

/**
 * `read-status` rule 16's reading of a position given past the instrument's lapse (mpp-charge-tempo-split-memo.md rule
 * 13): where the query gives a position (`after`) whose block's timestamp is at or past the instrument's bound `bound`
 * (a `validBefore`, or a key authorization's `expiry`), no block at or after the position can include the instrument,
 * Tempo's node refusing it there (tempoxyz/tempo `tempo/v1.19.3` `crates/evm/src/handler.rs:466-471`;
 * `crates/precompiles/src/account_keychain/mod.rs:316-321`) and no block after it being earlier in seconds, so the
 * position given is above every act under the instrument. A read that would answer `failed` for any reason but
 * `before-position` answers `failed`, `before-position`, at the final mark `final`, naming no transaction, with the
 * foreign items it met: it states that the instrument could land only before the position given, and claims nothing of
 * what happened there, so it never answers `instrument-unused` there, whose mark a replay ring can have evicted. Any
 * other answer stands. The position's header is read only then, once; a read of it that fails is `unreadable` by its
 * reason, and one out of form `unparseable`.
 */
export async function pastLapse<P, M, C>(
  answer: StatusAnswer<P, M, C>,
  query: unknown,
  bound: bigint | null | undefined,
  final: M,
  reader: Pick<EvmSearchReader, "block">,
): Promise<StatusAnswer<P, M, C>> {
  const after = isObject(query) ? query["after"] : undefined;
  if (answer.state !== "failed" || answer.reason === "before-position" || typeof after !== "bigint" || bound === undefined || bound === null) return answer;
  let at: unknown;
  try {
    at = await reader.block(after);
  } catch (e) {
    return { state: "unreadable", reason: rejected(e), foreign: [] };
  }
  if (!isObject(at) || at["number"] !== after || typeof at["timestamp"] !== "bigint") return { state: "unreadable", reason: "unparseable", foreign: [] };
  if (at["timestamp"] < bound) return answer;
  return { state: "failed", reason: "before-position", finality: final, foreign: answer.foreign };
}
