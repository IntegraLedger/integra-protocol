// In-channel payments (`buildWithin`) for the three MPP session pairings: a voucher, or a close's final voucher, on the
// channel the held opening opened. Each expected digest or byte string is a vector file's value, or is recomputed here
// from the voucher's type definition in MPP's session drafts with an independent tool: viem 2.57.4 for EIP-712 and
// ripple-binary-codec 2.11.0 for the XRPL claim.
import { readFileSync } from "node:fs";
import { encodeForSigningClaim } from "ripple-binary-codec";
import { describe, expect, it } from "vitest";
import {
  concat,
  getAddress,
  hashTypedData,
  keccak256,
  parseSignature,
  recoverTypedDataAddress,
  serializeCompactSignature,
  signatureToCompactSignature,
  toHex,
  toRlp,
  type Hex as ViemHex,
} from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";
import { Session as MppxSession } from "mppx/tempo";
import {
  place,
  sessionEvm,
  sessionTempo,
  sessionXrpl,
  type MppChallenge,
  type MppCredential,
  type SessionUnsigned,
  type SessionWithin,
} from "../src/mpp.js";
import type { SessionWithinUnsigned } from "../src/mpp-session.js";
import { described, descriptionFor, sizeOf } from "./credential-size.js";
import { BINDINGS, type Json } from "../src/index.js";
import { H, challenge, link, load } from "./mpp-fixtures.js";
import { rowsOf } from "./rows.js";

const E = load("mpp-session-evm.json");
const T = load("mpp-session-tempo.json");
const R = JSON.parse(readFileSync(new URL("../vectors/mpp-session-hedera-solana-xrpl.json", import.meta.url), "utf8"));
const H2 = E.fixed.H2 as `0x${string}`;
const payer = privateKeyToAccount(E.fixed.payerKey);
const refused = (code: string) => ({ refused: true, code });
const placed = (c: MppChallenge, h = H) => (place([c], h, link, c, 0) as MppChallenge[])[0] as MppChallenge & { id: string };
const affix = (v: string, e: { prefix: string; suffix: string }) => {
  expect(v.startsWith(e.prefix), `${v} starts ${e.prefix}`).toBe(true);
  expect(v.endsWith(e.suffix), `${v} ends ${e.suffix}`).toBe(true);
};
/** lcp's typed data as written, typed for viem: viem checks every address's EIP-55 spelling, so it signs only what lcp writes signable. */
const forViem = (td: unknown) => td as Parameters<typeof hashTypedData>[0];
/** The voucher of MPP's session drafts, `Voucher(bytes32 channelId,uint128 cumulativeAmount)` or its uint96 form. */
const draftVoucher = (name: string, width: "uint128" | "uint96", chainId: number, escrow: string, channelId: string, amount: bigint) =>
  hashTypedData({
    domain: { name, version: "1", chainId, verifyingContract: escrow.toLowerCase() as ViemHex },
    primaryType: "Voucher",
    types: { Voucher: [{ name: "channelId", type: "bytes32" }, { name: "cumulativeAmount", type: width }] },
    message: { channelId: channelId as ViemHex, cumulativeAmount: amount },
  });
const unsigned = (u: unknown) => {
  if (typeof u === "object" && u !== null && "refused" in u) throw new Error(JSON.stringify(u));
  return u as SessionWithinUnsigned;
};
type SizeRow = { case: string; size: number; taken?: true; expect?: string };
const IN_CHANNEL = rowsOf<SizeRow>(load("mpp-challenge.json").inChannelSize.rows, "mpp-challenge.json inChannelSize.rows", { exact: 3 });
type ChannelMembers = {
  channel: { kind(p: MppCredential): unknown; ref(p: MppCredential): Promise<unknown>; boundWithin(p: MppCredential): Promise<unknown> };
};
/**
 * inChannelSize's rows (mpp-challenge.json) on one pairing: `complete(challenge)` is its buildWithin of a voucher under
 * that within challenge, completed with one signature. The challenge is padded by a description so that the in-channel
 * credential measures the row's size.
 */
