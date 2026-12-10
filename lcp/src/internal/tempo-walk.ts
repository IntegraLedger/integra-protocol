/**
 * The block walk of the profile `eip155-block-walk` on the searches of the pairings that live on Tempo alone
 * (`mpp/charge/tempo/split-memo`, `mpp/session/tempo`, `mpp/subscription/tempo`): whether a read walks, through what,
 * from where, and the walk position it takes. Tempo and Moderato are networks that profile lists from their first block
 * (`BLOCK_WALK_NETWORKS`). A read walks only from the position at issue its reference states, which the pairing's
 * `reference` takes from the challenge the payment answers, through a reader with `headers`, `blockReceipts` and `raw`,
 * which `TempoSearchReader` takes from `EvmReader`, from the block after that position; a walk position given is this
 * search's only where it began there and carries the digest of the network, of the search's filters and of H
 * (`searchDigest`), the filters being fixed by the reference alone, so that every call of one sale's read gives the
 * same digest and another sale's gives another, whether or not its filters name H: the session's search reads every
 * opening of the payer at the escrow, and two sales of one payer there have the same filters.
 */
import { isObject } from "../fields.js";
import type { Hex } from "../evm-abi.js";
import { rejected, type EvmCursor } from "./evm.js";
import { searchDigest, walkFloor, type EvmBlockReader, type EvmProof, type WalkFilter } from "./evm-block-walk.js";
import type { EvmSearchReader } from "./evm-search.js";
import type { StatusAnswer } from "./read.js";

/** Where a Tempo read walks, and the walk position it carries. */
export interface TempoWalk {
  /** The walk's start, the block after the position at issue the reference states; block 0 where it states none. */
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
 * reference states a position at issue (`after`, its block), the network is one the profile `eip155-block-walk` lists
 * from a block at or below the walk's start, and the reader has `headers`, `blockReceipts` and `raw`: where it states
 * none, no walk, as on every other family. `unparseable` where the search position given carries a walk position that
 * did not begin at this walk's start or that walks another network, other filters or another H, one carried from
 * another sale's search or made under another stated position, refused before it is read.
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
 * The Tempo pairings' own reading of a position at issue past the instrument's lapse, a rule each profile states as its
 * own under `read-status` rule 28 (mpp-charge-tempo-split-memo.md rule 13; mpp-session-evm-tempo.md rules 6 and 7), its
 * `before-position` resting on the lapse and naming no transaction, where `read-status` rule 16's names the transaction
 * that consumed the instrument: where the reference states a position at issue (`after`, its block) whose block's
 * timestamp is at or past the instrument's bound `bound` (a `validBefore`, or a key authorization's `expiry`), no block
 * at or after the position can include the instrument, Tempo's node refusing it there (tempoxyz/tempo `tempo/v1.19.3`
 * `crates/evm/src/handler.rs:466-471`; `crates/precompiles/src/account_keychain/mod.rs:316-321`) and no block after it
 * being earlier in seconds, so the position is above every act under the instrument. A read that would answer `failed`
 * for any reason but `before-position` answers `failed`, `before-position`, at the final mark `final`, naming no
 * transaction, through the head that answer states, with the foreign items it met: it states that the instrument could
 * land only before the position, and claims nothing of what happened there, so it never answers `instrument-unused`
 * there, whose mark a replay ring can have evicted. It reads only an answer `decide` already gave as `failed`, which it
 * gives only where no act asked about was found and the search proved absence, so it never overrides an act found. Any
 * other answer stands. The position's header is read only then, once; a read of it that fails is `unreadable` by its
 * reason, and one out of form `unparseable`.
 */
export async function pastLapse<P, M, C>(
  answer: StatusAnswer<P, M, C>,
  after: bigint | undefined,
  bound: bigint | null | undefined,
  final: M,
  reader: Pick<EvmSearchReader, "block">,
): Promise<StatusAnswer<P, M, C>> {
  if (answer.state !== "failed" || answer.reason === "before-position" || after === undefined || bound === undefined || bound === null) return answer;
  let at: unknown;
  try {
    at = await reader.block(after);
  } catch (e) {
    return { state: "unreadable", reason: rejected(e), foreign: [] };
  }
  if (!isObject(at) || at["number"] !== after || typeof at["timestamp"] !== "bigint") return { state: "unreadable", reason: "unparseable", foreign: [] };
  if (at["timestamp"] < bound) return answer;
  return { state: "failed", reason: "before-position", finality: final, through: answer.through, foreign: answer.foreign };
}
