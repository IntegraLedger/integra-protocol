/**
 * The seller's rippled or Clio server, over its JSON-RPC interface: lcp's XRPL reader, and the node calls
 * `@x402/xrpl`'s facilitator class takes in its options, so the class reads and submits through the configured server
 * over HTTP. Each call is bounded by the settler's node bounds and by its deadline, a `performance.now()` time; an
 * answer whose status is `error` rejects, but for the errors that mean "not found", which the callers read.
 */
import type { XrplAmount, XrplLanded, XrplNetwork, XrplPage, XrplReader } from "@integraledger/lcp/xrpl";
import { decode, hashes } from "xrpl";
import { isObject } from "../../answers.js";
import { NodeError, postJson, sleep } from "../../http.js";

/** One call: its `result`, the server's error names kept (`error`) so a caller can read "not found". */
export async function xrplRpc(url: string, method: string, params: Record<string, unknown>, deadline: number): Promise<Record<string, unknown>> {
  const answer = await postJson(url, { method, params: [params] }, deadline - performance.now());
  if (!isObject(answer) || !isObject(answer["result"])) throw new NodeError("malformed", true, `${method}: no result`);
  return answer["result"];
}

function failedOf(method: string, r: Record<string, unknown>): never {
  throw new NodeError("malformed", true, `${method}: ${String(r["error"] ?? "an answer without its members")}`);
}

const int = (v: unknown): number | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined);

/**
 * The first of `names` that `t` holds as a string. rippled names a binary answer's members by API version and by method:
 * `tx` answers `tx` and `meta` on API version 1, `tx_blob` and `meta_blob` on version 2; `account_tx` answers `tx_blob`
 * and `meta` on version 1, `tx_blob` and `meta_blob` on version 2 (rippled 3.1.3; xrpld 3.3.0).
 */
const hexOf = (t: Record<string, unknown>, ...names: string[]): string | undefined =>
  names.map((n) => t[n]).find((v): v is string => typeof v === "string");

/** A Payment's flag that lets it deliver less than its `Amount` (`tfPartialPayment`). */
const PARTIAL_PAYMENT = 0x00020000;

/**
 * What a successful Payment delivered where its metadata names no amount: its `Amount`, unless it is a partial payment.
 * A binary answer's metadata never holds `delivered_amount`, which rippled adds to a JSON answer only, and holds
 * `DeliveredAmount` for a partial payment only; a Payment that is not partial delivers its `Amount` exactly or fails
 * (xrpl.org, "Partial Payments", "The delivered_amount Field"). A partial payment with no `DeliveredAmount` names none.
 */
function deliveredOf(blob: string, result: string): unknown {
  if (result !== "tesSUCCESS") return undefined;
  let tx: Record<string, unknown>;
  try {
    tx = decode(blob);
  } catch {
    // A transaction the codec cannot decode names nothing delivered here; lcp reads its blob as it reads any other.
    return undefined;
  }
  if (tx["TransactionType"] !== "Payment") return undefined;
  const flags = typeof tx["Flags"] === "number" ? tx["Flags"] : 0;
  return (flags & PARTIAL_PAYMENT) === 0 ? tx["Amount"] : undefined;
}

