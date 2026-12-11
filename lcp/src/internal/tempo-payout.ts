/**
 * The read of a payout Tempo's x402 facilitator makes to a seller (x402-exact-eip155-tempo-settlement.md): the
 * `transferWithMemo` on Tempo, of the token and the amount its settle response names, to the seller's address, whose
 * memo is keccak-256 of the payout id. It observes and decides nothing: the sale's answer is the read of the buyer's
 * payment.
 */
import { addressWord, bytesOf, hexOf, keccakHex, uintOf, type Hex } from "../evm-abi.js";
import { isAddress, isObject, normalHash, uint256Of } from "../fields.js";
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

/** The blocks of the widest page `search` asks. */
const MAX_SPAN = BigInt(SEARCH_PAGE_BLOCKS);

/**
 * Where the search for one payout reads on from, which only a read of that payout takes: `memo`, the payout's memo;
 * `from`, the Tempo block it reads on from; or, where `until` is given, the lowest block it can begin at, `until` the
 * highest, the read not yet having found between them the first block whose time is at or after 600 seconds before the
 * payment's, or, with `logs`, the first block whose logs the node holds; `span`, where the endpoint answered a page of
 * fewer blocks than the read asked, the blocks of the last page it answered; and `unheld`, where the node held no block
 * below the one the search began at, and that block is above where it would begin.
 */
export interface TempoPayoutSearch {
  readonly memo: Hex;
  readonly from: bigint;
  readonly until?: bigint;
  readonly logs?: true;
  readonly span?: bigint;
  readonly unheld?: true;
}

/**
 * A payout for the read to look for on Tempo, as the facilitator's settle response names it: its
 * `extensions.tempoSettlement`'s `payoutId`, `network` (the Tempo network's CAIP-2 id), `token`, `amount`, in the
 * token's base units, and `to`, the address it pays; `settlement`, the response's own `transaction`, the payment's
 * transaction on its own network; `reader`, a reader of the Tempo network, which needs `block` and `logs`; and `search`,
 * the position an earlier read of this payout returned.
 */
export interface TempoPayoutQuery {
  readonly payoutId: string;
  readonly network: string;
  readonly token: string;
  readonly amount: string;
  readonly to: string;
  readonly settlement: string;
  readonly reader: EvmReader;
  readonly search?: TempoPayoutSearch;
}

