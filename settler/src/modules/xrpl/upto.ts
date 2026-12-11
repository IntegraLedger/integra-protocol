/**
 * The XRPL module's own facilitator for `x402/upto/xrpl` on one network, x402's `upto` scheme on the XRP Ledger, which
 * no published class implements. The payer opens a payment channel to `payTo` and signs one claim off the ledger over
 * the channel and the maximum; `/verify` reads the channel at the validated ledger and makes the scheme's checks of it
 * and of that claim, and refuses a payload carrying `settlementTransaction`. At `/settle` the resource server adds
 * `settlementTransaction`, a `PaymentChannelClaim` its `payTo` key signed for the actual charge with `tfClose`; the
 * module's checks before it submits (`phaseOf` the context: `settle`) and its settle check it against the payment and
 * the channel, and the settle submits it unchanged and waits for it in a validated ledger. A validated `tesSUCCESS` is a
 * success only where the claim's metadata shows the channel's `Balance` at or above the charge: rippled closes a channel
 * that has expired by the ledger the claim lands in without delivering, and still answers `tesSUCCESS`. The module holds
 * no key and pays no fee (`extra.key` `none`).
 *
 * The record names the payment by its channel, which one claim closes: one row per channel, as the scheme's
 * duplicate-settlement rule keys it. Nothing the payer signs carries H, and lcp reads the channel's create, the
 * payer's act, not the claim, placed against the agreement the option states (`extra.legalContextAgreement`; the
 * pairing is at coverage `none`). So the module's read is of both: the claim the record holds, the transaction the
 * settle submitted, by its hash, for what it delivered; and lcp's read, for whether the payment is settled. A claim
 * that delivered the charge is `settled` only where lcp's read settles the channel's create after the agreement; the
 * class's success is given at once and made final by that read (`RecordNeeds.successAtHead`).
 */
import { isRefusal, type Refusal } from "@integraledger/lcp";
import type { PaymentRequirements as LcpOption } from "@integraledger/lcp/x402";
import { uptoXrpl } from "@integraledger/lcp/x402-upto-xrpl";
import type { XrplNetwork, XrplStatus } from "@integraledger/lcp/xrpl";
import type { Network, PaymentPayload, PaymentRequirements, SchemeNetworkFacilitator, SettleResponse, VerifyResponse } from "@x402/core/types";
import { decode, deriveAddress, encodeForSigning, encodeForSigningClaim, hashes, verifyKeypairSignature, type Transaction } from "xrpl";
import { isObject } from "../../answers.js";
import { outcomeOf, phaseOf, type Instrumented, type Module, type Refused } from "../../module.js";
import { xrplReader, type ChannelBalances, type XrplNode } from "./node.js";

/** The scheme's landing margin, in seconds: two ledger closes at a pessimistic 10-second rate. */
const MARGIN_S = 20;
/** The offset xrpl.js's autofill gives `LastLedgerSequence`, which the settlement window admits. */
const AUTOFILL_LEDGERS = 20;
/** Unix seconds at the Ripple epoch, 2000-01-01T00:00:00Z. */
const RIPPLE_EPOCH = 946_684_800;
const TF_CLOSE = 0x00020000;
const TF_RENEW = 0x00010000;
/** The largest network id that carries no `NetworkID` field. */
const LEGACY_NETWORK_ID = 1024;
/**
 * The settle-time charge in canonical drops (the scheme's `amount`, a string): zero, or a positive decimal with no sign, space or
 * leading zero, below 10^17 as lcp holds an option's amount. `BigInt` reads `""`, `" 0"` and `"0x0"` as zero, so the
 * form is checked before the charge is read, and before anything is submitted.
 */
const CHARGE = /^(0|[1-9][0-9]{0,16})$/;

type Failure = { readonly reason: string; readonly code?: string };

/** The x402 reason for one of lcp's refusals: the version, the option, or else the payload. */
function reasonOf(r: Refusal): string {
  if (r.code === "x402/not-v2") return "invalid_x402_version";
  if (r.code.startsWith("x402/option") || r.code === "xrpl/currency-not-xrp") return "invalid_payment_requirements";
  return "invalid_payload";
}

