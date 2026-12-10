// The oracle of a Tempo charge paid by a configurable access key: stock `mppx` 0.22.10's Tempo charge client
// (mppx/client `tempo.charge`), on viem 2.58.10, in pull mode, paying the split-memo challenge the profile places
// (the payer-pays offer of test/eip155-tempo-mpp-split-oracle.ts, its `offer` and `placedByProfile`), with an account
// that is an access key of a parent account and whose key is a configurable account (TIP-1111): viem's
// `Account.fromConfig(config, { access: parent })` (viem 2.58.10 src/tempo/Account.ts:415-419, 611-612, toAccessKey
// :722-834). The parent, the sender, is the published Anvil development key #0. The delegate, the configurable
// account the parent's access key names, has the published Anvil development keys #1 and #2 as its owners, each of
// weight 1, threshold 2 (both must approve), version 0, and the salt 0x…111101, the salt viem's own test of a
// configurable access key names (viem 2.58.10 src/tempo/Account.accounts.test.ts:26). viem derives its address from
// that config (ox 0.14.67 src/tempo/AccountConfig.ts:426-452, getAddress).
//
// The owners are local accounts, so viem signs the transaction in one step with no stored operation and no approval
// round-trip: a stored operation is read only for a request that names a `hash` (viem 2.58.10 src/tempo/chainConfig.ts:
// 142-235), and a request that names an `owner` is coordinated through `account_*` methods (:289-295, 341-345); the
// stock client names neither. viem takes the delegate's config from the account, so it reads none from the chain
// (:319-338), and the owners approve locally (Account.ts:799-823, signConfigurable :848-918): each signs
// keccak256("tempo:configurable-account:signature" ‖ keccak256(0x04 ‖ sig_hash ‖ parent) ‖ delegate ‖ version), and
// viem wraps the approvals, in ascending order of their signers, in a keychain V2 envelope for the parent. The parent's
// grant of the access key is taken as registered on chain: the account carries no key authorization, so the
// transaction carries none.
//
// Nothing reaches a network: the client's transport answers the JSON-RPC calls the client makes (chain id, the latest
// block, the priority fee, the gas estimate) with fixed values, refuses `eth_fillTransaction` (-32601), so viem fills the
// transaction from those calls, its fallback path, Tempo's node serving that method (tempoxyz/tempo `tempo/v1.19.3`
// crates/node/tests/it/tempo_transaction/helpers.rs:1220-1225), and refuses any other method. The stock
// client signs no fee token for an access key, leaving the choice to the chain (mppx 0.22.10 src/tempo/client/
// Charge.ts:467-470), so it reads no fee-token preference. It signs the primary `transferWithMemo` and the split
// carrying H to pathUSD, with an expiring nonce and `validBefore` 25 seconds after the clock (:478-485, 552-560). The
// clock is fixed at the split oracle's `NOW` and every random byte at 0x11 while the client runs; its one draw is
// viem's random expiring `nonce` (6 bytes, chainConfig.ts:346-353), and the oracle refuses any other sequence of draws.
// ECDSA signing is deterministic (RFC 6979), so its output is reproducible.
import { Credential } from "mppx";
import { tempo } from "mppx/client";
import { createClient, custom, toHex, type Address, type Hex } from "viem";
import { tempoModerato } from "viem/chains";
import { Account, Transaction } from "viem/tempo";
import { DEV_KEY, H, NOW, offer, placedByProfile, type WireChallenge } from "./eip155-tempo-mpp-split-oracle.js";

/** Anvil's development keys #1 and #2 (their addresses 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 and 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC), published by Foundry: the delegate's owners. */
export const OWNER_KEYS = [
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
] as const;
/** The delegate's salt, 0x…111101 in 32 bytes, as viem's own test of a configurable access key names it. */
export const SALT = toHex(0x111101, { size: 32 });
/** The delegate's threshold: both owners, each of weight 1. */
export const THRESHOLD = 2;
const CHAIN_ID = tempoModerato.id;

/** What the oracle gives: the stock client's credential, the signed transaction it carries and what that transaction is. */
export interface KeychainConfigurable {
  /** The challenge the client paid, placed by the profile's rule 1 in the split oracle. */
  readonly placed: WireChallenge;
  /** The `Authorization` header value the client returned. */
  readonly authorization: string;
  /** Its credential, the base64url JSON after "Payment ". */
  readonly credential: { challenge: Record<string, unknown>; payload: Record<string, unknown>; source?: string };
  /** The signed transaction the credential carries, `payload.signature`: a 0x76 transaction. */
  readonly signed: Hex;
  /** The JSON-RPC methods the client called, in order. */
  readonly rpc: readonly string[];
  /** The length of each random draw the client made. */
  readonly draws: readonly number[];
  readonly facts: {
    readonly chainId: number;
    /** The sender: the parent account, development key #0's address. */
    readonly parent: Address;
    /** The configurable account the parent's access key names: the access key id. */
    readonly delegate: Address;
    readonly config: {
      readonly salt: Hex;
      readonly version: string;
      readonly threshold: number;
      readonly owners: readonly { owner: Address; weight: number }[];
    };
    /** The owners' addresses, development keys #2 and #1, in the config's ascending order. */
    readonly owners: readonly Address[];
    /** The owner approvals the signature carries, as viem 2.58.10's Tempo reader gives them. */
    readonly approvals: { readonly count: number; readonly forms: readonly string[] };
    /** The signature's form, as viem's reader gives it: a keychain V2 envelope around a configurable account signature. */
    readonly signature: { readonly type: string; readonly version: string; readonly userAddress: Address; readonly inner: string; readonly account: Address };
    readonly nonceKey: string;
    readonly nonce: string;
    readonly validBefore: string | null;
    readonly validAfter: string | null;
    readonly feeToken: string | null;
    readonly calls: readonly { to: string; data: string }[];
    readonly h: Hex;
  };
}

