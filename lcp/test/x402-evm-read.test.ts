// The x402 eip155 reads' own behaviour, one test per rule of how each finds the act, reads its lapse and compares the
// payment presented, on a constructed endpoint (evm-chain.ts). Signatures, calls and topics come from viem 2.57.4, an outside
// encoder: `signTypedData`, `encodeFunctionData` and `encodeEventTopics` over the EIP-3009 functions and events as
// FiatTokenV2_2 publishes them (circlefin/stablecoin-evm, contracts/v2/EIP3009.sol), EIP-5267's `eip712Domain()` answer
// by `encodeFunctionResult`, a domain separator by `domainSeparator`, and an ERC-1271 account's check by `recoverAddress`.
import {
  decodeFunctionData,
  domainSeparator,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  encodeFunctionResult,
  hashTypedData,
  parseAbi,
  recoverAddress,
  type Hex as ViemHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { authCaptureEip3009, exactEip3009, exactErc7710, exactPermit2 } from "../src/x402.js";
import { x402ExactPermit2ProxyABI } from "@x402/evm";
import { ESCROW, EXACT_PERMIT2_PROXY, PAYMENT_AUTHORIZED_TOPIC, ReaderError, type EvmStatus, type Hex } from "../src/evm.js";
import { SYSTEM_TRANSFER_EMITTER } from "../src/internal/evm-x402.js";
import { abiStringOf, readerOf, wordOf, type Chain, type ChainTx } from "./evm-chain.js";
import { agreedBy } from "./evm-agreed.js";
import { atIssue, issuedAt } from "./evm-blocks.js";

const EIP3009_ABI = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
]);

/** EIP-3009's `TransferWithAuthorization` type (circlefin/stablecoin-evm, contracts/v2/EIP3009.sol). */
const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;
/** EIP-5267's `eip712Domain()` and ERC-1271's `isValidSignature`, as the two standards define them. */
const EIP5267_ABI = parseAbi([
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
]);
const ERC1271_ABI = parseAbi(["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)"]);

// Hardhat's first and second development keys: published test keys that hold nothing.
const PAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const OTHER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const payer = privateKeyToAccount(PAYER_KEY);
const other = privateKeyToAccount(OTHER_KEY);

// BNB Smart Chain: a network the block walk does not cover (the profile eip155-block-walk, rule 4), so that the read's
// search is its log listing, the subject of these tests; the walk's own are evm-block-walk-proves-absence.test.ts.
const NETWORK = "eip155:56" as const;
const CHAIN_ID = 56;
const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const OTHER_TOKEN = "0x00000000000000000000000000000000000c0de1" as Hex;
const PAYEE = "0x209693bc6afc0c5328ba36faf03c514ef312287c" as Hex;
const H = `0x${"ba".repeat(32)}` as Hex;
const VALUE = 10_000n;
const VALID_BEFORE = 1_790_000_060n;
const BASE = 1_000n;
const T1 = `0x${"11".repeat(32)}` as Hex;

const ref = {
  network: NETWORK,
  payee: PAYEE,
  h: H,
  asset: ASSET,
  payer: payer.address.toLowerCase() as Hex,
  validBefore: VALID_BEFORE.toString(),
  presented: { token: ASSET, from: payer.address.toLowerCase(), to: PAYEE, value: VALUE.toString(), nonce: H },
};

/** The authorization's message, signed in the domain of `contract` under `name` and `version`. */
async function signed(signer: typeof payer, contract: Hex, name: string, version: string, chainId = CHAIN_ID) {
  const message = { from: payer.address, to: PAYEE, value: VALUE, validAfter: 0n, validBefore: VALID_BEFORE, nonce: H };
  const signature = await signer.signTypedData({
    domain: { name, version, chainId, verifyingContract: contract },
    types: TYPES,
    primaryType: "TransferWithAuthorization",
    message,
  });
  return { message, signature };
}

/** `transferWithAuthorization` in its `v, r, s` form, as viem encodes it. */
function vrsCall(m: Awaited<ReturnType<typeof signed>>): ViemHex {
  const sig = m.signature.slice(2);
  const r = `0x${sig.slice(0, 64)}` as ViemHex;
  const s = `0x${sig.slice(64, 128)}` as ViemHex;
  const v = Number.parseInt(sig.slice(128, 130), 16);
  const { from, to, value, validAfter, validBefore, nonce } = m.message;
  return encodeFunctionData({
    abi: EIP3009_ABI,
    functionName: "transferWithAuthorization",
    args: [from, to, value, validAfter, validBefore, nonce, v, r, s],
  });
}

/** The two logs a use emits on `contract`: `AuthorizationUsed(from, H)` and `Transfer(from, payee, value)`, `from` the payer's. */
function useLogs(contract: Hex, from: Hex = payer.address) {
  const used = encodeEventTopics({ abi: EIP3009_ABI, eventName: "AuthorizationUsed", args: { authorizer: from, nonce: H } });
  const transfer = encodeEventTopics({ abi: EIP3009_ABI, eventName: "Transfer", args: { from, to: PAYEE } });
  return [
    { address: contract, topics: used as Hex[], data: "0x" as Hex },
    { address: contract, topics: transfer as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [VALUE]) as Hex },
  ];
}

/** `AuthorizationUsed(address,bytes32)` and `AuthorizationCanceled(address,bytes32)`: the logs of a token's use of a nonce. */
const NONCE_TAKEN = ["AuthorizationUsed", "AuthorizationCanceled"].map((e) => encodeEventTopics({ abi: EIP3009_ABI, eventName: e as "AuthorizationUsed" })[0]!.toLowerCase());

/**
 * A ledger: the heads at BASE+40/45/50, and each block's time before `validBefore`, or past it where `lapsed`, so that
 * only a hold keeps a lapsed authorization from `failed`. A token's `authorizationState(authorizer, nonce)` reads used in
 * the state after the block of a transaction that succeeded and logs that token's use or cancellation of that nonce by
 * that authorizer, as the token sets it, and unused before; so the payer's nonce is unconsumed on the asset where no
 * transaction of the ledger uses it there.
 */
function chainWith(txs: ChainTx[], call?: Chain["call"], lapsed = false): Chain {
  return {
    network: NETWORK,
    heads: { finalized: BASE + 40n, safe: BASE + 45n, latest: BASE + 50n },
    time: (b) => (lapsed ? VALID_BEFORE : 1_700_000_000n) + b,
    txs,
    call: async (to, data, block) => {
      if (data.startsWith("0xe94a0102")) {
        const authorizer = `0x${data.slice(10, 74)}`.toLowerCase();
        const nonce = `0x${data.slice(74, 138)}`.toLowerCase();
        const taken = (l: ChainTx["logs"][number]): boolean =>
          l.address.toLowerCase() === to.toLowerCase() && NONCE_TAKEN.includes(l.topics[0]!.toLowerCase()) && l.topics[1]?.toLowerCase() === authorizer && l.topics[2]?.toLowerCase() === nonce;
        return wordOf(txs.some((t) => t.status === 1 && t.block <= block && t.logs.some(taken)) ? 1n : 0n);
      }
      if (call !== undefined) return call(to, data, block);
      throw new Error("execution reverted");
    },
  };
}

/** `name()` and `version()` of the other contract, as a token that publishes them answers. */
const namedOther = (name: string, version: string): Chain["call"] => async (_to, data) => {
  if (data === "0x06fdde03") return abiStringOf(name);
  if (data === "0x54fd4d50") return abiStringOf(version);
  throw new Error("execution reverted");
};

const query = { act: "payment", finality: "finalized" } as const;

/** An EIP-712 domain of the other contract, the members viem's `signTypedData` takes. */
const otherDomain = { name: "Other", version: "1", chainId: CHAIN_ID, verifyingContract: OTHER_TOKEN } as const;
/** A domain `salt`, as some deployed tokens sign under one: a constructed word. */
const SALT = `0x${"5a".repeat(32)}` as Hex;
/** A contract account of the payer's, whose owner is the other key. */
const SMART = "0x0000000000000000000000000000000000005a5a" as Hex;

