// Each x402 pairing's `bound` holds the presented `accepted` to the option filter its own `read` applies, and that filter
// takes in every check `build`, `bound` and `reference` make on the option alone. Every presented payment the x402
// vector files hold (x402-presentations.ts) is presented under every x402 option those files hold, and under its own
// option with its network, scheme or `extra.assetTransferMethod` changed to another the options use, or with one member
// changed: `maxTimeoutSeconds` 0, removed, "60", 1.5, 2^32, 5 × (2^32 − 1) + 1 or 2^48, `amount` "0", "abc", removed,
// 2^64, 2^120, 2^128 or 2^256, `payTo` and `asset` changed or removed, `extra` removed or null, and each member of
// `extra` removed, null, "", 0, "abc", 70000, the zero address or changed (x402 v2's PaymentRequirements,
// specs/x402-specification-v2.md at x402-foundation/x402 e95b06661e: `amount` a string of atomic units,
// `maxTimeoutSeconds` a number of seconds, `payTo` and `asset` strings, `extra` an object; the widths are the fields
// `build` writes them into: a TON wallet's `valid_until`, `uint32`, and the commerce-payments escrow's `uint48` expiries
// and `uint120` amount). Under an option its `read` does not offer, each
// pairing's `bound` refuses the payment with the code its `advertise` gives that option. Under every option its `read`
// offers, a pairing whose `bound` binds the payment under its own option gives the same H again, and its `reference`
// gives read keys again, or each refuses with a code that compares what the payer signed with the option (a carrier, a
// channel id, a nonce or a salt); each such code is listed below with what it compares, and each is seen. A
// `reference` takes the payee from the option the payment answers, so under an offered option with no `payTo` it
// refuses that option `x402/option-malformed`; the pairings whose `read` offers such an option are listed. Then each
// vector file's `boundAccepted` rows: the file's payment under an option the pairing's `read` does not offer, refused
// with the row's code. A pairing whose profile states that nothing the payer signs carries H (NO_SIGNED_PLACE in
// x402-presentations.ts) binds no payment: its `bound` takes a payment by refusing it `x402/no-signed-place` once the
// payment passes its gates (`takes`).
import { beforeAll, describe, expect, it } from "vitest";
import { isRefusal, type AtrHash } from "../src/index.js";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "../src/x402.js";
import { x402Payee } from "../src/internal/payee.js";
import { rowsOf } from "./rows.js";
import { FILES, OPTIONS, PAYMENTS, X402, docOf, takes, vector, type X402Pairing } from "./x402-presentations.js";

const LINK = "https://atr.seller.example/7c8acfa2-f800-4192-89e9-1cef9833180f";
/** SHA-256("abc"), FIPS 180-2. */
const H: AtrHash = "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

/**
 * What a pairing's `bound` and `reference` compare between an option its `read` offers and what the payer signed, as
 * the refusal each gives when they differ.
 */
