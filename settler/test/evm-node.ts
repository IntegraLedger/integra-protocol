// An EVM node stub for the `evm` and `erc7710` modules' tests: a JSON-RPC endpoint over test/support.ts's `stub` that
// answers what each form's profile says the chain holds. Contracts have code, a token's `allowance` and `balanceOf` are
// ample, every simulated call succeeds, and a sent transaction is decoded and given the receipt its profile names
// (`logsOf`): what moved, as the token's `Transfer`, and EIP-3009's `AuthorizationUsed`. Nothing reaches a network.
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionResult,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  toHex,
  type Hex,
  type TransactionSerialized,
} from "viem";
import { eip3009ABI, x402ExactPermit2ProxyABI, x402UptoPermit2ProxyABI } from "@x402/evm";
import { RawBody, stub, type Stub } from "./support.js";

export { TRANSFER_TOPIC, AUTHORIZATION_USED_TOPIC } from "@integraledger/lcp/evm";
import { AUTHORIZATION_STATE_SELECTOR, AUTHORIZATION_USED_TOPIC, NONCE_BITMAP_SELECTOR, TRANSFER_TOPIC } from "@integraledger/lcp/evm";
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const TRY_AGGREGATE = "0xbce38bd7";
const ALLOWANCE = "0xdd62ed3e";
const BALANCE_OF = "0x70a08231";
const MAX = (1n << 256n) - 1n;
const CODE = "0x6080604052";
const GAS_USED = 65_000n;
const EFFECTIVE_GAS_PRICE = 1_500_000_000n;

export interface EvmLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
}

export interface Sent {
  hash: Hex;
  from: Hex;
  to: Hex;
  input: Hex;
  gas: bigint;
  maxFeePerGas: bigint;
  nonce: bigint;
  /** The signed transaction as sent, serialized. */
  raw: Hex;
  /** Its priority fee, where it names one (EIP-1559); its gas price otherwise. */
  maxPriorityFeePerGas?: bigint;
}