const decode = (b64url: string): unknown => JSON.parse(Buffer.from(b64url, "base64url").toString("utf8"));

/** Runs `f` with `Date.now()` at `NOW` and every random byte 0x11; returns its result and the length of each draw. */
async function fixed<T>(f: () => Promise<T>): Promise<{ value: T; draws: number[] }> {
  const now = Date.now;
  const random = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  const draws: number[] = [];
  Date.now = () => NOW * 1000;
  globalThis.crypto.getRandomValues = (<A extends ArrayBufferView | null>(a: A): A => {
    if (a !== null) {
      draws.push(a.byteLength);
      new Uint8Array(a.buffer, a.byteOffset, a.byteLength).fill(0x11);
    }
    return a;
  }) as typeof globalThis.crypto.getRandomValues;
  try {
    return { value: await f(), draws };
  } finally {
    Date.now = now;
    globalThis.crypto.getRandomValues = random;
  }
}

/** The JSON-RPC methods the charge client calls, each answered with a fixed value; any other is an error. */
function transport(calls: string[]) {
  const request = async ({ method }: { method: string; params?: unknown }): Promise<unknown> => {
    calls.push(method);
    switch (method) {
      case "eth_chainId":
        return `0x${CHAIN_ID.toString(16)}`;
      case "eth_getBlockByNumber":
        return { number: "0x10", baseFeePerGas: "0x4a817c800", timestamp: `0x${NOW.toString(16)}`, transactions: [] };
      case "eth_maxPriorityFeePerGas":
        return "0x0";
      case "eth_estimateGas":
        return "0x30000";
      // The JSON-RPC error for a method not served (-32601), which viem reads as the method unsupported and fills the
      // transaction from the calls above: viem's fallback path, Tempo's node serving the method.
      case "eth_fillTransaction":
        throw Object.assign(new Error("the method eth_fillTransaction does not exist"), { code: -32601 });
      default:
        throw new Error(`the oracle's transport answers no ${method}`);
    }
  };
  return createClient({ chain: tempoModerato, transport: custom({ request }) });
}

/** The access key account: the delegate, owners development keys #1 and #2, threshold 2, as an access key of development key #0. */
export function accessKey() {
  const owners = OWNER_KEYS.map((key) => Account.fromSecp256k1(key));
  return Account.fromConfig({ owners, salt: SALT, threshold: THRESHOLD }, { access: Account.fromSecp256k1(DEV_KEY) });
}

/** The stock client's credential for the split-memo challenge, payer pays, pull mode, signed by the configurable access key. */
export async function keychainConfigurableStock(): Promise<KeychainConfigurable> {
  const placed = placedByProfile(offer(false, ["pull"]));
  const account = accessKey();
  const delegate = account.delegate;
  if (delegate?.config === undefined) throw new Error("viem built no delegate config for the access key");
  const calls: string[] = [];
  const client = transport(calls);
  const method = tempo.charge({ account, getClient: () => client, mode: "pull" });
  const { value: header, draws } = await fixed(() =>
    method.createCredential({
      challenge: { ...placed, request: decode(placed.request) } as never,
      context: { mode: "pull" },
    } as never),
  );
  if (draws.join() !== "6") throw new Error(`the stock charge client drew ${draws.join() || "nothing"}, not 6 bytes (the expiring nonce)`);
  // The credential parses as mppx's own reader takes it.
  Credential.deserialize(String(header));
  const authorization = String(header);
  const credential = decode(authorization.replace(/^Payment /, "")) as KeychainConfigurable["credential"];
  const signed = credential.payload["signature"] as Hex;
  const t = Transaction.deserialize(signed as never) as unknown as {
    chainId: number;
    nonceKey: bigint;
    nonce: number;
    validBefore?: number;
    validAfter?: number;
    feeToken?: string;
    calls: { to: string; data: string }[];
    signature?: {
      type: string;
      version: string;
      userAddress: Address;
      inner: { type: string; account: Address; signatures: { type: string }[] };
    };
  };
  const signature = t.signature;
  if (signature?.type !== "keychain" || signature.inner.type !== "configurable")
    throw new Error(`viem reads the signature as ${signature?.type}/${signature?.inner?.type}, not keychain/configurable`);
  const config = delegate.config;
  return {
    placed,
    authorization,
    credential,
    signed,
    rpc: calls,
    draws,
    facts: {
      chainId: t.chainId,
      parent: account.address,
      delegate: delegate.address,
      config: {
        salt: config.salt as Hex,
        version: String(config.version),
        threshold: Number(config.threshold),
        owners: config.owners.map(({ owner, weight }) => ({ owner, weight: Number(weight) })),
      },
      owners: config.owners.map(({ owner }) => owner),
      approvals: { count: signature.inner.signatures.length, forms: signature.inner.signatures.map((s) => s.type) },
      signature: {
        type: signature.type,
        version: signature.version,
        userAddress: signature.userAddress,
        inner: signature.inner.type,
        account: signature.inner.account,
      },
      nonceKey: String(t.nonceKey),
      nonce: String(t.nonce),
      validBefore: t.validBefore === undefined ? null : String(t.validBefore),
      validAfter: t.validAfter === undefined ? null : String(t.validAfter),
      feeToken: t.feeToken ?? null,
      calls: t.calls.map((c) => ({ to: c.to, data: c.data })),
      h: H,
    },
  };
}