const SIGNED_AGAINST_THE_OPTION: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "x402/auth-capture/eip155/eip3009": {
    "x402/nonce-not-payment": "the signed nonce is the hash of the payment information, which holds the option's network, asset, payTo, amount and escrow terms",
    "x402/salt-not-bound": "the signed salt is the commitment to the option's receiver authorizer and policy, and carries no saltNonce where the option binds neither",
  },
  "x402/auth-capture/eip155/permit2": {
    "x402/nonce-not-payment": "the signed nonce is the hash of the payment information, which holds the option's network, asset, payTo, amount and escrow terms",
    "x402/salt-not-bound": "the signed salt is the commitment to the option's receiver authorizer and policy, and carries no saltNonce where the option binds neither",
  },
  "x402/exact/eip155/tempo-settlement": {
    "x402/nonce-not-payment": "the signed nonce is a digest over the option's network, its extra.tempoSettlement and the salt",
  },
  "x402/batch-settlement/eip155": {
    "x402/channel-id-mismatch":
      "the voucher's channel id is the configuration's hash on the option's network, and in the option's refund-authorizer mode the configuration's salt ends in the option's refund authorizer",
  },
  "x402/batch-settlement/solana": {
    "svm/carrier-mismatch": "the opening's memo is the option's extra.memo",
    "svm/channel-id-mismatch": "the opening's channel is the one the option's extra.feePayer derives",
    "svm/version-not-admitted": "the signed message's version is one the option's extra.transactionVersions admits, absent [0]",
  },
  "x402/exact/solana": {
    "svm/carrier-mismatch": "the transaction's memo is the option's extra.memo",
    "svm/version-not-admitted": "the signed message's version is one the option's extra.transactionVersions admits, absent [0]",
  },
  "x402/exact/starknet": { "starknet/caller-not-fee-payer": "the signed Caller is the option's extra.feePayer" },
  "x402/exact/tvm": { "tvm/carrier-mismatch": "the forward payload is the option's extra.forwardPayload" },
  "x402/exact/xrpl": {
    "xrpl/carrier-not-lcp": "H is the option's extra.invoiceId, which the signed InvoiceID carries",
    "xrpl/carrier-mismatch": "the signed InvoiceID is the digest of the option's extra.invoiceId",
  },
  "x402/upto/solana": {
    "svm/carrier-mismatch": "the opening's memo is the option's extra.memo",
    "svm/version-not-admitted": "the signed message's version is one the option's extra.transactionVersions admits, absent [0]",
  },
};

const set = (o: PaymentRequirements, key: string, value: unknown): PaymentRequirements => {
  const copy = structuredClone(o) as Record<string, unknown>;
  if (value === undefined) delete copy[key];
  else copy[key] = value;
  return copy as PaymentRequirements;
};
const setExtra = (o: PaymentRequirements, key: string, value: unknown): PaymentRequirements => {
  const copy = structuredClone(o) as PaymentRequirements;
  const extra = copy.extra as Record<string, unknown>;
  if (value === undefined) delete extra[key];
  else extra[key] = value;
  return copy;
};
const other = (s: unknown): unknown => (typeof s === "string" ? s.slice(0, -1) + (s.endsWith("1") ? "2" : "1") : "x");
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
/** Each `extra` member's changes: removed, null, "", 0, "abc", 70000, the zero address, changed. */
const EXTRA_CHANGES: readonly [string, (v: unknown) => unknown][] = [
  ["removed", () => undefined],
  ["null", () => null],
  ['""', () => ""],
  ["0", () => 0],
  ['"abc"', () => "abc"],
  ["70000", () => 70000],
  ["the zero address", () => ZERO_ADDRESS],
  ["changed", (v) => other(v)],
];
const NETWORKS = [...new Set(OPTIONS.map(([, o]) => o.network))];
const SCHEMES = [...new Set(OPTIONS.map(([, o]) => o.scheme))];
const METHODS = [...new Set(OPTIONS.map(([, o]) => (o.extra as Record<string, unknown> | undefined)?.["assetTransferMethod"]))];

/**
 * Whether an option is a Masumi lock's that names no seller: its payee is the seller its `extra.terms.sellerAddress`
 * names, which the lock's `reference` takes as it takes `payTo` elsewhere, and refuses as `x402/option-malformed` where
 * there is none (`src/cardano.ts`, the lock's `reference`).
 */
function sellerless(o: PaymentRequirements): boolean {
  const extra = o.extra as Record<string, unknown> | undefined;
  if (extra?.["assetTransferMethod"] !== "masumi") return false;
  const terms = extra["terms"];
  return typeof (typeof terms === "object" && terms !== null ? (terms as Record<string, unknown>)["sellerAddress"] : undefined) !== "string";
}

