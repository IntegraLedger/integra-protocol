// The presented `accepted` against the option the seller's server hands its verifier, on objects recorded from the
// stock software (fixtures/svm-stock-server-renewed-hint.json, fixtures/svm-stock-server-renewed-slot.json,
// fixtures/xrpl-ticket-declared.json; each file says how it was recorded). Each scheme has a fixed list of `extra`
// members that may differ; every other member is compared.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactSvm } from "../src/x402-exact-solana.js";
import { uptoSvm } from "../src/x402-upto-solana.js";
import { batchSvm } from "../src/x402-batch-settlement.js";
import { exactXrpl } from "../src/x402-exact-xrpl.js";
import type { PaymentRequirements } from "../src/x402.js";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const SVM = fixture("svm-stock-server-renewed-hint.json");
const SLOT = fixture("svm-stock-server-renewed-slot.json");
const XRPL = fixture("xrpl-ticket-declared.json");
const refused = (code: string) => expect.objectContaining({ code });
const isRef = (r: unknown) => typeof r === "object" && r !== null && !("code" in r);
type Req = PaymentRequirements & { extra: Record<string, unknown> };
const withExtra = (o: Req, extra: Record<string, unknown>): Req => ({ ...o, extra: { ...o.extra, ...extra } }) as Req;

describe("x402/exact/solana: the requirement the stock server rebuilds for the paid request", () => {
  const { issued, paid, atVerify } = SVM.exact as { issued: Req; paid: { accepted: Req }; atVerify: Req };

  it("the recorded pair differs in recentBlockhash and lastValidBlockHeight, and in nothing else", () => {
    const { recentBlockhash: a1, lastValidBlockHeight: a2, ...a } = paid.accepted.extra;
    const { recentBlockhash: b1, lastValidBlockHeight: b2, ...b } = atVerify.extra;
    expect(a1).not.toEqual(b1);
    expect(a2).not.toEqual(b2);
    expect(a).toEqual(b);
    expect({ ...paid.accepted, extra: undefined }).toEqual({ ...atVerify, extra: undefined });
  });

  it("is the payment's option: reference reads the payment, payee the option's payTo", async () => {
    const ref = await exactSvm.reference(paid, atVerify);
    expect(isRef(ref), JSON.stringify(ref)).toBe(true);
    expect(ref).toMatchObject({ payee: atVerify.payTo });
  });

  it("twin: the requirement as issued for the 402 is the payment's option too", async () => {
    expect(isRef(await exactSvm.reference(paid, issued))).toBe(true);
  });

  it("either hint absent from the rebuilt requirement still reads", async () => {
    const { recentBlockhash: _a, lastValidBlockHeight: _b, ...extra } = atVerify.extra;
    expect(isRef(await exactSvm.reference(paid, { ...atVerify, extra }))).toBe(true);
  });

  it.each([
    ["payTo", (o: Req) => ({ ...o, payTo: o.extra["feePayer"] as string })],
    ["amount", (o: Req) => ({ ...o, amount: "999" })],
    ["asset", (o: Req) => ({ ...o, asset: o.extra["feePayer"] as string })],
    ["maxTimeoutSeconds", (o: Req) => ({ ...o, maxTimeoutSeconds: o.maxTimeoutSeconds + 1 })],
    ["extra.feePayer", (o: Req) => withExtra(o, { feePayer: o.payTo })],
    ["extra.memo", (o: Req) => withExtra(o, { memo: "another" })],
    ["a member the option lacks", (o: Req) => withExtra(o, { note: "x" })],
    ["extra.recentSlot, dynamic for upto and batch settlement, not in exact's list", (o: Req) => withExtra(o, { recentSlot: "1" })],
  ])("refusing twin: a rebuilt requirement that also differs in %s is x402/accepted-not-option", async (_n, change) => {
    expect(await exactSvm.reference(paid, change(atVerify))).toEqual(refused("x402/accepted-not-option"));
  });
});