/** The authorization from `from`, signed by `signer` in `domain`. */
async function signedIn(signer: typeof payer, from: string, domain: Parameters<typeof hashTypedData>[0]["domain"]) {
  const message = { from: from as ViemHex, to: PAYEE, value: VALUE, validAfter: 0n, validBefore: VALID_BEFORE, nonce: H };
  return { message, signature: await signer.signTypedData({ domain: domain!, types: TYPES, primaryType: "TransferWithAuthorization", message }) };
}

/** The other contract's answers where it states its domain by EIP-5267, and, for a four-member domain, its name and version. */
function stating(domain: { name: string; version: string; chainId: number; verifyingContract: Hex; salt?: Hex }): Chain["call"] {
  const fields = domain.salt === undefined ? "0x0f" : "0x1f";
  const answer = encodeFunctionResult({
    abi: EIP5267_ABI,
    functionName: "eip712Domain",
    result: [fields, domain.name, domain.version, BigInt(domain.chainId), domain.verifyingContract, domain.salt ?? `0x${"00".repeat(32)}`, []],
  }) as Hex;
  return async (to, data, block) => (data === "0x84b0196e" ? answer : namedOther(domain.name, domain.version)!(to, data, block));
}

/** The other contract's answers where it publishes `DOMAIN_SEPARATOR()`, its four-member domain's, as FiatTokenV2_2 does. */
function publishing(name: string, version: string): Chain["call"] {
  const separator = domainSeparator({ domain: { name, version, chainId: CHAIN_ID, verifyingContract: OTHER_TOKEN } }) as Hex;
  return async (to, data, block) => (data === "0x3644e515" ? separator : namedOther(name, version)!(to, data, block));
}

/** The contract account's ERC-1271 `isValidSignature(hash, signature)`: the magic value where its owner signed `hash`. */
async function smartAccount(data: Hex): Promise<Hex> {
  const { functionName, args } = decodeFunctionData({ abi: ERC1271_ABI, data });
  if (functionName !== "isValidSignature") throw new Error("execution reverted");
  const signer = await recoverAddress({ hash: args[0], signature: args[1] });
  return (signer === other.address ? "0x1626ba7e" + "00".repeat(28) : `0x${"ff".repeat(32)}`) as Hex;
}


describe("x402/exact/eip155/eip3009: a use on another contract than the asset", () => {
  it("counts where the payer's signature verifies in that contract's own domain", async () => {
    const m = await signed(payer, OTHER_TOKEN, "Other", "1");
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
    const a = await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chainWith([tx], namedOther("Other", "1"))), query);
    // The payer's act carrying H that names the payee's account: settled, its token not the one presented.
    expect(a).toMatchObject({ state: "settled", transaction: T1, presented: "no" });
  });

  // The cases below read the authorization lapsed, so that a use the read wrongly took for nothing would let it answer
  // as a search with nothing to hold it, `absence-unproven`, for a payment that landed on another token. A use the read
  // cannot verify is named,
  // and the search reads on past it to the block after the final head, its position carrying the use (read-status rule
  // 19).
  it("names it and reads on past it, never failed, where the payer signed under a domain with a salt that the contract does not state", async () => {
    const m = await signedIn(payer, payer.address, { ...otherDomain, salt: SALT });
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
    const a = await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chainWith([tx], namedOther("Other", "1"), true)), query);
    expect(a).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { block: BASE + 41n, undecoded: [T1] }, undecoded: [T1], foreign: [] });
  });

  it("counts where the contract states that domain by EIP-5267's eip712Domain()", async () => {
    const m = await signedIn(payer, payer.address, { ...otherDomain, salt: SALT });
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
    const a = await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chainWith([tx], stating({ ...otherDomain, salt: SALT }), true)), query);
    expect(a).toMatchObject({ state: "settled", transaction: T1, presented: "no" });
  });

  it("counts where the payer is a contract account whose ERC-1271 check accepts the signature", async () => {
    // The account accepts its owner's ECDSA signature over the digest it is asked about; the owner is another key.
    const m = await signedIn(other, SMART, otherDomain);
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN, SMART), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
    const call: Chain["call"] = async (to, data, block) => (to.toLowerCase() === SMART ? smartAccount(data) : namedOther("Other", "1")!(to, data, block));
    const smartRef = { ...ref, payer: SMART, presented: { ...ref.presented, from: SMART } };
    const a = await exactEip3009.status(issuedAt(smartRef as never, BASE), readerOf(chainWith([tx], call, true)), query);
    expect(a).toMatchObject({ state: "settled", transaction: T1, signer: SMART, presented: "no" });
  });

  it("names it and reads on past it where the signature verifies only in another domain, as the asset's, and the contract states none", async () => {
    const m = await signed(payer, ASSET, "USDC", "2");
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
    const a = await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chainWith([tx], namedOther("USDC", "2"), true)), query);
    expect(a).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { block: BASE + 41n, undecoded: [T1] }, undecoded: [T1], foreign: [] });
  });

  it("counts for nothing where the contract publishes its separator, the signature verifies only in the asset's domain, and the payer has no code", async () => {
    const m = await signed(payer, ASSET, "USDC", "2");
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
    const a = await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chainWith([tx], publishing("USDC", "2"), true)), query);
    // The use counts for nothing, so nothing holds the search: read whole, the value unused and lapsed. The search is a
    // listing of logs, which proves no absence (read-status rule 25): `absence-unproven`, never `instrument-unused`.
    expect(a).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { block: BASE + 41n }, foreign: [] });
  });

  it("counts for nothing where the contract's domain is known and another key signed it", async () => {
    const m = await signed(other, OTHER_TOKEN, "Other", "1");
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
    expect(await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chainWith([tx], publishing("Other", "1"), true)), query)).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      search: { block: BASE + 41n },
      foreign: [],
    });
    // Where the contract states nothing of its domain, the read cannot show it is not the payer's: it names it.
    expect(await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chainWith([tx], namedOther("Other", "1"), true)), query)).toMatchObject({
      state: "pending",
      reason: "search-incomplete",
      undecoded: [T1],
    });
  });

  it("names it and reads on past it where its signature is not 65 bytes, as a contract account's is", async () => {
    const { from, to, value, validAfter, validBefore, nonce } = (await signed(payer, OTHER_TOKEN, "Other", "1")).message;
    const input = encodeFunctionData({
      abi: EIP3009_ABI,
      functionName: "transferWithAuthorization",
      args: [from, to, value, validAfter, validBefore, nonce, `0x${"01".repeat(97)}`],
    });
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: input as Hex };
    const a = await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chainWith([tx], namedOther("Other", "1"), true)), query);
    expect(a).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { block: BASE + 41n, undecoded: [T1] }, undecoded: [T1], foreign: [] });
  });

  it("names it and reads on past it where the contract answers no name()", async () => {
    const m = await signed(payer, OTHER_TOKEN, "Other", "1");
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
    const a = await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chainWith([tx], undefined, true)), query);
    expect(a).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { block: BASE + 41n, undecoded: [T1] }, undecoded: [T1], foreign: [] });
  });

  it("names it where the transaction's input holds no call that consumed it", async () => {
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: "0x" };
    const a = await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chainWith([tx], namedOther("Other", "1"), true)), query);
    expect(a).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: [T1] });
  });
});

