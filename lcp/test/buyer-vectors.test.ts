// The lcp half of buyer.json's rows for the agreement option and its PAYMENT-REQUIRED header, content codings,
// mpp/session/xrpl amounts and the within challenge's opaque: each fixture is what its row says it is, and each
// build the rows name refuses with the row's code before anything reaches a signer. The gates run the whole rows.
// Every expected value is the file's.
import { readFileSync } from "node:fs";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { hashTypedData, type TypedDataDefinition } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hash, hashEquals, isHttpsLink, isOtherSchemeLink, pairingOf, parseJson, toLcpString, type AtrHash } from "../src/index.js";
import { pairingsOf, sessionResume, sessionTempo, sessionXrpl, type MppChallenge } from "../src/mpp.js";
import { decodeStringMap } from "../src/mpp-challenge.js";
import { isRefusal } from "../src/refusal.js";
import { exactEip3009, type PaymentRequired, type PaymentRequirements } from "../src/x402.js";
import { batchSvm } from "../src/x402-batch-settlement.js";
import { rowsOf } from "./rows.js";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../vectors/${name}`, import.meta.url), "utf8"));
const B = load("buyer.json");
const row = (name: string) => B.rows.find((r: { name: string }) => r.name === name);
const fromHex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, "hex"));
const AG = B.fixed.agreement;
const H: AtrHash = row("B1").expect.h;
const LINK: string = B.fixed.link;
const request = (c: { request: string }) => JSON.parse(Buffer.from(c.request, "base64url").toString("utf8"));

describe("buyer.json: the agreement option the gate asks approval for", () => {
  const OPTION: PaymentRequirements = AG.option;

  it("requiredMixed is the agreement challenge exactEip3009.advertise writes for accepts [a Solana option, the agreement option]", () => {
    const [sol] = AG.requiredMixed.accepts as PaymentRequirements[];
    expect(pairingOf(sol!)).toBe("x402/exact/solana");
    expect(sol!.network.startsWith("solana:")).toBe(true);
    const base: PaymentRequired = { x402Version: 2, resource: { url: AG.url }, accepts: [sol!, OPTION] };
    expect(exactEip3009.advertise(base, H, LINK, OPTION)).toEqual(AG.requiredMixed);
  });

  it("every approval a row expects is the chosen EVM option's amount, asset, payTo and network", () => {
    const terms = { amount: OPTION.amount, asset: OPTION.asset, payTo: OPTION.payTo, network: OPTION.network };
    const rows = rowsOf<any>(B.rows, "buyer.json rows", {
      exact: 9,
      keep: ["the rows whose expect holds the approval the gate hands the agent", (r: { expect?: { approval?: unknown } }) => r.expect?.approval !== undefined],
      leave: [
        "the rows whose expect holds no approval: the gate answers them before it asks for one, or never asks (agreement.about)",
        (r: { expect?: { approval?: unknown } }) => r.expect?.approval === undefined,
      ],
    });
    expect(rows.map((r: { name: string }) => r.name)).toEqual(["BA1", "BA3", "BA4", "BA7", "BA8", "BA9", "BA11", "BA15", "BA17"]);
    for (const r of rows) expect(r.expect.approval, r.name).toEqual(terms);
    for (const r of rows) expect(typeof r.input.approve, r.name).toBe("boolean");
  });

  it("requiredTimeoutText is required's JSON text with maxTimeoutSeconds written 60.0, the same number", () => {
    const text: string = AG.requiredTimeoutText;
    expect(text).toContain('"maxTimeoutSeconds":60.0,');
    expect(text.replace('"maxTimeoutSeconds":60.0,', '"maxTimeoutSeconds":60,')).toBe(JSON.stringify(AG.required));
    expect(JSON.parse(text)).toEqual(AG.required);
  });

  it("BA10's bound is the chosen option's: 60 + 180 s, 120 paid requests two seconds apart", () => {
    const r = row("BA10");
    expect(r.input.advanceMs).toBe((OPTION.maxTimeoutSeconds + 180) * 1000);
    expect(r.expect.paidRequests).toBe(r.input.advanceMs / 1000 / Number(r.input.agreement[1].retryAfter));
  });

  // BA1's agreement digest and signature are viem's (fixed.agreement.about), over the agreement's own value for H as the
  // nonce; BA9 and BA11 sign as BA1. viem re-derives them from each row's agreementMessage with the types written here,
  // and build's typed data for the act agreement on the 402 each row names is held to them.
  it("BA1, BA9 and BA11: build's agreement message, its EIP-712 digest and the payer's signature are the rows'", async () => {
    const payer = B.fixed.account.split(":")[2];
    const signer = privateKeyToAccount(B.fixed.payerKey);
    const types = {
      TransferWithAuthorization: ["address from", "address to", "uint256 value", "uint256 validAfter", "uint256 validBefore", "bytes32 nonce"].map(
        (f) => ({ type: f.split(" ")[0]!, name: f.split(" ")[1]! }),
      ),
    };
    for (const name of ["BA1", "BA9", "BA11"]) {
      const r = row(name);
      const first = r.input.agreement[0];
      const doc: PaymentRequired =
        first.paymentRequired !== undefined ? AG[first.paymentRequired] : JSON.parse(AG[first.paymentRequiredText]);
      const option = doc.accepts.find((a) => a.network.startsWith("eip155:"))!;
      const h = (doc.extensions!.legalContext!.info as { value: AtrHash }).value;
      const m = r.expect.agreementMessage;
      const digest: string = r.expect.agreementDigest ?? row("BA1").expect.agreementDigest;
      const extra = option.extra as { name: string; version: string };
      const domain = { name: extra.name, version: extra.version, chainId: 84532, verifyingContract: option.asset as `0x${string}` };
      const written = {
        domain,
        types,
        primaryType: "TransferWithAuthorization",
        message: { ...m, value: BigInt(m.value), validAfter: BigInt(m.validAfter), validBefore: BigInt(m.validBefore) },
      } as TypedDataDefinition;
      expect(hashTypedData(written), name).toBe(digest);
      expect(await signer.signTypedData(written), name).toBe(r.expect.agreementSignature);
      const u = await exactEip3009.build({ required: doc, accepted: option, from: payer, now: B.fixed.now }, h, "agreement");
      if ("refused" in u) throw new Error(u.code);
      const message = Object.fromEntries(Object.entries(u.typedData.message).map(([k, v]) => [k, String(v)]));
      expect(message, name).toStrictEqual(m);
      expect(hashTypedData(u.typedData as unknown as TypedDataDefinition), name).toBe(digest);
      expect(await signer.signTypedData(u.typedData as unknown as TypedDataDefinition), name).toBe(r.expect.agreementSignature);
    }
  });
});

describe("buyer.json BA13: a PAYMENT-REQUIRED without its pad characters is not base64 (RFC 4648 section 3.2)", () => {
  // RFC 4648 section 4: every quantum of four characters, the last ending in "==" or "=" where the data ends short.
  const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
  const padded = Buffer.from(JSON.stringify(AG.required), "utf8").toString("base64");

  it("requiredUnpadded is required's base64 with its two trailing pad characters removed", () => {
    expect(padded.endsWith("==")).toBe(true);
    expect(AG.requiredUnpadded).toBe(padded.slice(0, -2));
    expect(BASE64.test(padded)).toBe(true);
    expect(AG.requiredUnpadded.length % 4).toBe(2);
    expect(BASE64.test(AG.requiredUnpadded)).toBe(false);
    expect(JSON.parse(Buffer.from(`${AG.requiredUnpadded}==`, "base64").toString("utf8"))).toEqual(AG.required);
  });

  it("BA13's 402 sends it as the header, and the gate declines agreement-failed with nothing signed or paid", () => {
    const r = row("BA13");
    expect(r.input.agreement).toEqual([{ status: 402, paymentRequiredHeader: "requiredUnpadded" }]);
    expect(r.input.approve).toBeUndefined();
    expect(r.expect).toEqual({ decline: "agreement-failed", signCalls: 0, agreementFetches: 1, paidRequests: 0 });
  });
});

// RFC 4648 section 3.5: "These pad bits MUST be set to zero by conforming encoders", and "decoders MAY chose to reject
// an encoding if the pad bits have not been set to zero". required's base64 ends in "==": its last character before the
// padding holds two bits of the last byte and four pad bits.
describe("buyer.json BA19: a PAYMENT-REQUIRED with a pad bit set is not canonical base64 (RFC 4648 section 3.5)", () => {
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
  const canonical = Buffer.from(JSON.stringify(AG.required), "utf8").toString("base64");

  it("requiredPadBit is required's base64 with the lowest pad bit of its last character before the padding set", () => {
    expect(canonical.endsWith("==")).toBe(true);
    const at = canonical.length - 3;
    const bits = ALPHABET.indexOf(canonical[at]!);
    expect(bits & 0b1111).toBe(0);
    expect(AG.requiredPadBit).toBe(canonical.slice(0, at) + ALPHABET[bits | 1] + canonical.slice(at + 1));
    expect(BASE64.test(AG.requiredPadBit)).toBe(true);
    expect(Buffer.from(AG.requiredPadBit, "base64").equals(Buffer.from(canonical, "base64"))).toBe(true);
    expect(Buffer.from(AG.requiredPadBit, "base64").toString("base64")).toBe(canonical);
  });

  it("BA19's 402 sends it as the header, and the gate declines agreement-failed with nothing signed or paid, as BA13", () => {
    const r = row("BA19");
    expect(r.input.agreement).toEqual([{ status: 402, paymentRequiredHeader: "requiredPadBit" }]);
    expect(r.input.approve).toBeUndefined();
    expect(r.expect).toEqual(row("BA13").expect);
  });
});

describe("buyer.json BA12: an offer naming no agreement URL, for a pairing whose payment is not a public proof", () => {
  it("D's read gives no agreement URL, A hashes to D's hash and C does not", async () => {
    const r = exactEip3009.read(B.fixed.D);
    if (isRefusal(r)) throw new Error(r.code);
    expect(r.agreement).toBeUndefined();
    expect(hashEquals(r.h, H)).toBe(true);
    expect(hashEquals(await hash(fromHex(B.fixed.A)), H)).toBe(true);
    expect(hashEquals(await hash(fromHex(B.fixed.C)), H)).toBe(false);
  });

  it("the row's C case is the one that serves other bytes, and it signs and pays nothing either way", () => {
    const r = row("BA12");
    expect(r.input.approve).toBeUndefined();
    expect(r.input.cases.map((c: { serves?: string }) => c.serves)).toEqual([undefined, "C"]);
    for (const e of [r.expect, r.input.cases[1].expect]) {
      expect([e.signCalls, e.paidRequests, e.agreementFetches]).toEqual([0, 0, 0]);
    }
  });
});

// docs/concepts/buyer-gate.md: an agreement URL that answers the unpaid request 202 has an agreement payment for this
// ATR settling; the gate declines agreement-pending after that one request, signing nothing and asking no approval.
describe("buyer.json BA14: an unpaid request answered 202 is agreement-pending, with nothing signed", () => {
  it("the agreement URL answers the one unpaid request 202, and no approval is given", () => {
    const r = row("BA14");
    expect(r.input.doc).toBe("as BA1");
    expect(r.input.agreement).toEqual([{ status: 202, retryAfter: "2" }]);
    expect(r.input.approve).toBeUndefined();
    expect(rowsOf(r.input.agreement, "buyer.json BA14 input.agreement", { exact: 1 }).some((s: { paymentRequired?: string }) => s.paymentRequired !== undefined)).toBe(false);
  });

  it("the gate declines agreement-pending after one request, with no signer call and nothing paid", () => {
    expect(row("BA14").expect).toEqual({ decline: "agreement-pending", signCalls: 0, agreementFetches: 1, paidRequests: 0 });
  });

  it("the BA rows run BA1 to BA19 in order", () => {
    const names = B.rows.map((r: { name: string }) => r.name).filter((n: string) => /^BA[0-9]+$/.test(n));
    expect(names).toEqual(Array.from({ length: 19 }, (_, i) => `BA${i + 1}`));
  });
});

describe("buyer.json BE1: the served bodies decode to A under the coding each case names", () => {
  const A = fromHex(B.fixed.A);
  const C = fromHex(B.fixed.C);
  const decode: Record<string, (b: Buffer) => Buffer> = {
    gzip: (b) => gunzipSync(b),
    "x-gzip": (b) => gunzipSync(b),
    deflate: (b) => inflateSync(b),
    br: (b) => brotliDecompressSync(b),
    "gzip, gzip": (b) => gunzipSync(gunzipSync(b)),
    "identity, gzip": (b) => gunzipSync(b),
  };
  for (const c of rowsOf(row("BE1").input.cases as { case: string; contentEncoding: string; bodyHex: string }[], "buyer.json BE1 input.cases")) {
    it(`${c.case}: Content-Encoding ${c.contentEncoding}`, () => {
      const body = decode[c.contentEncoding]!(Buffer.from(c.bodyHex, "hex"));
      const expected = c.case.includes("two members") ? Buffer.concat([A, C]) : Buffer.from(A);
      expect(body.equals(expected)).toBe(true);
    });
  }
});

describe("buyer.json BX1: each document is the mpp/session/xrpl B2 document placed for hash(A), with only request.amount replaced", () => {
  const B2 = load("mpp-session-hedera-solana-xrpl.json").buyer.rows.find(
    (r: { name: string; pairing: string }) => r.name === "B2" && r.pairing === "mpp/session/xrpl",
  ).input;
  const cases = rowsOf(row("BX1").input.cases as { case: string; doc: { request: string; opaque: string }[]; expect: { decline?: string; detail?: string; refusal?: string } }[], "buyer.json BX1 input.cases");
  const opaque = (c: { opaque: string }) => JSON.parse(Buffer.from(c.opaque, "base64url").toString("utf8"));

  it("fixed.A, which the link serves, is the ATR a parsing gate admits, and hashes to the advertised H", async () => {
    expect(row("BX1").input.servesHex).toBe(B.fixed.A);
    const h = await hash(fromHex(row("BX1").input.servesHex));
    expect(hashEquals(h, H)).toBe(true);
  });

  it("the row's account and inputs are B2's, with the validated ledger index the caller read, below LastLedgerSequence", () => {
    expect(row("BX1").input.account).toBe(B2.account);
    const { ledgerIndex, ...rest } = row("BX1").input.inputs as { ledgerIndex: number; xrpl: { lastLedgerSequence: number } };
    expect(rest).toEqual(B2.inputs);
    expect(Number.isSafeInteger(ledgerIndex) && ledgerIndex < rest.xrpl.lastLedgerSequence).toBe(true);
  });

  for (const c of cases) {
    it(c.case, () => {
      const [got] = c.doc;
      const [base] = B2.doc as { request: string; opaque: string }[];
      expect({ ...got, request: undefined, opaque: undefined, id: undefined }).toEqual({ ...base, request: undefined, opaque: undefined, id: undefined });
      expect(opaque(got!)).toEqual({ ...opaque(base!), legalContext: toLcpString(H) });
      // The pairing's own read holds the id's H to the opaque's: a document placed for another H is mpp/no-legal-context.
      const read = sessionXrpl.read(c.doc as MppChallenge[]);
      expect(isRefusal(read)).toBe(false);
      expect(hashEquals((read as { h: AtrHash }).h, H)).toBe(true);
      expect((read as { link: string }).link).toBe(opaque(base!).legalContextUrl);
      expect({ ...request(got!), amount: undefined }).toEqual({ ...request(base!), amount: undefined });
      if (c.expect.detail === undefined) expect(request(got!).amount).toBe("100");
      else {
        expect(c.expect).toMatchObject({ decline: "no-payable-option", detail: "mpp/no-payable-option", refusal: "mpp/request-malformed" });
      }
    });
  }
});

describe("buyer.json BW1 and BW2: the within challenge's opaque, a map whose every value is a string", () => {
  const T = load("mpp-session-tempo.json");
  const opening = T.buyer.rows.find((r: { name: string }) => r.name === "B6").input.presented;
  const hold = row("BW1").input.hold as { opening: string; atrHex: string; network: string; channel: string };
  const control = row("BW1").control.input as { opaqueText: string; doc: MppChallenge[] };
  const docs: { name: string; opaqueText: string; doc: MppChallenge[] }[] = [
    { name: "BW1", opaqueText: row("BW1").input.opaqueText, doc: row("BW1").input.doc },
    ...rowsOf(row("BW2").input.cases as { case: string; opaqueText: string; doc: MppChallenge[] }[], "buyer.json BW2 input.cases").map((c) => ({
      name: `BW2, ${c.case}`,
      opaqueText: c.opaqueText,
      doc: c.doc,
    })),
  ];
  // lcp's code for an opaque that is not a flat string map, the refusal mpp-challenge.json agrees for pairingsOf.
  const OPAQUE_MALFORMED = "mpp/opaque-malformed";
  // RFC 8785 for these values: object members in code-unit order, no whitespace, integers and ASCII strings as written.
  const jcs = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(jcs)
      : typeof v === "object" && v !== null
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, jcs((v as Record<string, unknown>)[k])]))
        : v;

  it("the hold is the channel mpp-session-tempo.json's B6 opens for the ATR atrHex", async () => {
    expect(hold.opening).toBe("mpp-session-tempo.json buyer row B6, input.presented");
    expect(await sessionTempo.channel.kind(opening)).toBe("open");
    expect(hashEquals((await sessionTempo.bound(opening)) as string, await hash(fromHex(hold.atrHex)))).toBe(true);
    expect(await sessionTempo.channel.ref(opening)).toEqual({ network: hold.network, channel: hold.channel });
    expect(row("BW2").input.hold).toBe("as BW1");
    expect(row("BW2").control).toBe("as BW1");
  });

  it("each challenge is the seller's own on the held channel: the issued request naming it, JCS", () => {
    const issued = JSON.parse(T.fixed.requestV2);
    const without = (c: MppChallenge) => ({ ...c, id: undefined, request: undefined, opaque: undefined });
    for (const { doc } of [...docs, control]) {
      expect(doc).toHaveLength(1);
      const c = doc[0]!;
      expect(without(c)).toEqual(without(opening.challenge));
      const text = Buffer.from(c.request, "base64url").toString("utf8");
      const methodDetails = { ...issued.methodDetails, channelId: hold.channel };
      expect(JSON.parse(text)).toEqual({ ...issued, methodDetails });
      expect(text).toBe(JSON.stringify(jcs(JSON.parse(text))));
      expect(sessionResume(c)).toEqual({ network: hold.network, channel: hold.channel });
    }
  });

  for (const d of docs) {
    it(`${d.name}: opaqueText holds a value that is not a string, lcp reads no map from the opaque, and pairingsOf refuses it`, () => {
      const opaque = d.doc[0]!.opaque!;
      expect(Buffer.from(opaque, "base64url").toString("utf8")).toBe(d.opaqueText);
      expect(d.opaqueText).toBe(JSON.stringify(jcs(JSON.parse(d.opaqueText))));
      expect(rowsOf(Object.values(JSON.parse(d.opaqueText)), `buyer.json ${d.name}: the values of opaqueText's map`).some((v) => typeof v !== "string")).toBe(true);
      expect(decodeStringMap(opaque)).toBeUndefined();
      expect(pairingsOf(d.doc[0]!)).toEqual({ refused: true, code: OPAQUE_MALFORMED });
    });
  }

  it("the control's opaque is the opening's own: only the LCP members, naming the held H", async () => {
    const h = await hash(fromHex(hold.atrHex));
    const opaque = control.doc[0]!.opaque!;
    expect(opaque).toBe(opening.challenge.opaque);
    expect(Buffer.from(opaque, "base64url").toString("utf8")).toBe(control.opaqueText);
    const mpp = load("mpp-challenge.json").fixed;
    expect(h).toBe(mpp.H);
    const lcpMembers = { legalContext: toLcpString(h), legalContextUrl: mpp.link };
    expect(decodeStringMap(opaque)).toEqual(lcpMembers);
  });

  it("both rows decline before the signer, and the control signs one voucher in the held channel", () => {
    for (const name of ["BW1", "BW2"]) {
      const declined = { decline: "offer-unreadable", detail: OPAQUE_MALFORMED, signCalls: 0 };
      expect(row(name).expect, name).toEqual(declined);
    }
    const voucher = { action: "voucher", channelId: hold.channel };
    expect(row("BW1").control.expect).toMatchObject({ signCalls: 1, signedPayload: voucher });
  });

  // The stock server (mppx 0.17.6) takes a voucher in a channel only above the highest it has accepted, the opening's,
  // and charges the request from what it adds; its client signs the next voucher at the opening's amount plus the
  // request's. So the control's voucher is B6's opening voucher plus the within request's amount.
  it("the control's voucher is the opening's voucher plus the within request's amount", () => {
    const request = JSON.parse(Buffer.from(control.doc[0]!.request, "base64url").toString("utf8")) as { amount: string };
    const opened = BigInt(opening.payload.cumulativeAmount as string);
    expect(opened).toBe(BigInt(JSON.parse(T.fixed.requestV2).amount));
    const next = (opened + BigInt(request.amount)).toString();
    expect(row("BW1").control.expect.signedPayload.cumulativeAmount).toBe(next);
  });
});

