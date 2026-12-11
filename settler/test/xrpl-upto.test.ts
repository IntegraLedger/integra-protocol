// x402/upto/xrpl through the settler's HTTP surface, against lcp's vectors (x402-upto-xrpl.json): the payer's channel,
// made by the vector's create, and its claim, which the module checks against the channel at the validated ledger; and
// the PaymentChannelClaim the resource server signs at settlement, made and signed by xrpl.js with the key the vector's
// `other` entropy derives, which the stub's ledger names as payTo's regular key. The rippled stub answers every call as
// the ledger the vector's create makes would: the channel's fields are the create's, its balance 0. A submitted claim
// lands as `landing` says: validated, its metadata deleting the channel with the `Balance` the claim carries (`delivers`)
// or with the balance unchanged, as rippled closes a channel expired by the landing ledger (`expired`); or not yet
// validated (`pending`). The option states the vector's agreement, the validated ledger 950 and its hash, and the stub
// answers lcp's read of the channel as rippled does with binary answers: the entry's last modifier, the create, in
// ledger `CREATED` (`created`), and ledger 950 under the agreement's hash.
import { readFileSync } from "node:fs";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { decode, ECDSA, encode, encodeForSigningClaim, hashes, Wallet } from "xrpl";
import { afterEach, describe, expect, it } from "vitest";
import { serveSettler } from "../src/core.js";
import { listed } from "../src/modules/index.js";
import { starter } from "../src/modules/xrpl/index.js";
import { CREDENTIAL, serving, type Serving } from "./routes.js";
import { stub, type Stub } from "./support.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-upto-xrpl.json", import.meta.url), "utf8"));
const NETWORK = V.fixed.O.network as "xrpl:1";
/** The agreement the payment follows, as the option states it: the validated ledger 950, by its hash (the vector's). */
const AGREED = V.status.agreement as { position: { number: string; hash: string } };
/** `requirements` stating the agreement `AGREED` as the one its payment follows. */
const stating = (requirements: PaymentRequirements): PaymentRequirements =>
  ({ ...requirements, extra: { ...requirements.extra, legalContextAgreement: AGREED } }) as PaymentRequirements;
const O: PaymentRequirements = stating(V.fixed.O);
/** The settle-time requirements, stating the same agreement. */
const O_SETTLE: PaymentRequirements = stating(V.fixed.OSettle);
const P: PaymentPayload = { ...V.fixed.P, accepted: O };
const CREATE = V.create.txJson;
/** The ledger the payer's create is in: after the agreement's, below the validated one. */
const CREATED = 980;
/** The create's metadata, as rippled serializes it: the PayChannel it made. */
const CREATE_META = encode({
  TransactionIndex: 0,
  TransactionResult: "tesSUCCESS",
  AffectedNodes: [{ CreatedNode: { LedgerEntryType: "PayChannel", LedgerIndex: V.create.channel, NewFields: { Account: CREATE.Account, Destination: CREATE.Destination, Amount: CREATE.Amount } } }],
} as never);
/** The validated ledger: one minute after the option's validAfter, in seconds since the Ripple epoch. */
const CLOSE_TIME = O.extra["validAfter"] as number - 946_684_800 + 60;
const VALIDATED = 990;

/** The resource server's key: the vector's `other` entropy, under XRPL's Ed25519 derivation, payTo's regular key here. */
const SERVER = Wallet.fromEntropy(Buffer.alloc(16, 3), { algorithm: ECDSA.ed25519 });
/** A key payTo does not answer to: the vector's `elsewhere` entropy. */
const STRANGER = Wallet.fromEntropy(Buffer.alloc(16, 4), { algorithm: ECDSA.ed25519 });

let landing: "delivers" | "expired" | "pending" | "no-channel-node" = "delivers";
/** The ledger the stub shows the payer's create in. */
let created = CREATED;
const submitted = new Map<string, string>();