/** The payload's members, as the scheme names them. */
interface Presented {
  readonly channelId: string;
  readonly maxAmount: string;
  readonly signature: string;
  readonly publicKey: string;
  readonly payer: string;
  readonly settlementTransaction?: string;
  /** lcp's reference of the payment, with the position at issue and the agreement its option states, and H. */
  readonly ref: Parameters<typeof uptoXrpl.status>[0];
}

/**
 * The requirements the payment's `accepted` must equal: at `/verify` the requirements as given; at `/settle`
 * (`settling`), or with a settlement transaction, the settle-time requirements with `payload.maxAmount` for `amount`, as
 * the scheme's re-verification makes them. A `/settle` that carries no settlement transaction is held to the same terms
 * as one that does, so that it reaches the scheme's `invalid_upto_xrpl_missing_settlement_transaction` at any charge.
 */
function termsOf(payload: PaymentPayload, r: PaymentRequirements, settling: boolean): PaymentRequirements {
  const relaxed = settling || typeof payload.payload["settlementTransaction"] === "string";
  const max = payload.payload["maxAmount"];
  return relaxed && typeof max === "string" ? { ...r, amount: max } : r;
}

/**
 * The checks that read neither the chain nor the clock: the network, then lcp's checks of the payment and its option,
 * against `termsOf` the phase.
 */
async function pure(network: XrplNetwork, payload: PaymentPayload, r: PaymentRequirements, settling: boolean): Promise<Presented | Failure> {
  if (r.network !== network || payload.accepted?.network !== network) return { reason: "invalid_network" };
  const ref = await uptoXrpl.reference(payload, termsOf(payload, r, settling) as LcpOption);
  if (isRefusal(ref)) return { reason: reasonOf(ref), code: ref.code };
  const p = payload.payload as Record<string, unknown>;
  for (const k of ["maxAmount", "signature", "publicKey"]) if (typeof p[k] !== "string") return { reason: "invalid_payload" };
  if (!/^[1-9][0-9]{0,16}$/.test(p["maxAmount"] as string)) return { reason: "invalid_payload" };
  const settlement = p["settlementTransaction"];
  if (settlement !== undefined && typeof settlement !== "string") return { reason: "invalid_payload" };
  return {
    channelId: ref.channel,
    maxAmount: p["maxAmount"] as string,
    signature: p["signature"] as string,
    publicKey: p["publicKey"] as string,
    payer: ref.payer,
    ...(typeof settlement === "string" ? { settlementTransaction: settlement } : {}),
    ref,
  };
}

const isPresented = (v: Presented | Failure): v is Presented => !("reason" in v);

/**
 * The pure checks as the record holds a payment, which carries no phase: the payment under either phase's terms, the
 * `/verify` terms first and their refusal where neither holds. The instrument is the channel, whatever the charge;
 * the facilitator's checks then hold the payment to its own phase's terms.
 */
async function held(network: XrplNetwork, payload: PaymentPayload, r: PaymentRequirements): Promise<Presented | Failure> {
  const strict = await pure(network, payload, r, false);
  if (isPresented(strict)) return strict;
  const relaxed = await pure(network, payload, r, true);
  return isPresented(relaxed) ? relaxed : strict;
}
const same = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && a.toUpperCase() === b.toUpperCase();
const int = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : undefined);

/**
 * The scheme's checks of the channel and the claim (its rules 2 to 7 at `/verify`; at `/settle`, rules 3 to 5 in full
 * against the maximum, and 6 and 7 as the settle-time table relaxes them). The channel and the ledger, or the refusal.
 */