// The rows that call a gate function other than transact, and the agreement step's answers the gate cannot read. Each
// fixture is what its row says it is; the gates run the rows whole.
describe("buyer.json BA5: a refused agreement URL's detail is the https-link rule's code for it", () => {
  const r = row("BA5");
  it("both cases are refused by the rule, the first as a URL of another scheme and the second as any other value", () => {
    expect(r.input.entries).toEqual(["transact", "agree"]);
    const [http, relative] = [r.input.agreementUrl as string, r.input.cases[1].agreementUrl as string];
    expect([isHttpsLink(http), isOtherSchemeLink(http)]).toEqual([false, true]);
    expect([isHttpsLink(relative), isOtherSchemeLink(relative)]).toEqual([false, false]);
    expect(r.expect.detail).toBe("x402/link-not-https");
    expect(r.input.cases[1].expect.detail).toBe("x402/legal-context-malformed");
    for (const e of [r.expect, r.input.cases[1].expect]) expect([e.decline, e.agreementFetches, e.signCalls]).toEqual(["link-not-https", 0, 0]);
  });
});

describe("buyer.json BA15: retry-after in its other forms beside BA3", () => {
  // RFC 9110 section 10.2.3: Retry-After = HTTP-date / delay-seconds, delay-seconds = 1*DIGIT. The gate's rule: 1 to 9
  // digits, at least 1 s; 2 s for any other form or none.
  const wait = (v: string | undefined) => (v !== undefined && /^[0-9]{1,9}$/.test(v) ? Math.max(1, Number(v)) : 2);
  it("each case is BA3's script with the 202's retry-after replaced, and its paid requests are the bound over the wait", () => {
    const r = row("BA15");
    const ba3 = row("BA3");
    expect(r.input.advanceMs).toBe(ba3.input.advanceMs);
    for (const c of rowsOf(r.input.cases as { case: string; agreement: { retryAfter?: string }[]; expect: { paidRequests: number } }[], "buyer.json BA15 input.cases", { exact: 3 })) {
      expect(c.agreement[0], c.case).toEqual(ba3.input.agreement[0]);
      const { retryAfter, ...rest } = c.agreement[1]!;
      const { retryAfter: _, ...ba3Rest } = ba3.input.agreement[1];
      expect(rest, c.case).toEqual(ba3Rest);
      expect(c.expect.paidRequests, c.case).toBe(r.input.advanceMs / 1000 / wait(retryAfter));
    }
    expect((r.input.cases as { expect: { paidRequests: number } }[]).map((c) => c.expect.paidRequests)).toEqual([120, 240, 120]);
  });
});