async function inChannelRows<C extends MppChallenge>(pairing: ChannelMembers, within: C, complete: (challenge: C) => Promise<unknown>) {
  const plain = (await complete(within)) as MppCredential;
  expect(plain).not.toHaveProperty("refused");
  const answers = async (c: MppCredential) => [pairing.channel.kind(c), await pairing.channel.ref(c), await pairing.channel.boundWithin(c)];
  const taken = await answers(plain);
  for (const row of IN_CHANNEL) {
    const challenge = described(within, descriptionFor(plain, row.size));
    const sized = { ...plain, challenge } as MppCredential;
    expect(sizeOf(sized), row.case).toBe(row.size);
    const made = await complete(challenge);
    if (row.taken) {
      expect(made, row.case).toEqual(sized);
      expect(await answers(sized), row.case).toEqual(taken);
    } else {
      expect(made, row.case).toEqual(refused(row.expect!));
      expect(await answers(sized), row.case).toEqual([refused(row.expect!), refused(row.expect!), refused(row.expect!)]);
    }
  }
}
const eip712Of = (u: SessionWithinUnsigned) => {
  const r = u.requests[0];
  if (u.requests.length !== 1 || r === undefined || r.kind !== "eip712") throw new Error("not one eip712 request");
  return r.typedData;
};
const num = (n: number | bigint) => (BigInt(n) === 0n ? "0x" : toHex(BigInt(n)));
async function sig65(hash: ViemHex): Promise<ViemHex> {
  const s = await sign({ hash, privateKey: E.fixed.payerKey });
  return concat([s.r, s.s, toHex(Number(s.v), { size: 1 })]);
}
/** A signed Tempo transaction with one open call to `escrow`, as the payer's signer returns it. */
async function openWire(escrow: string, calldata: ViemHex): Promise<ViemHex> {
  const fields = [num(42431), num(1), num(2), num(200000), [[escrow, "0x", calldata]], [], toHex((1n << 256n) - 1n), "0x", num(1790000060), "0x", T.fixed.pathUSD, "0x", []] as const;
  const signature = await sig65(keccak256(concat(["0x76", toRlp(fields as never)])));
  return concat(["0x76", toRlp([...fields, signature] as never)]);
}

describe("mpp/session/evm: buildWithin", async () => {
  const f = E.fixed;
  const ch = placed(challenge("evm", "session", f.request));
  const u = (await sessionEvm.build(
    { challenge: ch, from: f.payer, now: f.now, deposit: BigInt(f.deposit), credentialType: "authorization", tokenDomain: f.tokenDomain },
    H,
  )) as SessionUnsigned;
  const funded = `0x${"55".repeat(65)}` as ViemHex;
  const opening = u.complete(funded, await payer.signTypedData(forViem(u.voucher(funded)))) as MppCredential;
  const within = { ...challenge("evm", "session", f.request), id: "seller-own-id" };
  const w = (cumulativeAmount: bigint, action: string = "voucher"): SessionWithin =>
    ({ challenge: within, opening, cumulativeAmount, action }) as SessionWithin;

  it("inChannelSize: complete, channel.kind, channel.ref and channel.boundWithin measure the in-channel credential", () =>
    inChannelRows(sessionEvm, within, async (challenge) =>
      unsigned(await sessionEvm.buildWithin({ ...w(250n), challenge }, H)).complete([`0x${"11".repeat(65)}`]),
    ));

  it("the voucher under \"EVM Payment Channel\", from the opening's channel, escrow and chain; ES5 at 0", async () => {
    const zero = unsigned(await sessionEvm.buildWithin(w(0n), H));
    expect(hashTypedData(forViem(eip712Of(zero)))).toBe(E.ES5.expectVoucherDigest);
    const at = unsigned(await sessionEvm.buildWithin(w(250n), H));
    const td = eip712Of(at);
    expect(hashTypedData(forViem(td))).toBe(draftVoucher("EVM Payment Channel", "uint128", 84532, f.escrow, E.ES1.expectChannelId, 250n));
    const signature = await payer.signTypedData(forViem(td));
    expect(await recoverTypedDataAddress({ ...forViem(td), signature })).toBe(f.payer);
    // The draft's voucher payload: exactly action, channelId, cumulativeAmount and signature.
    expect(at.complete([signature])).toEqual({
      challenge: within,
      payload: { action: "voucher", channelId: E.ES1.expectChannelId, cumulativeAmount: "250", signature },
    });
    const close = unsigned(await sessionEvm.buildWithin(w(250n, "close"), H));
    expect(close.complete([signature])).toMatchObject({ payload: { action: "close", cumulativeAmount: "250" } });
    // EIP-2098's 64-byte form of the same signature (viem's serializeCompactSignature) is a signature too; one of no
    // bytes, or over 8192, is not.
    const compact = serializeCompactSignature(signatureToCompactSignature(parseSignature(signature)));
    expect(at.complete([compact])).toMatchObject({ payload: { signature: compact } });
    expect(at.complete(["0x"])).toEqual(refused("mpp/credential-malformed"));
    expect(at.complete([`0x${"11".repeat(8193)}`])).toEqual(refused("mpp/credential-malformed"));
    expect(at.complete([signature, signature])).toEqual(refused("mpp/credential-malformed"));
  });

  it("refuses a top-up, an unknown action, another ATR's opening and another method's challenge", async () => {
    expect(await sessionEvm.buildWithin(w(1n, "topUp"), H)).toEqual(refused("mpp/within-action-not-built"));
    expect(await sessionEvm.buildWithin(w(1n, "pay"), H)).toEqual(refused("mpp/session-action"));
    expect(await sessionEvm.buildWithin(w(1n), H2)).toEqual(refused("mpp/id-not-ours"));
    expect(await sessionEvm.buildWithin(w(1n << 128n), H)).toEqual(refused("mpp/input-malformed"));
    expect(await sessionEvm.buildWithin({ ...w(1n), challenge: { ...within, method: "tempo" } }, H)).toEqual(refused("mpp/not-this-pairing"));
  });

  // draft-evm-session-00 L1213 at tempoxyz/mpp-specs 08e7dd87: the payload's `action` is one of "open", "topUp",
  // "voucher" and "close". An action the draft does not define is mpp/session-action from buildWithin as from
  // channel.kind; a `topUp`, which it defines, is within and is not built.
  it("an action the EVM draft does not define is mpp/session-action from buildWithin and channel.kind; a topUp is not built", async () => {
    const kind = (action: string) => sessionEvm.channel.kind({ challenge: within, payload: { action, channelId: E.ES1.expectChannelId } });
    for (const action of ["use", "bearer"]) {
      expect(kind(action)).toEqual(refused("mpp/session-action"));
      expect(await sessionEvm.buildWithin(w(1n, action), H)).toEqual(refused("mpp/session-action"));
    }
    expect(kind("topUp")).toBe("within");
    expect(await sessionEvm.buildWithin(w(1n, "topUp"), H)).toEqual(refused("mpp/within-action-not-built"));
  });
});