async function channelChecks(
  node: XrplNode,
  p: Presented,
  r: PaymentRequirements,
  settling: boolean,
): Promise<{ channel: Record<string, unknown>; ledger: number } | Failure> {
  const channel = await node.payChannel(p.channelId);
  if (channel === null) return { reason: "invalid_upto_xrpl_payload_channel_not_found" };
  if (channel["Destination"] !== r.payTo || channel["Account"] !== p.payer) return { reason: "invalid_upto_xrpl_payload_recipient_mismatch" };
  const amount = BigInt(String(channel["Amount"] ?? "0"));
  const balance = BigInt(String(channel["Balance"] ?? "0"));
  if (!settling && p.maxAmount !== r.amount) return { reason: "invalid_upto_xrpl_payload_amount_mismatch" };
  if (BigInt(p.maxAmount) > amount) return { reason: "invalid_upto_xrpl_payload_amount_exceeds_channel" };
  if (!same(p.publicKey, channel["PublicKey"])) return { reason: "invalid_upto_xrpl_payload_public_key_mismatch" };
  // xrpl's declaration names a PaymentChannelClaim; it passes ripple-binary-codec's claim, the channel and the drops.
  const claim = encodeForSigningClaim({ channel: p.channelId, amount: p.maxAmount } as never);
  if (!verifyKeypairSignature(claim, p.signature, p.publicKey)) return { reason: "invalid_upto_xrpl_payload_signature" };
  const { index, closeTime } = await node.validatedClose();
  const cancelAfter = int(channel["CancelAfter"]);
  const expiration = int(channel["Expiration"]);
  const settleDelay = int(channel["SettleDelay"]) ?? 0;
  if (!settling) {
    if (balance !== 0n) return { reason: "invalid_upto_xrpl_payload_channel_claimed" };
    const headroom = r.maxTimeoutSeconds + MARGIN_S;
    const minDelay = int(r.extra?.["minSettleDelay"]) ?? 0;
    if (cancelAfter === undefined || cancelAfter < closeTime + headroom) return { reason: "invalid_upto_xrpl_payload_channel_expiring" };
    if (expiration !== undefined) return { reason: "invalid_upto_xrpl_payload_channel_expiring" };
    if (settleDelay < headroom || settleDelay < minDelay) return { reason: "invalid_upto_xrpl_payload_settle_delay_too_short" };
    const validAfter = int(r.extra?.["validAfter"]);
    if (validAfter !== undefined && closeTime < validAfter - RIPPLE_EPOCH) return { reason: "invalid_upto_xrpl_payload_not_yet_valid" };
  } else {
    // The scheme's settle-time headroom, against the validated ledger: an admission floor, not a landing guarantee (rule
    // 7). The ledger the claim lands in is not yet closed; what it did is read from the claim's metadata (`deliveredOf`).
    if (cancelAfter !== undefined && cancelAfter < closeTime + MARGIN_S) return { reason: "invalid_upto_xrpl_payload_channel_expiring" };
    if (expiration !== undefined && expiration < closeTime + MARGIN_S) return { reason: "invalid_upto_xrpl_payload_channel_expiring" };
  }
  return { channel, ledger: index };
}

/** The checks of the resource server's settlement transaction (the scheme's *Settlement Authorization*); the blob's hash-free form, or the refusal. */
async function settlementChecks(
  node: XrplNode,
  network: XrplNetwork,
  p: Presented,
  r: PaymentRequirements,
  channel: Record<string, unknown>,
  ledger: number,
): Promise<Failure | undefined> {
  const mismatch = { reason: "invalid_upto_xrpl_settlement_transaction_mismatch" };
  if (p.settlementTransaction === undefined) return { reason: "invalid_upto_xrpl_missing_settlement_transaction" };
  let tx: Record<string, unknown>;
  try {
    tx = decode(p.settlementTransaction);
  } catch {
    return mismatch;
  }
  if (tx["TransactionType"] !== "PaymentChannelClaim" || tx["Account"] !== r.payTo) return mismatch;
  if (tx["Delegate"] !== undefined || tx["Signers"] !== undefined) return mismatch;
  const key = tx["SigningPubKey"];
  const signature = tx["TxnSignature"];
  if (typeof key !== "string" || key === "" || typeof signature !== "string") return mismatch;
  if (!verifyKeypairSignature(encodeForSigning(tx as unknown as Transaction), signature, key)) return mismatch;
  const signer = deriveAddress(key);
  const auth = await node.authorization(r.payTo);
  if (!(signer === r.payTo ? !auth.isMasterKeyDisabled : signer === auth.regularKey)) {
    return { reason: "invalid_upto_xrpl_settlement_signer_not_authorized" };
  }
  if (!same(tx["Channel"], p.channelId)) return mismatch;
  const flags = Number(tx["Flags"] ?? 0) >>> 0;
  if ((flags & TF_CLOSE) === 0 || (flags & TF_RENEW) !== 0) return mismatch;
  const last = int(tx["LastLedgerSequence"]);
  if (last === undefined || last <= ledger || last > ledger + AUTOFILL_LEDGERS + r.maxTimeoutSeconds) return mismatch;
  const id = Number(network.slice("xrpl:".length));
  if (id <= LEGACY_NETWORK_ID ? tx["NetworkID"] !== undefined : tx["NetworkID"] !== id) return mismatch;
  if (BigInt(r.amount) > BigInt(p.maxAmount)) return { reason: "invalid_upto_xrpl_payload_settlement_exceeds_amount" };
  const delivered = BigInt(String(channel["Balance"] ?? "0"));
  const claims = ["Balance", "Amount", "Signature", "PublicKey"] as const;
  if (BigInt(r.amount) === 0n || delivered >= BigInt(r.amount)) {
    // A zero charge, or one the channel already delivered: a bare close, carrying no claim.
    if (claims.some((k) => tx[k] !== undefined)) return mismatch;
  } else if (
    tx["Balance"] !== r.amount ||
    tx["Amount"] !== p.maxAmount ||
    !same(tx["Signature"], p.signature) ||
    !same(tx["PublicKey"], p.publicKey)
  ) {
    return mismatch;
  }
  return undefined;
}