/** A landed transaction from its binary transaction and metadata, in any of the forms rippled answers. */
function landedOf(t: Record<string, unknown>, method: string): XrplLanded {
  const blob = hexOf(t, "tx_blob", "tx");
  const metaHex = hexOf(t, "meta_blob", "meta");
  if (blob === undefined || metaHex === undefined) return failedOf(method, t);
  const meta = decode(metaHex);
  const result = meta["TransactionResult"];
  if (typeof result !== "string") return failedOf(method, t);
  const created: string[] = [];
  const deleted: string[] = [];
  const modified: { id: string; previousTxn: string; previousLedger: number }[] = [];
  for (const n of Array.isArray(meta["AffectedNodes"]) ? meta["AffectedNodes"] : []) {
    if (!isObject(n)) continue;
    for (const [kind, out] of [["CreatedNode", created], ["DeletedNode", deleted]] as const) {
      const node = n[kind];
      if (isObject(node) && node["LedgerEntryType"] === "PayChannel" && typeof node["LedgerIndex"] === "string") out.push(node["LedgerIndex"]);
    }
    // A channel the transaction modified names, in its node, the transaction that modified it before this one.
    const node = n["ModifiedNode"];
    if (isObject(node) && node["LedgerEntryType"] === "PayChannel" && typeof node["LedgerIndex"] === "string") {
      const previousLedger = int(node["PreviousTxnLgrSeq"]);
      if (typeof node["PreviousTxnID"] === "string" && previousLedger !== undefined) {
        modified.push({ id: node["LedgerIndex"], previousTxn: node["PreviousTxnID"], previousLedger });
      }
    }
  }
  const delivered = meta["delivered_amount"] ?? meta["DeliveredAmount"] ?? deliveredOf(blob, result);
  const ledgerIndex = int(t["ledger_index"]);
  // The transaction's index in its ledger, which orders the transactions of one ledger (`TransactionIndex`).
  const index = int(meta["TransactionIndex"]);
  const parent = meta["ParentBatchID"];
  return {
    hash: typeof t["hash"] === "string" ? t["hash"] : hashes.hashSignedTx(blob),
    validated: t["validated"] === true,
    ...(ledgerIndex === undefined ? {} : { ledgerIndex }),
    ...(index === undefined ? {} : { index }),
    result,
    blob,
    ...(delivered === undefined ? {} : { delivered: delivered as XrplAmount }),
    ...(created.length ? { createdChannels: created } : {}),
    ...(deleted.length ? { deletedChannels: deleted } : {}),
    ...(modified.length ? { modifiedChannels: modified } : {}),
    ...(typeof parent === "string" ? { parent } : {}),
  };
}

/**
 * Whether a `tx` answer is for the transaction `hash` names: rippled names the transaction it answers by its `hash`, on
 * API versions 1 and 2. An answer for another transaction is out of form, and the call that took it fails.
 */
const isFor = (r: Record<string, unknown>, hash: string): boolean => typeof r["hash"] === "string" && r["hash"].toUpperCase() === hash.toUpperCase();

const ledgerOf = (r: Record<string, unknown>) => int(r["ledger_index"]) ?? int(r["ledger_current_index"]) ?? 0;

