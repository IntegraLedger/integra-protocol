// An EVM address lcp takes from a challenge, a requirement, a reference or a build input is refused where its letters
// mix cases and the mix is not its EIP-55 checksum; one in a single case is taken, since EIP-55 gives it no checksum.
// This is the rule of ethers 6.16.0 (`src.ts/address/address.ts:123-132`: "bad address checksum" for a mixed-case
// spelling that is not `getChecksumAddress`'s), and viem 2.58.10's `isAddress` refuses the same spellings
// (`utils/address/isAddress.ts`) in its default, strict form. Stock clients differ by path: mppx 0.22.10's Tempo
// charge, session and subscription clients refuse one before they sign (`dist/tempo/client/Charge.js:267-272`,
// `dist/tempo/session/client/ChannelOps.js:245-249`, `dist/tempo/subscription/KeyAuthorization.js:310-314`), while its
// x402 `exact` client and `@x402/evm` 2.31.0's `exact` client re-checksum an option's `payTo` and `asset` with viem's
// case-insensitive `getAddress` and pay it (mppx `dist/x402/client/Exact.js:49`, `:58`; `@x402/evm`
// `dist/esm/chunk-374U7QOG.mjs:31`, `:59`). lcp refuses it, x402 included, such a spelling being the mark of a
// corrupted or mistyped address. The addresses are real: USDC on
// Base Sepolia as Circle publishes it, checksummed; the same in lower case; and one letter of it in the other case.
import { readdirSync, readFileSync } from "node:fs";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { describe, expect, it } from "vitest";
import { isRefusal } from "../src/index.js";
import { eip3009TypedData, permit2TypedData, type Hex } from "../src/evm.js";
import { isAddress } from "../src/fields.js";
import { pairingsOf, type MppChallenge } from "../src/mpp-challenge.js";
import { didPkhAddress } from "../src/mpp-challenge.js";
import { memoCalldata } from "../src/tempo.js";
import { exactEip3009, LEGAL_CONTEXT_SCHEMA, uptoPermit2, type PaymentRequirements } from "../src/x402.js";
import { evmPermit2 } from "../src/mpp.js";
import { rowsOf } from "./rows.js";
import { docOf, OPTIONS, offeredBy, vector, X402 } from "./x402-presentations.js";
import { issuedAt } from "./evm-blocks.js";

/** USDC on Base Sepolia, as Circle publishes it: EIP-55 checksummed. */
const CHECKSUMMED = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as Hex;
const LOWER = "0x036cbd53842c5426634e7929541ec2318f3dcf7e" as Hex;
const UPPER = "0x036CBD53842C5426634E7929541EC2318F3DCF7E" as Hex;
/** The checksummed address with its first `C` written `c`. */
const FLIPPED = "0x036cbD53842c5426634e7929541eC2318f3dCF7e" as Hex;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** The H and link of the document `docOf` writes. */
const UNBOUND_H = `0x${"00".repeat(32)}`;
const UNBOUND_LINK = "https://pairing.invalid/";

/** EIP-55's spelling of an address, by its rule: a letter is upper case where its nibble of keccak-256 of the lower-case digits is 8 or more. */
function checksummed(a: string): Hex {
  const lower = a.slice(2).toLowerCase();
  const d = keccak_256(new TextEncoder().encode(lower));
  let out = "0x";
  for (let i = 0; i < 40; i++) out += lower[i]! >= "a" && ((d[i >> 1]! >> (i % 2 === 0 ? 4 : 0)) & 15) >= 8 ? lower[i]!.toUpperCase() : lower[i]!;
  return out as Hex;
}

const mixed = (a: string): boolean => /[a-f]/.test(a.slice(2)) && /[A-F]/.test(a.slice(2));

/**
 * The address with its first letter written in the other case whose flip leaves the letters in both cases: one
 * character from its spelling, and not its checksum. An address with no such letter (one letter, or all its letters in
 * one case) has no flip that EIP-55 reads as a checksum.
 */
function flipped(a: string): Hex {
  for (let i = 2; i < a.length; i++) {
    const c = a[i]!;
    if (!/[a-fA-F]/.test(c)) continue;
    const out = `${a.slice(0, i)}${c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()}${a.slice(i + 1)}`;
    if (mixed(out)) return out as Hex;
  }
  throw new Error(`${a} has no flip that mixes cases`);
}

/** Whether the address's EIP-55 spelling has a one-letter flip that mixes cases. */
const hasFlip = (a: string): boolean => {
  try {
    flipped(checksummed(a));
    return true;
  } catch {
    return false;
  }
};