describe("x402/exact/eip155/erc7710: the transaction a report names, read with no single-use value", () => {
  const delegator = payer.address.toLowerCase() as Hex;
  const ref7710 = { network: NETWORK, payee: PAYEE, h: H, payer: delegator, asset: ASSET, transaction: T1, position: atIssue(BASE), ...agreedBy(BASE + 5n) };
  const transfer = (to: Hex) => useLogs(ASSET).slice(1).map((l) => ({ ...l, topics: [l.topics[0]!, l.topics[1]!, `0x${"00".repeat(12)}${to.slice(2)}` as Hex] }));
  const ledger = (tx: ChainTx): Chain => ({ ...chainWith([tx]), heads: { finalized: BASE + 40n, safe: BASE + 40n, latest: BASE + 50n } });
  const read = (tx: ChainTx, q: object = { act: "payment", finality: "finalized" }) =>
    exactErc7710.status!(ref7710 as never, readerOf(ledger(tx)), q as never);

  it("is settled where it holds a Transfer from the delegator to the payee's account", async () => {
    expect(await read({ hash: T1, block: BASE + 10n, status: 1, logs: transfer(PAYEE) })).toMatchObject({ state: "settled", transaction: T1 });
  });

  it("is pending search-incomplete where it reverted, its redemption's transfer to the payee's account, never instrument-live", async () => {
    // The ERC-20 transfer the delegation's execution carries, as viem encodes it inside the redemption's calldata.
    const execution = encodeFunctionData({ abi: parseAbi(["function transfer(address to, uint256 value)"]), functionName: "transfer", args: [PAYEE, VALUE] });
    const input = `0xcafe0000${execution.slice(2)}` as Hex;
    expect(await read({ hash: T1, block: BASE + 10n, status: 0, logs: [], input })).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, foreign: [] });
  });

  it("is pending not-found where it holds no transfer to the payee's account", async () => {
    expect(await read({ hash: T1, block: BASE + 10n, status: 1, logs: transfer("0x00000000000000000000000000000000000e15e1" as Hex) })).toEqual({
      state: "pending",
      reason: "not-found",
      rangeLeft: false,
      foreign: [],
    });
  });

  it("is pending not-found where the caller gave it as another act", async () => {
    const q = { act: "payment", finality: "finalized", others: [{ transaction: T1 }] };
    expect(await read({ hash: T1, block: BASE + 10n, status: 1, logs: transfer(PAYEE) }, q)).toEqual({ state: "pending", reason: "not-found", rangeLeft: false, foreign: [] });
  });

  it("is pending not-found where the caller gave another act by a reference that names it", async () => {
    // The agreement's reference, which names the transaction its settler reported: that transaction is the agreement's.
    const q = { act: "payment", finality: "finalized", others: [{ ref: { ...ref7710, transaction: T1 } }] };
    expect(await read({ hash: T1, block: BASE + 10n, status: 1, logs: transfer(PAYEE) }, q)).toEqual({ state: "pending", reason: "not-found", rangeLeft: false, foreign: [] });
  });

  it("reads no transaction where the reference names none: search-incomplete with no range left, with a position at issue and with none", async () => {
    // The read makes no search and has no transaction to look up, so no call moves it on (read-status rules 13 and 19):
    // a caller that read it again at once would read nothing again.
    const { transaction: _named, ...unnamed } = ref7710;
    const { position: _position, ...bare } = unnamed;
    for (const asked of [unnamed, bare]) {
      const r = readerOf(ledger({ hash: T1, block: BASE + 10n, status: 1, logs: transfer(PAYEE) }));
      expect(await exactErc7710.status!(asked as never, r, { act: "payment", finality: "finalized" } as never)).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, foreign: [] });
      expect(r.asked.filter((x) => x.startsWith("receipt") || x.startsWith("transaction") || x.startsWith("logs"))).toEqual([]);
    }
  });
});

describe("x402/exact/eip155/erc7710 on Arc: the asset contract's own Transfer, never the system log", () => {
  // Arc's documentation, *USDC system events* (read on 2026-11-16): a USDC transfer emits the system emitter's
  // `Transfer`, in 18 decimals and first, beside the USDC contract's own in 6; a plain native send emits it alone.
  const ARC = "eip155:5042002" as const;
  const USDC = "0x3600000000000000000000000000000000000000" as Hex;
  const delegator = payer.address.toLowerCase() as Hex;
  const topics = encodeEventTopics({ abi: EIP3009_ABI, eventName: "Transfer", args: { from: payer.address, to: PAYEE } }) as Hex[];
  const amount = (n: bigint) => encodeAbiParameters([{ type: "uint256" }], [n]) as Hex;
  const system = { address: SYSTEM_TRANSFER_EMITTER, topics, data: amount(VALUE * 10n ** 12n) };
  const own = { address: USDC, topics, data: amount(VALUE) };
  const read = (logs: ChainTx["logs"]) =>
    exactErc7710.status!(
      issuedAt({ network: ARC, payee: PAYEE, h: H, payer: delegator, asset: USDC, transaction: T1, ...agreedBy(BASE + 5n) } as never, BASE),
      readerOf({ ...chainWith([{ hash: T1, block: BASE + 10n, status: 1, logs }]), network: ARC }),
      query as never,
    );

  it("records the USDC contract's own Transfer alone as what moved, and takes a native send's system log as no transfer", async () => {
    expect(await read([system, own])).toEqual({
      state: "settled",
      transaction: T1,
      finality: "finalized",
      position: BASE + 10n,
      signer: delegator,
      // The reference holds no leaf delegation as presented, so no member is shown.
      presented: "unshown",
      foreign: [],
      moved: [{ asset: USDC, amount: VALUE.toString(), to: PAYEE, transaction: T1, place: 1 }],
    });
    expect(await read([system])).toEqual({ state: "pending", reason: "not-found", rangeLeft: false, foreign: [] });
  });
});

describe("x402/auth-capture/eip155/eip3009: the escrow's event counts through the deployment's collector alone", () => {
  // The escrow's `PaymentAuthorized(bytes32 indexed paymentInfoHash, PaymentInfo, uint256 amount, address tokenCollector)`
  // (base/commerce-payments `AuthCaptureEscrow.sol`), its data encoded by viem: `PaymentInfo`'s twelve words, the
  // amount and the collector. The payment hash is a constructed word: the read compares it, never recomputes it.
  const d = ESCROW["v1.1"];
  const delegator = payer.address.toLowerCase() as Hex;
  const id = `0x${"1d".repeat(32)}` as Hex;
  const INFO = ["address", "address", "address", "address", "uint120", "uint48", "uint48", "uint48", "uint16", "uint16", "address", "uint256"];
  const authorized = (collector: string, salt: Hex = H) => ({
    address: d.escrow.toLowerCase() as Hex,
    topics: [PAYMENT_AUTHORIZED_TOPIC as Hex, id],
    data: encodeAbiParameters(
      [...INFO, "uint256", "address"].map((type) => ({ type })),
      [PAYEE, delegator, PAYEE, ASSET, VALUE, 1_790_000_000, 1_790_000_001, 1_790_000_002, 0, 0, `0x${"00".repeat(20)}`, BigInt(salt), VALUE, collector],
    ) as Hex,
  });
  const refAc = {
    network: NETWORK, payee: PAYEE, h: H, scheme: "eip3009", asset: ASSET, payer: delegator, escrow: d.escrow.toLowerCase(),
    event: PAYMENT_AUTHORIZED_TOPIC, paymentId: id, signatureNonce: `0x${"2e".repeat(32)}`, salt: H, expiry: "1790000000",
  };
  const read = (collector: string) =>
    authCaptureEip3009.status!(issuedAt(refAc as never, BASE), readerOf(chainWith([{ hash: T1, block: BASE + 10n, status: 1, logs: [authorized(collector)] }])), query as never);

  it("settles on the deployment's EIP-3009 collector, and names one through another collector as an act of another kind", async () => {
    expect(await read(d.eip3009Collector)).toMatchObject({ state: "settled", transaction: T1, presented: "yes" });
    expect(await read(d.permit2Collector)).toMatchObject({ state: "pending", foreign: [{ transaction: T1, reason: "other-kind" }] });
  });

  it("fetches no receipt for an escrow event of another payment: the search keeps only the entries whose salt is the reference's", async () => {
    // Every user's payments emit the escrow's events; a search reads them by topic, and tests each entry's salt
    // (PaymentInfo word 11) before it reads that transaction.
    const T2 = `0x${"22".repeat(32)}` as Hex;
    const others = Array.from({ length: 5 }, (_, i): ChainTx => ({
      hash: `0x${(0x30 + i).toString(16).repeat(32)}` as Hex,
      block: BASE + 1n + BigInt(i),
      status: 1,
      logs: [authorized(d.eip3009Collector, `0x${"77".repeat(31)}${(0x10 + i).toString(16)}` as Hex)],
    }));
    const undecodable: ChainTx = { hash: T2, block: BASE + 20n, status: 1, logs: [{ ...authorized(d.eip3009Collector), data: "0x" }] };
    const r = readerOf(chainWith([...others, { hash: T1, block: BASE + 10n, status: 1, logs: [authorized(d.eip3009Collector)] }, undecodable]));
    const a = await authCaptureEip3009.status!(issuedAt(refAc as never, BASE), r, query as never);
    // The event whose data the read cannot decode is kept, its receipt read: an item the read cannot decode, which
    // decides nothing beside the act found.
    expect(a).toMatchObject({ state: "settled", transaction: T1 });
    expect(r.asked.filter((x) => x.startsWith("receipt"))).toEqual([`receipt ${T1}`, `receipt ${T2}`]);
  });
});