describe("mpp/session/tempo: buildWithin", async () => {
  const f = T.fixed;
  const deposit = BigInt(f.deposit);
  const open = async (request: string, escrow: string) => {
    const ch = placed(challenge("tempo", "session", request));
    const u = (await sessionTempo.build({ challenge: ch, from: f.payer, now: f.now, deposit }, H)) as SessionUnsigned;
    const wire = await openWire(escrow, (u.funding as { call: { data: ViemHex } }).call.data);
    return u.complete(wire, await payer.signTypedData(forViem(u.voucher(wire)))) as MppCredential;
  };
  const v2 = await open(f.requestV2, f.escrowV2);
  const v1 = await open(f.requestV1, f.escrowV1);
  const w = (opening: MppCredential, request: string, cumulativeAmount: bigint, action = "voucher"): SessionWithin =>
    ({ challenge: { ...challenge("tempo", "session", request), id: "seller-own-id" }, opening, cumulativeAmount, action }) as SessionWithin;

  it("inChannelSize: complete, channel.kind, channel.ref and channel.boundWithin measure the in-channel credential (v2)", () =>
    inChannelRows(sessionTempo, w(v2, f.requestV2, 250n).challenge, async (challenge) =>
      unsigned(await sessionTempo.buildWithin({ ...w(v2, f.requestV2, 250n), challenge }, H)).complete([`0x${"11".repeat(65)}`]),
    ));

  it("v2: under \"TIP20 Channel Reserve\" with uint96, TS4's digests, and the opening's descriptor", async () => {
    expect(hashTypedData(forViem(eip712Of(unsigned(await sessionTempo.buildWithin(w(v2, f.requestV2, 0n), H)))))).toBe(T.TS4.expectVoucher0);
    const at = unsigned(await sessionTempo.buildWithin(w(v2, f.requestV2, 250n), H));
    const td = eip712Of(at);
    affix(hashTypedData(forViem(td)), T.TS4.expectVoucher250);
    expect(hashTypedData(forViem(td))).toBe(T.TS4.expectVoucher250.whole);
    expect(hashTypedData(forViem(td))).toBe(draftVoucher("TIP20 Channel Reserve", "uint96", 42431, f.escrowV2, T.TS3.expectChannelId, 250n));
    const signature = await payer.signTypedData(forViem(td));
    const done = at.complete([signature]) as MppCredential;
    // The draft's v2 voucher payload: action, channelId, cumulativeAmount, signature, and the descriptor, "REQUIRED for v2".
    expect(done.payload).toEqual({
      action: "voucher",
      channelId: T.TS3.expectChannelId,
      cumulativeAmount: "250",
      signature,
      descriptor: v2.payload["descriptor"],
    });
    expect(await sessionTempo.channel.boundWithin(done)).toBe(H);
    expect(await sessionTempo.buildWithin(w(v2, f.requestV2, 1n << 96n), H)).toEqual(refused("mpp/input-malformed"));
  });

  it("v1: under \"Tempo Stream Channel\" with uint128, TS5's digest at 0, and no descriptor", async () => {
    const zero = unsigned(await sessionTempo.buildWithin(w(v1, f.requestV1, 0n, "close"), H));
    // A v1 close is its final voucher alone: the v1 escrow's close takes the voucher's signature.
    expect(zero.requests).toHaveLength(1);
    const td = eip712Of(zero);
    affix(hashTypedData(forViem(td)), T.TS5.expectVoucher);
    expect(hashTypedData(forViem(td))).toBe(T.TS5.expectVoucher.whole);
    expect(hashTypedData(forViem(td))).toBe(draftVoucher("Tempo Stream Channel", "uint128", 42431, f.escrowV1, T.TS5.expectChannelId, 0n));
    const signature = await payer.signTypedData(forViem(td));
    expect((zero.complete([signature]) as MppCredential).payload).toEqual({
      action: "close",
      channelId: T.TS5.expectChannelId,
      cumulativeAmount: "0",
      signature,
    });
    expect(await sessionTempo.buildWithin(w(v1, f.requestV1, 1n, "topUp"), H)).toEqual(refused("mpp/within-action-not-built"));
    expect(await sessionTempo.buildWithin(w(v1, f.requestV1, 1n), H2)).toEqual(refused("mpp/id-not-ours"));
  });

  // mppx's client writes `source`, the payer's DID, on every session credential (0.17.6 and 0.21.1,
  // tempo/session/client/ChannelOps.js serializeCredential); its server reads the payer from it, and refuses a voucher
  // or close without it ("credential source does not match channel"), and 0.21.1 one naming the authorized signer.
  it("every voucher and close carries source, the DID of the payer, the opening transaction's sender, on v2 and v1", async () => {
    const payerDid = `did:pkh:eip155:42431:${f.payer.toLowerCase()}`;
    for (const [opening, request] of [[v2, f.requestV2], [v1, f.requestV1]] as const) {
      for (const action of ["voucher", "close"]) {
        const u = unsigned(await sessionTempo.buildWithin(w(opening, request, 250n, action), H));
        const signatures = await Promise.all(u.requests.map((r) => payer.signTypedData(forViem((r as { typedData: unknown }).typedData))));
        const done = u.complete(signatures) as MppCredential;
        expect(done.source).toBe(payerDid);
        expect(done.source).toBe((opening as MppCredential).source?.toLowerCase());
        expect(await sessionTempo.channel.ref(done)).toEqual(await sessionTempo.channel.ref(opening as MppCredential));
        // A v1 within challenge carries no hash: boundWithin reads H from a v2 credential only.
        expect(await sessionTempo.channel.boundWithin(done)).toEqual(opening === v2 ? H : refused("mpp/not-bound-within"));
      }
    }
  });

  // mppx 0.17.6 and 0.21.1: the v2 close credential's schema requires `closeSignature` (tempo/Methods.js), and
  // verifyCloseAuthorization holds it to the payer or the authorized signer over
  // CloseAuthorization(bytes32 channelId,uint96 cumulativeAmount) under the voucher's domain.
  it("v2 close: the final voucher, then CloseAuthorization under the voucher's domain; complete writes closeSignature, which mppx's verifier holds to the payer", async () => {
    const verify = (signature: ViemHex) =>
      // viem, inside mppx's verifier, checks EIP-55 checksums; the vector's spelling of the escrow is not one, so mppx's
      // own spelling, lower case, is given.
      MppxSession.Precompile.Voucher.verifyCloseAuthorization(f.escrowV2.toLowerCase(), 42431, { channelId: T.TS3.expectChannelId, cumulativeAmount: 250n, signature }, [f.payer]);
    const u = unsigned(await sessionTempo.buildWithin(w(v2, f.requestV2, 250n, "close"), H));
    expect(u.requests).toHaveLength(2);
    const [voucher, close] = u.requests.map((r) => (r as { kind: string; typedData: unknown }).typedData);
    expect(u.requests.map((r) => r.kind)).toEqual(["eip712", "eip712"]);
    expect(hashTypedData(forViem(voucher))).toBe(T.TS4.expectVoucher250.whole);
    expect(close).toEqual({
      domain: { name: "TIP20 Channel Reserve", version: "1", chainId: 42431, verifyingContract: getAddress(f.escrowV2) },
      primaryType: "CloseAuthorization",
      types: { CloseAuthorization: [{ name: "channelId", type: "bytes32" }, { name: "cumulativeAmount", type: "uint96" }] },
      message: { channelId: T.TS3.expectChannelId, cumulativeAmount: 250n },
    });
    const signature = await payer.signTypedData(forViem(voucher));
    const closeSignature = await payer.signTypedData(forViem(close));
    // The reference verifier takes the close authorization and refuses the voucher's signature in its place.
    expect(verify(closeSignature)).toBe(true);
    expect(verify(signature)).toBe(false);
    const done = u.complete([signature, closeSignature]) as MppCredential;
    expect(done.payload).toEqual({
      action: "close",
      channelId: T.TS3.expectChannelId,
      cumulativeAmount: "250",
      signature,
      closeSignature,
      descriptor: v2.payload["descriptor"],
    });
    expect(sessionTempo.channel.kind(done)).toBe("close");
    expect(await sessionTempo.channel.boundWithin(done)).toBe(H);
    expect(await sessionTempo.channel.ref(done)).toEqual(await sessionTempo.channel.ref(unsigned(await sessionTempo.buildWithin(w(v2, f.requestV2, 250n), H)).complete([signature]) as MppCredential));
    // One signature per request, in order: one alone, three, or one that is not hex is mpp/credential-malformed.
    for (const sigs of [[signature], [signature, closeSignature, signature], [signature, "0x"], ["0x", closeSignature], [signature, "close"]]) {
      expect(u.complete(sigs)).toEqual(refused("mpp/credential-malformed"));
    }
    // A v2 voucher is one request, as before.
    expect(unsigned(await sessionTempo.buildWithin(w(v2, f.requestV2, 250n), H)).requests).toHaveLength(1);
  });

  // draft-tempo-session-00 L829 at tempoxyz/mpp-specs 08e7dd87: the payload's `action` is one of "open", "topUp",
  // "voucher" and "close". An action the draft does not define is mpp/session-action from buildWithin as from
  // channel.kind; a `topUp`, which it defines, is within and is not built.
  it("an action the Tempo draft does not define is mpp/session-action from buildWithin and channel.kind; a topUp is not built", async () => {
    const kind = (action: string) => sessionTempo.channel.kind({ challenge: v2.challenge, payload: { action, channelId: T.TS3.expectChannelId } });
    for (const action of ["use", "bearer"]) {
      expect(kind(action)).toEqual(refused("mpp/session-action"));
      expect(await sessionTempo.buildWithin(w(v1, f.requestV1, 1n, action), H)).toEqual(refused("mpp/session-action"));
      expect(await sessionTempo.buildWithin(w(v2, f.requestV2, 1n, action), H)).toEqual(refused("mpp/session-action"));
    }
    expect(kind("topUp")).toBe("within");
    expect(await sessionTempo.buildWithin(w(v2, f.requestV2, 1n, "topUp"), H)).toEqual(refused("mpp/within-action-not-built"));
  });
});