/**
 * What the read of a payout observed on Tempo. `found`: the transfer, its transaction, its block (`position`), the mark
 * that block is at (`finality`), the account that sent it (`from`), and what moved, whose `place` is the transfer's
 * `TransferWithMemo` log's position among its receipt's logs. `not-found`: no such transfer in the blocks read, with
 * whether blocks below Tempo's latest head are left to read (`rangeLeft`), where the next call reads on from, and
 * `unheld` where the node held no block below the one the search began at, which is above the payment's own start, so
 * that the blocks between were not read. `unreadable`: a read did not complete, or the query is out of its form, with
 * its reason, and, where the read got so far, where the next call reads on from. `mismatch`: the settle response is of
 * another payment, its `settlement` not the transaction the payment's answer names, or pays another address, its `to`
 * not the option's `extra.tempoSettlement`; nothing is read on Tempo. `no-payment`: the answer given names no payment to
 * the option's payee, so no block tells where to begin; nothing is read.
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
  | { readonly state: "not-found"; readonly rangeLeft: boolean; readonly search: TempoPayoutSearch; readonly unheld?: true }
  | { readonly state: "unreadable"; readonly reason: UnreadableReason; readonly search?: TempoPayoutSearch }
  | { readonly state: "mismatch"; readonly member: "settlement" | "to" }
  | { readonly state: "no-payment" };

function isSearch(s: unknown): s is TempoPayoutSearch {
  if (!isObject(s) || normalHash(s["memo"]) === null || typeof s["from"] !== "bigint" || s["from"] < 0n) return false;
  const until = s["until"];
  if (until !== undefined && (typeof until !== "bigint" || until < s["from"])) return false;
  if (s["logs"] !== undefined && (s["logs"] !== true || until === undefined)) return false;
  if (s["unheld"] !== undefined && s["unheld"] !== true) return false;
  return s["span"] === undefined || (typeof s["span"] === "bigint" && s["span"] >= 1n);
}

function isPayoutQuery(q: unknown): q is TempoPayoutQuery & { readonly token: Hex } {
  if (!isObject(q)) return false;
  const { payoutId, network, token, amount, to, settlement, search: at } = q;
  return (
    typeof payoutId === "string" &&
    payoutId.length > 0 &&
    payoutId.length <= MAX_PAYOUT_ID &&
    payoutId.isWellFormed() &&
    typeof network === "string" &&
    isAddress(token) &&
    uint256Of(amount) !== undefined &&
    isAddress(to) &&
    normalHash(settlement) !== null &&
    (at === undefined || isSearch(at))
  );
}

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
 * Looks on Tempo for the payout `q` names, of the payment `paid`: its transaction and its block on the network `base`
 * reads, and `to`, the option's `extra.tempoSettlement`. The settle response must name that transaction as its
 * `settlement` and that address as its `to`, else `mismatch`, and a search position given must be one of this payout's,
 * by its memo, else `unreadable`, `unparseable`.
 *
 * The search begins at Tempo's first block whose time is at or after 600 seconds before the payment's block's, which it
 * finds down from the latest head, at a doubling distance and then by halving, one block's time a step, so that a
 * payment read soon after it landed asks the node for no old block. A block the node does not hold is below that start:
 * the search begins above it, and states so (`unheld`). It reads the token's `TransferWithMemo` logs to `to` carrying
 * the memo, up to Tempo's latest head, in the pages `search` reads, at most eight a call, and ends at the first page that
 * lists such a transfer of the amount, the first in which is the payout. A page the node does not hold is below the
 * start too: the search finds, by halving, the first block whose logs it holds, and reads on from there. Each step and
 * each page is kept in the position a call answers, from which the next reads on.
 */