describe("x402/exact/eip155/eip3009: the search's pages", () => {
  // The payer's use on the asset at block 20,000, searched from block 1: pages of 10,000 blocks, halved where the
  // endpoint refuses a range, as a public endpoint does above 10,000 blocks.
  const deep = async (maxRange: bigint, lowest?: bigint) => {
    const m = await signed(payer, ASSET, "USDC", "2");
    const tx: ChainTx = { hash: T1, block: 20_000n, status: 1, logs: useLogs(ASSET), to: ASSET, input: vrsCall(m) as Hex };
    const r = readerOf({ ...chainWith([tx]), heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n }, maxRange, ...(lowest === undefined ? {} : { lowest }) });
    return { answer: await exactEip3009.status(issuedAt(ref as never, 0n), r, { act: "payment", finality: "finalized" } as never), asked: r.asked.filter((a) => a.startsWith("logs")) };
  };

  it("halves a page the endpoint refuses until it takes one, and finds the act beyond it", async () => {
    const { answer, asked } = await deep(3_000n);
    expect(answer).toMatchObject({ state: "settled", transaction: T1, position: 20_000n });
    expect(asked.slice(0, 3)).toEqual(["logs * 1-10000", "logs * 1-5000", "logs * 1-2500"]);
  });

  it("keeps each page as it is read: an endpoint that serves one page a call still moves the search on", async () => {
    // The search answered `unreadable` where a later page failed, so a caller resuming read the same pages again, and an
    // endpoint that serves fewer pages than the search needs never reached the act.
    const m = await signed(payer, ASSET, "USDC", "2");
    const tx: ChainTx = { hash: T1, block: 20_000n, status: 1, logs: useLogs(ASSET), to: ASSET, input: vrsCall(m) as Hex };
    const chain: Chain = { ...chainWith([tx]), heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n } };
    const onePage = () => {
      const r = readerOf(chain);
      const logs = r.logs!;
      let first: bigint | undefined;
      r.logs = async (f) => {
        first ??= f.fromBlock;
        if (f.fromBlock !== first) throw new ReaderError("transport", "rate limited");
        return logs(f);
      };
      return r;
    };
    const query = { act: "payment", finality: "finalized" } as const;
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), onePage(), query as never)).toMatchObject({ state: "pending", search: { block: 10_001n } });
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), onePage(), { ...query, search: { block: 10_001n } } as never)).toMatchObject({
      state: "settled",
      transaction: T1,
      position: 20_000n,
    });
  });

  it("reads a range refused at one block as unreadable transport, never as absence", async () => {
    expect((await deep(0n)).answer).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  it("reads a range below the endpoint's lowest block as a history gap", async () => {
    expect((await deep(10_000n, 5_000n)).answer).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("keeps the pages read where the endpoint fails a receipt the search met: the search is held at its block", async () => {
    // The search answered `unreadable` where the receipt of a transaction it met failed, so the pages it had read were
    // discarded, and an endpoint that fails some calls, as a rate limit does, never let the search move on.
    const m = await signed(payer, ASSET, "USDC", "2");
    const tx: ChainTx = { hash: T1, block: 15_000n, status: 1, logs: useLogs(ASSET), to: ASSET, input: vrsCall(m) as Hex };
    const chain: Chain = {
      ...chainWith([tx]),
      heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n },
      call: async (_to, data, block) => wordOf(data.startsWith("0xe94a0102") && block >= 15_000n ? 1n : 0n),
    };
    const failing = readerOf(chain);
    failing.receipt = async () => {
      throw new ReaderError("transport", "rate limited");
    };
    const query = { act: "payment", finality: "finalized" } as const;
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), failing, query as never)).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 15_000n }, foreign: [] });
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), readerOf(chain), { ...query, search: { block: 15_000n } } as never)).toMatchObject({
      state: "settled",
      transaction: T1,
      position: 15_000n,
    });
  });
});

describe("x402/exact/eip155/eip3009: whatever ends a search keeps what it read, and a read that ends it where the call began is unreadable by its reason", () => {
  // The payer's use on the asset at block `at`; the heads at 25,000, so the search from block 1 reads three pages. The
  // endpoint answers every page from block 10,001 up out of the reader's form, a list holding something that is no log.
  const ledger = async (at: bigint): Promise<Chain> => {
    const m = await signed(payer, ASSET, "USDC", "2");
    const tx: ChainTx = { hash: T1, block: at, status: 1, logs: useLogs(ASSET), to: ASSET, input: vrsCall(m) as Hex };
    return {
      ...chainWith([tx]),
      heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n },
      call: async (_to, data, block) => wordOf(data.startsWith("0xe94a0102") && block >= at ? 1n : 0n),
    };
  };
  const outOfForm = (chain: Chain) => {
    const r = readerOf(chain);
    const logs = r.logs!;
    r.logs = async (f) => (f.fromBlock > 10_000n ? ([{ unexpected: true }] as never) : logs(f));
    return r;
  };
  const query = { act: "payment", finality: "finalized" } as const;

  it("answers the act a page found, where a later page is out of the reader's form", async () => {
    // The search answered `unreadable`, `unparseable`, hiding the act its first page had found.
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), outOfForm(await ledger(5_000n)), query as never)).toMatchObject({
      state: "settled",
      transaction: T1,
      position: 5_000n,
    });
  });

  it("holds the search at a page out of the reader's form after a page was read, from which the next call reads it again", async () => {
    // The search answered `unreadable`, `unparseable`, discarding the page it had read.
    const chain = await ledger(20_000n);
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), outOfForm(chain), query as never)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: true,
      search: { block: 10_001n },
      foreign: [],
    });
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), readerOf(chain), { ...query, search: { block: 10_001n } } as never)).toMatchObject({
      state: "settled",
      transaction: T1,
    });
    // A page out of form at the block the call began from ends the search there: unparseable.
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), outOfForm(chain), { ...query, search: { block: 10_001n } } as never)).toEqual({
      state: "unreadable",
      reason: "unparseable",
      foreign: [],
    });
  });

  it("holds the search at a transaction whose receipt the endpoint answers out of its form after the pages that met it", async () => {
    // The read answered `unreadable`, `unparseable`, discarding the pages read, where a rejected receipt held the search.
    const chain = await ledger(15_000n);
    const r = readerOf(chain);
    r.receipt = async () => ({ status: 1, blockNumber: "15000", logs: [] }) as never;
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), r, query as never)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: true,
      search: { block: 15_000n },
      foreign: [],
    });
  });

  it("answers the act the transaction the caller names is, where the search's first page fails", async () => {
    // The named transaction, read before the search, is read; the search's first page failing then answered `unreadable`.
    const chain = await ledger(20_000n);
    const r = readerOf(chain);
    r.logs = async () => {
      throw new ReaderError("transport", "rate limited");
    };
    expect(await exactEip3009.status(issuedAt({ ...ref, transaction: T1 } as never, 0n), r, query as never)).toMatchObject({ state: "settled", transaction: T1 });
    // With nothing read, the failure is unreadable by its reason.
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), r, query as never)).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  it("answers unreadable by the page's reason where the search's first page fails and the transaction the caller names decides nothing", async () => {
    // The payer's reverted call over H on the asset, which consumed nothing, named by the caller: its lookup, made before
    // the search, moves the search nowhere. The read counted it as read and held the search pending at its first page,
    // instrument-live, on every call through an endpoint that fails that page.
    const T2 = `0x${"22".repeat(32)}` as Hex;
    const m = await signed(payer, ASSET, "USDC", "2");
    const reverted: ChainTx = { hash: T2, block: 5_000n, status: 0, logs: [], to: ASSET, input: vrsCall(m) as Hex };
    const r = readerOf({ ...chainWith([reverted]), heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n } });
    r.logs = async () => {
      throw new ReaderError("transport", "rate limited");
    };
    expect(await exactEip3009.status(issuedAt({ ...ref, transaction: T2 } as never, 0n), r, query as never)).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(r.asked).toContain(`transaction ${T2}`);
  });

  it("answers unreadable by the read's reason where a read the search makes fails at the block the call began from, on every call", async () => {
    // A receipt the endpoint answers out of its form on every call: the first call moves on, holding the search at that
    // transaction's block; the next begins there and ends there, as every later call would. The search was held there,
    // pending, on every call.
    const r = readerOf(await ledger(15_000n));
    r.receipt = async () => ({ status: 1, blockNumber: "15000", logs: [] }) as never;
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), r, query as never)).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 15_000n }, foreign: [] });
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), r, { ...query, search: { block: 15_000n } } as never)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