/**
 * What a claim in a validated ledger with `tesSUCCESS` delivered, by its metadata (`channels`), against the charge: the
 * channel's `Balance` after it at or above the charge, which a claim reaches by delivering its `Balance` less what the
 * channel already carried, and a bare close finds already reached; or the shortfall. A charge of zero asks nothing. A
 * claim applied to a channel that expired by the ledger it lands in, by `CancelAfter` or by the payer's requested close
 * (`Expiration`), closes the channel delivering nothing and still answers `tesSUCCESS`: the metadata, not the result
 * code nor the settle-time headroom check, is what the landing ledger did. Metadata that shows no node of the channel,
 * which a claim landing with `tesSUCCESS` always modifies or deletes, does not show what the claim did: that is
 * `unread`, never a shortfall, since an answer the module cannot read is no evidence that nothing was delivered. A
 * charge that is not canonical drops (`CHARGE`) is `unread` too: no delivery can be judged against it.
 */
function deliveredOf(
  channels: ChannelBalances | undefined,
  channelId: string,
  charge: string,
): { delivered: true } | { delivered: false; message: string } | { unread: string } {
  if (typeof charge !== "string" || !CHARGE.test(charge)) return { unread: `the charge ${JSON.stringify(charge)} is not a number of drops` };
  if (BigInt(charge) === 0n) return { delivered: true };
  const c = channels?.get(channelId.toUpperCase());
  if (c === undefined) return { unread: `the transaction's metadata shows no node of channel ${channelId}` };
  if (c.after >= BigInt(charge)) return { delivered: true };
  return { delivered: false, message: `the channel's Balance is ${c.after} drops after the claim (${c.after - c.before} delivered by it), below the charge of ${charge}` };
}

/**
 * The charge the claim the record holds was sent for, against which its delivery is judged, whoever presents the
 * payment next: the `Balance` the claim carries, which the settlement checks hold equal to the settle-time charge. A
 * bare close carries none: it is sent only for a charge of zero or one the channel had already delivered, which closing
 * takes nothing back from, so its charge is met by the `Balance` the channel carried before it. Where the metadata
 * shows no node of the channel, `charge`, the presented requirements' amount: such a claim reads as unread at any
 * charge above zero, and at one that is not canonical drops.
 */
function chargeOf(t: { channels?: ChannelBalances; balance?: string }, channelId: string, charge: string): string {
  if (t.balance !== undefined) return t.balance;
  const c = t.channels?.get(channelId.toUpperCase());
  return c === undefined ? charge : String(c.before);
}

function verifyFailure(f: Failure, payer?: string): VerifyResponse {
  return { isValid: false, invalidReason: f.reason, ...(f.code ? { invalidMessage: f.code } : {}), ...(payer ? { payer } : {}) };
}

