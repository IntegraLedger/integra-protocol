// The XRPL module against lcp's vectors for x402/exact/xrpl: @x402/xrpl 2.31.0's class, unchanged, for a payment signed
// with one key, and the own path for a multisigned payer, each against a local rippled JSON-RPC server, through the
// settler's HTTP surface and, for the paths' own checks, the module itself. Every expected answer is the vector's (a
// hash, a code, the payer's instrument) or the ledger's rule the case names.
import { readFileSync } from "node:fs";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { decode, ECDSA, encode, hashes, multisign, Wallet } from "xrpl";
import { afterEach, describe, expect, it } from "vitest";
import { serveSettler } from "../src/core.js";
import type { Module, Registration, X402Payment } from "../src/module.js";
import { listed } from "../src/modules/index.js";
import { ExactXrplScheme } from "@x402/xrpl/exact/facilitator";
import { isMultisigned, starter, xrplRegistration } from "../src/modules/xrpl/index.js";
import { CREDENTIAL, serving, type Serving } from "./routes.js";
import { stub, type Stub } from "./support.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-xrpl.json", import.meta.url), "utf8"));
const NETWORK = "xrpl:1" as const;
const PAYER = V.fixed.payer as string;
/** The multisigned rows' signers, from Ed25519 entropy 03x16, 04x16 and 05x16, as the vector file names them. */
const SIGNERS = ["rPPdduC9MRTrXZP1J7MQyEKKEYiFigWZ6Q", "rfPaNmieF15VqV752Q8qAc6ugtkKhWsA2R", "rH9ESAdrFfDAZtCZGa7JiwNJfKnC6CmGFQ"];
const PRESENTED = V.buyer.rows[1].input.presented;

/** The signers' wallets, from the same entropy. */
const WALLETS = [3, 4, 5].map((b) => Wallet.fromEntropy(new Uint8Array(16).fill(b), { algorithm: ECDSA.ed25519 }));

let node: Stub | undefined;
let settler: Serving | undefined;
/** Accounts the node holds no `account_info` for: `actNotFound`, as rippled answers for an address never funded. */
let unfunded: ReadonlySet<string> = new Set();
/** Members an account's `account_data` carries beyond Sequence 7 and Flags 0: a regular key, the master key disabled. */
let accountData: ReadonlyMap<string, Record<string, unknown>> = new Map();
afterEach(async () => {
  await settler?.close();
  await node?.close();
  settler = node = undefined;
  unfunded = new Set();
  accountData = new Map();
});

/** A validated ledger below the payments' LastLedgerSequence, 1000; the payer's next Sequence is 7, the signed one. */
function answer(method: string, p: Record<string, unknown>, quorum: number): unknown {
  switch (method) {
    case "ledger":
      return { ledger_index: 990, validated: true, status: "success" };
    case "account_info":
      if (unfunded.has(p["account"] as string)) return { account: p["account"], error: "actNotFound", ledger_index: 990, validated: true, status: "error" };
      return { account_data: { Account: p["account"], Sequence: 7, Flags: 0, ...accountData.get(p["account"] as string) }, ledger_index: 990, validated: true, status: "success" };
    case "account_objects":
      return {
        account_objects: [
          {
            LedgerEntryType: "SignerList",
            SignerQuorum: quorum,
            SignerEntries: SIGNERS.map((a) => ({ SignerEntry: { Account: a, SignerWeight: 1 } })),
          },
        ],
        status: "success",
      };
    case "simulate": {
      // rippled refuses to simulate a signed transaction, answering `transactionSigned` (xrpl.org, the simulate method: "The
      // simulated transaction must be unsigned"); rippled 3.4.1 on the XRPL testnet answered so to a signed blob.
      const tx = p["tx_json"] ?? (typeof p["tx_blob"] === "string" ? decode(p["tx_blob"]) : undefined);
      if (typeof tx !== "object" || tx === null || "TxnSignature" in tx || "Signers" in tx) return { error: "transactionSigned", status: "error" };
      return { engine_result: "tesSUCCESS", status: "success" };
    }
    case "submit":
      return { engine_result: "tesSUCCESS", tx_json: { hash: hashes.hashSignedTx(p["tx_blob"] as string) }, status: "success" };
    case "tx":
      // rippled names the transaction it answers by its hash.
      return { hash: p["transaction"], validated: true, meta: { TransactionResult: "tesSUCCESS" }, status: "success" };
    default:
      return { error: "unknownCmd", status: "error" };
  }
}

