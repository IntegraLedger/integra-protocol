/**
 * The read of a payout Tempo's x402 facilitator makes to a seller (x402-exact-eip155-tempo-settlement.md): the
 * `transferWithMemo` on Tempo, of the token and the amount its settle response names, to the seller's address, whose
 * memo is keccak-256 of the payout id. It observes and decides nothing: the sale's answer is the read of the buyer's
 * payment.
 */
import { addressWord, bytesOf, hexOf, keccakHex, uintOf, type Hex } from "../evm-abi.js";
import { isAddress, isObject, uint256Of } from "../fields.js";
import { isLog, isReceipt, namesAsked, rejected, type EvmLog, type EvmLogEntry, type EvmMark, type EvmReader, type EvmReceipt } from "./evm.js";
import { MAX_SEARCH_PAGES, SEARCH_PAGE_BLOCKS, headsOf, same, search, topicAddress, type Filter } from "./evm-x402.js";
import type { Moved, UnreadableReason } from "./read.js";

/** keccak256("TransferWithMemo(address,address,uint256,bytes32)"), the TIP-20 event of a `transferWithMemo`. */
const TRANSFER_WITH_MEMO_TOPIC = keccakHex("TransferWithMemo(address,address,uint256,bytes32)");

/**
 * The seconds before the payment's block's time at which the search begins: the two chains keep their own clocks, and a
 * payout made at once is in a block whose time can be below the payment's.
 */
const CLOCK_ALLOWANCE = 600n;

/** The longest payout id the read takes. */
const MAX_PAYOUT_ID = 1024;

/**
 * Where the search for a payout reads on from: `from`, the Tempo block it begins at; or, where `to` is given, the
 * lowest block it can begin at, `to` the highest, the read not yet having found between them the first block whose time
 * is at or after 600 seconds before the payment's; and `span`, where the endpoint answered a page of fewer blocks than the read asked, the
 * blocks of the last page it answered.
 */
export interface TempoPayoutSearch {
  readonly from: bigint;
  readonly to?: bigint;
  readonly span?: bigint;
}

/**
 * A payout for the read to look for on Tempo, as the facilitator's settle response names it in its
 * `extensions.tempoSettlement`: that object's `payoutId`, `network` (the Tempo network's CAIP-2 id), `token` and
 * `amount`, in the token's base units; with `reader`, a reader of that network, which needs `block` and `logs`; and
 * `search`, the position an earlier read of the payout returned.
 */
export interface TempoPayoutQuery {
  readonly payoutId: string;
  readonly network: string;
  readonly token: string;
  readonly amount: string;
  readonly reader: EvmReader;
  readonly search?: TempoPayoutSearch;
}

/**
 * What the read of a payout observed on Tempo. `found`: the transfer, its transaction, its block (`position`), the mark
 * that block is at (`finality`), the account that sent it (`from`), and what moved, whose `place` is the transfer's
 * `TransferWithMemo` log's position among its receipt's logs. `not-found`: no such transfer in the blocks read, with
 * whether the read has blocks left to read below Tempo's latest head (`rangeLeft`) and where the next call reads on
 * from. `unreadable`: a read of Tempo, or of the time of the payment's block, did not complete, with its reason, and
 * where the next call reads on from, where the read got so far.
 */
export type TempoPayout =
  | {
      readonly state: "found";
      readonly transaction: Hex;
      readonly position: bigint;
      readonly finality: EvmMark;
      readonly from: Hex;
      readonly moved: Moved;
    }
  | { readonly state: "not-found"; readonly rangeLeft: boolean; readonly search: TempoPayoutSearch }
  | { readonly state: "unreadable"; readonly reason: UnreadableReason; readonly search?: TempoPayoutSearch };

function isSearch(s: unknown): s is TempoPayoutSearch {
  if (!isObject(s) || typeof s["from"] !== "bigint" || s["from"] < 0n) return false;
  if (s["to"] !== undefined && (typeof s["to"] !== "bigint" || s["to"] < s["from"])) return false;
  return s["span"] === undefined || (typeof s["span"] === "bigint" && s["span"] >= 1n);
}

function isPayoutQuery(q: unknown): q is TempoPayoutQuery & { readonly token: Hex } {
  if (!isObject(q)) return false;
  const { payoutId, network, token, amount, search: at } = q;
  return (
    typeof payoutId === "string" &&
    payoutId.length > 0 &&
    payoutId.length <= MAX_PAYOUT_ID &&
    payoutId.isWellFormed() &&
    typeof network === "string" &&
    isAddress(token) &&
    uint256Of(amount) !== undefined &&
    (at === undefined || isSearch(at))
  );
}

/** The blocks of the widest page `search` asks. */
const MAX_SPAN = BigInt(SEARCH_PAGE_BLOCKS);

/** A block's time through a reader, or the reason its read did not complete. */
async function timeOf(reader: EvmReader, at: bigint): Promise<bigint | { readonly unreadable: UnreadableReason }> {
  if (reader.block === undefined) return { unreadable: "transport" };
  try {
    const b: unknown = await reader.block(at);
    return isObject(b) && b["number"] === at && typeof b["timestamp"] === "bigint" ? b["timestamp"] : { unreadable: "unparseable" };
  } catch (e) {
    return { unreadable: rejected(e) };
  }
}