describe("the address check", () => {
  it("takes the checksummed, lower-case and upper-case spellings, and refuses the one-letter flip", async () => {
    expect(checksummed(LOWER)).toBe(CHECKSUMMED);
    expect([isAddress(CHECKSUMMED), isAddress(LOWER), isAddress(UPPER), isAddress(FLIPPED)]).toEqual([true, true, true, false]);
  });
});

describe("a requirement: every x402 option on an EVM network that an x402 pairing offers, each address of it", () => {
  const as = (o: PaymentRequirements, k: "payTo" | "asset", v: string): PaymentRequirements => ({ ...o, [k]: v });
  // Each option with the address EIP-55 spelled, where a pairing then offers it.
  const ROWS = rowsOf(
    OPTIONS.filter(([, o]) => typeof o.network === "string" && o.network.startsWith("eip155:")).flatMap(([where, o]) =>
      (["payTo", "asset"] as const)
        .filter((k) => typeof o[k] === "string" && ADDRESS.test(o[k]) && hasFlip(o[k]))
        .map((k) => [`${where} ${k}`, as(o, k, checksummed(o[k] as string)), k] as const)
        .filter(([, right]) => offeredBy(right).length > 0),
    ),
    "the x402 options on EVM networks a pairing offers, with a payTo or asset address that has a flip",
    { min: 20 },
  );

  it.each(ROWS)("%s", (_, option, k) => {
    const right = option[k] as string;
    const offered = offeredBy(option);
    expect(offeredBy(as(option, k, right.toLowerCase()))).toEqual(offered);
    expect(offeredBy(as(option, k, flipped(right)))).toEqual([]);
  });

  // The code each pairing that offers the option spelled right answers for it flipped: the one that names the fault, a
  // malformed option, on every x402 EVM pairing. Before lcp 0.9.0's fix EIP-3009 and gateway-batched answered
  // `x402/option-malformed`, and the other six `x402/option-not-this-pairing`, as if the option were another pairing's.
  it.each(ROWS)("%s flipped: x402/option-malformed from every pairing that offers it spelled right", (_, option, k) => {
    const wrong = as(option, k, flipped(option[k] as string));
    // What the pairing's option filter answers for an option, through `advertise` (`advertiseBeforeCarrier` where the
    // pairing places its carrier only after an agreement): the code of a refusal, or `placed`.
    const placing = (id: string, o: PaymentRequirements): string => {
      const b = X402.find((x) => x.id === id)!;
      const r: unknown = (b.advertiseBeforeCarrier ?? b.advertise).call(b, docOf(o), UNBOUND_H, UNBOUND_LINK, o);
      return isRefusal(r) ? r.code : "placed";
    };
    const offered = offeredBy(option);
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.map((id) => [id, placing(id, option)])).toEqual(offered.map((id) => [id, "placed"]));
    expect(offered.map((id) => [id, placing(id, wrong)])).toEqual(offered.map((id) => [id, "x402/option-malformed"]));
  });
});

/** Every MPP challenge the vector files hold, with each path to an address in its request. */
function challenges(): [string, MppChallenge][] {
  const out: [string, MppChallenge][] = [];
  const dir = new URL("../vectors/", import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.startsWith("mpp-") && n.endsWith(".json"))) {
    const walk = (v: unknown, path: string): void => {
      if (typeof v !== "object" || v === null) return;
      const o = v as Record<string, unknown>;
      if (typeof o["method"] === "string" && typeof o["intent"] === "string" && typeof o["request"] === "string" && typeof o["realm"] === "string") {
        out.push([path, o as unknown as MppChallenge]);
      }
      for (const [k, x] of Object.entries(o)) walk(x, `${path}.${k}`);
    };
    walk(JSON.parse(readFileSync(new URL(f, dir), "utf8")), f);
  }
  return out;
}

/** The paths in a JSON value to a string that is `0x` and 40 hex digits with a flip. */
function addressPaths(v: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (typeof v === "string") return ADDRESS.test(v) && hasFlip(v) ? [path] : [];
  if (typeof v !== "object" || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) => addressPaths(x, [...path, Array.isArray(v) ? Number(k) : k]));
}

function setAt(v: unknown, path: readonly (string | number)[], to: unknown): unknown {
  const copy = structuredClone(v) as Record<string | number, unknown>;
  let at = copy;
  for (const k of path.slice(0, -1)) at = at[k] as Record<string | number, unknown>;
  at[path.at(-1)!] = to;
  return copy;
}

/**
 * Whether the pairings named take the address at `path` as an EVM address. Two they do not: `permit2Address`, read only
 * where the Permit2 charge is offered (the verifying contract its build writes); and the `usdc` Gateway charge's
 * `recipient`, which its salt's preimage carries as text on whatever destination network (mpp-usdc.ts `gatewayBound`).
 */