async function nodeOn(quorum: number): Promise<Stub> {
  return stub((_path, body) => {
    const { method, params } = body as { method: string; params: Record<string, unknown>[] };
    return { result: answer(method, params[0] ?? {}, quorum) };
  });
}

async function registrationOn(quorum = 2): Promise<Registration> {
  node = await nodeOn(quorum);
  return xrplRegistration({ network: NETWORK, node: node.url, waitMs: 5_000 });
}

/** The settler with the module on the vector's network, through its core, over a fresh database. */
async function serve(quorum = 2): Promise<Serving> {
  node = await nodeOn(quorum);
  const xrpl = [{ network: NETWORK, node: node.url, waitMs: 5_000 }];
  const LIST = [listed("xrpl", async () => ({ starter }))] as const;
  settler = await serving((port, url) =>
    serveSettler({ listen: `127.0.0.1:${port}`, store: { url }, settleWaitMs: 5_000, credential: CREDENTIAL, operatorLog: () => {}, xrpl }, LIST),
  );
  return settler;
}

const body = (p: X402Payment) => ({ x402Version: 2, paymentPayload: p.payload, paymentRequirements: p.requirements });
const submitted = () =>
  node!.calls.filter((c) => (c.body as { method: string }).method === "submit").map((c) => (c.body as { params: { tx_blob: string }[] }).params[0]!.tx_blob);

const methods = () => node!.calls.map((c) => (c.body as { method: string }).method);

function payment(blob: string, accepted: PaymentRequirements = PRESENTED.accepted): X402Payment {
  const payload: PaymentPayload = { x402Version: 2, accepted, payload: { signedTxBlob: blob } };
  return { payload, requirements: accepted };
}

/** The module the wrapper hands a payment to: the first own module that claims it, else the registration's. */
function routed(r: Registration, p: X402Payment): Module {
  const own = r.own.find((h) =>
    h.claim.by === "option" ? h.claim.claims(p.requirements) : h.claim.claims(p.payload, p.requirements),
  );
  return own?.module ?? r.module;
}

describe("the XRPL module through the settler's HTTP surface", () => {
  it("states the pairing it submits, no key, no signer, and that it takes no zero", async () => {
    const s = await serve();
    const kinds = ((await s.supported()) as { kinds: { scheme: string }[] }).kinds;
    expect(kinds.find((k) => k.scheme === "exact")).toMatchObject({
      x402Version: 2,
      network: NETWORK,
      extra: { key: "none", acceptsZero: [], pairings: ["x402/exact/xrpl"] },
    });
  });

  it("verifies V2's payment and settles it under V2's transaction hash, submitting V2's blob once", async () => {
    const s = await serve();
    const p = payment(V.V2.blob, V.V2.accepted);
    expect(await s.verify(body(p))).toEqual({ isValid: true, payer: PAYER });
    expect(await s.settle(body(p))).toMatchObject({ success: true, transaction: V.V2.expectReference.transaction, network: NETWORK, payer: PAYER });
    expect(submitted()).toEqual([V.V2.blob]);
  });

  it("settles one of two quorum copies of one payment, and answers the other by that row: one submission", async () => {
    const [three, two] = V.multisigned.rows as { case: string; blob: string; hash: string }[];
    expect(three!.hash).not.toBe(two!.hash);
    const s = await serve(2);
    expect(await s.settle(body(payment(three!.blob, V.V2.accepted)))).toEqual({ success: true, transaction: three!.hash, network: NETWORK, payer: PAYER });
    expect(await s.settle(body(payment(two!.blob, V.V2.accepted)))).toEqual({
      success: false,
      errorReason: "invalid_transaction_state",
      transaction: three!.hash,
      network: NETWORK,
    });
    expect(await s.verify(body(payment(two!.blob, V.V2.accepted)))).toMatchObject({ isValid: false, invalidReason: "invalid_transaction_state" });
    expect(submitted()).toEqual([three!.blob]);
  });
});

