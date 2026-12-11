// The session and subscription pairings against their vector files. Every expected value is the files', computed
// or read from Tempo Moderato; viem 2.57.4 is the independent tool for EIP-712, signatures, RLP and keccak.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  fromRlp,
  getAddress,
  hashTypedData,
  isAddress,
  keccak256,
  parseAbi,
  parseSignature,
  recoverAddress,
  serializeCompactSignature,
  signatureToCompactSignature,
  toBytes,
  toFunctionSelector,
  toHex,
  toRlp,
  type Hex as ViemHex,
} from "viem";
import { p256 } from "@noble/curves/nist.js";
import { privateKeyToAccount, sign } from "viem/accounts";
import { Abis as TempoAbis, Transaction as TempoTransaction } from "viem/tempo";
import type { Json } from "../src/index.js";
// Transactions a local Tempo node with T14 active included, as recorded (tempo-t14-configurable.test.ts reads them).
import T14 from "./fixtures/tempo-t14-configurable.json" with { type: "json" };
import { TRANSFER_TOPIC, transferDigest, type EvmLog, type EvmReader } from "../src/evm.js";
import { KEY_AUTHORIZED_TOPIC } from "../src/internal/tempo.js";
import {
  challengeId,
  evmChannelId,
  evmSessionAuthorizationNonce,
  pairingsOf,
  place,
  sessionEvm,
  sessionResume,
  sessionStatus,
  sessionTempo,
  subscriptionTempo,
  type MppChallenge,
  type MppCredential,
  type SessionRef,
  type SessionUnsigned,
} from "../src/mpp.js";
import {
  ACCOUNT_KEYCHAIN,
  CHANNEL_CLOSED_V1_TOPIC,
  CHANNEL_CLOSED_V2_TOPIC,
  CHANNEL_OPENED_V1_TOPIC,
  CHANNEL_OPENED_V2_TOPIC,
  KEY_AUTHORIZATION_WITNESS_TOPIC,
  KEY_REVOKED_TOPIC,
  OPEN_V1_SELECTOR,
  OPEN_V2_SELECTOR,
  TIP20_CHANNEL_RESERVE,
  decodeKeyAuthorization,
  decodeTempoTx,
  encodeKeyAuthorization,
  expiringNonceHash,
  keyAuthorizationDigest,
  tempoChannelId,
  witnessRecover,
  type KeyAuthorizationUnsigned,
  type TempoKeyAuthorization,
} from "../src/tempo.js";
import { H, challenge, link, load, readerFor, topicOf, withBigints, wordOf } from "./mpp-fixtures.js";
import { viemRead } from "./eip155-tempo-mpp-split-oracle.js";
import { rowsOf } from "./rows.js";
import { issuedAt } from "./evm-blocks.js";
import { UNSERVED_EVM } from "./unserved.js";

const E = load("mpp-session-evm.json");
const T = load("mpp-session-tempo.json");
const U = load("mpp-subscription-tempo.json");
/** The file's buyer B6 row's presented payment. */
const b6 = (V: { buyer: { rows: { name: string; input: { presented: unknown } }[] } }) => V.buyer.rows.find((r) => r.name === "B6")!.input.presented as MppCredential;

const H2 = E.fixed.H2 as `0x${string}`;
const payer = privateKeyToAccount(E.fixed.payerKey);
const ZERO = "0x0000000000000000000000000000000000000000" as const;
const sha256 = (b: Uint8Array) => "0x" + createHash("sha256").update(b).digest("hex");
/** lcp's typed data as written, typed for viem: viem checks every address's EIP-55 spelling, so it signs only what lcp writes signable. */
const forViem = (td: unknown) => td as Parameters<typeof hashTypedData>[0];
const affix = (v: string, e: { prefix: string; suffix: string }) => {
  expect(v.startsWith(e.prefix), `${v} starts ${e.prefix}`).toBe(true);
  expect(v.endsWith(e.suffix), `${v} ends ${e.suffix}`).toBe(true);
};
const placed = (c: MppChallenge, h = H) =>
  (place([c], h, link, c, c.intent === "subscription" && c.method === "tempo" ? null : 0) as MppChallenge[])[0] as MppChallenge & { id: string };
const unsignedOf = (u: unknown) => {
  if (typeof u === "object" && u !== null && "refused" in u) throw new Error(JSON.stringify(u));
  return u as SessionUnsigned;
};
const num = (n: number | bigint) => (BigInt(n) === 0n ? "0x" : toHex(BigInt(n)));
const typeHash = (s: string) => keccak256(toBytes(s));
/**
 * EIP-2098's 64-byte form of a secp256k1 signature (viem's serializeCompactSignature). An ERC-1271 contract signature
 * has no fixed length either, so each `complete` takes a signature of 1 to 8192 bytes of hex.
 */
const compact = (s: ViemHex) => serializeCompactSignature(signatureToCompactSignature(parseSignature(s)));
const BAD_SIGNATURES = ["0x", `0x${"11".repeat(8193)}`] as const;
const malformed = { refused: true, code: "mpp/credential-malformed" };
/** A pairing's `reference` of a credential, with the challenge it echoes as the option the payment answers. */
const echoedRef =
  (reference: (c: MppCredential, option: MppChallenge) => Promise<unknown>) =>
  (c: MppCredential): Promise<unknown> =>
    reference(c, c.challenge as MppChallenge);
/** The query of a payment read at the final mark. */
const FINAL = { act: "payment", finality: "finalized" } as const;
/**
 * A read of the named transaction alone, which makes no search for H, and which no call moves on: no range left
 * (read-status rules 13 and 19).
 */
const PENDING = { state: "pending", reason: "search-incomplete", rangeLeft: false, foreign: [] };
/** A 65-byte secp256k1 signature, r ‖ s ‖ v with v 27 or 28. */
async function sig65(hash: ViemHex): Promise<ViemHex> {
  const s = await sign({ hash, privateKey: E.fixed.payerKey });
  return concat([s.r, s.s, toHex(Number(s.v), { size: 1 })]);
}

describe("mpp-session-evm.json", () => {
  const f = E.fixed;
  const ES = challenge("evm", "session", f.request);
  const ch = placed(ES);
  const deposit = BigInt(f.deposit);
  const build = async (credentialType: "authorization" | "permit2") =>
    unsignedOf(
      await sessionEvm.build({ challenge: ch, from: f.payer, now: f.now, deposit, credentialType, tokenDomain: f.tokenDomain }, H),
    );
  const voucherSig = async (u: SessionUnsigned, funded: ViemHex) => payer.signTypedData(forViem(u.voucher(funded)));

  it("ES1: the channel id, and viem's abi.encode agrees", () => {
    const c = { payer: f.payer, payee: f.recipient, token: f.usdc, salt: H, authorizedSigner: ZERO, escrow: f.escrow, chainId: f.chainId };
    expect(evmChannelId(c)).toBe(E.ES1.expectChannelId);
    const types = ["address", "address", "address", "bytes32", "address", "address", "uint256"].map((type) => ({ type }));
    expect(keccak256(encodeAbiParameters(types, [f.payer, f.recipient, f.usdc, H, ZERO, f.escrow, BigInt(f.chainId)]))).toBe(
      E.ES1.expectChannelId,
    );
    affix(evmChannelId({ ...c, salt: H2 }) as string, E.ES1.expectChannelIdH2);
    // ES1.expectChannelIdH2.whole is eth-abi's and eth-utils' computeChannelId with salt H2 (ES1's case); viem
    // re-derives it, and evmChannelId is held to it.
    expect(keccak256(encodeAbiParameters(types, [f.payer, f.recipient, f.usdc, H2, ZERO, f.escrow, BigInt(f.chainId)]))).toBe(
      E.ES1.expectChannelIdH2.whole,
    );
    expect(evmChannelId({ ...c, salt: H2 })).toBe(E.ES1.expectChannelIdH2.whole);
  });

  // ES2's calldata is eth-abi 6.0.0's approve(address,uint256) and draft-evm-session-00's open(address payee, address
  // token, uint128 deposit, bytes32 salt, address authorizedSigner) (tempoxyz/mpp-specs 08e7dd87, L494 and L517-523);
  // viem 2.57.4's encodeFunctionData re-derives each. An opening funded by a `hash`, which the buyer's client sends as
  // these calls, is no part of the pairing (mpp-session-evm-tempo.md rule 2): `build` refuses to make it.
  it("ES2: the hash open's calls are viem's encoding of the draft's open, and build makes no hash opening", async () => {
    const abi = parseAbi([
      "function approve(address spender, uint256 amount)",
      "function open(address payee, address token, uint128 deposit, bytes32 salt, address authorizedSigner)",
    ]);
    expect(encodeFunctionData({ abi, functionName: "approve", args: [f.escrow, deposit] })).toBe(E.ES2.expectApproveCalldata);
    expect(encodeFunctionData({ abi, functionName: "open", args: [f.recipient, f.usdc, deposit, H, ZERO] })).toBe(
      E.ES2.expectOpenCalldata,
    );
    expect(E.ES9.cases[0].transaction.input).toBe(E.ES2.expectOpenCalldata);
    const choice = { challenge: ch, from: f.payer, now: f.now, deposit, credentialType: "hash" as never, tokenDomain: f.tokenDomain };
    expect(await sessionEvm.build(choice, H)).toEqual({ refused: true, code: "mpp/credential-types" });
  });

  it("ES3 and ES4: the receive authorization, its nonce, digest and signature, then bound", async () => {
    const u = await build("authorization");
    if (u.funding.kind !== "eip712") throw new Error("not eip712");
    const td = u.funding.typedData;
    expect(td.primaryType).toBe("ReceiveWithAuthorization");
    expect((td.message as { nonce: string }).nonce).toBe(E.ES3.expectNonce);
    const five = ["address", "address", "address", "bytes32", "address"].map((type) => ({ type }));
    expect(keccak256(encodeAbiParameters(five, [f.payer, f.recipient, f.usdc, H, ZERO]))).toBe(E.ES3.expectNonce);
    // The funding carries what its nonce commits to besides from and the token, and lcp's export derives the nonce from them.
    const op = u.funding.opening!;
    const { from } = td.message as { from: `0x${string}` };
    expect(evmSessionAuthorizationNonce({ from, token: td.domain.verifyingContract, ...op })).toBe(E.ES3.expectNonce);
    affix(typeHash(E.ES4.typeSignature), E.ES4.expectTypeHash);
    expect(hashTypedData(forViem(td))).toBe(E.ES4.expectDigest);
    const signature = await payer.signTypedData(forViem(td));
    affix(signature, E.ES4.expectSignature);
    const cred = u.complete(signature, await voucherSig(u, signature)) as MppCredential<MppChallenge>;
    expect(["broadcast" in u.funding, await sessionEvm.broadcaster(cred)]).toEqual([false, "payee"]);
    // complete's credential is buyer B6's presented, whole; B6's note says how it is written by hand from the draft.
    expect(cred).toStrictEqual(b6(E));
    expect(JSON.stringify(cred.payload)).toBe(JSON.stringify(b6(E).payload));
    expect(cred.payload["salt"]).toBe(H);
    expect(cred.payload["authorizedSigner"]).toBe(ZERO);
    expect(await sessionEvm.bound(cred)).toBe(H);
    expect(sessionEvm.channel.kind(cred)).toBe("open");
    expect(await sessionEvm.channel.ref(cred)).toEqual({ network: "eip155:84532", channel: E.ES1.expectChannelId });
    // The opening's read keys: the funding's value, the EIP-3009 nonce on the currency, and its bound.
    const ref = (await echoedRef(sessionEvm.reference)(cred)) as SessionRef;
    // Another option than the challenge the credential echoes is refused: the payee the read tests is the option's.
    expect(await sessionEvm.reference(cred, { ...cred.challenge, realm: "other.seller.example" })).toEqual({ refused: true, code: "mpp/challenge-not-option" });
    const usdc = f.usdc.toLowerCase();
    expect(JSON.parse(JSON.stringify(ref))).toMatchObject({
      network: "eip155:84532",
      payer: f.payer.toLowerCase(),
      opens: { escrow: f.escrow, channel: E.ES1.expectChannelId, h: H, chainId: 84532 },
      funding: { type: "authorization", token: usdc, at: usdc, nonce: E.ES3.expectNonce, deadline: "1790000060" },
      presented: { funding: "authorization", token: usdc, from: f.payer.toLowerCase(), to: f.escrow.toLowerCase(), value: deposit.toString(), nonce: E.ES3.expectNonce },
    });
  });

  it("ES5: the voucher", async () => {
    const u = await build("authorization");
    const v = u.voucher(`0x${"44".repeat(65)}`);
    expect(v).toMatchObject({ domain: { name: "EVM Payment Channel", version: "1", chainId: 84532, verifyingContract: f.escrow } });
    expect(hashTypedData(forViem(v))).toBe(E.ES5.expectVoucherDigest);
  });

  it("ES6: the Permit2 opening", async () => {
    const u = await build("permit2");
    if (u.funding.kind !== "eip712") throw new Error("not eip712");
    const td = u.funding.typedData;
    affix(typeHash(E.ES6.typeSignature), E.ES6.expectTypeHash);
    expect((td.message as { nonce: bigint }).nonce.toString()).toBe(E.ES6.expectNonce);
    expect((td.message as { spender: string }).spender).toBe(f.escrow);
    expect(hashTypedData(forViem(td))).toBe(E.ES6.expectDigest);
    const signature = await payer.signTypedData(forViem(td));
    const cred = u.complete(signature, await voucherSig(u, signature)) as MppCredential<MppChallenge>;
    expect(await sessionEvm.bound(cred)).toBe(H);
    // The opening's read keys: the payer's Permit2 bit at the nonce it signed, on the canonical Permit2, and its deadline.
    const ref = (await echoedRef(sessionEvm.reference)(cred)) as SessionRef;
    expect(ref.funding).toEqual({
      type: "permit2",
      token: f.usdc.toLowerCase(),
      at: "0x000000000022d473030f116ddee9f6b43ac78ba3",
      nonce: `0x${BigInt(E.ES6.expectNonce).toString(16).padStart(64, "0")}`,
      deadline: "1790000060",
    });
    expect(ref.presented).toMatchObject({ funding: "permit2", spender: f.escrow.toLowerCase(), owner: f.payer.toLowerCase(), amount: deposit.toString() });
  });

  it("ES7: the opening's identity is payer to escrow; a hash opening is refused as no part of the pairing", async () => {
    const u = await build("authorization");
    if (u.funding.kind !== "eip712") throw new Error("not eip712");
    const signature = await payer.signTypedData(forViem(u.funding.typedData));
    const cred = u.complete(signature, await voucherSig(u, signature)) as MppCredential<MppChallenge>;
    const { authorization: _a, signature: _s, voucherSignature, ...rest } = cred.payload;
    const hashed: MppCredential = { ...cred, payload: { ...rest, type: "hash", hash: `0x${"55".repeat(32)}`, signature: voucherSignature! } };
    expect(await sessionEvm.bound(hashed)).toEqual(E.ES8.expectHashOpening);
    expect(await sessionEvm.broadcaster(hashed)).toEqual(E.ES8.expectHashOpening);
    expect(await echoedRef(sessionEvm.reference)(hashed)).toEqual(E.ES8.expectHashOpening);
    expect(await transferDigest({ from: f.payer, to: f.escrow, value: deposit })).toBe(E.ES7.expectIdentity);
    expect(await transferDigest({ from: f.payer, to: f.escrow })).toBe(E.ES7.expectFromTo);
  });

  it("the openings' complete takes signatures of 1 to 8192 bytes: EIP-2098's 64-byte form", async () => {
    const a = await build("authorization");
    if (a.funding.kind !== "eip712") throw new Error("not eip712");
    const signature = compact(await payer.signTypedData(forViem(a.funding.typedData)));
    const voucher = compact(await voucherSig(a, signature));
    expect(toBytes(signature).length).toBe(64);
    expect(a.complete(signature, voucher)).toMatchObject({ payload: { signature, voucherSignature: voucher } });
    for (const bad of BAD_SIGNATURES) {
      expect(a.complete(bad, voucher)).toEqual(malformed);
      expect(a.complete(signature, bad)).toEqual(malformed);
    }
  });

  it("ES8: refusals, the deposit merge, a voucher, and a named channel", async () => {
    const u = await build("authorization");
    if (u.funding.kind !== "eip712") throw new Error("not eip712");
    const funded = await payer.signTypedData(forViem(u.funding.typedData));
    const cred = u.complete(funded, await voucherSig(u, funded)) as MppCredential<MppChallenge>;
    const idH2 = evmChannelId({ payer: f.payer, payee: f.recipient, token: f.usdc, salt: H2, authorizedSigner: ZERO, escrow: f.escrow, chainId: f.chainId });
    expect(await sessionEvm.bound({ ...cred, payload: { ...cred.payload, salt: H2, channelId: idH2 as string } })).toEqual(E.ES8.expectSaltH2);
    expect(await sessionEvm.bound({ ...cred, payload: { ...cred.payload, channelId: idH2 as string } })).toEqual(E.ES8.expectChannelH2);
    // The authorization's `from` is the payer; the credential's `source` is not read.
    const { source: _source, ...noSource } = cred;
    expect(await sessionEvm.bound(noSource as MppCredential)).toBe(H);

    const a = await build("authorization");
    if (a.funding.kind !== "eip712") throw new Error("not eip712");
    const signature = await payer.signTypedData(forViem(a.funding.typedData));
    const opened = a.complete(signature, await voucherSig(a, signature)) as MppCredential;
    const p = opened.payload;
    const merged: MppCredential = {
      ...opened,
      payload: {
        action: "voucher",
        channelId: p["channelId"]!,
        cumulativeAmount: "0",
        signature: p["voucherSignature"]!,
        deposit: { action: "open", type: "authorization", authorization: p["authorization"]!, signature, salt: H },
      },
    };
    expect(sessionEvm.channel.kind(merged)).toBe(E.ES8.expectDepositKind);
    expect(await sessionEvm.bound(merged)).toBe(H);
    const voucher: MppCredential = { ...opened, payload: { action: "voucher", channelId: p["channelId"]!, cumulativeAmount: "10", signature: p["voucherSignature"]! } };
    expect(sessionEvm.channel.kind(voucher)).toBe(E.ES8.expectVoucherKind);
    expect(await sessionEvm.channel.boundWithin(voucher)).toEqual(E.ES8.expectBoundWithin);
    expect(await sessionEvm.bound(voucher)).toEqual({ refused: true, code: "mpp/not-an-opening" });
    expect(sessionEvm.channel.kind({ ...voucher, payload: { action: "close", channelId: p["channelId"]! } })).toBe("close");
    expect(sessionEvm.channel.kind({ ...voucher, payload: { action: "settle" } })).toEqual({ refused: true, code: "mpp/session-action" });
    expect(sessionEvm.channel.until(voucher)).toBeUndefined();
    const named = JSON.parse(f.request);
    named.methodDetails.channelId = E.ES1.expectChannelId;
    const resume = challenge("evm", "session", JSON.stringify(named));
    expect(pairingsOf(resume)).toEqual(E.ES8.expectChannelNamed);
    expect(sessionResume(resume)).toEqual({ network: "eip155:84532", channel: E.ES1.expectChannelId });
    // A challenge with no `channelId` is a new channel ("New channel (no `channelId`)", draft-hedera-session-00 L681, as
    // the EVM session draft reads): it names none.
    expect(sessionResume(ES)).toBeNull();
    expect(sessionEvm.closeRef(ES, E.ES1.expectChannelId)).toEqual({
      network: "eip155:84532",
      closes: { escrow: f.escrow.toLowerCase(), channel: E.ES1.expectChannelId.toLowerCase() },
      payee: JSON.parse(f.request).recipient,
    });
  });

  it("plant 3: an authorization nonce over another ATR's salt does not commit to this salt", async () => {
    const a = await build("authorization");
    if (a.funding.kind !== "eip712") throw new Error("not eip712");
    const signature = await payer.signTypedData(forViem(a.funding.typedData));
    const cred = a.complete(signature, await voucherSig(a, signature)) as MppCredential<MppChallenge>;
    const five = ["address", "address", "address", "bytes32", "address"].map((type) => ({ type }));
    const nonceH2 = keccak256(encodeAbiParameters(five, [f.payer, f.recipient, f.usdc, H2, ZERO]));
    affix(nonceH2, E.plant3.expectNonceH2);
    const planted = structuredClone(cred);
    (planted.payload["authorization"] as { nonce: string }).nonce = nonceH2;
    expect(planted.payload["salt"]).toBe(H);
    expect(await sessionEvm.bound(planted)).toEqual(E.plant3.expect);
  });

  // `permit2Contract` is the verifying contract the Permit2 opening signs (draft-evm-session-00 L942); an absent
  // `credentialTypes` defaults to `["hash"]` (L948), so a challenge that names none, or names `hash`, is refused: an
  // opening funded by a `hash` is no part of the pairing (mpp-session-evm-tempo.md rule 2). The form of
  // `permit2Contract` is checked where `credentialTypes` lists `permit2`.
  it("pairingsOf refuses credentialTypes absent or naming hash, and checks permit2Contract only where it lists permit2", () => {
    const r = JSON.parse(E.fixed.request);
    const { credentialTypes: _listed, ...unlisted } = r.methodDetails;
    const withDetails = (md: object) => challenge("evm", "session", JSON.stringify({ ...r, methodDetails: { ...unlisted, ...md } }));
    const types = { refused: true, code: "mpp/credential-types" };
    expect(pairingsOf(withDetails({}))).toEqual(types);
    expect(pairingsOf(withDetails({ credentialTypes: ["hash"] }))).toEqual(types);
    expect(pairingsOf(withDetails({ credentialTypes: ["hash", "authorization"] }))).toEqual(types);
    expect(pairingsOf(withDetails({ credentialTypes: ["authorization"], permit2Contract: "nope" }))).toEqual(["mpp/session/evm"]);
    expect(pairingsOf(withDetails({ credentialTypes: ["permit2"], permit2Contract: "nope" }))).toEqual({
      refused: true,
      code: "mpp/request-malformed",
    });
  });

  it("the record", () => {
    expect({ ...sessionEvm.pattern, proves: sessionEvm.data.proves }).toEqual(Object.fromEntries(Object.entries(E.pattern).filter(([k]) => k !== "claims")));
    expect(sessionEvm.claims).toBe(E.pattern.claims);
  });
});