function taken(named: readonly string[], path: readonly (string | number)[]): boolean {
  const at = path.join(".");
  if (at === "methodDetails.permit2Address") return named.includes("mpp/charge/evm/permit2");
  if (at === "recipient" && named.every((id) => id === "mpp/charge/usdc/gateway")) return false;
  return true;
}

const EVM_PAIRINGS = /^mpp\/(charge\/evm|charge\/tempo|session\/evm|session\/tempo|subscription\/tempo|session\/hedera|charge\/usdc\/(evm|gateway))/;

/** Each address of each MPP challenge the vectors hold that an EVM pairing takes, the challenge's addresses EIP-55 spelled. */
function challengeRows(): [string, MppChallenge, (string | number)[]][] {
  const rows: [string, MppChallenge, (string | number)[]][] = [];
  for (const [where, c] of challenges()) {
    let request: unknown;
    try {
      request = JSON.parse(Buffer.from(c.request, "base64url").toString("utf8"));
    } catch {
      continue;
    }
    // Each address in its EIP-55 spelling, which the challenge's pairings take.
    let fixed = request;
    for (const p of addressPaths(request)) {
      const v = p.reduce<unknown>((o, k) => (o as Record<string | number, unknown>)[k], request) as string;
      fixed = setAt(fixed, p, checksummed(v));
    }
    const base = { ...c, request: Buffer.from(JSON.stringify(fixed)).toString("base64url") };
    const named = pairingsOf(base);
    if (isRefusal(named) || !named.some((id) => EVM_PAIRINGS.test(id))) continue;
    for (const p of addressPaths(fixed)) if (taken(named, p)) rows.push([`${where} ${p.join(".")}`, base, p]);
  }
  return rows;
}