/** The settler's own `upto` facilitator over the seller's server. */
function uptoFacilitator(network: XrplNetwork, node: XrplNode): SchemeNetworkFacilitator {
  /**
   * The scheme's checks at `/verify`, or at `/settle` (`settling`), where the settlement transaction is the server's and
   * the requirements' `amount` the charge, refused `invalid_payment_requirements` (`x402/option-malformed`) where it is
   * not a string of `CHARGE`'s canonical drops, before the node is read.
   */
  const checked = async (payload: PaymentPayload, r: PaymentRequirements, settling: boolean) => {
    const p = await pure(network, payload, r, settling);
    if (!isPresented(p)) return p;
    if (!settling && p.settlementTransaction !== undefined) {
      return { reason: "invalid_upto_xrpl_payload_unexpected_settlement_transaction", payer: p.payer };
    }
    if (settling && p.settlementTransaction === undefined) {
      return { reason: "invalid_upto_xrpl_missing_settlement_transaction", payer: p.payer };
    }
    if (settling && (typeof r.amount !== "string" || !CHARGE.test(r.amount))) return { reason: "invalid_payment_requirements", code: "x402/option-malformed", payer: p.payer };
    const c = await channelChecks(node, p, r, settling);
    if ("reason" in c) return { ...c, payer: p.payer };
    if (settling) {
      const s = await settlementChecks(node, network, p, r, c.channel, c.ledger);
      if (s !== undefined) return { ...s, payer: p.payer };
    }
    return p;
  };
  return {
    scheme: "upto",
    caipFamily: "xrpl:*",
    getExtra: () => undefined,
    getSigners: () => [],
    async verify(payload, r, context) {
      const p = await checked(payload, r, phaseOf(context) === "settle");
      return isPresented(p) ? { isValid: true, payer: p.payer } : verifyFailure(p, (p as { payer?: string }).payer);
    },
    async settle(payload, r): Promise<SettleResponse> {
      const n = r.network as Network;
      const p = await checked(payload, r, true);
      if (!isPresented(p)) {
        const payer = (p as { payer?: string }).payer;
        return { success: false, errorReason: p.reason, ...(p.code ? { errorMessage: p.code } : {}), transaction: "", network: n, ...(payer ? { payer } : {}) };
      }
      const sent = await node.submit(p.settlementTransaction!);
      if (sent.validated && sent.resultCode === "tesSUCCESS") {
        const d = deliveredOf(sent.channels, p.channelId, r.amount);
        if ("unread" in d) return { success: false, errorReason: "settlement_pending", errorMessage: d.unread, transaction: sent.hash, network: n, payer: p.payer };
        if (d.delivered) return { success: true, transaction: sent.hash, network: n, payer: p.payer, amount: r.amount };
        return { success: false, errorReason: "transaction_failed", errorMessage: d.message, transaction: sent.hash, network: n, payer: p.payer };
      }
      if (!sent.validated) return { success: false, errorReason: "settlement_pending", transaction: sent.hash, network: n, payer: p.payer };
      return { success: false, errorReason: `transaction_failed: ${sent.resultCode}`, transaction: sent.hash, network: n, payer: p.payer };
    },
  };
}

/**
 * The answer of the module's read for a claim that delivered the charge (`claim`, the transaction the record holds),
 * from lcp's read of the channel's create (`lcp`): `settled` where lcp settles the payment, after the agreement the
 * option states; `failed` where lcp fails it (a create at or before the agreement, a channel another account opened),
 * by lcp's reason and through lcp's head; otherwise lcp's `pending` or `unreadable`, a `pending` carrying lcp's search
 * position and range whole, so that the next read resumes lcp's search where it stood. Every answer that names a
 * transaction names the claim, the settler's own, which moved the money: never the create lcp's answer may name, the
 * payer's, which `/settle` would otherwise name. `mine` is whether this call presents that claim.
 */
function byLcp(lcp: XrplStatus, claim: string, mine: boolean): XrplStatus {
  if (lcp.state === "settled") return { state: "settled", transaction: claim, finality: "validated", presented: mine ? "yes" : "no", foreign: lcp.foreign };
  if (lcp.state === "pending" || lcp.state === "failed") return { ...lcp, transaction: claim };
  return lcp;
}

/**
 * The module of `x402/upto/xrpl` on the configured network, over the seller's server at `url` (`node`, the module's own
 * calls of it).
 */