describe("a payment signed with one key, through the published class", () => {
  it("refuses each refusal vector of the pairing with lcp's code before the class, reading no node", async () => {
    const r = await registrationOn();
    const rows = V.boundAccepted.rows.map((x: { case: string; accepted: PaymentRequirements; expect: string }) => ({
      case: x.case,
      p: { payload: { ...PRESENTED, accepted: x.accepted }, requirements: x.accepted } as X402Payment,
      code: x.expect,
    }));
    rows.push({ case: "V3: the InvoiceID is H itself, not its digest", p: payment(V.V3.blob, V.V2.accepted), code: "xrpl/carrier-mismatch" });
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      const verify = await r.module.facilitator.verify(row.p.payload, row.p.requirements);
      expect([row.case, verify.isValid]).toEqual([row.case, false]);
      if (row.case.startsWith("V3")) {
        expect(verify).toMatchObject({ invalidReason: "invalid_payload" });
        continue;
      }
      const reason = row.code.startsWith("x402/option") ? "invalid_payment_requirements" : "invalid_payload";
      expect([row.case, verify]).toEqual([row.case, { isValid: false, invalidReason: reason, invalidMessage: row.code }]);
    }
    expect(node!.calls).toEqual([]);
  });

  it("refuses a payment carrying Memos, and one naming a Delegate, before anything is read or moves", async () => {
    const r = await registrationOn();
    const memo = payment(V.plant.blob, V.V2.accepted);
    expect(await r.module.facilitator.verify(memo.payload, memo.requirements)).toEqual({
      isValid: false,
      invalidReason: "invalid_exact_xrpl_payload_memos_not_allowed",
    });
    const delegated = encode({ ...decode(V.V2.blob), Delegate: SIGNERS[0]! } as never);
    const d = payment(delegated, V.V2.accepted);
    expect(await r.module.facilitator.settle(d.payload, d.requirements)).toMatchObject({
      success: false,
      errorReason: "invalid_exact_xrpl_payload_delegate_not_allowed",
      transaction: "",
    });
    expect(await r.module.record.instrument(d)).toEqual({ refused: "invalid_exact_xrpl_payload_delegate_not_allowed" });
    expect(node!.calls).toEqual([]);
  });
});

describe("a multisigned payment, through the own path", () => {
  const [three, two] = V.multisigned.rows as { case: string; blob: string; hash: string; expect: string }[];

  it("claims both quorum copies by their Signers, and leaves a payment signed with one key to the class", async () => {
    const r = await registrationOn();
    const [a, b] = [payment(three!.blob, V.V2.accepted), payment(two!.blob, V.V2.accepted)];
    expect([isMultisigned(a.payload), isMultisigned(b.payload), isMultisigned(payment(V.V2.blob).payload)]).toEqual([true, true, false]);
    expect([routed(r, a), routed(r, b), routed(r, payment(V.V2.blob))]).toEqual([r.own[0]!.module, r.own[0]!.module, r.module]);
  });

  it("verifies each copy whose signers' weights reach the quorum, and settles one under its own hash", async () => {
    const r = await registrationOn(2);
    for (const row of [three!, two!]) {
      const p = payment(row.blob, V.V2.accepted);
      expect([row.case, await routed(r, p).facilitator.verify(p.payload, p.requirements)]).toEqual([row.case, { isValid: true, payer: PAYER }]);
    }
    const p = payment(two!.blob, V.V2.accepted);
    expect(await routed(r, p).facilitator.settle(p.payload, p.requirements)).toEqual({
      success: true,
      transaction: two!.hash,
      network: NETWORK,
      payer: PAYER,
    });
  });

  it("refuses a copy whose signers' weights fall short of the quorum, and a signature over other bytes, submitting nothing", async () => {
    const r = await registrationOn(3);
    const p = payment(two!.blob, V.V2.accepted);
    expect(await routed(r, p).facilitator.verify(p.payload, p.requirements)).toEqual({
      isValid: false,
      invalidReason: "invalid_exact_xrpl_payload_signer_not_authorized",
    });
    const tx = decode(three!.blob) as { Signers: { Signer: { TxnSignature: string } }[] };
    const sig = tx.Signers[0]!.Signer.TxnSignature;
    tx.Signers[0]!.Signer.TxnSignature = (sig.slice(0, -2) + (sig.endsWith("00") ? "01" : "00")).toUpperCase();
    const forged = payment(encode(tx as never), V.V2.accepted);
    expect(await routed(r, forged).facilitator.settle(forged.payload, forged.requirements)).toMatchObject({
      success: false,
      errorReason: "invalid_exact_xrpl_payload_signature",
    });
    expect(methods()).not.toContain("submit");
  });
});