export interface EvmChain {
  readonly chainId: number;
  /** The head's timestamp, Unix seconds. */
  readonly now: number;
  /** Addresses with code, lowercase. */
  readonly code: Set<string>;
  /** Every transaction the node received, in order. */
  readonly sent: Sent[];
  /** Every JSON-RPC method the node was asked, in order. */
  readonly methods: string[];
  /** Each Permit2 owner's nonces a sent proxy call spent, by the owner's lowercase address. */
  readonly spent: Map<string, bigint[]>;
  /** Whether a sent transaction's receipt is withheld: the node shows it unmined. */
  withhold: boolean;
  /** How many of the next sent transactions the node refuses with a JSON-RPC error, taking nothing. */
  refuse?: number | undefined;
  /**
   * How many of the next sends never reach the node: a gateway in front of it answers a page that is no JSON-RPC
   * answer, and the node takes nothing.
   */
  unreached?: number | undefined;
  /** How many of the next sends the node takes, while its answer is lost: a page that is no JSON-RPC answer comes back. */
  lost?: number | undefined;
  /**
   * How many of the last transactions sent the node holds unmined in its pool: its transaction count at `latest` leaves
   * them out, at `pending` counts them. None where undefined.
   */
  unmined?: number | undefined;
  /**
   * Whether the node takes a transaction only at the next nonce, as a node takes one key's transactions (every
   * transaction here is the gas key's): one whose nonce a transaction already took is refused `nonce too low`.
   */
  nonces?: boolean | undefined;
  /**
   * The transactions the node evicted from its pool unmined, by hash, as a node drops one whose fee cap the base fee
   * passed: it no longer holds them (no receipt, none by hash), and their nonce is the key's next again once the test
   * takes them out of `sent`. The same bytes sent again are held again.
   */
  evicted?: Set<string> | undefined;
  /**
   * Whether the endpoint answers a lookup by hash from a node that does not yet hold the unmined transactions another
   * of its nodes took (an endpoint that spreads calls over several nodes): while `withhold`, no transaction is found by
   * its hash, though the key's `pending` count includes it.
   */
  unindexed?: boolean | undefined;
  /** Awaited before the node answers each call, so that a test can order a call against another settle's. */
  hook?: ((method: string, params: unknown[]) => Promise<void>) | undefined;
  /**
   * Awaited after the node has acted on a call and before its answer leaves, as an answer that is slow to come back:
   * a transaction it took is already on the chain while the sender still waits.
   */
  answered?: ((method: string) => Promise<void>) | undefined;
  /**
   * The transactions the node holds unmined in its pool, by hash, while it mines every other: no receipt and no logs,
   * found by hash with no block, as a transaction is whose fee is too low for the blocks being built.
   */
  pooled?: Set<string> | undefined;
  /**
   * The transactions the node no longer finds by their hash, though they are mined (no receipt, none by hash), as a node
   * that does not keep an index of old transactions, or an endpoint whose node answering the lookup lacks it: the
   * blocks still hold them, and the key's count at each block counts them.
   */
  forgets?: Set<string> | undefined;
  /** The base fee of every block the node answers, in wei; 1 gwei where undefined. */
  baseFee?: bigint | undefined;
  /** The tip the node suggests (`eth_maxPriorityFeePerGas`), in wei; 0.5 gwei where undefined. */
  tip?: bigint | undefined;
  /**
   * The block the node names `finalized`, where its finalized mark trails the head; the head where undefined. The
   * transaction count at `finalized` is not affected.
   */
  finalized?: bigint | undefined;
  /** Members every receipt carries beside Ethereum's, as an OP Stack node's carry the L1 data fee (`l1Fee`). */
  receiptMore?: Record<string, Hex> | undefined;
  /** What a call or a sent transaction's input emits, by the profile of the form it is; undefined for no logs. */
  logsOf: (to: Hex, input: Hex) => EvmLog[] | undefined;
  /** A contract's own answer to an `eth_call`, where the form's profile names one; the defaults below where undefined. */
  answers?: ((to: Hex, input: Hex) => Hex | undefined) | undefined;
  /**
   * A contract's own answer to an `eth_call` at a block named by its hash (EIP-1898), which every node that holds the
   * block answers alike: the chain's own state there, whatever a node behind answers at `latest`. `answers` where
   * undefined, or where it answers undefined.
   */
  answersAtHash?: ((to: Hex, input: Hex, block: bigint) => Hex | undefined) | undefined;
  /**
   * The transactions, by hash, whose receipt the endpoint answers from a node on another fork: the receipt names a
   * block at the same number whose hash is not the chain's.
   */
  forked?: Set<string> | undefined;
  /**
   * The transactions, by hash, whose logs `eth_getLogs` answers from a node on another fork, where another transaction
   * emitted them: each log names that transaction (the map's value) and a block at the same number whose hash is not
   * the chain's. Receipts and lookups by hash are the chain's own, which holds no such transaction.
   */
  forkLogs?: Map<string, Hex> | undefined;
  /** Empty blocks mined above the transactions sent: every block the node holds is that many deeper below its head. */
  deeper?: bigint | undefined;
  /** The transactions, by hash, the endpoint's lookups by hash (transaction and receipt) do not find, mined or not. */
  unfound?: Set<string> | undefined;
  /**
   * The revert reason of an `eth_call` whose contract's code reverts, as a node answers it (JSON-RPC error 3 with the
   * reason's `Error(string)` data); undefined where it does not revert.
   */
  reverts?: ((to: Hex, input: Hex) => string | undefined) | undefined;
  /** What a simulated call emits (`eth_simulateV1`); `logsOf` where absent. */
  simulate?: ((to: Hex, input: Hex) => { ok: boolean; logs: EvmLog[] }) | undefined;
}

/** A call the contract's code reverts, with its reason. */
class Reverted extends Error {
  constructor(readonly reason: string) {
    super(`execution reverted: ${reason}`);
  }
}

function hex(v: bigint | number): Hex {
  return `0x${v.toString(16)}`;
}

