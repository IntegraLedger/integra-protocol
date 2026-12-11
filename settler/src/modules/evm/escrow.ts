/**
 * The read of an auth-capture escrow's later message: a capture, a void or a refund that x402's lifecycle manager sends
 * on a payment an earlier hold opened in the commerce-payments escrow. lcp does not decode these messages, so the
 * module reads them itself, from the escrow's own state and events, by the payment's hash as the escrow computes it.
 *
 * The escrow keeps, per payment, a capturable and a refundable amount. A capture moves its amount from the first to the
 * second, a refund takes its amount from the second, a void and a reclaim empty the first. The capturable amount never
 * rises again once a hold is made, and a capture or refund of zero reverts, so the pair the receiver authorizer signs as
 * the message's expected amounts, once left, never returns. A capture or refund whose expected amounts still stand has
 * not landed, and the escrow takes it as signed; one whose expected amounts no longer stand can never be taken as signed
 * again. A void is in the same position while the capturable amount is above zero. The escrow itself does not compare
 * a call with the expected amounts: the same capture or refund call sent twice executes twice, so it is the module that
 * sends a message's call at most once (`unexecutedAt`).
 */
import { ReaderError, type EvmLogEntry, type EvmReader, type Hex } from "@integraledger/lcp/evm";
import { resolveAuthCaptureDeployment } from "@x402/evm";
import { decodeFunctionResult, encodeFunctionData, keccak256, parseAbi, toFunctionSelector, toHex } from "viem";
import { outcomeOf, type ChainRead, type ReadAnswer, type X402Payment } from "../../module.js";
import { rpcCall } from "./node.js";
import { finalizedReceipt, nonceProof, passedAtFinalized } from "./nonce-proof.js";

const INFO =
  "(address operator,address payer,address receiver,address token,uint120 maxAmount,uint48 preApprovalExpiry,uint48 authorizationExpiry,uint48 refundExpiry,uint16 minFeeBps,uint16 maxFeeBps,address feeReceiver,uint256 salt)";
const ESCROW = parseAbi([
  `function getHash(${INFO} paymentInfo) view returns (bytes32)`,
  "function paymentState(bytes32) view returns (bool hasCollectedPayment, uint120 capturableAmount, uint120 refundableAmount)",
]);
/** The escrow's `void`, as its call data starts. */
const VOID_CALL = toFunctionSelector(parseAbi([`function void(${INFO} paymentInfo)`])[0]!).toLowerCase();

/** Whether call data is the escrow's `void`. */
export function isVoidCall(data: string): boolean {
  return data.toLowerCase().startsWith(VOID_CALL);
}

/**
 * The escrow's events that change a payment's amounts, by their topic: the hash of the event's name and its parameters'
 * types alone, a tuple's as its members' types in brackets, with no member's name.
 */
const topic = (signature: string): Hex => keccak256(toHex(signature)).toLowerCase() as Hex;
/** The payment's tuple as an event's signature names it: its members' types, in order. */
const INFO_TYPES = "(address,address,address,address,uint120,uint48,uint48,uint48,uint16,uint16,address,uint256)";
const AUTHORIZED = topic(`PaymentAuthorized(bytes32,${INFO_TYPES},uint256,address)`);
const CHARGED_V10 = topic(`PaymentCharged(bytes32,${INFO_TYPES},uint256,address,uint16,address)`);
const CHARGED_V11 = topic(`PaymentCharged(bytes32,${INFO_TYPES},uint256,address,uint256,address)`);
/** v1.0's capture names its fee in basis points, v1.1's as an amount. */
const CAPTURED_V10 = topic("PaymentCaptured(bytes32,uint256,uint16,address)");
const CAPTURED_V11 = topic("PaymentCaptured(bytes32,uint256,uint256,address)");
const VOIDED = topic("PaymentVoided(bytes32,uint256)");
const RECLAIMED = topic("PaymentReclaimed(bytes32,uint256)");
const REFUNDED = topic("PaymentRefunded(bytes32,uint256,address)");

/** A payment's amounts in the escrow, and whether a hold or charge was ever made of it (`hasCollectedPayment`). */
type Amounts = { readonly collected: boolean; readonly capturable: bigint; readonly refundable: bigint };

