// The EVM-breadth pairings against their vector files. Every expected value is the files'.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  encodeAbiParameters,
  encodeFunctionData,
  domainSeparator,
  hashStruct,
  hashTypedData,
  keccak256,
  parseAbi,
  parseAbiParameters,
  toBytes,
  toFunctionSelector,
  type TypedDataDefinition,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { AtrHash } from "../src/index.js";
import {
  ESCROW,
  EXACT_PERMIT2_PROXY,
  NONCE_BITMAP_SELECTOR,
  PERMIT2,
  PAYMENT_AUTHORIZED_TOPIC,
  PAYMENT_INFO_TYPEHASH,
  ReaderError,
  REDEEMED_DELEGATION_TOPIC,
  SALT_BINDING_TYPEHASH,
  TRANSFER_TOPIC,
  UPTO_PERMIT2_PROXY,
  bindSalt,
  evmStatus,
  paymentHash,
  permit2TypedData,
  transferDigest,
  type EvmReader,
  type EvmReceipt,
  type AuthCaptureRef,
  type Erc7710Ref,
  type EvmRef,
  type Hex,
  type PaymentInfo,
  type Permit2Ref,
} from "../src/evm.js";
import {
  LEGAL_CONTEXT_SCHEMA,
  authCaptureEip3009,
  authCapturePermit2,
  exactErc7710,
  exactErc7710Salt,
  exactPermit2,
  pairingOfPayment,
  uptoPermit2,
  withPosition,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
  type X402Unsigned,
} from "../src/x402.js";
import { pairingOf } from "../src/index.js";
import { readerOf } from "./evm-chain.js";
import { agreedBy } from "./evm-agreed.js";
import { rowsOf } from "./rows.js";
import { issuedAt } from "./evm-blocks.js";
import { UNSERVED_EVM } from "./unserved.js";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../vectors/${name}`, import.meta.url), "utf8"));
const P2 = load("x402-exact-eip155-permit2.json");
const UP = load("x402-upto-eip155-permit2.json");
const ERC7710 = load("x402-exact-eip155-erc7710.json");
const ES = load("x402-exact-eip155-erc7710-salt.json");
const A3 = load("x402-auth-capture-eip155-eip3009.json");
const AP = load("x402-auth-capture-eip155-permit2.json");
const H: AtrHash = P2.fixed.H;
const ZERO = "0x0000000000000000000000000000000000000000" as Hex;
const sha256 = (hex: string) => "0x" + createHash("sha256").update(Buffer.from(hex.slice(2), "hex")).digest("hex");
const matches = (v: string, p: { prefix: string; suffix: string }) => v.startsWith(p.prefix) && v.endsWith(p.suffix);

type Fixed = { option: PaymentRequirements; payer: Hex; payerKey: Hex; now: number; resource: { url: string }; link: string };
function documentOf(f: Fixed): PaymentRequired {
  return {
    x402Version: 2,
    resource: f.resource,
    accepts: [f.option],
    extensions: { legalContext: { info: { type: "sha256", value: H, legalContextUrl: f.link }, schema: LEGAL_CONTEXT_SCHEMA } },
  };
}
async function unsigned(b: { build: typeof exactPermit2.build }, f: Fixed, option = f.option): Promise<X402Unsigned> {
  const doc = { ...documentOf(f), accepts: [option] };
  const u = await b.build({ required: doc, accepted: option, from: f.payer, now: f.now }, H);
  if ("refused" in u) throw new Error(u.code);
  return u;
}
async function signed(b: { build: typeof exactPermit2.build }, f: Fixed, option = f.option): Promise<PaymentPayload> {
  const u = await unsigned(b, f, option);
  if (u.request.kind !== "eip712") throw new Error("not eip712");
  const sig = await privateKeyToAccount(f.payerKey).signTypedData(u.request.typedData as TypedDataDefinition);
  const p = (u.complete as (s: Hex) => PaymentPayload | { refused: true })(sig);
  if ("refused" in p) throw new Error("complete refused");
  return p;
}
// Each Permit2 and auth-capture complete gives its file's buyer B6 payment, whole, and as JSON text. Each B6 note says
// how the payment is written by hand from x402's specification and the scheme.
describe("x402 EVM completes: each file's buyer B6 payment", () => {
  const b6 = (V: { buyer: { rows: { name: string; input: { presented: unknown } }[] } }) => V.buyer.rows.find((r) => r.name === "B6")!.input.presented;
  for (const [name, pairing, V] of [
    ["x402-exact-eip155-permit2.json", exactPermit2, P2],
    ["x402-upto-eip155-permit2.json", uptoPermit2, UP],
    ["x402-auth-capture-eip155-eip3009.json", authCaptureEip3009, A3],
    ["x402-auth-capture-eip155-permit2.json", authCapturePermit2, AP],
  ] as const) {
    it(name, async () => {
      const p = await signed(pairing as { build: typeof exactPermit2.build }, V.fixed);
      expect(p).toStrictEqual(b6(V));
      expect(JSON.stringify(p)).toBe(JSON.stringify(b6(V)));
    });
  }
});

type FixtureReceipt = { status: 0 | 1; blockNumber: string; logs: EvmReceipt["logs"] } | null;
/**
 * A reader answering one receipt and the finalized and safe marks. Each `eth_call` is recorded in `calls` and answered
 * with `word`; without one, or with "reader-error", it rejects.
 */
function readerFor(
  r: FixtureReceipt,
  at: { network: string; finalized: string; safe: string },
  word?: string,
  calls: { to: string; data: string; block: string }[] = [],
): EvmReader {
  return {
    ...UNSERVED_EVM,
    network: at.network as `eip155:${string}`,
    receipt: async (tx) => (r === null ? null : { transactionHash: tx, status: r.status, blockNumber: BigInt(r.blockNumber), logs: r.logs }),
    blockNumber: async (tag) => BigInt(tag === "finalized" ? at.finalized : at.safe),
    transaction: async () => null,
    call: async (to, data, block) => {
      calls.push({ to, data, block: block.toString() });
      if (word === undefined || word === "reader-error") throw new ReaderError("transport");
      return word as Hex;
    },
  };
}
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
/** A pairing's reference of a presented payment, for the option the payment answers, its `accepted`. */
const referenceOf = (b: { reference: (p: any, option: any) => Promise<unknown> }, p: any) => b.reference(p, p.accepted);
const FINAL = { act: "payment", finality: "finalized" } as const;
/** The lowest mark: a status at this finality settles wherever the act is read, at whatever mark it reached. */
const ANY_MARK = { act: "payment", finality: "latest" } as const;
// No search for H is defined yet, so a read that finds no act answers pending search-incomplete (read-status rule 24).
const SEARCHING = { state: "pending", reason: "search-incomplete", foreign: [] };

type Permit2Row = {
  receipt: FixtureReceipt;
  input?: string | null;
  nonceBitmap?: string;
  nonceBitmapBefore?: string;
  calls: number;
};
/**
 * A reader for a Permit2 status row: its receipt; its transaction, from the payer to `to`, whose input is the file's
 * `inputs[row.input]` (none for null, a rejection for "reader-error"); and Permit2's words, `nonceBitmap` at the
 * receipt's block and `nonceBitmapBefore` at the block before. Each `eth_call` is recorded in `calls`.
 */
function permit2Reader(
  row: Permit2Row,
  ev: { reader: { network: string; finalized: string; safe: string }; inputs: Record<string, string> },
  to: Hex,
  calls: { to: string; data: string; block: string }[],
): EvmReader {
  const base = readerFor(row.receipt, ev.reader);
  return {
    ...base,
    transaction: async (tx) => {
      if (row.input === "reader-error") throw new ReaderError("transport");
      if (row.input === null || row.input === undefined) return null;
      return { hash: tx, from: P2.fixed.payer, to, input: ev.inputs[row.input] as Hex };
    },
    call: async (to, data, block) => {
      calls.push({ to, data, block: block.toString() });
      const at = row.receipt === null ? undefined : BigInt(row.receipt.blockNumber);
      const word = block === at ? row.nonceBitmap : row.nonceBitmapBefore;
      if (word === undefined || word === "reader-error") throw new ReaderError("transport");
      return word as Hex;
    },
  };
}
/** The byte offsets at which `input` holds the 32 bytes of `h`. */
function offsetsOf(input: string, h: string): number[] {
  const hay = input.slice(2).toLowerCase();
  const out: number[] = [];
  for (let i = hay.indexOf(h.slice(2)); i >= 0; i = hay.indexOf(h.slice(2), i + 1)) if (i % 2 === 0) out.push(i / 2);
  return out;
}
/** The x402 Permit2 proxies' `settle` (x402 contracts/evm/src/x402ExactPermit2Proxy.sol, x402UptoPermit2Proxy.sol). */
const PERMIT = {
  name: "permit",
  type: "tuple",
  components: [
    { name: "permitted", type: "tuple", components: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }] },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;
const SETTLE_EXACT = [
  {
    type: "function",
    name: "settle",
    stateMutability: "nonpayable",
    outputs: [],
    inputs: [
      PERMIT,
      { name: "owner", type: "address" },
      { name: "witness", type: "tuple", components: [{ name: "to", type: "address" }, { name: "validAfter", type: "uint256" }] },
      { name: "signature", type: "bytes" },
    ],
  },
] as const;
const SETTLE_UPTO = [
  {
    type: "function",
    name: "settle",
    stateMutability: "nonpayable",
    outputs: [],
    inputs: [
      PERMIT,
      { name: "amount", type: "uint256" },
      { name: "owner", type: "address" },
      {
        name: "witness",
        type: "tuple",
        components: [{ name: "to", type: "address" }, { name: "facilitator", type: "address" }, { name: "validAfter", type: "uint256" }],
      },
      { name: "signature", type: "bytes" },
    ],
  },
] as const;
const ERC20 = parseAbi([
  "function transfer(address to, uint256 value) returns (bool)",
  "function approve(address spender, uint256 value) returns (bool)",
]);
const MULTICALL3 = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "function aggregate3(Call3[] calls) payable returns ((bool success, bytes returnData)[])",
]);

describe("x402-exact-eip155-permit2.json", () => {
  const f: Fixed = P2.fixed;
  it("pairingOf names the pairing", () => expect(pairingOf(f.option)).toBe("x402/exact/eip155/permit2"));
  // EV1's digest is eth-account's, over types written from Permit2's PermitHash.sol and EIP712.sol (Uniswap/permit2
  // cc56ad0f) and the x402 exact proxy's Witness (x402 751590a2, scheme_exact_evm.md L378-383). viem re-derives it from
  // the same types written here, and build's typed data is held to it.
  it("EV1: the typed data, its digest as Permit2's witness types give it, and the Anvil key's signature", async () => {
    const written = {
      domain: { name: "Permit2", chainId: 84532, verifyingContract: "0x000000000022D473030F116dDEE9F6B43aC78BA3" },
      types: {
        TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
        Witness: [{ name: "to", type: "address" }, { name: "validAfter", type: "uint256" }],
        PermitWitnessTransferFrom: [
          { name: "permitted", type: "TokenPermissions" },
          { name: "spender", type: "address" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint256" },
          { name: "witness", type: "Witness" },
        ],
      },
      primaryType: "PermitWitnessTransferFrom",
      message: {
        permitted: { token: f.option.asset, amount: BigInt(f.option.amount) },
        spender: P2.EV1.expectSpender,
        nonce: BigInt(H),
        deadline: BigInt(f.now + f.option.maxTimeoutSeconds),
        witness: { to: f.option.payTo, validAfter: 0n },
      },
    } as TypedDataDefinition;
    expect(hashTypedData(written)).toBe(P2.EV1.expectDigest);
    expect(await privateKeyToAccount(f.payerKey).signTypedData(written)).toBe(P2.EV1.expectSignature);
    const u = await unsigned(exactPermit2, f);
    if (u.request.kind !== "eip712") throw new Error("kind");
    const td = u.request.typedData as any;
    expect(hashTypedData(td as TypedDataDefinition)).toBe(P2.EV1.expectDigest);
    expect(td.message.spender).toBe(P2.EV1.expectSpender);
    expect(td.message.nonce.toString()).toBe(P2.EV1.expectNonceDecimal);
    expect(td.message.deadline.toString()).toBe(P2.EV1.expectDeadline);
    const typeString =
      "PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline," +
      P2.EV1.witnessTypeString;
    expect(matches(keccak256(toBytes(typeString)), P2.EV1.expectTypeHash)).toBe(true);
    expect(matches(keccak256(toBytes("Witness(address to,uint256 validAfter)")), P2.EV1.expectWitnessTypeHash)).toBe(true);
    const p = await signed(exactPermit2, f);
    expect((p.payload as { signature: string }).signature).toBe(P2.EV1.expectSignature);
  });
  it("AG: the agreement's permit carries the agreement's own value as its nonce, and bound tells the two acts apart", async () => {
    expect(sha256("0x" + P2.AG.preimageHex)).toBe(P2.AG.expectValue);
    expect(P2.AG.preimageHex).toBe(P2.AG.tagHex + H.slice(2));
    const doc = documentOf(f);
    const u = await exactPermit2.build({ required: doc, accepted: f.option, from: f.payer, now: f.now }, H, "agreement");
    if ("refused" in u || u.request.kind !== "eip712") throw new Error("build");
    const td = u.request.typedData as any;
    expect(td.message.nonce.toString()).toBe(P2.AG.expectNonceDecimal);
    expect(BigInt(P2.AG.expectValue).toString()).toBe(P2.AG.expectNonceDecimal);
    expect(hashTypedData(td as TypedDataDefinition)).toBe(P2.AG.expectDigest);
    const p = (u.complete as (s: Hex) => PaymentPayload)(await privateKeyToAccount(f.payerKey).signTypedData(td as TypedDataDefinition));
    expect(await exactPermit2.bound(p)).toBe(P2.AG.expectBound);
    expect(await exactPermit2.bound(p, { act: "agreement", h: H })).toBe(P2.AG.expectBoundAsAgreement);
    expect(await exactPermit2.bound(await signed(exactPermit2, f), { act: "agreement", h: H })).toEqual(P2.AG.paymentAsAgreement);
  });
  it("EV1: bound gives H for the decimal nonce and its 0x spelling; the upto proxy as spender is refused", async () => {
    const p = await signed(exactPermit2, f);
    expect(await exactPermit2.bound(p)).toBe(P2.EV1.expectBound);
    const hex = structuredClone(p) as any;
    hex.payload.permit2Authorization.nonce = H;
    expect(await exactPermit2.bound(hex)).toBe(P2.EV1.boundOfHexNonce);
    const upto = structuredClone(p) as any;
    upto.payload.permit2Authorization.spender = P2.EV1.uptoProxyAsSpender.spender;
    expect(await exactPermit2.bound(upto)).toEqual(P2.EV1.uptoProxyAsSpender.expect);
    const bad = structuredClone(p) as any;
    bad.payload.permit2Authorization.nonce = P2.EV1.nonceMalformed.nonce;
    expect(await exactPermit2.bound(bad)).toEqual(P2.EV1.nonceMalformed.expect);
    const ref = (await referenceOf(exactPermit2, p)) as Permit2Ref;
    expect(ref.payee).toBe(f.option.payTo);
    expect(ref.h).toBe(H);
    expect(ref.presented.nonce).toBe(H);
  });
  it("EV1: the reference names Permit2's record of the nonce, and authorizer the payer", async () => {
    const p = await signed(exactPermit2, f);
    const ref = (await referenceOf(exactPermit2, p)) as Permit2Ref;
    // The read keys: the owner whose Permit2 bitmap records the nonce, the deadline, and the token.
    expect([ref.payer, ref.deadline, ref.asset]).toEqual([f.payer.toLowerCase(), P2.EV1.expectDeadline, f.option.asset.toLowerCase()]);
    expect(P2.EV6.expectCall.to.toLowerCase()).toBe(PERMIT2.toLowerCase());
    expect(await exactPermit2.authorizer(p)).toBe(f.payer.toLowerCase());
    const bad = structuredClone(p) as any;
    bad.payload.permit2Authorization.spender = P2.EV1.uptoProxyAsSpender.spender;
    expect(await exactPermit2.authorizer(bad)).toEqual(P2.EV1.uptoProxyAsSpender.expect);
  });
  it("EV6: the inputs are the exact proxy's settle call, a batch around it and a plain transfer, as viem encodes them", async () => {
    const p = await signed(exactPermit2, f);
    const a = (p.payload as any).permit2Authorization;
    const settle = encodeFunctionData({
      abi: SETTLE_EXACT,
      functionName: "settle",
      args: [
        { permitted: { token: a.permitted.token, amount: BigInt(a.permitted.amount) }, nonce: BigInt(a.nonce), deadline: BigInt(a.deadline) },
        a.from,
        { to: a.witness.to, validAfter: BigInt(a.witness.validAfter) },
        (p.payload as any).signature,
      ],
    });
    expect(P2.EV6.inputs.settle).toBe(settle);
    const approve = encodeFunctionData({ abi: ERC20, functionName: "approve", args: [PERMIT2, 2n ** 256n - 1n] });
    const batched = encodeFunctionData({
      abi: MULTICALL3,
      functionName: "aggregate3",
      args: [[
        { target: f.option.asset as Hex, allowFailure: false, callData: approve },
        { target: EXACT_PERMIT2_PROXY, allowFailure: false, callData: settle },
      ]],
    });
    expect(P2.EV6.inputs.batched).toBe(batched);
    expect(P2.EV6.inputs.plainTransfer).toBe(encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [f.option.payTo as Hex, 10000n] }));
    expect(offsetsOf(settle, H)).toEqual([68]);
    expect(offsetsOf(batched, H)).toEqual([552]);
    expect((552 - 4) % 32).not.toBe(0);
    expect(offsetsOf(P2.EV6.inputs.plainTransfer, H)).toEqual([]);
  });
});

describe("x402-upto-eip155-permit2.json", () => {
  const f: Fixed = UP.fixed;
  // EV2's digest is eth-account's, over types written from Permit2's PermitHash.sol and EIP712.sol (Uniswap/permit2
  // cc56ad0f) and the x402 upto proxy's Witness (x402 751590a2, contracts/evm/src/x402UptoPermit2Proxy.sol L23-27).
  // viem re-derives it from the same types written here, and build's typed data is held to it.
  it("EV2: digest as Permit2's witness types and the upto proxy's witness give it, witness, bound and the from,to identity", async () => {
    expect(pairingOf(f.option)).toBe("x402/upto/eip155/permit2");
    const written = {
      domain: { name: "Permit2", chainId: 84532, verifyingContract: "0x000000000022D473030F116dDEE9F6B43aC78BA3" },
      types: {
        TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
        Witness: [{ name: "to", type: "address" }, { name: "facilitator", type: "address" }, { name: "validAfter", type: "uint256" }],
        PermitWitnessTransferFrom: [
          { name: "permitted", type: "TokenPermissions" },
          { name: "spender", type: "address" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint256" },
          { name: "witness", type: "Witness" },
        ],
      },
      primaryType: "PermitWitnessTransferFrom",
      message: {
        permitted: { token: f.option.asset, amount: BigInt(f.option.amount) },
        spender: UP.EV2.expectSpender,
        nonce: BigInt(H),
        deadline: BigInt(f.now + f.option.maxTimeoutSeconds),
        witness: { to: f.option.payTo, facilitator: (f.option.extra as { facilitatorAddress: string }).facilitatorAddress, validAfter: 0n },
      },
    } as TypedDataDefinition;
    expect(hashTypedData(written)).toBe(UP.EV2.expectDigest);
    const u = await unsigned(uptoPermit2, f);
    if (u.request.kind !== "eip712") throw new Error("kind");
    expect(hashTypedData(u.request.typedData as TypedDataDefinition)).toBe(UP.EV2.expectDigest);
    expect((u.request.typedData.message as any).spender).toBe(UP.EV2.expectSpender);
    expect(
      matches(keccak256(toBytes("Witness(address to,address facilitator,uint256 validAfter)")), UP.EV2.expectWitnessTypeHash),
    ).toBe(true);
    const p = await signed(uptoPermit2, f);
    const a = (p.payload as any).permit2Authorization;
    expect(a.nonce).toBe(UP.EV2.expectNonceDecimal);
    expect(a.deadline).toBe(UP.EV2.expectDeadline);
    expect(await uptoPermit2.bound(p)).toBe(UP.EV2.expectBound);
    const hex = structuredClone(p) as any;
    hex.payload.permit2Authorization.nonce = H;
    expect(await uptoPermit2.bound(hex)).toBe(UP.EV2.boundOfHexNonce);
    const ref = plain(await referenceOf(uptoPermit2, p));
    expect(ref.deadline).toBe(UP.EV2.expectReference.settleBy);
    expect(ref.payee).toBe(UP.EV2.expectReference.payee);
    expect(ref.presented.facilitator).toBe(String(f.option.extra?.["facilitatorAddress"]).toLowerCase());
    expect([ref.payer, ref.presented.nonce, ref.deadline]).toEqual([f.payer.toLowerCase(), H, UP.EV2.expectDeadline]);
    expect(await uptoPermit2.authorizer(p)).toBe(f.payer.toLowerCase());
  });
  it("EV6: the inputs are the upto proxy's settle call for one unit and a plain transfer above the cap, as viem encodes them", async () => {
    const p = await signed(uptoPermit2, f);
    const a = (p.payload as any).permit2Authorization;
    const settle = encodeFunctionData({
      abi: SETTLE_UPTO,
      functionName: "settle",
      args: [
        { permitted: { token: a.permitted.token, amount: BigInt(a.permitted.amount) }, nonce: BigInt(a.nonce), deadline: BigInt(a.deadline) },
        1n,
        a.from,
        { to: a.witness.to, facilitator: a.witness.facilitator, validAfter: BigInt(a.witness.validAfter) },
        (p.payload as any).signature,
      ],
    });
    expect(UP.EV6.inputs.settle).toBe(settle);
    expect(offsetsOf(settle, H)).toEqual([68]);
    const above = BigInt(f.option.amount) + 1n;
    expect(UP.EV6.inputs.plainAboveCap).toBe(encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [f.option.payTo as Hex, above] }));
    expect(BigInt(UP.EV6.aboveCapPlain.receipt.logs[0].data)).toBe(above);
    expect(offsetsOf(UP.EV6.inputs.plainAboveCap, H)).toEqual([]);
  });
  it("an upto option without facilitatorAddress is refused", async () => {
    const o = structuredClone(f.option) as any;
    delete o.extra.facilitatorAddress;
    const doc = { ...documentOf(f), accepts: [o] };
    expect(uptoPermit2.advertise(doc, H, f.link, o)).toEqual(UP.facilitatorMissing.expect);
    expect(pairingOf(o)).toBeUndefined();
  });
});

// `recover` on the Permit2 pairings reads the transactions EV6 names. The settle and settleWithPermit calls are viem's
// encodings of the proxies' functions (x402 contracts/evm/src/x402ExactPermit2Proxy.sol, x402UptoPermit2Proxy.sol), and
// H is the files' (SHA-256 of "abc", FIPS 180-2).
const SETTLE_WITH_PERMIT_EXACT = [
  {
    type: "function",
    name: "settleWithPermit",
    stateMutability: "nonpayable",
    outputs: [],
    inputs: [
      {
        name: "permit2612",
        type: "tuple",
        components: [
          { name: "value", type: "uint256" },
          { name: "deadline", type: "uint256" },
          { name: "r", type: "bytes32" },
          { name: "s", type: "bytes32" },
          { name: "v", type: "uint8" },
        ],
      },
      ...SETTLE_EXACT[0].inputs,
    ],
  },
] as const;
const SETTLE_WITH_PERMIT_UPTO = [
  { ...SETTLE_WITH_PERMIT_EXACT[0], inputs: [SETTLE_WITH_PERMIT_EXACT[0].inputs[0], ...SETTLE_UPTO[0].inputs] },
] as const;

describe("recover on the Permit2 pairings", () => {
  const ref = { network: P2.EV6.reader.network as `eip155:${string}`, tx: P2.EV6.transaction as Hex, option: P2.fixed.option };
  const recoverRow = async (b: typeof exactPermit2 | typeof uptoPermit2, row: Permit2Row, ev: any, to: Hex) => {
    const calls: { to: string; data: string; block: string }[] = [];
    const got = await b.recover({ ...ref, network: ev.reader.network, tx: ev.transaction }, permit2Reader(row, ev, to, calls));
    return { got, calls };
  };

  it("EV6: each row's expectRecover, and the eth_calls recover makes for it", async () => {
    const names = rowsOf(
      Object.keys(P2.EV6).filter((k) => typeof P2.EV6[k] === "object" && P2.EV6[k] !== null && "expectRecover" in P2.EV6[k]),
      "x402-exact-eip155-permit2.json EV6's recover rows",
      { exact: 11 },
    );
    for (const name of names) {
      const row = P2.EV6[name];
      const { got, calls } = await recoverRow(exactPermit2, row, P2.EV6, EXACT_PERMIT2_PROXY);
      expect(got, row.case ?? name).toEqual(row.expectRecover);
      expect(calls, row.case ?? name).toEqual([P2.EV6.expectCall, P2.EV6.expectCallBefore].slice(0, row.calls));
    }
  });

  it("plantEmitter: a Transfer from another contract than the settle call's token gives no H", async () => {
    const { got, calls } = await recoverRow(exactPermit2, P2.plantEmitter, P2.EV6, EXACT_PERMIT2_PROXY);
    expect(got).toEqual(P2.plantEmitter.expectRecover);
    expect(calls).toHaveLength(P2.plantEmitter.calls);
  });

  it("EV6 upto: each row's expectRecover", async () => {
    for (const name of ["oneUnitUsed", "oneUnitUnused", "aboveCapPlain"]) {
      const { got, calls } = await recoverRow(uptoPermit2, UP.EV6[name], UP.EV6, UPTO_PERMIT2_PROXY);
      expect(got, UP.EV6[name].case).toEqual(UP.EV6[name].expectRecover);
      expect(calls, UP.EV6[name].case).toEqual([UP.EV6.expectCall, UP.EV6.expectCallBefore].slice(0, UP.EV6[name].calls));
    }
  });

  it("each pairing reads only its own proxy's calls: the exact settle is not the upto pairing's, nor the upto settle the exact pairing's", async () => {
    const asUpto = { ...UP.EV6.oneUnitUsed, input: "exactSettle" };
    const exactInput = { ...UP.EV6, inputs: { ...UP.EV6.inputs, exactSettle: P2.EV6.inputs.settle } };
    expect((await recoverRow(uptoPermit2, asUpto, exactInput, UPTO_PERMIT2_PROXY)).got).toEqual({ refused: true, code: "evm/no-permit2-settle" });
    const asExact = { ...P2.EV6.transferAt100, input: "uptoSettle" };
    const uptoInput = { ...P2.EV6, inputs: { ...P2.EV6.inputs, uptoSettle: UP.EV6.inputs.settle } };
    expect((await recoverRow(exactPermit2, asExact, uptoInput, EXACT_PERMIT2_PROXY)).got).toEqual({ refused: true, code: "evm/no-permit2-settle" });
  });

  it("settleWithPermit: the nonce is read after the EIP-2612 permit's five words", async () => {
    const p = await signed(exactPermit2, P2.fixed);
    const a = (p.payload as any).permit2Authorization;
    const input = encodeFunctionData({
      abi: SETTLE_WITH_PERMIT_EXACT,
      functionName: "settleWithPermit",
      args: [
        { value: BigInt(a.permitted.amount), deadline: BigInt(a.deadline), r: `0x${"11".repeat(32)}`, s: `0x${"22".repeat(32)}`, v: 27 },
        { permitted: { token: a.permitted.token, amount: BigInt(a.permitted.amount) }, nonce: BigInt(a.nonce), deadline: BigInt(a.deadline) },
        a.from,
        { to: a.witness.to, validAfter: BigInt(a.witness.validAfter) },
        (p.payload as any).signature,
      ],
    });
    expect(offsetsOf(input, H)).toEqual([4 + 7 * 32]);
    const ev = { ...P2.EV6, inputs: { ...P2.EV6.inputs, withPermit: input } };
    const { got, calls } = await recoverRow(exactPermit2, { ...P2.EV6.transferAt100, input: "withPermit" }, ev, EXACT_PERMIT2_PROXY);
    expect(got).toBe(H);
    expect(calls).toEqual([P2.EV6.expectCall, P2.EV6.expectCallBefore]);
  });

  // x402UptoPermit2Proxy.sol :89-96 (f8f83309): settleWithPermit(EIP2612Permit, PermitTransferFrom, uint256 amount,
  // address owner, Witness, bytes), so the nonce is argument word 7 and the owner word 10.
  it("upto settleWithPermit: the nonce is read after the EIP-2612 permit's five words, the owner after the settled amount", async () => {
    const p = await signed(uptoPermit2, UP.fixed);
    const a = (p.payload as any).permit2Authorization;
    const input = encodeFunctionData({
      abi: SETTLE_WITH_PERMIT_UPTO,
      functionName: "settleWithPermit",
      args: [
        { value: BigInt(a.permitted.amount), deadline: BigInt(a.deadline), r: `0x${"11".repeat(32)}`, s: `0x${"22".repeat(32)}`, v: 27 },
        { permitted: { token: a.permitted.token, amount: BigInt(a.permitted.amount) }, nonce: BigInt(a.nonce), deadline: BigInt(a.deadline) },
        1n,
        a.from,
        { to: a.witness.to, facilitator: a.witness.facilitator, validAfter: BigInt(a.witness.validAfter) },
        (p.payload as any).signature,
      ],
    });
    expect(offsetsOf(input, H)).toEqual([4 + 7 * 32]);
    const ev = { ...UP.EV6, inputs: { ...UP.EV6.inputs, withPermit: input } };
    const { got, calls } = await recoverRow(uptoPermit2, { ...UP.EV6.oneUnitUsed, input: "withPermit" }, ev, UPTO_PERMIT2_PROXY);
    expect(got).toBe(H);
    expect(calls).toEqual([UP.EV6.expectCall, UP.EV6.expectCallBefore]);
  });

  /** The exact proxy's `settle` of EV1's signed permit, with `nonce`, `owner` and `token` in place of its own. */
  const settleWith = async (nonce: bigint, owner?: Hex, token?: Hex) => {
    const p = await signed(exactPermit2, P2.fixed);
    const a = (p.payload as any).permit2Authorization;
    return encodeFunctionData({
      abi: SETTLE_EXACT,
      functionName: "settle",
      args: [
        { permitted: { token: token ?? a.permitted.token, amount: BigInt(a.permitted.amount) }, nonce, deadline: BigInt(a.deadline) },
        owner ?? a.from,
        { to: a.witness.to, validAfter: BigInt(a.witness.validAfter) },
        (p.payload as any).signature,
      ],
    });
  };
  /** Multicall3's `aggregate3` over the exact proxy, each call with its `allowFailure`. */
  const batch = (calls: [Hex, boolean][]) =>
    encodeFunctionData({
      abi: MULTICALL3,
      functionName: "aggregate3",
      args: [calls.map(([callData, allowFailure]) => ({ target: EXACT_PERMIT2_PROXY, allowFailure, callData }))],
    });

  it("a batch spending two permits with different nonces is ambiguous; the same call twice is one", async () => {
    const [h, h1] = [await settleWith(BigInt(H)), await settleWith(BigInt(H) ^ 1n)];
    const ev = { ...P2.EV6, inputs: { two: batch([[h, false], [h1, false]]), same: batch([[h, false], [h, false]]) } };
    const two = await recoverRow(exactPermit2, { ...P2.EV6.transferAt100, input: "two" }, ev, EXACT_PERMIT2_PROXY);
    expect(two).toEqual({ got: { refused: true, code: "evm/ambiguous" }, calls: [] });
    expect((await recoverRow(exactPermit2, { ...P2.EV6.transferAt100, input: "same" }, ev, EXACT_PERMIT2_PROXY)).got).toBe(H);
  });

  // x402's proxy settles only through Permit2: `_settle` refuses a zero amount and a zero owner and calls
  // `permitWitnessTransferFrom` (x402 contracts/evm/src/x402BasePermit2Proxy.sol :117-136, f8f83309), which uses the
  // owner's nonce and calls the permit token's `transferFrom(owner, to, amount)` (Uniswap permit2
  // src/SignatureTransfer.sol :51-68, cc56ad0f); an ERC-20 token emits `Transfer(from, to, value)` for every transfer
  // (EIP-20, "Transfer"). A transaction that only carries the call's bytes holds no such log.
  const used = P2.EV6.transferAt100;
  const fromWord = (a: string) => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}` as Hex;
  const OTHER_OWNER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Hex;
  const withLogs = (logs: EvmReceipt["logs"], input: string) => ({ ...used, receipt: { ...used.receipt, logs }, input });

  it("a copy of the settle call whose receipt holds no Transfer of its token from its owner is evm/no-permit2-settle, where status finds no transfer", async () => {
    const statusRef = (await referenceOf(exactPermit2, await signed(exactPermit2, P2.fixed))) as EvmRef;
    const payerTransfer = used.receipt.logs[0];
    const anything = encodeFunctionData({ abi: parseAbi(["function anything(bytes blob)"]), functionName: "anything", args: [P2.EV6.inputs.settle] });
    const settled = { address: EXACT_PERMIT2_PROXY, topics: [keccak256(toBytes("Settled()"))], data: "0x" as Hex };
    const ev = { ...P2.EV6, inputs: { ...P2.EV6.inputs, anything } };
    const rows: [string, Permit2Row][] = [
      ["the call's bytes sent in another transaction, with no logs", withLogs([], "settle")],
      ["the call's bytes inside another call's bytes argument", withLogs([], "anything")],
      [
        "beside a settlement of another owner's permit through the proxy",
        withLogs([{ ...payerTransfer, topics: [TRANSFER_TOPIC, fromWord(OTHER_OWNER), payerTransfer.topics[2]] }, settled], "settle"),
      ],
      ["with the owner's Transfer of another token", withLogs([{ ...payerTransfer, address: `0x${"ee".repeat(20)}` }], "settle")],
    ];
    for (const [name, row] of rows) {
      expect(await recoverRow(exactPermit2, row, ev, EXACT_PERMIT2_PROXY), name).toEqual({
        got: { refused: true, code: "evm/no-permit2-settle" },
        calls: [],
      });
    }
  });

  // Permit2's `invalidateUnorderedNonces(wordPos, mask)` sets the caller's bits and emits
  // `UnorderedNonceInvalidation(address indexed owner, uint256 word, uint256 mask)` (Uniswap permit2
  // src/SignatureTransfer.sol :129-134, src/interfaces/ISignatureTransfer.sol :19, cc56ad0f): the nonce reads used at
  // that block, and no permit is spent.
  it("the cancelling transaction of a permit, carrying the settle call with no Transfer from the owner, is evm/no-permit2-settle, though Permit2's bit is set in its block", async () => {
    const wordPos = BigInt(H) >> 8n;
    const mask = 1n << (BigInt(H) & 0xffn);
    expect(BigInt(used.nonceBitmap)).toBe(mask);
    const cancel = encodeFunctionData({
      abi: parseAbi(["function invalidateUnorderedNonces(uint256 wordPos, uint256 mask)"]),
      functionName: "invalidateUnorderedNonces",
      args: [wordPos, mask],
    });
    const invalidation = {
      address: PERMIT2,
      topics: [keccak256(toBytes("UnorderedNonceInvalidation(address,uint256,uint256)")), fromWord(P2.fixed.payer)],
      data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [wordPos, mask]),
    };
    const ev = { ...P2.EV6, inputs: { ...P2.EV6.inputs, cancel: cancel + P2.EV6.inputs.settle.slice(2) } };
    const got = await recoverRow(exactPermit2, withLogs([invalidation], "cancel"), ev, EXACT_PERMIT2_PROXY);
    expect(got).toEqual({ got: { refused: true, code: "evm/no-permit2-settle" }, calls: [] });
  });

  // Multicall3's `aggregate3` with `allowFailure` catches a failing call (mds1/multicall src/Multicall3.sol), so a
  // batch can carry a settle-shaped call that spent nothing.
  it("a settle call of another owner beside the settlement, with no Transfer from that owner, is not read: H", async () => {
    const statusRef = (await referenceOf(exactPermit2, await signed(exactPermit2, P2.fixed))) as EvmRef;
    const decoy = await settleWith(BigInt(H) ^ 1n, `0x${"dd".repeat(20)}`);
    const ev = { ...P2.EV6, inputs: { ...P2.EV6.inputs, decoy: batch([[await settleWith(BigInt(H)), false], [decoy, true]]) } };
    const row = { ...used, input: "decoy" };
    expect(await recoverRow(exactPermit2, row, ev, EXACT_PERMIT2_PROXY)).toEqual({ got: H, calls: [P2.EV6.expectCall, P2.EV6.expectCallBefore] });
  });

  it("a call with the settlement's nonce and owner but another token word, after the settlement in a batch, does not hide it: H", async () => {
    const statusRef = (await referenceOf(exactPermit2, await signed(exactPermit2, P2.fixed))) as EvmRef;
    const otherToken = await settleWith(BigInt(H), undefined, `0x${"ee".repeat(20)}`);
    const ev = { ...P2.EV6, inputs: { ...P2.EV6.inputs, after: batch([[await settleWith(BigInt(H)), false], [otherToken, true]]) } };
    const row = { ...used, input: "after" };
    expect(await recoverRow(exactPermit2, row, ev, EXACT_PERMIT2_PROXY)).toEqual({ got: H, calls: [P2.EV6.expectCall, P2.EV6.expectCallBefore] });
  });

  it("a malformed receipt is evm/unreadable: a block number below zero, or a log entry that is not a log", async () => {
    const rows: [string, Permit2Row][] = [
      ["block number -1", { ...used, receipt: { ...used.receipt, blockNumber: "-1" } }],
      ["a null log entry", withLogs([...used.receipt.logs, null as never], "settle")],
    ];
    for (const [name, row] of rows) {
      const got = await recoverRow(exactPermit2, row, P2.EV6, EXACT_PERMIT2_PROXY);
      expect(got, name).toEqual({ got: { refused: true, code: "evm/unreadable" }, calls: [] });
    }
  });

  it("reads the receipt, the transaction and Permit2's word at two blocks: at most four calls", async () => {
    const seen: string[] = [];
    const r = permit2Reader(P2.EV6.transferAt100, P2.EV6, EXACT_PERMIT2_PROXY, []);
    const counted: EvmReader = {
      ...UNSERVED_EVM,
      network: r.network,
      receipt: async (h) => (seen.push("receipt"), r.receipt(h)),
      blockNumber: async (t) => (seen.push("blockNumber"), r.blockNumber(t)),
      transaction: async (h) => (seen.push("transaction"), r.transaction(h)),
      call: async (to, data, block) => (seen.push("call"), r.call(to, data, block)),
    };
    expect(await exactPermit2.recover(ref, counted)).toBe(H);
    expect(seen).toEqual(["receipt", "transaction", "call", "call"]);
  });

  it("a reader for another network, or an input or reader that is not an object, is evm/wrong-reader, with nothing read", async () => {
    const reader = permit2Reader(P2.EV6.transferAt100, P2.EV6, EXACT_PERMIT2_PROXY, []);
    const wrong = { refused: true, code: "evm/wrong-reader" };
    expect(await exactPermit2.recover({ ...ref, network: "eip155:1" }, reader)).toEqual(wrong);
    expect(await exactPermit2.recover(null as never, reader)).toEqual(wrong);
    expect(await uptoPermit2.recover(ref, null as never)).toEqual(wrong);
  });
});