/** The payment's own option, then that option with one thing changed. */
function presentedOptions(where: string, o: PaymentRequirements): [string, PaymentRequirements][] {
  const method = (o.extra as Record<string, unknown> | undefined)?.["assetTransferMethod"];
  return [
    [`${where}: its own option`, o],
    ...NETWORKS.filter((n) => n !== o.network).map((n) => [`${where}: network ${n}`, { ...o, network: n }] as [string, PaymentRequirements]),
    ...SCHEMES.filter((s) => s !== o.scheme).map((s) => [`${where}: scheme ${s}`, { ...o, scheme: s }] as [string, PaymentRequirements]),
    ...METHODS.filter((m) => m !== method).map((m) => {
      const extra = { ...((o.extra as Record<string, unknown> | undefined) ?? {}) };
      if (m === undefined) delete extra["assetTransferMethod"];
      else extra["assetTransferMethod"] = m;
      return [`${where}: assetTransferMethod ${String(m)}`, { ...o, extra }] as [string, PaymentRequirements];
    }),
    ...(
      [
        ["maxTimeoutSeconds 0", set(o, "maxTimeoutSeconds", 0)],
        ["maxTimeoutSeconds removed", set(o, "maxTimeoutSeconds", undefined)],
        ['maxTimeoutSeconds "60"', set(o, "maxTimeoutSeconds", "60")],
        ["maxTimeoutSeconds 1.5", set(o, "maxTimeoutSeconds", 1.5)],
        ["maxTimeoutSeconds 2^32", set(o, "maxTimeoutSeconds", 2 ** 32)],
        ["maxTimeoutSeconds 5 × (2^32 − 1) + 1", set(o, "maxTimeoutSeconds", 5 * (2 ** 32 - 1) + 1)],
        ["maxTimeoutSeconds 2^48", set(o, "maxTimeoutSeconds", 2 ** 48)],
        ['amount "0"', set(o, "amount", "0")],
        ['amount "abc"', set(o, "amount", "abc")],
        ["amount removed", set(o, "amount", undefined)],
        ["amount 2^64", set(o, "amount", (2n ** 64n).toString())],
        ["amount 2^120", set(o, "amount", (2n ** 120n).toString())],
        ["amount 2^128", set(o, "amount", (2n ** 128n).toString())],
        ["amount 2^256", set(o, "amount", (2n ** 256n).toString())],
        ["payTo changed", set(o, "payTo", other(o.payTo))],
        ["payTo removed", set(o, "payTo", undefined)],
        ["asset changed", set(o, "asset", other(o.asset))],
        ["asset removed", set(o, "asset", undefined)],
        ["extra removed", set(o, "extra", undefined)],
        ["extra null", set(o, "extra", null)],
        ...Object.keys((o.extra as Record<string, unknown> | undefined) ?? {}).flatMap((key) =>
          EXTRA_CHANGES.map(([what, to]) => [`extra.${key} ${what}`, setExtra(o, key, to((o.extra as Record<string, unknown>)[key]))]),
        ),
      ] as [string, PaymentRequirements][]
    ).map(([what, changed]) => [`${where}: ${what}`, changed] as [string, PaymentRequirements]),
  ];
}

/**
 * The member H is read from on `x402/batch-settlement/eip155`, which the option alone chooses: in the scheme's
 * refund-authorizer mode, an option whose `extra.voucherManager` is `"facilitator"` with a non-zero
 * `extra.refundAuthorizer` (`@x402/evm` 2.31.0 `buildChannelConfig`), the deposit authorization's salt or the permit's
 * nonce, and otherwise the channel's salt. Nothing the payer signs marks the mode, so under an option of the other mode
 * the pairing's `bound` reads the other member, which is not the H the payment's own option gives, and which the
 * resource server that issued that option refuses as an H it did not issue (the profile's rule 4).
 */
const batchModeOf = (o: PaymentRequirements): string | undefined => {
  const extra = (o.extra ?? {}) as Record<string, unknown>;
  const ra = extra["refundAuthorizer"];
  return extra["voucherManager"] === "facilitator" && typeof ra === "string" && /^0x[0-9a-fA-F]{40}$/.test(ra) && !/^0x0{40}$/.test(ra) ? ra.toLowerCase() : undefined;
};

const PRESENTATIONS = rowsOf(
  PAYMENTS.flatMap(([where, p]) =>
    [...OPTIONS, ...presentedOptions(where, p.accepted)].map(([what, accepted]) => ({ where, what, payment: p, accepted })),
  ),
  "each presented payment under every option the files hold and under its own option changed",
);