export async function tempoPayout(paid: { readonly to: Hex; readonly transaction: Hex; readonly block: bigint }, base: EvmReader, q: unknown): Promise<TempoPayout> {
  if (!isPayoutQuery(q)) return { state: "unreadable", reason: "unparseable" };
  if (!same(normalHash(q.settlement), normalHash(paid.transaction))) return { state: "mismatch", member: "settlement" };
  if (!same(q.to, paid.to)) return { state: "mismatch", member: "to" };
  const memo = keccakHex(q.payoutId);
  const given = q.search;
  if (given !== undefined && !same(given.memo, memo)) return { state: "unreadable", reason: "unparseable" };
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

  const amount = uint256Of(q.amount)!;
  const filter: Filter = { address: q.token, topics: [TRANSFER_WITH_MEMO_TOPIC, null, hexOf(addressWord(paid.to)), memo] };
  const isPayout = (l: EvmLog): boolean => {
    const data = bytesOf(l.data);
    return (
      same(l.address, q.token) &&
      l.topics.length === 4 &&
      same(l.topics[0], TRANSFER_WITH_MEMO_TOPIC) &&
      same(topicAddress(l.topics[2]), paid.to) &&
      same(l.topics[3], memo) &&
      data !== undefined &&
      data.length === 32 &&
      uintOf(data) === amount
    );
  };

  let from = given?.from ?? 0n;
  // A node whose head is below the blocks an earlier call read does not hold the range this one asks.
  if (from > latest + 1n) return unread("history-gap");
  let until = given === undefined ? latest + 1n : given.until;
  if (until !== undefined && until > latest + 1n) until = latest + 1n;
  let logs = given?.logs === true;
  let unheld = given?.unheld === true;
  let span = given?.span;
  const position = (): TempoPayoutSearch => ({
    memo,
    from,
    ...(until === undefined ? {} : { until }),
    ...(until !== undefined && logs ? { logs: true as const } : {}),
    ...(span !== undefined && span < MAX_SPAN ? { span } : {}),
    ...(unheld ? { unheld: true as const } : {}),
  });

  let time: bigint | undefined;
  let hit: EvmLogEntry | undefined;
  for (let pages = 0; hit === undefined; ) {
    // Where the search begins, by halving: the first block whose time is at or after the start, or, once the node has
    // refused a page it does not hold, whose logs it holds.
    while (until !== undefined && from < until) {
      let below: boolean;
      let at: bigint;
      if (logs) {
        at = (from + until) / 2n;
        try {
          await reader.logs!({ address: filter.address!, topics: filter.topics, fromBlock: at, toBlock: at });
          below = false;
        } catch (e) {
          const why = rejected(e);
          if (why !== "history-gap") return unread(why, position());
          below = true;
        }
      } else {
        if (time === undefined) {
          const t = await timeOf(base, paid.block);
          if (typeof t !== "bigint") return unread(t.unreadable, position());
          time = t - CLOCK_ALLOWANCE;
        }
        // Twice as far below the head as the lowest block found so far, or halfway down, whichever is nearer the head.
        const doubled = 2n * until - latest - 2n;
        const half = (from + until) / 2n;
        at = doubled > half ? doubled : half;
        const t = await timeOf(reader, at);
        if (typeof t !== "bigint" && t.unreadable !== "history-gap") return unread(t.unreadable, position());
        // A block the node does not hold is below where the search can begin. Where the search begins above such a block,
        // and no block it holds stands between, it begins above where it would (`unheld`).
        below = typeof t !== "bigint" || t < time;
        if (below) unheld = typeof t !== "bigint";
      }
      if (below) from = at + 1n;
      else until = at;
    }
    until = undefined;
    logs = false;
    // Page by page, so that the page that lists the transfer is the last one read.
    if (pages === MAX_SEARCH_PAGES) return { state: "not-found", rangeLeft: true, search: position(), ...(unheld ? { unheld } : {}) };
    const s = await search(reader, [filter], from, latest, { pages: 1, ...(span === undefined ? {} : { span }) });
    if ("unreadable" in s) {
      if (s.unreadable !== "history-gap") return unread(s.unreadable, position());
      // The node holds no logs from `from`: the search begins at the first block whose logs it holds.
      from += 1n;
      until = latest + 1n;
      logs = true;
      unheld = true;
      continue;
    }
    pages++;
    span = s.span;
    hit = s.entries.filter(isPayout).sort(byPlace)[0];
    if (hit !== undefined) break;
    if (s.whole) {
      // Read to the latest head: the next call reads again the blocks above the final one, which can still change.
      const next = heads.final.number + 1n;
      if (next > from) from = next;
      return { state: "not-found", rangeLeft: false, search: position(), ...(unheld ? { unheld } : {}) };
    }
    from = s.at!;
  }
  from = hit.blockNumber;
  let receipt: EvmReceipt | null;
  try {
    receipt = await reader.receipt(hit.transactionHash);
  } catch (e) {
    return unread(rejected(e), position());
  }
  if (receipt === null) return unread("history-gap", position());
  if (!isReceipt(receipt) || !namesAsked(receipt.transactionHash, hit.transactionHash) || !receipt.logs.every(isLog)) {
    return unread("unparseable", position());
  }
  const place = receipt.logs.findIndex(isPayout);
  const sender = topicAddress(receipt.logs[place]?.topics[1]);
  if (receipt.status !== 1 || sender === undefined) return unread("unparseable", position());
  const at = receipt.blockNumber;
  return {
    state: "found",
    transaction: receipt.transactionHash,
    position: at,
    finality: at <= heads.final.number ? "finalized" : at <= heads.safe.number ? "safe" : "latest",
    from: sender,
    moved: { asset: q.token.toLowerCase(), amount: amount.toString(), to: paid.to.toLowerCase(), transaction: receipt.transactionHash, place },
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