/** The `tx` answer for a submitted blob, as `landing` lands it. */
function landed(hash: string): unknown {
  const blob = submitted.get(hash);
  if (blob === undefined) return { error: "txnNotFound", status: "error" };
  if (landing === "pending") return { hash, validated: false, status: "success" };
  const tx = decode(blob) as Record<string, unknown>;
  const after = landing === "delivers" && typeof tx["Balance"] === "string" ? tx["Balance"] : "0";
  const channel = { LedgerEntryType: "PayChannel", LedgerIndex: tx["Channel"] };
  const final = { Account: CREATE.Account, Destination: CREATE.Destination, Amount: CREATE.Amount, Balance: after };
  if (landing === "no-channel-node") {
    // The nodes rippled 3.1.3 lists for a claim that closes a channel, two DirectoryNode and two AccountRoot changes
    // beside the PayChannel's deletion, with the PayChannel node left out: an answer whose metadata does not show what
    // the claim did to the channel. Only that node is taken out; no claim landing with tesSUCCESS lacks it.
    const other = (type: string, i: number) => ({ ModifiedNode: { LedgerEntryType: type, LedgerIndex: `${type === "AccountRoot" ? "A" : "D"}${String(i).repeat(63)}`, FinalFields: {} } });
    const AffectedNodes = [other("DirectoryNode", 1), other("DirectoryNode", 2), other("AccountRoot", 3), other("AccountRoot", 4)];
    return { ...tx, hash, ledger_index: VALIDATED, validated: true, meta: { TransactionResult: "tesSUCCESS", AffectedNodes }, status: "success" };
  }
  // rippled's `tx` answer on API version 1, which the module's requests get: the transaction's fields at the top level,
  // with the index of the validated ledger that holds it.
  return {
    ...tx,
    hash,
    ledger_index: VALIDATED,
    validated: true,
    meta: {
      TransactionResult: "tesSUCCESS",
      AffectedNodes: [{ DeletedNode: { ...channel, FinalFields: final, ...(after === "0" ? {} : { PreviousFields: { Balance: "0" } }) } }],
    },
    status: "success",
  };
}

function answer(method: string, p: Record<string, unknown>): unknown {
  switch (method) {
    case "ledger_entry":
      return p["payment_channel"] === V.create.channel
        ? {
            node: {
              LedgerEntryType: "PayChannel",
              Account: CREATE.Account,
              Destination: CREATE.Destination,
              Amount: CREATE.Amount,
              Balance: "0",
              PublicKey: CREATE.PublicKey,
              SettleDelay: CREATE.SettleDelay,
              CancelAfter: CREATE.CancelAfter,
              PreviousTxnID: V.create.hash,
              PreviousTxnLgrSeq: created,
            },
            validated: true,
            status: "success",
          }
        : { error: "entryNotFound", status: "error" };
    case "ledger":
      // The agreement's ledger, by its index, as lcp reads it; else the validated ledger, as the class reads its close.
      if (p["ledger_index"] === Number(AGREED.position.number)) return { ledger_index: Number(AGREED.position.number), ledger_hash: AGREED.position.hash, validated: true, status: "success" };
      return { ledger_index: VALIDATED, ledger: { close_time: CLOSE_TIME }, validated: true, status: "success" };
    case "server_info":
      return { info: { complete_ledgers: `900-${VALIDATED}`, network_id: 1, validated_ledger: { seq: VALIDATED } }, status: "success" };
    case "account_info":
      return { account_data: { Account: p["account"], Flags: 0, RegularKey: SERVER.classicAddress, Sequence: 1 }, validated: true, status: "success" };
    case "submit": {
      const hash = hashes.hashSignedTx(p["tx_blob"] as string);
      submitted.set(hash, p["tx_blob"] as string);
      return { engine_result: "tesSUCCESS", tx_json: { hash }, status: "success" };
    }
    case "tx":
      // The payer's create, as rippled answers a binary lookup.
      if (p["transaction"] === V.create.hash) return { tx: V.create.blob, meta: CREATE_META, hash: V.create.hash, ledger_index: created, validated: true, status: "success" };
      return landed(p["transaction"] as string);
    default:
      return { error: "unknownCmd", status: "error" };
  }
}

let node: Stub | undefined;
let settler: Serving | undefined;
afterEach(async () => {
  await settler?.close();
  await node?.close();
  settler = node = undefined;
  landing = "delivers";
  created = CREATED;
  submitted.clear();
});

