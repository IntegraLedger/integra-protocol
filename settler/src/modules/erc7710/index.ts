/**
 * The `erc7710` module: x402's `exact` scheme with the `erc7710` asset transfer method, at both of lcp's levels (the
 * leaf delegation's salt H, through the reference DelegationManager; and every other delegation, which signs no H).
 * x402 specifies the method and leaves the `permissionContext` opaque, and no published facilitator class settles it,
 * so the module is the settler's own: it simulates the redemption the payment names, and then sends it, calling
 * `redeemDelegations` on the delegation manager the payload names with one single-call execution that transfers the
 * option's amount of its asset to `payTo`. The redemption is signed first: the module keeps the signed bytes, and the
 * record holds their hash before they are sent, so a repeat can send exactly those bytes again, replace them at the same
 * nonce with a higher fee where the node holds them unmined below the base fee, or, where one finalized block shows that a
 * different transaction took their nonce (`nonceProof`), retire the hash. A redemption is one sale's for good: the sale
 * it was signed for is kept by its hash after it is mined, until a finalized block shows its nonce taken, and nothing
 * signed below that nonce is sent again. Its key is the seller's gas key, which must be the delegate the leaf delegation
 * names (or the reference implementation's wildcard delegate); it sends the transaction and pays its gas.
 * It registers nothing of its own: it is offered to the `exact` registration the `evm` module makes on each of its
 * networks, which hands it every payment whose option names `erc7710`, and the settler does not start where the `evm`
 * module does not register `exact` on such a network.
 */
import { decodePermissionContext, type Eip155, type Hex } from "@integraledger/lcp/evm";
import { digestJson, isRefusal } from "@integraledger/lcp";
import type { Network, PaymentPayload, PaymentRequirements, SchemeNetworkFacilitator, SettleResponse, VerifyResponse } from "@x402/core/types";
import type { FacilitatorEvmSigner } from "@x402/evm";
import { encodeFunctionData, encodePacked, getAddress, isAddress, isHex, keccak256, parseTransaction, recoverTransactionAddress, type Log } from "viem";
import type { Core, Handoff, ModuleStarter, RecordNeeds } from "../../module.js";
import { admit, delegationOf, ERC7710_PAIRINGS, instrumentOf, readOf } from "../evm/forms.js";
import { chargedFrom, evmReader, rpcCall } from "../evm/node.js";
import { anchorsIn, finalizedReceipt, nonceProof, passedAtFinalized, registerAnchors } from "../evm/nonce-proof.js";
import { NODE_TIMEOUT_MS, sleep } from "../../http.js";
import { unexpectedSettle } from "../../unexpected.js";
import { ownReceipt, type EvmModule, type EvmSender } from "../evm/index.js";

/** One `eip155` network the `erc7710` module serves. */
export interface Erc7710Config {
  readonly network: `eip155:${number}`;
  /** The seller's node, an EVM JSON-RPC endpoint, which lcp's reads and the fee's read go through. */
  readonly rpc: string;
  /**
   * The seller's gas key, the delegate the leaf delegations it redeems name, as x402's EVM classes take a signer; it must
   * simulate calls (`eth_simulateV1`), since the simulation's logs show the transfer the redemption would make; and it
   * must sign without sending (`EvmSender`), since the module signs each redemption first and the record holds its
   * hash before it is sent; and its `signTransaction` must sign with the fee members a request names
   * (`maxFeePerGas`, `maxPriorityFeePerGas`), since a replacement at the same nonce names a higher fee.
   */
  readonly signer: FacilitatorEvmSigner & EvmSender;
}

/** The reference implementation's wildcard delegate, which any redeemer may redeem as. */
const ANY_DELEGATE = "0x0000000000000000000000000000000000000a11";
/** keccak256("Transfer(address,address,uint256)"). */
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** ERC-7579's mode for one call that reverts on failure: call type single (0x00), exec type default (0x00). */
const SINGLE_DEFAULT_MODE = `0x${"00".repeat(32)}` as Hex;

const REDEEM_ABI = [
  {
    type: "function",
    name: "redeemDelegations",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_permissionContexts", type: "bytes[]" },
      { name: "_modes", type: "bytes32[]" },
      { name: "_executionCallDatas", type: "bytes[]" },
    ],
    outputs: [],
  },
] as const;

const TRANSFER_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

/** The members of x402's ERC-7710 payload, once lcp's checks have admitted it. */
interface Redemption {
  readonly manager: Hex;
  readonly context: Hex;
  readonly delegator: Hex;
  readonly token: Hex;
  readonly payTo: Hex;
  readonly amount: bigint;
}

function redemptionOf(payload: PaymentPayload, requirements: PaymentRequirements): Redemption | undefined {
  const p = payload.payload as Record<string, unknown>;
  const manager = p["delegationManager"];
  const context = p["permissionContext"];
  const delegator = p["delegator"];
  if (typeof manager !== "string" || !isAddress(manager) || typeof delegator !== "string" || !isAddress(delegator)) return undefined;
  if (typeof context !== "string" || !isHex(context) || !isAddress(requirements.asset) || !isAddress(requirements.payTo)) return undefined;
  return {
    manager: getAddress(manager) as Hex,
    context: context as Hex,
    delegator: getAddress(delegator) as Hex,
    token: getAddress(requirements.asset) as Hex,
    payTo: getAddress(requirements.payTo) as Hex,
    amount: BigInt(requirements.amount),
  };
}

/** The `redeemDelegations` call the redemption is: one context, one single-call execution of the token's `transfer`. */
function redeemCall(r: Redemption): readonly [readonly Hex[], readonly Hex[], readonly Hex[]] {
  const transfer = encodeFunctionData({ abi: TRANSFER_ABI, functionName: "transfer", args: [r.payTo, r.amount] });
  const execution = encodePacked(["address", "uint256", "bytes"], [r.token, 0n, transfer]);
  return [[r.context], [SINGLE_DEFAULT_MODE], [execution]];
}

function same(a: unknown, b: string): boolean {
  return typeof a === "string" && a.toLowerCase() === b.toLowerCase();
}

/** Whether `logs` hold the token's `Transfer` of exactly the option's amount from the delegator to `payTo`. */
function transfers(logs: readonly Pick<Log, "address" | "topics" | "data">[] | undefined, r: Redemption): boolean {
  const word = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
  return (logs ?? []).some(
    (l) =>
      same(l.address, r.token) &&
      l.topics.length === 3 &&
      same(l.topics[0], TRANSFER_TOPIC) &&
      same(l.topics[1], word(r.delegator)) &&
      same(l.topics[2], word(r.payTo)) &&
      isHex(l.data) &&
      l.data.length === 66 &&
      BigInt(l.data) === r.amount,
  );
}

/**
 * Where the module keeps the signed bytes of a redemption it named, by their hash. Kept after the redemption is mined,
 * until the finalized chain shows its own receipt (`prune`).
 */
function keptAt(transaction: string): string {
  return `signed:${transaction.toLowerCase()}`;
}

/**
 * Where the module keeps the sale a signed redemption was named for, by its hash: one transaction, one sale. Kept
 * after the redemption is mined, until the floor of the key that signed it is above its nonce (`Owned`) and the
 * finalized chain was read to show what took that nonce, or was read `UNREAD_TRIES` times without showing it (`prune`).
 */
function ownerAt(transaction: string): string {
  return `sale:${transaction.toLowerCase()}`;
}

/**
 * Where the module keeps, by the hash of each redemption signed at one nonce, every hash signed at it (`Signed`). Kept
 * as long as that redemption's signed bytes are.
 */
function nonceAt(transaction: string): string {
  return `nonce:${transaction.toLowerCase()}`;
}

/**
 * Where the module keeps, for one key on one network, the redemptions signed with it whose owner record stands, and
 * the nonce below which it sends nothing signed with that key (`Owned`).
 */
function ownedAt(network: string, key: string): string {
  return `owned:${network}:${key.toLowerCase()}`;
}

/**
 * Where the module keeps, for one network, the keys whose owner records are listed (`ownedAt`), each an address in
 * lower case: every key a redemption was listed under, so that the records of a key the settler no longer signs with
 * are removed as its own are (`prune`). A key stays named.
 */
function keysAt(network: string): string {
  return `keys:${network}`;
}

/** How long a settle waits for the removal of the records the finalized chain has passed, in milliseconds; it goes on after. */
const PRUNE_WAIT_MS = 250;

/**
 * The owner records of one key on one network: `floor`, a nonce (a decimal string) the key's transaction count at a
 * finalized block, read by that block's hash, was seen to have reached, below which nothing signed with the key is
 * sent or named; and `signed`, the nonce and hash of each redemption signed with the key whose owner record
 * (`ownerAt`) may stand. An owner record is removed only once `floor` is above its nonce, or where one finalized block
 * showed that another transaction took its nonce (`send`), so every hash that can still land, or has landed, is either
 * owned or below the floor: no such redemption is ever taken by a second sale. The floor never falls: on a network
 * whose history was replaced by one in which the key's count is lower, nothing is signed with the key until its count
 * is the floor again or this record is removed.
 */
interface Owned {
  readonly floor: string;
  readonly signed: readonly (readonly [nonce: string, hash: string, unread?: string])[];
}

/**
 * How many times the fate of a listed redemption below the floor is read and not shown (`prune`) before its owner
 * record goes as that of one whose nonce another transaction took: its signed bytes stay.
 */