/** V2's Payment with `change` applied, multisigned by `signers`, each signing as the account `as` names, else its own. */
function multisigned(change: Record<string, unknown>, signers = WALLETS.slice(0, 2), as: (string | undefined)[] = []): string {
  const { TxnSignature, SigningPubKey, ...tx } = decode(V.V2.blob) as Record<string, unknown>;
  void TxnSignature;
  void SigningPubKey;
  const unsigned: Record<string, unknown> = { ...tx, Fee: "48", SigningPubKey: "", ...change };
  for (const [k, v] of Object.entries(unsigned)) if (v === undefined) delete unsigned[k];
  return multisign(signers.map((w, i) => w.sign(unsigned as never, as[i] ?? true).tx_blob));
}

describe("a multisigned payment in an issued currency carries SendMax as the class requires it", () => {
  const ISSUER = SIGNERS[2]!;
  const USD = (value: string, issuer = ISSUER) => ({ currency: "USD", issuer, value });
  const accepted = { ...V.V2.accepted, asset: "USD", amount: "10", extra: { ...V.V2.accepted.extra, issuer: ISSUER } } as PaymentRequirements;

  it("verifies a SendMax of the Amount, and one above it (a transfer fee), and settles one", async () => {
    const r = await registrationOn(2);
    for (const sendMax of ["10", "10.05"]) {
      const p = payment(multisigned({ Amount: USD("10"), SendMax: USD(sendMax) }), accepted);
      expect([sendMax, await routed(r, p).facilitator.verify(p.payload, p.requirements)]).toEqual([sendMax, { isValid: true, payer: PAYER }]);
    }
    const p = payment(multisigned({ Amount: USD("10"), SendMax: USD("10") }), accepted);
    expect(await routed(r, p).facilitator.settle(p.payload, p.requirements)).toMatchObject({ success: true, payer: PAYER });
  });

  it("refuses with the class's reasons: no SendMax, one below the Amount, of another issuer, Paths, DeliverMin; and any SendMax on XRP", async () => {
    const r = await registrationOn(2);
    const rows: [string, Record<string, unknown>, PaymentRequirements, string][] = [
      ["no SendMax", { Amount: USD("10") }, accepted, "invalid_exact_xrpl_payload_sendmax_required"],
      ["SendMax below", { Amount: USD("10"), SendMax: USD("9.99") }, accepted, "invalid_exact_xrpl_payload_sendmax_too_low"],
      ["another issuer", { Amount: USD("10"), SendMax: USD("10", SIGNERS[1]!) }, accepted, "invalid_exact_xrpl_payload_sendmax_iou_mismatch"],
      [
        "Paths",
        { Amount: USD("10"), SendMax: USD("10"), Paths: [[{ currency: "USD", issuer: SIGNERS[1]! }]] },
        accepted,
        "invalid_exact_xrpl_payload_paths_not_allowed",
      ],
      ["DeliverMin", { Amount: USD("10"), SendMax: USD("10"), DeliverMin: USD("10"), Flags: 0x00020000 }, accepted, "invalid_exact_xrpl_payload_delivermin_not_allowed"],
      ["partial payment", { Amount: USD("10"), SendMax: USD("10"), Flags: 0x00020000 }, accepted, "invalid_exact_xrpl_payload_partial_payment_not_allowed"],
      ["XRP with SendMax", { SendMax: "1000000" }, V.V2.accepted, "invalid_exact_xrpl_payload_sendmax_not_allowed"],
    ];
    for (const [name, change, req, reason] of rows) {
      const p = payment(multisigned(change), req);
      expect([name, await routed(r, p).facilitator.verify(p.payload, p.requirements)]).toEqual([name, { isValid: false, invalidReason: reason }]);
    }
    expect(methods()).not.toContain("submit");
  });
});