/** A pairing's answers to one presentation. */
interface Answer {
  pairing: X402Pairing;
  where: string;
  what: string;
  offered: boolean;
  bound: unknown;
  /** What the pairing's `bound` gives the payment under its own option. */
  own: unknown;
  /** Under an option `read` offers: the pairing's `reference`, when it has one and gives read keys under the payment's own option. */
  reference?: unknown;
  /** Whether the option names no payee `reference` can take. */
  payeeless: boolean;
  /** On `x402/batch-settlement/eip155`, whether the option's mode is another than the payment's own option's (`batchModeOf`). */
  modeChanged: boolean;
  advertised: unknown;
}
const answers: Answer[] = [];
/** A pairing's `reference` of what was presented, given the option the payment answers. */
const referenceOf = (b: { reference?: unknown }, presented: unknown, option: unknown): Promise<unknown> =>
  (b.reference as (presented: unknown, option: unknown) => Promise<unknown>)(presented, option);

describe("each x402 pairing's bound holds accepted to the filter its read applies", () => {
  beforeAll(async () => {
    const own = new Map<PaymentPayload, Map<string, unknown>>();
    const ownReference = new Map<PaymentPayload, Map<string, unknown>>();
    for (const [, p] of PAYMENTS) {
      const answered = new Map<string, unknown>();
      const keys = new Map<string, unknown>();
      for (const b of X402) answered.set(b.id, await b.bound(p));
      for (const b of X402) if (b.reference !== undefined) keys.set(b.id, await referenceOf(b, p, p.accepted));
      own.set(p, answered);
      ownReference.set(p, keys);
    }
    const offered = new Map<string, Set<string>>();
    for (const { where, what, payment, accepted } of PRESENTATIONS) {
      const key = JSON.stringify(accepted);
      if (!offered.has(key)) offered.set(key, new Set(X402.filter((b) => !isRefusal(b.read(docOf(accepted)))).map((b) => b.id)));
      for (const pairing of X402) {
        const isOffered = offered.get(key)!.has(pairing.id);
        const doc: PaymentRequired = { x402Version: 2, resource: { url: "https://pairing.invalid/" }, accepts: [accepted] };
        const keys = ownReference.get(payment)!.get(pairing.id);
        const keyed = isOffered && pairing.reference !== undefined && keys !== undefined && !isRefusal(keys);
        answers.push({
          pairing,
          where,
          what,
          offered: isOffered,
          bound: await pairing.bound({ ...payment, accepted }),
          own: own.get(payment)!.get(pairing.id),
          ...(keyed ? { reference: await referenceOf(pairing, { ...payment, accepted }, accepted) } : {}),
          payeeless: isRefusal(x402Payee(accepted)) || sellerless(accepted),
          modeChanged: pairing.id === "x402/batch-settlement/eip155" && batchModeOf(accepted) !== batchModeOf(payment.accepted),
          advertised: isOffered ? undefined : pairing.advertise(doc, H, LINK, accepted),
        });
      }
    }
  }, 0);

  it("each presentation is answered by each x402 pairing", () => {
    rowsOf(X402, "BINDINGS, the x402 pairings");
    expect(answers.length).toBe(PRESENTATIONS.length * X402.length);
  });

  it("under an option its read does not offer, each pairing's bound refuses the payment with the code its advertise gives", () => {
    const differ = answers.filter((a) => !a.offered && (!isRefusal(a.bound) || JSON.stringify(a.bound) !== JSON.stringify(a.advertised)));
    expect(differ.map((a) => [a.pairing.id, a.where, a.what, a.bound, a.advertised])).toEqual([]);
    rowsOf(answers, "every pairing's answer to every presentation", {
      keep: ["the options the pairing's read does not offer", (a) => !a.offered],
      leave: ["the options the pairing's read offers", (a) => a.offered],
    });
  }, 0);

  it("under every option its read offers, a pairing that binds the payment gives the same H and read keys, or a refusal comparing what the payer signed with the option", () => {
    const offered = answers.filter((a) => a.offered && !isRefusal(a.own));
    const seen = new Set<string>();
    const outside: string[] = [];
    const compared = (a: Answer, step: string, answer: unknown): void => {
      const code = (answer as { code: string }).code;
      if (code in (SIGNED_AGAINST_THE_OPTION[a.pairing.id] ?? {})) seen.add(`${a.pairing.id} ${code}`);
      else outside.push(`${a.pairing.id} ${step} ${code}`);
    };
    let bindings = 0;
    let keyed = 0;
    const payeeRefused = new Set<string>();
    const otherMode: string[] = [];
    for (const a of offered) {
      if (!isRefusal(a.bound)) {
        if (a.bound !== a.own && a.modeChanged) otherMode.push(`${a.where}: ${a.what}`);
        else if (a.bound !== a.own) outside.push(`${a.pairing.id} bound another H`);
        bindings++;
        if (a.reference === undefined) continue;
        if (isRefusal(a.reference) && a.payeeless && a.reference.code === "x402/option-malformed") payeeRefused.add(a.pairing.id);
        else if (isRefusal(a.reference)) compared(a, "reference", a.reference);
        else keyed++;
        continue;
      }
      compared(a, "bound", a.bound);
    }
    expect([...new Set(outside)].sort()).toEqual([]);
    // The batch pairing's openings under an option of the other mode (`batchModeOf`): EB10's two openings in the
    // refund-authorizer mode, each under every option of the files that is not in that mode and under its own option
    // with `extra.voucherManager` or `extra.refundAuthorizer` changed out of it. An opening of the other mode under
    // EB10's option is refused, its channel salt not ending in the option's refund authorizer.
    rowsOf(otherMode, "the EVM batch openings bound under an option of the other mode");
    // Cardano's two reads offer an option with its `payTo` removed.
    expect([...payeeRefused].sort()).toEqual(["x402/exact/cardano", "x402/exact/cardano/lock"]);
    rowsOf(offered, "every pairing's answer under an option its read offers, for a payment its bound binds under its own option");
    expect(bindings).toBeGreaterThan(0);
    expect(keyed).toBeGreaterThan(0);
    const listed = Object.entries(SIGNED_AGAINST_THE_OPTION).flatMap(([id, codes]) => Object.keys(codes).map((c) => `${id} ${c}`));
    expect([...seen].sort()).toEqual(listed.sort());
  }, 0);
});