/**
 * Looks on Tempo for the payout `q` names, to `to`, the seller's address there, of the payment that landed at block
 * `paid` of the network `base` reads. The search begins at Tempo's first block whose time is at or after 600 seconds
 * before that block's, which it finds down from the latest head, at a doubling distance and then by halving, one block's time a step, so that
 * a payment read soon after it landed asks the node for no old block; and it reads the token's `TransferWithMemo` logs to `to`
 * carrying the memo, up to Tempo's latest head, in the pages `search` reads, at most eight a call, and ends at the first
 * page that lists such a transfer of the amount, the first in which is the payout. Each step and each page is kept in
 * the position a call answers, from which the next reads on.
 */
export async function tempoPayout(to: Hex, paid: bigint, base: EvmReader, q: unknown): Promise<TempoPayout> {
  if (!isPayoutQuery(q)) return { state: "unreadable", reason: "unparseable" };
  const given = q.search;
  const unread = (reason: UnreadableReason, at: TempoPayoutSearch | undefined = given): TempoPayout => ({
    state: "unreadable",
    reason,
    ...(at === undefined ? {} : { search: at }),
  });
  const reader: unknown = q.reader;
  if (!isReader(reader)) return unread("transport");
  if (reader.network !== q.network) return unread("chain-mismatch");
  const heads = await headsOf(reader);
  if ("unreadable" in heads) return unread(heads.unreadable);
  const latest = heads.latest!.number;

  let from = given?.from ?? 0n;
  // A node whose head is below the blocks an earlier call read does not hold the range this one asks.
  if (from > latest + 1n) return unread("history-gap");
  let high = given === undefined ? latest + 1n : (given.to ?? from);
  if (high > latest + 1n) high = latest + 1n;
  if (from < high) {
    const time = await timeOf(base, paid);
    if (typeof time !== "bigint") return unread(time.unreadable);
    const begins = time - CLOCK_ALLOWANCE;
    while (from < high) {
      // Twice as far below the head as the lowest block found so far, or halfway down, whichever is nearer the head.
      const doubled = 2n * high - latest - 2n;
      const half = (from + high) / 2n;
      const at = doubled > half ? doubled : half;
      const t = await timeOf(reader, at);
      if (typeof t !== "bigint") return unread(t.unreadable, { from, to: high });
      if (t >= begins) high = at;
      else from = at + 1n;
    }
  }

  const memo = keccakHex(q.payoutId);
  const amount = uint256Of(q.amount)!;
  const filter: Filter = { address: q.token, topics: [TRANSFER_WITH_MEMO_TOPIC, null, hexOf(addressWord(to)), memo] };
  const isPayout = (l: EvmLog): boolean => {
    const data = bytesOf(l.data);
    return (
      same(l.address, q.token) &&
      l.topics.length === 4 &&
      same(l.topics[0], TRANSFER_WITH_MEMO_TOPIC) &&
      same(topicAddress(l.topics[2]), to) &&
      same(l.topics[3], memo) &&
      data !== undefined &&
      data.length === 32 &&
      uintOf(data) === amount
    );
  };
  // Page by page, so that the page that lists the transfer is the last one read.
  let at = from;
  let span = given?.span;
  const reached = (block: bigint): TempoPayoutSearch => ({ from: block, ...(span !== undefined && span < MAX_SPAN ? { span } : {}) });
  let hit: EvmLogEntry | undefined;
  for (let pages = 0; hit === undefined; pages++) {
    if (pages === MAX_SEARCH_PAGES) return { state: "not-found", rangeLeft: true, search: reached(at) };
    const s = await search(reader, [filter], at, latest, { pages: 1, ...(span === undefined ? {} : { span }) });
    if ("unreadable" in s) return unread(s.unreadable, reached(at));
    span = s.span;
    hit = s.entries.filter(isPayout).sort(byPlace)[0];
    if (hit !== undefined) break;
    if (s.whole) {
      // Read to the latest head: the next call reads again the blocks above the final one, which can still change.
      const next = heads.final.number + 1n;
      return { state: "not-found", rangeLeft: false, search: reached(next > from ? next : from) };
    }
    at = s.at!;
  }
  let receipt: EvmReceipt | null;
  try {
    receipt = await reader.receipt(hit.transactionHash);
  } catch (e) {
    return unread(rejected(e), reached(hit.blockNumber));
  }
  if (receipt === null) return unread("history-gap", reached(hit.blockNumber));
  if (!isReceipt(receipt) || !namesAsked(receipt.transactionHash, hit.transactionHash) || !receipt.logs.every(isLog)) {
    return unread("unparseable", reached(hit.blockNumber));
  }
  const place = receipt.logs.findIndex(isPayout);
  const sender = topicAddress(receipt.logs[place]?.topics[1]);
  if (receipt.status !== 1 || sender === undefined) return unread("unparseable", reached(hit.blockNumber));
  const position = receipt.blockNumber;
  return {
    state: "found",
    transaction: receipt.transactionHash,
    position,
    finality: position <= heads.final.number ? "finalized" : position <= heads.safe.number ? "safe" : "latest",
    from: sender,
    moved: { asset: q.token.toLowerCase(), amount: amount.toString(), to: to.toLowerCase(), transaction: receipt.transactionHash, place },
  };
}

/** Log entries in the order the ledger holds them. */
function byPlace(a: EvmLogEntry, b: EvmLogEntry): number {
  return a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : a.logIndex - b.logIndex;
}

/** A reader that can serve the search: an object with `block` and `logs`. */
function isReader(r: unknown): r is EvmReader {
  return isObject(r) && typeof r["block"] === "function" && typeof r["logs"] === "function";
}