describe("x402/exact/eip155/eip3009: a search adapts to what the endpoint serves", () => {
  // The payer's use on the asset at block 20,000; the heads at 25,000; the search from block 1.
  const ledger = async (extra: Partial<Chain>): Promise<Chain> => {
    const m = await signed(payer, ASSET, "USDC", "2");
    const tx: ChainTx = { hash: T1, block: 20_000n, status: 1, logs: useLogs(ASSET), to: ASSET, input: vrsCall(m) as Hex };
    return { ...chainWith([tx]), heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n }, ...extra };
  };
  const query = { act: "payment", finality: "finalized" } as const;

  it("halves a page the endpoint times out on, as it halves one it refuses", async () => {
    // A timeout was `transport`: a node too slow to answer 10,000 blocks in the reader's time never moved the search on.
    const r = readerOf(await ledger({}));
    const logs = r.logs!;
    r.logs = async (f) => {
      if (f.toBlock - f.fromBlock + 1n > 2_500n) throw new ReaderError("timeout");
      return logs(f);
    };
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), r, query as never)).toMatchObject({ state: "settled", transaction: T1, position: 20_000n });
    // The pages the endpoint answered, each of the use of the value and of the agreement's: 2,500 blocks.
    expect(r.asked.filter((x) => x.startsWith("logs * ")).slice(0, 4)).toEqual(["logs * 1-2500", "logs * 1-2500", "logs * 2501-5000", "logs * 2501-5000"]);
  });

  it("carries the span the endpoint answered, and the next call's first page asks twice it, not 10,000 blocks", async () => {
    // Each call began again at 10,000 blocks and halved down to the span the endpoint takes, refused at each halving.
    const chain = await ledger({ maxRange: 1_000n });
    const first = readerOf(chain);
    const a = await exactEip3009.status(issuedAt(ref as never, 0n), first, query as never);
    expect(a).toMatchObject({ state: "pending", search: { block: 5_001n, span: 625n } });
    const next = readerOf(chain);
    await exactEip3009.status(issuedAt(ref as never, 0n), next, { ...query, search: (a as { search: unknown }).search } as never);
    // The page of the payer's use of the value and of the agreement's, and the asset's cancellation: one refused at
    // 1,250 blocks, then 625.
    expect(next.asked.filter((x) => x.startsWith("logs")).slice(0, 5)).toEqual([
      "logs * 5001-6250",
      "logs * 5001-5625",
      "logs * 5001-5625",
      `logs ${ASSET} 5001-5625`,
      "logs * 5626-6250",
    ]);
  });

  it("answers, where it read to the latest head, the block after the final head, and the next call reads on from there", async () => {
    // A search read whole gave no position, so the next call read again from the position given, its cost growing with
    // the sale's age, and an endpoint that serves fewer blocks a call than the chain makes never reached the head again.
    const chain: Chain = { ...chainWith([]), heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n } };
    const a = await exactEip3009.status(issuedAt(ref as never, 0n), readerOf(chain), query as never);
    expect(a).toEqual({ state: "pending", reason: "instrument-live", rangeLeft: false, search: { block: 25_001n }, foreign: [] });
    const later: Chain = { ...chain, heads: { finalized: 25_100n, safe: 25_100n, latest: 25_200n } };
    const next = readerOf(later);
    await exactEip3009.status(issuedAt(ref as never, 0n), next, { ...query, search: { block: 25_001n } } as never);
    expect(next.asked.filter((x) => x.startsWith("logs * "))).toEqual(["logs * 25001-25200", "logs * 25001-25200"]);
  });
});

describe("x402/exact/eip155/eip3009: a search resumed across calls", () => {
  // The payer's nonce on the asset taken at block 5,000 by a payment of the payer's to another account; the heads at
  // 25,000, so the search from block 1 reads three pages. The endpoint keeps recent state only: a call at a block below
  // 24,000 is refused as history. A rate-limited endpoint serves each call the search's first page alone; the control
  // serves every page, and the call that resumes must reach the control's answer.
  const ELSEWHERE = "0x00000000000000000000000000000000000e15e1" as Hex;
  const used = encodeEventTopics({ abi: EIP3009_ABI, eventName: "AuthorizationUsed", args: { authorizer: payer.address, nonce: H } });
  const transfer = encodeEventTopics({ abi: EIP3009_ABI, eventName: "Transfer", args: { from: payer.address, to: ELSEWHERE } });
  const taken: ChainTx = {
    hash: T1,
    block: 5_000n,
    status: 1,
    to: ASSET,
    logs: [
      { address: ASSET, topics: used as Hex[], data: "0x" as Hex },
      { address: ASSET, topics: transfer as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [VALUE]) as Hex },
    ],
  };
  const chain: Chain = {
    ...chainWith([taken]),
    heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n },
    call: async (_to, data, block) => {
      if (block < 24_000n) throw new ReaderError("history", "state pruned");
      return wordOf(data.startsWith("0xe94a0102") && block >= 5_000n ? 1n : 0n);
    },
  };
  /** The endpoint that serves one page of the search a call: a page after the call's first fails, as a rate limit makes it. */
  const rated = () => {
    const r = readerOf(chain);
    const logs = r.logs!;
    let first: bigint | undefined;
    r.logs = async (f) => {
      first ??= f.fromBlock;
      if (f.fromBlock > first) throw new ReaderError("transport", "rate limited");
      return logs(f);
    };
    return r;
  };
  const query = { act: "payment", finality: "finalized" } as const;

  it("carries the transaction a kept page met that took the nonce and reads it again by its hash: absence-unproven", async () => {
    // The search answered a bare block past the transaction that took the nonce; the call that read the rest whole found
    // the value consumed and nothing that consumed it, and either answered no position, the next call beginning again,
    // or looked below the position by reading the nonce at old blocks, which an endpoint that keeps recent state only
    // refuses: `unreadable`, though a page had met the transaction. The transaction that took the nonce paid another
    // account, and the search for H is a listing of logs, which proves no absence (read-status rule 25): the answer read
    // whole is `absence-unproven`, never `instrument-consumed`, as is the one resumed across calls.
    const control = await exactEip3009.status(issuedAt(ref as never, 0n), readerOf(chain), query as never);
    expect(control).toMatchObject({ state: "pending", reason: "absence-unproven" });
    const answers: EvmStatus[] = [];
    let search: unknown;
    do {
      const a = (await exactEip3009.status(issuedAt(ref as never, 0n), rated(), (search === undefined ? query : { ...query, search }) as never)) as EvmStatus;
      answers.push(a);
      // A search with range left answers its position; one read whole, `absence-unproven`, ends the caller's calls here.
      search = a.state === "pending" && a.reason === "search-incomplete" ? a.search : undefined;
    } while (search !== undefined && answers.length < 8);
    expect(answers.map((a) => `${a.state} ${(a as { reason?: string }).reason}`)).toEqual([
      "pending search-incomplete",
      "pending search-incomplete",
      "pending absence-unproven",
    ]);
    expect(answers.slice(0, -1).map((a) => (a as { search?: unknown }).search)).toEqual([
      { block: 10_001n, found: T1 },
      { block: 20_001n, found: T1 },
    ]);
    expect(answers.at(-1)).toStrictEqual(control);
  });
});