/**
 * The vector's T for `calls`, each `[to, value, input]`, with `authorizationList` as its aa_authorization_list (empty by
 * default), signed by `signer` (the payer's key by default) over keccak256(0x76 ‖ rlp(fields)); `signing` is
 * 0x76 ‖ rlp(fields), the bytes the sender signs.
 */
async function signedWire(
  calls: readonly (readonly string[])[],
  signer: (hash: ViemHex) => Promise<ViemHex> = sig65,
  chainId = 42431,
  authorizationList: readonly unknown[] = [],
  nonce: { readonly key: bigint; readonly validBefore: number | null } = { key: (1n << 256n) - 1n, validBefore: 1790000060 },
): Promise<{ wire: Uint8Array; signing: ViemHex }> {
  const fields = [
    num(chainId),
    num(1),
    num(2),
    num(200000),
    calls,
    [],
    nonce.key === 0n ? "0x" : toHex(nonce.key),
    "0x",
    nonce.validBefore === null ? "0x" : num(nonce.validBefore),
    "0x",
    T.fixed.pathUSD,
    "0x",
    authorizationList,
  ] as const;
  const signing = concat(["0x76", toRlp(fields as never)]);
  const signature = await signer(keccak256(signing));
  return { wire: toBytes(concat(["0x76", toRlp([...fields, signature] as never)])), signing };
}

/** The vector's T for a v2 open call `calldata`, signed by the payer over keccak256(0x76 ‖ rlp(fields)). */
async function openWire(
  calldata: ViemHex,
  signer: (hash: ViemHex) => Promise<ViemHex> = sig65,
  escrow: string = T.fixed.escrowV2,
  chainId = 42431,
): Promise<Uint8Array> {
  return (await signedWire([[escrow, "0x", calldata]], signer, chainId)).wire;
}