// Each Solana channel scheme against its own stock list: `upto` the three its server declares, batch settlement the two
// its constants name. A member on another scheme's list, or on none, is compared.
describe.each([
  {
    pairing: "x402/upto/solana",
    read: uptoSvm,
    recorded: SLOT.upto,
    dynamic: ["recentBlockhash", "lastValidBlockHeight", "recentSlot"],
    notDynamicHere: [] as [string, Record<string, unknown>][],
  },
  {
    pairing: "x402/batch-settlement/solana",
    read: batchSvm,
    recorded: SLOT.batch,
    dynamic: ["recentBlockhash", "recentSlot"],
    // Dynamic for exact and upto, not in batch settlement's list.
    notDynamicHere: [["extra.lastValidBlockHeight", { lastValidBlockHeight: "300" }]] as [string, Record<string, unknown>][],
  },
])("$pairing: the requirement the stock server rebuilds for the paid request", ({ read, recorded, dynamic, notDynamicHere }) => {
  const { issued, paid, atVerify } = recorded as { issued: Req; paid: { accepted: Req }; atVerify: Req };
  const without = (extra: Record<string, unknown>) => Object.fromEntries(Object.entries(extra).filter(([k]) => !dynamic.includes(k)));

  it("the recorded pair differs in recentBlockhash and recentSlot, and in no member outside the stock list", () => {
    expect(paid.accepted.extra["recentBlockhash"]).not.toEqual(atVerify.extra["recentBlockhash"]);
    expect(paid.accepted.extra["recentSlot"]).not.toEqual(atVerify.extra["recentSlot"]);
    expect(without(paid.accepted.extra)).toEqual(without(atVerify.extra));
    expect({ ...paid.accepted, extra: undefined }).toEqual({ ...atVerify, extra: undefined });
  });

  it("is the payment's option: reference reads the payment, payee the option's payTo", async () => {
    const ref = await read.reference(paid, atVerify);
    expect(isRef(ref), JSON.stringify(ref)).toBe(true);
    expect(ref).toMatchObject({ payee: atVerify.payTo });
  });

  it("twin: the requirement as issued for the 402 is the payment's option too", async () => {
    expect(isRef(await read.reference(paid, issued))).toBe(true);
  });

  it("each listed member absent from the rebuilt requirement still reads", async () => {
    expect(isRef(await read.reference(paid, { ...atVerify, extra: without(atVerify.extra) } as Req))).toBe(true);
  });

  const changes: [string, (o: Req) => Req][] = [
    ["payTo", (o: Req) => ({ ...o, payTo: o.extra["feePayer"] as string })],
    ["amount", (o: Req) => ({ ...o, amount: "999" })],
    ["asset", (o: Req) => ({ ...o, asset: o.extra["feePayer"] as string })],
    ["maxTimeoutSeconds", (o: Req) => ({ ...o, maxTimeoutSeconds: o.maxTimeoutSeconds + 1 })],
    ["extra.memo, which carries H", (o: Req) => withExtra(o, { memo: "lcp:sha256:0x" + "0".repeat(64) })],
    ["extra.feePayer", (o: Req) => withExtra(o, { feePayer: o.payTo })],
    ["extra.receiverAuthorizer", (o: Req) => withExtra(o, { receiverAuthorizer: o.payTo })],
    ["extra.withdrawDelay", (o: Req) => withExtra(o, { withdrawDelay: (o.extra["withdrawDelay"] as number) + 1 })],
    ["a member the option lacks", (o: Req) => withExtra(o, { note: "x" })],
    ...notDynamicHere.map(([n, extra]): [string, (o: Req) => Req] => [n, (o: Req) => withExtra(o, extra)]),
  ];
  it.each(changes)("refusing twin: a rebuilt requirement that also differs in %s is x402/accepted-not-option", async (_n, change) => {
    expect(await read.reference(paid, change(atVerify))).toEqual(refused("x402/accepted-not-option"));
  });
});

describe("x402/exact/xrpl: a payment by ticket that declares its method where the option names none", () => {
  const { requirement, paid } = XRPL as { requirement: Req; paid: { accepted: Req } };

  it("the recorded accepted differs from the requirement only by extra.assetTransferMethod ticketSequence", () => {
    const { assetTransferMethod, ...rest } = paid.accepted.extra;
    expect(assetTransferMethod).toBe("ticketSequence");
    expect({ ...paid.accepted, extra: rest }).toEqual(requirement);
  });

  it("is the payment's option: reference reads the payment", async () => {
    const ref = await exactXrpl.reference(paid, requirement);
    expect(isRef(ref), JSON.stringify(ref)).toBe(true);
    expect(ref).toMatchObject({ payee: requirement.payTo });
  });

  it("twin: the option that names ticketSequence itself reads the same payment", async () => {
    expect(isRef(await exactXrpl.reference(paid, withExtra(requirement, { assetTransferMethod: "ticketSequence" })))).toBe(true);
  });

  it.each([
    ["the option names sequence", withExtra(requirement as Req, { assetTransferMethod: "sequence" })],
    ["another amount", { ...requirement, amount: "999999" }],
    ["another payTo", { ...requirement, payTo: "rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe" }],
  ])("refusing twin: %s is x402/accepted-not-option", async (_n, option) => {
    expect(await exactXrpl.reference(paid, option as Req)).toEqual(refused("x402/accepted-not-option"));
  });

  it.each([
    ["declares sequence", { assetTransferMethod: "sequence" }, "x402/accepted-not-option"],
    ["adds another member", { note: "x" }, "x402/accepted-not-option"],
    ["declares a method the scheme does not name", { assetTransferMethod: "x" }, "x402/option-not-this-pairing"],
  ])("refusing twin: an accepted that %s is refused with its own code", async (_n, extra, code) => {
    const accepted = { ...paid.accepted, extra: { ...requirement.extra, ...extra } };
    expect(await exactXrpl.reference({ ...paid, accepted }, requirement)).toEqual(refused(code));
  });
});