export function uptoModule(network: XrplNetwork, node: XrplNode, url: string): Module {
  const n = network as Network;
  return {
    // The maximum a payment authorises is a positive number of drops (lcp's option filter); zero is not established.
    descriptor: { name: "xrpl", key: "none", pairings: [uptoXrpl.id], acceptsZero: [] },
    network: n,
    facilitator: uptoFacilitator(network, node),
    record: {
      // The class answers a success on a claim that delivered the charge, which shows the money moved; lcp's read settles
      // the payment only once it shows the channel's create after the agreement: the row is final by that read alone.
      successAtHead: true,
      async instrument(p): Promise<Instrumented | Refused> {
        const r = await held(network, p.payload, p.requirements);
        if (!isPresented(r)) return { refused: r.reason };
        return {
          pairing: uptoXrpl.id,
          // The channel, which one destination claim with tfClose closes: the scheme's settlement identity.
          instrument: { by: "single-use", network: n, signer: r.payer, value: r.channelId, scope: "PayChannel" },
          nonce: uptoXrpl.data.nonce,
          keep: { until: "settler" },
        };
      },
      async read(p, at) {
        // The claim the record holds is read by its hash; that lookup leaves no range a later call reads on, so a
        // `pending` answer of its own states `rangeLeft` false, a claim no validated ledger holds yet waiting for a later
        // ledger. A claim that delivered the charge is then read by lcp: the channel's create, the payer's act, against
        // the agreement the option states, resuming from the search position lcp's last answer gave (`byLcp`).
        if (at.transaction === undefined) return outcomeOf({ state: "pending", reason: "not-found", rangeLeft: false, foreign: [] });
        const t = await node.transaction(at.transaction);
        if (t === null || !t.validated) return outcomeOf({ state: "pending", reason: "not-found", rangeLeft: false, foreign: [] });
        if (t.resultCode === "tesSUCCESS") {
          const r = await held(network, p.payload, p.requirements);
          const d = isPresented(r) ? deliveredOf(t.channels, r.channelId, chargeOf(t, r.channelId, p.requirements.amount)) : undefined;
          // Metadata that shows no node of the channel is unreadable: an error is never an absence of delivery.
          if (d !== undefined && "unread" in d) return outcomeOf({ state: "unreadable", reason: "unparseable", foreign: [] });
          if (isPresented(r) && d !== undefined && "delivered" in d && d.delivered) {
            // This call presents the claim the record holds only where it carries the same one.
            const mine = r.settlementTransaction !== undefined && same(hashes.hashSignedTx(r.settlementTransaction), at.transaction);
            const search = at.search as Parameters<typeof uptoXrpl.status>[2]["search"];
            const lcp = await uptoXrpl.status(r.ref, xrplReader(network, url, at.deadline), { act: "payment", finality: "validated", ...(search === undefined ? {} : { search }) });
            return outcomeOf(byLcp(lcp, at.transaction, mine));
          }
          // A claim that closed the channel short of the charge: the channel is gone, and nothing can deliver it now. The
          // answer states as `through` the head the lookup reached, the validated ledger that holds the claim; an answer
          // that names none names no head, and a read that names none answers no `failed` (read-status rule 25).
          if (t.ledgerIndex === undefined) return outcomeOf({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
          return outcomeOf({ state: "failed", reason: "transaction-failed", transaction: at.transaction, through: t.ledgerIndex, foreign: [] });
        }
        // A claim that failed in a validated ledger consumed nothing: the channel stays open to another claim.
        return outcomeOf({ state: "pending", reason: "instrument-live", transaction: at.transaction, rangeLeft: false, foreign: [] });
      },
      // The settlement transaction's own validity, from the server's state: the validated ledger short of its
      // `LastLedgerSequence`, so that a later ledger can still include it, and its account's `Sequence` at the current
      // ledger not past the one it signed; `passed` otherwise, a claim whose failed result took its sequence number
      // among them, which can never be taken again as signed.
      async validity(p) {
        const r = await held(network, p.payload, p.requirements);
        if (!isPresented(r) || r.settlementTransaction === undefined) return "passed";
        const tx = decode(r.settlementTransaction) as unknown as Record<string, unknown>;
        const last = int(tx["LastLedgerSequence"]);
        const sequence = int(tx["Sequence"]);
        const account = tx["Account"];
        if (last === undefined || sequence === undefined || sequence === 0 || typeof account !== "string") return "passed";
        if ((await node.validatedLedger()) >= last) return "passed";
        return (await node.sequence(account)) <= sequence ? "open" : "passed";
      },
    },
    fees: { paysFee: () => false, payerBroadcast: () => false },
  };
}