/** lcp's reader over the server at `url`, its calls ending by `deadline`. */
export function xrplReader(network: XrplNetwork, url: string, deadline: number): XrplReader {
  const call = (method: string, params: Record<string, unknown>) => xrplRpc(url, method, params, deadline);
  return {
    network,
    async server() {
      const r = await call("server_info", {});
      const info = isObject(r["info"]) ? r["info"] : failedOf("server_info", r);
      const validated = isObject(info["validated_ledger"]) ? int(info["validated_ledger"]["seq"]) : undefined;
      if (validated === undefined || typeof info["complete_ledgers"] !== "string") return failedOf("server_info", r);
      const id = int(info["network_id"]);
      // lcp's read takes `validated`: every search of `account_tx` ends there, since `account_tx` reads validated ledgers
      // only.
      return { validated, completeLedgers: info["complete_ledgers"], ...(id === undefined ? {} : { networkId: id }) };
    },
    async ledger(index) {
      const r = await call("ledger", { ledger_index: index });
      // A ledger the server does not hold is `lgrNotFound`, on rippled and on Clio; one it has not validated is none of
      // the ledgers lcp asks for.
      if (r["error"] === "lgrNotFound") return { notFound: true };
      const ledgerIndex = int(r["ledger_index"]);
      if (r["error"] !== undefined || ledgerIndex === undefined || typeof r["ledger_hash"] !== "string") return failedOf("ledger", r);
      return r["validated"] === true ? { ledgerIndex, hash: r["ledger_hash"] } : { notFound: true };
    },
    async tx(hash, range) {
      const r = await call("tx", { transaction: hash, binary: true, ...(range ? { min_ledger: range.min, max_ledger: range.max } : {}) });
      if (r["error"] === "txnNotFound") return { notFound: true, searchedAll: r["searched_all"] === true };
      if (r["error"] !== undefined) return failedOf("tx", r);
      // A transaction the server knows that no validated ledger holds, answered with no metadata: a submission rippled
      // refused and keeps in its cache (`tefPAST_SEQ`, `tefMAX_LEDGER`), or one no closed ledger holds yet. lcp's reader
      // contract reads it as not found, its search not whole.
      if (r["validated"] !== true && hexOf(r, "meta_blob", "meta") === undefined) return { notFound: true, searchedAll: false };
      // The hash the server names it by, or, where it names none, the one its blob gives: never the hash asked, which lcp's
      // read holds the answer to.
      return landedOf(r, "tx");
    },
    async accountTx(account, range, marker): Promise<XrplPage> {
      const r = await call("account_tx", {
        account,
        ledger_index_min: range.min,
        ledger_index_max: range.max,
        binary: true,
        forward: true,
        ...(marker === undefined ? {} : { marker }),
      });
      const min = int(r["ledger_index_min"]);
      const max = int(r["ledger_index_max"]);
      if (r["error"] !== undefined || !Array.isArray(r["transactions"]) || min === undefined || max === undefined) {
        return failedOf("account_tx", r);
      }
      const transactions = r["transactions"].map((t) => (isObject(t) ? landedOf(t, "account_tx") : failedOf("account_tx", r)));
      // rippled's and Clio's marker, `{ledger, seq}`, passed on as the server gave it: lcp holds it to that form.
      return { transactions, min, max, ...(r["marker"] === undefined ? {} : { marker: r["marker"] as { ledger: number; seq: number } }) };
    },
    async accountInfo(account, ledger) {
      const r = await call("account_info", { account, ledger_index: ledger });
      if (r["error"] === "actNotFound") return { notFound: true, ledgerIndex: ledgerOf(r) };
      const data = r["account_data"];
      const sequence = isObject(data) ? int(data["Sequence"]) : undefined;
      // rippled writes no `TicketCount` on an account that holds no ticket.
      const tickets = isObject(data) ? (data["TicketCount"] === undefined ? 0 : int(data["TicketCount"])) : undefined;
      if (sequence === undefined || tickets === undefined) return failedOf("account_info", r);
      return { sequence, tickets, ledgerIndex: ledgerOf(r) };
    },
    async ticket(account, ticketSequence, ledger) {
      const r = await call("ledger_entry", { ticket: { account, ticket_seq: ticketSequence }, ledger_index: ledger });
      if (r["error"] === "entryNotFound") return { present: false, ledgerIndex: ledgerOf(r) };
      if (r["error"] !== undefined || !isObject(r["node"])) return failedOf("ledger_entry", r);
      return { present: true, ledgerIndex: ledgerOf(r) };
    },
    async channel(id, ledger) {
      const r = await call("ledger_entry", { payment_channel: id, ledger_index: ledger });
      if (r["error"] === "entryNotFound") return { notFound: true, ledgerIndex: ledgerOf(r) };
      const n = r["node"];
      const previousLedger = isObject(n) ? int(n["PreviousTxnLgrSeq"]) : undefined;
      if (
        !isObject(n) ||
        typeof n["Account"] !== "string" ||
        typeof n["Destination"] !== "string" ||
        typeof n["Amount"] !== "string" ||
        typeof n["PreviousTxnID"] !== "string" ||
        previousLedger === undefined
      ) {
        return failedOf("ledger_entry", r);
      }
      return { account: n["Account"], destination: n["Destination"], amount: n["Amount"], previousTxn: n["PreviousTxnID"], previousLedger };
    },
  };
}

/** The index of the server's latest validated ledger, its call ending by `deadline`. */
export async function validatedLedger(url: string, deadline: number): Promise<number> {
  const r = await xrplRpc(url, "ledger", { ledger_index: "validated" }, deadline);
  return int(r["ledger_index"]) ?? failedOf("ledger", r);
}

/** The account's flag that disables its master key (`lsfDisableMaster`). */
const DISABLE_MASTER = 0x00100000;

/** An account's regular key and whether its master key is disabled, from its `account_data`. */
function authorizationOf(data: Record<string, unknown>): { regularKey?: string; isMasterKeyDisabled: boolean } {
  const flags = int(data["Flags"]) ?? 0;
  return {
    ...(typeof data["RegularKey"] === "string" ? { regularKey: data["RegularKey"] } : {}),
    isMasterKeyDisabled: (flags & DISABLE_MASTER) !== 0,
  };
}

/**
 * What a transaction's metadata shows of each payment channel it modified or deleted, by the channel's id in upper
 * case: its `Balance`, the drops the channel has delivered to its destination, before the transaction and after it. A
 * channel whose `Balance` the transaction left unchanged has no `PreviousFields.Balance`, and reads the same on both.
 */
export type ChannelBalances = ReadonlyMap<string, { readonly before: bigint; readonly after: bigint }>;

const DROPS = /^[0-9]{1,19}$/;