describe("x402/exact/eip155/eip3009: an item the search cannot decode never holds its position", () => {
  // The payer's use of H at block 5,000 on another contract that answers no name(), so the read cannot verify it: an
  // item the search cannot decode. The heads at 25,000, so the search from block 1 reads three pages of 10,000 blocks;
  // the endpoint serves one page a call, a later page of the call failing as a rate limit makes it.
  const U1 = `0x${"55".repeat(32)}` as Hex;
  const heads = { finalized: 25_000n, safe: 25_000n, latest: 25_000n };
  const item = async (): Promise<ChainTx> => {
    const m = await signed(payer, OTHER_TOKEN, "Other", "1");
    return { hash: U1, block: 5_000n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
  };
  const rated = (chain: Chain) => {
    const r = readerOf(chain);
    const logs = r.logs!;
    let first: bigint | undefined;
    r.logs = async (f) => {
      first ??= f.fromBlock;
      if (f.fromBlock > first) throw new ReaderError("transport", "rate limited");
      return logs(f);
    };
    return r;
  };
  const query = { act: "payment", finality: "finalized" } as const;
  /** The answers of the calls a caller makes through the rate-limited endpoint, each from the position the last gave. */
  const resumed = async (chain: Chain, most: number): Promise<EvmStatus[]> => {
    const answers: EvmStatus[] = [];
    let search: unknown;
    do {
      const a = (await exactEip3009.status(issuedAt(ref as never, 0n), rated(chain), (search === undefined ? query : { ...query, search }) as never)) as EvmStatus;
      answers.push(a);
      search = a.state === "pending" ? a.search : undefined;
    } while (search !== undefined && answers.length < most);
    return answers;
  };

  it("reads on past it call by call, each position carrying it, to the act a page later; and with no act holds every absence", async () => {
    // The position was held at the item: each call read again the page that lists it, the next page failed, and the
    // search never reached the act's page, more than 10,000 blocks past the item.
    const m = await signed(payer, ASSET, "USDC", "2");
    const act: ChainTx = { hash: T1, block: 16_000n, status: 1, logs: useLogs(ASSET), to: ASSET, input: vrsCall(m) as Hex };
    const withAct: Chain = {
      ...chainWith([await item(), act]),
      heads,
      call: async (_to, data, block) => {
        if (data.startsWith("0xe94a0102")) return wordOf(block >= 16_000n ? 1n : 0n); // authorizationState: used at the act
        throw new Error("execution reverted");
      },
    };
    const found = await resumed(withAct, 8);
    expect(found.map((a) => `${a.state} ${(a as { reason?: string }).reason}`)).toEqual(["pending search-incomplete", "settled undefined"]);
    expect(found[0]).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: 10_001n, undecoded: [U1] }, undecoded: [U1], foreign: [] });
    expect(found[1]).toMatchObject({ state: "settled", transaction: T1, position: 16_000n });

    // No act, the authorization lapsed with its nonce unused: once the search has passed the item, no call answers
    // failed or not-found, each naming the item the position carries. The control: the ledger without the item, read
    // whole, answers as a search with nothing to hold it, `absence-unproven`, its search being a listing of logs, which
    // proves no absence (read-status rule 25).
    const lapsed: Chain = { ...chainWith([await item()], undefined, true), heads };
    expect(await exactEip3009.status(issuedAt(ref as never, 0n), readerOf({ ...lapsed, txs: [] }), query as never)).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      search: { block: 25_001n },
      foreign: [],
    });
    // Each call but the last has range left to read; the last reads to the latest head, held by the item alone.
    expect(await resumed(lapsed, 3)).toEqual([10_001n, 20_001n, 25_001n].map((block) => ({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: block !== 25_001n,
      search: { block, undecoded: [U1] },
      undecoded: [U1],
      foreign: [],
    })));
  });
});

describe("x402/exact/eip155/eip3009: a transaction whose body the endpoint does not return", () => {
  it("ends the search at its block, never an item the read cannot decode, so that the next call reads it and settles", async () => {
    // The payer's use on another contract, whose verification needs the transaction's input. A body the endpoint did not
    // return made the transaction one the read could not decode: the position carried it past, and no later call read
    // it again, though the endpoint returned it on the next.
    const m = await signed(payer, OTHER_TOKEN, "Other", "1");
    const tx: ChainTx = { hash: T1, block: BASE + 10n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
    const chain = chainWith([tx], namedOther("Other", "1"), true);
    const withholding = readerOf(chain);
    withholding.transaction = async () => null;
    const first = await exactEip3009.status(issuedAt(ref as never, BASE), withholding, query);
    expect(first).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: BASE + 10n }, foreign: [] });
    const next = await exactEip3009.status(issuedAt(ref as never, BASE), readerOf(chain), { ...query, search: (first as { search: unknown }).search } as never);
    expect(next).toMatchObject({ state: "settled", transaction: T1, position: BASE + 10n, presented: "no" });
  });
});

describe("x402/exact/eip155/eip3009: a call the endpoint fails, as a rate limit fails one", () => {
  // The payer's use on another contract at block 15,000, which counts only where the read verifies the payer's signature
  // in that contract's domain, by calls to it; the heads at 25,000, so the search from block 1 reads two pages first.
  const chainOf = (failing: boolean): Chain => {
    const other = namedOther("Other", "1")!;
    return {
      ...chainWith([], async (to, data, block) => {
        if (failing) throw new ReaderError("transport", "rate limited");
        return other(to, data, block);
      }),
      heads: { finalized: 25_000n, safe: 25_000n, latest: 25_000n },
    };
  };
  const query = { act: "payment", finality: "finalized" } as const;

  it("holds the search at a transaction it met whose classification makes a call the endpoint fails", async () => {
    // The read answered `unreadable` where the call to the contract's `name()` failed, discarding the pages it had read.
    const m = await signed(payer, OTHER_TOKEN, "Other", "1");
    const tx: ChainTx = { hash: T1, block: 15_000n, status: 1, logs: useLogs(OTHER_TOKEN), to: OTHER_TOKEN, input: vrsCall(m) as Hex };
    const failing = readerOf({ ...chainOf(true), txs: [tx] });
    const first = await exactEip3009.status(issuedAt(ref as never, 0n), failing, query as never);
    expect(first).toEqual({ state: "pending", reason: "instrument-live", rangeLeft: true, search: { block: 15_000n }, foreign: [] });
    expect(failing.asked.some((x) => x.startsWith(`call ${OTHER_TOKEN}`))).toBe(true);
    const next = await exactEip3009.status(issuedAt(ref as never, 0n), readerOf({ ...chainOf(false), txs: [tx] }), { ...query, search: { block: 15_000n } } as never);
    expect(next).toMatchObject({ state: "settled", transaction: T1, position: 15_000n });
  });

  it("reads the transaction the reference names before the search, so a failure to read it discards no page", async () => {
    // The read made the search first and the named transaction's lookup after it, so the lookup's failure discarded the
    // pages read.
    const failing = readerOf(chainOf(false));
    failing.receipt = async () => {
      throw new ReaderError("transport", "rate limited");
    };
    const answer = await exactEip3009.status(issuedAt({ ...ref, transaction: T1 } as never, 0n), failing, query as never);
    expect(answer).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(failing.asked.filter((x) => x.startsWith("logs"))).toEqual([]);
  });
});