describe("mpp-session-tempo.json", () => {
  const f = T.fixed;
  const V2 = challenge("tempo", "session", f.requestV2);
  const V1 = challenge("tempo", "session", f.requestV1);
  const deposit = BigInt(f.deposit);
  const descriptor = (salt: `0x${string}`, nonceHash: `0x${string}`) => ({
    payer: f.payer,
    payee: f.recipient,
    operator: ZERO,
    token: f.pathUSD,
    salt,
    authorizedSigner: ZERO,
    expiringNonceHash: nonceHash,
  });
  const NINE = ["address", "address", "address", "address", "bytes32", "address", "bytes32", "address", "uint256"].map((type) => ({ type }));
  const SEVEN = ["address", "address", "address", "bytes32", "address", "address", "uint256"].map((type) => ({ type }));
  const lower = (a: string) => a.toLowerCase() as `0x${string}`;
  /**
   * The credential build's complete would give for the signed transaction `t` under a build for `payer`, written here
   * from `own`, the credential complete gives for an opening it takes on the same protocol: `t` in its place, `source`
   * naming `payer`, and its channel id as the draft computes it, encoded with viem: on v1 the escrow's computeChannelId
   * (:299-312) over `payer`, fixed.recipient, fixed.pathUSD, H, `own`'s authorizedSigner, fixed.escrowV1 and chain
   * 42431; on v2 the keccak256 (:339-352) over `own`'s descriptor with `payer` as its payer and, as its
   * expiringNonceHash, keccak256 of the bytes `t`'s sender signed and `payer`.
   */
  const completedFor = (own: MppCredential, t: { wire: Uint8Array; signing: ViemHex }, payer: `0x${string}` = f.payer): MppCredential => {
    const payload: { [k: string]: Json } = { ...own.payload, transaction: toHex(t.wire) };
    const built = own.payload["descriptor"] as ReturnType<typeof descriptor> | undefined;
    if (built === undefined) {
      const signer = lower(String(own.payload["authorizedSigner"]));
      payload["channelId"] = keccak256(encodeAbiParameters(SEVEN, [lower(payer), lower(f.recipient), lower(f.pathUSD), H, signer, lower(f.escrowV1), 42431n]));
    } else {
      const d = { ...built, payer, expiringNonceHash: keccak256(concat([t.signing, payer])) };
      payload["descriptor"] = d;
      payload["channelId"] = keccak256(
        encodeAbiParameters(NINE, [lower(d.payer), lower(d.payee), d.operator, lower(d.token), d.salt, d.authorizedSigner, d.expiringNonceHash, lower(f.escrowV2), 42431n]),
      );
    }
    return { ...own, source: `did:pkh:eip155:42431:${payer}`, payload };
  };

  it("the constants are the keccak of their signatures", () => {
    const c = T.constants;
    expect(typeHash(c.OPEN_V2).slice(0, 10)).toBe(OPEN_V2_SELECTOR);
    expect(typeHash(c.OPEN_V1).slice(0, 10)).toBe(OPEN_V1_SELECTOR);
    expect(typeHash(c.CHANNEL_OPENED_V2)).toBe(CHANNEL_OPENED_V2_TOPIC);
    expect(typeHash(c.CHANNEL_OPENED_V1)).toBe(CHANNEL_OPENED_V1_TOPIC);
    expect(typeHash(c.CHANNEL_CLOSED_V2)).toBe(CHANNEL_CLOSED_V2_TOPIC);
    expect(typeHash(c.CHANNEL_CLOSED_V1)).toBe(CHANNEL_CLOSED_V1_TOPIC);
    expect(typeHash(c.KEY_AUTHORIZATION_WITNESS)).toBe(KEY_AUTHORIZATION_WITNESS_TOPIC);
    expect(typeHash(c.KEY_REVOKED)).toBe(KEY_REVOKED_TOPIC);
    expect(TIP20_CHANNEL_RESERVE).toBe(c.expectTip20ChannelReserve);
    expect(ACCOUNT_KEYCHAIN).toBe(c.expectAccountKeychain);
    // Lowercase, so that a checksum-validating client accepts them: viem 2.57.4's isAddress.
    expect(isAddress(TIP20_CHANNEL_RESERVE)).toBe(true);
    expect(isAddress(ACCOUNT_KEYCHAIN)).toBe(true);
  });

  // TS1.expectCalldata is eth-abi 6.0.0's open(address,address,address,uint96,bytes32,address) in the order of viem
  // 2.57.4's tempo Abis.tip20ChannelReserve, whose encodeFunctionData re-derives it here; build's whole funding is held
  // to it.
  it("TS1-TS4: the v2 open, byte for byte as eth-abi and viem's channel reserve ABI encode it, its wire, nonce hash, channel id, vouchers and bound", async () => {
    expect(
      encodeFunctionData({
        abi: TempoAbis.tip20ChannelReserve,
        functionName: "open",
        args: [f.recipient.toLowerCase(), ZERO, f.pathUSD, deposit, H, ZERO],
      }),
    ).toBe(T.TS1.expectCalldata);
    const ch = placed(V2);
    const u = unsignedOf(await sessionTempo.build({ challenge: ch, from: f.payer, now: f.now, deposit }, H));
    expect(u.funding).toEqual({
      kind: "tempo-call",
      chainId: 42431,
      call: { to: f.escrowV2, data: T.TS1.expectCalldata },
      // The challenge's expires (fixed.now + 60), earlier than fixed.now + 240.
      validBefore: 1790000060,
      broadcast: false,
    });
    if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
    const data = u.funding.call.data;
    expect(toBytes(data).length).toBe(T.TS1.expectLength);
    expect(data.slice(0, 10)).toBe(T.TS1.expectSelector);
    const wire = await openWire(data);
    expect(wire.length).toBe(T.TS2.expectLength);
    expect(sha256(wire)).toBe(T.TS2.expectSha256);
    expect(expiringNonceHash(wire, f.payer)).toBe(T.TS2.expectNonceHash);
    const d = descriptor(H, T.TS2.expectNonceHash);
    expect(tempoChannelId({ ...d, escrow: f.escrowV2, chainId: 42431 })).toBe(T.TS3.expectChannelId);
    const nine = ["address", "address", "address", "address", "bytes32", "address", "bytes32", "address", "uint256"].map((type) => ({ type }));
    expect(keccak256(encodeAbiParameters(nine, [d.payer, d.payee.toLowerCase(), d.operator, d.token, d.salt, d.authorizedSigner, d.expiringNonceHash, f.escrowV2.toLowerCase(), 42431n])))
      .toBe(T.TS3.expectChannelId);
    const voucher = u.voucher(toHex(wire));
    expect(voucher).toMatchObject({ domain: { name: "TIP20 Channel Reserve", chainId: 42431, verifyingContract: getAddress(f.escrowV2) } });
    // The opening's voucher is at the request's amount, 100, as mppx's client signs it; the same voucher at 0 is TS4's.
    expect(voucher).toMatchObject({ message: { channelId: T.TS3.expectChannelId, cumulativeAmount: 100n } });
    expect(hashTypedData(forViem(voucher))).toBe(T.TS4.expectVoucherOpen);
    expect(hashTypedData(forViem({ ...(voucher as object), message: { channelId: T.TS3.expectChannelId, cumulativeAmount: 0n } }))).toBe(T.TS4.expectVoucher0);
    const v250 = { ...(voucher as object), message: { channelId: T.TS3.expectChannelId, cumulativeAmount: 250n } };
    affix(hashTypedData(forViem(v250)), T.TS4.expectVoucher250);
    expect(hashTypedData(forViem(v250))).toBe(T.TS4.expectVoucher250.whole);
    const cred = u.complete(toHex(wire), await payer.signTypedData(forViem(voucher))) as MppCredential<MppChallenge>;
    expect([(u.funding as { broadcast?: boolean }).broadcast, await sessionTempo.broadcaster(cred)]).toEqual([false, "payee"]);
    // complete's credential is buyer B6's presented, whole; B6's note says how it is written by hand from the draft.
    expect(cred).toStrictEqual(b6(T));
    expect(JSON.stringify(cred.payload)).toBe(JSON.stringify(b6(T).payload));
    expect(cred.payload["channelId"]).toBe(T.TS3.expectChannelId);
    expect(cred.payload["descriptor"]).toEqual(d);
    expect(await sessionTempo.bound(cred)).toBe(H);
    expect(sessionTempo.channel.kind(cred)).toBe("open");
    // The resource server broadcasts the opening once it is presented, so the reference carries the escrow's ChannelOpened filter
    // naming the channel in topic 1, and the opening is found without the seller's report.
    const ref = (await echoedRef(sessionTempo.reference)(cred)) as SessionRef;
    expect(await sessionTempo.reference(cred, { ...cred.challenge, realm: "other.seller.example" })).toEqual({ refused: true, code: "mpp/challenge-not-option" });
    expect(JSON.parse(JSON.stringify(ref))).toEqual({
      network: "eip155:42431",
      settleBy: "1790000060",
      search: { address: f.escrowV2, topics: [typeHash(T.constants.CHANNEL_OPENED_V2), T.TS3.expectChannelId] },
      opened: { address: f.escrowV2, version: "v2", channel: T.TS3.expectChannelId, h: H, chainId: 42431 },
      payee: JSON.parse(f.requestV2).recipient,
      // The payer, the sender of the opening, and what it signed: the descriptor's expiring nonce hash, by its definition.
      payer: f.payer.toLowerCase(),
      signed: (cred.payload["descriptor"] as { expiringNonceHash: string }).expiringNonceHash,
      // The opening's single-use value, its nonce key and nonce, and its validBefore, as viem's Tempo deserializer reads the wire.
      nonce: { key: viemRead(cred.payload["transaction"] as ViemHex).nonceKey, value: viemRead(cred.payload["transaction"] as ViemHex).nonce },
      validBefore: viemRead(cred.payload["transaction"] as ViemHex).validBefore,
    });

    const within = JSON.parse(f.requestV2);
    within.methodDetails.channelId = T.TS3.expectChannelId;
    const own = { ...challenge("tempo", "session", JSON.stringify(within)), id: "seller-own-id" };
    const v = (desc: object, channelId: string): MppCredential => ({
      challenge: own,
      payload: { action: "voucher", channelId, cumulativeAmount: "250", signature: "0x" + "66".repeat(65), descriptor: desc as never },
    });
    expect(sessionTempo.channel.kind(v(d, T.TS3.expectChannelId))).toBe("within");
    expect(await sessionTempo.channel.boundWithin(v(d, T.TS3.expectChannelId))).toBe(H);
    const dH2 = descriptor(H2, T.TS2.expectNonceHash);
    const idH2 = tempoChannelId({ ...dH2, escrow: f.escrowV2, chainId: 42431 }) as string;
    affix(idH2, T.TS4.expectChannelIdH2);
    // TS4.expectChannelIdH2.whole is eth-abi's and eth-utils' v2 channel id with salt H2 (TS4's case); viem re-derives
    // it, and tempoChannelId is held to it.
    expect(keccak256(encodeAbiParameters(nine, [dH2.payer, dH2.payee.toLowerCase(), dH2.operator, dH2.token, dH2.salt, dH2.authorizedSigner, dH2.expiringNonceHash, f.escrowV2.toLowerCase(), 42431n])))
      .toBe(T.TS4.expectChannelIdH2.whole);
    expect(idH2).toBe(T.TS4.expectChannelIdH2.whole);
    expect(await sessionTempo.channel.boundWithin(v(dH2, idH2))).toBe(H2);
    expect(await sessionTempo.channel.boundWithin(v(dH2, T.TS3.expectChannelId))).toEqual(T.TS4.expectMismatch);
    expect(await sessionTempo.channel.ref(v(d, T.TS3.expectChannelId))).toEqual({ network: "eip155:42431", channel: T.TS3.expectChannelId });
    expect(sessionResume(own)).toEqual({ network: "eip155:42431", channel: T.TS3.expectChannelId });
    expect(sessionTempo.closeRef(V2, T.TS3.expectChannelId)).toEqual(T.TS3.expectCloseRef);
    expect(T.TS3.expectCloseRef.bindingLog.topic0).toBe(CHANNEL_CLOSED_V2_TOPIC);
  });

  it("TS2: expiringNonceHash is keccak256 of ox's encodeForSigning and the sender, with and without a fee payer", async () => {
    const Tx = TempoTransaction.z_TxEnvelopeTempo;
    const u = unsignedOf(await sessionTempo.build({ challenge: placed(V2), from: f.payer, now: f.now, deposit }, H));
    if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
    const wire = await openWire(u.funding.call.data);
    const env = Tx.deserialize(toHex(wire) as never);
    const expected = keccak256(concat([Tx.encodeForSigning(env), f.payer]));
    expect(expected).toBe(T.TS2.expectNonceHash);
    expect(expiringNonceHash(wire, f.payer)).toBe(expected);
    const sponsored = { ...env, feePayerSignature: { r: 3n, s: 4n, yParity: 1 } };
    const signed = Tx.serialize(sponsored as never, { signature: env.signature } as never);
    expect(expiringNonceHash(toBytes(signed), f.payer)).toBe(keccak256(concat([Tx.encodeForSigning(sponsored as never), f.payer])));
    expect(expiringNonceHash(toBytes(signed), f.payer)).not.toBe(expected);
  });

  // TS5.expectOpenCalldata is eth-abi 6.0.0's open(address payee, address token, uint128 deposit, bytes32 salt, address
  // authorizedSigner), the v1 escrow's (draft-tempo-session-00, tempoxyz/mpp-specs 79040523, L429-435); viem 2.57.4's
  // encodeFunctionData re-derives it here, and build's whole funding is held to it.
  it("an opening under the protocol nonce, which signs no validBefore, gives a reference with no bound", async () => {
    const u = unsignedOf(await sessionTempo.build({ challenge: placed(V1), from: f.payer, now: f.now, deposit }, H));
    if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
    const { wire } = await signedWire([[f.escrowV1, "0x", u.funding.call.data]], sig65, 42431, [], { key: 0n, validBefore: null });
    const cred = u.complete(toHex(wire), await sig65(keccak256("0x00"))) as MppCredential<MppChallenge>;
    const ref = (await echoedRef(sessionTempo.reference)(cred)) as SessionRef;
    expect(ref).toMatchObject({ nonce: { key: "0", value: "0" } });
    expect(ref).not.toHaveProperty("settleBy");
    expect(ref).not.toHaveProperty("validBefore");
  });

  // The stock server refuses an opening whose voucher is below the request's amount (mppx 0.17.6 and 0.21.1,
  // CredentialVerification.js assertOpenCredentialCoversRequest: "voucher amount is less than request amount"), and
  // its client signs the opening's voucher at that amount (ChannelOps.js createOpenPayload, initialAmount).
  it("the opening's voucher and credential are at the request's amount; a deposit below it, or an amount that is not a decimal, builds nothing", async () => {
    const withAmount = (amount: Json) => challenge("tempo", "session", JSON.stringify({ ...JSON.parse(f.requestV2), amount }));
    const build = (ch: MppChallenge, d: bigint) => sessionTempo.build({ challenge: placed(ch), from: f.payer, now: f.now, deposit: d }, H);
    for (const amount of ["100", "0", "250"]) {
      const u = unsignedOf(await build(withAmount(amount), deposit));
      const wire = await openWire((u.funding as { call: { data: ViemHex } }).call.data);
      const voucher = u.voucher(toHex(wire)) as { message: { cumulativeAmount: bigint } };
      expect(voucher.message.cumulativeAmount).toBe(BigInt(amount));
      const cred = u.complete(toHex(wire), await payer.signTypedData(forViem(voucher))) as MppCredential<MppChallenge>;
      expect(cred.payload["cumulativeAmount"]).toBe(amount);
      expect(await sessionTempo.bound(cred)).toBe(H);
    }
    // A deposit equal to the amount builds; one below it could not pay the request the opening is for.
    expect(unsignedOf(await build(withAmount("100"), 100n)).funding.kind).toBe("tempo-call");
    expect(await build(withAmount("100"), 99n)).toEqual({ refused: true, code: "mpp/input-malformed" });
    for (const amount of [undefined, 100, "-1", "01", "1.5", "0x64", ""]) {
      expect(await build(withAmount(amount as Json), deposit)).toEqual({ refused: true, code: "mpp/request-malformed" });
    }
  });

  // Tempo's node refuses an expiring-nonce transaction whose validBefore is more than 300 s after the block's timestamp
  // ("expiring nonce valid_before (…) too far in the future: must be within 300s of block timestamp"); viem's Tempo
  // the choice's now is read before the funding is approved and signed, so the window is counted from it: 240 s, capped
  // at the challenge's expiry.
  it("funding.validBefore is the earlier of the challenge's expires and the choice's now + 240; a now that is not a non-negative safe integer builds nothing", async () => {
    const expires = 1790000060;
    const at = async (now: number) => {
      const u = await sessionTempo.build({ challenge: placed(V2), from: f.payer, now, deposit }, H);
      return "funding" in (u as object) ? (u as SessionUnsigned).funding : u;
    };
    expect(await at(f.now)).toMatchObject({ validBefore: expires });
    expect(await at(f.now - 300)).toMatchObject({ validBefore: f.now - 60 });
    expect(await at(expires - 241)).toMatchObject({ validBefore: expires - 1 });
    expect(await at(expires - 240)).toMatchObject({ validBefore: expires });
    expect(await at(expires + 3600)).toMatchObject({ validBefore: expires });
    expect(await at(0)).toMatchObject({ validBefore: 240 });
    for (const now of [-1, 1.5, Number.NaN, 2 ** 53, "1790000000" as unknown as number, undefined as unknown as number]) {
      expect(await at(now)).toEqual({ refused: true, code: "mpp/input-malformed" });
    }
  });

  it("TS5: v1's open, byte for byte as eth-abi and viem encode it, channel id and voucher", async () => {
    const v1Open = parseAbi(["function open(address payee, address token, uint128 deposit, bytes32 salt, address authorizedSigner)"]);
    expect(encodeFunctionData({ abi: v1Open, functionName: "open", args: [f.recipient.toLowerCase(), f.pathUSD, deposit, H, ZERO] })).toBe(
      T.TS5.expectOpenCalldata,
    );
    expect(evmChannelId({ payer: f.payer, payee: f.recipient, token: f.pathUSD, salt: H, authorizedSigner: ZERO, escrow: f.escrowV1, chainId: 42431 }))
      .toBe(T.TS5.expectChannelId);
    const ch = placed(V1);
    const u = unsignedOf(await sessionTempo.build({ challenge: ch, from: f.payer, now: f.now, deposit }, H));
    expect(encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [f.escrowV1, deposit] })).toBe(T.TS5.expectApproveCalldata);
    // The deployed escrow's answers: open alone reverts InsufficientAllowance; after the approve it opens TS5's channel.
    expect(T.TS5.chain.openAlone).toBe(toFunctionSelector("InsufficientAllowance()"));
    expect(T.TS5.chain.approveThenOpen).toBe(T.TS5.expectChannelId);
    expect(u.funding).toEqual({
      kind: "tempo-call",
      chainId: 42431,
      approve: { to: f.pathUSD, data: T.TS5.expectApproveCalldata },
      call: { to: f.escrowV1, data: T.TS5.expectOpenCalldata },
      validBefore: 1790000060,
      broadcast: false,
    });
    if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
    expect(u.funding.call.data.slice(0, 10)).toBe(OPEN_V1_SELECTOR);
    expect(toBytes(u.funding.call.data).length).toBe(164);
    const voucher = u.voucher(toHex(await openWire(u.funding.call.data, sig65, f.escrowV1)));
    expect(voucher).toMatchObject({ domain: { name: "Tempo Stream Channel" }, message: { channelId: T.TS5.expectChannelId } });
    affix(hashTypedData(forViem(voucher)), T.TS5.expectVoucherOpen);
    expect(hashTypedData(forViem(voucher))).toBe(T.TS5.expectVoucherOpen.whole);
    const zero = { ...(voucher as object), message: { channelId: T.TS5.expectChannelId, cumulativeAmount: 0n } };
    expect(hashTypedData(forViem(zero))).toBe(T.TS5.expectVoucher.whole);
    expect(sessionTempo.closeRef(V1, T.TS5.expectChannelId)).toEqual(T.TS5.expectCloseRef);
    expect(T.TS5.expectCloseRef.bindingLog.topic0).toBe(CHANNEL_CLOSED_V1_TOPIC);
  });

  it("TS6: sessionStatus on fixture receipts", async () => {
    const opened = (address: string, salt: `0x${string}`): EvmLog => ({
      address: address as `0x${string}`,
      topics: [CHANNEL_OPENED_V2_TOPIC, T.TS3.expectChannelId, topicOf(f.payer), topicOf(f.recipient)],
      data: concat([wordOf(0n), topicOf(f.pathUSD), wordOf(0n), salt as ViemHex, T.TS2.expectNonceHash as ViemHex, wordOf(deposit)]) as ViemHex,
    });
    const ref = {
      network: "eip155:42431" as const,
      transaction: `0x${"77".repeat(32)}` as `0x${string}`,
      opened: { address: f.escrowV2, version: "v2" as const, channel: T.TS3.expectChannelId, h: H, chainId: 42431 },
      payee: f.recipient,
    };
    const run = async (r: SessionRef & { transaction: `0x${string}` }, logs: EvmLog[], query: Parameters<typeof sessionStatus>[2] = FINAL) =>
      withBigints(await sessionStatus(r, readerFor("eip155:42431", { status: 1, blockNumber: "100", logs }), query));
    expect(await run(ref, [opened(f.escrowV2, H)])).toEqual(T.TS6.expectSettled);
    expect(await run(ref, [opened(f.escrowV2, H2)])).toEqual(T.TS6.expectNotFound);
    expect(await run(ref, [opened("0x20c0000000000000000000000000000000000001", H)])).toEqual(T.TS6.expectNotFound);
    const v1: EvmLog = {
      address: f.escrowV1,
      topics: [CHANNEL_OPENED_V1_TOPIC, T.TS5.expectChannelId, topicOf(f.payer), topicOf(f.recipient)],
      data: concat([topicOf(f.pathUSD), wordOf(0n), H as ViemHex, wordOf(deposit)]),
    };
    const refV1 = { ...ref, opened: { address: f.escrowV1, version: "v1" as const, channel: T.TS5.expectChannelId, h: H, chainId: 42431 } };
    expect(await run(refV1, [v1])).toEqual(T.TS6.expectSettled);
    expect(await run({ ...refV1, opened: { ...refV1.opened, h: H2 } }, [v1])).toEqual(T.TS6.expectNotFound);
    // The v1 event's salt word is read: the channel's own id with another salt there is not the opening.
    const v1OtherSalt = { ...v1, data: concat([topicOf(f.pathUSD), wordOf(0n), H2 as ViemHex, wordOf(deposit)]) };
    expect(await run(refV1, [v1OtherSalt])).toEqual(T.TS6.expectNotFound);
    // The opening at a position given at its own block is settled, through sessionStatus and through the pairing's
    // status: an act decides wherever it lies, at or before the position given included (read-status rule 16).
    expect(await run(issuedAt(ref, 100n), [opened(f.escrowV2, H)], FINAL)).toEqual(T.TS6.expectSettled);
    const own = await sessionTempo.status(issuedAt(ref, 100n), readerFor("eip155:42431", { status: 1, blockNumber: "100", logs: [opened(f.escrowV2, H)] }), FINAL);
    expect(withBigints(own)).toEqual(T.TS6.expectSettled);
  });

  it("L2: a live v1 open on fixed.escrowV1, its calls as build writes them and its read", async () => {
    const tx = decodeTempoTx(toBytes(T.L2.raw));
    if ("refused" in tx) throw new Error(tx.code);
    expect(tx.calls.length).toBe(2);
    const [approve, open] = tx.calls as [(typeof tx.calls)[number], (typeof tx.calls)[number]];
    expect(open.to).toBe(f.escrowV1.toLowerCase());
    expect(toHex(open.input.subarray(0, 4))).toBe(OPEN_V1_SELECTOR);
    const word = (i: number) => toHex(open.input.subarray(4 + 32 * i, 4 + 32 * (i + 1)));
    const addressAt = (i: number) => `0x${word(i).slice(26)}` as `0x${string}`;
    const [payee, token, deposit, salt, signer] = [addressAt(0), addressAt(1), BigInt(word(2)), word(3), addressAt(4)];
    const event = T.L2.receipt.logs.find((l: EvmLog) => l.address === f.escrowV1.toLowerCase() && l.topics[0] === CHANNEL_OPENED_V1_TOPIC) as EvmLog;
    const id = evmChannelId({ payer: T.L2.sender, payee, token, salt, authorizedSigner: signer, escrow: f.escrowV1, chainId: 42431 });
    expect(id).toBe(event.topics[1]);
    expect(id).toBe(T.L2.expectChannelId);
    const request = JSON.stringify({ amount: "100", currency: token, methodDetails: { chainId: 42431, escrowContract: open.to, sessionProtocol: "v1" }, recipient: payee });
    const ch = placed(challenge("tempo", "session", request), salt);
    const u = unsignedOf(await sessionTempo.build({ challenge: ch, from: T.L2.sender, now: f.now, deposit, authorizedSigner: signer }, salt));
    if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
    expect(u.funding.approve).toEqual({ to: approve.to, data: toHex(approve.input) });
    expect(u.funding.call).toEqual({ to: open.to, data: toHex(open.input) });
    const block = BigInt(T.L2.receipt.blockNumber);
    const status = await sessionStatus(
      {
        network: "eip155:42431",
        transaction: "0xca96844ad2b38f42aefe774d8262a3f7ffca3c2a9a3d22a2bf8a102ec8675cf0",
        opened: { address: f.escrowV1, version: "v1", channel: id as `0x${string}`, h: salt, chainId: 42431 },
        payee,
      },
      readerFor("eip155:42431", T.L2.receipt, block, block),
      FINAL,
    );
    expect(status.state).toBe("settled");
  });

  it("L1: a live v2 open on Moderato", async () => {
    const raw = toBytes(T.L1.raw);
    expect(raw.length).toBe(T.L1.expectLength);
    affix(sha256(raw), T.L1.expectSha256);
    const tx = decodeTempoTx(raw);
    if ("refused" in tx) throw new Error(tx.code);
    const opens = tx.calls.filter((c) => c.to === T.fixed.escrowV2.toLowerCase() && toHex(c.input.subarray(0, 4)) === OPEN_V2_SELECTOR);
    expect(opens.length).toBe(1);
    const salt = toHex(opens[0]!.input.subarray(4 + 128, 4 + 160));
    affix(salt, T.L1.expectSalt);
    const event = T.L1.receipt.logs.find((l: EvmLog) => l.topics[0] === CHANNEL_OPENED_V2_TOPIC) as EvmLog;
    const word = (i: number) => `0x${event.data.slice(2 + 64 * i, 2 + 64 * (i + 1))}`;
    expect(word(3)).toBe(salt);
    const nonceHash = expiringNonceHash(raw, T.L1.sender) as string;
    affix(nonceHash, T.L1.expectNonceHash);
    expect(nonceHash).toBe(word(4));
    const id = tempoChannelId({
      payer: `0x${event.topics[2]!.slice(26)}`,
      payee: `0x${event.topics[3]!.slice(26)}`,
      operator: `0x${word(0).slice(26)}`,
      token: `0x${word(1).slice(26)}`,
      salt,
      authorizedSigner: `0x${word(2).slice(26)}`,
      expiringNonceHash: nonceHash as `0x${string}`,
      escrow: T.fixed.escrowV2,
      chainId: 42431,
    }) as string;
    affix(id, T.L1.expectChannelId);
    expect(id).toBe(event.topics[1]);
    const block = BigInt(T.L1.receipt.blockNumber);
    const status = await sessionStatus(
      {
        network: "eip155:42431",
        transaction: "0x274c152568833e92246fdb8a01271e4af32c60edd2e561a53dcac3346865e1d1",
        opened: { address: T.fixed.escrowV2, version: "v2", channel: id as `0x${string}`, h: salt as `0x${string}`, chainId: 42431 },
        payee: f.recipient,
      },
      readerFor("eip155:42431", T.L1.receipt, block, block),
      FINAL,
    );
    expect(status.state).toBe("settled");
  });

  it("recover: the salt of the live v2 opening's ChannelOpened, the salt its signed open call carries", async () => {
    const block = BigInt(T.L1.receipt.blockNumber);
    const ref = { network: "eip155:42431", tx: "0x274c152568833e92246fdb8a01271e4af32c60edd2e561a53dcac3346865e1d1", option: V2 };
    const salt = (await sessionTempo.recover(ref, readerFor("eip155:42431", T.L1.receipt, block, block))) as string;
    affix(salt, T.L1.expectSalt);
    const tx = decodeTempoTx(toBytes(T.L1.raw));
    if ("refused" in tx) throw new Error(tx.code);
    const open = tx.calls.find((c) => toHex(c.input.subarray(0, 4)) === OPEN_V2_SELECTOR)!;
    expect(salt).toBe(toHex(open.input.subarray(4 + 128, 4 + 160)));
  });

  it("recover reads only the receipt: one call", async () => {
    const block = BigInt(T.L1.receipt.blockNumber);
    const ref = { network: "eip155:42431", tx: "0x274c152568833e92246fdb8a01271e4af32c60edd2e561a53dcac3346865e1d1", option: V2 };
    const live = readerFor("eip155:42431", T.L1.receipt, block, block);
    const seen: string[] = [];
    const counting: EvmReader = {
      ...UNSERVED_EVM,
      network: live.network,
      receipt: async (tx) => (seen.push("receipt"), live.receipt(tx)),
      blockNumber: async (tag) => (seen.push("blockNumber"), live.blockNumber(tag)),
      transaction: async (tx) => (seen.push("transaction"), live.transaction(tx)),
      call: async (to, data, at) => (seen.push("call"), live.call(to, data, at)),
    };
    expect(await sessionTempo.recover(ref, counting)).toBe(await sessionTempo.recover(ref, live));
    expect(seen).toEqual(["receipt"]);
  });

  it("recover: only the channel reserve's ChannelOpened gives the salt; a v1 opening's event carries none", async () => {
    // ITIP20ChannelReserve's ChannelOpened (tempo tips/verify, TIP-1034): salt is data word 3. The v1 escrow's
    // The v2 ChannelOpened carries the salt as data word 3, the v1 escrow's as data word 2.
    const opened = (address: string, salt: `0x${string}`): EvmLog => ({
      address: address as `0x${string}`,
      topics: [CHANNEL_OPENED_V2_TOPIC, T.TS3.expectChannelId, topicOf(f.payer), topicOf(f.recipient)],
      data: concat([wordOf(0n), topicOf(f.pathUSD), wordOf(0n), salt as ViemHex, T.TS2.expectNonceHash as ViemHex, wordOf(deposit)]) as ViemHex,
    });
    const v1: EvmLog = {
      address: f.escrowV1,
      topics: [CHANNEL_OPENED_V1_TOPIC, T.TS5.expectChannelId, topicOf(f.payer), topicOf(f.recipient)],
      data: concat([topicOf(f.pathUSD), wordOf(0n), H as ViemHex, wordOf(deposit)]),
    };
    const ref = { network: "eip155:42431", tx: `0x${"77".repeat(32)}`, option: V2 };
    const run = (logs: EvmLog[], status: 0 | 1 = 1) => sessionTempo.recover(ref, readerFor("eip155:42431", { status, blockNumber: "100", logs }));
    expect(TIP20_CHANNEL_RESERVE.toLowerCase()).toBe(f.escrowV2.toLowerCase());
    expect(await run([opened(f.escrowV2, H)])).toBe(H);
    expect(await run([opened(f.escrowV2, H), opened(f.escrowV2, H)])).toBe(H);
    expect(await run([opened(f.escrowV2, H), opened(f.escrowV2, H2)])).toEqual({ refused: true, code: "tempo/ambiguous" });
    expect(await run([opened("0x20c0000000000000000000000000000000000001", H)])).toEqual({ refused: true, code: "tempo/open-not-found" });
    // The v1 escrow's ChannelOpened carries the salt, read where the option names that escrow on v1.
    expect(await run([v1])).toEqual({ refused: true, code: "tempo/open-not-found" });
    const refOnV1 = { ...ref, option: V1 };
    expect(await sessionTempo.recover(refOnV1, readerFor("eip155:42431", { status: 1, blockNumber: "100", logs: [v1] }))).toBe(H);
    expect(
      await sessionTempo.recover(refOnV1, readerFor("eip155:42431", { status: 1, blockNumber: "100", logs: [{ ...v1, address: f.escrowV2 }] })),
    ).toEqual({ refused: true, code: "tempo/open-not-found" });
    expect(await run([opened(f.escrowV2, H)], 0)).toEqual({ refused: true, code: "tempo/reverted" });
    expect(await sessionTempo.recover(ref, readerFor("eip155:42431", null))).toEqual({ refused: true, code: "tempo/not-found" });
    // A reader for another network, and a ref that is not an object, answer as the subscription's recover does.
    const other = readerFor("eip155:4217", { status: 1, blockNumber: "100", logs: [opened(f.escrowV2, H)] });
    expect(await sessionTempo.recover(ref, other)).toEqual(await witnessRecover(ref, other));
    expect(await sessionTempo.recover(null as never, other)).toEqual(await witnessRecover(null as never, other));
  });

  it("complete takes a voucher signature of 1 to 8192 bytes: EIP-2098's 64-byte form", async () => {
    const u = unsignedOf(await sessionTempo.build({ challenge: placed(V2), from: f.payer, now: f.now, deposit }, H));
    if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
    const wire = toHex(await openWire(u.funding.call.data));
    const voucher = compact(await payer.signTypedData(forViem(u.voucher(wire))));
    expect(toBytes(voucher).length).toBe(64);
    expect(u.complete(wire, voucher)).toMatchObject({ payload: { signature: voucher } });
    for (const bad of BAD_SIGNATURES) expect(u.complete(wire, bad)).toEqual(malformed);
  });

  it("plant 1: an opening whose signed salt is another ATR's hash", async () => {
    const ch = placed(V2);
    const u = unsignedOf(await sessionTempo.build({ challenge: ch, from: f.payer, now: f.now, deposit }, H));
    if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
    const wire = await openWire(u.funding.call.data);
    const cred = u.complete(toHex(wire), `0x${"66".repeat(65)}`) as MppCredential<MppChallenge>;
    const plantedData = u.funding.call.data.replace(H.slice(2), H2.slice(2)) as ViemHex;
    const planted = { ...cred, payload: { ...cred.payload, transaction: toHex(await openWire(plantedData)) } };
    expect(await sessionTempo.bound(planted)).toEqual(T.plant1.expect);
  });

  // Tempo's session draft (tempoxyz/mpp-specs 79040523, draft-tempo-session-00.md :360-365 and :1228-1229): a v2
  // credential's "`descriptor.operator` matches `methodDetails.operator` when present, or is the zero address when no
  // operator is advertised". The channel id is the draft's keccak256 (:339-352) over the descriptor, the escrow and the
  // chain, encoded with viem.
  it("a v2 descriptor whose operator is not the challenge's operator", async () => {
    const operator = "0x7777777777777777777777777777777777777777" as const;
    const nine = ["address", "address", "address", "address", "bytes32", "address", "bytes32", "address", "uint256"].map((type) => ({ type }));
    const withOperator = JSON.parse(f.requestV2);
    withOperator.methodDetails.operator = operator;
    const opened = async (c: MppChallenge, descriptorOperator?: `0x${string}`): Promise<MppCredential> => {
      const u = unsignedOf(await sessionTempo.build({ challenge: placed(c), from: f.payer, now: f.now, deposit }, H));
      if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
      const cred = u.complete(toHex(await openWire(u.funding.call.data)), `0x${"66".repeat(65)}`) as MppCredential<MppChallenge>;
      if (descriptorOperator === undefined) return cred;
      const d = { ...(cred.payload["descriptor"] as ReturnType<typeof descriptor>), operator: descriptorOperator };
      const low = (a: string) => a.toLowerCase() as `0x${string}`;
      const channelId = keccak256(
        encodeAbiParameters(nine, [low(d.payer), low(d.payee), d.operator, low(d.token), d.salt, d.authorizedSigner, d.expiringNonceHash, low(f.escrowV2), 42431n]),
      );
      return { ...cred, payload: { ...cred.payload, descriptor: d, channelId } };
    };
    const named = challenge("tempo", "session", JSON.stringify(withOperator));
    const built = await opened(named);
    expect((built.payload["descriptor"] as { operator: string }).operator).toBe(operator);
    expect(await sessionTempo.bound(built)).toBe(H);
    const mismatch = { refused: true, code: "tempo/descriptor-mismatch" };
    for (const [c, other, name] of [[named, ZERO, "the zero operator under a named one"], [V2, operator, "an operator under none"]] as const) {
      const cred = await opened(c, other);
      expect(await sessionTempo.bound(cred), name).toEqual(mismatch);
      expect(await echoedRef(sessionTempo.reference)(cred), name).toEqual(mismatch);
      const voucher = { ...cred, payload: { ...cred.payload, action: "voucher" } };
      expect(await sessionTempo.channel.boundWithin(voucher), name).toEqual(mismatch);
    }
  });

  // Tempo's session draft (tempoxyz/mpp-specs 79040523, draft-tempo-session-00.md :366-367 and :1187-1189): a v2
  // credential's "`descriptor.expiringNonceHash` matches the open transaction being broadcast", and (:1182-1183) the
  // server recovers "the `payer` address from the transaction"; (:870-872) "the descriptor matches the signed open
  // transaction", whose open call carries payee, operator, token, deposit, salt and authorizedSigner in that order
  // (Tempo's ITIP20ChannelReserve, tempoxyz/tempo tempo/v1.19.3 crates/contracts/src/precompiles/tip20_channel_reserve.rs:65). TS2's opening carries TS2.expectNonceHash, ox's
  // encodeForSigning and the sender; a row's descriptor names another hash, another payer with the hash ox's
  // encodeForSigning gives under it, or another payee, token or authorizedSigner than the call, and its channel id is the
  // draft's keccak256 (:339-352) over that descriptor, encoded with viem. A voucher carries the descriptor and no
  // transaction, so its salt is read through the channel id alone.
  it("agreedRefusals: a v2 opening whose descriptor is not its transaction's", async () => {
    type Address = `0x${string}`;
    type Row = {
      case: string;
      sessionProtocol?: string;
      transactionChainId?: number;
      faults?: string[];
      senderSignature?: string;
      from?: Address;
      padding?: number;
      payer?: Address;
      payee?: Address;
      token?: Address;
      authorizedSigner?: Address;
      expiringNonceHash?: `0x${string}`;
      expect: string;
    };
    const rows = rowsOf(T.agreedRefusals.rows as Row[], "mpp-session-tempo.json agreedRefusals.rows", {
      exact: 5,
      keep: [
        "the v2 descriptor rows, which carry no sessionProtocol, transactionChainId, faults, senderSignature, from or padding",
        (r) =>
          r.sessionProtocol === undefined &&
          r.transactionChainId === undefined &&
          r.faults === undefined &&
          r.senderSignature === undefined &&
          r.from === undefined &&
          r.padding === undefined,
      ],
      leave: [
        'the v1 rows, which "agreedRefusals: a v1 opening whose channelId is not its transaction\'s" runs, the transactionChainId rows, which "agreedRefusals: an opening whose transaction is signed for another chain than the challenge\'s" runs, the faults rows, which "agreedRefusals: an opening with two faults is refused for the one the draft checks first" runs, the senderSignature rows, which "agreedRefusals: an opening whose transaction carries a 0x03 keychain signature" runs, and the from and padding rows, which "agreedRefusals: build\'s voucher and complete refuse a transaction with the code bound gives the credential complete would give" runs',
        (r) =>
          r.sessionProtocol === "v1" ||
          r.transactionChainId !== undefined ||
          r.faults !== undefined ||
          r.senderSignature !== undefined ||
          r.from !== undefined ||
          r.padding !== undefined,
      ],
    });
    const Tx = TempoTransaction.z_TxEnvelopeTempo;
    const nine = ["address", "address", "address", "address", "bytes32", "address", "bytes32", "address", "uint256"].map((type) => ({ type }));
    const low = (a: string) => a.toLowerCase() as `0x${string}`;
    const u = unsignedOf(await sessionTempo.build({ challenge: placed(V2), from: f.payer, now: f.now, deposit }, H));
    if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
    const wire = toHex(await openWire(u.funding.call.data));
    const cred = u.complete(wire, `0x${"66".repeat(65)}`) as MppCredential<MppChallenge>;
    const built = cred.payload["descriptor"] as ReturnType<typeof descriptor>;
    expect(built.expiringNonceHash).toBe(T.TS2.expectNonceHash);
    expect(await sessionTempo.bound(cred)).toBe(H);
    const signed = Tx.encodeForSigning(Tx.deserialize(wire as never));
    for (const row of rows) {
      if (row.payer !== undefined) expect(keccak256(concat([signed, row.payer])), row.case).toBe(row.expiringNonceHash);
      const members = (["payer", "payee", "token", "authorizedSigner", "expiringNonceHash"] as const).filter((k) => row[k] !== undefined);
      expect(members.length, row.case).toBeGreaterThan(0);
      const d = { ...built, ...Object.fromEntries(members.map((k) => [k, row[k]!])) };
      const channelId = keccak256(
        encodeAbiParameters(nine, [low(d.payer), low(d.payee), d.operator, low(d.token), d.salt, d.authorizedSigner, d.expiringNonceHash, low(f.escrowV2), 42431n]),
      );
      const planted = { ...cred, payload: { ...cred.payload, descriptor: d, channelId } };
      const refused = { refused: true, code: row.expect };
      expect(await sessionTempo.bound(planted), row.case).toEqual(refused);
      expect(await echoedRef(sessionTempo.reference)(planted), row.case).toEqual(refused);
      const within = { challenge: { ...V2, id: "seller-own-id" }, opening: planted, cumulativeAmount: 1n, action: "voucher" };
      expect(await sessionTempo.buildWithin(within as Parameters<typeof sessionTempo.buildWithin>[0], H), row.case).toEqual(refused);
      expect(await sessionTempo.channel.boundWithin({ ...planted, payload: { ...planted.payload, action: "voucher" } }), row.case).toBe(H);
    }
  });

  // The payer is the address Tempo recovers from the open transaction's signature (draft-tempo-session-00 :1182-1183).
  // Tempo's signature forms (tempoxyz/tempo tempo/v1.19.3, crates/primitives/src/transaction/tt_signature.rs): secp256k1's
  // 65 bytes, P256 (0x01), WebAuthn (0x02), and keychain, an account and an inner signature: 0x03, whose inner
  // signature signs the hash, and 0x04, whose inner signature signs keccak256(0x04 ‖ the hash ‖ the account). Tempo
  // refuses 0x03 once T1C is active (tempoxyz/tempo tempo/v1.19.3, crates/evm/src/handler.rs:1415-1426, validate_version), as it is on
  // chains 4217 and 42431, so the forms that give a sender are the other four, and 0x03 is among the forms refused
  // below. Each signature here is written with ox's SignatureEnvelope.serialize, P256's and WebAuthn's signed with
  // noble's p256, and its sender is ox's extractAddress with root true. An opening built for that sender gives H.
  // build's voucher and complete for another payer refuse the transaction with tempo/descriptor-mismatch, the code
  // bound gives the credential complete would give for it, whose descriptor names that payer (completedFor).
  it("v2: the descriptor's payer is the open transaction's sender, in each Tempo signature form", async () => {
    const Sig = TempoTransaction.z_SignatureEnvelope;
    const ch = placed(V2);
    const u = unsignedOf(await sessionTempo.build({ challenge: ch, from: f.payer, now: f.now, deposit }, H));
    if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
    const data = u.funding.call.data;
    const voucherSignature = `0x${"66".repeat(65)}` as const;
    const buildFor = async (from: `0x${string}`) => unsignedOf(await sessionTempo.build({ challenge: ch, from, now: f.now, deposit }, H));
    const openedBy = async (from: `0x${string}`, wire: Uint8Array) => (await buildFor(from)).complete(toHex(wire), voucherSignature) as MppCredential;
    const p256Key = new Uint8Array(32).fill(7);
    const point = p256.getPublicKey(p256Key, false);
    const publicKey = { prefix: 4, x: BigInt(toHex(point.subarray(1, 33))), y: BigInt(toHex(point.subarray(33))) };
    const rs = (hash: ViemHex) => {
      const sig = p256.sign(toBytes(hash), p256Key, { prehash: false });
      return { r: BigInt(toHex(sig.subarray(0, 32))), s: BigInt(toHex(sig.subarray(32))) };
    };
    const secp = async (hash: ViemHex) => {
      const p = parseSignature(await sig65(hash));
      return { type: "secp256k1", signature: { r: BigInt(p.r), s: BigInt(p.s), yParity: p.yParity } };
    };
    const OTHER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
    const webAuthn = { authenticatorData: `0x${"49".repeat(32)}0500000000`, clientDataJSON: '{"type":"webauthn.get"}' };
    const forms: [string, (hash: ViemHex) => Promise<unknown>][] = [
      ["secp256k1", secp],
      ["p256", async (hash) => ({ type: "p256", signature: rs(hash), publicKey, prehash: false })],
      ["webAuthn", async (hash) => ({ type: "webAuthn", signature: rs(hash), publicKey, metadata: webAuthn })],
      ["keychain v2", async (hash) => ({ type: "keychain", version: "v2", userAddress: OTHER, inner: await secp(keccak256(concat(["0x04", hash, OTHER]))) })],
    ];
    const senders: string[] = [];
    const mismatch = { refused: true, code: "tempo/descriptor-mismatch" };
    for (const [name, form] of forms) {
      let sender = "" as `0x${string}`;
      const t = await signedWire([[f.escrowV2, "0x", data]], async (hash) => {
        const envelope = await form(hash);
        sender = Sig.extractAddress({ payload: hash, signature: envelope as never, root: true });
        return Sig.serialize(envelope as never) as ViemHex;
      });
      senders.push(sender.toLowerCase());
      const bySender = await openedBy(sender, t.wire);
      expect(await sessionTempo.bound(bySender), name).toBe(H);
      expect(completedFor(bySender, t, sender), name).toEqual(bySender);
      const another = sender.toLowerCase() === f.payer.toLowerCase() ? OTHER : f.payer;
      const forAnother = await buildFor(another);
      expect(forAnother.voucher(toHex(t.wire)), name).toEqual(mismatch);
      expect(forAnother.complete(toHex(t.wire), voucherSignature), name).toEqual(mismatch);
      expect(await sessionTempo.bound(completedFor(bySender, t, another)), name).toEqual(mismatch);
    }
    const p256Address = `0x${keccak256(point.subarray(1)).slice(26)}`;
    expect(senders).toEqual([f.payer, p256Address, p256Address, OTHER].map((a) => a.toLowerCase()));
    // Any other signature form, the 0x03 keychain form among them (Tempo's transaction specification rejects it from
    // T1C onward, "Keychain"), a secp256k1 v outside 0, 1, 27, 28 and 35 up, or an s in the upper half of the order
    // gives no sender: build's voucher and complete refuse the transaction, and bound refuses the credential complete
    // gives for the secp256k1 form, carrying that transaction in its place.
    const own = await openedBy(f.payer, await openWire(data));
    const txMalformed = { refused: true, code: "tempo/tx-malformed" };
    const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const highS = (sig: ViemHex) => {
      const p = parseSignature(sig);
      return concat([p.r, toHex(n - BigInt(p.s), { size: 32 }), toHex(p.yParity === 0 ? 28 : 27, { size: 1 })]);
    };
    for (const [name, signer] of [
      ["type 0x09", async () => `0x09${"11".repeat(129)}` as ViemHex],
      ["keychain 0x03", async (hash: ViemHex) => Sig.serialize({ type: "keychain", version: "v1", userAddress: f.payer, inner: await secp(hash) } as never)],
      ["v 29", async (hash: ViemHex) => `${(await sig65(hash)).slice(0, 130)}1d` as ViemHex],
      ["high s", async (hash: ViemHex) => highS(await sig65(hash))],
    ] as const) {
      const wire = toHex(await openWire(data, signer));
      expect(u.voucher(wire), name).toEqual(txMalformed);
      expect(u.complete(wire, `0x${"66".repeat(65)}`), name).toEqual(txMalformed);
      expect(await sessionTempo.bound({ ...own, payload: { ...own.payload, transaction: wire } }), name).toEqual(txMalformed);
    }
  });

  // Tempo's session draft (tempoxyz/mpp-specs 79040523, draft-tempo-session-00.md :866-868 and :1181-1184): for v1,
  // the server recovers the payer from the signed open transaction and computes the channelId from it, as the escrow's
  // computeChannelId (:299-312) does. A row's channelId is that keccak256 over the row's payer, encoded with viem; the
  // transaction's sender is fixed.payer.
  it("agreedRefusals: a v1 opening whose channelId is not its transaction's", async () => {
    type Row = {
      case: string;
      sessionProtocol?: string;
      transactionChainId?: number;
      faults?: string[];
      senderSignature?: string;
      from?: `0x${string}`;
      padding?: number;
      payer: `0x${string}`;
      channelId: `0x${string}`;
      expect: string;
    };
    const rows = rowsOf(T.agreedRefusals.rows as Row[], "mpp-session-tempo.json agreedRefusals.rows", {
      exact: 1,
      keep: [
        "the v1 channelId rows",
        (r) =>
          r.sessionProtocol === "v1" &&
          r.transactionChainId === undefined &&
          r.faults === undefined &&
          r.senderSignature === undefined &&
          r.from === undefined &&
          r.padding === undefined,
      ],
      leave: [
        'the v2 rows, which "agreedRefusals: a v2 opening whose descriptor is not its transaction\'s" runs, the transactionChainId rows, which "agreedRefusals: an opening whose transaction is signed for another chain than the challenge\'s" runs, the faults rows, which "agreedRefusals: an opening with two faults is refused for the one the draft checks first" runs, the senderSignature rows, which "agreedRefusals: an opening whose transaction carries a 0x03 keychain signature" runs, and the from and padding rows, which "agreedRefusals: build\'s voucher and complete refuse a transaction with the code bound gives the credential complete would give" runs',
        (r) =>
          r.sessionProtocol === undefined ||
          r.transactionChainId !== undefined ||
          r.faults !== undefined ||
          r.senderSignature !== undefined ||
          r.from !== undefined ||
          r.padding !== undefined,
      ],
    });
    const seven = ["address", "address", "address", "bytes32", "address", "address", "uint256"].map((type) => ({ type }));
    const low = (a: string) => a.toLowerCase() as `0x${string}`;
    const u = unsignedOf(await sessionTempo.build({ challenge: placed(V1), from: f.payer, now: f.now, deposit }, H));
    if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
    expect(u.funding.call.data).toBe(T.TS5.expectOpenCalldata);
    const cred = u.complete(toHex(await openWire(u.funding.call.data, sig65, f.escrowV1)), `0x${"66".repeat(65)}`) as MppCredential<MppChallenge>;
    expect(cred.payload["channelId"]).toBe(T.TS5.expectChannelId);
    expect(await sessionTempo.bound(cred)).toBe(H);
    for (const row of rows) {
      const channelId = keccak256(encodeAbiParameters(seven, [low(row.payer), low(f.recipient), low(f.pathUSD), H, ZERO, low(f.escrowV1), 42431n]));
      expect(channelId, row.case).toBe(row.channelId);
      const planted = { ...cred, payload: { ...cred.payload, channelId: row.channelId } };
      const refused = { refused: true, code: row.expect };
      expect(await sessionTempo.bound(planted), row.case).toEqual(refused);
      expect(await echoedRef(sessionTempo.reference)(planted), row.case).toEqual(refused);
      const within = { challenge: { ...V1, id: "seller-own-id" }, opening: planted, cumulativeAmount: 1n, action: "voucher" };
      expect(await sessionTempo.buildWithin(within as Parameters<typeof sessionTempo.buildWithin>[0], H), row.case).toEqual(refused);
    }
  });

  // The same rule from the transaction's side: a v1 open transaction opens the channel computeChannelId
  // (draft-tempo-session-00 :299-312) gives over its sender and the payee, token, salt and authorizedSigner of its open
  // call, open(payee, token, deposit, salt, authorizedSigner) (:429-435), each call encoded here with viem. build's
  // channelId is over the buyer's address and the challenge's recipient and currency, so a transaction whose call names
  // another party, or that another key signs, opens another channel: build's voucher and complete refuse it with
  // mpp/channel-not-bound, the code bound and reference give the credential complete would give for it (completedFor).
  // The second key's address, 0x3C44…93BC, is the third of Hardhat's default development accounts.
  it("v1: the payload's channelId is the channel its open transaction opens", async () => {
    const OTHER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
    const otherKey = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
    expect(privateKeyToAccount(otherKey).address).toBe(OTHER);
    const byOther = async (hash: ViemHex) => {
      const s = await sign({ hash, privateKey: otherKey });
      return concat([s.r, s.s, toHex(Number(s.v), { size: 1 })]);
    };
    const v1Open = parseAbi(["function open(address payee, address token, uint128 deposit, bytes32 salt, address authorizedSigner)"]);
    const args: readonly unknown[] = [f.recipient.toLowerCase(), f.pathUSD, deposit, H, ZERO];
    const call = (a: readonly unknown[]) => encodeFunctionData({ abi: v1Open, functionName: "open", args: a as never });
    expect(call(args)).toBe(T.TS5.expectOpenCalldata);
    const signedCall = (a: readonly unknown[], signer = sig65) => signedWire([[f.escrowV1, "0x", call(a)]], signer);
    const wire = async (a: readonly unknown[], signer = sig65) => (await signedCall(a, signer)).wire;
    const ch = placed(V1);
    const voucherSignature = `0x${"66".repeat(65)}` as const;
    const buildFor = async (from: `0x${string}`) => unsignedOf(await sessionTempo.build({ challenge: ch, from, now: f.now, deposit }, H));
    const openedBy = async (from: `0x${string}`, signed: Uint8Array) => (await buildFor(from)).complete(toHex(signed), voucherSignature) as MppCredential;
    const own = await openedBy(f.payer, await wire(args));
    expect(await sessionTempo.bound(own)).toBe(H);
    const byOtherOpened = await openedBy(OTHER, await wire(args, byOther));
    expect(await sessionTempo.bound(byOtherOpened)).toBe(H);
    expect(completedFor(own, await signedCall(args, byOther), OTHER)).toEqual(byOtherOpened);
    const mismatch = { refused: true, code: "mpp/channel-not-bound" };
    const cases: [string, `0x${string}`, ReturnType<typeof signedCall>][] = [
      ["the call's payee another", f.payer, signedCall([OTHER, ...args.slice(1)])],
      ["the call's token another", f.payer, signedCall([args[0], OTHER, ...args.slice(2)])],
      ["the call's authorizedSigner another", f.payer, signedCall([...args.slice(0, 4), OTHER])],
      ["another key signs", f.payer, signedCall(args, byOther)],
      ["the build names another payer", OTHER, signedCall(args)],
    ];
    for (const [name, from, signed] of cases) {
      const t = await signed;
      const u = await buildFor(from);
      expect(u.voucher(toHex(t.wire)), name).toEqual(mismatch);
      expect(u.complete(toHex(t.wire), voucherSignature), name).toEqual(mismatch);
      const cred = completedFor(own, t, from);
      expect(await sessionTempo.bound(cred), name).toEqual(mismatch);
      expect(await echoedRef(sessionTempo.reference)(cred), name).toEqual(mismatch);
    }
    // A signature that gives no sender, a secp256k1 v outside 0, 1, 27, 28 and 35 up, is refused as on v2: by build's
    // voucher and complete, and by bound in the credential complete gives for the transaction fixed.payer signs, carrying
    // it in its place. So is a payee, token or authorizedSigner word whose first 12 bytes are not zero, which ABI decoding
    // does not take as an address.
    const malformedTx = { refused: true, code: "tempo/tx-malformed" };
    const v29 = async (hash: ViemHex) => `${(await sig65(hash)).slice(0, 130)}1d` as ViemHex;
    const noSender = toHex(await wire(args, v29));
    const byPayer = unsignedOf(await sessionTempo.build({ challenge: ch, from: f.payer, now: f.now, deposit }, H));
    expect(byPayer.voucher(noSender)).toEqual(malformedTx);
    expect(byPayer.complete(noSender, voucherSignature)).toEqual(malformedTx);
    expect(await sessionTempo.bound({ ...own, payload: { ...own.payload, transaction: noSender } })).toEqual(malformedTx);
    for (const word of [0, 1, 4]) {
      const data = call(args);
      const at = 10 + 64 * word;
      const t = await signedWire([[f.escrowV1, "0x", `${data.slice(0, at)}01${data.slice(at + 2)}`]]);
      expect(byPayer.voucher(toHex(t.wire)), `word ${word}`).toEqual(malformedTx);
      expect(byPayer.complete(toHex(t.wire), voucherSignature), `word ${word}`).toEqual(malformedTx);
      expect(await sessionTempo.bound(completedFor(own, t)), `word ${word}`).toEqual(malformedTx);
    }
  });

  // The descriptor matches the signed open transaction (draft-tempo-session-00 :870-872 and :1181-1184): its payee,
  // operator, token and authorizedSigner are words 0, 1, 2 and 5 of open(payee, operator, token, deposit, salt,
  // authorizedSigner) (Tempo's ITIP20ChannelReserve, tempoxyz/tempo tempo/v1.19.3 tip20_channel_reserve.rs:65), each call encoded here with viem
  // 2.57.4's tempo Abis.tip20ChannelReserve. build's descriptor names the challenge's recipient, operator and currency
  // and the buyer's authorizedSigner, so a transaction whose call names another party opens a channel other than the
  // descriptor's: build's voucher and complete refuse it with tempo/descriptor-mismatch, the code bound, reference and
  // buildWithin give the credential complete would give for it (completedFor).
  it("v2: the descriptor's payee, operator, token and authorizedSigner are its open call's", async () => {
    const OTHER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
    const args: readonly unknown[] = [f.recipient.toLowerCase(), ZERO, f.pathUSD, deposit, H, ZERO];
    const call = (a: readonly unknown[]) => encodeFunctionData({ abi: TempoAbis.tip20ChannelReserve, functionName: "open", args: a as never });
    expect(call(args)).toBe(T.TS1.expectCalldata);
    const u = unsignedOf(await sessionTempo.build({ challenge: placed(V2), from: f.payer, now: f.now, deposit }, H));
    const voucherSignature = `0x${"66".repeat(65)}` as const;
    const signedCall = (a: readonly unknown[]) => signedWire([[f.escrowV2, "0x", call(a)]]);
    const own = u.complete(toHex((await signedCall(args)).wire), voucherSignature) as MppCredential;
    expect(await sessionTempo.bound(own)).toBe(H);
    const mismatch = { refused: true, code: "tempo/descriptor-mismatch" };
    for (const [name, i] of [["payee", 0], ["operator", 1], ["token", 2], ["authorizedSigner", 5]] as const) {
      const other = args.map((x, j) => (j === i ? OTHER : x));
      const t = await signedCall(other);
      expect(u.voucher(toHex(t.wire)), name).toEqual(mismatch);
      expect(u.complete(toHex(t.wire), voucherSignature), name).toEqual(mismatch);
      const cred = completedFor(own, t);
      expect((cred.payload["descriptor"] as Record<string, string>)[name]!.toLowerCase(), name).toBe(String(args[i]).toLowerCase());
      expect(await sessionTempo.bound(cred), name).toEqual(mismatch);
      expect(await echoedRef(sessionTempo.reference)(cred), name).toEqual(mismatch);
      const within = { challenge: { ...V2, id: "seller-own-id" }, opening: cred, cumulativeAmount: 1n, action: "voucher" };
      expect(await sessionTempo.buildWithin(within as Parameters<typeof sessionTempo.buildWithin>[0], H), name).toEqual(mismatch);
    }
    // One of those words whose first 12 bytes are not zero, which ABI decoding does not take as an address.
    const txMalformed = { refused: true, code: "tempo/tx-malformed" };
    for (const word of [0, 1, 2, 5]) {
      const data = call(args);
      const at = 10 + 64 * word;
      const t = await signedWire([[f.escrowV2, "0x", `${data.slice(0, at)}01${data.slice(at + 2)}`]]);
      expect(u.voucher(toHex(t.wire)), `word ${word}`).toEqual(txMalformed);
      expect(u.complete(toHex(t.wire), voucherSignature), `word ${word}`).toEqual(txMalformed);
      expect(await sessionTempo.bound(completedFor(own, t)), `word ${word}`).toEqual(txMalformed);
    }
  });

  // Tempo's session draft (tempoxyz/mpp-specs 79040523, draft-tempo-session-00.md :315-316, :356-357 and :1228-1229)
  // binds the channel to the escrow and the chain, methodDetails.chainId, which is 4217 where a v1 challenge names none
  // (:613), and the server broadcasts the signed open transaction (:860-863). The chain id is the first field of that
  // transaction, read here with viem's fromRlp. A row's opening is build's for its protocol's challenge, both for chain
  // 42431: signed for 42431, complete gives the credential and bound gives H. Signed for the row's chain, build's voucher
  // and complete refuse that transaction, and bound, reference and buildWithin refuse the credential that carries it.
  it("agreedRefusals: an opening whose transaction is signed for another chain than the challenge's", async () => {
    type Row = { case: string; sessionProtocol?: string; transactionChainId?: number; expect: string };
    const rows = rowsOf(T.agreedRefusals.rows as Row[], "mpp-session-tempo.json agreedRefusals.rows", {
      exact: 2,
      keep: ["the transactionChainId rows", (r) => r.transactionChainId !== undefined],
      leave: [
        "the descriptor and channelId rows, which the two tests above run, and the faults, senderSignature, from and padding rows, which the three tests below run",
        (r) => r.transactionChainId === undefined,
      ],
    });
    const voucherSignature = `0x${"66".repeat(65)}` as const;
    const openedOn = async (ch: ReturnType<typeof placed>, escrow: string, chainId: number) => {
      const u = unsignedOf(await sessionTempo.build({ challenge: ch, from: f.payer, now: f.now, deposit }, H));
      if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
      const wire = toHex(await openWire(u.funding.call.data, sig65, escrow, chainId));
      expect(fromRlp(`0x${wire.slice(4)}`)[0]).toBe(num(chainId));
      return { chain: u.funding.chainId, u, wire };
    };
    /** The credential complete gives for the transaction signed for the challenge's chain, carrying `wire` in its place. */
    const carrying = (own: Awaited<ReturnType<typeof openedOn>>, wire: `0x${string}`) => {
      const cred = own.u.complete(own.wire, voucherSignature) as MppCredential<MppChallenge>;
      return { ...cred, payload: { ...cred.payload, transaction: wire } };
    };
    for (const row of rows) {
      const v1 = row.sessionProtocol === "v1";
      const ch = placed(v1 ? V1 : V2);
      const escrow = v1 ? f.escrowV1 : f.escrowV2;
      const own = await openedOn(ch, escrow, 42431);
      expect(own.chain, row.case).toBe(42431);
      expect(await sessionTempo.bound(own.u.complete(own.wire, voucherSignature)), row.case).toBe(H);
      const other = await openedOn(ch, escrow, row.transactionChainId!);
      const refused = { refused: true, code: row.expect };
      expect(other.u.voucher(other.wire), row.case).toEqual(refused);
      expect(other.u.complete(other.wire, voucherSignature), row.case).toEqual(refused);
      const cred = carrying(own, other.wire);
      expect(await sessionTempo.bound(cred), row.case).toEqual(refused);
      expect(await echoedRef(sessionTempo.reference)(cred), row.case).toEqual(refused);
      const within = { challenge: { ...(v1 ? V1 : V2), id: "seller-own-id" }, opening: cred, cumulativeAmount: 1n, action: "voucher" };
      expect(await sessionTempo.buildWithin(within as Parameters<typeof sessionTempo.buildWithin>[0], H), row.case).toEqual(refused);
      // viem's tempo Transaction.deserialize reads neither "0x76", the type byte with no RLP list after it, nor "0x", no
      // bytes at all, as a Tempo transaction: voucher and complete refuse each with tempo/tx-malformed, the code bound
      // gives the credential that carries it.
      for (const undecodable of ["0x76", "0x"] as const) {
        const label = `${row.case}: ${undecodable}`;
        const txMalformed = { refused: true, code: "tempo/tx-malformed" };
        expect(() => TempoTransaction.deserialize(undecodable as never), label).toThrow();
        expect(own.u.voucher(undecodable), label).toEqual(txMalformed);
        expect(own.u.complete(undecodable, voucherSignature), label).toEqual(txMalformed);
        expect(await sessionTempo.bound(carrying(own, undecodable)), label).toEqual(txMalformed);
      }
    }
    const bare = JSON.parse(f.requestV1);
    delete bare.methodDetails.chainId;
    const v1Bare = placed(challenge("tempo", "session", JSON.stringify(bare)));
    const onDefault = await openedOn(v1Bare, f.escrowV1, 4217);
    expect(onDefault.chain).toBe(4217);
    expect(await sessionTempo.bound(onDefault.u.complete(onDefault.wire, voucherSignature))).toBe(H);
    const off = await openedOn(v1Bare, f.escrowV1, 42431);
    expect(off.u.complete(off.wire, voucherSignature)).toEqual({ refused: true, code: "tempo/tx-malformed" });
    expect(await sessionTempo.bound(carrying(onDefault, off.wire))).toEqual({ refused: true, code: "tempo/tx-malformed" });
  });

  // Tempo's session draft (tempoxyz/mpp-specs 79040523, draft-tempo-session-00.md :1180-1189) orders the open
  // verification: "Decode the signed transaction from `transaction`, verify it calls `open()` on the expected escrow
  // contract with correct parameters. Recover the `payer` address from the transaction, infer `authorizedSigner` from
  // the calldata, and compute `channelId` deterministically", then "For v2, servers MUST also verify the payload
  // `descriptor`, the computed `channelId`, the descriptor `expiringNonceHash`". Each opening here is build's, its
  // transaction laid out as openWire lays one out, with each fault the row names applied; a v2 descriptor's
  // expiringNonceHash is keccak256 of the bytes the sender signed and the payer, and its channel id the draft's
  // keccak256 (:339-352), both computed with viem. A payload channelId that is not a hash is read where the draft
  // compares the channel id it computes, after the payer is recovered. Each fault alone is refused with its own code,
  // and the two together with the code of the one the draft checks first, the row's. build's voucher and complete give
  // the code bound gives the credential complete would give for a transaction: given the row's transaction, the row's
  // code, its transaction's fault being the first (a channelId or channelIdNotHash fault is the payload's, which
  // complete writes).
  it("agreedRefusals: an opening with two faults is refused for the one the draft checks first", async () => {
    type Fault = "chain" | "noOpen" | "twoOpens" | "length" | "salt" | "word" | "sender" | "channelId" | "channelIdNotHash";
    type Row = { case: string; sessionProtocol?: string; transactionChainId?: number; faults?: Fault[]; expect: string };
    const rows = rowsOf(T.agreedRefusals.rows as Row[], "mpp-session-tempo.json agreedRefusals.rows", {
      exact: 26,
      keep: ["the faults rows", (r) => r.faults !== undefined],
      leave: [
        "the one-fault rows: the descriptor, channelId and transactionChainId rows, which the three tests above run, and the senderSignature, from and padding rows, which the two tests below run",
        (r) => r.faults === undefined,
      ],
    });
    const ALONE: Record<Fault, (v1: boolean) => string> = {
      chain: () => "tempo/tx-malformed",
      noOpen: () => "tempo/open-not-found",
      twoOpens: () => "tempo/open-ambiguous",
      length: () => "tempo/tx-malformed",
      salt: () => "tempo/salt-not-bound",
      word: () => "tempo/tx-malformed",
      sender: () => "tempo/tx-malformed",
      channelId: (v1) => (v1 ? "mpp/channel-not-bound" : "tempo/descriptor-mismatch"),
      channelIdNotHash: () => "mpp/credential-malformed",
    };
    const nine = ["address", "address", "address", "address", "bytes32", "address", "bytes32", "address", "uint256"].map((type) => ({ type }));
    const low = (a: string) => a.toLowerCase() as `0x${string}`;
    const v29 = async (hash: ViemHex) => `${(await sig65(hash)).slice(0, 130)}1d` as ViemHex;
    const opening = async (v1: boolean, faults: readonly Fault[]): Promise<MppCredential> => {
      const has = (x: Fault) => faults.includes(x);
      const escrow = v1 ? f.escrowV1 : f.escrowV2;
      const u = unsignedOf(await sessionTempo.build({ challenge: placed(v1 ? V1 : V2), from: f.payer, now: f.now, deposit }, H));
      if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
      const own = u.complete(toHex(await openWire(u.funding.call.data, sig65, escrow)), `0x${"66".repeat(65)}`) as MppCredential;
      let data: string = u.funding.call.data;
      const saltAt = 10 + 64 * (v1 ? 3 : 4);
      if (has("salt")) data = `${data.slice(0, saltAt)}${f.H2.slice(2)}${data.slice(saltAt + 64)}`;
      if (has("word")) data = `${data.slice(0, 10)}01${data.slice(12)}`;
      if (has("length")) data = `${data}00`;
      const call = [has("noOpen") ? f.recipient : escrow, "0x", data];
      const { wire, signing } = await signedWire(has("twoOpens") ? [call, call] : [call], has("sender") ? v29 : sig65, has("chain") ? 4217 : 42431);
      const payload: { [k: string]: Json } = { ...own.payload, transaction: toHex(wire) };
      if (!v1) {
        const built = own.payload["descriptor"] as ReturnType<typeof descriptor>;
        const d = { ...built, expiringNonceHash: keccak256(concat([signing, f.payer])) };
        payload["descriptor"] = d;
        payload["channelId"] = keccak256(
          encodeAbiParameters(nine, [low(d.payer), low(d.payee), d.operator, low(d.token), d.salt, d.authorizedSigner, d.expiringNonceHash, low(f.escrowV2), 42431n]),
        );
      }
      if (has("channelId")) payload["channelId"] = `0x${"22".repeat(32)}`;
      if (has("channelIdNotHash")) payload["channelId"] = "0x12";
      return { ...own, payload };
    };
    for (const v1 of [false, true]) {
      const none = await opening(v1, []);
      if (!v1) expect(keccak256(concat([(await signedWire([[f.escrowV2, "0x", T.TS1.expectCalldata]])).signing, f.payer]))).toBe(T.TS2.expectNonceHash);
      expect(await sessionTempo.bound(none), v1 ? "v1" : "v2").toBe(H);
    }
    const inPayload = (fault: Fault) => fault === "channelId" || fault === "channelIdNotHash";
    const voucherSignature = `0x${"66".repeat(65)}` as const;
    for (const row of rows) {
      const v1 = row.sessionProtocol === "v1";
      const faults = row.faults!;
      expect(faults, row.case).toHaveLength(2);
      const u = unsignedOf(await sessionTempo.build({ challenge: placed(v1 ? V1 : V2), from: f.payer, now: f.now, deposit }, H));
      for (const fault of faults) {
        const alone = await opening(v1, [fault]);
        const code = { refused: true, code: ALONE[fault](v1) };
        expect(await sessionTempo.bound(alone), `${row.case}: ${fault} alone`).toEqual(code);
        if (inPayload(fault)) continue;
        const wire = alone.payload["transaction"] as `0x${string}`;
        expect(u.voucher(wire), `${row.case}: ${fault} alone`).toEqual(code);
        expect(u.complete(wire, voucherSignature), `${row.case}: ${fault} alone`).toEqual(code);
      }
      expect(ALONE[faults[0]!](v1), row.case).toBe(row.expect);
      expect(ALONE[faults[1]!](v1), row.case).not.toBe(row.expect);
      expect(inPayload(faults[0]!), row.case).toBe(false);
      const both = await opening(v1, faults);
      const refused = { refused: true, code: row.expect };
      expect(await sessionTempo.bound(both), row.case).toEqual(refused);
      expect(await echoedRef(sessionTempo.reference)(both), row.case).toEqual(refused);
      const wire = both.payload["transaction"] as `0x${string}`;
      expect(u.voucher(wire), row.case).toEqual(refused);
      expect(u.complete(wire, voucherSignature), row.case).toEqual(refused);
    }
  });

  // Tempo's transaction specification (docs.tempo.xyz, Tempo Transactions Specification, "Keychain" and "Transaction
  // Validation", step 1): "The legacy `0x03` format is rejected from T1C onward." tempoxyz/tempo tempo/v1.19.3 activates T1C
  // on chain 4217 at 1773327600 and on chain 42431 at 1773068400 (crates/hardfork/src/constants.rs), and its handler
  // refuses a 0x03 signature once T1C is active, the sender's and each aa_authorization_list entry's
  // (crates/evm/src/handler.rs:1415-1426, validate_version). An entry is rlp([chain_id, address, nonce, signature])
  // (crates/primitives/src/transaction/tt_authorization.rs), its signature over EIP-7702's keccak256(0x05 ‖
  // rlp([chain_id, address, nonce])). A row's opening is build's from fixed.payer for its protocol's challenge, its open
  // call in a transaction of TS2's other fields whose aa_authorization_list holds the row's entries. Each signature is a
  // keychain signature for fixed.payer in the form the row names, written with ox's SignatureEnvelope.serialize, its
  // inner signature by the row's accessKey, and ox's extractAddress reads fixed.payer from it; the transaction's bytes
  // hash to the row's expectSha256 (GNU coreutils sha256sum). build's voucher and complete refuse that transaction, and
  // bound, reference and buildWithin refuse the credential complete would give for it: the one complete gives for the
  // transaction fixed.payer signs, carrying this transaction in its place, on v2 with the descriptor's expiringNonceHash
  // keccak256 of the bytes this transaction's sender signed and fixed.payer, and the channel id the draft's keccak256
  // (:339-352) over that descriptor, encoded with viem. The same opening with every signature in the 0x04 form is
  // completed, gives H, a search and a voucher built within it, and complete's credential for it is the one so made.
  it("agreedRefusals: an opening whose transaction carries a 0x03 keychain signature", async () => {
    type Entry = { chainId: number; address: ViemHex; nonce: number; signature: string };
    type Row = {
      case: string;
      sessionProtocol?: string;
      senderSignature?: string;
      authorizationList?: Entry[];
      accessKey: ViemHex;
      expectSha256: string;
      expect: string;
    };
    const rows = rowsOf(T.agreedRefusals.rows as Row[], "mpp-session-tempo.json agreedRefusals.rows", {
      exact: 4,
      keep: ["the senderSignature rows", (r) => r.senderSignature !== undefined],
      leave: [
        "the descriptor, channelId, transactionChainId and faults rows, which the tests above run, and the from and padding rows, which the test below runs",
        (r) => r.senderSignature === undefined,
      ],
    });
    const Sig = TempoTransaction.z_SignatureEnvelope;
    const Tx = TempoTransaction.z_TxEnvelopeTempo;
    const nine = ["address", "address", "address", "address", "bytes32", "address", "bytes32", "address", "uint256"].map((type) => ({ type }));
    const low = (a: string) => a.toLowerCase() as `0x${string}`;
    const voucherSignature = `0x${"66".repeat(65)}` as const;
    const VERSION: Record<string, "v1" | "v2" | undefined> = { "keychain-v1": "v1", "keychain-v2": "v2" };
    /** build's opening for the challenge of one protocol, the credential complete would give for a transaction, and the transaction. */
    const openingFor = async (v1: boolean) => {
      const V = v1 ? V1 : V2;
      const u = unsignedOf(await sessionTempo.build({ challenge: placed(V), from: f.payer, now: f.now, deposit }, H));
      if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
      const call = [v1 ? f.escrowV1 : f.escrowV2, "0x", u.funding.call.data] as const;
      const own = u.complete(toHex(await openWire(u.funding.call.data, sig65, call[0])), voucherSignature) as MppCredential;
      const carrying = (t: { wire: Uint8Array; signing: ViemHex }): MppCredential => {
        const payload: { [k: string]: Json } = { ...own.payload, transaction: toHex(t.wire) };
        if (!v1) {
          const d = { ...(own.payload["descriptor"] as ReturnType<typeof descriptor>), expiringNonceHash: keccak256(concat([t.signing, f.payer])) };
          payload["descriptor"] = d;
          payload["channelId"] = keccak256(
            encodeAbiParameters(nine, [low(d.payer), low(d.payee), d.operator, low(d.token), d.salt, d.authorizedSigner, d.expiringNonceHash, low(f.escrowV2), 42431n]),
          );
        }
        return { ...own, payload };
      };
      const within = (opening: MppCredential) =>
        ({ challenge: { ...V, id: "seller-own-id" }, opening, cumulativeAmount: 1n, action: "voucher" }) as Parameters<typeof sessionTempo.buildWithin>[0];
      const signed = (signer: (hash: ViemHex) => Promise<ViemHex>, list: readonly unknown[] = []) => signedWire([call], signer, 42431, list);
      return { u, carrying, within, signed };
    };
    for (const row of rows) {
      const entries = row.authorizationList ?? [];
      const forms = [row.senderSignature!, ...entries.map((a) => a.signature)];
      expect(forms.filter((form) => form === "keychain-v1"), row.case).toHaveLength(1);
      expect(forms.every((form) => VERSION[form] !== undefined), row.case).toBe(true);
      const { u, carrying, within, signed } = await openingFor(row.sessionProtocol === "v1");
      /** A keychain signature for fixed.payer over `hash`: 0x03's inner signature signs the hash, 0x04's keccak256(0x04 ‖ the hash ‖ fixed.payer). */
      const keychain = async (form: string, hash: ViemHex) => {
        const version = VERSION[form]!;
        const inner = await sign({ hash: version === "v1" ? hash : keccak256(concat(["0x04", hash, f.payer])), privateKey: row.accessKey });
        const envelope = { type: "keychain", version, userAddress: f.payer, inner: { type: "secp256k1", signature: { r: BigInt(inner.r), s: BigInt(inner.s), yParity: inner.yParity } } };
        expect(Sig.extractAddress({ payload: hash, signature: envelope as never, root: true }).toLowerCase(), row.case).toBe(f.payer.toLowerCase());
        const serialized = Sig.serialize(envelope as never) as ViemHex;
        expect(serialized.slice(0, 4), row.case).toBe(version === "v1" ? "0x03" : "0x04");
        return serialized;
      };
      /** The opening's transaction, each signature in the form `as` gives for the row's. */
      const transaction = async (as: (form: string) => string) => {
        const list: unknown[] = [];
        for (const a of entries) {
          const tuple = [num(a.chainId), a.address, num(a.nonce)];
          list.push([...tuple, await keychain(as(a.signature), keccak256(concat(["0x05", toRlp(tuple as never)])))]);
        }
        return signed((hash) => keychain(as(row.senderSignature!), hash), list);
      };
      const control = await transaction(() => "keychain-v2");
      const completed = u.complete(toHex(control.wire), voucherSignature) as MppCredential;
      expect(carrying(control), row.case).toEqual(completed);
      expect(u.voucher(toHex(control.wire)), row.case).not.toHaveProperty("refused");
      expect(await sessionTempo.bound(completed), row.case).toBe(H);
      expect(await echoedRef(sessionTempo.reference)(completed), row.case).toHaveProperty("search");
      expect(Object.keys(await sessionTempo.buildWithin(within(completed), H)).sort(), row.case).toEqual(["complete", "requests"]);
      const t = await transaction((form) => form);
      expect(sha256(t.wire), row.case).toBe(row.expectSha256);
      const back = Tx.deserialize(toHex(t.wire) as never);
      expect(back.signature?.type, row.case).toBe("keychain");
      expect((back.authorizationList ?? []).map((a) => (a as { signature?: { type?: string } }).signature?.type), row.case).toEqual(entries.map(() => "keychain"));
      const refused = { refused: true, code: row.expect };
      expect(u.voucher(toHex(t.wire)), row.case).toEqual(refused);
      expect(u.complete(toHex(t.wire), voucherSignature), row.case).toEqual(refused);
      const cred = carrying(t);
      expect(await sessionTempo.bound(cred), row.case).toEqual(refused);
      expect(await echoedRef(sessionTempo.reference)(cred), row.case).toEqual(refused);
      expect(await sessionTempo.buildWithin(within(cred), H), row.case).toEqual(refused);
    }
    // An entry is read for its signature's form alone. One that is not a list of four items whose fourth is a byte string
    // holds no signature to read and is refused tempo/tx-malformed; a 65-byte signature is secp256k1's whatever its first
    // byte, as TempoSignature::from_bytes reads it (crates/primitives/src/transaction/tt_signature.rs), and is not.
    const { u, carrying, signed } = await openingFor(false);
    const tuple = [num(42431), ZERO, "0x"];
    const entrySignature = await sig65(keccak256(concat(["0x05", toRlp(tuple as never)])));
    const startingWith03 = `0x03${entrySignature.slice(4)}` as ViemHex;
    expect(toBytes(startingWith03), "65 bytes starting 0x03").toHaveLength(65);
    const read65 = await signed(sig65, [[...tuple, startingWith03]]);
    expect(u.complete(toHex(read65.wire), voucherSignature), "65 bytes starting 0x03").toEqual(carrying(read65));
    expect(await sessionTempo.bound(carrying(read65)), "65 bytes starting 0x03").toBe(H);
    const txMalformed = { refused: true, code: "tempo/tx-malformed" };
    for (const [name, entry] of [
      ["three items", tuple],
      ["a list in place of the signature", [...tuple, [entrySignature]]],
      ["a byte string in place of the entry", entrySignature],
    ] as const) {
      const t = await signed(sig65, [entry]);
      expect(u.voucher(toHex(t.wire)), name).toEqual(txMalformed);
      expect(u.complete(toHex(t.wire), voucherSignature), name).toEqual(txMalformed);
      expect(await sessionTempo.bound(carrying(t)), name).toEqual(txMalformed);
    }
    // Tempo's T14 upgrade notes: the configurable account signature, 0x05 ‖ rlp([account, config, approvals]), "isn't
    // valid as a fee payer signature, in subblock transactions, or in authorization lists". The entry's signature here is
    // the 0x05 sender signature a T14 node included (tempo-t14-configurable.json, k1/transaction), byte for byte; the same
    // entry with a 65-byte signature is read above.
    const k1 = (T14.entries as { id: string; hex: string }[]).find((e) => e.id === "k1/transaction")!;
    const five = (fromRlp(`0x${k1.hex.slice(4)}`) as unknown[]).at(-1) as ViemHex;
    expect(five.slice(0, 4), "the node's 0x05 signature").toBe("0x05");
    const carries05 = await signed(sig65, [[...tuple, five]]);
    expect(u.voucher(toHex(carries05.wire)), "an entry signed 0x05").toEqual(txMalformed);
    expect(u.complete(toHex(carries05.wire), voucherSignature), "an entry signed 0x05").toEqual(txMalformed);
    expect(await sessionTempo.bound(carrying(carries05)), "an entry signed 0x05").toEqual(txMalformed);
  });

  // build's complete returns no credential bound refuses: it gives the code bound gives the credential it would give
  // for a transaction, and voucher refuses the same transactions. A row with from is build's opening from that address,
  // its transaction signed with fixed.payerKey, so its sender, fixed.payer, is not the payer the credential names: on
  // v2 the descriptor's (draft-tempo-session-00 :1181-1184), on v1 the payer of its channelId (:299-312). A row with
  // padding is build's opening with a second call, to fixed.recipient, whose input is that many zero bytes, and its
  // credential is over the credential size bound. Each row's credential is the one complete would give (completedFor);
  // the same transaction without the row's change is completed, and gives H.
  it("agreedRefusals: build's voucher and complete refuse a transaction with the code bound gives the credential complete would give", async () => {
    type Row = { case: string; sessionProtocol?: string; from?: `0x${string}`; padding?: number; expect: string };
    const rows = rowsOf(T.agreedRefusals.rows as Row[], "mpp-session-tempo.json agreedRefusals.rows", {
      exact: 4,
      keep: ["the from and padding rows", (r) => r.from !== undefined || r.padding !== undefined],
      leave: [
        "the descriptor, channelId, transactionChainId, faults and senderSignature rows, which the tests above run",
        (r) => r.from === undefined && r.padding === undefined,
      ],
    });
    const voucherSignature = `0x${"66".repeat(65)}` as const;
    for (const row of rows) {
      const v1 = row.sessionProtocol === "v1";
      const ch = placed(v1 ? V1 : V2);
      const byPayer = unsignedOf(await sessionTempo.build({ challenge: ch, from: f.payer, now: f.now, deposit }, H));
      if (byPayer.funding.kind !== "tempo-call") throw new Error("not a tempo call");
      const open = [v1 ? f.escrowV1 : f.escrowV2, "0x", byPayer.funding.call.data] as const;
      const own = byPayer.complete(toHex((await signedWire([open])).wire), voucherSignature) as MppCredential;
      expect(await sessionTempo.bound(own), row.case).toBe(H);
      const from = row.from ?? f.payer;
      const u = unsignedOf(await sessionTempo.build({ challenge: ch, from, now: f.now, deposit }, H));
      if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
      expect(u.funding.call.data, row.case).toBe(byPayer.funding.call.data);
      const t = await signedWire(row.padding === undefined ? [open] : [open, [f.recipient, "0x", `0x${"00".repeat(row.padding)}`]]);
      const refused = { refused: true, code: row.expect };
      expect(u.voucher(toHex(t.wire)), row.case).toEqual(refused);
      expect(u.complete(toHex(t.wire), voucherSignature), row.case).toEqual(refused);
      const cred = completedFor(own, t, from);
      expect(await sessionTempo.bound(cred), row.case).toEqual(refused);
      expect(await echoedRef(sessionTempo.reference)(cred), row.case).toEqual(refused);
      if (row.from !== undefined) expect(await sessionTempo.bound(byPayer.complete(toHex(t.wire), voucherSignature) as MppCredential), row.case).toBe(H);
    }
  });

  // complete and bound agree at the credential size bound, whatever the transaction's size: the largest padding (a
  // second call's input, as in the padding rows) whose credential bound takes, found by bisection with bound the judge,
  // is completed, and one byte more is refused with bound's code. voucher refuses as complete does with the shortest
  // voucher signature complete takes, one byte, which bound does not read.
  it("complete and bound agree at the credential size bound, voucher as complete with a one-byte signature", async () => {
    const malformed = { refused: true, code: "mpp/credential-malformed" };
    for (const v1 of [false, true]) {
      const label = v1 ? "v1" : "v2";
      const u = unsignedOf(await sessionTempo.build({ challenge: placed(v1 ? V1 : V2), from: f.payer, now: f.now, deposit }, H));
      if (u.funding.kind !== "tempo-call") throw new Error("not a tempo call");
      const open = [v1 ? f.escrowV1 : f.escrowV2, "0x", u.funding.call.data] as const;
      const padded = (n: number) => signedWire([open, [f.recipient, "0x", `0x${"00".repeat(n)}`]]);
      const own = u.complete(toHex((await padded(0)).wire), `0x${"66".repeat(65)}`) as MppCredential;
      const largest = async (signature: `0x${string}`) => {
        const taken = async (n: number) => {
          const c = completedFor(own, await padded(n));
          const answer = await sessionTempo.bound({ ...c, payload: { ...c.payload, signature } });
          if (answer !== H) expect(answer, `${label}: ${n}`).toEqual(malformed);
          return answer === H;
        };
        let lo = 0;
        let hi = 40_000;
        expect(await taken(lo), label).toBe(true);
        expect(await taken(hi), label).toBe(false);
        while (hi - lo > 1) {
          const mid = Math.floor((lo + hi) / 2);
          if (await taken(mid)) lo = mid;
          else hi = mid;
        }
        return lo;
      };
      for (const signature of [`0x${"66".repeat(65)}`, `0x${"66".repeat(8192)}`] as const) {
        const n = await largest(signature);
        const at = u.complete(toHex((await padded(n)).wire), signature);
        expect(await sessionTempo.bound(at as MppCredential), `${label}: ${n}`).toBe(H);
        expect(u.complete(toHex((await padded(n + 1)).wire), signature), `${label}: ${n + 1}`).toEqual(malformed);
      }
      const m = await largest("0x00");
      expect(u.voucher(toHex((await padded(m)).wire)), `${label}: voucher ${m}`).not.toHaveProperty("refused");
      expect(u.voucher(toHex((await padded(m + 1)).wire)), `${label}: voucher ${m + 1}`).toEqual(malformed);
    }
  });

  it("the record", () => {
    expect({ ...sessionTempo.pattern, proves: sessionTempo.data.proves }).toEqual(Object.fromEntries(Object.entries(T.pattern).filter(([k]) => k !== "claims")));
  });
});