/** The channel balances of a JSON (not binary) transaction answer's `meta`, as `ChannelBalances` states them. */
export function channelBalancesOf(meta: Record<string, unknown>): ChannelBalances {
  const out = new Map<string, { before: bigint; after: bigint }>();
  for (const n of Array.isArray(meta["AffectedNodes"]) ? meta["AffectedNodes"] : []) {
    if (!isObject(n)) continue;
    const node = isObject(n["ModifiedNode"]) ? n["ModifiedNode"] : isObject(n["DeletedNode"]) ? n["DeletedNode"] : undefined;
    if (node === undefined || node["LedgerEntryType"] !== "PayChannel" || typeof node["LedgerIndex"] !== "string") continue;
    const final = isObject(node["FinalFields"]) ? node["FinalFields"]["Balance"] : undefined;
    const previous = isObject(node["PreviousFields"]) ? (node["PreviousFields"]["Balance"] ?? final) : final;
    if (typeof final !== "string" || typeof previous !== "string" || !DROPS.test(final) || !DROPS.test(previous)) continue;
    out.set(node["LedgerIndex"].toUpperCase(), { before: BigInt(previous), after: BigInt(final) });
  }
  return out;
}

/** What the class and the own module read of the payer's account and the ledger, and how they submit. */
export interface XrplNode {
  validatedLedger(): Promise<number>;
  sequence(account: string): Promise<number>;
  authorization(account: string): Promise<{ regularKey?: string; isMasterKeyDisabled: boolean }>;
  /**
   * A signer's account at the validated ledger as `authorization` reads it, or null where no such account exists: a
   * signer list's entries need not be funded accounts, and such a signer signs with the key its address derives from.
   */
  signerAuthorization(account: string): Promise<{ regularKey?: string; isMasterKeyDisabled: boolean } | null>;
  ticket(account: string, ticketSequence: number): Promise<boolean>;
  /** The account's signer list at the validated ledger: its quorum and each signer's weight, or none. */
  signerList(account: string): Promise<{ quorum: number; weights: ReadonlyMap<string, number> } | null>;
  simulate(blob: string): Promise<{ engineResult: string; engineResultMessage?: string }>;
  /**
   * Submits the signed blob and waits up to `waitMs` for it in a validated ledger; once validated, with the channel
   * balances its metadata shows. A `tx` answer for another transaction than the one submitted fails the call.
   */
  submit(blob: string): Promise<{ hash: string; validated: boolean; resultCode: string; channels?: ChannelBalances }>;
  /** The `PayChannel` ledger entry `id` names at the validated ledger, its fields as the server gives them, or none. */
  payChannel(id: string): Promise<Record<string, unknown> | null>;
  /** The validated ledger's index and its close time, in seconds since the Ripple epoch. */
  validatedClose(): Promise<{ index: number; closeTime: number }>;
  /**
   * A transaction by its hash: whether a validated ledger holds it, and the index of that ledger where the answer
   * states one (`ledger_index`); its result, the channel balances its metadata shows, and the `Balance` the transaction
   * itself carries, where it carries one (a channel claim's); none where the server holds none. An answer for another
   * transaction than the one asked fails the call.
   */
  transaction(hash: string): Promise<{ validated: boolean; ledgerIndex?: number; resultCode: string; channels?: ChannelBalances; balance?: string } | null>;
}