async function serve(): Promise<Serving> {
  node = await stub((_path, body) => {
    const { method, params } = body as { method: string; params: Record<string, unknown>[] };
    return { result: answer(method, params[0] ?? {}) };
  });
  const xrpl = [{ network: NETWORK, node: node.url, waitMs: 3_000 }];
  const LIST = [listed("xrpl", async () => ({ starter }))] as const;
  settler = await serving((port, url) =>
    serveSettler({ listen: `127.0.0.1:${port}`, store: { url }, settleWaitMs: 5_000, credential: CREDENTIAL, operatorLog: () => {}, xrpl }, LIST),
  );
  return settler;
}

const body = (payload: PaymentPayload, requirements: PaymentRequirements = O) => ({ x402Version: 2, paymentPayload: payload, paymentRequirements: requirements });
const methods = () => node!.calls.map((c) => (c.body as { method: string }).method);

/** The PaymentChannelClaim the resource server signs for the settle-time charge, closing the channel, by xrpl.js. */
function settlement(by: Wallet, charge: string): string {
  return by.sign({
    TransactionType: "PaymentChannelClaim",
    Account: O.payTo,
    Channel: P.payload["channelId"] as string,
    Balance: charge,
    Amount: P.payload["maxAmount"] as string,
    Signature: P.payload["signature"] as string,
    PublicKey: P.payload["publicKey"] as string,
    Flags: 0x00020000,
    Fee: "12",
    Sequence: 1,
    LastLedgerSequence: VALIDATED + 20,
  }).tx_blob;
}