/** The value at a JSON Pointer (RFC 6901) into `doc`. */
function at(doc: unknown, pointer: string): unknown {
  return pointer
    .split("/")
    .slice(1)
    .reduce((o, k) => (o as Record<string, unknown>)[k.replaceAll("~1", "/").replaceAll("~0", "~")], doc);
}

interface BoundAcceptedRow {
  case: string;
  pairing: string;
  payment: string;
  accepted: PaymentRequirements;
  expect: string;
}
/** The vector files that hold no x402 pairing's vectors: the stellar entry point's decoders and reads. */
const NO_PAIRING = ["x402-exact-stellar.json"];
const X402_FILES = rowsOf(
  FILES,
  "the x402 vector files",
  {
    keep: ["the x402 pairings' vector files", (f) => f.startsWith("x402-") && !NO_PAIRING.includes(f)],
    leave: ["buyer.json, and the x402 files that hold no x402 pairing's vectors", (f) => f === "buyer.json" || NO_PAIRING.includes(f)],
  },
);
const ROWS = rowsOf(
  X402_FILES.flatMap((f) => {
    const v = vector(f) as { boundAccepted: { rows: BoundAcceptedRow[] } };
    return rowsOf(v.boundAccepted.rows, `${f} boundAccepted.rows`).map((row, i) => ({ file: f, i, row, payment: at(v, row.payment) as PaymentPayload }));
  }),
  "every x402 vector file's boundAccepted rows",
);