describe("buyer.json B20, BA16 and BW4: inputs given and not an object are declined before anything is fetched or signed", () => {
  for (const name of ["B20", "BA16", "BW4"]) {
    it(name, () => {
      const r = row(name);
      for (const c of rowsOf(r.input.cases as { inputs: unknown }[], `buyer.json ${name} input.cases`)) {
        expect(typeof c.inputs !== "object" || Array.isArray(c.inputs), JSON.stringify(c.inputs)).toBe(true);
      }
      expect(r.expect).toMatchObject({ decline: "no-payable-option", detail: "x402/input-malformed", signCalls: 0 });
    });
  }
});

describe("buyer.json B19: finish with another pairing's binding", () => {
  it("D's option is x402/exact/eip155/eip3009's, not the row's binding", () => {
    const r = row("B19");
    expect(pairingOf(B.fixed.D.accepts[0])).toBe("x402/exact/eip155/eip3009");
    expect(r.input.binding).not.toBe(pairingOf(B.fixed.D.accepts[0]));
    expect(r.expect).toEqual({ decline: "pairing-not-supported", signCalls: 0 });
  });
});

describe("buyer.json BA17 and BA18: a byte-order mark, and a space, where the agreement step reads JSON text", () => {
  const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
  // Fatal UTF-8 with the mark kept, as this package decodes JSON text.
  const text = (b: Buffer) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
  it("receiptBomLed is the receipt's JSON text led by EF BB BF, and it is not one JSON object", () => {
    const bytes = Buffer.from(AG.receiptBomLed, "hex");
    expect(bytes.subarray(0, 3).equals(BOM)).toBe(true);
    expect(bytes.subarray(3).toString("utf8")).toBe(JSON.stringify(AG.receipt));
    expect(parseJson(text(bytes))).toBeUndefined();
    expect(row("BA17").input.agreement[1]).toEqual({ status: 200, bodyHex: "receiptBomLed" });
  });
  it("requiredBomLed is base64 of required's JSON text led by EF BB BF, and requiredInnerSpace is not base64", () => {
    const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
    const bom = Buffer.from(AG.requiredBomLed, "base64");
    expect(BASE64.test(AG.requiredBomLed)).toBe(true);
    expect(bom.subarray(0, 3).equals(BOM)).toBe(true);
    expect(bom.subarray(3).toString("utf8")).toBe(JSON.stringify(AG.required));
    expect(parseJson(text(bom))).toBeUndefined();
    expect(BASE64.test(AG.requiredInnerSpace)).toBe(false);
    expect(AG.requiredInnerSpace.replace(" ", "")).toBe(Buffer.from(JSON.stringify(AG.required), "utf8").toString("base64"));
    expect(row("BA18").expect).toEqual({ decline: "agreement-failed", signCalls: 0, agreementFetches: 1, paidRequests: 0 });
  });
});