/** The node calls over the server at `url`, each bounded by the node bounds; a submission waits up to `waitMs`. */
export function xrplNode(url: string, waitMs: number): XrplNode {
  const call = (method: string, params: Record<string, unknown>) => xrplRpc(url, method, params, performance.now() + 5_000);
  const accountData = async (account: string, ledger: string) => {
    const r = await call("account_info", { account, ledger_index: ledger });
    return isObject(r["account_data"]) ? r["account_data"] : failedOf("account_info", r);
  };
  return {
    async validatedLedger() {
      const r = await call("ledger", { ledger_index: "validated" });
      return int(r["ledger_index"]) ?? failedOf("ledger", r);
    },
    async sequence(account) {
      return int((await accountData(account, "current"))["Sequence"]) ?? failedOf("account_info", {});
    },
    async authorization(account) {
      return authorizationOf(await accountData(account, "validated"));
    },
    async signerAuthorization(account) {
      const r = await call("account_info", { account, ledger_index: "validated" });
      if (r["error"] === "actNotFound") return null;
      return authorizationOf(isObject(r["account_data"]) ? r["account_data"] : failedOf("account_info", r));
    },
    async ticket(account, ticketSequence) {
      const r = await call("ledger_entry", { ticket: { account, ticket_seq: ticketSequence }, ledger_index: "validated" });
      if (r["error"] === "entryNotFound") return false;
      return isObject(r["node"]) ? true : failedOf("ledger_entry", r);
    },
    async signerList(account) {
      const r = await call("account_objects", { account, type: "signer_list", ledger_index: "validated" });
      if (!Array.isArray(r["account_objects"])) return failedOf("account_objects", r);
      const list = r["account_objects"].find((o) => isObject(o) && o["LedgerEntryType"] === "SignerList");
      if (!isObject(list)) return null;
      const quorum = int(list["SignerQuorum"]);
      if (quorum === undefined || !Array.isArray(list["SignerEntries"])) return failedOf("account_objects", r);
      const weights = new Map<string, number>();
      for (const e of list["SignerEntries"]) {
        const entry = isObject(e) ? e["SignerEntry"] : undefined;
        if (isObject(entry) && typeof entry["Account"] === "string") weights.set(entry["Account"], int(entry["SignerWeight"]) ?? 0);
      }
      return { quorum, weights };
    },
    async simulate(blob) {
      // rippled simulates only an unsigned transaction and answers `transactionSigned` to a signed one, so the signing fields
      // go before the call, as the published class's own default strips them (@x402/xrpl 2.31.0).
      const { TxnSignature, SigningPubKey, Signers, ...unsigned } = decode(blob) as Record<string, unknown>;
      void TxnSignature;
      void SigningPubKey;
      void Signers;
      const r = await call("simulate", { tx_json: unsigned });
      if (typeof r["engine_result"] !== "string") return failedOf("simulate", r);
      return {
        engineResult: r["engine_result"],
        ...(typeof r["engine_result_message"] === "string" ? { engineResultMessage: r["engine_result_message"] } : {}),
      };
    },
    async payChannel(id) {
      const r = await call("ledger_entry", { payment_channel: id, ledger_index: "validated" });
      if (r["error"] === "entryNotFound") return null;
      const n = r["node"];
      return isObject(n) && n["LedgerEntryType"] === "PayChannel" ? n : failedOf("ledger_entry", r);
    },
    async validatedClose() {
      const r = await call("ledger", { ledger_index: "validated" });
      const ledger = isObject(r["ledger"]) ? r["ledger"] : {};
      const index = int(r["ledger_index"]);
      const closeTime = int(ledger["close_time"]);
      return index === undefined || closeTime === undefined ? failedOf("ledger", r) : { index, closeTime };
    },
    async transaction(hash) {
      const r = await call("tx", { transaction: hash });
      if (r["error"] === "txnNotFound") return null;
      if (!isFor(r, hash)) return failedOf("tx", r);
      const meta = r["meta"];
      if (!isObject(meta) || typeof meta["TransactionResult"] !== "string") return { validated: false, resultCode: "" };
      // The transaction's fields: at the answer's top level on API version 1, which a request naming no `api_version`
      // gets, and in `tx_json` on version 2.
      const tx = isObject(r["tx_json"]) ? r["tx_json"] : r;
      const balance = typeof tx["Balance"] === "string" ? tx["Balance"] : undefined;
      // The ledger that holds it, at the answer's top level on API versions 1 and 2, where a validated ledger does.
      const ledgerIndex = r["validated"] === true ? int(r["ledger_index"]) : undefined;
      return {
        validated: r["validated"] === true,
        ...(ledgerIndex === undefined ? {} : { ledgerIndex }),
        resultCode: meta["TransactionResult"],
        channels: channelBalancesOf(meta),
        ...(balance === undefined ? {} : { balance }),
      };
    },
    async submit(blob) {
      const sent = await call("submit", { tx_blob: blob });
      const hash = isObject(sent["tx_json"]) && typeof sent["tx_json"]["hash"] === "string" ? sent["tx_json"]["hash"] : hashes.hashSignedTx(blob);
      const engine = typeof sent["engine_result"] === "string" ? sent["engine_result"] : "";
      const until = performance.now() + waitMs;
      for (;;) {
        const r = await call("tx", { transaction: hash });
        if (r["error"] === undefined && !isFor(r, hash)) return failedOf("tx", r);
        if (r["validated"] === true && isObject(r["meta"]) && typeof r["meta"]["TransactionResult"] === "string") {
          return { hash, validated: true, resultCode: r["meta"]["TransactionResult"], channels: channelBalancesOf(r["meta"]) };
        }
        if (performance.now() + 1_000 > until) return { hash, validated: false, resultCode: engine };
        await sleep(1_000);
      }
    },
  };
}