describe("the x402 vector files' boundAccepted rows", () => {
  it("every x402 pairing has a row", () => {
    expect([...new Set(ROWS.map((r) => r.row.pairing))].sort()).toEqual(X402.map((b) => b.id).sort());
  });

  it.each(ROWS.map((r) => [`${r.file} boundAccepted.rows[${r.i}]: ${r.row.case}`, r] as const))("%s", async (_, { row, payment }) => {
    const pairing = X402.find((b) => b.id === row.pairing)!;
    const doc: PaymentRequired = { x402Version: 2, resource: { url: "https://pairing.invalid/" }, accepts: [row.accepted] };
    expect(takes(pairing.id, await pairing.bound(payment))).toBe(true);
    expect(await pairing.bound({ ...payment, accepted: row.accepted })).toEqual({ refused: true, code: row.expect });
    expect(pairing.read(docOf(row.accepted))).toEqual({ refused: true, code: "x402/no-payable-option" });
    expect(pairing.advertise(doc, H, LINK, row.accepted)).toEqual({ refused: true, code: row.expect });
  });
});

// The auth-capture EVM scheme (specs/schemes/auth-capture/scheme_auth_capture_evm.md at x402-foundation/x402
// e95b06661e, "Payment identity"): absent `receiverAuthorizer` and `policy` read as the zero address; with both zero the
// payload's `salt` is the client's random 32 bytes and it carries no `saltNonce`; with either non-zero the payload adds
// `saltNonce` and `salt` is its commitment to both. A payment made for a binding option, presented under that option
// with no receiver authorizer, is one `read` offers; `bound` and `reference` refuse it rather than give its salt, which
// is not the H the payer signed.
describe("auth-capture: a bound payment under its option with the receiver authorizer removed", () => {
  it.each([
    ["x402-auth-capture-eip155-eip3009.json", "x402/auth-capture/eip155/eip3009"],
    ["x402-auth-capture-eip155-permit2.json", "x402/auth-capture/eip155/permit2"],
  ])("%s unboundSaltNonce", async (file, id) => {
    const v = vector(file) as { unboundSaltNonce: { payment: string; accepted: PaymentRequirements; expect: string } };
    const row = v.unboundSaltNonce;
    const payment = at(v, row.payment) as PaymentPayload;
    const pairing = X402.find((b) => b.id === id)!;
    expect(typeof (await pairing.bound(payment))).toBe("string");
    expect(isRefusal(pairing.read(docOf(row.accepted)))).toBe(false);
    expect(await pairing.bound({ ...payment, accepted: row.accepted })).toEqual({ refused: true, code: row.expect });
    expect(await referenceOf(pairing, { ...payment, accepted: row.accepted }, row.accepted)).toEqual({ refused: true, code: row.expect });
  });
});

// x402 v2's PaymentPayload carries `accepted`, the PaymentRequirements object the payer chose
// (specs/x402-specification-v2.md at x402-foundation/x402 e95b06661e), and docs/reference/refusals.md gives
// `x402/payload-malformed` for a presented payment whose `accepted` is not an object. Each pairing is given a vector
// payment its `bound` takes (`takes`), with `accepted` replaced by each value that is not an object, or removed.
const NOT_AN_OBJECT: [string, unknown][] = [
  ["null", null],
  ["a string", "exact"],
  ["a number", 2],
  ["an array", []],
  ["removed", undefined],
];

describe("a presented payment whose accepted is not an object", () => {
  it.each(X402.map((b) => [b.id, b] as const))("%s: bound and reference refuse it with x402/payload-malformed", async (_, pairing) => {
    let payment: PaymentPayload | undefined;
    for (const [, p] of PAYMENTS) {
      if (takes(pairing.id, await pairing.bound(p))) {
        payment = p;
        break;
      }
    }
    expect(payment).toBeDefined();
    for (const [what, accepted] of NOT_AN_OBJECT) {
      const presented: Record<string, unknown> = { ...payment! };
      if (accepted === undefined) delete presented["accepted"];
      else presented["accepted"] = accepted;
      expect([what, await pairing.bound(presented)]).toEqual([what, { refused: true, code: "x402/payload-malformed" }]);
      if (pairing.reference !== undefined) {
        expect([what, await referenceOf(pairing, presented, payment!.accepted)]).toEqual([what, { refused: true, code: "x402/payload-malformed" }]);
      }
    }
  });
});