describe("a challenge: each address in the request of every MPP challenge the vectors hold that an EVM pairing takes", () => {
  const ROWS = rowsOf(challengeRows(), "the addresses of the MPP challenges an EVM pairing takes", { min: 20 });

  it.each(ROWS)("%s", (_, c, p) => {
    const request = JSON.parse(Buffer.from(c.request, "base64url").toString("utf8")) as unknown;
    const right = p.reduce<unknown>((o, k) => (o as Record<string | number, unknown>)[k], request) as string;
    const as = (v: string): MppChallenge => ({ ...c, request: Buffer.from(JSON.stringify(setAt(request, p, v))).toString("base64url") });
    const named = pairingsOf(c);
    expect(pairingsOf(as(right.toLowerCase()))).toEqual(named);
    const refused = pairingsOf(as(flipped(right)));
    expect(isRefusal(refused) ? refused.code : refused).toMatch(/^mpp\/|^tempo\//);
  });
});

describe("a build input", () => {
  const V = vector("x402-exact-eip155-eip3009.json") as { fixed: { H: Hex; O: PaymentRequirements; payer: Hex; now: number; resource: unknown } };
  const choice = (from: string) => ({ required: { x402Version: 2, resource: V.fixed.resource, accepts: [V.fixed.O] }, accepted: V.fixed.O, from, now: V.fixed.now });

  it("x402/exact/eip155/eip3009's build takes the payer checksummed or in lower case, and refuses the flip", async () => {
    const payer = V.fixed.payer;
    expect(payer).toBe(checksummed(payer));
    expect(isRefusal(await exactEip3009.build(choice(payer) as never, V.fixed.H))).toBe(false);
    expect(isRefusal(await exactEip3009.build(choice(payer.toLowerCase()) as never, V.fixed.H))).toBe(false);
    expect(await exactEip3009.build(choice(flipped(payer)) as never, V.fixed.H)).toEqual({ refused: true, code: "x402/option-malformed" });
  });

  it("the EIP-3009 and Permit2 typed data, and a Tempo memo transfer, refuse the flip", () => {
    const base = { network: "eip155:84532" as const, asset: CHECKSUMMED, name: "USDC", version: "2", from: LOWER, to: LOWER, value: "1", validAfter: 0n, validBefore: 1n, nonce: `0x${"ab".repeat(32)}` as Hex };
    expect(isRefusal(eip3009TypedData(base))).toBe(false);
    expect(eip3009TypedData({ ...base, asset: FLIPPED })).toEqual({ refused: true, code: "evm/field-malformed" });
    expect(eip3009TypedData({ ...base, to: FLIPPED })).toEqual({ refused: true, code: "evm/field-malformed" });
    const permit = { chainId: 84532, permitted: { token: CHECKSUMMED, amount: 1n }, spender: LOWER, nonce: 0n, deadline: 1n };
    const witness = { type: "Witness", fields: [{ name: "to", type: "address" }], value: { to: CHECKSUMMED } };
    expect(isRefusal(permit2TypedData({ ...permit, witness }))).toBe(false);
    expect(permit2TypedData({ ...permit, spender: FLIPPED })).toEqual({ refused: true, code: "evm/field-malformed" });
    expect(permit2TypedData({ ...permit, witness: { ...witness, value: { to: FLIPPED } } })).toEqual({ refused: true, code: "evm/field-malformed" });
    expect(isRefusal(memoCalldata(UPPER, 1n, `0x${"00".repeat(32)}`))).toBe(false);
    expect(memoCalldata(FLIPPED, 1n, `0x${"00".repeat(32)}`)).toEqual({ refused: true, code: "tempo/tx-malformed" });
  });
});

describe("a reference, and a credential's source", () => {
  it("x402/exact/eip155/eip3009's read of a reference whose payer is the flip is unparseable, with nothing read", async () => {
    const ref = (payer: Hex) => ({
      network: "eip155:84532",
      payee: LOWER,
      h: `0x${"ba".repeat(32)}`,
      asset: CHECKSUMMED,
      payer,
      validBefore: "1790000060",
      presented: { token: CHECKSUMMED, from: payer, to: LOWER, value: "1", nonce: `0x${"ba".repeat(32)}` },
    });
    let asked = 0;
    const reader = new Proxy({ network: "eip155:84532" } as Record<string, unknown>, {
      get: (t, k) => (k in t ? t[k as string] : async () => {
        asked++;
        throw new Error("no node");
      }),
    });
    const query = { act: "payment", finality: "finalized" } as const;
    expect(await exactEip3009.status(issuedAt(ref(FLIPPED) as never, 0n), reader as never, query as never)).toMatchObject({ state: "unreadable", reason: "unparseable" });
    expect(asked).toBe(0);
    expect(await exactEip3009.status(issuedAt(ref(LOWER) as never, 0n), reader as never, query as never)).not.toMatchObject({ reason: "unparseable" });
    expect(asked).toBeGreaterThan(0);
  });

  it("a credential's did:pkh source names an address only where its spelling is one", () => {
    expect(didPkhAddress(`did:pkh:eip155:84532:${CHECKSUMMED}`)).toBe(LOWER);
    expect(didPkhAddress(`did:pkh:eip155:84532:${LOWER}`)).toBe(LOWER);
    expect(didPkhAddress(`did:pkh:eip155:84532:${FLIPPED}`)).toBeUndefined();
  });
});

// The code a malformed address answers names that fault. Before lcp 0.9.0's fix, an `upto` option's
// `extra.facilitatorAddress` spelled so answered `x402/facilitator-missing`, and a credential's `did:pkh:eip155` source
// spelled so `mpp/source-required`, as if each were absent; and an `exact` EIP-3009 option's `extra.verifyingContract`
// was compared to its asset in any case, held to no checksum. The options are the vectors': x402-upto-eip155-permit2.json's
// and x402-exact-eip155-eip3009.json's; the credential is mpp-charge-evm-permit2.json's B6.
describe("the code a malformed address answers", () => {
  const UP = JSON.parse(readFileSync(new URL("../vectors/x402-upto-eip155-permit2.json", import.meta.url), "utf8"));
  const doc = (o: PaymentRequirements) => ({
    x402Version: 2,
    resource: UP.fixed.resource,
    accepts: [o],
    extensions: { legalContext: { info: { type: "sha256", value: UP.fixed.H, legalContextUrl: UP.fixed.link }, schema: LEGAL_CONTEXT_SCHEMA } },
  });

  it("an upto option's extra.facilitatorAddress that is the flip: x402/option-malformed; absent: x402/facilitator-missing", () => {
    const o = UP.fixed.option as PaymentRequirements & { extra: Record<string, unknown> };
    const facilitator = o.extra["facilitatorAddress"] as string;
    const advertise = (extra: Record<string, unknown>) => {
      const option = { ...o, extra } as PaymentRequirements;
      return uptoPermit2.advertise(doc(option) as never, UP.fixed.H, UP.fixed.link, option);
    };
    expect(isRefusal(advertise({ ...o.extra, facilitatorAddress: facilitator.toLowerCase() }))).toBe(false);
    expect(advertise({ ...o.extra, facilitatorAddress: flipped(facilitator) })).toEqual({ refused: true, code: "x402/option-malformed" });
    const { facilitatorAddress: _, ...without } = o.extra;
    expect(advertise(without)).toEqual({ refused: true, code: "x402/facilitator-missing" });
  });

  it("an exact EIP-3009 option's extra.verifyingContract that is its asset's flip: x402/option-malformed; another address: x402/batched-not-eip3009", () => {
    const o = { ...(UP.fixed.option as Record<string, unknown>), scheme: "exact", extra: { name: "USDC", version: "2" } } as unknown as PaymentRequirements;
    const asset = o.asset as string;
    const advertise = (verifyingContract: string) => {
      const option = { ...o, extra: { ...o.extra, verifyingContract } } as PaymentRequirements;
      return exactEip3009.advertise(doc(option) as never, UP.fixed.H, UP.fixed.link, option);
    };
    expect(isRefusal(advertise(asset.toLowerCase()))).toBe(false);
    expect(advertise(flipped(asset))).toEqual({ refused: true, code: "x402/option-malformed" });
    expect(advertise(LOWER.replace(/7e$/, "7f"))).toEqual({ refused: true, code: "x402/batched-not-eip3009" });
  });

  // An auth-capture option's escrow and an EVM batch option's receiver authorizer, each the flip: before lcp 0.9.0's fix
  // the escrow, compared in any case, was taken as the deployment it spells, and the receiver authorizer made the option
  // another pairing's, `x402/option-not-this-pairing`.
  it("an auth-capture option's extra.authCaptureEscrow and an EVM batch option's extra.receiverAuthorizer that are the flip: x402/option-malformed", () => {
    const place = (id: string, o: PaymentRequirements): string => {
      const b = X402.find((x) => x.id === id)!;
      const r: unknown = (b.advertiseBeforeCarrier ?? b.advertise).call(b, docOf(o), UNBOUND_H, UNBOUND_LINK, o);
      return isRefusal(r) ? r.code : "placed";
    };
    const AC = JSON.parse(readFileSync(new URL("../vectors/x402-auth-capture-eip155-eip3009.json", import.meta.url), "utf8")).fixed.option;
    const escrow = (e: string) => ({ ...AC, extra: { ...AC.extra, authCaptureEscrow: e } }) as PaymentRequirements;
    /** The commerce-payments escrow's v1.1 deployment, checksummed. */
    const V1_1 = checksummed("0xf96815976523e00e65be8f34ca5e64b4f41eb19c");
    expect(place("x402/auth-capture/eip155/eip3009", escrow(V1_1))).toBe("placed");
    expect(place("x402/auth-capture/eip155/eip3009", escrow(flipped(V1_1)))).toBe("x402/option-malformed");
    expect(place("x402/auth-capture/eip155/eip3009", escrow(CHECKSUMMED))).toBe("x402/escrow-not-canonical");
    const BS = JSON.parse(readFileSync(new URL("../vectors/x402-batch-settlement.json", import.meta.url), "utf8")).fixed.evm.option;
    const authorizer = BS.extra.receiverAuthorizer as string;
    const batch = (ra: string) => ({ ...BS, extra: { ...BS.extra, receiverAuthorizer: ra } }) as PaymentRequirements;
    expect(place("x402/batch-settlement/eip155", batch(checksummed(authorizer)))).toBe("placed");
    expect(place("x402/batch-settlement/eip155", batch(flipped(checksummed(authorizer))))).toBe("x402/option-malformed");
  });

  it("a credential's did:pkh:eip155 source naming the flip: mpp/credential-malformed; no did:pkh:eip155 source: mpp/source-required", async () => {
    const P = JSON.parse(readFileSync(new URL("../vectors/mpp-charge-evm-permit2.json", import.meta.url), "utf8"));
    const cred = P.buyer.rows.find((r: { name: string }) => r.name === "B6").input.presented;
    const source = cred.source as string;
    const at = source.lastIndexOf(":") + 1;
    const flippedSource = `${source.slice(0, at)}${flipped(source.slice(at))}`;
    expect(isRefusal(await evmPermit2.authorizer(cred))).toBe(false);
    expect(await evmPermit2.authorizer({ ...cred, source: flippedSource })).toEqual({ refused: true, code: "mpp/credential-malformed" });
    expect(await evmPermit2.reference({ ...cred, source: flippedSource }, cred.challenge)).toEqual({ refused: true, code: "mpp/credential-malformed" });
    expect(await evmPermit2.authorizer({ ...cred, source: undefined })).toEqual({ refused: true, code: "mpp/source-required" });
    expect(await evmPermit2.authorizer({ ...cred, source: `did:key:${source.slice(at)}` })).toEqual({ refused: true, code: "mpp/source-required" });
  });
});