describe("the EVM and Tempo sessions' records", () => {
  // The record reads the opening, never a later voucher, so each proves states what the opening shows and none says
  // that later requests in the channel were paid under this ATR. Each voucher signs the channel id, which commits to the
  // salt, H, so each proves ends with that sentence, written word for word.
  it("each proves ends with the voucher's commitment, and none speaks of later requests", () => {
    for (const b of [sessionEvm, sessionTempo]) {
      expect(b.data.proves.endsWith(" Each voucher in this channel signs a commitment to this ATR's hash.")).toBe(true);
      expect(b.data.proves).not.toMatch(/later requests|paid under this ATR|did not meter/i);
    }
  });
});

describe("mpp-subscription-tempo.json", () => {
  const f = U.fixed;
  const SUB = challenge("tempo", "subscription", f.request);
  const ch = placed(SUB);
  const authOf = (a: typeof U.SUB1.authorization, witness: string): TempoKeyAuthorization => ({
    chainId: BigInt(a.chainId),
    keyType: a.keyType,
    keyId: a.keyId,
    expiry: BigInt(a.expiry),
    limits: a.limits.map((l: { token: `0x${string}`; limit: string; period: string }) => ({ token: l.token, limit: BigInt(l.limit), period: BigInt(l.period) })),
    allowedCalls: a.allowedCalls,
    witness: witness as `0x${string}`,
  });

  it("SUB1: the key authorization's RLP, digest and signed form", async () => {
    const a = authOf(U.SUB1.authorization, H);
    const unsigned = encodeKeyAuthorization(a) as Uint8Array;
    expect(unsigned.length).toBe(U.SUB1.expectUnsignedLength);
    expect(keccak256(unsigned)).toBe(U.SUB1.expectDigest);
    expect(keyAuthorizationDigest(a)).toBe(U.SUB1.expectDigest);
    const viemRlp = toRlp([
      num(a.chainId),
      num(a.keyType),
      a.keyId,
      num(a.expiry),
      [[f.pathUSD, num(10000000), num(2592000)]],
      [[f.pathUSD, [["0x95777d59", [f.recipient]]]]],
      H,
    ] as never);
    expect(toHex(unsigned)).toBe(viemRlp.toLowerCase());
    expect(new Date(1797724800 * 1000).toISOString()).toBe("2026-12-20T00:00:00.000Z");
    const u = (await subscriptionTempo.build({ challenge: ch, from: f.payer, now: f.now }, H)) as KeyAuthorizationUnsigned;
    expect(withBigints(u.request.authorization)).toEqual(withBigints(a));
    expect(u.request.digest).toBe(U.SUB1.expectDigest);
    const rootSignature = await sig65(u.request.digest);
    expect(await recoverAddress({ hash: u.request.digest, signature: rootSignature })).toBe(f.payer);
    const cred = u.complete(rootSignature) as MppCredential<MppChallenge>;
    // complete's credential is buyer B6's presented, whole; B6's note says how it is written by hand from the draft.
    expect(cred).toStrictEqual(b6(U));
    expect(JSON.stringify(cred.payload)).toBe(JSON.stringify(b6(U).payload));
    expect(toBytes(cred.payload["signature"] as ViemHex).length).toBe(U.SUB1.expectSignedLength);
    expect(toHex(encodeKeyAuthorization(a, rootSignature) as Uint8Array)).toBe(toRlp([fromRlp(viemRlp), rootSignature] as never).toLowerCase());
  });

  it("complete takes a root signature of 1 to 8192 bytes: EIP-2098's 64-byte form, in viem's RLP", async () => {
    const u = (await subscriptionTempo.build({ challenge: ch, from: f.payer, now: f.now }, H)) as KeyAuthorizationUnsigned;
    const root = compact(await sig65(u.request.digest));
    expect(toBytes(root).length).toBe(64);
    const unsigned = toHex(encodeKeyAuthorization(authOf(U.SUB1.authorization, H)) as Uint8Array);
    expect(u.complete(root)).toMatchObject({ payload: { signature: toRlp([fromRlp(unsigned), root] as never).toLowerCase() } });
    for (const bad of BAD_SIGNATURES) expect(u.complete(bad)).toEqual(malformed);
  });

  it("SUB2 and SUB3: bound, the channel members and reference", async () => {
    expect(ch.id).toBe("ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
    const u = (await subscriptionTempo.build({ challenge: ch, from: f.payer, now: f.now }, H)) as KeyAuthorizationUnsigned;
    const cred = u.complete(await sig65(u.request.digest)) as MppCredential<MppChallenge>;
    expect(await subscriptionTempo.bound(cred)).toBe(H);
    expect(subscriptionTempo.channel.kind(cred)).toBe("open");
    expect(await subscriptionTempo.channel.ref(cred)).toEqual({ network: "eip155:42431", channel: U.SUB2.expectRefChannel });
    expect(await subscriptionTempo.channel.boundWithin(cred)).toEqual({ refused: true, code: "mpp/not-bound-within" });
    expect(subscriptionTempo.channel.until(cred)).toBe(1797724800);
    const ref = (await echoedRef(subscriptionTempo.reference)(cred)) as SessionRef;
    expect(await subscriptionTempo.reference(cred, { ...cred.challenge, realm: "other.seller.example" })).toEqual({ refused: true, code: "mpp/challenge-not-option" });
    expect(ref).toEqual({
      network: "eip155:42431",
      bindingLog: { address: ACCOUNT_KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: H },
      transferLog: { address: U.SUB3.expectToken, topic0: TRANSFER_TOPIC, identity: "to", digest: U.SUB3.expectTransferDigest },
      search: { address: ACCOUNT_KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_TOPIC, null, H] },
      // The key's read keys: the signed authorization's key id, its token and its recipient's digest; and its signed
      // expiry, the bound of the key's slot.
      accessKey: { keyId: f.accessKey.toLowerCase(), token: U.SUB3.expectToken, to: U.SUB3.expectTransferDigest, expiry: U.SUB1.authorization.expiry },
      // The payment presented: the account whose root key signed the key authorization, and its bytes' keccak-256.
      payer: f.payer.toLowerCase(),
      signed: keccak256(cred.payload["signature"] as ViemHex),
      payee: JSON.parse(f.request).recipient,
    });
    expect(subscriptionTempo.closeRef(SUB, U.SUB2.expectRefChannel, f.payer)).toEqual({
      network: "eip155:42431",
      revokes: { account: f.payer.toLowerCase(), keyId: f.accessKey.toLowerCase() },
      payee: JSON.parse(f.request).recipient,
    });
    expect(subscriptionTempo.closeRef(SUB, U.SUB2.expectRefChannel)).toEqual({ refused: true, code: "mpp/input-malformed" });
    // Profile mpp/session rule 1: "a Tempo `subscription` challenge's id is exactly the base64url (no padding) of H".
    const positioned = { ...cred, challenge: { ...cred.challenge, id: challengeId(H, 0) as string } };
    expect(await subscriptionTempo.bound(positioned)).toEqual({ refused: true, code: "mpp/id-not-ours" });
  });

  // Tempo's key authorization wire (tempoxyz/tempo, crates/primitives/src/transaction/key_authorization.rs): a limit is
  // `TokenLimitWire { token: Address, limit: U256, period: Option<NonZeroU64> }` under `#[rlp(trailing(canonical))]`, so a
  // one-time limit (period 0) is `[token, limit]`; Tempo's test `test_token_limit_legacy_decode_defaults_period_to_zero`
  // decodes `[token, limit]` with period 0.
  it("a limit encoded [token, limit] decodes with period 0, and bound gives H", async () => {
    const base = authOf(U.SUB1.authorization, H);
    const unsigned = encodeKeyAuthorization(base) as Uint8Array;
    const items = fromRlp(toHex(unsigned)) as (ViemHex | ViemHex[][])[];
    const [limit] = base.limits;
    items[4] = [[limit!.token, toHex(limit!.limit)]];
    const authorization = toRlp(items as never);
    const signed = toRlp([fromRlp(authorization) as never, await sig65(keccak256(authorization))]);
    const k = decodeKeyAuthorization(signed);
    if ("refused" in k) throw new Error(k.code);
    expect(k.limits).toEqual([{ token: limit!.token, limit: limit!.limit, period: 0n }]);
    const credential: MppCredential = { challenge: ch, source: `did:pkh:eip155:42431:${f.payer}`, payload: { type: "keyAuthorization", signature: signed } };
    expect(await subscriptionTempo.bound(credential)).toBe(H);
  });

  it("SUB1: the activation is identified by the token and recipient the payer signed, never the request's", async () => {
    const other = "0x7777777777777777777777777777777777777777" as const;
    const credentialOf = async (a: TempoKeyAuthorization): Promise<MppCredential> => {
      const unsigned = encodeKeyAuthorization(a) as Uint8Array;
      const signed = encodeKeyAuthorization(a, await sig65(keccak256(unsigned))) as Uint8Array;
      return { challenge: ch, source: `did:pkh:eip155:42431:${f.payer}`, payload: { type: "keyAuthorization", signature: toHex(signed) } };
    };
    const base = authOf(U.SUB1.authorization, H);
    const k = decodeKeyAuthorization(toHex(encodeKeyAuthorization(base, `0x${"11".repeat(65)}`) as Uint8Array));
    if ("refused" in k) throw new Error(k.code);
    const lower = (v: unknown) => JSON.parse(JSON.stringify(withBigints(v)).toLowerCase());
    expect(lower({ limits: k.limits, allowedCalls: k.allowedCalls })).toEqual(lower({ limits: base.limits, allowedCalls: base.allowedCalls }));
    // A recipient the payer signed other than the request's: the read keys follow the signature.
    const toOther = { ...base, allowedCalls: [{ target: f.pathUSD, selectorRules: [{ selector: "0x95777d59" as const, recipients: [other] }] }] };
    const ref = (await echoedRef(subscriptionTempo.reference)(await credentialOf(toOther))) as SessionRef;
    const digest = await transferDigest({ to: other });
    expect(ref.transferLog).toEqual({ address: f.pathUSD, topic0: TRANSFER_TOPIC, identity: "to", digest });
    expect(ref.accessKey).toEqual({ keyId: f.accessKey.toLowerCase(), token: f.pathUSD, to: digest, expiry: U.SUB1.authorization.expiry });
    // A transfer of any amount of the signed token to the signed recipient is the activation's.
    const transfer = { address: f.pathUSD, topics: [TRANSFER_TOPIC, topicOf(f.payer), topicOf(other)], data: wordOf(1n) };
    const witness = { address: ACCOUNT_KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_TOPIC, topicOf(f.payer), H], data: "0x" as const };
    const status = await sessionStatus(
      { ...ref, transaction: `0x${"77".repeat(32)}` },
      readerFor("eip155:42431", { status: 1, blockNumber: "90", logs: [witness, transfer] as EvmLog[] }),
      FINAL,
    );
    expect(status).toMatchObject({ state: "settled" });
    // An authorization naming no single token, as its limit and its target, and no single recipient is not read.
    // Tempo's SelectorRule (crates/primitives/src/transaction/key_authorization.rs): "Recipient allowlist. Empty means no
    // recipient restriction", so a rule with no recipients beside one naming the request's recipient names no single one.
    const malformed = { refused: true, code: "tempo/key-authorization-malformed" };
    const anyRecipient = {
      ...base,
      allowedCalls: [
        {
          target: f.pathUSD,
          selectorRules: [
            { selector: "0xa9059cbb" as const, recipients: [] },
            { selector: "0x95777d59" as const, recipients: [f.recipient] },
          ],
        },
      ],
    };
    const twoRecipients = { ...base, allowedCalls: [{ target: f.pathUSD, selectorRules: [{ selector: "0x95777d59" as const, recipients: [f.recipient, other] }] }] };
    const otherTarget = { ...base, allowedCalls: [{ target: other, selectorRules: base.allowedCalls[0]!.selectorRules }] };
    const twoTokens = { ...base, limits: [...base.limits, { token: other, limit: 1n, period: 86400n }] };
    for (const a of [twoRecipients, otherTarget, twoTokens, anyRecipient, { ...base, limits: [] }, { ...base, allowedCalls: [] }]) {
      const c = await credentialOf(a);
      expect(await subscriptionTempo.bound(c)).toBe(H);
      expect(await echoedRef(subscriptionTempo.reference)(c)).toEqual(malformed);
    }
  });

  // Tempo's subscription draft (tempoxyz/mpp-specs 79040523, draft-tempo-subscription-00.md :276-285 and :470-481): the
  // key authorization's selector rules are `transfer(address,uint256)` (0xa9059cbb) and optionally
  // `transferWithMemo(address,uint256,bytes32)` (0x95777d59), each restricted to the challenge's recipient, and it "MUST NOT
  // authorize `approve` or any other non-transfer selector". So only those two rules name the recipient; ERC-20's
  // `approve(address,uint256)` (0x095ea7b3) names a spender. The transfer digest is SHA-256 over the recipient's 20 bytes.
  it("SUB1: the recipient is read from the transfer and transferWithMemo rules only", async () => {
    const spender = "0x7777777777777777777777777777777777777777" as const;
    const credentialOf = async (rules: { selector: `0x${string}`; recipients: `0x${string}`[] }[]): Promise<MppCredential> => {
      const a = { ...authOf(U.SUB1.authorization, H), allowedCalls: [{ target: f.pathUSD, selectorRules: rules }] };
      const signed = encodeKeyAuthorization(a, await sig65(keccak256(encodeKeyAuthorization(a) as Uint8Array))) as Uint8Array;
      return { challenge: ch, source: `did:pkh:eip155:42431:${f.payer}`, payload: { type: "keyAuthorization", signature: toHex(signed) } };
    };
    const toRecipient = { address: f.pathUSD, topic0: TRANSFER_TOPIC, identity: "to", digest: sha256(toBytes(f.recipient)) };
    const malformed = { refused: true, code: "tempo/key-authorization-malformed" };
    const cases: [{ selector: `0x${string}`; recipients: `0x${string}`[] }[], unknown][] = [
      [[{ selector: "0x095ea7b3", recipients: [spender] }], malformed],
      [[{ selector: "0x095ea7b3", recipients: [] }], malformed],
      [[{ selector: "0x95777d59", recipients: [] }], malformed],
      [[{ selector: "0x95777d59", recipients: [f.recipient] }, { selector: "0x095ea7b3", recipients: [spender] }], toRecipient],
      [[{ selector: "0x95777d59", recipients: [f.recipient] }, { selector: "0x095ea7b3", recipients: [] }], toRecipient],
      [[{ selector: "0xa9059cbb", recipients: [f.recipient] }, { selector: "0x95777d59", recipients: [f.recipient] }], toRecipient],
      [[{ selector: "0xa9059cbb", recipients: [f.recipient] }], toRecipient],
    ];
    for (const [rules, expected] of cases) {
      const c = await credentialOf(rules);
      expect(await subscriptionTempo.bound(c)).toBe(H);
      const ref = (await echoedRef(subscriptionTempo.reference)(c)) as SessionRef | { refused: true };
      const read = "refused" in ref ? ref : ref.transferLog;
      expect(read, JSON.stringify(rules)).toEqual(expected);
    }
  });

  // Tempo's AccountKeychain precompile interface (IAccountKeychain): KeyAuthorizationWitness(address indexed account,
  // bytes32 indexed witness), KeyAuthorized(address indexed account, address indexed publicKey, ...) and
  // KeyRevoked(address indexed account, address indexed publicKey), each from the keychain precompile.
  it("the close is the keychain's KeyRevoked of the access key by the account the activation registered it for", async () => {
    const other = "0x7777777777777777777777777777777777777777" as const;
    const log = (topic0: string, ...topics: string[]): EvmLog => ({ address: ACCOUNT_KEYCHAIN, topics: [topic0, ...topics] as `0x${string}`[], data: "0x" });
    const activation = {
      transactionHash: `0x${"90".repeat(32)}` as const,
      status: 1 as const,
      blockNumber: 90n,
      logs: [
        log(KEY_AUTHORIZATION_WITNESS_TOPIC, topicOf(f.payer), H),
        log(KEY_AUTHORIZED_TOPIC, topicOf(f.payer), topicOf(f.accessKey)),
      ],
    };
    const u = (await subscriptionTempo.build({ challenge: ch, from: f.payer, now: f.now }, H)) as KeyAuthorizationUnsigned;
    const ref = (await echoedRef(subscriptionTempo.reference)(u.complete(await sig65(u.request.digest)) as MppCredential)) as SessionRef;
    const found = subscriptionTempo.keySearch(ref, activation, H) as SessionRef;
    expect(found.accessKey?.account).toBe(f.payer.toLowerCase());
    const close = subscriptionTempo.closeRef(SUB, U.SUB2.expectRefChannel, found.accessKey!.account) as SessionRef;
    const statusOf = (...logs: EvmLog[]) =>
      sessionStatus({ ...close, transaction: `0x${"77".repeat(32)}` }, readerFor("eip155:42431", { status: 1, blockNumber: "90", logs }), FINAL);
    expect(await statusOf(log(KEY_REVOKED_TOPIC, topicOf(f.payer), topicOf(f.accessKey)))).toMatchObject({ state: "settled" });
    // Through the pairing's own status, the close at a position given at its own block is settled: an act decides
    // wherever it lies, at or before the position given included (read-status rule 16).
    const revoked = readerFor("eip155:42431", { status: 1, blockNumber: "90", logs: [log(KEY_REVOKED_TOPIC, topicOf(f.payer), topicOf(f.accessKey))] });
    expect(await subscriptionTempo.status(issuedAt({ ...close, transaction: `0x${"77".repeat(32)}` }, 90n), revoked, FINAL)).toEqual({
      state: "settled",
      transaction: `0x${"77".repeat(32)}`,
      position: 90n,
      finality: "finalized",
      presented: "unshown",
      foreign: [],
    });
    for (const logs of [
      [log(KEY_REVOKED_TOPIC, topicOf(other), topicOf(f.accessKey))],
      [log(KEY_REVOKED_TOPIC, topicOf(f.payer), topicOf(other))],
      [{ ...log(KEY_REVOKED_TOPIC, topicOf(f.payer), topicOf(f.accessKey)), address: other }],
      [],
    ]) {
      expect(await statusOf(...logs)).toEqual(PENDING);
    }
    expect(subscriptionTempo.closeRef(SUB, U.SUB2.expectRefChannel, "0x1234" as `0x${string}`)).toEqual({ refused: true, code: "mpp/input-malformed" });
  });

  // CONTRIBUTING.md, "Failures are values": status answers a caller's ref it cannot read as unreadable unparseable, as
  // it answers a ref that is not an object, and makes no reader call for it.
  it("a close ref whose revokes is not an account and a key address reads as unreadable unparseable, with no call made", async () => {
    const close = subscriptionTempo.closeRef(SUB, U.SUB2.expectRefChannel, f.payer) as SessionRef;
    const calls = { n: 0 };
    const settled = readerFor("eip155:42431", { status: 1, blockNumber: "90", logs: [] });
    const counting: EvmReader = {
      ...UNSERVED_EVM,
      network: settled.network,
      receipt: async (tx) => (calls.n++, settled.receipt(tx)),
      blockNumber: async (tag) => (calls.n++, settled.blockNumber(tag)),
      transaction: async (tx) => (calls.n++, settled.transaction(tx)),
      call: async (to, data, block) => (calls.n++, settled.call(to, data, block)),
    };
    for (const revokes of [
      null,
      "0x7777777777777777777777777777777777777777",
      { account: f.payer },
      { keyId: "0x7777777777777777777777777777777777777777" },
    ]) {
      const ref = { ...close, revokes, transaction: `0x${"77".repeat(32)}` } as unknown as SessionRef & { transaction: `0x${string}` };
      expect(await sessionStatus(ref, counting, FINAL), JSON.stringify(revokes)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    }
    expect(calls.n).toBe(0);
  });

  it("L2: a live key authorization on Moderato", async () => {
    const raw = toBytes(U.L2.raw);
    expect(raw.length).toBe(U.L2.expectLength);
    affix(sha256(raw), U.L2.expectSha256);
    const fields = fromRlp(toHex(raw.subarray(1))) as unknown[];
    const keyAuthorization = toRlp(fields[13] as never);
    const k = decodeKeyAuthorization(keyAuthorization);
    if ("refused" in k) throw new Error(k.code);
    affix(k.witness!, U.L2.expectWitness);
    affix(k.digest, U.L2.expectDigest);
    const block = BigInt(U.L2.receipt.blockNumber);
    const reader = readerFor("eip155:42431", U.L2.receipt, block, block);
    const tx = "0x6c1cdc57bf5a4a98961b7897cac3212636eea551540ab3b32038c45f9d3d8d1c" as const;
    const input = { network: "eip155:42431", tx, option: SUB };
    expect(await witnessRecover(input, reader)).toBe(k.witness);
    expect(await subscriptionTempo.recover(input, reader)).toBe(k.witness);
    // The same receipt from a reader of another network (Ethereum mainnet) is not read: tempo/wrong-reader.
    const elsewhere = readerFor("eip155:1", U.L2.receipt, block, block);
    expect(await witnessRecover(input, elsewhere)).toEqual({
      refused: true,
      code: "tempo/wrong-reader",
    });
    // The scope the payer signed: one limit token, the one allowed-call target, and one recipient across its rules.
    expect(new Set(k.limits.map((l) => l.token))).toEqual(new Set([U.L2.transferToken]));
    expect(new Set(k.allowedCalls.map((c) => c.target))).toEqual(new Set([U.L2.transferToken]));
    expect(new Set(k.allowedCalls.flatMap((c) => c.selectorRules.flatMap((r) => r.recipients)))).toEqual(new Set([U.L2.transferTo]));
    const digest = await transferDigest({ to: U.L2.transferTo });
    expect(digest).toBe(U.L2.expectTransferDigest);
    const status = await sessionStatus(
      {
        network: "eip155:42431",
        transaction: tx,
        bindingLog: { address: ACCOUNT_KEYCHAIN, topic0: KEY_AUTHORIZATION_WITNESS_TOPIC, index: 2, value: k.witness! },
        transferLog: { address: U.L2.transferToken, topic0: TRANSFER_TOPIC, identity: "to", digest: digest as `0x${string}` },
        payee: JSON.parse(f.request).recipient,
      },
      reader,
      FINAL,
    );
    expect(status).toMatchObject(U.L2.expectSettled);
  });

  it("plant 2: a key authorization whose witness is another ATR's hash", async () => {
    const a = authOf(U.SUB1.authorization, H2);
    const unsigned = encodeKeyAuthorization(a) as Uint8Array;
    affix(keccak256(unsigned), U.plant2.expectDigestH2);
    const signed = encodeKeyAuthorization(a, await sig65(keccak256(unsigned))) as Uint8Array;
    const cred: MppCredential = { challenge: ch, source: `did:pkh:eip155:42431:${f.payer}`, payload: { type: "keyAuthorization", signature: toHex(signed) } };
    expect(await subscriptionTempo.bound(cred)).toEqual(U.plant2.expect);
  });

  // Tempo's subscription draft (tempoxyz/mpp-specs 79040523, draft-tempo-subscription-00.md :261-272 and :463-466): the
  // signed key authorization authorizes "the exact access key described by `methodDetails.accessKey`, including both
  // `accessKeyAddress` and `keyType`", and (:461-463) its chain ID equals `methodDetails.chainId`. Tempo numbers key
  // types as IAccountKeychain's SignatureType (tempoxyz/tempo tempo/v1.19.3, crates/contracts/src/precompiles/account_keychain.rs
  // :27-32): Secp256k1 0, P256 1, WebAuthn 2, ConfigurableAccount 3 from T14, and writes the chain id as the authorization's item 0
  // (crates/primitives/src/transaction/key_authorization.rs :177). Each key authorization here is SUB1's, written with
  // viem's RLP and signed by the payer key.
  it("agreedRefusals: a key authorization for a key other than the challenge's access key, or for another chain", async () => {
    type Row = { case: string; keyId?: string; keyType?: number; chainId?: number; expect: string };
    const rows = rowsOf(U.agreedRefusals.rows as Row[], "mpp-subscription-tempo.json agreedRefusals.rows", { exact: 3 });
    const a = U.SUB1.authorization;
    const presented = async (c: MppChallenge & { id: string }, keyType: number, keyId: string, chainId = BigInt(a.chainId)): Promise<MppCredential> => {
      const authorization = toRlp([
        num(chainId),
        num(keyType),
        keyId,
        num(BigInt(a.expiry)),
        [[f.pathUSD, num(10000000), num(2592000)]],
        [[f.pathUSD, [["0x95777d59", [f.recipient]]]]],
        H,
      ] as never);
      const signature = toRlp([fromRlp(authorization) as never, await sig65(keccak256(authorization))]);
      return { challenge: c, source: `did:pkh:eip155:42431:${f.payer}`, payload: { type: "keyAuthorization", signature } };
    };
    // The challenge's own key: bound gives H, and the payment and the close read under that one key.
    const own = await presented(ch, a.keyType, a.keyId);
    expect(await subscriptionTempo.bound(own)).toBe(H);
    const paid = (await echoedRef(subscriptionTempo.reference)(own)) as SessionRef;
    const closed = subscriptionTempo.closeRef(SUB, U.SUB2.expectRefChannel, f.payer) as SessionRef;
    expect(paid.accessKey?.keyId).toBe(f.accessKey.toLowerCase());
    expect(closed.revokes?.keyId).toBe(f.accessKey.toLowerCase());
    for (const row of rows) {
      const c = await presented(ch, row.keyType ?? a.keyType, row.keyId ?? a.keyId, BigInt(row.chainId ?? a.chainId));
      const refused = { refused: true, code: row.expect };
      expect(await subscriptionTempo.bound(c), row.case).toEqual(refused);
      expect(await echoedRef(subscriptionTempo.reference)(c), row.case).toEqual(refused);
      expect(await subscriptionTempo.channel.ref(c), row.case).toEqual(refused);
    }
    // A challenge that issues a P256 or a WebAuthn key takes a key authorization of that type, 1 or 2, and no other.
    const typeRow = rows.find((r) => r.keyType !== undefined)!;
    for (const [keyType, n] of [["p256", 1], ["webAuthn", 2]] as const) {
      const request = JSON.parse(f.request);
      request.methodDetails.accessKey.keyType = keyType;
      const issued = placed(challenge("tempo", "subscription", JSON.stringify(request)));
      expect(await subscriptionTempo.bound(await presented(issued, n, a.keyId)), keyType).toBe(H);
      expect(await subscriptionTempo.bound(await presented(issued, 0, a.keyId)), keyType).toEqual({ refused: true, code: typeRow.expect });
    }
    // The draft's equality admits no other chain id, 0 among them.
    const chainRow = rows.find((r) => r.chainId !== undefined)!;
    expect(await subscriptionTempo.bound(await presented(ch, a.keyType, a.keyId, 0n))).toEqual({ refused: true, code: chainRow.expect });
  });

  it("refusals", async () => {
    const u = (await subscriptionTempo.build({ challenge: ch, from: f.payer, now: f.now }, H)) as KeyAuthorizationUnsigned;
    const cred = u.complete(await sig65(u.request.digest)) as MppCredential<MppChallenge>;
    expect(await subscriptionTempo.bound({ ...cred, payload: { type: "transaction", signature: "0x" } })).toEqual({ refused: true, code: "mpp/not-an-opening" });
    expect(await subscriptionTempo.bound({ ...cred, payload: { type: "keyAuthorization", signature: "0xc0" } })).toEqual({
      refused: true,
      code: "tempo/key-authorization-malformed",
    });
    const noWitness = toRlp([[num(42431), num(0), f.accessKey], `0x${"11".repeat(65)}`] as never);
    expect(await subscriptionTempo.bound({ ...cred, payload: { type: "keyAuthorization", signature: noWitness } })).toEqual({
      refused: true,
      code: "tempo/no-witness",
    });
    expect(place([SUB, { ...SUB, realm: "other" }], H, link, SUB, null)).toEqual({ refused: true, code: "mpp/witness-taken" });
    const noChain = JSON.parse(f.request);
    delete noChain.methodDetails.chainId;
    expect(pairingsOf(challenge("tempo", "subscription", JSON.stringify(noChain)))).toEqual({ refused: true, code: "mpp/chain-id-required" });
    const badKey = JSON.parse(f.request);
    badKey.methodDetails.accessKey.keyType = "ed25519";
    expect(pairingsOf(challenge("tempo", "subscription", JSON.stringify(badKey)))).toEqual({ refused: true, code: "mpp/access-key-malformed" });
    expect({ ...subscriptionTempo.pattern, proves: subscriptionTempo.data.proves }).toEqual(Object.fromEntries(Object.entries(U.pattern).filter(([k]) => k !== "claims")));
  });

  // The record reads the activation, or through keySearch one transfer made under the key, and neither proves says
  // that later billing periods were paid under this ATR: each ends with what it does not show, the sentence written
  // word for word.
  it("proves and keyProves say nothing of later billing periods", () => {
    const end = "This does not show that amount, period, payee, asset or timing match the ATR's content.";
    for (const p of [subscriptionTempo.data.proves, subscriptionTempo.keyProves]) {
      expect(p.endsWith(` ${end}`)).toBe(true);
      expect(p).not.toMatch(/later billing|renewal|paid under this ATR/i);
    }
  });
});