describe("a multisigned payment whose signers hold no account", () => {
  it("verifies a quorum whose signers hold no account, each signing with the key its address derives from", async () => {
    const [, two] = V.multisigned.rows as { blob: string }[];
    unfunded = new Set(SIGNERS);
    const r = await registrationOn(2);
    const p = payment(two!.blob, V.V2.accepted);
    expect(await routed(r, p).facilitator.verify(p.payload, p.requirements)).toEqual({ isValid: true, payer: PAYER });
  });

  it("refuses a signer that holds no account and signs with a key its address does not derive from, submitting nothing", async () => {
    // The first wallet signs as the third signer: its key derives the first signer's address, and the third holds no account.
    unfunded = new Set([SIGNERS[2]!]);
    const r = await registrationOn(2);
    const p = payment(multisigned({}, [WALLETS[0]!, WALLETS[1]!], [SIGNERS[2]!]), V.V2.accepted);
    expect(await routed(r, p).facilitator.settle(p.payload, p.requirements)).toMatchObject({
      success: false,
      errorReason: "invalid_exact_xrpl_payload_signer_not_authorized",
    });
    expect(methods()).not.toContain("submit");
  });

  it("refuses a funded signer whose key is not its regular key, and one whose master key is disabled, submitting nothing", async () => {
    const [, two] = V.multisigned.rows as { blob: string }[];
    // The first wallet signs as the third signer, a funded account whose regular key is the second signer's address.
    accountData = new Map([[SIGNERS[2]!, { RegularKey: SIGNERS[1]! }]]);
    const r = await registrationOn(2);
    const wrongKey = payment(multisigned({}, [WALLETS[0]!, WALLETS[1]!], [SIGNERS[2]!]), V.V2.accepted);
    expect(await routed(r, wrongKey).facilitator.verify(wrongKey.payload, wrongKey.requirements)).toEqual({
      isValid: false,
      invalidReason: "invalid_exact_xrpl_payload_signer_not_authorized",
    });
    // lsfDisableMaster on the first signer, which signs the vector's copy with its master key.
    accountData = new Map([[SIGNERS[0]!, { Flags: 0x00100000 }]]);
    const disabled = payment(two!.blob, V.V2.accepted);
    expect(await routed(r, disabled).facilitator.settle(disabled.payload, disabled.requirements)).toMatchObject({
      success: false,
      errorReason: "invalid_exact_xrpl_payload_signer_not_authorized",
    });
    expect(methods()).not.toContain("submit");
  });
});

// The destination tag, as x402's resource server asks for it (`extra.destinationTag`) and its client signs it
// (`DestinationTag`). The expected reason of each case is the published class's own: its `verifyPaymentTransactionStructure`
// makes the tag check before it refuses a multisigned payment, so it states the tag reason for these very bytes, and
// answers `invalid_exact_xrpl_payload_multisig_not_supported` where the tag holds.
describe("a multisigned payment is held to the destination tag the requirements name, as the class holds one signed with one key", () => {
  const tagged = (tag: unknown) => ({ ...V.V2.accepted, extra: { ...V.V2.accepted.extra, destinationTag: tag } }) as PaymentRequirements;
  const cls = new ExactXrplScheme({});
  const classReason = (blob: string, req: PaymentRequirements) =>
    (cls as unknown as { verifyPaymentTransactionStructure(t: unknown, r: unknown): string | undefined }).verifyPaymentTransactionStructure(decode(blob), req);

  it("refuses, over HTTP, a payment with no tag and one with another tag, with the class's reason, submitting nothing", async () => {
    const s = await serve(2);
    const rows: [string, Record<string, unknown>, PaymentRequirements][] = [
      ["no DestinationTag", {}, tagged(7)],
      ["another DestinationTag", { DestinationTag: 8 }, tagged(7)],
      ["a malformed tag in the requirements", { DestinationTag: 7 }, tagged(-1)],
    ];
    for (const [name, change, req] of rows) {
      const blob = multisigned(change);
      const reason = classReason(blob, req);
      expect([name, reason]).not.toEqual([name, "invalid_exact_xrpl_payload_multisig_not_supported"]);
      expect([name, await s.verify(body(payment(blob, req)))]).toEqual([name, { isValid: false, invalidReason: reason }]);
      expect([name, await s.settle(body(payment(blob, req)))]).toMatchObject([name, { success: false, errorReason: reason }]);
    }
    expect(submitted()).toEqual([]);
  });

  it("twin: verifies and settles the payment carrying the tag the requirements name, and one carrying a tag where they name none", async () => {
    const s = await serve(2);
    for (const [change, req] of [
      [{ DestinationTag: 7 }, tagged(7)],
      [{ DestinationTag: 9 }, V.V2.accepted],
    ] as [Record<string, unknown>, PaymentRequirements][]) {
      const blob = multisigned(change);
      expect(classReason(blob, req)).toBe("invalid_exact_xrpl_payload_multisig_not_supported");
      expect(await s.verify(body(payment(blob, req)))).toEqual({ isValid: true, payer: PAYER });
    }
    const blob = multisigned({ DestinationTag: 7 });
    expect(await s.settle(body(payment(blob, tagged(7))))).toMatchObject({ success: true, transaction: hashes.hashSignedTx(blob), payer: PAYER });
    expect(submitted()).toEqual([blob]);
  });
});