describe("x402/upto/xrpl through the XRPL module", () => {
  it("states the upto kind: its pairing, no key, and that it takes no zero", async () => {
    const s = await serve();
    const kinds = ((await s.supported()) as { kinds: { scheme: string; extra: unknown }[] }).kinds;
    expect(kinds.find((k) => k.scheme === "upto")).toEqual({
      x402Version: 2,
      scheme: "upto",
      network: NETWORK,
      extra: { key: "none", acceptsZero: [], pairings: ["x402/upto/xrpl"] },
    });
  });

  it("verifies the vector's payment against the channel its create makes, its claim over lcp's claim bytes", async () => {
    expect(encodeForSigningClaim({ channel: V.claim.channel, amount: V.claim.drops } as never)).toBe(V.claim.expect);
    const s = await serve();
    expect(await s.verify(body(P))).toEqual({ isValid: true, payer: CREATE.Account });
    const forged = { ...P, payload: { ...P.payload, signature: (P.payload["signature"] as string).replace(/.$/, (c) => (c === "7" ? "8" : "7")) } };
    expect(await s.verify(body(forged))).toMatchObject({ isValid: false, invalidReason: "invalid_upto_xrpl_payload_signature" });
  });

  it("refuses lcp's refusal vectors for the payment and its option before any node call", async () => {
    const s = await serve();
    const changed = (path: string, row: { value?: unknown; remove?: unknown }): PaymentPayload => {
      const copy = JSON.parse(JSON.stringify(P));
      const keys = path.split("/").slice(1);
      const last = keys.pop()!;
      const at = keys.reduce((o, k) => o[k], copy);
      if (row.remove !== undefined) delete at[last];
      else at[last] = row.value;
      return copy;
    };
    const rows = [
      ...V.bound.rows.map((r: { case: string; path: string; value?: unknown; remove?: unknown; expect: string }) => ({ case: r.case, payload: changed(r.path, r), code: r.expect })),
      ...V.boundAccepted.rows.map((r: { case: string; accepted: PaymentRequirements; expect: string }) => ({ case: r.case, payload: { ...P, accepted: r.accepted }, code: r.expect })),
    ];
    expect(rows.length).toBeGreaterThan(1);
    const reasonOf = (code: string) =>
      code === "x402/not-v2" ? "invalid_x402_version" : code.startsWith("x402/option") || code === "xrpl/currency-not-xrp" ? "invalid_payment_requirements" : "invalid_payload";
    for (const r of rows) {
      expect([r.case, await s.verify(body(r.payload))]).toEqual([r.case, { isValid: false, invalidReason: reasonOf(r.code) }]);
    }
    expect(node!.calls).toEqual([]);
  });

  it("settles the server's claim for the actual charge once, under its hash, and answers a repeat by that row", async () => {
    const s = await serve();
    const settleTerms = O_SETTLE;
    const blob = settlement(SERVER, settleTerms.amount);
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: blob } };
    const hash = hashes.hashSignedTx(blob);
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: true, transaction: hash, network: NETWORK, payer: CREATE.Account, amount: settleTerms.amount });
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  });

  // The pairing is at coverage `none`: the claim that delivered the charge shows the money moved, and lcp's read of the
  // channel's create, against the agreement the option states, decides whether the sale is settled.
  it("gives the claim's success where the option states no agreement, and keeps the row live: a repeat is pending naming the claim, never a refusal, lcp's read showing the create agreement-unshown", async () => {
    const s = await serve();
    // The vector's own option, which states no agreement.
    const option = V.fixed.O as PaymentRequirements;
    const settleTerms = V.fixed.OSettle as PaymentRequirements;
    expect(option.extra["legalContextAgreement"]).toBeUndefined();
    const blob = settlement(SERVER, settleTerms.amount);
    const paid = { ...V.fixed.P, accepted: option, payload: { ...P.payload, settlementTransaction: blob } } as PaymentPayload;
    const hash = hashes.hashSignedTx(blob);
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: true, transaction: hash, network: NETWORK, payer: CREATE.Account, amount: settleTerms.amount });
    // Not final: lcp's read shows the payer's create, and no agreement before it.
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: false, errorReason: "settlement_pending", transaction: hash, network: NETWORK });
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  });

  it.each([
    ["940, below the agreement's 950: lcp's read names no transaction", 940],
    ["950, the agreement's own ledger, every transaction of which is at or before it: lcp's read names the create", 950],
  ])("gives no success for a claim on a channel created at ledger %s; failed, before-position, and the answer names the claim", async (_name, at) => {
    const s = await serve();
    // The create, the channel's last modifier.
    created = at;
    const settleTerms = O_SETTLE;
    const blob = settlement(SERVER, settleTerms.amount);
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: blob } };
    const hash = hashes.hashSignedTx(blob);
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
    // Final: a repeat is answered from the record.
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
  });

  it("refuses at /verify a payment carrying the settlement transaction, which the resource server adds at /settle alone", async () => {
    const s = await serve();
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: settlement(SERVER, O.amount) } };
    expect(await s.verify(body(paid))).toEqual({
      isValid: false,
      invalidReason: "invalid_upto_xrpl_payload_unexpected_settlement_transaction",
      payer: CREATE.Account,
    });
  });

  it("settles a charge of zero as the scheme's bare close, which carries no claim", async () => {
    const s = await serve();
    const zero = { ...(O_SETTLE), amount: "0" };
    const close = SERVER.sign({
      TransactionType: "PaymentChannelClaim",
      Account: O.payTo,
      Channel: P.payload["channelId"] as string,
      Flags: 0x00020000,
      Fee: "12",
      Sequence: 1,
      LastLedgerSequence: VALIDATED + 20,
    }).tx_blob;
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: close } };
    expect(await s.settle(body(paid, zero))).toEqual({ success: true, transaction: hashes.hashSignedTx(close), network: NETWORK, payer: CREATE.Account, amount: "0" });
  });

  it("answers a claim that closed an expired channel delivering nothing as failed, at the settle and at a repeat", async () => {
    const s = await serve();
    landing = "expired";
    const settleTerms = O_SETTLE;
    const blob = settlement(SERVER, settleTerms.amount);
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: blob } };
    const hash = hashes.hashSignedTx(blob);
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({
      success: false,
      errorReason: "transaction_failed",
      transaction: hash,
      network: NETWORK,
      payer: CREATE.Account,
    });
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  });

  it("answers a repeat after a lost answer by the claim's delivery: failed where it delivered nothing", async () => {
    const s = await serve();
    landing = "pending";
    const settleTerms = O_SETTLE;
    const blob = settlement(SERVER, settleTerms.amount);
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: blob } };
    const hash = hashes.hashSignedTx(blob);
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: hash });
    landing = "expired";
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  }, 15_000);

  it("answers a repeat after a lost answer by the claim's delivery: settled where it delivered the charge (twin)", async () => {
    const s = await serve();
    landing = "pending";
    const settleTerms = O_SETTLE;
    const blob = settlement(SERVER, settleTerms.amount);
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: blob } };
    const hash = hashes.hashSignedTx(blob);
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: hash });
    landing = "delivers";
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({ success: true, transaction: hash, payer: CREATE.Account });
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  }, 15_000);

  it("answers a claim whose metadata shows no node of the channel as pending, never final: a repeat reads it again", async () => {
    const s = await serve();
    landing = "no-channel-node";
    const settleTerms = O_SETTLE;
    const blob = settlement(SERVER, settleTerms.amount);
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: blob } };
    const hash = hashes.hashSignedTx(blob);
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: hash, network: NETWORK });
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: hash, network: NETWORK });
    // The same claim's metadata read whole on a later repeat: the delivery it shows decides.
    landing = "delivers";
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({ success: true, transaction: hash, payer: CREATE.Account });
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  }, 15_000);

  it("answers a repeat after a lost answer whose metadata shows no node of the channel as pending, then by what it shows", async () => {
    const s = await serve();
    landing = "pending";
    const settleTerms = O_SETTLE;
    const blob = settlement(SERVER, settleTerms.amount);
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: blob } };
    const hash = hashes.hashSignedTx(blob);
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: hash });
    landing = "no-channel-node";
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: hash, network: NETWORK });
    // Twin: the metadata, once it shows the channel closed delivering nothing, is the final failure it was before.
    landing = "expired";
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  }, 15_000);

  it("judges a repeat after a lost answer by the charge of the claim the record holds, not by the next body's", async () => {
    const s = await serve();
    landing = "pending";
    const settleTerms = O_SETTLE;
    const blob = settlement(SERVER, settleTerms.amount);
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: blob } };
    const hash = hashes.hashSignedTx(blob);
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: hash });
    landing = "delivers";
    // Another body under the same channel: a claim for one drop more, which the server signs but the settler never sends.
    const more = { ...settleTerms, amount: String(BigInt(settleTerms.amount) + 1n) };
    expect(BigInt(more.amount)).toBeLessThanOrEqual(BigInt(P.payload["maxAmount"] as string));
    const other = { ...P, payload: { ...P.payload, settlementTransaction: settlement(SERVER, more.amount) } };
    expect(await s.settle(body(other, more))).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
    // The claim the record holds delivered its own charge: the payment that sent it is answered success, and only once.
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: true, transaction: hash, network: NETWORK, payer: CREATE.Account });
    expect(await s.settle(body(paid, settleTerms))).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  }, 15_000);

  it("refuses a /settle carrying no settlement transaction with the scheme's code, below the maximum as at it", async () => {
    const s = await serve();
    const below = O_SETTLE;
    expect(BigInt(below.amount)).toBeLessThan(BigInt(P.payload["maxAmount"] as string));
    for (const r of [below, O]) {
      expect(await s.settle(body(P, r))).toMatchObject({ success: false, errorReason: "invalid_upto_xrpl_missing_settlement_transaction" });
    }
    expect(methods()).not.toContain("submit");
    // The /verify of the same payment against requirements below its maximum is still held to the requirements as given.
    expect(await s.verify(body(P, below))).toMatchObject({ isValid: false, invalidReason: "invalid_payload" });
    // And a /verify whose accepted is the requirements but whose maxAmount is not their amount keeps the scheme's code.
    const asked = { ...O, amount: "1" };
    expect(await s.verify(body({ ...P, accepted: asked }, asked))).toMatchObject({ isValid: false, invalidReason: "invalid_upto_xrpl_payload_amount_mismatch" });
  });

  /** The bare close the resource server signs for a charge of zero, which carries no claim, by xrpl.js. */
  const bareClose = () =>
    SERVER.sign({
      TransactionType: "PaymentChannelClaim",
      Account: O.payTo,
      Channel: P.payload["channelId"] as string,
      Flags: 0x00020000,
      Fee: "12",
      Sequence: 1,
      LastLedgerSequence: VALIDATED + 20,
    }).tx_blob;

  it.each<[string, unknown]>([["\"\"", ""], ["\" 0\"", " 0"], ["\"0x0\"", "0x0"], ["\"00\"", "00"], ["\"+0\"", "+0"], ["the number 0", 0], ["the array [\"0\"]", ["0"]], ["the array [0]", [0]]])(
    "refuses a settle-time amount of %s, which is no canonical number of drops, submitting nothing",
    async (_label, amount) => {
    const s = await serve();
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: bareClose() } };
    const asked = { ...(O_SETTLE), amount } as unknown as PaymentRequirements;
    expect(await s.settle(body(paid, asked))).toMatchObject({ success: false, errorReason: "invalid_payment_requirements", errorMessage: "x402/option-malformed", transaction: "" });
    expect(methods()).not.toContain("submit");
    },
  );

  it("answers a repeat presenting an amount that is no canonical number of drops, after a bare close whose metadata shows no node of the channel, as pending: the row stays open to the claim's own body", async () => {
    const s = await serve();
    landing = "pending";
    const close = bareClose();
    const hash = hashes.hashSignedTx(close);
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: close } };
    const zero = { ...(O_SETTLE), amount: "0" };
    expect(await s.settle(body(paid, zero))).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: hash });
    landing = "no-channel-node";
    // The presented amount is the only charge the read could judge such a claim by, and it is no number of drops: the
    // read cannot tell what was delivered, which is no verdict.
    const amounts: unknown[] = ["", "00", " 0", 0];
    const answers: unknown[] = [];
    for (const amount of amounts) answers.push(await s.settle(body(paid, { ...zero, amount } as unknown as PaymentRequirements)));
    // The body that claimed the channel, presented again, is answered by the close it sent: a charge of zero asks nothing.
    answers.push(await s.settle(body(paid, zero)));
    expect(answers).toEqual([
      ...amounts.map(() => ({ success: false, errorReason: "settlement_pending", transaction: hash, network: NETWORK })),
      { success: true, transaction: hash, network: NETWORK, payer: CREATE.Account },
    ]);
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  }, 15_000);

  it("twin: the same repeats after a bare close whose metadata shows the channel's node are judged by that node", async () => {
    const s = await serve();
    landing = "pending";
    const close = bareClose();
    const hash = hashes.hashSignedTx(close);
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: close } };
    const zero = { ...(O_SETTLE), amount: "0" };
    expect(await s.settle(body(paid, zero))).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: hash });
    landing = "delivers";
    // The node shows what the close found: the malformed body is another body than the claim's, never its success.
    expect(await s.settle(body(paid, { ...zero, amount: "" }))).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: hash, network: NETWORK });
    expect(await s.settle(body(paid, zero))).toEqual({ success: true, transaction: hash, network: NETWORK, payer: CREATE.Account });
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  }, 15_000);

  it("submits the same bare close under the canonical amount \"0\" (twin)", async () => {
    const s = await serve();
    const close = bareClose();
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: close } };
    const asked = { ...(O_SETTLE), amount: "0" };
    expect(await s.settle(body(paid, asked))).toEqual({ success: true, transaction: hashes.hashSignedTx(close), network: NETWORK, payer: CREATE.Account, amount: "0" });
    expect(methods().filter((m) => m === "submit")).toHaveLength(1);
  });

  it("refuses a claim signed by a key payTo does not answer to, submitting nothing", async () => {
    const s = await serve();
    const settleTerms = O_SETTLE;
    const paid = { ...P, payload: { ...P.payload, settlementTransaction: settlement(STRANGER, settleTerms.amount) } };
    expect(await s.settle(body(paid, settleTerms))).toMatchObject({ success: false, errorReason: "invalid_upto_xrpl_settlement_signer_not_authorized" });
    expect(methods()).not.toContain("submit");
  });
});