describe("buyer.json BW3: a batch-settlement Solana hold, and the refund values its build takes", () => {
  const X = load("x402-batch-settlement.json");
  const opening = X.buyer.rows.find((r: { name: string; pairing: string }) => r.name === "B6" && r.pairing === "x402/batch-settlement/solana").input.presented;
  const doc = X.buyer.rows.find((r: { name: string; pairing: string }) => r.name === "B2" && r.pairing === "x402/batch-settlement/solana").input.doc;
  const hold = row("BW3").input.hold as { opening: string; atrHex: string; network: string; channel: string };
  it("the hold is the channel B6's opening opens for abc, ES1's PDA, and B2's document advertises abc's hash", async () => {
    const h = await hash(fromHex(hold.atrHex));
    expect(await batchSvm.channel.kind(opening)).toBe("open");
    expect(hashEquals((await batchSvm.bound(opening)) as string, h)).toBe(true);
    expect(await batchSvm.channel.ref(opening)).toEqual({ network: hold.network, channel: hold.channel });
    expect(hold.channel).toBe(X.ES1.channelPda);
    const r = batchSvm.read(doc);
    if (isRefusal(r)) throw new Error(r.code);
    expect(hashEquals(r.h, h)).toBe(true);
    expect(row("BW4").input.hold).toBe("as BW3");
  });
  it("the refund builds with the control's values, and this package refuses each malformed limit or blockhash as svm/input-malformed", async () => {
    const base = { required: doc, accepted: doc.accepts[0], channelConfig: opening.payload.channelConfig, maxClaimableAmount: 0n, refund: {} };
    const c = row("BW3").control.input.inputs;
    const built = await batchSvm.buildWithin({ ...base, recentBlockhash: c.recentBlockhash, computeUnitLimit: c.computeUnitLimit, computeUnitPrice: BigInt(c.computeUnitPrice) }, H);
    expect(isRefusal(built)).toBe(false);
    for (const k of rowsOf(row("BW3").input.cases as { case: string; inputs: Record<string, unknown> }[], "buyer.json BW3 input.cases", {
      keep: ["the cases of a malformed limit or blockhash, which buildWithin takes as given", (k) => "computeUnitLimit" in k.inputs || "recentBlockhash" in k.inputs],
      leave: ["the case of a computeUnitPrice string, which the gate turns into the bigint buildWithin takes", (k) => "computeUnitPrice" in k.inputs],
    })) {
      if ("computeUnitPrice" in k.inputs) continue;
      const out = await batchSvm.buildWithin({ ...base, recentBlockhash: c.recentBlockhash, ...k.inputs } as never, H);
      expect(out, k.case).toEqual({ refused: true, code: "svm/input-malformed" });
    }
  });
});

// D read as the B21 and B22 rows change it: the gate declines what read refuses, before the link is fetched.
describe("buyer.json B21 and B22: an option on eip155:0, and a link of 2049 UTF-16 code units, at read", () => {
  it("B21: D with its option on eip155:0 is refused with the row's detail", () => {
    const doc = structuredClone(B.fixed.D);
    doc.accepts[0].network = "eip155:0";
    expect(exactEip3009.read(doc)).toEqual({ refused: true, code: row("B21").expect.detail });
  });
  it("B22: D with a link of 2048 code points and 2049 UTF-16 code units is refused with the row's detail", () => {
    const link = `https://atr.seller.example/${"a".repeat(2020)}\u{10000}`;
    expect([link.length, [...link].length]).toEqual([2049, 2048]);
    const doc = structuredClone(B.fixed.D);
    doc.extensions.legalContext.info.legalContextUrl = link;
    expect(exactEip3009.read(doc)).toEqual({ refused: true, code: row("B22").expect.detail });
  });
});