function word(address: string): Hex {
  return `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;
}

/** A token's `Transfer` log. */
export function transferLog(token: string, from: string, to: string, value: bigint): EvmLog {
  return { address: token.toLowerCase() as Hex, topics: [TRANSFER_TOPIC, word(from), word(to)], data: encodeAbiParameters([{ type: "uint256" }], [value]) };
}

/**
 * The logs each x402 EVM settling call emits by its contract's code: EIP-3009's `transferWithAuthorization`, the use
 * of the authorization and the transfer it makes; the x402 Permit2 proxies' `settle`, the token's transfer of the
 * permit's amount (`exact`) or the amount settled (`upto`) to the witness's `to`.
 */
export function profileLogs(to: Hex, input: Hex): EvmLog[] | undefined {
  try {
    const d = decodeFunctionData({ abi: eip3009ABI, data: input });
    if (d.functionName === "transferWithAuthorization") {
      const [from, payee, value, , , nonce] = d.args as unknown as [Hex, Hex, bigint, bigint, bigint, Hex];
      return [
        { address: to.toLowerCase() as Hex, topics: [AUTHORIZATION_USED_TOPIC, word(from), nonce.toLowerCase() as Hex], data: "0x" },
        transferLog(to, from, payee, value),
      ];
    }
  } catch {
    // another contract's call
  }
  for (const abi of [x402ExactPermit2ProxyABI, x402UptoPermit2ProxyABI]) {
    try {
      const d = decodeFunctionData({ abi, data: input });
      if (d.functionName !== "settle") continue;
      const args = d.args as unknown as readonly unknown[];
      const permit = args[0] as { permitted: { token: Hex; amount: bigint } };
      const upto = args.length === 5;
      const amount = upto ? (args[1] as bigint) : permit.permitted.amount;
      const owner = (upto ? args[2] : args[1]) as Hex;
      const witness = (upto ? args[3] : args[2]) as { to: Hex };
      return [transferLog(permit.permitted.token, owner, witness.to, amount)];
    } catch {
      // another proxy's call
    }
  }
  return undefined;
}

/** The owner and nonce of the permit an x402 Permit2 proxy's `settle` spends, or undefined for another call. */
function permitOf(input: Hex): { owner: string; nonce: bigint } | undefined {
  for (const abi of [x402ExactPermit2ProxyABI, x402UptoPermit2ProxyABI]) {
    try {
      const d = decodeFunctionData({ abi, data: input });
      if (d.functionName !== "settle") continue;
      const args = d.args as unknown as readonly unknown[];
      const owner = (args.length === 5 ? args[2] : args[1]) as Hex;
      return { owner: owner.toLowerCase(), nonce: (args[0] as { nonce: bigint }).nonce };
    } catch {
      // another proxy's call
    }
  }
  return undefined;
}

/** `eth_call`'s answer to one call: a token's allowance and balance are ample, and every other call returns zeros. */
function callAnswer(to: string, input: string, own?: (to: Hex, input: Hex) => Hex | undefined): Hex {
  const answered = own?.(to.toLowerCase() as Hex, input.toLowerCase() as Hex);
  if (answered !== undefined) return answered;
  const selector = input.slice(0, 10).toLowerCase();
  if (selector === ALLOWANCE || selector === BALANCE_OF) return encodeAbiParameters([{ type: "uint256" }], [selector === ALLOWANCE ? MAX : 10n ** 24n]);
  if (to.toLowerCase() === MULTICALL3 && selector === TRY_AGGREGATE) {
    const d = decodeFunctionData({ abi: TRY_AGGREGATE_ABI, data: input as Hex });
    const calls = d.args[1] as readonly { target: Hex; callData: Hex }[];
    return encodeFunctionResult({
      abi: TRY_AGGREGATE_ABI,
      functionName: "tryAggregate",
      result: calls.map((c) => ({ success: true, returnData: callAnswer(c.target, c.callData, own) })),
    });
  }
  return `0x${"00".repeat(128)}`;
}

/** Multicall3's `tryAggregate`, through which x402's classes batch their reads. */
const TRY_AGGREGATE_ABI = [
  {
    type: "function",
    name: "tryAggregate",
    stateMutability: "payable",
    inputs: [
      { name: "requireSuccess", type: "bool" },
      { name: "calls", type: "tuple[]", components: [{ name: "target", type: "address" }, { name: "callData", type: "bytes" }] },
    ],
    outputs: [{ name: "returnData", type: "tuple[]", components: [{ name: "success", type: "bool" }, { name: "returnData", type: "bytes" }] }],
  },
] as const;

/** The node: a JSON-RPC stub over `chain`. */
export async function evmNode(chain: EvmChain): Promise<Stub> {
  const receipts = new Map<string, { status: 0 | 1; logs: EvmLog[]; sent: Sent; block: bigint }>();
  const unmined = (hash: string) => chain.evicted?.has(hash) === true || chain.pooled?.has(hash) === true;
  const mined = () => (chain.withhold ? [] : [...receipts.values()].filter((r) => r.status === 1 && !unmined(r.sent.hash)).flatMap((r) => r.logs));
  const head = () => 1000n + BigInt(chain.sent.length) + (chain.deeper ?? 0n);
  // Each block named by a hash of its number. The transactions mined in a block are those whose receipt names it.
  // Block hashes by number, and numbers by hash, computed once each.
  const hashes = new Map<bigint, Hex>();
  const numbers = new Map<string, bigint>();
  const hashOf = (n: bigint): Hex => {
    let h = hashes.get(n);
    if (h === undefined) {
      h = keccak256(word(hex(n)));
      hashes.set(n, h);
      numbers.set(h, n);
    }
    return h;
  };
  const numberOf = (hash: unknown): bigint | undefined => {
    const want = String(hash).toLowerCase();
    const known = numbers.get(want);
    if (known !== undefined) return known <= head() ? known : undefined;
    for (let n = head(); n >= 0n && n >= head() - 5000n; n--) if (hashOf(n) === want) return n;
    return undefined;
  };
  // Mined: neither evicted nor pooled, nor among the last `unmined` sent, nor withheld.
  const isMined = (r: { sent: Sent }) => !unmined(r.sent.hash) && !chain.withhold && chain.sent.indexOf(r.sent) < chain.sent.length - (chain.unmined ?? 0);
  const minedIn = (n: bigint) => [...receipts.values()].filter((r) => r.block === n && isMined(r));
  // The transactions `from` sent mined at or below block `n`; every sender's where `from` is undefined.
  const countAt = (n: bigint, from?: string) => BigInt([...receipts.values()].filter((r) => r.block <= n && isMined(r) && (from === undefined || r.sent.from === from.toLowerCase())).length);
  const block = (n: bigint, whole = false) => ({
    number: hex(n),
    hash: hashOf(n),
    parentHash: n === 0n ? `0x${"00".repeat(32)}` : hashOf(n - 1n),
    timestamp: hex(chain.now),
    baseFeePerGas: hex(chain.baseFee ?? 1_000_000_000n),
    gasLimit: hex(30_000_000n),
    gasUsed: "0x0",
    miner: `0x${"00".repeat(20)}`,
    extraData: "0x",
    logsBloom: `0x${"00".repeat(256)}`,
    transactions: whole ? minedIn(n).map((r) => ({ hash: r.sent.hash, from: r.sent.from, nonce: hex(r.sent.nonce) })) : minedIn(n).map((r) => r.sent.hash),
    uncles: [],
    difficulty: "0x0",
    nonce: "0x0000000000000000",
    size: "0x0",
    stateRoot: `0x${"00".repeat(32)}`,
    receiptsRoot: `0x${"00".repeat(32)}`,
    transactionsRoot: `0x${"00".repeat(32)}`,
    sha3Uncles: `0x${"00".repeat(32)}`,
    mixHash: `0x${"00".repeat(32)}`,
  });
  const logFields = (l: EvmLog, i: number, hash: Hex, n: bigint) => ({
    ...l,
    blockNumber: hex(n),
    blockHash: keccak256(word(hex(n))),
    transactionHash: hash,
    transactionIndex: "0x0",
    logIndex: hex(i),
    removed: false,
  });
  // The number of the block a by-hash block parameter (EIP-1898) names, among those up to the head; undefined for a
  // tag or number. A hash the node does not hold is refused, as a node refuses it.
  const byHash = (b: unknown): bigint | undefined => {
    if (typeof b !== "object" || b === null || typeof (b as { blockHash?: unknown }).blockHash !== "string") return undefined;
    const hash = String((b as { blockHash: string }).blockHash).toLowerCase();
    const n = numberOf(hash);
    if (n !== undefined) return n;
    throw new Error("header not found");
  };
  const answer = async (method: string, params: unknown[]): Promise<unknown> => {
    chain.methods.push(method);
    if (chain.hook !== undefined) await chain.hook(method, params);
    switch (method) {
      case "eth_chainId":
        return hex(chain.chainId);
      case "eth_blockNumber":
        return hex(head());
      case "eth_getBlockByNumber": {
        const tag = String(params[0]);
        if (tag.startsWith("0x")) return BigInt(tag) <= head() ? block(BigInt(tag), params[1] === true) : null;
        return block(tag === "finalized" && chain.finalized !== undefined ? chain.finalized : head(), params[1] === true);
      }
      case "eth_getBlockByHash": {
        const n = numberOf(params[0]);
        return n === undefined ? null : block(n, params[1] === true);
      }
      case "eth_maxPriorityFeePerGas":
        return hex(chain.tip ?? 500_000_000n);
      case "eth_gasPrice":
        return hex(EFFECTIVE_GAS_PRICE);
      case "eth_estimateGas":
        return hex(GAS_USED * 2n);
      case "eth_getTransactionCount": {
        // At a block, by its number or its hash (EIP-1898): every transaction the account sent mined at or below it.
        const from = String(params[0]);
        const at = typeof params[1] === "object" && params[1] !== null ? numberOf((params[1] as { blockHash?: string }).blockHash) : String(params[1]).startsWith("0x") ? BigInt(String(params[1])) : undefined;
        if (typeof params[1] === "object" || at !== undefined) {
          if (at === undefined) throw new Error("header not found");
          return hex(countAt(at, from));
        }
        // At `latest`, the transactions mined at or below the head, as the blocks hold them: a transaction withheld,
        // pooled or evicted is in no block.
        if (params[1] === "latest") return hex(countAt(head(), from));
        if (params[1] === "pending") return hex(chain.sent.filter((t) => t.from === from.toLowerCase()).length);
        return hex(chain.sent.length - (chain.unmined ?? 0));
      }
      case "eth_getCode":
        return chain.code.has(String(params[0]).toLowerCase()) ? CODE : "0x";
      case "eth_call": {
        const c = params[0] as { to: Hex; data?: Hex; input?: Hex };
        const input = (c.data ?? c.input ?? "0x").toLowerCase();
        // The single-use value's state, as the transactions mined so far leave it: EIP-3009's `authorizationState`
        // is true once the token emitted `AuthorizationUsed` for it; Permit2's `nonceBitmap` word has the bit of each
        // nonce a mined proxy call spent.
        if (input.startsWith(AUTHORIZATION_STATE_SELECTOR)) {
          const [from, nonce] = [`0x${input.slice(34, 74)}`, `0x${input.slice(74, 138)}`];
          const used = mined().some((l) => l.address === c.to.toLowerCase() && l.topics[0] === AUTHORIZATION_USED_TOPIC && l.topics[1] === word(from) && l.topics[2] === nonce);
          return encodeAbiParameters([{ type: "bool" }], [used]);
        }
        if (input.startsWith(NONCE_BITMAP_SELECTOR)) {
          const [owner, position] = [`0x${input.slice(34, 74)}`, BigInt(`0x${input.slice(74, 138)}`)];
          let bits = 0n;
          for (const n of chain.spent.get(owner) ?? []) if (n >> 8n === position) bits |= 1n << (n & 0xffn);
          return encodeAbiParameters([{ type: "uint256" }], [bits]);
        }
        const reason = chain.reverts?.(c.to.toLowerCase() as Hex, input as Hex);
        if (reason !== undefined) throw new Reverted(reason);
        const at = byHash(params[1]);
        const atHash = at === undefined ? undefined : chain.answersAtHash?.(c.to.toLowerCase() as Hex, input as Hex, at);
        if (atHash !== undefined) return atHash;
        return callAnswer(c.to, input, chain.answers);
      }
      case "eth_simulateV1": {
        const req = params[0] as { blockStateCalls: { calls: { to: Hex; data?: Hex; input?: Hex }[] }[] };
        const calls = req.blockStateCalls[0]!.calls.map((c) => {
          const input = c.data ?? c.input ?? "0x";
          const s = chain.simulate?.(c.to, input) ?? { ok: true, logs: chain.logsOf(c.to, input) ?? [] };
          return {
            status: s.ok ? "0x1" : "0x0",
            returnData: "0x",
            gasUsed: hex(GAS_USED),
            logs: s.logs.map((l, i) => logFields(l, i, `0x${"00".repeat(32)}`, head() + 1n)),
            ...(s.ok ? {} : { error: { code: 3, message: "execution reverted", data: "0x" } }),
          };
        });
        return [{ ...block(head() + 1n), calls }];
      }
      case "eth_sendRawTransaction": {
        const raw = params[0] as TransactionSerialized;
        if ((chain.refuse ?? 0) > 0) {
          chain.refuse = chain.refuse! - 1;
          throw new Error("the node refused the transaction");
        }
        const tx = parseTransaction(raw);
        if (chain.nonces === true && (tx.nonce ?? 0) < chain.sent.length) throw new Error("nonce too low");
        const from = (await recoverTransactionAddress({ serializedTransaction: raw })).toLowerCase() as Hex;
        const sent: Sent = {
          hash: keccak256(raw),
          from,
          to: (tx.to ?? "0x").toLowerCase() as Hex,
          input: (tx.data ?? "0x") as Hex,
          gas: tx.gas ?? 0n,
          maxFeePerGas: tx.maxFeePerGas ?? tx.gasPrice ?? 0n,
          nonce: BigInt(tx.nonce ?? 0),
          raw,
          maxPriorityFeePerGas: tx.maxPriorityFeePerGas ?? tx.gasPrice ?? 0n,
        };
        chain.sent.push(sent);
        // A transaction the node evicted and is sent again is held again.
        chain.evicted?.delete(sent.hash);
        const logs = chain.logsOf(sent.to, sent.input);
        const permit = logs === undefined ? undefined : permitOf(sent.input);
        if (permit !== undefined) chain.spent.set(permit.owner, [...(chain.spent.get(permit.owner) ?? []), permit.nonce]);
        receipts.set(sent.hash, { status: logs === undefined ? 0 : 1, logs: logs ?? [], sent, block: head() });
        return sent.hash;
      }
      case "eth_getTransactionReceipt": {
        if (chain.unfound?.has(String(params[0]).toLowerCase()) === true) return null;
        const r = unmined(String(params[0]).toLowerCase()) ? undefined : receipts.get(String(params[0]).toLowerCase());
        if (r === undefined || chain.withhold || chain.forgets?.has(r.sent.hash) === true) return null;
        return {
          transactionHash: r.sent.hash,
          transactionIndex: "0x0",
          blockHash: chain.forked?.has(r.sent.hash) === true ? keccak256(toHex(`fork:${r.block}`)) : keccak256(word(hex(r.block))),
          blockNumber: hex(r.block),
          from: r.sent.from,
          to: r.sent.to,
          cumulativeGasUsed: hex(GAS_USED),
          gasUsed: hex(GAS_USED),
          effectiveGasPrice: hex(EFFECTIVE_GAS_PRICE),
          contractAddress: null,
          logs: r.logs.map((l, i) => logFields(l, i, r.sent.hash, r.block)),
          logsBloom: `0x${"00".repeat(256)}`,
          status: hex(r.status),
          type: "0x2",
          ...chain.receiptMore,
        };
      }
      case "eth_getTransactionByHash": {
        if (chain.unfound?.has(String(params[0]).toLowerCase()) === true) return null;
        const r = chain.evicted?.has(String(params[0]).toLowerCase()) === true ? undefined : receipts.get(String(params[0]).toLowerCase());
        if (r === undefined || (chain.unindexed === true && chain.withhold) || chain.forgets?.has(r.sent.hash) === true) return null;
        return {
          hash: r.sent.hash,
          from: r.sent.from,
          to: r.sent.to,
          input: r.sent.input,
          gas: hex(r.sent.gas),
          maxFeePerGas: hex(r.sent.maxFeePerGas),
          maxPriorityFeePerGas: hex(r.sent.maxPriorityFeePerGas ?? 500_000_000n),
          nonce: hex(r.sent.nonce),
          value: "0x0",
          type: "0x2",
          chainId: hex(chain.chainId),
          blockNumber: chain.withhold || chain.pooled?.has(r.sent.hash) === true ? null : hex(r.block),
          blockHash: null,
          transactionIndex: null,
          v: "0x0",
          r: `0x${"00".repeat(32)}`,
          s: `0x${"00".repeat(32)}`,
          yParity: "0x0",
          accessList: [],
        };
      }
      case "eth_getLogs": {
        const f = params[0] as { address?: string; topics: (string | null)[]; fromBlock?: string; toBlock?: string };
        const out: unknown[] = [];
        if (chain.withhold) return out;
        const bound = (b: string | undefined, none: bigint) => (b === undefined || !b.startsWith("0x") ? none : BigInt(b));
        const [lo, hi] = [bound(f.fromBlock, 0n), bound(f.toBlock, head())];
        for (const r of receipts.values()) {
          if (r.block < lo || r.block > hi || unmined(r.sent.hash)) continue;
          r.logs.forEach((l, i) => {
            if (r.status !== 1) return;
            if (f.address !== undefined && f.address.toLowerCase() !== l.address) return;
            if (f.topics.some((t, k) => t !== null && t.toLowerCase() !== l.topics[k]?.toLowerCase())) return;
            const other = chain.forkLogs?.get(r.sent.hash);
            out.push(other === undefined ? logFields(l, i, r.sent.hash, r.block) : { ...logFields(l, i, other, r.block), blockHash: keccak256(toHex(`fork:${r.block}`)) });
          });
        }
        return out;
      }
      default:
        throw new Error(`the stub answers no ${method}`);
    }
  };
  const GATEWAY_PAGE = new RawBody("<html><body>502 Bad Gateway</body></html>");
  return stub(async (_path, body) => {
    const b = body as { id: number; method: string; params?: unknown[] };
    if (b.method === "eth_sendRawTransaction" && (chain.unreached ?? 0) > 0) {
      chain.unreached = chain.unreached! - 1;
      return GATEWAY_PAGE;
    }
    if (b.method === "eth_sendRawTransaction" && (chain.lost ?? 0) > 0) {
      chain.lost = chain.lost! - 1;
      await answer(b.method, b.params ?? []);
      await chain.answered?.(b.method);
      return GATEWAY_PAGE;
    }
    try {
      const result = await answer(b.method, b.params ?? []);
      await chain.answered?.(b.method);
      return { jsonrpc: "2.0", id: b.id, result };
    } catch (e) {
      if (e instanceof Reverted) {
        const data = encodeErrorResult({ abi: [{ type: "error", name: "Error", inputs: [{ name: "message", type: "string" }] }], errorName: "Error", args: [e.reason] });
        return { jsonrpc: "2.0", id: b.id, error: { code: 3, message: `execution reverted: ${e.reason}`, data } };
      }
      return { jsonrpc: "2.0", id: b.id, error: { code: -32601, message: e instanceof Error ? e.message : String(e) } };
    }
  });
}

/** A chain on Base Sepolia's id, at `now`, whose code is `contracts`, every call answered by the profiles' logs. */
export function chainOf(now: number, contracts: readonly string[]): EvmChain {
  return {
    chainId: 84532,
    now,
    code: new Set(contracts.map((c) => c.toLowerCase())),
    sent: [],
    methods: [],
    spent: new Map(),
    withhold: false,
    logsOf: profileLogs,
  };
}