// LastLedgerSequence, as x402's client signs it: past the validated ledger, and no further past it than the ledgers the
// requirements' `maxTimeoutSeconds` spans. The expected reason of each case is the published class's own: its
// `verifyLedgerExpiry`, given these very bytes, these requirements and the validated ledger the node answers, states
// the reason for a payment signed with one key, and nothing where the payment is within the bound.
describe("a multisigned payment is held to the LastLedgerSequence bound the class holds one signed with one key to", () => {
  const cls = new ExactXrplScheme({});
  const classReason = (blob: string, req: PaymentRequirements, ledger: number) =>
    (cls as unknown as { verifyLedgerExpiry(t: unknown, r: unknown, l: number): string | undefined }).verifyLedgerExpiry(decode(blob), req, ledger);
  /** The validated ledger index the node answers, read from its answer. */
  const validated = (answer("ledger", {}, 2) as { ledger_index: number }).ledger_index;
  const timeout = (s: number) => ({ ...V.V2.accepted, maxTimeoutSeconds: s }) as PaymentRequirements;

  it("refuses, over HTTP, a LastLedgerSequence past the bound and one the validated ledger has reached, with the class's reason, submitting nothing", async () => {
    const s = await serve(2);
    const rows: [string, number, PaymentRequirements][] = [
      ["one ledger past the bound at the vector's 60 seconds", validated + 15, V.V2.accepted],
      ["the vector's LastLedgerSequence, 1000, at a 5-second timeout", 1000, timeout(5)],
      ["the validated ledger itself", validated, V.V2.accepted],
    ];
    const reasons: string[] = [];
    for (const [name, last, req] of rows) {
      const blob = multisigned({ LastLedgerSequence: last });
      const reason = classReason(blob, req, validated);
      expect([name, reason]).not.toEqual([name, undefined]);
      reasons.push(reason!);
      expect([name, await s.verify(body(payment(blob, req)))]).toEqual([name, { isValid: false, invalidReason: reason }]);
      expect([name, await s.settle(body(payment(blob, req)))]).toMatchObject([name, { success: false, errorReason: reason }]);
    }
    expect(reasons).toEqual([
      "invalid_exact_xrpl_payload_lastledgersequence_too_large",
      "invalid_exact_xrpl_payload_lastledgersequence_too_large",
      "invalid_exact_xrpl_payload_expired",
    ]);
    expect(submitted()).toEqual([]);
  });

  it("twin: verifies a LastLedgerSequence at the bound and one a ledger past the validated ledger, and settles the one at the bound", async () => {
    const s = await serve(2);
    for (const last of [validated + 14, validated + 1]) {
      const blob = multisigned({ LastLedgerSequence: last });
      expect([last, classReason(blob, V.V2.accepted, validated)]).toEqual([last, undefined]);
      expect([last, await s.verify(body(payment(blob, V.V2.accepted)))]).toEqual([last, { isValid: true, payer: PAYER }]);
    }
    const blob = multisigned({ LastLedgerSequence: validated + 14 });
    expect(await s.settle(body(payment(blob, V.V2.accepted)))).toMatchObject({ success: true, transaction: hashes.hashSignedTx(blob), payer: PAYER });
    expect(submitted()).toEqual([blob]);
  });
});