describe("x402-exact-eip155-erc7710.json and x402-exact-eip155-erc7710-salt.json", () => {
  const f: Fixed = ES.fixed;
  const L = ES.fixed.leaf;
  const delegationTypes = {
    Delegation: [
      { name: "delegate", type: "address" },
      { name: "delegator", type: "address" },
      { name: "authority", type: "bytes32" },
      { name: "caveats", type: "Caveat[]" },
      { name: "salt", type: "uint256" },
    ],
    Caveat: [
      { name: "enforcer", type: "address" },
      { name: "terms", type: "bytes" },
    ],
  } as const;
  const delegationAbi = [
    {
      type: "tuple[]",
      components: [
        { name: "delegate", type: "address" },
        { name: "delegator", type: "address" },
        { name: "authority", type: "bytes32" },
        {
          name: "caveats",
          type: "tuple[]",
          components: [
            { name: "enforcer", type: "address" },
            { name: "terms", type: "bytes" },
            { name: "args", type: "bytes" },
          ],
        },
        { name: "salt", type: "uint256" },
        { name: "signature", type: "bytes" },
      ],
    },
  ] as const;
  const encode = (ds: any[]) =>
    encodeAbiParameters(delegationAbi, [ds.map((d) => ({ ...d, salt: BigInt(d.salt) }))]) as Hex;
  const leafMessage = { ...L, salt: BigInt(L.salt) };
  const sign = () =>
    privateKeyToAccount(f.payerKey).signTypedData({
      domain: ES.fixed.delegationDomain,
      types: delegationTypes,
      primaryType: "Delegation",
      message: leafMessage,
    });
  async function payment(context: Hex, manager: Hex): Promise<PaymentPayload> {
    const u = await unsigned(exactErc7710Salt, f);
    if (u.request.kind !== "erc7710") throw new Error("kind");
    expect(u.request.salt).toBe(H);
    const complete = u.complete as (d: { delegationManager: Hex; permissionContext: Hex; delegator: Hex }) => PaymentPayload | { refused: true; code: string };
    const p = complete({ delegationManager: manager, permissionContext: context, delegator: f.payer });
    if ("refused" in p) throw new Error(p.code);
    return p;
  }

  it("EV8: the leaf's struct hash, digest and signature; the 672-byte context", async () => {
    expect(hashStruct({ data: leafMessage, primaryType: "Delegation", types: delegationTypes })).toBe(ES.EV8.expectStructHash);
    expect(domainSeparator({ domain: ES.fixed.delegationDomain })).toBe(ES.EV8.expectDomainHash);
    expect(
      hashTypedData({ domain: ES.fixed.delegationDomain, types: delegationTypes, primaryType: "Delegation", message: leafMessage }),
    ).toBe(ES.EV8.expectDigest);
    const signature = await sign();
    expect(signature).toBe(ES.EV8.expectSignature);
    const ctx = encode([{ ...L, signature }]);
    expect((ctx.length - 2) / 2).toBe(ES.EV8.expectContextBytes);
    expect(sha256(ctx)).toBe(ES.EV8.expectContextSha256);
  });
  // EV7's and EV8's expectPayload are x402 v2's PaymentPayload written by hand (x402 751590a2,
  // specs/x402-specification-v2.md §5.2.1, specs/schemes/exact/scheme_exact_evm.md L243-280): the ERC-7710 payload, then
  // the document's extensions, echoed. complete's payment is held to each whole, as JSON text.
  const envelope = (manager: Hex, context: Hex) => ({
    x402Version: 2,
    resource: f.resource,
    accepted: f.option,
    payload: { delegationManager: manager, permissionContext: context, delegator: f.payer },
    extensions: documentOf(f).extensions,
  });
  it("EV8: pairingOfPayment names the level; complete gives x402's PaymentPayload; bound gives H at the salt level and refuses another manager", async () => {
    const ctx = encode([{ ...L, signature: ES.EV8.expectSignature }]);
    const p = await payment(ctx, ES.fixed.delegationManager);
    expect(JSON.stringify(ES.EV8.expectPayload)).toBe(JSON.stringify(envelope(ES.fixed.delegationManager, ctx)));
    expect(JSON.stringify(p)).toBe(JSON.stringify(ES.EV8.expectPayload));
    expect(pairingOfPayment(p)).toBe(ES.EV8.expectPairingOfPayment);
    expect(await exactErc7710Salt.bound(p)).toBe(ES.EV8.expectBound);
    const other = await payment(ctx, ES.EV8.otherManager.manager);
    expect(pairingOfPayment(other)).toBe(ES.EV8.otherManager.expectPairingOfPayment);
    expect(await exactErc7710Salt.bound(other)).toEqual(ES.EV8.otherManager.expectSaltBound);
    expect(await exactErc7710Salt.bound(await payment(ES.EV8.emptyContext.context, ES.fixed.delegationManager))).toEqual(
      ES.EV8.emptyContext.expect,
    );
    for (const c of rowsOf(ES.EV8.malformedContext.cases, "x402-exact-eip155-erc7710-salt.json EV8.malformedContext.cases")) {
      expect(await exactErc7710Salt.bound(await payment(c, ES.fixed.delegationManager))).toEqual(ES.EV8.malformedContext.expect);
    }
  });
  it("EV8: a delegation through the reference manager is the salt level only where its leaf salt is the echoed H", async () => {
    const message = { ...leafMessage, salt: BigInt(ES.EV8.stockSalt.salt) };
    const signature = await privateKeyToAccount(f.payerKey).signTypedData({
      domain: ES.fixed.delegationDomain,
      types: delegationTypes,
      primaryType: "Delegation",
      message,
    });
    const stock = await payment(encode([{ ...L, salt: ES.EV8.stockSalt.salt, signature }]), ES.fixed.delegationManager);
    expect(pairingOfPayment(stock)).toBe(ES.EV8.stockSalt.expectPairingOfPayment);
    const bare = structuredClone(stock);
    delete bare.extensions;
    expect(pairingOfPayment(bare)).toBe(ES.EV8.stockSalt.withoutExtension.expectPairingOfPayment);
    // The same payment with its leaf salt H is the salt level.
    expect(pairingOfPayment(await payment(encode([{ ...L, signature: ES.EV8.expectSignature }]), ES.fixed.delegationManager))).toBe(
      ES.EV8.expectPairingOfPayment,
    );
  });
  it("EV7: complete gives x402's PaymentPayload; the unsigned level reads H from the echoed extension, and its record claims nothing", async () => {
    const ctx = encode([{ ...L, signature: ES.EV8.expectSignature }]);
    const p = await payment(ctx, ERC7710.EV7.otherManager);
    expect(JSON.stringify(ERC7710.EV7.expectPayload)).toBe(JSON.stringify(envelope(ERC7710.EV7.otherManager, ctx)));
    expect(JSON.stringify(p)).toBe(JSON.stringify(ERC7710.EV7.expectPayload));
    expect(pairingOfPayment(p)).toBe(ERC7710.EV7.expectPairingOfPayment);
    expect(await exactErc7710.bound(p)).toBe(ERC7710.EV7.expectBound);
    const bare = structuredClone(p);
    delete bare.extensions;
    expect(await exactErc7710.bound(bare)).toEqual(ERC7710.EV7.withoutExtension.expect);
    const ref = (await referenceOf(exactErc7710, p)) as Erc7710Ref;
    // The payer the read holds a transfer to the payee from: the payment's delegator.
    expect(ref.payer).toBe(((p.payload as any).delegator as string).toLowerCase());
    expect(ref.payee).toBe(ERC7710.EV7.expectReference.payee);
    expect(exactErc7710.claims).toBe(ERC7710.EV7.claims);
    expect(exactErc7710.data.coverage).toBe("none");
  });
  it("EV7: the unsigned level has a status on a named transaction and no authorizer, since no read of the chain alone ties a transfer to it", async () => {
    const ctx = encode([{ ...L, signature: ES.EV8.expectSignature }]);
    const p = await payment(ctx, ERC7710.EV7.otherManager);
    const ref = (await referenceOf(exactErc7710, p)) as EvmRef;
    expect("status" in exactErc7710).toBe(ERC7710.EV7.expectMembers.status);
    expect("authorizer" in exactErc7710).toBe(ERC7710.EV7.expectMembers.authorizer);
    expect(ref.search).toBeUndefined();
    expect(ref.bindingLog).toBeUndefined();
    expect(ref.authorization).toBeUndefined();
  });
  it("EV8: at the salt level, authorizer is the root delegation's delegator; the reference names no nonce record", async () => {
    const ctx = encode([{ ...L, signature: ES.EV8.expectSignature }]);
    const p = await payment(ctx, ES.fixed.delegationManager);
    expect(await exactErc7710Salt.authorizer(p)).toBe(L.delegator.toLowerCase());
    const root = { ...L, delegate: L.delegator, delegator: "0x2096" + "00".repeat(18), caveats: [], salt: "1", signature: "0x" };
    expect(await exactErc7710Salt.authorizer(await payment(encode([{ ...L, signature: ES.EV8.expectSignature }, root]), ES.fixed.delegationManager))).toBe(root.delegator);
    expect(await exactErc7710Salt.authorizer(await payment(ctx, ES.EV8.otherManager.manager))).toEqual(ES.EV8.otherManager.expectSaltBound);
    expect(((await referenceOf(exactErc7710Salt, p)) as EvmRef).authorization).toBeUndefined();
  });
  it("EV9: the event topic, its data words, and recover", async () => {
    expect(keccak256(toBytes(ES.EV9.eventSignature))).toBe(ES.EV9.expectTopic);
    expect(REDEEMED_DELEGATION_TOPIC).toBe(ES.EV9.expectTopic);
    const data = encodeAbiParameters([{ type: "tuple", components: delegationAbi[0].components }], [
      { ...L, salt: BigInt(L.salt), signature: ES.EV8.expectSignature },
    ]) as Hex;
    const words = Array.from({ length: 6 }, (_, i) => "0x" + data.slice(2 + 64 * i, 66 + 64 * i));
    expect(words).toEqual(ES.EV9.expectDataWords);
    const ctx = encode([{ ...L, signature: ES.EV8.expectSignature }]);
    const ref = (await referenceOf(exactErc7710Salt, await payment(ctx, ES.fixed.delegationManager))) as EvmRef;
    const topic = (a: string) => ("0x" + "00".repeat(12) + a.slice(2).toLowerCase()) as Hex;
    const receipt: FixtureReceipt = {
      status: 1,
      blockNumber: "100",
      logs: [
        { address: ES.fixed.delegationManager, topics: [REDEEMED_DELEGATION_TOPIC, topic(f.payer), topic(L.delegate)], data },
        { address: f.option.asset as Hex, topics: [TRANSFER_TOPIC, topic(f.payer), topic(f.option.payTo)], data: ("0x" + (10000).toString(16).padStart(64, "0")) as Hex },
      ],
    };
    const reader = readerFor(receipt, { network: "eip155:84532", finalized: "100", safe: "105" });
    const tx = ("0x" + "33".repeat(32)) as Hex;
    expect(await exactErc7710Salt.recover!({ network: "eip155:84532", tx, option: f.option }, reader)).toBe(ES.EV9.expectRecover);
  });
  // The payment presented on both ERC-7710 levels is the leaf delegation whole: its EIP-712 hash, EV8's struct hash for
  // L, which covers its caveats and, through its authority, the chain above it. A landed leaf with L's delegate,
  // delegator, authority and salt and another caveat is not the payment presented.
  it("presented: the leaf delegation whole, by its EIP-712 hash, on both levels", async () => {
    const signedLeaf = { ...L, signature: ES.EV8.expectSignature };
    const otherCaveat = { ...signedLeaf, caveats: [{ ...L.caveats[0], terms: "0x5678" }] };
    const tupleAbi = [{ type: "tuple", components: delegationAbi[0].components }] as const;
    const word = (a: string) => ("0x" + "00".repeat(12) + a.slice(2).toLowerCase()) as Hex;
    const redeemed = (d: typeof signedLeaf) => ({
      address: ES.fixed.delegationManager as Hex,
      topics: [REDEEMED_DELEGATION_TOPIC as Hex, word(f.payer), word(L.delegate)],
      data: encodeAbiParameters(tupleAbi as never, [{ ...d, salt: BigInt(d.salt) }] as never) as Hex,
    });
    const paid = { address: f.option.asset as Hex, topics: [TRANSFER_TOPIC as Hex, word(f.payer), word(f.option.payTo)], data: ("0x" + (10000).toString(16).padStart(64, "0")) as Hex };
    const T = ("0x" + "33".repeat(32)) as Hex;
    const ledger = (logs: EvmReceipt["logs"]) =>
      readerOf({ network: "eip155:84532", heads: { finalized: 140n, safe: 140n, latest: 150n }, time: (b) => 1_700_000_000n + b, txs: [{ hash: T, block: 110n, status: 1, logs }] });
    const query = { act: "payment", finality: "finalized" } as never;

    const salted = (await referenceOf(exactErc7710Salt, await payment(encode([signedLeaf]), ES.fixed.delegationManager))) as Erc7710Ref;
    expect(salted.presented).toEqual({ delegation: ES.EV8.expectStructHash });
    expect(await exactErc7710Salt.status(issuedAt(salted as never, 100n), ledger([redeemed(signedLeaf), paid]), query)).toMatchObject({ state: "settled", presented: "yes" });
    expect(await exactErc7710Salt.status(issuedAt(salted as never, 100n), ledger([redeemed(otherCaveat), paid]), query)).toMatchObject({ state: "settled", presented: "no" });

    // The level that signs no H: a leaf whose salt is not H, read in the transaction the caller names.
    const unsalted = { ...signedLeaf, salt: ES.plantLeafNotRoot.leafSalt };
    const named = { ...((await referenceOf(exactErc7710, await payment(encode([unsalted]), ES.fixed.delegationManager))) as Erc7710Ref), transaction: T, ...agreedBy(105n) };
    expect(named.presented).toEqual({
      delegation: hashStruct({ data: { ...unsalted, salt: BigInt(unsalted.salt) }, primaryType: "Delegation", types: delegationTypes }),
    });
    expect(await exactErc7710.status!(issuedAt(named as never, 100n), ledger([redeemed(unsalted), paid]), query)).toMatchObject({ state: "settled", presented: "yes" });
    expect(await exactErc7710.status!(issuedAt(named as never, 100n), ledger([redeemed({ ...otherCaveat, salt: unsalted.salt }), paid]), query)).toMatchObject({
      state: "settled",
      presented: "no",
    });
    // No redemption of the reference manager in the transaction: what was signed is not shown.
    expect(await exactErc7710.status!(issuedAt(named as never, 100n), ledger([paid]), query)).toMatchObject({ state: "settled", presented: "unshown" });
  });
  it("plantsEV9: each row's expectRecover, the rows' delegations L with the members each names changed", async () => {
    const A = ES.plantsEV9.accounts as Record<string, Hex>;
    const who = (n: string): Hex => (n === "payer" ? f.payer : n === "payTo" ? (f.option.payTo as Hex) : (A[n] ?? n) as Hex);
    const salt = (n: string): Hex => (n === "H" ? H : n === "H2" ? ES.plantsEV9.H2 : n) as Hex;
    const word = (a: string) => ("0x" + "00".repeat(12) + a.slice(2).toLowerCase()) as Hex;
    const tupleAbi = [{ type: "tuple", components: delegationAbi[0].components }] as const;
    type Log = { redeemed?: Record<string, string>; transfer?: { from: string; to: string } };
    for (const row of rowsOf(ES.plantsEV9.rows as { name: string; case: string; logs: Log[]; expectRecover: Hex }[], "plantsEV9's rows", { exact: 4 })) {
      const logs = row.logs.map((l) => {
        if (l.transfer !== undefined) {
          return { address: f.option.asset as Hex, topics: [TRANSFER_TOPIC as Hex, word(who(l.transfer.from)), word(who(l.transfer.to))], data: ("0x" + (10000).toString(16).padStart(64, "0")) as Hex };
        }
        const r = l.redeemed!;
        const d = { ...L, delegate: who(r["delegate"]!), delegator: who(r["delegator"]!), salt: BigInt(salt(r["salt"]!)), signature: ES.EV8.expectSignature };
        return {
          address: ES.fixed.delegationManager as Hex,
          topics: [REDEEMED_DELEGATION_TOPIC as Hex, word(who(r["rootDelegator"]!)), word(who(r["redeemer"]!))],
          data: encodeAbiParameters(tupleAbi as never, [d] as never) as Hex,
        };
      });
      const reader = readerFor({ status: 1, blockNumber: "100", logs }, { network: "eip155:84532", finalized: "100", safe: "105" });
      expect(await exactErc7710Salt.recover!({ network: "eip155:84532", tx: ("0x" + "44".repeat(32)) as Hex, option: f.option }, reader), row.case).toBe(row.expectRecover);
    }
  });
  it("reference on both levels refuses a presented accepted that is not the option it is given", async () => {
    const ctx = encode([{ ...L, signature: ES.EV8.expectSignature }]);
    for (const [b, manager] of [
      [exactErc7710Salt, ES.fixed.delegationManager],
      [exactErc7710, ERC7710.EV7.otherManager],
    ] as const) {
      const p = await payment(ctx, manager);
      const other = { ...p.accepted, maxTimeoutSeconds: p.accepted.maxTimeoutSeconds + 1 };
      expect([b.id, await b.reference(p, other)]).toEqual([b.id, { refused: true, code: "x402/accepted-not-option" }]);
      expect([b.id, "refused" in ((await b.reference(p, p.accepted)) as object)]).toEqual([b.id, false]);
    }
  });
  it("reference on both levels gives the position at issue the option states, and refuses an accepted whose position the buyer changed", async () => {
    const ctx = encode([{ ...L, signature: ES.EV8.expectSignature }]);
    const stated = { number: "69871048", hash: "0xd6e68ae65fe772fd62dc35fd7eafb4590598375916642db018ed825134fe50f4" };
    for (const [b, manager] of [
      [exactErc7710Salt, ES.fixed.delegationManager],
      [exactErc7710, ERC7710.EV7.otherManager],
    ] as const) {
      const bare = await payment(ctx, manager);
      const option = withPosition(bare.accepted, stated) as PaymentRequirements;
      const p = { ...bare, accepted: option };
      expect([b.id, ((await b.reference(p, option)) as { position?: unknown }).position]).toEqual([b.id, { number: 69871048n, hash: stated.hash }]);
      expect([b.id, await b.reference(bare, option)]).toEqual([b.id, { refused: true, code: "x402/accepted-not-option" }]);
      expect([b.id, await b.reference(p, bare.accepted)]).toEqual([b.id, { refused: true, code: "x402/accepted-not-option" }]);
    }
  });
  it("plant: the leaf's salt, never the root's", async () => {
    const root = { ...L, delegate: f.payer, delegator: "0x2096" + "00".repeat(18), caveats: [], salt: H, signature: "0x" };
    const leaf = { ...L, salt: ES.plantLeafNotRoot.leafSalt, signature: ES.EV8.expectSignature };
    const p = await payment(encode([leaf, root]), ES.fixed.delegationManager);
    expect(await exactErc7710Salt.bound(p)).toBe(ES.plantLeafNotRoot.expectBound);
    expect(await exactErc7710Salt.bound(p)).not.toBe(H);
  });
});