describe("mpp/session/xrpl: buildWithin", () => {
  const C_X: MppChallenge & { id: string } = R.SS1.xrpl.placed;
  const opening: MppCredential = { challenge: C_X, payload: { action: "open", transaction: R.XS2.blob, amount: "100", signature: "00" } };
  const within = { ...R.SS1.xrpl.challenge, id: "seller-own-id" };
  const w = (cumulativeAmount: bigint, action = "voucher") => ({ challenge: within, opening, cumulativeAmount, action }) as SessionWithin;

  it("inChannelSize: complete, channel.kind, channel.ref and channel.boundWithin measure the in-channel credential", () =>
    inChannelRows(sessionXrpl, within, async (challenge) => unsigned(await sessionXrpl.buildWithin({ ...w(100n), challenge }, H)).complete(["C0".repeat(64)])));

  it("one xrpl-claim request: XS3's bytes at 100 drops, and the draft's payload with the cumulative amount", async () => {
    const u = unsigned(await sessionXrpl.buildWithin(w(100n), H));
    const r = u.requests[0]!;
    if (u.requests.length !== 1 || r.kind !== "xrpl-claim") throw new Error("not one xrpl-claim");
    expect(r.channelId).toBe(R.XS2.expectChannel);
    expect(r.drops).toBe(100n);
    expect(Buffer.from(r.bytes).toString("hex").toUpperCase()).toBe(R.XS3.expect);
    expect(Buffer.from(r.bytes).toString("hex").toUpperCase()).toBe(encodeForSigningClaim({ channel: R.XS2.expectChannel, amount: "100" }));
    const signature = "C0".repeat(64);
    // The credential names the channel's payer, XS2's account, by source, as the opening's credential does.
    const source = `did:pkh:xrpl:1:${R.XS2.account}`;
    expect(u.complete([signature])).toEqual({ challenge: within, source, payload: { action: "voucher", channelId: R.XS2.expectChannel, amount: "100", signature } });
    expect(unsigned(await sessionXrpl.buildWithin(w(200n, "close"), H)).complete([signature])).toEqual({
      challenge: within,
      source,
      payload: { action: "close", channelId: R.XS2.expectChannel, amount: "200", signature },
    });
    expect(u.complete(["zz"])).toEqual(refused("mpp/credential-malformed"));
    expect(await sessionXrpl.buildWithin(w(1n), H2)).toEqual(refused("mpp/id-not-ours"));
  });

  // draft-xrpl-session-00 L334-377 at tempoxyz/mpp-specs 08e7dd87: the payload is discriminated by `action`, whose
  // values are "open", "voucher" and "close". Any other, a `topUp` among them, is mpp/session-action from buildWithin as
  // from channel.kind.
  it("an action the XRPL draft does not define, a topUp among them, is mpp/session-action from buildWithin and channel.kind", async () => {
    for (const action of ["topUp", "use", "bearer"]) {
      expect(sessionXrpl.channel.kind({ challenge: within, payload: { action, channelId: R.XS2.expectChannel } })).toEqual(refused("mpp/session-action"));
      expect(await sessionXrpl.buildWithin(w(1n, action), H)).toEqual(refused("mpp/session-action"));
    }
  });
});