const UNREAD_TRIES = 8;

function isOwned(v: unknown): v is Owned {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as Owned).floor === "string" &&
    /^[0-9]+$/.test((v as Owned).floor) &&
    Array.isArray((v as Owned).signed) &&
    (v as Owned).signed.every(
      (e) =>
        Array.isArray(e) &&
        (e.length === 2 || (e.length === 3 && typeof e[2] === "string" && /^[0-9]+$/.test(e[2]))) &&
        typeof e[0] === "string" &&
        /^[0-9]+$/.test(e[0]) &&
        typeof e[1] === "string",
    )
  );
}

/** How often a write that lost to another writer of the same record is made again from what the store then holds. */
const SWAP_TRIES = 64;

/**
 * The redemptions signed at one nonce of the key: the hash of each, first to last; the block the node's head was when
 * the first was signed, below which the nonce was not yet taken (a decimal string); when the last was signed (Unix
 * milliseconds); the mark their sale's redemptions are held under (`markOf`'s digest); whether the sale's row was seen
 * to name the first (`named`, written once `Core.naming` resolved for it); and those another sale's settle signed and
 * sent for this sale, which its row does not name yet (`unnamed`). The record under the first hash is the one every
 * writer swaps; those under the other hashes are copies of it.
 */
interface Signed {
  readonly hashes: readonly string[];
  readonly since?: string;
  readonly last?: number;
  readonly mark?: string;
  readonly named?: true;
  readonly unnamed?: readonly string[];
}

function isSigned(v: unknown): v is Signed {
  return typeof v === "object" && v !== null && Array.isArray((v as Signed).hashes) && (v as Signed).hashes.every((h) => typeof h === "string");
}


/** The fee a replacement at the same nonce must at least raise by, as nodes take one: an eighth, above their tenth. */
function raised(fee: bigint): bigint {
  return fee + fee / 8n + 1n;
}

/** Where the module marks the one redemption it has in flight under a mark key (`markOf`). */
function flightAt(mark: string): string {
  return `flight:${mark}`;
}

/**
 * What a redemption in flight is marked under, so that one redemption under it is in flight at a time: the root
 * delegator, the payload's `delegator`, whose funds the transfer moves, on the network. Every redemption that draws on
 * what that delegator signed or holds shares it: two leaves under one root delegation whose caveats allow one more call,
 * and two delegations of one delegator whose balance holds one more price. The one place the mark's key is chosen.
 */
function markOf(delegation: Readonly<Record<string, string>>, network: string): unknown {
  return { network, delegator: delegation["delegator"] };
}

/**
 * A redemption in flight: the sale (its record key's digest) whose settle holds the mark, the hash of what that settle
 * signed once it has signed, and when it took the mark (Unix milliseconds); and, where the mark passed to it from a
 * redemption the node does not hold that can still be sent at its nonce (`stands`), that nonce (a decimal string) and
 * the key whose nonce it is (its address, lowercase), at which alone this sale's redemption is signed, so that only one
 * of the two can land.
 */
interface Flight {
  readonly sale: string;
  readonly transaction?: string;
  readonly since: number;
  readonly at?: { readonly nonce: string; readonly key: string };
}

/**
 * Whether another sale's mark stands (`stands`): it stands; it has ended; or it has ended for a sale that signs with
 * the key named at the nonce named, and at no other.
 */
type Standing = "stands" | "ended" | { readonly at: bigint; readonly key: string };

/** The digests of the mark a redemption is held under (`markOf`) and of its sale. */
interface Keys {
  readonly mark: string;
  readonly sale: string;
}

function isKeys(v: unknown): v is readonly string[] {
  return Array.isArray(v) && v.every((k) => typeof k === "string");
}

function isFlight(v: unknown): v is Flight {
  return typeof v === "object" && v !== null && typeof (v as Flight).sale === "string" && typeof (v as Flight).since === "number";
}

/** How often a settle waiting on another sale's redemption under its mark looks again, in milliseconds. */
const FLIGHT_POLL_MS = 200;

/** A transaction count or a nonce as the node answers it. */
function quantity(v: unknown, what: string): bigint {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]+$/.test(v)) throw new TypeError(`the node's ${what} is not a quantity`);
  return BigInt(v);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * What the chain shows of a signed redemption, `signed` being every redemption signed at its nonce:
 * - `held`, where the node holds a transaction by its hash, mined or in its pool, with its fee cap;
 * - `landed`, where one finalized block, read by its hash, shows it took its nonce (`nonceProof` `ours`);
 * - `gone`, where one finalized block shows a different transaction took its nonce, another key's redemption or
 *   another of those signed at the nonce (`nonceProof`), so that these bytes can never land;
 * - `open`, where the key's count at the finalized block has not passed the nonce, with whether the nonce is still the
 *   key's next, no transaction of the key at or past it in the node's pool or in its latest block (both counts are
 *   read: a `pending` count below the `latest` one, as a node answers just after a block, shows nothing);
 * - `unknown`, where the finalized chain, as read, shows none of these: a read failed, or the node does not hold the
 *   block or the state the proof reads. A lookup by hash that finds nothing is none of these facts.
 * Each node call ends by `deadline`, a `performance.now()` time; a failed lookup by hash or count rejects.
 */
type Fate =
  | { readonly held: { readonly mined: boolean; readonly feeCap: bigint | undefined } }
  | "landed"
  | "gone"
  | { readonly open: { readonly next: boolean } }
  | "unknown";

async function fateOf(rpc: string, signed: Hex, at: Signed, deadline: number): Promise<Fate> {
  const transaction = keccak256(signed);
  const t = await rpcCall(rpc, "eth_getTransactionByHash", [transaction], deadline);
  if (isObject(t)) {
    const cap = t["maxFeePerGas"] ?? t["gasPrice"];
    return { held: { mined: t["blockNumber"] !== null && t["blockNumber"] !== undefined, feeCap: typeof cap === "string" ? quantity(cap, "fee cap") : undefined } };
  }
  const nonce = BigInt(parseTransaction(signed).nonce ?? 0);
  const from = await recoverTransactionAddress({ serializedTransaction: signed as never });
  const since = at.since === undefined ? undefined : BigInt(at.since);
  const proof = await nonceProof(rpc, from as Hex, nonce, [...at.hashes, transaction], { deadline, ...(since === undefined ? {} : { from: since }) });
  if (proof.answer === "taken-by-another") return "gone";
  if (proof.answer === "ours") return proof.transaction === transaction.toLowerCase() ? "landed" : "gone";
  if (proof.reason !== "not-finalized") return "unknown";
  // A node can answer a `pending` count below its own `latest` count for a moment after a block: the nonce is the key's
  // next only where neither count has passed it.
  const pending = quantity(await rpcCall(rpc, "eth_getTransactionCount", [from, "pending"], deadline), "pending transaction count");
  const latest = quantity(await rpcCall(rpc, "eth_getTransactionCount", [from, "latest"], deadline), "transaction count");
  return { open: { next: pending <= nonce && latest <= nonce } };
}

/**
 * The module's own facilitator for x402's `erc7710` method, and the record's resend of a redemption it named: `naming`
 * keeps a transaction in the record before it is sent, and `state` keeps its signed bytes, the sale each hash was named
 * for, and the one redemption in flight under each mark (`markOf`).
 */