describe("x402/exact/eip155/permit2: a proxy call wrapped in another contract's call", () => {
  // The `exact` proxy's `settle`, as `@x402/evm` 2.31.0's `x402ExactPermit2ProxyABI` encodes it, inside a call to
  // another contract; the payer's Permit2 bit for H (word H >> 8, bit H & 0xff) set from the transaction's block.
  const owner = payer.address.toLowerCase() as Hex;
  const proxy = EXACT_PERMIT2_PROXY.toLowerCase() as Hex;
  const WRAPPER = "0x000000000000000000000000000000000000a9a9" as Hex;
  const settle = encodeFunctionData({
    abi: x402ExactPermit2ProxyABI,
    functionName: "settle",
    args: [{ permitted: { token: ASSET, amount: VALUE }, nonce: BigInt(H), deadline: VALID_BEFORE }, owner, { to: PAYEE, validAfter: 0n }, `0x${"11".repeat(65)}`],
  } as never);
  const input = `0xdeadbeef${"00".repeat(28)}${settle.slice(2)}` as Hex;
  const transfer = encodeEventTopics({ abi: EIP3009_ABI, eventName: "Transfer", args: { from: payer.address, to: PAYEE } }) as Hex[];
  const paid = { address: ASSET, topics: transfer, data: encodeAbiParameters([{ type: "uint256" }], [VALUE]) as Hex };
  const presented = { token: ASSET, amount: VALUE.toString(), nonce: H, deadline: VALID_BEFORE.toString(), spender: proxy, owner, to: PAYEE, validAfter: "0" };
  const bit: Chain["call"] = async (_to, data, block) => {
    if (!data.startsWith("0x4fe02b44")) throw new Error("execution reverted");
    return wordOf(block >= BASE + 10n ? 1n << (BigInt(H) & 0xffn) : 0n);
  };
  const read = (logs: ChainTx["logs"], p: object = presented) =>
    exactPermit2.status!(
      issuedAt({ network: NETWORK, payee: PAYEE, h: H, asset: ASSET, payer: owner, deadline: VALID_BEFORE.toString(), presented: p } as never, BASE),
      readerOf(chainWith([{ hash: T1, block: BASE + 10n, status: 1, logs, from: PAYEE, to: WRAPPER, input }], bit)),
      query as never,
    );

  it("holds on a transaction with two calls of the owner over one nonce that differ, though each has its transfer", async () => {
    const ELSE = "0x00000000000000000000000000000000000e15e1" as Hex;
    const second = encodeFunctionData({
      abi: x402ExactPermit2ProxyABI,
      functionName: "settle",
      args: [{ permitted: { token: ASSET, amount: VALUE }, nonce: BigInt(H), deadline: VALID_BEFORE }, owner, { to: ELSE, validAfter: 0n }, `0x${"11".repeat(65)}`],
    } as never);
    const both = `${input}${second.slice(2)}` as Hex;
    const toElse = { ...paid, topics: [paid.topics[0]!, paid.topics[1]!, `0x${"00".repeat(12)}${ELSE.slice(2)}` as Hex] };
    const a = await exactPermit2.status!(
      issuedAt({ network: NETWORK, payee: PAYEE, h: H, asset: ASSET, payer: owner, deadline: VALID_BEFORE.toString(), presented } as never, BASE),
      readerOf(chainWith([{ hash: T1, block: BASE + 10n, status: 1, logs: [paid, toElse], from: PAYEE, to: WRAPPER, input: both }], bit)),
      query as never,
    );
    // The bit is H's own carrier and reads consumed; the transaction that consumed it is not shown, above the position
    // given or below it, where the read has read the payer's logs down to block 0.
    expect(a).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { block: BASE + 41n, below: 0n }, foreign: [] });
    // A copy of the one call is that call.
    expect(
      await exactPermit2.status!(
        issuedAt({ network: NETWORK, payee: PAYEE, h: H, asset: ASSET, payer: owner, deadline: VALID_BEFORE.toString(), presented } as never, BASE),
        readerOf(chainWith([{ hash: T1, block: BASE + 10n, status: 1, logs: [paid], from: PAYEE, to: WRAPPER, input: `${input}${settle.slice(2)}` as Hex }], bit)),
        query as never,
      ),
    ).toMatchObject({ state: "settled", transaction: T1 });
  });

  it("reads presented from the transfer and the bit where the transaction holds one of each, and unshown beside a second transfer", async () => {
    expect(await read([paid])).toMatchObject({ state: "settled", transaction: T1, presented: "yes" });
    expect(await read([paid], { ...presented, amount: (VALUE + 1n).toString() })).toMatchObject({ state: "settled", presented: "no" });
    expect(await read([paid, paid])).toMatchObject({ state: "settled", transaction: T1, presented: "unshown" });
  });
});

describe("the x402 eip155 reads refuse a reference they cannot read, with nothing read", () => {
  it("a network that is not eip155 and a chain id: unreadable unparseable, whatever the reader's network", async () => {
    const odd = "eip155:base" as `eip155:${string}`;
    const delegator = payer.address.toLowerCase() as Hex;
    const refs: [string, (r: never, reader: never, q: never) => Promise<unknown>, object][] = [
      ["eip3009", exactEip3009.status as never, ref],
      ["permit2", exactPermit2.status as never, { network: NETWORK, payee: PAYEE, h: H, asset: ASSET, payer: delegator, deadline: "1", presented: { token: ASSET, amount: "1", nonce: H, deadline: "1", spender: ASSET, owner: delegator, to: PAYEE, validAfter: "0" } }],
      ["auth-capture", authCaptureEip3009.status as never, { network: NETWORK, payee: PAYEE, h: H, scheme: "eip3009", asset: ASSET, payer: delegator, escrow: ESCROW["v1.1"].escrow, event: PAYMENT_AUTHORIZED_TOPIC, paymentId: H, signatureNonce: H, salt: H, expiry: "1" }],
      ["erc7710", exactErc7710.status as never, { network: NETWORK, payee: PAYEE, h: H, payer: delegator, asset: ASSET, transaction: T1 }],
    ];
    for (const [name, status, r] of refs) {
      const reader = readerOf({ ...chainWith([]), network: odd });
      expect([name, await status(issuedAt({ ...r, network: odd } as never, BASE), reader as never, query as never)]).toEqual([name, { state: "unreadable", reason: "unparseable", foreign: [] }]);
      expect([name, reader.asked]).toEqual([name, []]);
    }
  });
});