/** The message as the escrow takes it: its type, the payment's tuple, and the amounts and fee terms it names. */
interface Message {
  readonly type: "capture" | "void" | "refund";
  readonly escrow: Hex;
  readonly info: Record<string, unknown>;
  readonly amount?: bigint;
  readonly expected?: { readonly capturable: bigint; readonly refundable: bigint };
  readonly fee?: { readonly bps?: bigint; readonly amount?: bigint; readonly receiver: string };
  /** For a refund, the token collector it names, which the receiver authorizer signs: the deployment's. */
  readonly collector?: string;
  /** For a capture that also voids the payment's remainder (`carriesVoid`). */
  readonly voids?: true;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The message a later payload carries, or undefined where it is not one the escrow could take. */
function messageOf(p: X402Payment): Message | undefined {
  const body = p.payload.payload;
  const extra = p.requirements.extra as Record<string, unknown> | undefined;
  const deployment = resolveAuthCaptureDeployment(typeof extra?.["authCaptureEscrow"] === "string" ? extra["authCaptureEscrow"] : undefined);
  if (!isObject(body) || deployment === undefined) return undefined;
  const type = body["type"];
  const i = body["paymentInfo"];
  if ((type !== "capture" && type !== "void" && type !== "refund") || !isObject(i)) return undefined;
  try {
    const info = {
      operator: String(i["operator"]),
      payer: String(i["payer"]),
      receiver: String(i["receiver"]),
      token: String(i["token"]),
      maxAmount: BigInt(String(i["maxAmount"])),
      preApprovalExpiry: Number(BigInt(String(i["preApprovalExpiry"]))),
      authorizationExpiry: Number(BigInt(String(i["authorizationExpiry"]))),
      refundExpiry: Number(BigInt(String(i["refundExpiry"]))),
      minFeeBps: Number(BigInt(String(i["minFeeBps"]))),
      maxFeeBps: Number(BigInt(String(i["maxFeeBps"]))),
      feeReceiver: String(i["feeReceiver"]),
      salt: BigInt(String(i["salt"])),
    };
    const base: Message = { type: type as Message["type"], escrow: deployment.escrow.toLowerCase() as Hex, info };
    if (type === "void") return base;
    const expected = { capturable: BigInt(String(body["expectedCapturableAmount"])), refundable: BigInt(String(body["expectedRefundableAmount"])) };
    const amount = BigInt(String(body["amount"]));
    if (type === "refund") return { ...base, amount, expected, collector: deployment.operatorRefundCollector.toLowerCase() };
    const receiver = String(body["feeReceiver"]).toLowerCase();
    const fee =
      body["feeAmount"] !== undefined
        ? { amount: BigInt(String(body["feeAmount"])), receiver }
        : { bps: BigInt(String(body["feeBps"])), receiver };
    return { ...base, amount, expected, fee, ...(carriesVoid(body) ? { voids: true as const } : {}) };
  } catch {
    return undefined;
  }
}

/** The 32-byte words of a log's data, as unsigned integers. */
function words(data: Hex): bigint[] {
  const out: bigint[] = [];
  for (let i = 2; i + 64 <= data.length; i += 64) out.push(BigInt(`0x${data.slice(i, i + 64)}`));
  return out;
}

/** The amount an event of the escrow moves: a hold's or charge's after the payment's twelve words, else its first. */
function movedBy(log: { topics: readonly Hex[]; data: Hex }): bigint {
  const t0 = log.topics[0];
  return (t0 === AUTHORIZED || t0 === CHARGED_V10 || t0 === CHARGED_V11 ? chargedAmount(log) : words(log.data)[0]) ?? 0n;
}

/** The payment's amounts after `log`, from its amounts before it. */
function after(s: Amounts, log: { topics: readonly Hex[]; data: Hex }): Amounts {
  const t0 = log.topics[0];
  const a = movedBy(log);
  if (t0 === AUTHORIZED) return { collected: true, capturable: s.capturable + a, refundable: s.refundable };
  if (t0 === CHARGED_V10 || t0 === CHARGED_V11) return { collected: true, capturable: s.capturable, refundable: s.refundable + a };
  if (t0 === CAPTURED_V10 || t0 === CAPTURED_V11) return { ...s, capturable: s.capturable - a, refundable: s.refundable + a };
  if (t0 === VOIDED || t0 === RECLAIMED) return { ...s, capturable: 0n };
  if (t0 === REFUNDED) return { ...s, refundable: s.refundable - a };
  return s;
}

/**
 * The payment's amounts before `log`, from its amounts after it: `after` undone. A void's and a reclaim's event name
 * the capturable amount they emptied; a hold or charge is the payment's first event, before which nothing was collected.
 */
function before(s: Amounts, log: { topics: readonly Hex[]; data: Hex }): Amounts {
  const t0 = log.topics[0];
  const a = movedBy(log);
  if (t0 === AUTHORIZED) return { collected: false, capturable: s.capturable - a, refundable: s.refundable };
  if (t0 === CHARGED_V10 || t0 === CHARGED_V11) return { collected: false, capturable: s.capturable, refundable: s.refundable - a };
  if (t0 === CAPTURED_V10 || t0 === CAPTURED_V11) return { ...s, capturable: s.capturable + a, refundable: s.refundable - a };
  if (t0 === VOIDED || t0 === RECLAIMED) return { ...s, capturable: s.capturable + a };
  if (t0 === REFUNDED) return { ...s, refundable: s.refundable + a };
  return s;
}

/** The amount of a hold's or charge's event: the word after the payment's twelve. */
function chargedAmount(log: { data: Hex }): bigint | undefined {
  return words(log.data)[12];
}

/**
 * Whether `log` is the escrow's event of the message itself: its kind, its amount, for a capture its fee terms, and for
 * a refund its token collector.
 */
function isOf(m: Message, log: { topics: readonly Hex[]; data: Hex }): boolean {
  const t0 = log.topics[0];
  const w = words(log.data);
  switch (m.type) {
    case "void":
      return t0 === VOIDED;
    case "refund":
      return t0 === REFUNDED && w[0] === m.amount && w[1] !== undefined && `0x${w[1].toString(16).padStart(40, "0")}` === m.collector;
    case "capture": {
      const receiver = w[2] === undefined ? undefined : `0x${w[2].toString(16).padStart(40, "0")}`;
      if (receiver !== m.fee?.receiver) return false;
      if (t0 === CAPTURED_V11) return w[0] === m.amount && m.fee?.amount !== undefined && w[1] === m.fee.amount;
      if (t0 === CAPTURED_V10) return w[0] === m.amount && m.fee?.bps !== undefined && w[1] === m.fee.bps;
      return false;
    }
  }
}

/** Whether the payment's amounts `s` are those under which the escrow takes the message as signed. */
function stands(m: Message, s: Amounts): boolean {
  if (m.type === "void") return s.capturable > 0n;
  return s.capturable === m.expected!.capturable && s.refundable === m.expected!.refundable;
}

/**
 * Whether the payment's amounts `s` show that the message can never be taken as signed again. Once a hold is made its
 * capturable amount never rises, and while it stays the same the refundable amount only falls (a refund; a capture
 * moves both): so a capture or refund is past once the capturable amount is below the one it expects, or equal with the
 * refundable amount below. A void is past once a collected payment has nothing capturable.
 */
function past(m: Message, s: Amounts): boolean {
  if (!s.collected) return false;
  if (m.type === "void") return s.capturable === 0n;
  const e = m.expected!;
  return s.capturable < e.capturable || (s.capturable === e.capturable && s.refundable < e.refundable);
}

/**
 * Whether the payment's amounts `s` show that no call of the message can execute any more, whatever transaction carries
 * it: the escrow reverts a capture above the capturable amount, which never rises once a hold is made; a refund above
 * the refundable amount, which rises only by what is captured, so never past the two amounts together; and a void of a
 * payment with nothing capturable.
 */
function never(m: Message, s: Amounts): boolean {
  if (!s.collected) return false;
  if (m.type === "void") return s.capturable === 0n;
  if (m.type === "capture") return s.capturable < m.amount!;
  return s.capturable + s.refundable < m.amount!;
}

/**
 * A transaction the module signed for the message's own call (a capture's, not the void of its remainder) that may have
 * been given to a node: its hash, and its sending account and nonce where the module still keeps its signed bytes.
 */
export interface SignedCall {
  readonly hash: string;
  readonly from?: Hex;
  readonly nonce?: bigint;
}

/** The most blocks one `eth_getLogs` call of the read asks for: nodes that bound a call's range take this many. */
export const LOG_SPAN = 2_000n;

const unreadable = (reason: "transport" | "unparseable" | "history-gap"): ChainRead =>
  outcomeOf({ state: "unreadable", reason, foreign: [] });

function answer(a: ReadAnswer): ChainRead {
  return outcomeOf(a);
}

/**
 * A `pending` answer of the escrow's read, which states `rangeLeft` false: the read keeps no search position across
 * calls and reads the escrow's events to the block it fixes in one call, so it leaves no range unread below that block.
 * What it waits for (a block's finalization, a transaction the node holds unmined, the send a held claim makes, a
 * message whose amounts no longer stand and whose event it has not found) only a later block shows (read-status rules
 * 13 and 19).
 */
function waiting(reason: "below-mark" | "instrument-live" | "search-incomplete", transaction?: string): ChainRead {
  return outcomeOf({ state: "pending", reason, ...(transaction === undefined ? {} : { transaction }), rangeLeft: false, foreign: [] });
}

/**
 * The read of an escrow's later message, at the mark `finalized`. `at.transaction` is the transaction the record names
 * for the claim, the last one the module named before sending it; `at.from` the position at issue the hold's option
 * states, carried in the message's requirements or kept at the hold's settle: a block at or below the chain as it stood
 * when H was made, before the hold, so before anything of the payment. In this order:
 *
 * - The transaction the record names, where the node shows its receipt: reverted, `failed` (`transaction-failed`),
 *   naming it; executed with the escrow's event of this message, `settled`, naming it. Either in a block above the
 *   finalized one is `pending` (`below-mark`). Where the node holds it unmined (it shows it with no block), `pending`
 *   (`below-mark`) naming it. Where the node shows it in a block and no receipt of it, it is not held: where the node
 *   shows it, or another signed at its nonce, in a block, `settled` where the finalized chain shows one of them
 *   executed with the message's event (`own`, below), naming that one; else the read goes on.
 * - The `pending` transaction count of each of the gas key's own addresses (`keys`, the accounts that sign and send the
 *   escrow's calls, whatever contract `PaymentInfo.operator` names), then one block fixed (the latest) for the escrow's
 *   amounts for the payment and each address's mined count. Where the amounts are still those the message expects (for
 *   a void, a capturable amount above zero), the message has not landed: `pending` (`instrument-live`), so a held claim
 *   may send the identical message again, unless an address's pending count is above its mined count, a transaction
 *   the node held unmined, which may be this message: `pending` (`below-mark`), and nothing is sent. A send the node held when the
 *   pending count was read is either mined by the fixed block, its effect in the amounts, or counted unmined. An
 *   endpoint whose reads do not show a transaction it accepted cannot be told from one that holds none.
 * - Otherwise the escrow's events for the payment after `from`, to the fixed block, asked for `LOG_SPAN` blocks at a
 *   time, are replayed from the amounts at `from`, which are those at the fixed block with the events since undone (no
 *   state older than the fixed block is read). Where the amounts at `from` show the message can never be taken as
 *   signed (`past`), `failed` (`before-position`) naming nothing, once `from` is at or below the finalized block, and
 *   `pending` (`below-mark`) before. The event of this message applied where its expected
 *   amounts stood is the message landing, `settled` naming its transaction; else the first event after which the
 *   message can never be taken as signed, `failed` (`instrument-consumed`) naming it; either above the finalized block
 *   is `pending` (`below-mark`). Where neither is found, `pending` (`search-incomplete`). Where the hold's option
 *   states no position (`from` absent), no events are searched: the message is read by the transactions the record
 *   names alone, and otherwise stays `pending` (`search-incomplete`), as no block bounds where its events start.
 *
 * Every `pending` answer states `rangeLeft` false: the read reads the events to the fixed block in one call and keeps no
 * search position, so no range is left unread below that block, and only a later block changes what it waits for. A
 * `failed` answer states as `through` the block the read reached for it: for `before-position` and
 * `instrument-consumed`, the fixed block, to which it read the escrow's amounts and events; for `transaction-failed`,
 * the finalized block it read first, at or above the reverted receipt's block, the read reading no later block for it.
 *
 * A capture that also carries the void of the payment's remainder (`carriesVoid`) is `settled` only once
 * that void is done: where its capture landed at or below the finalized block, the capturable amount at the finalized
 * block is above zero, and no void the module sent for it was reverted (the transaction named last), it is `pending`:
 * `below-mark` where the capturable amount at the latest block is zero or a transaction of the gas key is unmined, else
 * `instrument-live`, so that a held claim sends the void (`voidOf`, `captureLanded`). A void the escrow reverted leaves
 * the capture's own answer, `settled`. `voids` reads a capture as carrying that void where its row's claim carried it,
 * whatever body is presented now.
 *
 * `own` is every transaction the module signed for the message's own call that may have been given to a node
 * (`SignedCall`). The escrow takes a call whatever amounts the message expects, so one of them that executed is the
 * message landing wherever the amounts stood, and no answer is `failed` for good while one of them may have executed
 * the message or may still: `before-position` and `instrument-consumed` above are given only where, at one
 * finalized block named by its hash, every one of them is shown unable to. Its nonce is not yet taken there (the key's
 * count) and the amounts there let no call of the message execute any more (`never`); or its nonce is taken, and the
 * finalized chain shows what took it: a receipt of one signed at that nonce that reverted, or another transaction of
 * the key (`nonceProof`). Where the finalized chain shows one of them executed with the message's event (its receipt,
 * or the events of the block that holds it, read by that block's hash, where the node shows no receipt), `settled`
 * naming it. Otherwise `pending` (`below-mark`) naming the row's transaction: a lookup that finds nothing decides
 * nothing.
 *
 * A node call that fails is `unreadable`, and nothing is sent on it.
 */
export async function escrowRead(
  reader: EvmReader,
  rpc: string,
  keys: readonly Hex[],
  p: X402Payment,
  at: { readonly deadline: number; readonly from?: unknown; readonly transaction?: string },
  voids = false,
  own: readonly SignedCall[] = [],
): Promise<ChainRead> {
  const m = withVoid(messageOf(p), voids);
  if (m === undefined) return unreadable("unparseable");
  try {
    const hash = await hashOf(reader, rpc, m, at.deadline);
    const amountsAt = async (block: bigint): Promise<Amounts> => {
      const out = await reader.call(m.escrow, encodeFunctionData({ abi: ESCROW, functionName: "paymentState", args: [hash] }), block);
      const [collected, capturable, refundable] = decodeFunctionResult({ abi: ESCROW, functionName: "paymentState", data: out }) as readonly [boolean, bigint, bigint];
      return { collected, capturable, refundable };
    };
    const finalized = await reader.blockNumber("finalized");
    const ofMessage = (log: { address: Hex; topics: readonly Hex[]; data: Hex }) => log.address === m.escrow && log.topics[1] === hash && isOf(m, log);

    // Whether the transaction named last is the void of the payment's remainder, sent once the capture landed, and the
    // escrow reverted it: the capture's answer is then its own, and the void is not sent again.
    let voidReverted = false;
    // The capture landed by `tx`, at or below the finalized block: settled, unless it voids the payment's remainder and
    // that void is still to land. While the payment's capturable amount at the finalized block is above zero and no void
    // of it the module sent was reverted, the void is due: `pending` (`below-mark`) where the capturable amount at the
    // latest block is zero (a void above the finalized block) or a transaction of the key is unmined, which may be the
    // void; else `pending` (`instrument-live`), so a held claim sends the void (`voidDue`).
    const landed = async (tx: Hex): Promise<ChainRead> => {
      const settled = answer({ state: "settled", transaction: tx, finality: "finalized", presented: "yes", foreign: [] });
      if (m.voids !== true || voidReverted || (await amountsAt(finalized)).capturable === 0n) return settled;
      const unmined = await Promise.all(keys.map((k) => nonce(rpc, k, "pending", at.deadline)));
      const head = await latest(rpc, at.deadline);
      const [now, mined] = await Promise.all([amountsAt(head), Promise.all(keys.map((k) => nonce(rpc, k, head, at.deadline)))]);
      const held = now.capturable === 0n || unmined.some((n, i) => n > mined[i]!);
      return waiting(held ? "below-mark" : "instrument-live");
    };

    // What the finalized chain shows of the transactions signed for the message's call at one nonce of one account:
    // `executed`, one of them with the message's event; `dead`, none executed the message and none ever can; `open`,
    // the nonce is not taken at the finalized block `f`; `unknown`, nothing the chain as read shows.
    const fateOf = async (group: readonly SignedCall[], f: FinalizedBlock): Promise<{ readonly executed: Hex } | "dead" | "open" | "unknown"> => {
      const { from, nonce } = group[0]!;
      // The key's count at `f`, by its hash; where the node serves no state there, the count at its latest block, by
      // its hash, at or below the nonce, with `f` shown an ancestor of that block (`passedAtFinalized`). Where neither
      // shows the count, the nonce is not shown open, and the finalized chain's other facts below decide.
      if (from !== undefined && nonce !== undefined && (await passedAtFinalized(rpc, from, nonce, at.deadline, f).catch(() => true)) === false) return "open";
      for (const t of group) {
        const tx = t.hash.toLowerCase() as Hex;
        const r = await finalizedReceipt(rpc, tx, at.deadline);
        if (r === undefined) continue;
        if (r.status === 0) return "dead";
        const shown = await reader.receipt(tx);
        return shown !== null && shown.status === 1 && shown.logs.some(ofMessage) ? { executed: tx } : "unknown";
      }
      if (from === undefined || nonce === undefined) return "unknown";
      const since = at.from === undefined ? {} : { from: BigInt(String(at.from)) };
      const proof = await nonceProof(rpc, from, nonce, group.map((t) => t.hash), { deadline: at.deadline, ...since });
      if (proof.answer === "taken-by-another") return "dead";
      if (proof.answer !== "ours") return "unknown";
      // One of them is in a block of the finalized chain, and the node shows no receipt of it: that block's own events
      // of the payment, read by the block's hash, which has one answer on every node that holds it.
      const inBlock = await rpcCall(rpc, "eth_getLogs", [{ blockHash: proof.block, address: m.escrow, topics: [null, hash] }], at.deadline);
      if (!Array.isArray(inBlock)) throw new ReaderError("malformed", "the node's logs are not a list");
      const executed = inBlock.some((l: unknown) => {
        if (!isObject(l) || typeof l["address"] !== "string" || typeof l["data"] !== "string" || !Array.isArray(l["topics"])) return false;
        if (typeof l["transactionHash"] !== "string" || l["transactionHash"].toLowerCase() !== proof.transaction.toLowerCase()) return false;
        if (typeof l["blockHash"] !== "string" || l["blockHash"].toLowerCase() !== proof.block.toLowerCase()) return false;
        return ofMessage({ address: l["address"].toLowerCase() as Hex, topics: l["topics"].map((x) => String(x).toLowerCase() as Hex), data: l["data"] as Hex });
      });
      return executed ? { executed: proof.transaction.toLowerCase() as Hex } : "unknown";
    };
    // The transactions signed for the message's call, by the account and nonce each was signed at; one whose signed
    // bytes are no longer kept alone.
    const groups = (): SignedCall[][] => {
      const by = new Map<string, SignedCall[]>();
      for (const t of own) {
        const k = t.from === undefined || t.nonce === undefined ? `hash:${t.hash.toLowerCase()}` : `${t.from.toLowerCase()}:${t.nonce}`;
        by.set(k, [...(by.get(k) ?? []), t]);
      }
      return [...by.values()];
    };
    const ofPayment = (log: { address: Hex; topics: readonly Hex[] }) => log.address === m.escrow && log.topics[1] === hash;
    // Whether the amounts at the finalized block `f` let no call of the message execute any more (`never`): the amounts
    // there, by its hash; where the node serves no state there, for a capture of an amount or a void, the payment's
    // void or reclaim (`drains`) in a block at or below `f` that the finalized chain shows executed, after which
    // nothing is capturable for good. Neither shown, it is not.
    const neverAt = async (f: FinalizedBlock, drains: readonly EvmLogEntry[]): Promise<boolean> => {
      const amounts = await amountsAtHash(rpc, m.escrow, hash, f, at.deadline).catch(() => undefined);
      if (amounts !== undefined) return never(m, amounts);
      if (m.type === "refund" || (m.type === "capture" && !(m.amount! > 0n))) return false;
      for (const log of drains) {
        if (log.blockNumber <= f.number && (log.topics[0] === VOIDED || log.topics[0] === RECLAIMED) && ofPayment(log) && (await executedIn(rpc, log, at.deadline))) return true;
      }
      return false;
    };
    // A `failed` answer, given only where the finalized chain shows that no transaction signed for the message's call
    // executed it or ever can; `settled` where it shows one that did; else `pending` (`below-mark`), naming the row's.
    const unlessOwn = async (failed: ChainRead, drains: readonly EvmLogEntry[]): Promise<ChainRead> => {
      if (own.length === 0) return failed;
      const f = await finalizedBlock(rpc, at.deadline);
      let final: boolean | undefined;
      for (const group of groups()) {
        const fate = await fateOf(group, f);
        if (fate === "dead") continue;
        if (typeof fate === "object") return landed(fate.executed);
        if (fate === "open" && (final ??= await neverAt(f, drains))) continue;
        return waiting("below-mark", (at.transaction ?? group.at(-1)!.hash).toLowerCase());
      }
      return failed;
    };

    if (at.transaction !== undefined) {
      const tx = at.transaction.toLowerCase() as Hex;
      const r = await reader.receipt(tx);
      if (r !== null) {
        if (r.blockNumber > finalized) return waiting("below-mark", tx);
        // Final only on the finalized chain: the receipt's block, by its hash, shown below the finalized block's own hash.
        const onChain = await finalizedReceipt(rpc, tx, at.deadline);
        if (onChain === undefined || onChain.status !== r.status) return waiting("below-mark", tx);
        if (r.status === 0 && m.voids === true && (await reader.transaction(tx))?.input.toLowerCase().startsWith(VOID_CALL)) voidReverted = true;
        else if (r.status === 0) return answer({ state: "failed", reason: "transaction-failed", transaction: tx, finality: "finalized", through: finalized, foreign: [] });
        else if (r.logs.some(ofMessage)) return landed(tx);
      } else {
        // No receipt shown. Held only where the node shows the transaction with no block: one it shows in a block, with
        // no receipt (a node that dropped old receipts, or answers the receipt from another node), is not held, and
        // the finalized chain's facts decide it.
        const shown = await shownAs(rpc, tx, at.deadline);
        if (shown === "held") return waiting("below-mark", tx);
        // Where the node shows it in a block, or another signed at its nonce (one it replaced, or that replaced it),
        // whichever of them the finalized chain shows executed with the message's event.
        const group = groups().find((g) => g.some((t) => t.hash.toLowerCase() === tx));
        let mined = shown === "mined";
        for (const t of group ?? []) mined ||= t.hash.toLowerCase() !== tx && (await shownAs(rpc, t.hash.toLowerCase() as Hex, at.deadline)) === "mined";
        if (group !== undefined && mined) {
          const fate = await fateOf(group, await finalizedBlock(rpc, at.deadline));
          if (typeof fate === "object") return landed(fate.executed);
        }
      }
    }

    // The key's pending counts first, then one block for the amounts and the mined counts: a send the node held when
    // the pending count was read is either mined by that block, and its effect is in the amounts, or counted unmined.
    const unmined = await Promise.all(keys.map((k) => nonce(rpc, k, "pending", at.deadline)));
    const head = await latest(rpc, at.deadline);
    const [now, mined] = await Promise.all([amountsAt(head), Promise.all(keys.map((k) => nonce(rpc, k, head, at.deadline)))]);
    const held = unmined.some((n, i) => n > mined[i]!);
    if (stands(m, now)) return waiting(held ? "below-mark" : "instrument-live");
    if (at.from === undefined) return waiting("search-incomplete");
    const from = BigInt(String(at.from));
    const logs: EvmLogEntry[] = [];
    for (let lo = from + 1n; lo <= head; lo += LOG_SPAN) {
      const hi = lo + LOG_SPAN - 1n < head ? lo + LOG_SPAN - 1n : head;
      logs.push(...(await reader.logs!({ address: m.escrow, topics: [null, hash], fromBlock: lo, toBlock: hi })));
    }
    logs.sort(order);
    // The amounts at `from`, from those at the head with the events since undone: no state older than the head is read.
    let s = logs.reduceRight(before, now);
    if (past(m, s)) {
      // Final only once `from` is finalized: above it, a reorganisation can still change what the amounts there were.
      return from > finalized
        ? waiting("below-mark")
        : unlessOwn(answer({ state: "failed", reason: "before-position", finality: "finalized", through: head, foreign: [] }), logs);
    }
    let consumed: EvmLogEntry | undefined;
    for (const log of logs) {
      const prior = s;
      s = after(s, log);
      if (stands(m, prior) && ofMessage(log)) {
        return log.blockNumber > finalized || !(await executedIn(rpc, log, at.deadline))
          ? waiting("below-mark", log.transactionHash)
          : landed(log.transactionHash);
      }
      if (consumed === undefined && past(m, s)) consumed = log;
    }
    if (consumed === undefined) return waiting("search-incomplete");
    return consumed.blockNumber > finalized || !(await executedIn(rpc, consumed, at.deadline))
      ? waiting("below-mark", consumed.transactionHash)
      : unlessOwn(answer({ state: "failed", reason: "instrument-consumed", transaction: consumed.transactionHash, finality: "finalized", through: head, foreign: [] }), logs);
  } catch (e) {
    if (e instanceof ReaderError && e.kind === "history") return unreadable("history-gap");
    if (e instanceof ReaderError && e.kind === "malformed") return unreadable("unparseable");
    return unreadable("transport");
  }
}

/**
 * A capture read as also voiding the payment's remainder where `voids` says its row's claim carries that void (the
 * module records it before the send), whether or not the body presented now carries it.
 */
function withVoid(m: Message | undefined, voids: boolean): Message | undefined {
  return m !== undefined && voids && m.type === "capture" ? { ...m, voids: true } : m;
}

/** The payment's hash as the escrow's `getHash` gives it, at the latest block. */
async function hashOf(reader: EvmReader, rpc: string, m: Message, deadline: number): Promise<Hex> {
  const word = await reader.call(m.escrow, encodeFunctionData({ abi: ESCROW, functionName: "getHash", args: [m.info as never] }), await latest(rpc, deadline));
  return (decodeFunctionResult({ abi: ESCROW, functionName: "getHash", data: word }) as string).toLowerCase() as Hex;
}

/**
 * For a capture whose receiver authorizer also signed the void of the payment's remainder: the one of `named`, the
 * transactions earlier settles of its claim named, whose receipt shows the escrow's event of this capture, where one
 * does; undefined otherwise, and for any other message.
 */
export async function captureLanded(reader: EvmReader, rpc: string, p: X402Payment, named: readonly string[], deadline: number, voids = false): Promise<Hex | undefined> {
  const m = withVoid(messageOf(p), voids);
  if (m?.voids !== true || named.length === 0) return undefined;
  const hash = await hashOf(reader, rpc, m, deadline);
  for (const t of [...named].reverse()) {
    const r = await reader.receipt(t.toLowerCase() as Hex);
    if (r !== null && r.status === 1 && r.logs.some((l) => l.address === m.escrow && l.topics[1] === hash && isOf(m, l))) return t.toLowerCase() as Hex;
  }
  return undefined;
}

/**
 * Whether a capture's payload also voids the payment's remainder, as x402's `AuthCaptureEvmScheme` of `@x402/evm`
 * 2.31.0 reads it: a `voidAuthorizerSignature` that is not empty (the class tests it for truth), or, for a delegated
 * receiver authorizer, `voidRemainder` true, which the class signs as a void beside the capture.
 */
export function carriesVoid(body: Record<string, unknown>): boolean {
  const signature = body["voidAuthorizerSignature"];
  return (typeof signature === "string" && signature !== "") || body["voidRemainder"] === true;
}

/**
 * The void of the payment's remainder a capture carries (`carriesVoid`), as the lifecycle manager sends a void: its
 * type, the payment, the salt nonce, and the receiver authorizer's signature of the void where the capture carries one;
 * undefined for any other payload.
 */
export function voidOf(p: X402Payment): X402Payment | undefined {
  const body = p.payload.payload as Record<string, unknown> | undefined;
  if (body?.["type"] !== "capture" || !carriesVoid(body)) return undefined;
  const signature = body["voidAuthorizerSignature"];
  // Where the class signs for a delegated receiver authorizer, the capture carries `voidRemainder` and no signature:
  // its void carries none either, and the class signs it as it signs every delegated void.
  const payload = {
    type: "void",
    paymentInfo: body["paymentInfo"],
    saltNonce: body["saltNonce"],
    ...(typeof signature === "string" && signature !== "" ? { authorizerSignature: signature } : {}),
  };
  return { payload: { ...p.payload, payload }, requirements: p.requirements };
}

/**
 * Whether the finalized chain shows the log's transaction executed in the log's own block: its receipt on the finalized
 * chain (`finalizedReceipt`), status 1, in the block at the log's number. A log answered from a node on another fork
 * whose transaction the finalized chain holds elsewhere, or reverted, is not.
 */
async function executedIn(rpc: string, log: EvmLogEntry, deadline: number): Promise<boolean> {
  const r = await finalizedReceipt(rpc, log.transactionHash, deadline);
  return r !== undefined && r.status === 1 && r.blockNumber === log.blockNumber;
}

function order(a: EvmLogEntry, b: EvmLogEntry): number {
  return a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1;
}

/**
 * What the node shows of a transaction by its hash: `mined` where it names the block that holds it, `held` where it
 * shows it with no block, `unshown` where it answers nothing for it, which is no fact about the chain.
 */
async function shownAs(rpc: string, transaction: Hex, deadline: number): Promise<"mined" | "held" | "unshown"> {
  const t = await rpcCall(rpc, "eth_getTransactionByHash", [transaction], deadline);
  if (t === null) return "unshown";
  if (!isObject(t)) throw new ReaderError("malformed", "the node's transaction is not one JSON-RPC defines");
  return t["blockNumber"] === null || t["blockNumber"] === undefined ? "held" : "mined";
}

/** The amounts of the payment `hash` in `escrow` at the block `at`, named by its hash (EIP-1898), which must be canonical. */
async function amountsAtHash(rpc: string, escrow: Hex, hash: Hex, at: FinalizedBlock, deadline: number): Promise<Amounts> {
  const block = { blockHash: at.hash, requireCanonical: true };
  const out = await rpcCall(rpc, "eth_call", [{ to: escrow, data: encodeFunctionData({ abi: ESCROW, functionName: "paymentState", args: [hash] }) }, block], deadline);
  if (typeof out !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(out)) throw new ReaderError("malformed", "the escrow's payment state is not data");
  const [collected, capturable, refundable] = decodeFunctionResult({ abi: ESCROW, functionName: "paymentState", data: out as Hex }) as readonly [boolean, bigint, bigint];
  return { collected, capturable, refundable };
}

async function latest(rpc: string, deadline: number): Promise<bigint> {
  const n = await rpcCall(rpc, "eth_blockNumber", [], deadline);
  if (typeof n !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(n)) throw new ReaderError("malformed", "the node's block number is not a quantity");
  return BigInt(n);
}

async function nonce(rpc: string, account: Hex, at: "pending" | bigint, deadline: number): Promise<bigint> {
  const n = await rpcCall(rpc, "eth_getTransactionCount", [account, typeof at === "bigint" ? toHex(at) : at], deadline);
  if (typeof n !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(n)) throw new ReaderError("malformed", "the node's transaction count is not a quantity");
  return BigInt(n);
}

/** A block named by its hash, as EIP-1898 names one: the same answer on every node that holds it, or none. */
export interface FinalizedBlock {
  readonly number: bigint;
  readonly hash: Hex;
}

/** The block the node names `finalized`, by its number and hash. */
export async function finalizedBlock(rpc: string, deadline: number): Promise<FinalizedBlock> {
  const b = await rpcCall(rpc, "eth_getBlockByNumber", ["finalized", false], deadline);
  if (b === null || typeof b !== "object") throw new ReaderError("history", "the node names no finalized block");
  const { number, hash } = b as Record<string, unknown>;
  if (typeof number !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(number) || typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    throw new ReaderError("malformed", "the node's finalized block names no number and hash");
  }
  return { number: BigInt(number), hash: hash.toLowerCase() as Hex };
}

/** `account`'s transaction count at the block `at`, named by its hash (EIP-1898), which must be canonical. */
export async function countAt(rpc: string, account: Hex, at: FinalizedBlock, deadline: number): Promise<bigint> {
  const n = await rpcCall(rpc, "eth_getTransactionCount", [account, { blockHash: at.hash, requireCanonical: true }], deadline);
  if (typeof n !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(n)) throw new ReaderError("malformed", "the node's transaction count is not a quantity");
  return BigInt(n);
}

/**
 * Whether the escrow's own state at the block `at`, named by its hash (EIP-1898), shows the message `p` unexecuted:
 * the payment's pair (`capturableAmount`, `refundableAmount`) is the one the message expects, and for a void the
 * capturable amount is above zero. The escrow's pair falls strictly (ordered by the capturable amount, then the
 * refundable) with every call that executes, and a call that reverts leaves it: so a pair, once left, never returns,
 * and the pair a message expects standing at a block shows that no execution of that message (of any copy of it) is
 * in that block or before it. False where the payload is no capture, void or refund the escrow takes.
 */
export async function unexecutedAt(rpc: string, p: X402Payment, at: FinalizedBlock, deadline: number): Promise<boolean> {
  const m = messageOf(p);
  if (m === undefined) return false;
  const s = await paymentAt(rpc, m, at, deadline);
  return s.collected && stands(m, s);
}

/**
 * Whether the escrow's state at the finalized block `at`, by its hash, shows the payment a later message `p` names
 * drained: collected, with nothing capturable and nothing refundable, so that no capture, void or refund of it can
 * execute any more.
 */
export async function drainedAt(rpc: string, p: X402Payment, at: FinalizedBlock, deadline: number): Promise<boolean> {
  const m = messageOf(p);
  if (m === undefined) return false;
  const s = await paymentAt(rpc, m, at, deadline);
  return s.collected && s.capturable === 0n && s.refundable === 0n;
}

/** The escrow's amounts for the payment `m` names at the finalized block `at`, read by its hash. */
async function paymentAt(rpc: string, m: Message, at: FinalizedBlock, deadline: number): Promise<Amounts> {
  const block = { blockHash: at.hash, requireCanonical: true };
  const word = await rpcCall(rpc, "eth_call", [{ to: m.escrow, data: encodeFunctionData({ abi: ESCROW, functionName: "getHash", args: [m.info as never] }) }, block], deadline);
  if (typeof word !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(word)) throw new ReaderError("malformed", "the escrow's payment hash is not data");
  const hash = decodeFunctionResult({ abi: ESCROW, functionName: "getHash", data: word as Hex }) as Hex;
  const out = await rpcCall(rpc, "eth_call", [{ to: m.escrow, data: encodeFunctionData({ abi: ESCROW, functionName: "paymentState", args: [hash] }) }, block], deadline);
  if (typeof out !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(out)) throw new ReaderError("malformed", "the escrow's payment state is not data");
  const [collected, capturable, refundable] = decodeFunctionResult({ abi: ESCROW, functionName: "paymentState", data: out as Hex }) as readonly [boolean, bigint, bigint];
  return { collected, capturable, refundable };
}