// withinChallenge (mpp-challenge.json): each buildWithin reads the within challenge as the pairing's channel.kind,
// channel.ref and channel.boundWithin read the payment that carries it, with their code for each fault, and gives a
// reader's code where that reader refuses a payment whose within challenge names channel parameters other than the
// opening's. So buildWithin and complete return no in-channel credential a reader refuses for its challenge.
describe("mpp-challenge.json withinChallenge: buildWithin reads the within challenge as the channel members do", async () => {
  type WithinRow = {
    case: string;
    pairing: string;
    opening?: "v1" | "v2";
    within?: "v1" | "v2";
    request?: string;
    methodDetails?: Record<string, Json>;
    drop?: string;
    id?: null;
    action?: "voucher" | "close";
    expect: string;
  };
  const ROWS_WITHIN = rowsOf<WithinRow>(load("mpp-challenge.json").withinChallenge.rows, "mpp-challenge.json withinChallenge.rows", { exact: 12 });
  type Pairing = ChannelMembers & { buildWithin(w: SessionWithin, h: typeof H): Promise<unknown> };
  type Within = MppChallenge & { id: string };
  /** The pairing, the opening, the within challenge of the opening's request (`control`) and of the row's, and a signature. */
  type SetUp = { pairing: Pairing; opening: MppCredential; control: Within; within: Within; signature: string };
  /** A placed challenge as the seller issues it within the channel: no `opaque`, and the seller's own id. */
  const issuedOf = (c: MppChallenge): Within => {
    const { id: _id, opaque: _opaque, ...rest } = c;
    return { ...rest, id: "seller-own-id" };
  };
  const hex65 = `0x${"11".repeat(65)}`;
  const f = E.fixed;
  const evmChoice = {
    challenge: placed(challenge("evm", "session", f.request)),
    from: f.payer,
    now: f.now,
    deposit: BigInt(f.deposit),
    credentialType: "authorization" as const,
    tokenDomain: f.tokenDomain,
  };
  const evm = (await sessionEvm.build(evmChoice, H)) as SessionUnsigned;
  const funded = `0x${"55".repeat(65)}` as ViemHex;
  const evmOpening = evm.complete(funded, await payer.signTypedData(forViem(evm.voucher(funded)))) as MppCredential;
  const tempoOpening = async (request: string, escrow: string) => {
    const choice = { challenge: placed(challenge("tempo", "session", request)), from: T.fixed.payer, now: T.fixed.now, deposit: BigInt(T.fixed.deposit) };
    const u = (await sessionTempo.build(choice, H)) as SessionUnsigned;
    const wire = await openWire(escrow, (u.funding as { call: { data: ViemHex } }).call.data);
    return u.complete(wire, await payer.signTypedData(forViem(u.voucher(wire)))) as MppCredential;
  };
  const tempo = { v2: await tempoOpening(T.fixed.requestV2, T.fixed.escrowV2), v1: await tempoOpening(T.fixed.requestV1, T.fixed.escrowV1) };
  const rail = (pairing: Pairing, opening: MppCredential, signature: string): SetUp => ({
    pairing,
    opening,
    control: issuedOf(opening.challenge as MppChallenge),
    within: issuedOf(opening.challenge as MppChallenge),
    signature,
  });
  const setUps: Record<string, (row: WithinRow) => SetUp> = {
    "mpp/session/evm": () => rail(sessionEvm, evmOpening, hex65),
    "mpp/session/tempo": (row) => {
      const opening = row.opening ?? "v2";
      const within = issuedOf(tempo[row.within ?? opening].challenge as MppChallenge);
      return { pairing: sessionTempo, opening: tempo[opening], control: issuedOf(tempo[opening].challenge as MppChallenge), within, signature: hex65 };
    },
    "mpp/session/xrpl": () => {
      const payload = { action: "open", transaction: R.XS2.blob, amount: "100", signature: "00" };
      return rail(sessionXrpl, { challenge: R.SS1.xrpl.placed, payload }, "C0".repeat(64));
    },
  };
  /** The within challenge with the row's change. */
  const changed = (within: Within, row: WithinRow): MppChallenge => {
    if (row.id === null) {
      const { id: _, ...rest } = within;
      return rest;
    }
    if (row.request !== undefined) return { ...within, request: row.request };
    if (row.methodDetails === undefined && row.drop === undefined) return within;
    const r = JSON.parse(Buffer.from(within.request, "base64url").toString("utf8")) as Record<string, Json>;
    const details: Record<string, Json> = { ...(r["methodDetails"] as Record<string, Json>), ...row.methodDetails };
    if (row.drop !== undefined) delete details[row.drop];
    return { ...within, request: Buffer.from(JSON.stringify({ ...r, methodDetails: details })).toString("base64url") };
  };

  // A within challenge names the channel it resumes (sessionResume reads it); the pairing's filter, which holds an
  // issued opening challenge (closeRef's hold), refuses one naming a channel. buildWithin reads the within challenge as
  // the readers do, so it builds under it, and the readers take the payment.
  for (const pairing of Object.keys(setUps)) {
    it(`${pairing}: a within challenge naming the channel builds, as the readers take it; the filter refuses it`, async () => {
      const s = setUps[pairing]!({ case: "", pairing, expect: "" });
      const w = (c: MppChallenge): SessionWithin => ({ challenge: c, opening: s.opening, cumulativeAmount: 100n, action: "voucher" }) as SessionWithin;
      const plain = unsigned(await s.pairing.buildWithin(w(s.control), H)).complete([s.signature]) as MppCredential;
      const channel = plain.payload["channelId"] as string;
      const r = JSON.parse(Buffer.from(s.control.request, "base64url").toString("utf8")) as Record<string, Json>;
      const request =
        pairing === "mpp/session/xrpl"
          ? { ...r, channelId: channel }
          : { ...r, methodDetails: { ...(r["methodDetails"] as Record<string, Json>), channelId: channel } };
      const named = { ...s.control, request: Buffer.from(JSON.stringify(request)).toString("base64url") };
      const made = unsigned(await s.pairing.buildWithin(w(named), H)).complete([s.signature]) as MppCredential;
      expect(made).toEqual({ ...plain, challenge: named });
      const answers = async (c: MppCredential) => [s.pairing.channel.kind(c), await s.pairing.channel.ref(c), await s.pairing.channel.boundWithin(c)];
      expect(await answers(made)).toEqual(await answers(plain));
      const closeRef = (s.pairing as unknown as { closeRef(c: MppChallenge, channel: string): unknown }).closeRef;
      expect(closeRef(named, channel)).toEqual(refused("mpp/channel-named"));
    });
  }

  // buildWithin holds the within challenge through the gate broadcaster and the channel members apply first
  // (credentialShape): the least credential echoing it, { challenge, payload: {} }, within the credential size bound.
  // One at the bound builds, and its in-channel credential is over the bound; one over the bound is refused. A member
  // nested past the depth bound is not one of MPP's challenge members, so buildWithin reads none of it, and on the
  // credential that echoes it broadcaster and channel.kind both refuse with mpp/credential-malformed.
  for (const pairing of Object.keys(setUps)) {
    it(`${pairing}: buildWithin, channel.kind and broadcaster agree at the credential bounds and one past them`, async () => {
      const s = setUps[pairing]!({ case: "", pairing, expect: "" });
      const w = (c: MppChallenge): SessionWithin => ({ challenge: c, opening: s.opening, cumulativeAmount: 100n, action: "voucher" }) as SessionWithin;
      const plain = unsigned(await s.pairing.buildWithin(w(s.control), H)).complete([s.signature]) as MppCredential;
      const broadcaster = BINDINGS.find((b) => b.id === pairing)!.broadcaster as (p: unknown) => Promise<unknown>;
      const MALFORMED = refused("mpp/credential-malformed");
      const taken = async (c: MppCredential) => {
        expect(s.pairing.channel.kind(c)).not.toHaveProperty("refused");
        expect(["payer", "payee"]).toContain(await broadcaster(c));
      };
      const refusedBoth = async (c: MppCredential) => {
        expect(s.pairing.channel.kind(c)).toEqual(MALFORMED);
        expect(await broadcaster(c)).toEqual(MALFORMED);
      };
      const least = { challenge: s.control, payload: {} };
      const at = described(s.control, descriptionFor(least, 65_536));
      const over = described(s.control, descriptionFor(least, 65_537));
      expect([sizeOf({ challenge: at, payload: {} }), sizeOf({ challenge: over, payload: {} })]).toEqual([65_536, 65_537]);
      expect(unsigned(await s.pairing.buildWithin(w(at), H)).complete([s.signature])).toEqual(MALFORMED);
      expect(await s.pairing.buildWithin(w(over), H)).toEqual(MALFORMED);
      await taken(plain);
      await taken({ ...plain, challenge: described(s.control, descriptionFor(plain, 65_536)) } as MppCredential);
      await refusedBoth({ ...plain, challenge: described(s.control, descriptionFor(plain, 65_537)) } as MppCredential);
      const nested = (n: number): Json => (n === 0 ? "x" : [nested(n - 1)]);
      const depthOf = (v: unknown): number =>
        typeof v === "object" && v !== null ? 1 + Math.max(0, ...Object.values(v).map(depthOf)) : 0;
      for (const [n, depth] of [[14, 16], [15, 17]] as const) {
        const deep = { ...s.control, deep: nested(n) };
        expect(unsigned(await s.pairing.buildWithin(w(deep), H)).complete([s.signature])).toEqual(plain);
        const echoed = { ...plain, challenge: deep } as MppCredential;
        expect(depthOf(echoed)).toBe(depth);
        await (depth === 16 ? taken(echoed) : refusedBoth(echoed));
      }
    });
  }

  it("each row makes one change", () => {
    for (const row of ROWS_WITHIN) {
      const changes = [row.request, row.methodDetails, row.drop, row.id, row.within !== undefined && row.within !== (row.opening ?? "v2") ? row.within : undefined];
      expect(changes.filter((c) => c !== undefined), row.case).toHaveLength(1);
    }
  });
  for (const row of ROWS_WITHIN) {
    it(`${row.pairing}: ${row.case}`, async () => {
      const s = setUps[row.pairing]!(row);
      const w = (c: MppChallenge): SessionWithin => ({ challenge: c, opening: s.opening, cumulativeAmount: 100n, action: row.action ?? "voucher" }) as SessionWithin;
      // The within challenge of the opening's request builds; its credential is the readers' control.
      const plain = unsigned(await s.pairing.buildWithin(w(s.control), H)).complete([s.signature]) as MppCredential;
      expect(plain).not.toHaveProperty("refused");
      const answers = async (c: MppCredential) => [s.pairing.channel.kind(c), await s.pairing.channel.ref(c), await s.pairing.channel.boundWithin(c)];
      const taken = await answers(plain);
      const c = changed(s.within, row);
      expect(c).not.toEqual(s.control);
      expect(await s.pairing.buildWithin(w(c), H)).toEqual(refused(row.expect));
      const read = await answers({ ...plain, challenge: c } as MppCredential);
      expect(read).toContainEqual(refused(row.expect));
      read.forEach((answer, i) => expect([taken[i], refused(row.expect)], `${row.case}: reader ${i}`).toContainEqual(answer));
    });
  }
});