// Each session pairing's `closeRef` holds the issued challenge to the pairing's filter, as its `bound` and `reference`
// hold the opening's: a challenge `pairingsOf` refuses gives that refusal. The EVM and Tempo sessions need `expires`,
// which their `build` writes into the opening the payer signs; Tempo's key authorization takes `subscriptionExpires` as
// a uint64 expiry, from 1970.
describe("closeRef holds the issued challenge to the pairing's filter", () => {
  const { expires: _e, ...esNoExpires } = challenge("evm", "session", E.fixed.request);
  const { expires: _t, ...tsNoExpires } = challenge("tempo", "session", T.fixed.requestV2);
  const sub = challenge("tempo", "subscription", JSON.stringify({ ...JSON.parse(U.fixed.request), subscriptionExpires: "1969-12-31T23:59:59Z" }));
  const CASES = rowsOf<[string, () => unknown, string]>(
    [
      ["mpp/session/evm without expires", () => sessionEvm.closeRef(esNoExpires as never, E.ES1.expectChannelId), "mpp/expires-required"],
      ["mpp/session/tempo without expires", () => sessionTempo.closeRef(tsNoExpires as never, T.TS3.expectChannelId), "mpp/expires-required"],
      ["mpp/subscription/tempo with subscriptionExpires in 1969", () => subscriptionTempo.closeRef(sub, U.SUB2.expectRefChannel, U.fixed.payer), "mpp/request-malformed"],
    ],
    "the challenges each session pairing's filter refuses",
    { exact: 3 },
  );
  it.each(CASES)("%s", (_, close, code) => {
    expect(close()).toEqual({ refused: true, code });
  });
  it("pairingsOf gives each the same refusal", () => {
    expect([pairingsOf(esNoExpires as never), pairingsOf(tsNoExpires as never), pairingsOf(sub)].map((r) => (r as { code: string }).code)).toEqual(CASES.map((c) => c[2]));
  });
});