function facilitatorOf(
  c: Erc7710Config,
  core: Pick<Core, "naming" | "state" | "log" | "settleWaitMs">,
): { readonly facilitator: SchemeNetworkFacilitator; readonly resend: NonNullable<RecordNeeds["resend"]> } {
  const signer = c.signer;

  /** The digests of the mark an admitted payment's redemption is held under and of its sale (the record's key); else undefined. */
  async function keysOf(payload: PaymentPayload, requirements: PaymentRequirements): Promise<Keys | undefined> {
    const p = { payload, requirements };
    const a = await admit("erc7710", p, ERC7710_PAIRINGS);
    if ("refused" in a) return undefined;
    const d = delegationOf(p, a);
    const h = a.ref?.["h"];
    const mark = await digestJson(markOf(d, requirements.network) as never);
    const sale = await digestJson({ ...d, h: typeof h === "string" ? h.toLowerCase() : "" } as never);
    return isRefusal(mark) || isRefusal(sale) ? undefined : { mark: mark as string, sale: sale as string };
  }

  /**
   * Every redemption signed at the nonce of the one `transaction` names, as the record under the first of them holds
   * them (`Signed`); that one alone where none is kept.
   */
  async function signedAt(transaction: string): Promise<Signed> {
    const kept = await core.state.get(nonceAt(transaction));
    if (!isSigned(kept)) return { hashes: [transaction.toLowerCase()] };
    const first = kept.hashes[0];
    if (first === undefined || first.toLowerCase() === transaction.toLowerCase()) return kept;
    const whole = await core.state.get(nonceAt(first));
    return isSigned(whole) && whole.hashes.some((h) => h.toLowerCase() === transaction.toLowerCase()) ? whole : kept;
  }

  /**
   * Writes what `change` makes of the redemptions signed at the nonce of `at`'s first, as the store holds them when it
   * is written (`at` where it holds none), under each of their hashes; two writers never lose one another's. A store
   * call that fails rejects.
   */
  async function revise(at: Signed, change: (current: Signed) => Signed): Promise<Signed> {
    const first = at.hashes[0];
    if (first === undefined) return at;
    for (let i = 0; i < SWAP_TRIES; i++) {
      const stored = await core.state.get(nonceAt(first));
      const next = change(isSigned(stored) ? stored : at);
      if (!(await core.state.swap(nonceAt(first), stored, next))) continue;
      for (const h of next.hashes.slice(1)) await core.state.set(nonceAt(h), next);
      return next;
    }
    throw new Error("the redemptions signed at a nonce could not be written");
  }

  /**
   * Whether the redemptions signed at the nonce of `transaction` are still those `judged`, which a proof was made
   * against: another sale's settle lists a replacement there before it sends it (`moveOn`), so a proof that met one
   * listed since it was read took it for another payment's transaction, and retires nothing. A store call that fails
   * rejects.
   */
  async function stillAsJudged(transaction: string, judged: Signed): Promise<boolean> {
    const now = await signedAt(transaction);
    return (now.unnamed ?? []).length === 0 && now.hashes.length === judged.hashes.length && now.hashes.every((h, i) => h.toLowerCase() === judged.hashes[i]?.toLowerCase());
  }

  /** The address the gas key signs from, lowercase; undefined where it gives none. */
  function ownKey(): string | undefined {
    return signer.getAddresses()[0]?.toLowerCase();
  }

  /** The owner records of `key` on the network (`Owned`); none, and a floor of 0, where none is kept. */
  async function ownedOf(key: string): Promise<Owned> {
    const stored = await core.state.get(ownedAt(c.network, key));
    return isOwned(stored) ? stored : { floor: "0", signed: [] };
  }

  /**
   * Lists `transaction`, signed by `key` at `nonce`, among the key's owner records, before its owner record is written,
   * so that every owner record is listed and is removed once the floor passes its nonce (`prune`). A store call that
   * fails rejects.
   */
  async function listOwned(key: string, nonce: bigint, transaction: string): Promise<void> {
    const hash = transaction.toLowerCase();
    // The key is named among the network's keys before its list is written, and stays named.
    const named = async (): Promise<void> => {
      for (let i = 0; i < SWAP_TRIES; i++) {
        const stored = await core.state.get(keysAt(c.network));
        const keys = isKeys(stored) ? stored : [];
        if (keys.includes(key.toLowerCase())) return;
        if (await core.state.swap(keysAt(c.network), stored, [...keys, key.toLowerCase()])) return;
      }
      throw new Error("the keys of the network could not be written");
    };
    await named();
    for (let i = 0; i < SWAP_TRIES; i++) {
      const stored = await core.state.get(ownedAt(c.network, key));
      const current: Owned = isOwned(stored) ? stored : { floor: "0", signed: [] };
      if (current.signed.some(([, h]) => h === hash)) return;
      if (await core.state.swap(ownedAt(c.network, key), stored, { floor: current.floor, signed: [...current.signed, [nonce.toString(), hash]] } satisfies Owned)) return;
    }
    throw new Error("the owner records of the key could not be written");
  }

  /**
   * Removes the owner records that can no longer matter, of the gas key and of each earlier key the network's keys
   * name (`keysAt`), so that they do not grow with the sales. For each key (`pruneOf`) it
   * reads the key's transaction count at the block the node names `finalized`, by that block's hash; raises the floor
   * to it, in the store, first; and only then removes each owner record whose nonce is below the stored floor, and
   * takes it off the list. A node behind answers a lower count, which raises nothing and removes nothing. Where the
   * node serves no state at that block, the count there is shown by a receipt instead: a listed redemption's own
   * receipt that the finalized chain shows (`finalizedReceipt`), mined or reverted, shows its nonce, and every one
   * below it, taken at a finalized block, so the count there is above its nonce; the highest such nonce counts, and
   * none shown raises nothing. What is left is one record for each redemption signed at a nonce the finalized chain
   * has not passed, and one for each below it whose fate could not be read. With an owner record go the signed bytes
   * and the nonce record of its redemption, where the finalized chain shows that redemption's own receipt: a receipt
   * at the head does not remove them, since the chain can drop its block. Where one finalized block shows that another
   * transaction took its nonce (`nonceProof`), the owner record goes and the bytes and the nonce record stay, so that
   * a repeat reads its fate and retires it (`resend`); they are not removed after it. Where neither is shown (a read
   * failed or ran out of time, the node does not hold the block), nothing of it is removed and it stays listed, for
   * the next call; after `UNREAD_TRIES` reads that showed neither, its owner record goes as that of one whose nonce
   * was taken, its bytes staying. The node is read once for each call, for each record no other call in this settler
   * is reading, and what it showed is taken off the list as the store holds it when it is written: the next sale's
   * settle may have listed its own redemption meanwhile, and another call taken records off, and neither undoes what
   * this call read. A failure goes to the log, and the records stay.
   */
  async function prune(network: string): Promise<void> {
    let keys: readonly string[] = [];
    try {
      const stored = await core.state.get(keysAt(c.network));
      if (isKeys(stored)) keys = stored;
    } catch (e) {
      core.log({ event: "owner-records-not-pruned", network }, e);
    }
    const own = ownKey();
    // A key stays named: one whose list is empty costs one read, and another settler may be writing its list.
    for (const key of new Set([...(own === undefined ? [] : [own]), ...keys])) await pruneOf(network, key);
  }

  /** The listed redemptions, by hash, whose fate a `prune` call in this settler is reading and has not yet written. */
  const reading = new Set<string>();

  /** `prune` for the owner records of one key, the one the settler signs with or an earlier one. */
  async function pruneOf(network: string, key: string): Promise<void> {
    try {
      if ((await ownedOf(key)).signed.length === 0) return;
      const deadline = performance.now() + NODE_TIMEOUT_MS;
      const finalized = await rpcCall(c.rpc, "eth_getBlockByNumber", ["finalized", false], deadline);
      if (!isObject(finalized) || typeof finalized["hash"] !== "string" || !isHex(finalized["hash"])) return;
      let count: bigint;
      try {
        count = quantity(await rpcCall(c.rpc, "eth_getTransactionCount", [key, { blockHash: finalized["hash"], requireCanonical: true }], deadline), "transaction count");
      } catch (e) {
        // Those at or above the stored floor only: one below it left unread shows no receipt, and is no part of the
        // prefix the search halves. Nothing shown raises nothing, and those below the floor are still read.
        const owned = await ownedOf(key);
        count = await countShown(owned.signed.filter(([n]) => BigInt(n) >= BigInt(owned.floor)), deadline);
        if (count === 0n && !owned.signed.some(([n]) => BigInt(n) < BigInt(owned.floor))) throw e;
      }
      // The floor first: an owner record goes only once the store holds a floor above its nonce.
      let stored: Owned | undefined;
      for (let i = 0; stored === undefined; i++) {
        if (i >= SWAP_TRIES) throw new Error("the floor of the key could not be written");
        const s = await core.state.get(ownedAt(c.network, key));
        if (!isOwned(s)) return;
        if (count <= BigInt(s.floor)) stored = s;
        else await core.state.swap(ownedAt(c.network, key), s, { floor: count.toString(), signed: s.signed } satisfies Owned);
      }
      const floor = BigInt(stored.floor);
      const below = stored.signed.filter(([n]) => BigInt(n) < floor);
      if (below.length === 0) return;
      // Those whose fate the finalized chain showed go (`gone`). Those below the floor whose fate it did not show as read
      // stay listed, with all of theirs, each with the number of reads that showed nothing (`unread`); a read not begun
      // for want of time is not counted.
      const gone = new Set<string>();
      const unread = new Set<string>();
      const done = async (h: string, landed: boolean): Promise<void> => {
        // What was signed goes with the owner record only where the finalized chain shows that redemption itself: one
        // whose nonce another transaction took keeps its bytes, so that a repeat reads its fate.
        if (landed) {
          await core.state.delete(keptAt(h));
          await core.state.delete(nonceAt(h));
        }
        await core.state.delete(ownerAt(h));
        gone.add(h);
      };
      // A record whose fate another call in this settler is reading is left to that call, which writes what it reads:
      // calls side by side (a settle waits for its own a moment only) would each walk the node for the same records,
      // oldest first, and share its pace (`CALLS_AT_ONCE`), so that on a node slow to answer none reached the rest.
      const mine: string[] = [];
      try {
        // The receipts first, a few reads each, so that those that landed go whatever the proofs of the others take.
        const left: (typeof below)[number][] = [];
        for (const e of below) {
          if (reading.has(e[1])) continue;
          reading.add(e[1]);
          mine.push(e[1]);
          if (!isHex(e[1]) || (await finalizedReceipt(c.rpc, e[1] as Hex, deadline)) !== undefined) await done(e[1], true);
          else left.push(e);
        }
        // Those read least often first, so that one whose proof takes all the time is the last read; and a read is
        // counted where it began with time left, so that the one that took the time is the one it is counted against.
        const triesOf = (e: (typeof below)[number]): number => Number(e[2] ?? "0");
        for (const e of [...left].sort((x, y) => triesOf(x) - triesOf(y))) {
          const [n, h] = e;
          if (performance.now() >= deadline) continue;
          const shown = await shownFinal(key, BigInt(n), h, deadline);
          if (shown !== "unread") await done(h, shown === "landed");
          else if (triesOf(e) + 1 >= UNREAD_TRIES) await done(h, false);
          else unread.add(h);
        }
        // What the reads showed is written to the list as the store holds it when it is written, not as it was read: the
        // next sale's settle lists its own redemption while the reads go on, and another call raises the floor and takes
        // records off. A write that loses to one of them is made again from what the store then holds, and the node is
        // not read again: a record that went below the floor since stays for the next call, and none is put back.
        for (let i = 0; i < SWAP_TRIES; i++) {
          const now = await core.state.get(ownedAt(c.network, key));
          if (!isOwned(now)) return;
          const kept = now.signed.flatMap((e): Owned["signed"] => {
            if (BigInt(e[0]) >= BigInt(now.floor)) return [e];
            if (gone.has(e[1])) return [];
            // This call's read is counted on top of the count the store holds, which another call's may have raised.
            return unread.has(e[1]) ? [[e[0], e[1], (Number(e[2] ?? "0") + 1).toString()]] : [e];
          });
          if (await core.state.swap(ownedAt(c.network, key), now, { floor: now.floor, signed: kept } satisfies Owned)) return;
        }
        throw new Error("the owner records of the key could not be written");
      } finally {
        for (const h of mine) reading.delete(h);
      }
    } catch (e) {
      core.log({ event: "owner-records-not-pruned", network }, e);
    }
  }

  /**
   * What one finalized block shows of the nonce `nonce` of `key`, which the key's count at a finalized block has
   * passed, for the redemption `transaction` signed at it, whose own receipt the finalized chain was not read to show
   * (`nonceProof`): `landed`, where that redemption took the nonce; `taken`, where another transaction did; `unread`,
   * where it shows neither as read, a failed read and one past `deadline` among them. A store call that fails rejects.
   */
  async function shownFinal(key: string, nonce: bigint, transaction: string, deadline: number): Promise<"landed" | "taken" | "unread"> {
    const at = await signedAt(transaction);
    const since = at.since === undefined ? undefined : BigInt(at.since);
    const proof = await nonceProof(c.rpc, key as Hex, nonce, [...at.hashes, transaction], { deadline, ...(since === undefined ? {} : { from: since }) });
    if (proof.answer === "ours") return proof.transaction === transaction.toLowerCase() ? "landed" : "taken";
    return proof.answer === "taken-by-another" ? "taken" : "unread";
  }

  /**
   * The key's count at a finalized block as the owner records `signed` show it with no state: one more than a nonce at
   * which a listed redemption's own receipt is on the finalized chain (`finalizedReceipt`); 0 where none is found. The
   * listed nonces are searched by halves, since the newest are the ones not yet final: a few reads find a nonce near
   * the highest so shown within the deadline. Any nonce found is so shown, whichever it is.
   */
  async function countShown(signed: Owned["signed"], deadline: number): Promise<bigint> {
    const nonces = [...new Set(signed.map(([n]) => n))].map((n) => BigInt(n)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const shown = async (n: bigint): Promise<boolean> => {
      for (const [m, h] of signed) {
        if (BigInt(m) === n && isHex(h) && (await finalizedReceipt(c.rpc, h as Hex, deadline)) !== undefined) return true;
      }
      return false;
    };
    let count = 0n;
    for (let lo = 0, hi = nonces.length - 1; lo <= hi; ) {
      const mid = (lo + hi) >> 1;
      if (await shown(nonces[mid]!)) {
        count = nonces[mid]! + 1n;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return count;
  }

  /**
   * What the node shows of `transaction` by its hash: whether it is mined, and its fee cap; undefined where it shows
   * none, which is no fact about it. A failed lookup rejects.
   */
  async function shownBy(transaction: string, deadline: number): Promise<{ readonly mined: boolean; readonly feeCap: bigint | undefined } | undefined> {
    const t = await rpcCall(c.rpc, "eth_getTransactionByHash", [transaction], deadline);
    if (!isObject(t)) return undefined;
    const cap = t["maxFeePerGas"] ?? t["gasPrice"];
    return { mined: t["blockNumber"] !== null && t["blockNumber"] !== undefined, feeCap: typeof cap === "string" ? quantity(cap, "fee cap") : undefined };
  }

  /**
   * Whether `key`'s count at the node's latest block has passed `nonce`: a transaction of that key at that nonce is
   * mined, whichever it is, so nothing else at it can land, and what a redemption at it spent shows in the next
   * simulation. A read that fails rejects.
   */
  async function minedAt(key: string, nonce: bigint, deadline: number): Promise<boolean> {
    return quantity(await rpcCall(c.rpc, "eth_getTransactionCount", [key, "latest"], deadline), "transaction count") > nonce;
  }

  /**
   * Whether the node's `pending` count for `key`, or its count at the latest block, is above `nonce`: the node holds a
   * transaction of that key at that nonce, mined or in its pool, whichever scheme sent it. Both are read, since a node
   * can answer a `pending` count below its own `latest` count for a moment after a block. Only where both are at or
   * below `nonce` is none shown held there; a read that fails rejects.
   */
  async function heldAt(key: string, nonce: bigint, deadline: number): Promise<boolean> {
    if (quantity(await rpcCall(c.rpc, "eth_getTransactionCount", [key, "pending"], deadline), "pending transaction count") > nonce) return true;
    return minedAt(key, nonce, deadline);
  }

  /**
   * Whether `key`'s nonce `nonce` is taken for good: for the gas key, its count at the latest block has passed it
   * (`minedAt`); for a key the settler no longer signs with, its count at the finalized block, read by that block's
   * hash, has passed it (`passedAtFinalized`).
   */
  async function takenAt(key: string, nonce: bigint, deadline: number): Promise<boolean> {
    return key === ownKey() ? minedAt(key, nonce, deadline) : passedAtFinalized(c.rpc, key as Hex, nonce, deadline);
  }

  /**
   * Whether another sale's mark still stands. It ends only on a fact the node shows, never on its age or on a lookup
   * that finds nothing:
   * - its settle named no transaction and the hold has passed: nothing was sent under it, and that settle sends nothing
   *   once the mark has moved, since it names its transaction by swapping the mark it holds (`send`);
   * - the redemption it names, or another signed at its nonce, is mined, by a receipt or by the node's answer for its
   *   hash; the gas key signed it and the key's count at the node's latest block has passed its nonce (`minedAt`); or
   *   its signed bytes are no
   *   longer kept, which follows only its receipt on the finalized chain (`prune`). A mined redemption, reverted or not, has taken its
   *   nonce, so what it spent shows in the next simulation;
   * - one finalized block shows that it took its nonce or that another transaction did (`fateOf`), or the key's count
   *   at the finalized block, read by its hash, has passed its nonce: nothing at that nonce can land any more;
   * - the gas key signed it, and the node's `pending` count shows no transaction of the key at its nonce, which is
   *   still the key's next (`fateOf` `open`): the mark passes on, naming that nonce and key, at which alone the sale
   *   taking it signs, so that of the two only one can land. A mark that lapsed naming a nonce passes on again only
   *   while the `pending` count still shows nothing held at it, and ends once that nonce is taken (`takenAt`).
   * Anything else leaves it standing, however old: where the node holds a transaction of the key at that nonce and finds
   * none by this hash, the redemption may still land, and a transaction another scheme sent at that nonce is not to be
   * replaced. A redemption signed by a key the settler no longer signs with ends only on a receipt, the node's answer
   * naming its block, or a finalized fact about that key's nonce.
   */
  async function stands(f: Flight, deadline: number): Promise<Standing> {
    if (f.transaction === undefined) {
      if (Date.now() - f.since < core.settleWaitMs) return "stands";
      if (f.at === undefined) return "ended";
      // A nonce named, nothing sent at it under this mark: ended once that nonce is taken (`takenAt`); passed on only
      // while the node's pending count shows nothing of the key held at it.
      const nonce = BigInt(f.at.nonce);
      if (await takenAt(f.at.key, nonce, deadline)) return "ended";
      if (f.at.key !== ownKey() || (await heldAt(f.at.key, nonce, deadline))) return "stands";
      return { at: nonce, key: f.at.key };
    }
    // Mined, it or another signed at its nonce (one it replaced, or its replacement): the nonce is taken.
    const all = await signedAt(f.transaction);
    for (const h of new Set([f.transaction.toLowerCase(), ...all.hashes.map((x) => x.toLowerCase())])) {
      if ((await rpcCall(c.rpc, "eth_getTransactionReceipt", [h], deadline)) !== null) return "ended";
    }
    const signed = await core.state.get(keptAt(f.transaction));
    if (typeof signed !== "string" || !isHex(signed)) return "ended";
    const nonce = BigInt(parseTransaction(signed).nonce ?? 0);
    // The key that signed it, which may be one the settler no longer signs with.
    const from = (await recoverTransactionAddress({ serializedTransaction: signed as never })).toLowerCase();
    const own = from === ownKey();
    if (own && (await minedAt(from, nonce, deadline))) return "ended";
    const fate = await fateOf(c.rpc, signed, all, deadline);
    if (fate === "gone" || fate === "landed") return "ended";
    if (fate === "unknown") return (await passedAtFinalized(c.rpc, from as Hex, nonce, deadline)) ? "ended" : "stands";
    if ("held" in fate) return fate.held.mined ? "ended" : "stands";
    return own && fate.open.next ? { at: nonce, key: from } : "stands";
  }

  /**
   * Takes the mark for this sale, waiting while another sale's stands, until `until` (a
   * `performance.now()` time). The mark taken, or undefined where another sale's still stands then. A read or store
   * call that fails rejects.
   */
  async function take(keys: Keys, until: number): Promise<Flight | undefined> {
    const at = flightAt(keys.mark);
    for (;;) {
      const current = await core.state.get(at);
      const standing: Standing = !isFlight(current) || current.sale === keys.sale ? "ended" : await stands(current, performance.now() + NODE_TIMEOUT_MS);
      if (standing !== "stands") {
        // The nonce the mark passes on with, or this sale's own mark's.
        let named = typeof standing === "object" ? { nonce: standing.at.toString(), key: standing.key } : isFlight(current) && current.sale === keys.sale ? current.at : undefined;
        // This sale's own mark names a nonce since taken: it binds no more.
        if (typeof standing !== "object" && named !== undefined && (await takenAt(named.key, BigInt(named.nonce), performance.now() + NODE_TIMEOUT_MS))) named = undefined;
        const mine: Flight = { sale: keys.sale, since: Date.now(), ...(named === undefined ? {} : { at: named }) };
        if (await core.state.swap(at, current, mine)) return mine;
        continue;
      }
      if (performance.now() + FLIGHT_POLL_MS > until) return undefined;
      await sleep(FLIGHT_POLL_MS);
    }
  }

  /**
   * Gives the mark back where it is still `mine`; a failure goes to the log, and the mark then ends as `stands` shows.
   * Where it names a nonce and nothing was sent under it (`unsent`), it stays, lapsed, naming that nonce, so that the
   * next sale taking it signs at that nonce too: the redemption it passed on from may still land there.
   */
  async function free(keys: Keys, mine: Flight, network: string, unsent = false): Promise<void> {
    try {
      await core.state.swap(flightAt(keys.mark), mine, unsent && mine.at !== undefined ? { sale: mine.sale, since: 0, at: mine.at } : null);
    } catch (e) {
      core.log({ event: "store-call-failed", network, call: "state" }, e);
    }
  }

  /**
   * Sends again, for the sale that owns them, the bytes this sale's signing gave where they are another sale's
   * redemption (the level that signs no H gives two sales of one price the same call, and one nonce and one fee then the
   * same transaction): a redemption that never reached the node, whose buyer does not ask again, would otherwise hold
   * back every sale that signs those bytes. Only the very bytes kept, only where their sale's row was seen to name them
   * (`Signed.named`), and only as that sale's own repeat sends them (`resend`): their nonce still the key's next, the
   * finalized chain not past it, the node holding nothing there. The mark, which this sale holds, passes to the sale
   * whose redemption it is, naming it, before the send. Nothing is named for this sale, which is answered as having
   * sent nothing; its repeat signs its own redemption once the node shows that nonce taken. A failure goes to the log.
   */
  async function sendForOwner(network: string, signed: Hex, keys: Keys, mine: Flight): Promise<void> {
    const transaction = keccak256(signed);
    try {
      const owner = await core.state.get(ownerAt(transaction));
      const kept = await core.state.get(keptAt(transaction));
      if (typeof owner !== "string" || owner === keys.sale || typeof kept !== "string" || kept.toLowerCase() !== signed.toLowerCase()) return;
      const all = await signedAt(transaction);
      if (all.named !== true) return;
      const fate = await fateOf(c.rpc, signed, all, performance.now() + NODE_TIMEOUT_MS);
      if (typeof fate !== "object" || !("open" in fate) || !fate.open.next) return;
      if (!(await core.state.swap(flightAt(keys.mark), mine, { sale: owner, transaction, since: Date.now() } satisfies Flight))) return;
      core.log({ event: "sent-for-its-sale", network, transaction });
      try {
        await signer.sendRawTransaction({ serializedTransaction: signed });
      } catch (e) {
        core.log({ event: "send-failed", network, transaction, named: "kept" }, e);
      }
    } catch (e) {
      core.log({ event: "read-failed", network, transaction }, e);
    }
  }

  /**
   * Sends the redemption, signed first, for the sale `keys` names, which holds the mark `mine`. The hash
   * is taken for this sale alone: where another sale's redemption signed the same bytes (the level that signs no H
   * gives two sales of one price the same call, and one nonce then the same transaction), nothing is sent, so that no
   * transaction is ever two sales' payment; where those bytes are a redemption their own sale's row names and the node
   * does not hold, they are sent for that sale (`sendForOwner`), and nothing is named for this one. Nothing is sent
   * either where they are signed at a nonce below the floor of the key (`Owned`), which a finalized block showed
   * taken: a signer answered by a node behind signs there. Its signed bytes are kept in the module's state, the mark names it, then
   * its hash goes in the claim's record, and only then is it sent: where any of these cannot be kept, nothing is sent. A
   * send that fails may still have reached the node (its answer lost, or a gateway that forwarded it and then answered
   * an error), so it is read on by the hash, and a repeat sends the same bytes again; the hash is taken back only where
   * the node shows the bytes can never land (`fateOf`). The transaction and the mark naming it; undefined where
   * nothing was sent, which a repeat may settle: the signer failed to sign it (it reads the gas, the fees and the nonce
   * from the node), the hash is another sale's, it is signed below the floor, the mark was lost, a call to the
   * module's state failed, or the node shows the bytes can never land right after a send that failed.
   */
  async function send(r: Redemption, network: string, keys: Keys, mine: Flight): Promise<{ transaction: Hex; flight: Flight } | undefined> {
    const data = encodeFunctionData({ abi: REDEEM_ABI, functionName: "redeemDelegations", args: redeemCall(r) });
    let signed: Hex;
    let since: bigint | undefined;
    try {
      // The head before signing: the nonce the signer takes is not yet taken at or below it.
      since = quantity(await rpcCall(c.rpc, "eth_blockNumber", [], performance.now() + NODE_TIMEOUT_MS), "block number");
    } catch (e) {
      core.log({ event: "read-failed", network }, e);
    }
    if (mine.at !== undefined) {
      // A nonce named: signed only by the key it is a nonce of, and only where the node's pending count, read now,
      // shows no transaction of the key held at it, whichever scheme sent one, so that none is replaced.
      if (mine.at.key !== ownKey()) {
        core.log({ event: "nonce-of-another-key", network, nonce: mine.at.nonce });
        return undefined;
      }
      let held: boolean;
      try {
        held = await heldAt(mine.at.key, BigInt(mine.at.nonce), performance.now() + NODE_TIMEOUT_MS);
      } catch (e) {
        core.log({ event: "read-failed", network }, e);
        return undefined;
      }
      if (held) {
        core.log({ event: "nonce-held", network, nonce: mine.at.nonce });
        return undefined;
      }
    }
    try {
      signed = await signer.signTransaction({ to: r.manager, data, ...(mine.at === undefined ? {} : { nonce: Number(mine.at.nonce) }) });
    } catch (e) {
      core.log({ event: "sign-failed", network }, e);
      return undefined;
    }
    // The mark passed on naming a nonce: signed at any other, it could land beside the redemption at that one.
    if (mine.at !== undefined && BigInt(parseTransaction(signed).nonce ?? 0) !== BigInt(mine.at.nonce)) {
      core.log({ event: "redemption-not-signed-at-nonce", network, nonce: mine.at.nonce });
      return undefined;
    }
    const transaction = keccak256(signed);
    const flight: Flight = { ...mine, transaction };
    const nonce = BigInt(parseTransaction(signed).nonce ?? 0);
    // The owner record is kept where nothing is sent, and after the redemption is mined: another settle of the same sale
    // may have written it (it is found by reading as well as by writing) and named the same bytes, and a signer answered
    // by a node behind signs at a nonce already taken, which for another sale of the same price is the same bytes. It
    // goes only once the floor is above its nonce (`prune`), and nothing signed below the floor is sent.
    try {
      const by = (await recoverTransactionAddress({ serializedTransaction: signed as never })).toLowerCase();
      await listOwned(by, nonce, transaction);
      const fresh = await core.state.swap(ownerAt(transaction), undefined, keys.sale);
      const owned = fresh || (await core.state.get(ownerAt(transaction))) === keys.sale;
      if (!owned) {
        core.log({ event: "transaction-of-another-sale", network, transaction });
        await sendForOwner(network, signed, keys, mine);
        return undefined;
      }
      // Read after the owner record is written: the record of a hash goes only after the floor passed its nonce.
      if (nonce < BigInt((await ownedOf(by)).floor)) {
        core.log({ event: "signed-below-finalized-nonce", network, transaction, nonce: nonce.toString() });
        if (fresh) await core.state.delete(ownerAt(transaction));
        return undefined;
      }
      await core.state.set(keptAt(transaction), signed);
      // Kept as first written where these bytes were signed before: the redemptions signed at their nonce since stay listed.
      await core.state.swap(nonceAt(transaction), undefined, { hashes: [transaction], ...(since === undefined ? {} : { since: since.toString() }), last: Date.now(), mark: keys.mark } satisfies Signed);
      if (!(await core.state.swap(flightAt(keys.mark), mine, flight))) {
        core.log({ event: "mark-lost", network, transaction });
        return undefined;
      }
    } catch (e) {
      core.log({ event: "store-call-failed", network, transaction, call: "state" }, e);
      return undefined;
    }
    let withdraw: () => Promise<void>;
    try {
      withdraw = await core.naming(transaction);
    } catch (e) {
      // The hash stays this sale's: a write that lands after its call failed leaves the row naming it.
      await free(keys, flight, network, true);
      throw e;
    }
    // The row names it: only such a redemption does another sale's settle send again or replace for its sale.
    await revise(await signedAt(transaction), (current) => ({ ...current, named: true })).catch((e: unknown) => core.log({ event: "store-call-failed", network, transaction, call: "state" }, e));
    try {
      await signer.sendRawTransaction({ serializedTransaction: signed });
    } catch (e) {
      let fate: Fate | undefined;
      try {
        const judged = await signedAt(transaction);
        fate = await fateOf(c.rpc, signed, judged, performance.now() + NODE_TIMEOUT_MS);
        if (fate === "gone" && !(await stillAsJudged(transaction, judged))) fate = "unknown";
      } catch (f) {
        core.log({ event: "read-failed", network, transaction }, f);
      }
      if (fate === "gone") {
        core.log({ event: "send-failed", network, transaction, named: "withdrawn" }, e);
        await withdraw();
        await core.state.delete(ownerAt(transaction)).catch(() => {});
        await free(keys, flight, network);
        return undefined;
      }
      core.log({ event: "send-failed", network, transaction, named: "kept" }, e);
    }
    return { transaction, flight };
  }

  /** lcp's checks, the leaf's delegate, the manager's code and the simulation, in that order; nothing is sent. */
  async function check(payload: PaymentPayload, requirements: PaymentRequirements): Promise<{ redemption: Redemption; from: Hex } | VerifyResponse> {
    const a = await admit("erc7710", { payload, requirements }, ERC7710_PAIRINGS);
    if ("refused" in a) return { isValid: false, invalidReason: a.refused };
    const r = redemptionOf(payload, requirements);
    if (r === undefined) return { isValid: false, invalidReason: "invalid_payload" };
    const payer = r.delegator;
    // A context the reference manager's encoding reads names its leaf's delegate, which alone may redeem it; another
    // manager's context is opaque, and its simulation shows whether the module's key may redeem it. The key signs from
    // its first address (`EvmSender.signTransaction`), so that is the delegate the leaf must name, and the account
    // the simulation runs from.
    const delegations = decodePermissionContext(r.context);
    const from = signer.getAddresses()[0];
    if (from === undefined) return { isValid: false, invalidReason: "invalid_payload", payer };
    if (!isRefusal(delegations) && delegations.length > 0) {
      const delegate = delegations[0]!.delegate.toLowerCase();
      if (delegate !== ANY_DELEGATE && delegate !== from.toLowerCase()) return { isValid: false, invalidReason: "invalid_payload", payer };
    }
    const code = await signer.getCode({ address: r.manager });
    if (code === undefined || code === "0x") return { isValid: false, invalidReason: "invalid_transaction", payer };
    if (signer.simulateCalls === undefined) return { isValid: false, invalidReason: "invalid_transaction", payer };
    const [contexts, modes, executions] = redeemCall(r);
    const data = encodeFunctionData({ abi: REDEEM_ABI, functionName: "redeemDelegations", args: [contexts, modes, executions] });
    const simulated = await signer.simulateCalls({ account: from, calls: [{ to: r.manager, data }] });
    const result = simulated.results[0];
    if (result === undefined || result.status !== "success" || !transfers(result.logs, r)) {
      return { isValid: false, invalidReason: "invalid_transaction", payer };
    }
    return { redemption: r, from };
  }

  /**
   * Takes the mark for a repeat's send of a redemption the row names, naming `transaction`: undefined where another
   * sale's mark stands or the mark was lost, and nothing may then be sent.
   */
  async function markFor(p: Parameters<NonNullable<RecordNeeds["resend"]>>[0], transaction: string, deadline: number): Promise<{ keys: Keys; flight: Flight } | undefined> {
    const keys = await keysOf(p.payload, p.requirements);
    return keys === undefined ? undefined : markOfSale(keys, p.requirements.network, transaction, deadline);
  }

  /** `markFor`, for the sale and mark `keys` names. */
  async function markOfSale(keys: Keys, network: string, transaction: string, deadline: number): Promise<{ keys: Keys; flight: Flight } | undefined> {
    const current = await core.state.get(flightAt(keys.mark));
    if (isFlight(current) && current.sale !== keys.sale) {
      const standing = await stands(current, deadline);
      // A mark passed on naming a nonce is taken only to send at that nonce of that key. A mark that lapsed naming a
      // nonce (past the hold, its settle having sent nothing) is taken for kept bytes at exactly that nonce of that key,
      // whatever else stands: they are what it names,
      // and the repeat sends them only where the node holds nothing at that nonce (`resend`), or replaces them only
      // where the node holds them (`replace`).
      const kept = typeof standing === "object" || current.at !== undefined ? await core.state.get(keptAt(transaction)) : undefined;
      const at = typeof kept === "string" && isHex(kept) ? BigInt(parseTransaction(kept).nonce ?? 0) : undefined;
      const by = typeof kept === "string" && isHex(kept) ? (await recoverTransactionAddress({ serializedTransaction: kept as never })).toLowerCase() : undefined;
      const lapsedAt =
        current.transaction === undefined && current.at !== undefined && Date.now() - current.since >= core.settleWaitMs && at === BigInt(current.at.nonce) && by === current.at.key;
      if (!lapsedAt && (standing === "stands" || (typeof standing === "object" && (standing.at !== at || standing.key !== by)))) {
        core.log({ event: "delegation-in-flight", network, transaction, named: "kept" });
        return undefined;
      }
    }
    const flight: Flight = { sale: keys.sale, transaction, since: Date.now() };
    if (!(await core.state.swap(flightAt(keys.mark), current, flight))) {
      core.log({ event: "mark-lost", network, transaction, named: "kept" });
      return undefined;
    }
    return { keys, flight };
  }

  /**
   * Replaces a redemption the node holds unmined and underpriced by the same call signed at the same nonce: its fee cap
   * below the base fee of the node's latest block, or its tip below the tip the node suggests
   * (`eth_maxPriorityFeePerGas`) a whole settle wait after the last redemption at its nonce was signed. One priced by
   * `gasPrice` alone tips its price less the base fee, and offers its whole price as its tip. The replacement's tip is
   * the larger of the tip the held one offers raised by an eighth and the node's suggestion, and its fee cap the
   * larger of the held one's raised by an eighth and twice the base fee and the tip, so that a replacement is made again
   * only where the base fee passes its cap or the node's suggested tip rises past its own: the fees follow what the
   * node asks, and repeats alone never raise them. Named in the row first (`Core.naming`), kept with every redemption
   * signed at the nonce, and sent under the mark of the sale `keys` names. Where `inRow` is false the caller is another
   * sale's settle (`moveOn`), which cannot write that sale's row: the replacement is then listed among those signed at
   * the nonce as one the row does not name yet, before it is sent, and never named in the caller's row. Both can be the
   * one that lands, and the nonce lets one only. Nothing
   * is sent where the signer does not sign at that nonce with those fees, where the held one was signed by a key the
   * settler no longer signs with, or below the floor of the key (`Owned`). Where its send fails and the node does not
   * show it by its hash, the row names the held one again, which a later repeat replaces again: with the
   * same fees while the node asks the same. Where the node shows it later, the sale's next repeat names it in the row
   * (`resend`).
   */
  async function replace(keys: Keys, network: string, transaction: string, signed: Hex, at: Signed, feeCap: bigint, deadline: number, inRow: boolean): Promise<void> {
    const latest = await rpcCall(c.rpc, "eth_getBlockByNumber", ["latest", false], deadline);
    if (!isObject(latest) || typeof latest["baseFeePerGas"] !== "string") return;
    const base = quantity(latest["baseFeePerGas"], "base fee");
    const held = parseTransaction(signed);
    // A transaction priced by `gasPrice` alone tips what its price leaves above the base fee, and offers its whole price
    // as its tip (EIP-1559): its replacement's tip is raised from that price, so that it pays no less at any base fee.
    const price = held.gasPrice ?? 0n;
    const heldTip = held.maxPriorityFeePerGas ?? (price > base ? price - base : 0n);
    const offered = held.maxPriorityFeePerGas ?? price;
    let suggested = 0n;
    try {
      suggested = quantity(await rpcCall(c.rpc, "eth_maxPriorityFeePerGas", [], deadline), "suggested tip");
    } catch (e) {
      core.log({ event: "read-failed", network, transaction }, e);
    }
    const waited = at.last === undefined || Date.now() - at.last >= core.settleWaitMs;
    if (feeCap >= base && !(waited && heldTip < suggested)) return;
    const old = held;
    if (old.to === undefined || old.to === null || old.nonce === undefined) return;
    // Only the key that signed the held one signs at its nonce, and never below the floor (`Owned`): a transaction of
    // another key at that nonce could land beside it, and one below the floor can never land.
    const by = (await recoverTransactionAddress({ serializedTransaction: signed as never })).toLowerCase();
    if (by !== ownKey() || BigInt(old.nonce) < BigInt((await ownedOf(by)).floor)) return;
    const larger = (a: bigint, b: bigint) => (a > b ? a : b);
    const tip = larger(raised(offered), suggested);
    const cap = larger(raised(old.maxFeePerGas ?? old.gasPrice ?? 0n), 2n * base + tip);
    const request: Parameters<EvmSender["signTransaction"]>[0] = { to: old.to, data: old.data ?? "0x", ...(old.gas === undefined ? {} : { gas: old.gas }), nonce: old.nonce, maxFeePerGas: cap, maxPriorityFeePerGas: tip };
    let next: Hex;
    try {
      next = await signer.signTransaction(request);
    } catch (e) {
      core.log({ event: "sign-failed", network, transaction }, e);
      return;
    }
    const n = parseTransaction(next);
    if (n.nonce !== old.nonce || n.maxFeePerGas !== cap || n.maxPriorityFeePerGas !== tip || n.to?.toLowerCase() !== old.to.toLowerCase() || n.data !== old.data) {
      core.log({ event: "replacement-not-signed", network, transaction });
      return;
    }
    const replacement = keccak256(next);
    if ((await recoverTransactionAddress({ serializedTransaction: next as never })).toLowerCase() !== by) {
      core.log({ event: "replacement-not-signed", network, transaction });
      return;
    }
    await listOwned(by, BigInt(old.nonce), replacement);
    if (!((await core.state.swap(ownerAt(replacement), undefined, keys.sale)) || (await core.state.get(ownerAt(replacement))) === keys.sale)) {
      core.log({ event: "transaction-of-another-sale", network, transaction: replacement });
      return;
    }
    await core.state.set(keptAt(replacement), next);
    const mark = await markOfSale(keys, network, replacement, deadline);
    if (mark === undefined) return;
    if (inRow) {
      try {
        await core.naming(replacement);
      } catch (e) {
        core.log({ event: "store-call-failed", network, transaction: replacement, call: "naming" }, e);
        return;
      }
    }
    // Named, or listed as one its sale's row does not name yet: kept with every redemption signed at the nonce before
    // it is sent, so that its sale's next repeat names it before it judges any of them (`resend`).
    await revise(at, (current) => ({
      ...current,
      hashes: [...current.hashes.filter((h) => h !== replacement), replacement],
      last: Date.now(),
      ...(inRow ? {} : { unnamed: [...(current.unnamed ?? []).filter((h) => h !== replacement), replacement] }),
    }));
    try {
      await signer.sendRawTransaction({ serializedTransaction: next });
      core.log({ event: "replaced", network, transaction, replacement });
    } catch (e) {
      core.log({ event: "send-failed", network, transaction: replacement, named: "kept" }, e);
      // A replacement the node does not hold is judged only once the node shows it: the row names again the redemption it
      // holds, which a later repeat replaces again.
      let shown: unknown;
      try {
        shown = await rpcCall(c.rpc, "eth_getTransactionByHash", [replacement], deadline);
      } catch (f) {
        core.log({ event: "read-failed", network, transaction: replacement }, f);
        return;
      }
      if (isObject(shown) || !inRow) return;
      try {
        await core.naming(transaction);
      } catch (f) {
        core.log({ event: "store-call-failed", network, transaction, call: "naming" }, f);
      }
    }
  }

  /**
   * Whether the node shows, by its hash, any redemption signed at the nonce after `transaction` (`at` lists them first to
   * last): such a one is judged on its own, and `transaction` is then not replaced. A failed lookup rejects.
   */
  async function shownAfter(at: Signed, transaction: string, deadline: number): Promise<boolean> {
    const i = at.hashes.findIndex((h) => h.toLowerCase() === transaction.toLowerCase());
    for (const h of i < 0 ? [] : at.hashes.slice(i + 1)) {
      if (isObject(await rpcCall(c.rpc, "eth_getTransactionByHash", [h], deadline))) return true;
    }
    return false;
  }

  /**
   * Replaces, for the sale that owns it, another sale's redemption that holds back this one, `hash` being one of those
   * signed at its nonce: the last of them the node shows by its hash, where it shows it unmined and underpriced,
   * exactly as that sale's own repeat replaces it (`replace`): the same call at the same nonce, signed by the same
   * key, under the same rule for its fees, under that sale's mark. Only where that sale's row was seen to name the
   * first signed at the nonce (`Signed.named`). The replacement is this settle's to send and not this sale's: this
   * sale's row never names it. It is kept, owned by its sale and listed among those signed at the nonce as one that
   * sale's row does not name yet, before it is sent, and that sale's next repeat names it in its row before it judges
   * any of them (`resend`). A failure goes to the log, and nothing is sent.
   */
  async function moveOn(network: string, hash: string, deadline: number): Promise<void> {
    try {
      const all = await signedAt(hash);
      if (all.named !== true || all.mark === undefined) return;
      for (const h of [...all.hashes].reverse()) {
        const held = await shownBy(h, deadline);
        if (held === undefined) continue;
        if (held.mined || held.feeCap === undefined) return;
        const signed = await core.state.get(keptAt(h));
        const owner = await core.state.get(ownerAt(h));
        if (typeof signed !== "string" || !isHex(signed) || typeof owner !== "string") return;
        await replace({ mark: all.mark, sale: owner }, network, h, signed, all, held.feeCap, deadline, false);
        return;
      }
    } catch (e) {
      core.log({ event: "read-failed", network, transaction: hash }, e);
    }
  }

  /**
   * Where `signed`, a redemption of the gas key the node holds unmined, waits behind a lower nonce of the key (the
   * key's count at the node's latest block is below its nonce), moves on the redemption the module signed at that
   * lowest unmined nonce (`moveOn`). A transaction there that is not the module's, another scheme's, is left alone. A
   * failure goes to the log.
   */
  async function unblock(network: string, signed: Hex, deadline: number): Promise<void> {
    try {
      const key = ownKey();
      if (key === undefined || (await recoverTransactionAddress({ serializedTransaction: signed as never })).toLowerCase() !== key) return;
      const lowest = quantity(await rpcCall(c.rpc, "eth_getTransactionCount", [key, "latest"], deadline), "transaction count");
      if (lowest >= BigInt(parseTransaction(signed).nonce ?? 0)) return;
      const there = (await ownedOf(key)).signed.filter(([n]) => BigInt(n) === lowest).at(-1);
      if (there !== undefined) await moveOn(network, there[1], deadline);
    } catch (e) {
      core.log({ event: "read-failed", network }, e);
    }
  }

  /**
   * A redemption named before it was sent, on a repeat. Its kept bytes are sent again where their nonce is still the
   * key's next and the finalized chain has not passed it; where the node holds them unmined below the base fee they are
   * replaced at the same nonce (`replace`); `gone` where one finalized block shows a different transaction took their
   * nonce (`fateOf`), or where the finalized chain shows the redemption itself mined and reverted (`finalizedReceipt`),
   * read by its hash whether or not its bytes are still kept: it took its nonce and moved nothing, so it can never pay
   * the sale. The core then takes the hash out of the row, a success given on it at the head no longer stands, and the
   * next repeat redeems the sale by a transaction of its own, whose success names the one it supersedes, as for a
   * redemption the chain dropped. Where the chain as read shows none of these, nothing is sent and the hash stays named.
   * Where several were signed at the nonce and the chain shows this one mined, the row names it, so that the record's
   * read is of the one that landed and not of a replacement that can no longer land. A replacement another sale's
   * settle sent for this sale is named in the row first of all. Where this one is held unmined behind a lower nonce
   * of the gas key, the module's redemption at that nonce is moved on (`unblock`). A
   * send is a redemption in flight like any other, so it is made only under the mark, taken for its sale and naming
   * its hash: while another sale's mark stands, nothing is sent, so that no redemption under the same root delegator is
   * simulated and sent beside it.
   */
  async function resend(p: Parameters<NonNullable<RecordNeeds["resend"]>>[0], transaction: string, at: { readonly deadline: number }): Promise<"gone" | "kept"> {
    const network = p.requirements.network;
    // Mined and reverted on the finalized chain: it took its nonce, so no redemption signed at it can land, and it moved
    // nothing, so the sale is unpaid by it. Retired, so that no success stands on it and the sale is redeemed again. Read
    // by its hash, since its kept bytes go once the finalized chain shows its receipt (`prune`).
    if (isHex(transaction) && (await finalizedReceipt(c.rpc, transaction, at.deadline))?.status === 0) return "gone";
    const signed = await core.state.get(keptAt(transaction));
    if (typeof signed !== "string" || !isHex(signed)) return "kept";
    let all = await signedAt(transaction);
    // A replacement another sale's settle signed and sent for this sale (`moveOn`): named in the row before any
    // redemption at the nonce is judged, so that none is taken out of the row while one the row does not name can land.
    const unnamed = all.unnamed ?? [];
    if (unnamed.length > 0) {
      for (const u of unnamed) await core.naming(u);
      all = await revise(all, (current) => {
        const { unnamed: listed, ...rest } = current;
        const left = (listed ?? []).filter((h) => !unnamed.includes(h));
        return left.length === 0 ? rest : { ...rest, unnamed: left };
      });
    }
    const fate = await fateOf(c.rpc, signed, all, at.deadline);
    // Retired only where the proof was made against every redemption signed at the nonce: one listed since stays for
    // the next repeat, which names it first.
    if (fate === "gone") return (await stillAsJudged(transaction, all)) ? "gone" : "kept";
    if (fate === "unknown") return "kept";
    // Of several signed at the nonce, the one the chain shows mined is the one the row names: the record's read is of
    // the transaction the row names, and the row may name a replacement of it that can no longer land.
    const mined = fate === "landed" || ("held" in fate && fate.held.mined);
    if (mined && all.hashes.length > 1) await core.naming(transaction);
    if (fate === "landed") return "kept";
    if ("held" in fate) {
      // Replaced where the node shows it unmined and shows none signed after it at the nonce, which is judged on its
      // own: a replacement the node never took is judged only once the node shows it.
      if (!fate.held.mined && fate.held.feeCap !== undefined && !(await shownAfter(all, transaction, at.deadline))) {
        // The one the node holds is the one the row names (a replacement whose send failed and that reached the node
        // later, or the redemption it would have replaced).
        await core.naming(transaction);
        const keys = await keysOf(p.payload, p.requirements);
        if (keys !== undefined) await replace(keys, network, transaction, signed, all, fate.held.feeCap, at.deadline, true);
      }
      // Held unmined behind a lower nonce of the gas key: the redemption there is moved on, where it is the module's.
      if (!fate.held.mined) await unblock(network, signed, at.deadline);
      return "kept";
    }
    if (!fate.open.next) return "kept";
    if ((await markFor(p, transaction, at.deadline)) === undefined) return "kept";
    // Named again under this repeat's hold before it is sent, as any send of the claim is: the core then counts it
    // against the fee budget, and nothing is sent where the claim was taken since.
    await core.naming(transaction);
    try {
      await signer.sendRawTransaction({ serializedTransaction: signed });
    } catch (e) {
      core.log({ event: "send-failed", network, transaction, named: "kept" }, e);
    }
    return "kept";
  }

  const facilitator: SchemeNetworkFacilitator = {
    scheme: "exact",
    caipFamily: "eip155:*",
    getExtra: () => undefined,
    getSigners: () => [...signer.getAddresses()],
    async verify(payload, requirements): Promise<VerifyResponse> {
      const checked = await check(payload, requirements);
      return "redemption" in checked ? { isValid: true, payer: checked.redemption.delegator } : checked;
    },
    async settle(payload, requirements): Promise<SettleResponse> {
      const network = requirements.network;
      const until = performance.now() + core.settleWaitMs / 2;
      const refusal = (v: VerifyResponse): SettleResponse => ({
        success: false,
        errorReason: v.invalidReason ?? "invalid_payload",
        transaction: "",
        network,
        ...(v.payer === undefined ? {} : { payer: v.payer }),
      });
      const keys = await keysOf(payload, requirements);
      if (keys === undefined) {
        const checked = await check(payload, requirements);
        return "redemption" in checked ? refusal({ isValid: false, invalidReason: "invalid_payload" }) : refusal(checked);
      }
      // One redemption under the mark in flight at a time: another sale's, not yet mined, is waited for, so that the
      // simulation below sees what it spent of the caveats or the balance, and nothing is sent that they then refuse.
      let mine: Flight | undefined;
      try {
        mine = await take(keys, until);
      } catch (e) {
        return unexpectedSettle(core.log, { event: "store-call-failed", network, call: "state" }, e) as SettleResponse;
      }
      // Another sale's redemption under the mark still in flight when the wait ends: nothing sent, and a repeat
      // settles this sale.
      if (mine === undefined) {
        // The redemption that holds this sale back is moved on where the node holds it unmined and underpriced
        // (`moveOn`): its own buyer may never ask again.
        try {
          const standing = await core.state.get(flightAt(keys.mark));
          if (isFlight(standing) && standing.sale !== keys.sale && standing.transaction !== undefined) await moveOn(network, standing.transaction, performance.now() + NODE_TIMEOUT_MS);
        } catch (e) {
          core.log({ event: "store-call-failed", network, call: "state" }, e);
        }
        return unexpectedSettle(core.log, { event: "delegation-in-flight", network }) as SettleResponse;
      }
      let sent: { transaction: Hex; flight: Flight } | undefined;
      let r: Redemption;
      try {
        const checked = await check(payload, requirements);
        if (!("redemption" in checked)) return refusal(checked);
        r = checked.redemption;
        sent = await send(r, network, keys, mine);
        // Nothing sent, and a repeat may send it: the sale's own refusal is its simulation's, above.
        if (sent === undefined) return { ...(unexpectedSettle(core.log, { event: "redemption-not-sent", network }) as SettleResponse), payer: r.delegator };
      } finally {
        if (sent === undefined) await free(keys, mine, network, true);
      }
      const payer = r.delegator;
      const transaction = sent.transaction;
      // The removal is waited for a moment only, and goes on beside the receipt wait: it reads the node for each record,
      // and a slow read there is no part of this sale's answer.
      let waited: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([prune(network), new Promise<void>((done) => (waited = setTimeout(done, PRUNE_WAIT_MS)))]);
      clearTimeout(waited);
      let receipt: Awaited<ReturnType<FacilitatorEvmSigner["waitForTransactionReceipt"]>>;
      try {
        // Its own receipt only (`ownReceipt`): another transaction at its nonce is no fact about this sale, and what it
        // signed is kept, so that a repeat reads its fate.
        receipt = ownReceipt(transaction, await signer.waitForTransactionReceipt({ hash: transaction }));
      } catch {
        return { success: false, errorReason: "settlement_pending", transaction, network, payer };
      }
      // Mined at the head: the next sale under the mark may simulate. What it signed is kept, since the chain can drop
      // the receipt's block and a repeat then reads its fate by the bytes (`resend`); it goes once the finalized chain
      // shows the redemption (`prune`). Its owner record stays too: a receipt does not stop a signer answered by a
      // node behind from signing the same bytes for another sale. It goes once the floor is above its nonce (`prune`).
      await free(keys, sent.flight, network);
      // Mined and reverted: it moved nothing and consumed nothing, the delegation left usable, so the revert fails nothing
      // (`transaction-failed` needs a failed result that consumed a single-use value: read-status rule 12), and a receipt
      // at the head is not final either. Pending, naming it, as the record's read answers it at any depth (`record.read`).
      if (receipt.status !== "success") return { success: false, errorReason: "settlement_pending", transaction, network, payer };
      if (!transfers(receipt.logs, r)) return { success: false, errorReason: "invalid_transaction", transaction, network, payer };
      return { success: true, transaction, network, payer };
    },
  };
  return { facilitator, resend };
}

/**
 * The `erc7710` module on one network, as the hand-off the `exact` registration there takes: every payment whose option
 * names the `erc7710` method, by the option's own member, before x402's `exact` class sees it.
 */
export function erc7710Handoff(c: Erc7710Config, core: Pick<Core, "naming" | "state" | "log" | "settleWaitMs">): Handoff & { readonly module: EvmModule } {
  const network = c.network as Network;
  // The blocks a proof showed on the finalized chain, kept so that a later proof walks on from them.
  registerAnchors(c.rpc, anchorsIn(core.state, `finalized-anchors:${c.network}`));
  const own = facilitatorOf(c, core);
  const record: RecordNeeds = {
    // The module's settle answers a success on the redemption's first receipt, at the head.
    successAtHead: true,
    async instrument(p) {
      const a = await admit("erc7710", p, ERC7710_PAIRINGS);
      return "refused" in a ? a : instrumentOf(network, p, a);
    },
    // lcp's read of the payment, at either level, and nothing composed beside it. The level that signs no H is found
    // only by the transaction the record holds, the one this module's settle named (its profile, rule 6). A named
    // redemption that mined and reverted, at whatever depth below the finalized block, moved nothing and consumed
    // nothing: the delegation is left usable, and the level holds no single-use value, so no read of state shows the sale
    // unpaid or the delegation unconsumed (a simulation of the redemption at a block shows only that one would execute,
    // as it would through a delegation that already paid this sale by another transaction). lcp reads it `pending`,
    // `search-incomplete` (its profile, rule 8; read-status rules 12, 20 and 23), which is the answer, never `failed`. The
    // core then holds the sale pending, `settlement_pending` naming that redemption, while its block is above the
    // finalized one; once the finalized chain shows it reverted, `resend` retires it (`fateOf`), so that no success given
    // on it at the head stands, and the next repeat, finding the row naming nothing, redeems the sale by a transaction
    // of its own, whose success names the one it supersedes. On the salt level a reverted redemption holds no act, and
    // lcp's search for H answers as it reads.
    async read(p, at) {
      const a = await admit("erc7710", p, ERC7710_PAIRINGS);
      if ("refused" in a) return { outcome: "live", answer: { state: "unreadable", reason: "unparseable", foreign: [] } };
      return readOf(evmReader(c.network as Eip155, c.rpc, at.deadline), a, at);
    },
    resend: own.resend,
  };
  const module: EvmModule = {
    descriptor: { name: "erc7710", key: "relayer", pairings: ERC7710_PAIRINGS, acceptsZero: [] },
    network,
    facilitator: own.facilitator,
    record,
    fees: {
      paysFee: () => true,
      payerBroadcast: () => false,
      charged: chargedFrom(c.rpc),
    },
  };
  return {
    claim: {
      by: "option",
      claims: (requirements) => requirements.scheme === "exact" && requirements.extra?.["assetTransferMethod"] === "erc7710",
    },
    module,
  };
}

/**
 * How the core starts the module: the configuration's `erc7710` member lists the networks, one entry each, and on each
 * the module is offered to the `exact` registration there, behind which it takes every option naming `erc7710`.
 */
export const starter: ModuleStarter<readonly Erc7710Config[]> = {
  name: "erc7710",
  async start(networks, core) {
    for (const c of networks) {
      if (typeof c.signer.signTransaction !== "function" || typeof c.signer.sendRawTransaction !== "function") {
        throw new TypeError(`erc7710 on ${c.network}: the signer must give signTransaction and sendRawTransaction`);
      }
    }
    return {
      registrations: [],
      handoffs: networks.map((c) => ({ scheme: "exact", network: c.network as Network, handoff: erc7710Handoff(c, core) })),
    };
  },
};