describe("x402-auth-capture-eip155-eip3009.json and x402-auth-capture-eip155-permit2.json", () => {
  const f: Fixed = A3.fixed;
  const x = f.option.extra as any;
  const info = (payer: Hex, salt: Hex): PaymentInfo => ({
    operator: x.captureAuthorizer,
    payer,
    receiver: f.option.payTo as Hex,
    token: f.option.asset as Hex,
    maxAmount: BigInt(f.option.amount),
    preApprovalExpiry: BigInt(f.now + f.option.maxTimeoutSeconds),
    authorizationExpiry: BigInt(x.captureDeadline),
    refundExpiry: BigInt(x.refundDeadline),
    minFeeBps: x.minFeeBps,
    maxFeeBps: x.maxFeeBps,
    feeReceiver: x.feeRecipient,
    salt,
  });

  // EV3's salt and hashes are eth-abi's and keccak's, from x402's salt commitment (scheme_auth_capture_evm.md L250-267
  // at x402 751590a2) and the escrow's getHash (AuthCaptureEscrow.sol L383-386 at commerce-payments 6b0a5ef3). viem
  // re-derives them here with abi.encode's words, and lcp's bindSalt and paymentHash are held to them.
  it("EV3: bindSalt, signatureNonce and the payment hash as the escrow's getHash gives them, bound and unbound; the two type hashes", () => {
    const esc = A3.EV3.escrow as Hex;
    const word = (t: string) => ({ type: t });
    const getHash = (payer: Hex, salt: Hex) =>
      keccak256(
        encodeAbiParameters(
          [word("uint256"), word("address"), word("bytes32")],
          [
            84532n,
            esc,
            keccak256(
              encodeAbiParameters(
                ["bytes32", "address", "address", "address", "address", "uint120", "uint48", "uint48", "uint48", "uint16", "uint16", "address", "uint256"].map(word),
                [
                  keccak256(
                    toBytes(
                      "PaymentInfo(address operator,address payer,address receiver,address token,uint120 maxAmount,uint48 preApprovalExpiry,uint48 authorizationExpiry,uint48 refundExpiry,uint16 minFeeBps,uint16 maxFeeBps,address feeReceiver,uint256 salt)",
                    ),
                  ),
                  x.captureAuthorizer,
                  payer,
                  f.option.payTo,
                  f.option.asset,
                  BigInt(f.option.amount),
                  f.now + f.option.maxTimeoutSeconds,
                  x.captureDeadline,
                  x.refundDeadline,
                  x.minFeeBps,
                  x.maxFeeBps,
                  x.feeRecipient,
                  BigInt(salt),
                ],
              ),
            ),
          ],
        ),
      );
    const salt = keccak256(
      encodeAbiParameters(
        [word("bytes32"), word("address"), word("address"), word("uint256")],
        [keccak256(toBytes("x402AuthCaptureSaltBinding(address receiverAuthorizer,address policy,uint256 saltNonce)")), x.receiverAuthorizer, ZERO, BigInt(H)],
      ),
    );
    expect(salt).toBe(A3.EV3.expectBindSalt);
    expect(getHash(ZERO, salt)).toBe(A3.EV3.bound.expectSignatureNonce);
    expect(getHash(f.payer, salt)).toBe(A3.EV3.bound.expectPaymentHash);
    expect(matches(getHash(ZERO, H), A3.EV3.unbound.expectSignatureNonce)).toBe(true);
    expect(matches(getHash(f.payer, H), A3.EV3.unbound.expectPaymentHash)).toBe(true);
    const s = bindSalt(x.receiverAuthorizer, ZERO, H) as Hex;
    expect(s).toBe(A3.EV3.expectBindSalt);
    expect(paymentHash(84532, esc, info(ZERO, s))).toBe(A3.EV3.bound.expectSignatureNonce);
    expect(paymentHash(84532, esc, info(f.payer, s))).toBe(A3.EV3.bound.expectPaymentHash);
    expect(matches(paymentHash(84532, esc, info(ZERO, H)) as string, A3.EV3.unbound.expectSignatureNonce)).toBe(true);
    expect(matches(paymentHash(84532, esc, info(f.payer, H)) as string, A3.EV3.unbound.expectPaymentHash)).toBe(true);
    // The unbound pair whole: eth-abi's and eth-utils' getHash with salt H (EV3.unbound.case); viem's words above
    // re-derive each, and paymentHash is held to each.
    expect(getHash(ZERO, H)).toBe(A3.EV3.unbound.expectSignatureNonce.whole);
    expect(getHash(f.payer, H)).toBe(A3.EV3.unbound.expectPaymentHash.whole);
    expect(paymentHash(84532, esc, info(ZERO, H))).toBe(A3.EV3.unbound.expectSignatureNonce.whole);
    expect(paymentHash(84532, esc, info(f.payer, H))).toBe(A3.EV3.unbound.expectPaymentHash.whole);
    expect(PAYMENT_INFO_TYPEHASH).toBe(A3.EV3.expectPaymentInfoTypeHash);
    expect(
      keccak256(
        toBytes(
          "PaymentInfo(address operator,address payer,address receiver,address token,uint120 maxAmount,uint48 preApprovalExpiry,uint48 authorizationExpiry,uint48 refundExpiry,uint16 minFeeBps,uint16 maxFeeBps,address feeReceiver,uint256 salt)",
        ),
      ),
    ).toBe(PAYMENT_INFO_TYPEHASH);
    expect(
      keccak256(toBytes("x402AuthCaptureSaltBinding(address receiverAuthorizer,address policy,uint256 saltNonce)")),
    ).toBe(SALT_BINDING_TYPEHASH);
  });
  // EV4's digest is eth-account's, over ReceiveWithAuthorization with EV3's signatureNonce, the authorization the
  // collector receives (ERC3009PaymentCollector.sol L42-50 at commerce-payments 6b0a5ef3). viem re-derives it from the
  // types written here, and build's typed data is held to it.
  it("EV4 eip3009: the receive authorization, its digest as written from the collector's call, its signature, bound and the reference", async () => {
    const written = {
      domain: { name: x.name, version: x.version, chainId: 84532, verifyingContract: f.option.asset },
      types: {
        ReceiveWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "ReceiveWithAuthorization",
      message: {
        from: f.payer,
        to: A3.EV4.expectTo,
        value: BigInt(f.option.amount),
        validAfter: 0n,
        validBefore: BigInt(f.now + f.option.maxTimeoutSeconds),
        nonce: A3.EV3.bound.expectSignatureNonce,
      },
    } as TypedDataDefinition;
    expect(hashTypedData(written)).toBe(A3.EV4.expectDigest);
    expect(await privateKeyToAccount(f.payerKey).signTypedData(written)).toBe(A3.EV4.expectSignature);
    expect(pairingOf(f.option)).toBe("x402/auth-capture/eip155/eip3009");
    const u = await unsigned(authCaptureEip3009, f);
    if (u.request.kind !== "eip712") throw new Error("kind");
    const td = u.request.typedData as any;
    // The request carries the preimage of its nonce: the PaymentInfo (payer the zero address) and the escrow.
    expect(paymentHash(84532, u.request.escrow!, u.request.paymentInfo!)).toBe(A3.EV3.bound.expectSignatureNonce);
    expect(td.primaryType).toBe("ReceiveWithAuthorization");
    expect(td.message.to).toBe(A3.EV4.expectTo);
    expect(td.message.nonce).toBe(A3.EV3.bound.expectSignatureNonce);
    expect(hashTypedData(td)).toBe(A3.EV4.expectDigest);
    expect(
      matches(
        keccak256(
          toBytes("ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"),
        ),
        A3.EV4.expectTypeHash,
      ),
    ).toBe(true);
    const p = await signed(authCaptureEip3009, f);
    expect((p.payload as any).signature).toBe(A3.EV4.expectSignature);
    expect((p.payload as any).saltNonce).toBe(H);
    expect((p.payload as any).salt).toBe(A3.EV3.expectBindSalt);
    expect(await authCaptureEip3009.bound(p)).toBe(A3.EV4.expectBound);
    const ref = (await referenceOf(authCaptureEip3009, p)) as AuthCaptureRef;
    expect([ref.escrow, ref.event, ref.paymentId]).toEqual([A3.EV3.escrow.toLowerCase(), PAYMENT_AUTHORIZED_TOPIC, A3.EV3.bound.expectPaymentHash]);
    expect(ref.signatureNonce).toBe(A3.EV3.bound.expectSignatureNonce);
    expect(await transferDigest({ from: f.payer, to: ESCROW["v1.1"].eip3009Collector, value: 10000n })).toBe(A3.EV4.expectTransferDigest);
    expect([ref.scheme, ref.asset, ref.expiry]).toEqual(["eip3009", f.option.asset.toLowerCase(), String(f.now + f.option.maxTimeoutSeconds)]);
    expect(await authCaptureEip3009.authorizer(p)).toBe(f.payer.toLowerCase());
  });
  // EV4's permit2 digest is eth-account's, over Permit2's PermitTransferFrom (Uniswap/permit2 cc56ad0f, PermitHash.sol
  // and EIP712.sol) with the permit the v1.1 Permit2 collector spends (commerce-payments 6b0a5ef3,
  // Permit2PaymentCollector.sol L43-48). viem re-derives it from the types written here, and build's typed data is held
  // to it.
  it("EV4 permit2: the collector's PermitTransferFrom, its digest as written from the collector's call, bound and the escrow search", async () => {
    const g: Fixed = AP.fixed;
    const written = {
      domain: { name: "Permit2", chainId: 84532, verifyingContract: "0x000000000022D473030F116dDEE9F6B43aC78BA3" },
      types: {
        TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
        PermitTransferFrom: [
          { name: "permitted", type: "TokenPermissions" },
          { name: "spender", type: "address" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint256" },
        ],
      },
      primaryType: "PermitTransferFrom",
      message: {
        permitted: { token: g.option.asset, amount: BigInt(g.option.amount) },
        spender: AP.EV4.expectSpender,
        nonce: BigInt(A3.EV3.bound.expectSignatureNonce),
        deadline: BigInt(g.now + g.option.maxTimeoutSeconds),
      },
    } as TypedDataDefinition;
    expect(hashTypedData(written)).toBe(AP.EV4.expectDigest);
    expect(pairingOf(g.option)).toBe("x402/auth-capture/eip155/permit2");
    const u = await unsigned(authCapturePermit2, g);
    if (u.request.kind !== "eip712") throw new Error("kind");
    expect(u.request.typedData.primaryType).toBe("PermitTransferFrom");
    expect(paymentHash(84532, u.request.escrow!, u.request.paymentInfo!)).toBe(A3.EV3.bound.expectSignatureNonce);
    expect((u.request.typedData.message as any).spender).toBe(AP.EV4.expectSpender);
    expect(hashTypedData(u.request.typedData as TypedDataDefinition)).toBe(AP.EV4.expectDigest);
    const p = await signed(authCapturePermit2, g);
    expect(await authCapturePermit2.bound(p)).toBe(AP.EV4.expectBound);
    const ref = (await referenceOf(authCapturePermit2, p)) as AuthCaptureRef;
    expect([ref.escrow, ref.event, ref.paymentId]).toEqual(AP.EV4.expectSearch.topics.length === 2 ? [AP.EV4.expectSearch.address.toLowerCase(), ...AP.EV4.expectSearch.topics] : []);
    // The option's PaymentInfo terms are the eip3009 file's, so the signed nonce is that file's signatureNonce.
    expect([ref.scheme, ref.signatureNonce, ref.expiry]).toEqual(["permit2", A3.EV3.bound.expectSignatureNonce, String(g.now + g.option.maxTimeoutSeconds)]);
    expect(await authCapturePermit2.authorizer(p)).toBe(g.payer.toLowerCase());
  });
  it("EV5: the escrow topics are the events' signatures", () => {
    for (const k of ["paymentAuthorized", "paymentChargedV11", "paymentChargedV10"] as const) {
      expect(keccak256(toBytes(A3.EV5.signatures[k]))).toBe(A3.EV5[k]);
    }
    expect(PAYMENT_AUTHORIZED_TOPIC).toBe(A3.EV5.paymentAuthorized);
    expect(ESCROW["v1.1"].chargedTopic).toBe(A3.EV5.paymentChargedV11);
    expect(ESCROW["v1.0"].chargedTopic).toBe(A3.EV5.paymentChargedV10);
  });
  // EV6: recover over the escrow's events, their data encoded by viem from the events' signatures (EV5).
  it("EV6: recover gives the PaymentInfo.salt of the escrow's one event through the scheme's collector", async () => {
    const d = ESCROW["v1.1"];
    const INFO = "(address,address,address,address,uint120,uint48,uint48,uint48,uint16,uint16,address,uint256)";
    const after = {
      PaymentAuthorized: parseAbiParameters(`${INFO}, uint256, address`),
      PaymentCharged: parseAbiParameters(`${INFO}, uint256, address, uint256, address`),
    } as const;
    const tuple = (salt: Hex) => {
      const i = info(f.payer, salt);
      return [i.operator, i.payer, i.receiver, i.token, i.maxAmount, Number(i.preApprovalExpiry), Number(i.authorizationExpiry), Number(i.refundExpiry), i.minFeeBps, i.maxFeeBps, i.feeReceiver, BigInt(i.salt)] as const;
    };
    type Row = { case?: string; logs: { event?: "PaymentCharged"; salt: "bound" | "H"; collector: "eip3009" | "permit2" }[]; expectRecover: unknown };
    const receiptOf = (row: Row): FixtureReceipt => ({
      status: 1,
      blockNumber: "100",
      logs: row.logs.map((l) => {
        const salt = l.salt === "bound" ? (A3.EV3.expectBindSalt as Hex) : H;
        const collector = l.collector === "eip3009" ? d.eip3009Collector : d.permit2Collector;
        const event = l.event ?? "PaymentAuthorized";
        const values = event === "PaymentCharged" ? [tuple(salt), 10_000n, collector, 0n, ZERO] : [tuple(salt), 10_000n, collector];
        return {
          address: d.escrow,
          topics: [event === "PaymentCharged" ? d.chargedTopic : PAYMENT_AUTHORIZED_TOPIC, A3.EV3.bound.expectPaymentHash],
          data: encodeAbiParameters(after[event] as never, values as never) as Hex,
        };
      }),
    });
    const recover = (b: typeof authCaptureEip3009 | typeof authCapturePermit2, row: Row, calls: unknown[] = []) =>
      b.recover({ network: A3.EV6.reader.network, tx: A3.EV6.transaction, option: f.option }, readerFor(receiptOf(row), A3.EV6.reader, undefined, calls as never));
    for (const name of ["authorized", "charged", "unbound", "otherCollector", "twoSalts"] as const) {
      const row = A3.EV6[name] as Row;
      const calls: unknown[] = [];
      expect(await recover(authCaptureEip3009, row, calls), row.case ?? name).toEqual(row.expectRecover);
      expect(calls, row.case ?? name).toEqual([]);
    }
    // The Permit2 pairing reads its own collector's events: the EIP-3009 collector's are none of its.
    expect(await recover(authCapturePermit2, A3.EV6.otherCollector)).toEqual(A3.EV6.authorized.expectRecover);
    expect(await recover(authCapturePermit2, A3.EV6.authorized)).toEqual(A3.EV6.otherCollector.expectRecover);
    // An option that names no deployment of the escrow: nothing is read.
    const esc = structuredClone(f.option) as any;
    esc.extra.authCaptureEscrow = A3.escrowNotCanonical.authCaptureEscrow;
    expect(await authCaptureEip3009.recover({ network: A3.EV6.reader.network, tx: A3.EV6.transaction, option: esc }, readerFor(null, A3.EV6.reader))).toEqual({
      refused: true,
      code: "evm/wrong-reader",
    });
  });
  // The escrow records a deposit as one event naming one amount to its PaymentInfo.receiver (x402-auth-capture-eip155.md
  // rule 11): EV6's `authorized` event, landed at block 110, is the deposit, its receiver the option's payTo.
  it("EV6 status: the authorized event's deposit names the PaymentInfo's receiver, the option's payTo, as its beneficiary, and the escrow that logs it as its contract", async () => {
    const d = ESCROW["v1.1"];
    const i = info(f.payer, A3.EV3.expectBindSalt as Hex);
    const values = [
      [i.operator, i.payer, i.receiver, i.token, i.maxAmount, Number(i.preApprovalExpiry), Number(i.authorizationExpiry), Number(i.refundExpiry), i.minFeeBps, i.maxFeeBps, i.feeReceiver, BigInt(i.salt)],
      10_000n,
      d.eip3009Collector,
    ];
    const INFO = "(address,address,address,address,uint120,uint48,uint48,uint48,uint16,uint16,address,uint256)";
    const log = {
      address: d.escrow,
      topics: [PAYMENT_AUTHORIZED_TOPIC, A3.EV3.bound.expectPaymentHash],
      data: encodeAbiParameters(parseAbiParameters(`${INFO}, uint256, address`) as never, values as never) as Hex,
    };
    const ref = (await referenceOf(authCaptureEip3009, await signed(authCaptureEip3009, f))) as AuthCaptureRef;
    const T = ("0x" + "44".repeat(32)) as Hex;
    const ledger = readerOf({
      network: "eip155:84532",
      heads: { finalized: 140n, safe: 140n, latest: 150n },
      time: (b) => 1_700_000_000n + b,
      txs: [{ hash: T, block: 110n, status: 1, logs: [log] }],
      call: () => ("0x" + "00".repeat(31) + "01") as Hex,
    });
    const answer = await authCaptureEip3009.status!(issuedAt(ref as never, 100n), ledger, { act: "payment", finality: "finalized" } as never);
    const payTo = (f.option.payTo as string).toLowerCase();
    expect(answer).toMatchObject({ state: "settled", moved: [{ to: payTo, contract: d.escrow.toLowerCase(), beneficiary: payTo, amount: "10000" }] });
  });
  it("EV3 unbound: build with an option whose extra names no receiverAuthorizer signs the payer-agnostic hash of salt H", async () => {
    const unbound = structuredClone(f.option) as any;
    delete unbound.extra.receiverAuthorizer;
    const u = await unsigned(authCaptureEip3009, f, unbound);
    if (u.request.kind !== "eip712") throw new Error("kind");
    expect((u.request.typedData.message as any).nonce).toBe(A3.EV3.unbound.expectSignatureNonce.whole);
  });
  it("plant: a signed nonce committing to another salt is not this payment", async () => {
    const p = (await signed(authCaptureEip3009, f)) as any;
    const unboundNonce = paymentHash(84532, A3.EV3.escrow, info(ZERO, H));
    p.payload.authorization.nonce = unboundNonce;
    expect(await authCaptureEip3009.bound(p)).toEqual(A3.plantNonceNotPayment.expect);
  });
  it("the auth-capture refusals: salt-not-bound, salt-malformed, escrow-not-canonical, flow-not-carried", async () => {
    const p = (await signed(authCaptureEip3009, f)) as any;
    const q = structuredClone(p);
    q.payload.salt = H;
    expect(await authCaptureEip3009.bound(q)).toEqual(A3.saltNotBound.expect);
    const r = structuredClone(p);
    r.payload.salt = A3.saltMalformed.salt;
    expect(await authCaptureEip3009.bound(r)).toEqual(A3.saltMalformed.expect);
    const doc = documentOf(f);
    const esc = structuredClone(f.option) as any;
    esc.extra.authCaptureEscrow = A3.escrowNotCanonical.authCaptureEscrow;
    expect(authCaptureEip3009.advertise({ ...doc, accepts: [esc] }, H, f.link, esc)).toEqual(A3.escrowNotCanonical.expect);
    const auto = structuredClone(f.option) as any;
    auto.extra.autoCapture = true;
    expect(authCaptureEip3009.advertise({ ...doc, accepts: [auto] }, H, f.link, auto)).toEqual(A3.autoCapture.expect);
  });
});

// A presented payment whose `accepted` is not the option `reference` is given answers another option, whose payee the
// read would not test: x402/accepted-not-option, x402's one code for it on every family.
describe("reference refuses a presented accepted that is not the option it is given", () => {
  it("on the Permit2, upto and auth-capture pairings", async () => {
    for (const [b, f] of [
      [exactPermit2, P2.fixed],
      [uptoPermit2, UP.fixed],
      [authCaptureEip3009, A3.fixed],
      [authCapturePermit2, AP.fixed],
    ] as const) {
      const p = await signed(b as { build: typeof exactPermit2.build }, f);
      const other = { ...p.accepted, maxTimeoutSeconds: p.accepted.maxTimeoutSeconds + 1 };
      expect([b.id, await b.reference(p, other)]).toEqual([b.id, { refused: true, code: "x402/accepted-not-option" }]);
      expect([b.id, "refused" in (await b.reference(p, p.accepted))]).toEqual([b.id, false]);
    }
  });

  // The position at issue is a member of the option like any other (read-status rule 4): `reference` takes it from the
  // option it is given, the seller's, as a block number and that block's hash, and an `accepted` whose position the
  // buyer changed, dropped or added is another option.
  it("on the Permit2, upto and auth-capture pairings, gives the option's position at issue and refuses an accepted whose position the buyer changed", async () => {
    const stated = { number: "69871048", hash: "0xd6e68ae65fe772fd62dc35fd7eafb4590598375916642db018ed825134fe50f4" };
    const later = { number: "23904052", hash: `0x${"7c".repeat(32)}` };
    for (const [b, f] of [
      [exactPermit2, P2.fixed],
      [uptoPermit2, UP.fixed],
      [authCaptureEip3009, A3.fixed],
      [authCapturePermit2, AP.fixed],
    ] as const) {
      const option = withPosition(f.option as PaymentRequirements, stated) as PaymentRequirements;
      const p = await signed(b as { build: typeof exactPermit2.build }, f, option);
      expect([b.id, p.accepted]).toEqual([b.id, option]);
      const ref = (await b.reference(p, option)) as { position?: unknown };
      expect([b.id, ref.position]).toEqual([b.id, { number: 69871048n, hash: stated.hash }]);
      // The buyer's accepted states another position, none, or one the option does not state.
      const changed = withPosition(f.option as PaymentRequirements, later) as PaymentRequirements;
      expect([b.id, await b.reference({ ...p, accepted: changed }, option)]).toEqual([b.id, { refused: true, code: "x402/accepted-not-option" }]);
      expect([b.id, await b.reference({ ...p, accepted: f.option as PaymentRequirements }, option)]).toEqual([b.id, { refused: true, code: "x402/accepted-not-option" }]);
      expect([b.id, await b.reference(p, f.option as PaymentRequirements)]).toEqual([b.id, { refused: true, code: "x402/accepted-not-option" }]);
      // The option the reference is given, the seller's, is the source: its position, never the payment's.
      expect([b.id, ((await b.reference({ ...p, accepted: changed }, changed)) as { position?: unknown }).position]).toEqual([b.id, { number: 23904052n, hash: later.hash }]);
    }
  });
});

describe("every reference is JSON", () => {
  it("round-trips each breadth pairing's reference through JSON unchanged", async () => {
    const refs = [
      await referenceOf(exactPermit2, await signed(exactPermit2, P2.fixed)),
      await referenceOf(uptoPermit2, await signed(uptoPermit2, UP.fixed)),
      await referenceOf(authCaptureEip3009, await signed(authCaptureEip3009, A3.fixed)),
      await referenceOf(authCapturePermit2, await signed(authCapturePermit2, AP.fixed)),
    ];
    for (const r of refs) {
      expect("refused" in (r as object)).toBe(false);
      expect(JSON.parse(JSON.stringify(r))).toEqual(r);
    }
  });
});

describe("the records", () => {
  it("claims and coverage per pairing", () => {
    for (const b of [exactPermit2, uptoPermit2, exactErc7710Salt, authCaptureEip3009, authCapturePermit2]) {
      expect(b.claims).toBe(true);
      expect(b.data.coverage).toBe("full");
    }
    expect(exactErc7710.claims).toBe(false);
    // At coverage none the record says an account signed the agreement, never the buyer.
    expect(exactErc7710.data.proves.startsWith("An account signed an agreement transaction")).toBe(true);
    expect(exactErc7710.data.proves).not.toContain("buyer signed");
    expect(exactErc7710Salt.recover).toBeDefined();
    for (const b of [exactPermit2, uptoPermit2]) {
      expect(b.recover, b.id).toBeDefined();
      expect(b.pattern.zeroPartyRecoverable, b.id).toBe(true);
    }
  });
});

// Each breadth file's agreedRefusals rows, run from the rows' own inputs: a choice that is not an object is x402/not-v2
// at build, and a permitted that is not an object or a list of objects is evm/field-malformed at permit2TypedData, over
// EV1's other inputs.
describe("each breadth file's agreedRefusals rows", () => {
  const files = [
    ["x402-exact-eip155-permit2.json", P2, exactPermit2],
    ["x402-exact-eip155-erc7710.json", ERC7710, exactErc7710],
    ["x402-exact-eip155-erc7710-salt.json", ES, exactErc7710Salt],
    ["x402-upto-eip155-permit2.json", UP, uptoPermit2],
    ["x402-auth-capture-eip155-eip3009.json", A3, authCaptureEip3009],
    ["x402-auth-capture-eip155-permit2.json", AP, authCapturePermit2],
  ] as const;
  type Row = { case: string; choice?: unknown; permitted?: unknown; expect: string };
  for (const [name, file, pairing] of files) {
    const rows = file.agreedRefusals.rows as Row[];
    it(`${name}: build refuses a null choice and a string choice`, async () => {
      const built = rowsOf(rows.filter((r) => "choice" in r), `${name} agreedRefusals.rows, the rows with a choice`, { exact: 2 });
      expect(built.map((r) => r.choice)).toEqual([null, "x"]);
      for (const r of built) {
        expect(await pairing.build(r.choice as never, file.fixed.H as AtrHash), r.case).toEqual({ refused: true, code: r.expect });
      }
    });
  }

  it("x402-exact-eip155-permit2.json: permit2TypedData refuses a permitted of null, [null] and 42", () => {
    const rows = rowsOf(P2.agreedRefusals.rows as Row[], "x402-exact-eip155-permit2.json agreedRefusals.rows", {
      exact: 3,
      keep: ["the rows with a permitted", (r) => "permitted" in r],
      leave: ["the rows with a choice, which the build test above runs", (r) => "choice" in r],
    });
    expect(rows.map((r) => r.permitted)).toEqual([null, [null], 42]);
    const base = {
      chainId: 84532,
      spender: P2.EV1.expectSpender as Hex,
      nonce: BigInt(P2.EV1.expectNonceDecimal),
      deadline: BigInt(P2.EV1.expectDeadline),
    };
    const good = permit2TypedData({ ...base, permitted: { token: P2.fixed.option.asset as Hex, amount: 10000n } });
    expect("refused" in good).toBe(false);
    for (const r of rows) {
      expect(permit2TypedData({ ...base, permitted: r.permitted as never }), r.case).toEqual({ refused: true, code: r.expect });
    }
  });
});