describe("a value read consumed whose transaction the search after the position given did not meet", () => {
  // The payer's nonce consumed on the asset by a use at block 500, below the position given, 900; the heads at 1,040 to
  // 1,050. The endpoint serves every block's logs; `lowest` is the lowest block whose state it holds.
  const USED_AT = 500n;
  const below = { act: "payment", finality: "finalized" } as const;
  /** The reference, stating the position at issue at block 900. */
  const issued = issuedAt(ref, 900n);
  const used = (lowest = 0n, txs: ChainTx[] = [{ hash: T1, block: USED_AT, status: 1, logs: useLogs(ASSET), from: payer.address.toLowerCase() as Hex, to: ASSET }]): Chain => ({
    ...chainWith(txs),
    call: async (_to, data, block) => {
      if (!data.startsWith("0xe94a0102")) throw new Error("execution reverted");
      if (block < lowest) throw new ReaderError("history");
      return wordOf(block >= USED_AT ? 1n : 0n);
    },
  });
  // The use is the payer's act, its authorization to the payee carrying H: an act decides first, wherever it lies, at or
  // before the position given included (read-status rule 16), so the use found below the position is settled.
  const found = { state: "settled", transaction: T1, finality: "finalized", position: USED_AT, signer: payer.address.toLowerCase(), foreign: [] };

  it("names the use found in the asset's logs read downward from the position: the payer's act, settled, with no state read below the head", async () => {
    const reader = readerOf(used());
    expect(await exactEip3009.status!(issued as never, reader, below as never)).toMatchObject(found);
    // The asset's own logs of the payer's nonce, its use and its cancellation, from the position given down.
    expect(reader.asked.filter((x) => x.startsWith(`logs ${ASSET}`) && x.endsWith("-900"))).toEqual([`logs ${ASSET} 0-900`, `logs ${ASSET} 0-900`]);
    expect(reader.asked.filter((x) => x.startsWith("call ") && !x.endsWith(" 1040") && !x.endsWith(" 1050"))).toEqual([]);
  });

  it("finds the use where the endpoint keeps recent state only", async () => {
    // The read found the block the nonce was first used at by reading its state at blocks halved below the position
    // given, which only an archive node serves: an endpoint holding state from block 700 up answered history-gap.
    expect(await exactEip3009.status!(issued as never, readerOf(used(1_000n)), below as never)).toMatchObject(found);
  });

  it("answers search-incomplete where no log below the position names the use, the position carrying how far down it read", async () => {
    expect(await exactEip3009.status!(issued as never, readerOf(used(0n, [])), below as never)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { block: BASE + 41n, below: 0n },
      foreign: [],
    });
  });

  it("states no range left for a below the search position given carries where the nonce reads unconsumed, or no position is at issue", async () => {
    // A `below` from an earlier call, the nonce since read unconsumed at both heads, as where the use that consumed it
    // above the final head was reorganised away: no read below is made, so no call moves one on, and the answer,
    // instrument-live, states no range left (read-status rules 13 and 19).
    const carried = { block: BASE + 41n, below: 751n };
    expect(await exactEip3009.status!(issued as never, readerOf(chainWith([])), { ...below, search: carried } as never)).toEqual({
      state: "pending",
      reason: "instrument-live",
      rangeLeft: false,
      search: carried,
      foreign: [],
    });
    // With no position at issue, no read below is made either, whatever `below` the search position carries: the nonce
    // read consumed with its use not found waits at the head (read-status rule 18).
    expect(await exactEip3009.status!(ref as never, readerOf(used(0n, [])), { ...below, search: carried } as never)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: carried,
      foreign: [],
    });
  });

  it("through an endpoint that refuses every log query, the search ends where the call began: unreadable by the refused read's reason, at every call", async () => {
    // A node that serves no `eth_getLogs` refuses the search's first page at every call: a fault no call passes, never
    // `pending` with no range left (read-status rule 19).
    const r = readerOf({ ...used(0n, []), logsFault: () => new ReaderError("transport", "eth_getLogs is not served") });
    expect(await exactEip3009.status!(issued as never, r, below as never)).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    expect(r.asked.filter((x) => x.startsWith("logs"))).toEqual([`logs * 901-${BASE + 50n}`]);
  });

  it("answers unreadable by the read's reason where the page below fails at the below the call began from, whether or not the head moved", async () => {
    // The endpoint serves logs from block 751 up, as a node that prunes its log history does. The first call reads the
    // search after the position given whole and down to block 751: pending. The next begins at the block after the
    // final head with `below` 751, and its first page below fails there, as on every later call: a fault no call passes,
    // which the read below meets at its own position however far the search after the position moves on with the head
    // (read-status rule 19).
    const chain: Chain = { ...used(1_000n), maxRange: 100n };
    const pruned = () => {
      const r = readerOf(chain);
      const logs = r.logs!;
      r.logs = async (f) => {
        if (f.fromBlock < 751n) throw new ReaderError("history", "logs pruned");
        return logs(f);
      };
      return r;
    };
    const first = await exactEip3009.status!(issued as never, pruned(), below as never);
    // The read below moved on and has range of its own left, which the next call reads on (read-status rule 19).
    expect(first).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { block: BASE + 41n, span: 75n, below: 751n }, foreign: [] });
    const next = { ...below, search: (first as { search: unknown }).search };
    expect(await exactEip3009.status!(issued as never, pruned(), next as never)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    // Where the final head has moved, the search after the position moves on with it, and the read below fails at its
    // `below` all the same: unreadable, never pending while the head advances.
    const later = readerOf({ ...chain, heads: { finalized: BASE + 45n, safe: BASE + 45n, latest: BASE + 50n } });
    const laterLogs = later.logs!;
    later.logs = async (f) => (f.fromBlock < 751n ? Promise.reject(new ReaderError("history", "logs pruned")) : laterLogs(f));
    expect(await exactEip3009.status!(issued as never, later, next as never)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    // The read after the position was made: the call read the blocks the head moved on by.
    expect(later.asked.some((x) => x.endsWith(`${BASE + 41n}-${BASE + 50n}`))).toBe(true);
  });

  it("reads down across calls through an endpoint that serves one page a call, never again what it read", async () => {
    // The endpoint takes 100 blocks a query, so the pages halve to 75 and the span is carried; it answers two queries
    // below the position a call, one page of the use's and the cancellation's logs: each call reads the search after the
    // position given whole, then one page below the last one read.
    const chain: Chain = { ...used(1_000n), maxRange: 100n };
    const onePage = () => {
      const r = readerOf(chain);
      const logs = r.logs!;
      let pages = 0;
      r.logs = async (f) => {
        if (f.toBlock - f.fromBlock + 1n <= 100n && f.toBlock <= 900n && ++pages > 2) throw new ReaderError("transport", "rate limited");
        return logs(f);
      };
      return r;
    };
    const answers: unknown[] = [];
    let search: unknown;
    for (let i = 0; i < 8; i++) {
      const a = await exactEip3009.status!(issued as never, onePage(), (search === undefined ? below : { ...below, search }) as never);
      answers.push(a);
      if (a.state !== "pending") break;
      search = a.search;
    }
    expect(answers.at(-1)).toMatchObject(found);
    expect(answers.slice(0, -1).map((a) => (a as { search: { below: bigint } }).search.below)).toEqual([826n, 751n, 676n, 601n, 526n]);
    expect(answers.slice(0, -1).map((a) => (a as { search: { span: bigint } }).search.span)).toEqual([75n, 75n, 75n, 75n, 75n]);
  });
});

// The position a read starts from is the one the option states as issued, which `reference` puts in the reference
// (read-status rule 4): a caller that still writes `after` into its query at run time changes nothing. The payer's use
// at block 1,010 is found by a search from the block after 1,000, and not from above the final head, 1,040, where the
// read makes no search; a reference that states no position reads from block 0.
describe("x402/exact/eip155/eip3009: the position the read starts from", () => {
  it("is the reference's, never an after the caller writes into the query", async () => {
    const m = await signed(payer, ASSET, "USDC", "2");
    const chain = chainWith([{ hash: T1, block: BASE + 10n, status: 1, logs: useLogs(ASSET), to: ASSET, input: vrsCall(m) as Hex }]);
    const read = (r: object, q: object) => exactEip3009.status(r as never, readerOf(chain), q as never);
    const above = issuedAt(ref, BASE + 1_000n);
    const asIssued = await read(above, query);
    expect(asIssued).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true });
    // The query's `after`, below the final head, is not read: the reference's position, above it, is.
    expect(await read(above, { ...query, after: BASE })).toEqual(asIssued);
    // A reference that states none reads from block 0, whatever `after` the query carries.
    const none = await read(ref, query);
    expect(none).toMatchObject({ state: "settled", transaction: T1 });
    expect(await read(ref, { ...query, after: BASE + 1_000n })).toEqual(none);
    // The reference's own position below the act finds it.
    expect(await read(issuedAt(ref, BASE), query)).toMatchObject({ state: "settled", transaction: T1 });
  });
});
