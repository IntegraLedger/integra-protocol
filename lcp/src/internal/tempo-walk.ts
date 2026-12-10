/**
 * The block walk of the profile `eip155-block-walk` on the searches of the pairings that live on Tempo alone
 * (`mpp/charge/tempo/split-memo`, `mpp/session/tempo`, `mpp/subscription/tempo`): whether a read walks, through what,
 * from where, and the walk position it takes. Tempo and Moderato are networks that profile lists from their first block
 * (`BLOCK_WALK_NETWORKS`). A read walks only from a position the caller gives, through a reader with `headers`,
 * `blockReceipts` and `raw`, which `TempoSearchReader` takes from `EvmReader`, from the block after that position; a walk
 * position given is this search's only where it began there and carries the digest of the network and of the search's
 * filters (`searchDigest`), the filters being fixed by the reference alone, so that every call of one sale's read gives
 * the same digest.
 */
import type { Hex } from "../evm-abi.js";
import type { EvmCursor } from "./evm.js";
import { searchDigest, walkFloor, type EvmBlockReader, type EvmProof, type WalkFilter } from "./evm-block-walk.js";
import type { EvmSearchReader } from "./evm-search.js";

/** Where a Tempo read walks, and the walk position it carries. */
export interface TempoWalk {
  /** The walk's start, the block after the position the caller gave; block 0 where it gave none. */
  readonly start: bigint;
  /** The digest of the network and the search's filters (`searchDigest`), which the walk's position carries. */
  readonly digest: Hex;
  /** The reader members the walk reads through; absent where the read makes no walk. */
  readonly reader?: EvmBlockReader;
  /** The walk position the search position given carries, where the read walks: the walk is then the search. */
  readonly carried?: EvmProof;
}

/**
 * Where a Tempo read whose search reads `filters` walks. It walks only where the caller gives a position (`after`), the
 * network is one the profile `eip155-block-walk` lists from a block at or below the walk's start, and the reader has
 * `headers`, `blockReceipts` and `raw`: with no position given, no walk, as on every other family. `unparseable` where the
 * search position given carries a walk position that did not begin at this walk's start or that walks another network or
 * other filters, one carried from another sale's search or given with another position, refused before it is read.
 */
export function tempoWalk(
  reader: EvmSearchReader,
  network: string,
  after: bigint | undefined,
  filters: readonly WalkFilter[],
  search: EvmCursor | undefined,
): TempoWalk | "unparseable" {
  const start = after !== undefined ? after + 1n : 0n;
  const digest = searchDigest(network, filters);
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
