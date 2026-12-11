/**
 * The settler's core: x402's facilitator class (`x402Facilitator` of `@x402/core/facilitator`) holding one wrapper per
 * configured scheme and network, for `/verify` and for `/settle` each, the record, the fee budget, the caller's
 * credential and the operator log, behind `GET /supported`, `POST /verify` and `POST /settle` over `node:http`. The core
 * holds no chain's rule and no key: each module's facilitator verifies and settles, and the core decides only what its
 * record, its budget and lcp's read of the chain tell it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { BINDINGS } from "@integraledger/lcp";
import { x402Facilitator } from "@x402/core/facilitator";
import type { Network, PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";
import {
  failed,
  guarded,
  invalid,
  isObject,
  operatorLine,
  pending,
  readShape,
  type FacilitatorRequest,
  type OperatorEntry,
  type OperatorLog,
  type SettleAnswer,
  type VerifyAnswer,
} from "./answers.js";
import { NODE_TIMEOUT_MS, readRequestJson, sendJson, sleep, X402_REQUEST_MAX_BYTES } from "./http.js";
import {
  namingSends,
  type ChainRead,
  type Core,
  type Instrumented,
  type FeeMeter,
  type LiveAnswer,
  type Module,
  type ModuleState,
  type ModuleName,
  type OfferedHandoff,
  type Registration,
  type X402Payment,
} from "./module.js";
import type { Listed, ModulesConfig } from "./modules/index.js";
import {
  answerReserve,
  feesOn,
  inTime,
  keepUntil,
  keyOf,
  moduleState,
  openPool,
  openRecord,
  sweeping,
  toStored,
  type FeeBudget,
  type Row,
} from "./record.js";
import { settleReason, unexpectedSettle, unexpectedVerify } from "./unexpected.js";
import { declared, kindOf, modulesOf, route, unsound, Wrapper, type Kind } from "./wrapper.js";

/** One network's fee budget as the operator configures it: an amount of its fee asset over a period of seconds. */
export interface FeeBudgetConfig {
  readonly network: Network;
  /** In the smallest unit of the network's fee asset: a `bigint`, or its decimal digits. */
  readonly amount: bigint | string;
  readonly periodSeconds: number;
}

/** The members of the configuration the core reads; each listed module's own member is with them. */
export interface SettlerConfig {
  /** "host:port" */
  listen: string;
  /** Postgres: the record, the fee count and the modules' durable state. */
  store: { url: string };
  /** How long `/settle` waits for inclusion before answering `settlement_pending`; default 30 000. */
  settleWaitMs: number;
  /**
   * The credential every call must present as `Authorization: Bearer <credential>`. A deployment with a module that
   * holds a key does not start without one, since the caller names the payee and the amount and the key pays a fee
   * for whatever is submitted. Its characters are those RFC 6750 admits in a bearer token.
   */
  credential?: string;
  /** The fee budgets, at most one per network, each on a network a configured module serves. */
  feeBudgets?: readonly FeeBudgetConfig[];
  /**
   * Receives every entry for the operator: what the facilitator saw that its answer does not carry, with `network`,
   * `payer` and `transaction` naming the payment where they are known. `cause` is the error that caused the entry,
   * when there is one; the answer to the client is the same either way, and carries nothing from it. Called once per
   * entry; what it throws, or a promise it returns that rejects, goes to the default with an `operator-log-failed`
   * entry. Default: one JSON line per entry on standard error, the cause as its `cause` (name, message, stack and its
   * own `cause` chain).
   */
  operatorLog?: (
    entry: { event: string; network?: string; payer?: string; transaction?: string; [field: string]: unknown },
    cause?: unknown,
  ) => void;
}

const DEFAULT_SETTLE_WAIT_MS = 30_000;
/** How often a settle that finds another settle holding the claim reads the record again. */
const WATCH_MS = 1_000;
/** RFC 6750's `b64token`, the characters a bearer credential may hold. */
const B64TOKEN = /^[A-Za-z0-9\-._~+/]+=*$/;

/**
 * A `/settle` refused by the checks of `/verify`: their reason as a settle answer's, and their message, where they gave
 * one, as x402's `errorMessage`, so the caller of `/settle` reads what the caller of `/verify` reads.
 */
function refusedAtSettle(v: VerifyResponse, network: string): SettleAnswer & { errorMessage?: string } {
  const answer = failed(settleReason(v.invalidReason ?? "invalid_payload"), "", network);
  return v.invalidMessage === undefined ? answer : { ...answer, errorMessage: v.invalidMessage };
}

/** The body's `paymentRequirements.network` when it is a string, else "". */
function networkOf(body: unknown): string {
  const requirements = isObject(body) ? body["paymentRequirements"] : undefined;
  const network = isObject(requirements) ? requirements["network"] : undefined;
  return typeof network === "string" ? network : "";
}

function hostPort(listen: string): { host: string; port: number } {
  const m = /^\[?([^\]]*)\]?:(\d{1,5})$/.exec(listen);
  const port = m === null ? NaN : Number(m[2]);
  if (m === null || !(port >= 0 && port <= 65_535)) throw new TypeError(`listen must be "host:port": ${listen}`);
  return { host: m[1]!, port };
}

/** The budgets as configured, each checked: a positive amount, a positive whole number of seconds, one per network. */
function budgetsOf(configured: readonly FeeBudgetConfig[]): FeeBudget[] {
  const seen = new Set<string>();
  return configured.map((b) => {
    const amount = typeof b.amount === "bigint" ? b.amount : /^[0-9]+$/.test(b.amount) ? BigInt(b.amount) : -1n;
    if (amount <= 0n) throw new TypeError(`the fee budget of ${b.network}: its amount is not a positive integer`);
    if (!Number.isSafeInteger(b.periodSeconds) || b.periodSeconds <= 0) {
      throw new TypeError(`the fee budget of ${b.network}: its period is not a positive number of seconds`);
    }
    if (seen.has(b.network)) throw new TypeError(`${b.network} has two fee budgets`);
    seen.add(b.network);
    return { network: b.network, amount, periodSeconds: b.periodSeconds };
  });
}

/** Whether `req` presents the credential whose SHA-256 is `expected`, compared in constant time. */
function presents(req: IncomingMessage, expected: Buffer): boolean {
  const header = req.headers["authorization"];
  const m = typeof header === "string" ? /^Bearer +(\S+) *$/i.exec(header) : null;
  const given = createHash("sha256")
    .update(m?.[1] ?? "")
    .digest();
  return timingSafeEqual(given, expected) && m !== null;
}

/** Whether two spellings of a transaction id name one transaction: the same digits, with or without `0x`, in any case. */
function sameTransaction(a: string, b: string): boolean {
  const plain = (t: string) => t.replace(/^0x/i, "").toLowerCase();
  return plain(a) === plain(b);
}

/** A JSON value with each object's members in the order of their names, so that one value has one spelling. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (typeof v !== "object" || v === null) return v;
  const o = v as Record<string, unknown>;
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, canonical(o[k])]));
}

/**
 * The digest of a payment's body: what its module states makes it one body (`Instrumented.body`), else its payload and
 * its requirements as presented, whatever order their members came in.
 */
function bodyOf(p: X402Payment, i: Instrumented): string {
  const body = i.body === undefined ? { payload: p.payload, requirements: p.requirements } : { declared: toStored(i.body) };
  return createHash("sha256").update(JSON.stringify(canonical(body))).digest("hex");
}

/**
 * The longest the read made at once after a success on a receipt at the head may delay that success: the row is made
 * final then where the finalized chain already shows it, and otherwise by a repeat's read.
 */
const AT_HEAD_READ_MS = 1_000;

/** The reason of the settler's own failure (`unexpectedSettle`), which a repeat asks again: never a refusal. */
const OWN_FAILURE = (unexpectedSettle(() => {}, { event: "", network: "" }) as { errorReason: string }).errorReason;

/**
 * The pairings at coverage `none`: nothing the payer signs carries H, and lcp's read settles a payment only once it shows
 * it after the agreement its option states (read-status rule 7).
 */
const COVERAGE_NONE: ReadonlySet<string> = new Set(BINDINGS.filter((b) => b.data.coverage === "none").map((b) => b.id));

/** A read the core could not make: nothing is known of the instrument. */
const UNREAD: ChainRead = { outcome: "live", answer: { state: "unreadable", reason: "transport", foreign: [] } };

/**
 * The store calls made inside the class's settle of a submission (the module's state, the fee meter, the naming write):
 * the first that failed, where one did. The class turns such a failure into a refusal carrying the database's text, made
 * before anything was sent, which is no answer about the payment.
 */
const storeFaults = new AsyncLocalStorage<{ cause?: unknown }>();

/** `p`, a store call, its failure kept for the submission it is made in. */
function faulting<T>(p: Promise<T>): Promise<T> {
  return p.catch((e: unknown) => {
    const f = storeFaults.getStore();
    if (f !== undefined && f.cause === undefined) f.cause = e;
    throw e;
  });
}

/** A module's state whose failures inside a submission are kept for it (`storeFaults`). */
function watchedState(state: ModuleState): ModuleState {
  return {
    get: (key) => faulting(state.get(key)),
    set: (key, value) => faulting(state.set(key, value)),
    swap: (key, expected, value) => faulting(state.swap(key, expected, value)),
    delete: (key) => faulting(state.delete(key)),
    pendingSettlements() {
      const p = state.pendingSettlements();
      return {
        get: (key) => faulting(p.get(key)),
        set: (key, txHash) => faulting(p.set(key, txHash)),
        delete: (key) => faulting(p.delete(key)),
      };
    },
  };
}

/** A fee meter whose `sending`, a store call, fails into `storeFaults` inside a submission. */
function watchedMeter(meter: FeeMeter): FeeMeter {
  return { ...meter, sending: (s) => faulting(meter.sending(s)), included: (i) => meter.included(i), sent: (t, shown) => meter.sent(t, shown) };
}

/** One settle of one instrument, as the core carries it through its steps. */
interface Attempt {
  readonly network: Network;
  readonly key: string;
  readonly kind: Kind;
  readonly module: Module;
  readonly payment: X402Payment;
  readonly instrumented: Instrumented;
  /** `settleWaitMs` after the request, a `performance.now()` time. */
  readonly deadline: number;
  /** The deadline less the time kept for storing the answer: the reads and the submission end by it. */
  readonly waitUntil: number;
}

/** A naming write the claim's fencing number refused: another settle took the claim, or the row is final. */
class FencedOut extends Error {
  constructor() {
    super("the claim was taken by another settle, or is final: nothing is sent");
  }
}

/**
 * Starts the settler with the modules of `list` that `c` names. The public start function passes the settler's own
 * list; a test passes one of its own.
 */
export async function serveSettler<List extends readonly Listed<ModuleName, never>[]>(
  c: SettlerConfig & ModulesConfig<List>,
  list: List,
): Promise<{ close(): Promise<void> }> {
  const { host, port } = hostPort(c.listen);
  const settleWaitMs = Number.isFinite(c.settleWaitMs) && c.settleWaitMs > 0 ? c.settleWaitMs : DEFAULT_SETTLE_WAIT_MS;
  const log = guarded(c.operatorLog ?? operatorLine);
  if (c.credential !== undefined && !B64TOKEN.test(c.credential)) {
    throw new TypeError("credential must be a bearer token: letters, digits and -._~+/, then any =");
  }
  const credential = c.credential === undefined ? undefined : createHash("sha256").update(c.credential).digest();
  const budgets = budgetsOf(c.feeBudgets ?? []);
  const pool = await openPool(c.store.url, log);
  // If the settler does not start, what it opened is closed before its error goes to the caller unchanged: the
  // modules, the sweep and the pool.
  const closers: (() => Promise<void>)[] = [];
  let stopSweep = (): void => {};
  try {
    const record = await openRecord(pool);
    const fees = feesOn(pool, budgets);
    stopSweep = sweeping(record, fees, log);

    // The modules the configuration names, each started from its own member alone.
    const configured = c as unknown as Record<string, unknown>;
    const registrations: Registration[] = [];
    const offered: OfferedHandoff[] = [];
    // The modules started with the fee meter of their network: their keys' fees are counted as they send.
    const metered = new Set<Module>();
    // The submission whose class's settle is running, for a module that names its transaction before it sends it.
    const inSubmission = new AsyncLocalStorage<(transaction: string) => Promise<() => Promise<void>>>();
    const naming = (transaction: string): Promise<() => Promise<void>> => {
      const keep = inSubmission.getStore();
      return keep === undefined ? Promise.reject(new Error("naming is called outside a submission's settle")) : keep(transaction);
    };
    for (const listed of list) {
      const own = configured[listed.name];
      if (own === undefined) continue;
      const starter = await listed.load();
      const meters = new Set<string>();
      const core: Core = {
        log,
        settleWaitMs,
        state: watchedState(moduleState(pool, listed.name)),
        meter: (network) => {
          meters.add(network);
          return watchedMeter(fees.meter(network, () => Date.now(), log));
        },
        naming,
      };
      const started = await starter.start(own as never, core);
      if (started.close !== undefined) closers.push(started.close);
      registrations.push(...started.registrations);
      offered.push(...(started.handoffs ?? []));
      for (const r of started.registrations) for (const m of modulesOf(r)) if (meters.has(m.network)) metered.add(m);
      for (const o of started.handoffs ?? []) if (meters.has(o.network)) metered.add(o.handoff.module);
    }
    // Each own module offered to another module's registration goes behind that registration's own modules.
    for (const o of offered) {
      const at = registrations.findIndex((r) => r.network === o.network && r.module.facilitator.scheme === o.scheme);
      if (at < 0) throw new TypeError(`an own module is offered to ${o.scheme} on ${o.network}, which no module registers`);
      const r = registrations[at]!;
      registrations[at] = { ...r, own: [...r.own, o.handoff] };
    }
    const kinds = new Map<string, Kind>();
    const networks = new Set<string>();
    for (const r of registrations) {
      const why = unsound(r);
      if (why !== undefined) throw new TypeError(why);
      const at = `${r.module.facilitator.scheme} ${r.network}`;
      if (kinds.has(at)) throw new TypeError(`two registrations of ${at}`);
      kinds.set(at, kindOf(r, fees.budgeted(r.network)));
      networks.add(r.network);
    }
    for (const b of budgets) {
      if (!networks.has(b.network)) throw new TypeError(`the fee budget of ${b.network}: no module serves it`);
    }
    // A budget holds only where it counts every fee a key pays: each module with a key meters its sends or shows
    // the fee of what its facilitator sent.
    for (const r of registrations) {
      if (!fees.budgeted(r.network)) continue;
      for (const m of modulesOf(r)) {
        if (m.descriptor.key === "none" || m.fees.charged !== undefined || metered.has(m)) continue;
        throw new TypeError(`the fee budget of ${r.network}: the ${m.descriptor.name} module's key pays fees it neither meters nor shows`);
      }
    }
    const keyed = [...kinds.values()].filter((k) => k.key !== "none");
    if (credential === undefined && keyed.length > 0) {
      throw new TypeError(`a module holds a key (${keyed.map((k) => `${k.scheme} on ${k.network}`).join(", ")}): credential is required`);
    }
    // x402's class twice, one wrapper per kind in each: `facilitator`'s wrappers verify in `/verify`'s phase, and give
    // `/supported`; `settling`'s verify in `/settle`'s, for the check `/settle` makes before it submits, and submit.
    const facilitator = new x402Facilitator();
    const settling = new x402Facilitator();
    for (const kind of kinds.values()) {
      facilitator.register(kind.network as Network, new Wrapper(kind, "verify"));
      settling.register(kind.network as Network, new Wrapper(kind, "settle"));
    }

    function supported() {
      const s = facilitator.getSupported();
      return { kinds: s.kinds, extensions: s.extensions, signers: s.signers };
    }

    /** The kind that serves the request's scheme and network, or why none does. */
    function kindAt(r: FacilitatorRequest): Kind | "invalid_network" | "unsupported_scheme" {
      const { scheme, network } = r.paymentRequirements;
      if (!networks.has(network)) return "invalid_network";
      return kinds.get(`${scheme} ${network}`) ?? "unsupported_scheme";
    }

    function paymentOf(r: FacilitatorRequest): X402Payment {
      return {
        payload: r.paymentPayload as unknown as PaymentPayload,
        requirements: r.paymentRequirements as unknown as PaymentRequirements,
      };
    }

    /** Whether a spent budget refuses the payment: the module's key pays its fee, and its payer did not broadcast it. */
    function gated(m: Module, p: X402Payment): boolean {
      return m.fees.paysFee(p) && !m.fees.payerBroadcast(p);
    }

    /** The fields that name an attempt's payment in an operator entry. */
    function about(a: Attempt, more: { payer?: string; transaction?: string } = {}): OperatorEntry & { network: string } {
      const entry: OperatorEntry & { network: string } = { event: "", network: a.network };
      if (more.payer !== undefined) entry.payer = more.payer;
      const transaction =
        more.transaction ?? (a.instrumented.instrument.by === "transaction" ? a.instrumented.instrument.transaction : undefined);
      if (transaction !== undefined) entry.transaction = transaction;
      return entry;
    }

    /**
     * lcp's read of the attempt's instrument through its module, ending by the attempt's `waitUntil`, resuming from
     * `search`, the search position the row holds (`readHeld`), given back as it was stored. A read the deadline leaves
     * no time for is not made, and one that fails is given to the operator log: either leaves the instrument live, as an
     * unreadable answer does.
     */
    async function readChain(a: Attempt, held: { search?: unknown; transaction?: string | undefined }): Promise<ChainRead> {
      if (a.waitUntil - performance.now() <= 0) return UNREAD;
      try {
        return await a.module.record.read(a.payment, {
          deadline: a.waitUntil,
          ...(held.search === undefined ? {} : { search: held.search }),
          ...(held.transaction === undefined ? {} : { transaction: held.transaction }),
        });
      } catch (e) {
        log({ ...about(a), event: "read-failed" }, e);
        return UNREAD;
      }
    }

    /**
     * Counts the fee of a transaction the attempt's published class sent, or a module named on a repeat before it sent it
     * (`resent`), where its network has a budget. It is asked
     * once the answer is stored, on its own bounds, since the class's settle runs on its own and can outlast the
     * request.
     */
    async function countFee(a: Attempt, transaction: string): Promise<void> {
      const charged = a.module.fees.charged;
      if (!fees.budgeted(a.network) || charged === undefined || !gated(a.module, a.payment)) return;
      try {
        const deadline = performance.now() + NODE_TIMEOUT_MS;
        const shown = await charged.call(a.module.fees, a.payment, { transaction, deadline });
        await inTime(fees.count(a.network, transaction, shown.fee, shown.included, Date.now()), Infinity);
      } catch (e) {
        log({ ...about(a, { transaction }), event: "fee-not-counted" }, e);
      }
    }

    /**
     * Keeps a transaction the attempt's submission named in its row, before anything else is asked, so that a read
     * or a repeat knows it; a failure goes to the log. The store call has its own bound, the request's being spent.
     */
    async function note(a: Attempt, transaction: string): Promise<void> {
      try {
        await inTime(record.sent(a.network, a.key, transaction), Infinity);
      } catch (e) {
        log({ ...about(a, { transaction }), event: "store-call-failed", call: "sent" }, e);
      }
    }

    /**
     * Ends the attempt's hold of its claim, keeping what it learnt, where the attempt holds it under `fence`, the fencing
     * number it took the claim with: the write holds only while the row's number is still `fence`, so a settle whose hold
     * another settle took never ends that settle's hold. An attempt that holds no claim (`fence` undefined: it watched
     * another settle's, or the record held none) ends nothing. A failure goes to the log, and the hold lapses.
     */
    async function release(a: Attempt, fence: number | undefined, learnt: { search?: unknown }): Promise<void> {
      if (fence === undefined) return;
      try {
        if (!(await inTime(record.release(a.network, a.key, fence, learnt), Infinity))) log({ ...about(a), event: "claim-taken", call: "release" });
      } catch (e) {
        log({ ...about(a), event: "store-call-failed", call: "release" }, e);
      }
    }

    /**
     * Makes the attempt's row final. True where this call made it final, false where another call had; undefined
     * where the store did not answer, which goes to the log.
     */
    async function finish(
      a: Attempt,
      f: { outcome: string; answer: object; transaction?: string; payer?: string; claimed?: number },
    ): Promise<boolean | undefined> {
      const now = Date.now();
      try {
        return await inTime(
          record.finish(a.network, a.key, {
            pairing: a.instrumented.pairing,
            outcome: f.outcome,
            answer: f.answer as Record<string, unknown>,
            ...(f.transaction === undefined ? {} : { transaction: f.transaction }),
            ...(f.payer === undefined ? {} : { payer: f.payer }),
            keepUntil: keepUntil(a.instrumented.keep, a.instrumented.nonce, f.claimed ?? now),
            now,
          }),
          // Its own bound: what the chain showed is stored even where the request's deadline has passed.
          Infinity,
        );
      } catch (e) {
        log({ ...about(a, f), event: "answer-not-stored" }, e);
        return undefined;
      }
    }

    /** `/settle`'s answer to a row that is final: never a second success, and the transaction it names. */
    function answerFinal(a: Attempt, row: Row): SettleAnswer {
      return failed("invalid_transaction_state", row.transaction ?? "", a.network);
    }

    /**
     * The answer, once lcp's read shows the instrument final, and the row made final. A success is this settler's only
     * where it sent the payment and the read shows settled one of the transactions its submissions for the claim named
     * (`sent`), or the payment presented itself, which lcp's read can name otherwise than the submission did (a Polkadot
     * extrinsic by its timepoint, not its hash); and only to the call that made the row final. It sent the payment where
     * `sent` names a transaction, or where a settle holding the claim gave it to the class's settle (`submitted`), whose
     * answer naming the transaction can be lost: the node's answer to the send dropped, a class that answers `""` on
     * any failure after its broadcast, a class's settle that outlasts the hold, or the settler stopped before the
     * answer. A class's failure naming nothing reads the same whether or not the node took the send, so a claim given to
     * the class is this settler's even where the payment then landed by another route. Both facts are of the body that
     * claimed the row (`claimBody`): a call that presents another body under the instrument, which the settler never
     * gave to the class, is answered `invalid_transaction_state` naming what landed, and the row stays the claim's. A
     * landed act that is another body than the one presented is never that call's success, and a read that states
     * `presented` `unshown` shows no body: where it names none of `sent`, it is no success either, and is answered
     * `invalid_transaction_state` naming the transaction, the row made final. One that landed by another
     * route where no settle gave the claim to the class (no claim, or a claim refused before the class's settle) is
     * `invalid_transaction_state` naming it. A failed instrument is `invalid_transaction_state` naming the transaction
     * the read found, or the last one the settler sent, or the class's own failure where it named the transaction it
     * sent; where the call presents another body than the claim's, the read is of that body, so the answer is
     * `invalid_transaction_state` and the row stays the claim's. `fence` is the fencing number the attempt holds the claim under, undefined where it holds none: only a holder
     * ends the hold. `atHead` is the transaction a success was already given for on a receipt the chain had not shown
     * final (`RecordNeeds.successAtHead`): where the read shows it settled, the row is made final with that success and
     * the call is answered as a repeat of a final row is, `invalid_transaction_state` naming it; where the read shows
     * another transaction of the settler's settled the payment, that is answered a success naming it, stating in
     * `extra.supersedes` the transaction of the success given before, which the chain does not hold; where the read shows
     * the instrument failed, its answer stands. Either change goes to the operator log.
     */
    async function byFinalRead(
      a: Attempt,
      read: Extract<ChainRead, { outcome: "final" }>,
      sent: readonly string[],
      submitted: boolean,
      claimBody: boolean,
      fence: number | undefined,
      payer: string | undefined,
      claimed: number | undefined,
      classAnswer?: SettleResponse,
      atHead?: string,
    ): Promise<SettleAnswer | SettleResponse> {
      const answer = read.answer;
      const kept = { ...(payer === undefined ? {} : { payer }), ...(claimed === undefined ? {} : { claimed }) };
      const withdrawn = (now: string | undefined) => {
        if (atHead !== undefined && (now === undefined || !sameTransaction(atHead, now))) {
          log({ ...about(a, { transaction: atHead }), event: "success-withdrawn", shown: answer.state, ...(now === undefined ? {} : { now }) });
        }
      };
      if (answer.state === "settled") {
        const mine = sent.find((t) => sameTransaction(answer.transaction, t));
        if (mine !== undefined && answer.presented === "no") {
          // The settler's transaction, of another body under this instrument than this call presents: not this call's
          // success, and the row stays the claim's.
          await release(a, fence, {});
          return failed("invalid_transaction_state", answer.transaction, a.network);
        }
        const given = sent.length > 0 || submitted;
        if (given && !claimBody) {
          // Another body than the one that claimed the row, which no settle gave to the class: never this call's
          // success, whatever the read states of it, and the row stays the claim's, whose own body may be what landed.
          await release(a, fence, {});
          return failed("invalid_transaction_state", answer.transaction, a.network);
        }
        if (mine !== undefined || (given && answer.presented === "yes")) {
          const transaction = mine ?? answer.transaction;
          const confirmed = atHead !== undefined && sameTransaction(atHead, transaction);
          const success = {
            success: true as const,
            transaction,
            network: a.network,
            payer: payer ?? "",
            ...(atHead === undefined || confirmed ? {} : { extra: { supersedes: atHead } }),
          };
          if (atHead !== undefined && !confirmed) log({ ...about(a, { transaction }), event: "success-superseded", supersedes: atHead });
          const wrote = await finish(a, { outcome: "settled", answer: success, transaction, ...kept });
          void countFee(a, transaction);
          if (wrote === undefined) return pending(transaction, a.network);
          // The success given at the head, now final: a repeat's answer, as from the final row.
          if (confirmed) return failed("invalid_transaction_state", transaction, a.network);
          return wrote ? success : failed("invalid_transaction_state", transaction, a.network);
        }
        withdrawn(answer.transaction);
        const refused = failed("invalid_transaction_state", answer.transaction, a.network);
        await finish(a, { outcome: "settled", answer: refused, transaction: answer.transaction, ...kept });
        return refused;
      }
      const last = sent.at(-1);
      if (!claimBody) {
        // What the read shows of another body than the one that claimed the row (its own validity passed, or the value
        // consumed by an act the read names): never the claim's answer. The row stays the claim's, whose own body's next
        // read decides it.
        await release(a, fence, {});
        return failed("invalid_transaction_state", answer.transaction ?? last ?? "", a.network);
      }
      if (last !== undefined) void countFee(a, last);
      const own = classAnswer !== undefined && classAnswer.transaction !== "" ? classAnswer : undefined;
      const named = answer.transaction ?? own?.transaction ?? last;
      withdrawn(undefined);
      const refused = own ?? failed("invalid_transaction_state", named ?? "", a.network);
      await finish(a, { outcome: answer.reason, answer: refused, ...(named === undefined ? {} : { transaction: named }), ...kept });
      return refused;
    }

    /**
     * For a claim this attempt holds: the fee budget, just before anything is sent; the submission of what
     * the payer signed, through x402's class and the kind's wrapper; then the answer: a success the class gives once
     * it is stored final, else by lcp's read. `sent` is every transaction earlier submissions for the claim named; the
     * read also takes each one the module named before it sent it (`Core.naming`, or `beforeSend` for a claim that
     * `landsOnce` or is `resendable`), which the row holds already. `fence` is the claim's fencing number as this attempt
     * took it: a transaction a module names, by either call, is kept in the row only while the row's fencing number is
     * still `fence`, in the same write, and is otherwise not sent, so that a settle whose hold lapsed and was taken by
     * another sends nothing after it. `repeat` is given by a repeat that took a claim an earlier settle gave to the
     * class: `names`, the transaction the row names for it where it may still land. While the row names one, no exit
     * answers a refusal that names nothing: each is `settlement_pending` naming it, the refusal going to the operator
     * log. Where the row names none and its claim is one given to the class unnamed, the class's refusal naming nothing
     * is never the answer: it may be of the earlier submission's own transaction, which no read that finds nothing
     * rules out, so the answer is the settler's own failure (`claim-unread`) until a read names the transaction or
     * shows the instrument final. `atHead`, where the row holds a success given before on a receipt the chain had not shown
     * final, is that success's transaction: a success the class now answers naming another states it (`givenAtHead`).
     * `search` is the search position the row holds for the claim, which the read after the submission resumes from.
     */
    async function submit(
      a: Attempt,
      payer: string | undefined,
      sent: readonly string[],
      claimed: number,
      search: unknown,
      fence: number,
      repeat?: { readonly names: string | undefined; readonly unnamed: boolean; readonly atHead?: string | undefined },
    ): Promise<SettleAnswer | SettleResponse> {
      const names = repeat?.names;
      if (gated(a.module, a.payment)) {
        let spent: boolean;
        try {
          spent = await inTime(fees.spent(a.network, Date.now()), a.deadline);
        } catch (e) {
          await release(a, fence, {});
          const entry = { ...about(a, { ...(payer === undefined ? {} : { payer }) }), event: "store-call-failed", call: "fee" };
          return names === undefined ? unexpectedSettle(log, entry, e) : withheld(a, names, entry, e);
        }
        if (spent) {
          await release(a, fence, {});
          return names === undefined ? failed("fee_budget_spent", "", a.network) : withheld(a, names, { ...about(a), event: "refusal-withheld", reason: "fee_budget_spent" });
        }
      }
      if (a.waitUntil - performance.now() <= 0) {
        await release(a, fence, {});
        const entry = { ...about(a), event: "settle-deadline-passed", before: "submission", settleWaitMs };
        return names === undefined ? unexpectedSettle(log, entry) : withheld(a, names, entry);
      }
      try {
        // Before anything can be sent: a lost answer, or a stop before it, is then still known as this settler's.
        await inTime(record.submitting(a.network, a.key), a.deadline);
      } catch (e) {
        await release(a, fence, {});
        const entry = { ...about(a, { ...(payer === undefined ? {} : { payer }) }), event: "store-call-failed", call: "submitting" };
        return names === undefined ? unexpectedSettle(log, entry, e) : withheld(a, names, entry, e);
      }
      let s: SettleResponse | undefined;
      let thrown: { cause: unknown } | undefined;
      // Every transaction a module names before it sends it, by `Core.naming` or `beforeSend`, is kept in the row by the
      // one write that holds only while the row's fencing number is still this attempt's: a settle whose hold another
      // took sends nothing.
      const fenced = async (transaction: string, call: string): Promise<void> => {
        let kept: boolean;
        try {
          kept = await faulting(inTime(record.naming(a.network, a.key, fence, transaction), a.deadline));
        } catch (e) {
          log({ ...about(a, { transaction }), event: "store-call-failed", call }, e);
          throw e;
        }
        if (!kept) {
          log({ ...about(a, { transaction }), event: "claim-taken-before-send" });
          throw new FencedOut();
        }
      };
      // What the module named before it sent (`Core.naming`), kept in the row before the send.
      const namedFirst: string[] = [];
      // Takes back a transaction named and not sent, its own bound: a refused send, or a store call that failed. The write
      // holds only while the row's fencing number is still this attempt's, so a settle that took the claim since, and may
      // have named the same transaction (the same bytes, signed at the same nonce), keeps its name.
      const withdraw = async (transaction: string): Promise<void> => {
        const at = namedFirst.findIndex((t) => sameTransaction(t, transaction));
        if (at >= 0) namedFirst.splice(at, 1);
        try {
          if (!(await inTime(record.unsent(a.network, a.key, fence, transaction), Infinity))) {
            log({ ...about(a, { transaction }), event: "claim-taken", call: "unsent" });
          }
        } catch (e) {
          log({ ...about(a, { transaction }), event: "store-call-failed", call: "unsent" }, e);
        }
      };
      // Whether the module named a transaction in this submission before sending it: one that does shows, by a row
      // that names nothing, that nothing of the claim is out.
      let namesFirst = false;
      const keep = async (transaction: string): Promise<() => Promise<void>> => {
        namesFirst = true;
        try {
          await fenced(transaction, "naming");
        } catch (e) {
          // Nothing is sent, so nothing may name it: taken back where the store call failed and its write may have landed
          // before this, while this settle still holds the claim. A write that lands after it, on another connection, is
          // not taken back, and a repeat then names a transaction never sent. Where the fence refused the write, this
          // settle wrote nothing, and the row may name the same transaction for the settle that took the claim: it is left.
          if (!(e instanceof FencedOut)) await withdraw(transaction);
          throw e;
        }
        namedFirst.push(transaction);
        return () => withdraw(transaction);
      };
      // Each transaction a module names through `beforeSend` (a claim that `landsOnce` or is `resendable`).
      const announced: string[] = [];
      const name = async (transaction: string): Promise<void> => {
        await fenced(transaction, "naming");
        announced.push(transaction);
      };
      const throughBeforeSend = a.instrumented.landsOnce === true || a.instrumented.resendable === true;
      // A store call that failed inside the class's settle, before anything was sent or named.
      const faults: { cause?: unknown } = {};
      try {
        const call = () => settling.settle(a.payment.payload, a.payment.requirements);
        s = await storeFaults.run(faults, () => inSubmission.run(keep, () => (throughBeforeSend ? namingSends({ name, named: sent }, call) : call())));
      } catch (e) {
        thrown = { cause: e };
      }
      const failure = { ...about(a, { ...(payer === undefined ? {} : { payer }) }), event: "settle-error" };
      const named = s !== undefined && s.transaction !== "" ? s.transaction : undefined;
      if (s?.success === true) {
        const answerPayer = s.payer ?? payer;
        // At coverage `none`, a success only where lcp's read places the payment after its agreement.
        if (named !== undefined && a.module.record.successAtHead === true && COVERAGE_NONE.has(a.instrumented.pairing)) {
          return givenOncePlaced(a, s, named, { fence, payer: answerPayer, atHead: repeat?.atHead, sent, search, claimed });
        }
        // A success on a receipt at the head: given now, the row kept live naming it until a read shows it final.
        if (named !== undefined && a.module.record.successAtHead === true) {
          return givenAtHead(a, s, named, { fence, payer: answerPayer, atHead: repeat?.atHead, sent, search, claimed });
        }
        // A success is given only once the row holds it final, with the transaction it names where it names one (a
        // published class's settle of a zero amount names none): a repeat is then answered from the record.
        const wrote = await finish(a, {
          outcome: "settled",
          answer: s,
          ...(named === undefined ? {} : { transaction: named }),
          ...(answerPayer === undefined ? {} : { payer: answerPayer }),
          claimed,
        });
        if (named !== undefined) void countFee(a, named);
        if (wrote === true) return s;
        if (wrote === false) return failed("invalid_transaction_state", named ?? "", a.network);
        // A success that names no transaction and could not be stored: no pending answer can name it.
        if (named === undefined) return unexpectedSettle(log, { ...about(a), event: "success-not-stored" });
        return pending(named, a.network);
      }
      const all = [...sent];
      for (const t of [...namedFirst, ...announced, ...(named === undefined ? [] : [named])]) if (!all.some((h) => sameTransaction(h, t))) all.push(t);
      if (named !== undefined) {
        await note(a, named);
        void countFee(a, named);
      }
      const read = await readChain(a, { search, transaction: all.at(-1) });
      if (thrown !== undefined && (read.outcome === "final" || all.length > 0)) log(failure, thrown.cause);
      if (read.outcome === "final") return byFinalRead(a, read, all, true, true, fence, s?.payer ?? payer, claimed, s, repeat?.atHead);
      const live = read.answer;
      const learned = learnt(live);
      await release(a, fence, learned);
      if (s !== undefined && named !== undefined) {
        // A failed result that consumed nothing is the class's own answer; anything else sent is not yet shown.
        const consumedNothing = live.state === "pending" && live.reason === "instrument-live" && live.transaction !== undefined;
        return consumedNothing ? s : pending(named, a.network);
      }
      const lastAnnounced = announced.at(-1);
      // A `resendable` instrument's read shows whether the message landed, never that a transaction named for it cannot
      // land (a node that does not show it states nothing of the chain): every one named is answered pending.
      const cannotLand = (t: string) => a.instrumented.resendable !== true && unableToLand(live, t);
      if (lastAnnounced !== undefined && !cannotLand(lastAnnounced)) {
        // The module named a transaction it sent, which the class's answer does not name (x402's classes answer `""`
        // where the send's answer was lost or its wait threw): it may land, so the answer is pending, never a refusal.
        return pending(lastAnnounced, a.network);
      }
      // The read names a transaction of the instrument that landed, above the mark it reads at or not yet shown after its
      // agreement (`landedAt`): nothing is final, whatever the class answered, and the answer is pending naming it, as a
      // repeat's is.
      const landed = landedAt(live);
      if (landed !== undefined) {
        if (s !== undefined) log({ ...about(a, { transaction: landed }), event: "refusal-withheld", reason: s.errorReason });
        return pending(landed, a.network);
      }
      // The row names a transaction an earlier submission sent, which may still land or has: never a refusal naming nothing.
      if (names !== undefined && !cannotLand(names)) {
        return withheld(a, names, { ...about(a), event: "refusal-withheld", reason: s?.errorReason ?? "settle-error" });
      }
      // A refusal that reads final: not pending, nor the settler's own failure, which a repeat asks again.
      const refusing = s !== undefined && s.errorReason !== "settlement_pending" && s.errorReason !== OWN_FAILURE;
      if (s !== undefined && refusing) {
        // Before the class's refusal: what the row and the chain show now, where another settle may have taken the claim
        // and settled the payment while this one waited.
        const now = await lastLook(a, fence, all, s.payer ?? payer, claimed, learned.search ?? search, repeat?.atHead);
        if (now !== undefined) return now;
      }
      if (s !== undefined && refusing && faults.cause !== undefined) {
        // The class's refusal of a store call that failed in its settle (the database's own text), with nothing named:
        // not an answer about the payment, and nothing reads final. The settler's own failure, which a repeat asks again.
        return unexpectedSettle(log, { ...about(a), event: "store-call-failed", call: "submission", refused: s.errorReason }, faults.cause);
      }
      if (s !== undefined) {
        // A claim given to the class before, unnamed, whose row names nothing: the class's refusal may be of that
        // submission's own transaction (its authorization used by it, mined or held by the node). Not where the module
        // named a transaction before sending it in this submission: it names what it sends, so nothing is out.
        if (repeat?.unnamed === true && !namedBeforeSent(a) && !namesFirst) {
          return unexpectedSettle(log, { ...about(a), event: "claim-unread", reason: live.reason, refused: s.errorReason });
        }
        return s;
      }
      const last = all.at(-1);
      return last === undefined ? unexpectedSettle(log, failure, thrown?.cause) : pending(last, a.network);
    }

    /**
     * A success the class answered on a receipt at the head (`RecordNeeds.successAtHead`), naming `transaction`: kept in
     * the row, which stays live naming it and is released, and given. The row is made final only by a read that shows
     * the instrument final: one made at once, within `AT_HEAD_READ_MS` and the request's wait, where the finalized chain already
     * holds it, else a repeat's (`byFinalRead`); until then a repeat reads the chain and answers what it shows. Where an
     * earlier success named another transaction (`atHead`), which the chain then did not hold, this one states it in
     * `extra.supersedes`. Where the store does not take it, the answer is pending naming the transaction; where the row
     * is final or another settle took the claim, the answer is the row's. The read resumes from `search`, the row's, and
     * a live read's search position is kept for the next.
     */
    async function givenAtHead(
      a: Attempt,
      s: SettleResponse,
      transaction: string,
      at: {
        readonly fence: number;
        readonly payer: string | undefined;
        readonly atHead: string | undefined;
        readonly sent: readonly string[];
        readonly search: unknown;
        readonly claimed: number;
      },
    ): Promise<SettleAnswer | SettleResponse> {
      const { fence, payer, atHead } = at;
      const superseded = atHead !== undefined && !sameTransaction(atHead, transaction);
      const answer: SettleResponse = superseded ? { ...s, extra: { ...(s.extra ?? {}), supersedes: atHead } } : s;
      if (superseded) log({ ...about(a, { transaction }), event: "success-superseded", supersedes: atHead });
      void countFee(a, transaction);
      let kept: boolean;
      try {
        const keep = keepUntil(a.instrumented.keep, a.instrumented.nonce, at.claimed);
        kept = await inTime(record.answered(a.network, a.key, fence, transaction, toStored(answer) as Record<string, unknown>, payer, keep), Infinity);
      } catch (e) {
        log({ ...about(a, { transaction }), event: "answer-not-stored" }, e);
        return pending(transaction, a.network);
      }
      if (kept) {
        // Final at once only where the finalized chain already shows it, as a read of the row would.
        const all = at.sent.some((t) => sameTransaction(t, transaction)) ? at.sent : [...at.sent, transaction];
        const read = await readChain({ ...a, waitUntil: Math.min(a.waitUntil, performance.now() + AT_HEAD_READ_MS) }, { search: at.search, transaction });
        if (read.outcome !== "final") {
          // Its search position, kept for the next read, where no other settle took the claim since; the hold has ended.
          const learned = learnt(read.answer);
          if (learned.search !== undefined) {
            await inTime(record.release(a.network, a.key, fence, learned), Infinity).catch((e: unknown) =>
              log({ ...about(a, { transaction }), event: "store-call-failed", call: "release" }, e),
            );
          }
          return answer;
        }
        if (read.answer.state === "settled" && sameTransaction(read.answer.transaction, transaction)) {
          await finish(a, {
            outcome: "settled",
            answer: answer as unknown as object,
            transaction,
            ...(payer === undefined ? {} : { payer }),
            claimed: at.claimed,
          });
          return answer;
        }
        // The finalized chain shows another end than the receipt did: what it shows is the answer, the success not given,
        // stating any success an earlier call was given.
        return byFinalRead(a, read, all, true, true, fence, payer, at.claimed, undefined, atHead);
      }
      log({ ...about(a, { transaction }), event: "claim-taken", call: "answered" });
      const row = await inTime(record.read(a.network, a.key), Infinity).catch(() => undefined);
      if (row?.final === true) return answerFinal(a, row);
      return pending(row?.transaction ?? transaction, a.network);
    }

    /**
     * A success the class answered on a pairing at coverage `none`, naming `transaction`, which shows the payment landed:
     * given only where lcp's read places the payment after the agreement its option states. The transaction is kept in
     * the row, then read: `settled`, the row is made final with the class's success, and it is given; `pending`,
     * `below-mark` naming it, placed and short only of finality, it is given as a success at the head is
     * (`givenAtHead`); `failed`, the read's answer, as `byFinalRead` gives it. Any other read (`agreement-unshown`: no
     * agreement stated or none shown yet; or a read that tells nothing) gives no success: the row stays open naming the
     * transaction, and the answer is `settlement_pending` naming it, as every repeat's is until a read places it
     * (`landedAt`). A repeat whose read settles it is answered the success then.
     */
    async function givenOncePlaced(
      a: Attempt,
      s: SettleResponse,
      transaction: string,
      at: {
        readonly fence: number;
        readonly payer: string | undefined;
        readonly atHead: string | undefined;
        readonly sent: readonly string[];
        readonly search: unknown;
        readonly claimed: number;
      },
    ): Promise<SettleAnswer | SettleResponse> {
      await note(a, transaction);
      const all = at.sent.some((t) => sameTransaction(t, transaction)) ? at.sent : [...at.sent, transaction];
      const read = await readChain(a, { search: at.search, transaction });
      if (read.outcome === "final") {
        if (read.answer.state === "settled" && sameTransaction(read.answer.transaction, transaction)) {
          // A success given before on another transaction, which the chain then did not hold, is stated as superseded.
          const superseded = at.atHead !== undefined && !sameTransaction(at.atHead, transaction);
          const answer: SettleResponse = superseded ? { ...s, extra: { ...(s.extra ?? {}), supersedes: at.atHead } } : s;
          if (superseded) log({ ...about(a, { transaction }), event: "success-superseded", supersedes: at.atHead });
          const wrote = await finish(a, {
            outcome: "settled",
            answer: answer as unknown as object,
            transaction,
            ...(at.payer === undefined ? {} : { payer: at.payer }),
            claimed: at.claimed,
          });
          void countFee(a, transaction);
          if (wrote === undefined) return pending(transaction, a.network);
          return wrote ? answer : failed("invalid_transaction_state", transaction, a.network);
        }
        return byFinalRead(a, read, all, true, true, at.fence, at.payer, at.claimed, undefined, at.atHead);
      }
      const live = read.answer;
      if (live.state === "pending" && live.reason === "below-mark" && live.transaction !== undefined && sameTransaction(live.transaction, transaction)) {
        return givenAtHead(a, s, transaction, { ...at, search: learnt(live).search ?? at.search });
      }
      void countFee(a, transaction);
      await release(a, at.fence, learnt(live));
      log({ ...about(a, { transaction }), event: "success-withheld", reason: live.reason });
      return pending(transaction, a.network);
    }

    /** The transaction of a success a row that is not final holds, given on a receipt the chain had not shown final. */
    function givenOf(row: Row): string | undefined {
      const t = row.final ? undefined : row.answer?.["success"] === true ? row.answer["transaction"] : undefined;
      return typeof t === "string" && t !== "" ? t : undefined;
    }

    /**
     * Before a refusal that reads final is given for a claim this settle took under `fence` (undefined: it took none): the
     * row read again, then, where the request's wait left no time for the chain's read, the chain, each on its own bound,
     * so that a settle that paused past its hold, or lost the race to the claim, answers what they show and not the
     * refusal of a payment another settle executed. A final row is answered as a final row is; a claim another settle
     * holds or took since is pending naming what its row names, or the settler's own failure (`claim-taken`); a read
     * the chain shows final decides. Undefined where neither shows anything: the refusal stands. A store call that fails
     * here is the settler's own failure.
     */
    async function lastLook(
      a: Attempt,
      fence: number | undefined,
      sent: readonly string[],
      payer: string | undefined,
      claimed: number | undefined,
      search: unknown,
      atHead: string | undefined,
    ): Promise<SettleAnswer | SettleResponse | undefined> {
      let row: Row | undefined;
      try {
        row = await inTime(record.read(a.network, a.key), Infinity);
      } catch (e) {
        return unexpectedSettle(log, { ...about(a), event: "store-call-failed", call: "read" }, e);
      }
      if (row?.final === true) return answerFinal(a, row);
      if (row !== undefined && (fence === undefined || row.fence !== fence)) {
        if (row.transaction !== undefined) return pending(row.transaction, a.network);
        return unexpectedSettle(log, { ...about(a), event: "claim-taken", call: "refusal" });
      }
      if (a.waitUntil - performance.now() > 0) return undefined;
      const read = await readChain({ ...a, waitUntil: performance.now() + NODE_TIMEOUT_MS }, { search, transaction: sent.at(-1) });
      // Past the request's wait its caller may be gone: a settled read is answered pending, naming the transaction, and
      // the next repeat's read makes the row final with the success; a failed one is final as read.
      if (read.outcome === "final" && read.answer.state === "settled") return pending(read.answer.transaction, a.network);
      if (read.outcome === "final") return byFinalRead(a, read, sent, true, true, fence, payer, claimed, undefined, atHead);
      const landed = landedAt(read.answer);
      if (landed !== undefined) return pending(landed, a.network);
      return undefined;
    }

    /**
     * `settlement_pending` naming `transaction`, the one a repeat's row names, in place of an answer that names nothing:
     * `entry`, what was withheld, goes to the operator log, with its transaction.
     */
    function withheld(a: Attempt, transaction: string, entry: OperatorEntry, cause?: unknown): SettleAnswer {
      log({ ...entry, transaction }, cause);
      return pending(transaction, a.network);
    }

    /**
     * Whether the attempt's module names every transaction it sends for the claim in the row before it sends it
     * (`beforeSend`, or `Core.naming` with `RecordNeeds.resend` for a claim named by its digest): a row of such a claim
     * that names nothing shows nothing was sent for it. Any other claim (an escrow's hold, a published class's own send)
     * is given to the class unnamed, and a row naming nothing says nothing of what was sent.
     */
    function namedBeforeSent(a: Attempt): boolean {
      const i = a.instrumented;
      return i.landsOnce === true || i.resendable === true || (a.module.record.resend !== undefined && i.instrument.by === "digest");
    }

    /**
     * The search position a read that is not final gives, as the row keeps it for the next read to resume from: the
     * position the answer gives, whole, as lcp's read made it, whatever transaction the answer names. A position carries
     * every act its search named below the final mark, which the next read reads again before anything else decides, and
     * the end its search fixed; it is bound to the payment it was made for. The settler never rebuilds, trims or drops
     * one: a read that gives none leaves the row's as it was.
     */
    function learnt(live: LiveAnswer): { search?: unknown } {
      return live.state === "pending" && live.search !== undefined ? { search: live.search } : {};
    }

    /**
     * lcp's read of the attempt's payment resuming from the search position the row holds, given back as it was stored:
     * lcp binds a position to the payment it was made for (its network, the instrument with its own bound, H and the
     * position at issue), not to the body's every member, so a repeat whose requirements the server built again for the
     * paid request resumes from it as well. Where the attempt presents another body than the one that claimed the row and
     * the read refuses the position as another payment's (`unreadable`, `unparseable`), it reads again from the position
     * at issue that body's own option states. `storable`: whether the read's search position may take the row's place,
     * true for the body that claimed the row and for a read that took the row's position, so that no read of another
     * payment replaces the claim's.
     */
    async function readHeld(a: Attempt, row: Row): Promise<{ read: ChainRead; storable: boolean }> {
      const claimBody = row.body !== undefined && row.body === bodyOf(a.payment, a.instrumented);
      const transaction = row.transaction;
      if (row.search === undefined) return { read: await readChain(a, { transaction }), storable: claimBody };
      const read = await readChain(a, { search: row.search, transaction });
      const refused = read.outcome === "live" && read.answer.state === "unreadable" && read.answer.reason === "unparseable";
      if (claimBody || !refused) return { read, storable: true };
      return { read: await readChain(a, { transaction }), storable: false };
    }

    /**
     * The transaction a live read shows landed and not yet final: above the mark the read reads at (`below-mark`), or, at
     * coverage `none`, not yet shown after the agreement its option states (`agreement-unshown`), where the answer names
     * it. Either is a payment that landed: no answer refuses it, and none sends it again.
     */
    function landedAt(live: LiveAnswer): string | undefined {
      if (live.state !== "pending" || (live.reason !== "below-mark" && live.reason !== "agreement-unshown")) return undefined;
      return live.transaction;
    }

    /**
     * A claim another settle holds and may be sending: the row is read until that settle answers or its hold ends,
     * and the chain then, and nothing is sent.
     */
    async function watch(a: Attempt, row: Row): Promise<SettleAnswer | SettleResponse> {
      let current = row;
      for (;;) {
        if (current.final) return answerFinal(a, current);
        if (current.heldUntil <= Date.now()) {
          const { read } = await readHeld(a, current);
          // This settle holds no claim: it ends no hold.
          if (read.outcome === "final") return byFinalRead(a, read, current.sent, current.submitted, current.body === bodyOf(a.payment, a.instrumented), undefined, current.payer, current.claimed, undefined, givenOf(current));
          const landed = landedAt(read.answer);
          if (landed !== undefined) return pending(landed, a.network);
          if (current.transaction !== undefined) return pending(current.transaction, a.network);
          return unexpectedSettle(log, { ...about(a), event: "claim-unread", reason: read.answer.reason });
        }
        if (performance.now() + WATCH_MS > a.waitUntil) {
          if (current.transaction !== undefined) return pending(current.transaction, a.network);
          return unexpectedSettle(log, { ...about(a), event: "settle-deadline-passed", before: "claim-held", settleWaitMs });
        }
        await sleep(WATCH_MS);
        let next: Row | undefined;
        try {
          next = await inTime(record.read(a.network, a.key), a.deadline);
        } catch (e) {
          log({ ...about(a), event: "store-call-failed", call: "read" }, e);
          next = undefined;
        }
        if (next !== undefined) current = next;
      }
    }

    /**
     * A claim the record holds that is not final. Where another settle holds it, this one watches. Otherwise it takes
     * the claim, reads the chain, and submits the identical signed payment again only where the body is the one that
     * claimed the row, `/verify`'s checks pass for it again, and either the instrument may be sent again as signed
     * (`resendable`), the read shows nothing of it landed, and the module reads the payment's own validity open from the
     * chain's state (`stillTaken`), whatever the read's reason, or the instrument is named by its digest,
     * its module names every transaction before sending it (`landsOnce`), the read shows it not landed, and either no
     * transaction was sent for it or the read shows the last one unable to land (`unsentOnce`), or its module names
     * every transaction before sending it and keeps what it signed (`RecordNeeds.resend`) and the row, as taken, named
     * none (`unnamed`). Before the read, such a module sends each transaction the row names again or retires it
     * (`resent`), except where the network's fee budget is spent, and nothing is then sent before the read.
     */
    async function held(a: Attempt, row: Row): Promise<SettleAnswer | SettleResponse> {
      if (row.heldUntil > Date.now()) return watch(a, row);
      let took: Row | undefined;
      try {
        took = await inTime(record.retake(a.network, a.key, Date.now(), settleWaitMs), a.deadline);
      } catch (e) {
        return unread(a, e, "retake");
      }
      if (took === undefined) {
        const again = await inTime(record.read(a.network, a.key), a.deadline).catch(() => undefined);
        return watch(a, again ?? { ...row, heldUntil: Date.now() + settleWaitMs });
      }
      // A repeat sends nothing before its read where the network's fee budget is spent: no transaction the row names is
      // sent again or replaced, and the row stays as taken.
      let spent = false;
      if (gated(a.module, a.payment)) {
        try {
          spent = await inTime(fees.spent(a.network, Date.now()), a.deadline);
        } catch (e) {
          log({ ...about(a), event: "store-call-failed", call: "fee" }, e);
          spent = true;
        }
      }
      const now = spent ? took : await resent(a, took);
      const claimBody = now.body === bodyOf(a.payment, a.instrumented);
      const { read, storable } = await readHeld(a, now);
      const atHead = givenOf(took);
      if (read.outcome === "final") return byFinalRead(a, read, now.sent, now.submitted, claimBody, now.fence, now.payer, now.claimed, undefined, atHead);
      const live = read.answer;
      const search = storable ? learnt(live) : {};
      const again =
        (live.state === "pending" && (unsentOnce(a.instrumented, now, live) || (await stillTaken(a, live)))) || unnamed(a, took);
      if (again) {
        if (!claimBody) {
          // Another body under the claimed instrument (a copy signed again): never sent in place of the one claimed.
          await release(a, now.fence, search);
          return failed("invalid_transaction_state", now.transaction ?? "", a.network);
        }
        // What the row names for a claim an earlier settle gave to the class, unless the read shows it unable to land:
        // while it names one, no exit below answers a refusal that names nothing.
        // Not an instrument keyed by its transaction's id, which its row names from the claim on, sent or not: a
        // refusal of one the class never sent stays its refusal.
        const last = now.submitted && known(a.instrumented) === undefined ? (now.transaction ?? now.sent.at(-1)) : undefined;
        // Whether the row names nothing, so that it says nothing of what an earlier submission sent.
        const unnamed = now.transaction === undefined && now.sent.length === 0;
        const names = last !== undefined && (a.instrumented.resendable === true || !unableToLand(live, last)) ? last : undefined;
        let v: VerifyResponse;
        try {
          v = await settling.verify(a.payment.payload, a.payment.requirements);
        } catch (e) {
          await release(a, now.fence, search);
          const entry = { ...about(a), event: "settle-error" };
          return names === undefined ? unexpectedSettle(log, entry, e) : withheld(a, names, entry, e);
        }
        if (!v.isValid) {
          const refused = refusedAtSettle(v, a.network);
          const reason = settleReason(v.invalidReason ?? "invalid_payload");
          if (names !== undefined) {
            await release(a, now.fence, search);
            return withheld(a, names, { ...about(a), event: "refusal-withheld", reason });
          }
          if (!now.submitted || !unnamed || namedBeforeSent(a)) {
            await release(a, now.fence, search);
            return refused;
          }
          // The claim was given to the class before and its row names nothing: the check may refuse the submission's own
          // transaction, landed since this repeat's read. The read is made again, and decides.
          const after = await readChain(a, { search: search.search ?? now.search, transaction: now.transaction });
          if (after.outcome === "final") return byFinalRead(a, after, now.sent, now.submitted, true, now.fence, now.payer, now.claimed, undefined, atHead);
          const then = after.answer;
          await release(a, now.fence, learnt(then).search === undefined ? search : learnt(then));
          const landed = landedAt(then);
          if (landed !== undefined) return withheld(a, landed, { ...about(a), event: "refusal-withheld", reason });
          return unexpectedSettle(log, { ...about(a), event: "claim-unread", reason: then.reason, refused: reason });
        }
        return submit(a, now.payer, now.sent, now.claimed, search.search ?? now.search, now.fence, now.submitted ? { names, unnamed, atHead } : undefined);
      }
      await release(a, now.fence, search);
      const landed = landedAt(live);
      if (landed !== undefined) return pending(landed, a.network);
      if (now.transaction !== undefined) return pending(now.transaction, a.network);
      return unexpectedSettle(log, { ...about(a), event: "claim-unread", reason: live.reason });
    }

    /**
     * A later message the record does not hold (`Instrumented.unrecorded`): what the kind declares, the fee budget, then
     * the class's check and its settle, each time it is sent, the settle only where the request's wait leaves time for
     * it. Its answer is the class's; nothing is stored.
     */
    async function unrecorded(a: Attempt): Promise<SettleAnswer | SettleResponse> {
      const excluded = declared(a.kind, a.module, a.payment, a.instrumented, "settle");
      if (excluded !== undefined) return failed(excluded, "", a.network);
      if (gated(a.module, a.payment)) {
        let spent: boolean;
        try {
          spent = await inTime(fees.spent(a.network, Date.now()), a.deadline);
        } catch (e) {
          return unexpectedSettle(log, { ...about(a), event: "store-call-failed", call: "fee" }, e);
        }
        if (spent) return failed("fee_budget_spent", "", a.network);
      }
      const v = await settling.verify(a.payment.payload, a.payment.requirements);
      if (!v.isValid) return failed(settleReason(v.invalidReason ?? "invalid_payload"), "", a.network);
      // As for a claim: nothing is given to the class's settle once the request's wait has no time left for it.
      if (a.waitUntil - performance.now() <= 0) {
        return unexpectedSettle(log, { ...about(a), event: "settle-deadline-passed", before: "submission", settleWaitMs });
      }
      let s: SettleResponse;
      try {
        s = await settling.settle(a.payment.payload, a.payment.requirements);
      } catch (e) {
        return unexpectedSettle(log, { ...about(a), event: "settle-error" }, e);
      }
      if (s.transaction !== "") void countFee(a, s.transaction);
      return s;
    }

    /**
     * For a claim this attempt holds, where its module names its transactions before it sends them
     * (`RecordNeeds.resend`): each transaction the row holds is given to the module, which sends what it signed again
     * where the chain could still take it, or a replacement of it at the same nonce, which it names first
     * (`Core.naming`) by the write that holds only while the row's fencing number is still this attempt's; one the chain
     * shows can never land is taken out of the row, and where a success was given on it at the head, that success is
     * withdrawn (`success-withdrawn` in the operator log), so that no success stands on it; the next success for the claim
     * states it in `extra.supersedes`. The row as it then stands, naming the transaction the record's row
     * names (its last naming write, or, where the one it named was taken out, the last left), so that the read and the
     * pending answer that follow are of that one. A failure leaves the transaction in the row, and goes to the log.
     */
    async function resent(a: Attempt, row: Row): Promise<Row> {
      const needs = a.module.record;
      if (needs.resend === undefined || row.sent.length === 0) return row;
      let sent = [...row.sent];
      // What the record's row names, as each write below leaves it: `naming` names the transaction it keeps; `unsent`
      // takes one out and, where the row named it, names the last left.
      let named = row.transaction;
      const takenOut = (transaction: string) => {
        sent = sent.filter((h) => !sameTransaction(h, transaction));
        if (named !== undefined && sameTransaction(named, transaction)) named = sent.at(-1);
      };
      // Each transaction the module names on this repeat, before it sends it: counted against the fee budget once it is
      // sent, as a class's transaction is, at its bound until the chain shows what it paid.
      const toCount: string[] = [];
      const keep = async (transaction: string): Promise<() => Promise<void>> => {
        let kept: boolean;
        try {
          kept = await inTime(record.naming(a.network, a.key, row.fence, transaction), a.deadline);
        } catch (e) {
          log({ ...about(a, { transaction }), event: "store-call-failed", call: "naming" }, e);
          throw e;
        }
        if (!kept) {
          log({ ...about(a, { transaction }), event: "claim-taken-before-send" });
          throw new FencedOut();
        }
        if (!sent.some((h) => sameTransaction(h, transaction))) sent.push(transaction);
        named = transaction;
        toCount.push(transaction);
        return async () => {
          try {
            if (await inTime(record.unsent(a.network, a.key, row.fence, transaction), Infinity)) takenOut(transaction);
          } catch (e) {
            log({ ...about(a, { transaction }), event: "store-call-failed", call: "unsent" }, e);
          }
        };
      };
      for (const t of row.sent) {
        let fate: "gone" | "kept";
        try {
          fate = await inSubmission.run(keep, () => needs.resend!(a.payment, t, { deadline: a.waitUntil }));
        } catch (e) {
          log({ ...about(a, { transaction: t }), event: "resend-failed" }, e);
          continue;
        }
        if (fate !== "gone") continue;
        try {
          if (!(await inTime(record.unsent(a.network, a.key, row.fence, t), a.deadline))) {
            // Another settle took the claim since this one did: the row is its own.
            log({ ...about(a, { transaction: t }), event: "claim-taken", call: "unsent" });
            for (const n of toCount) void countFee(a, n);
            return row;
          }
        } catch (e) {
          log({ ...about(a, { transaction: t }), event: "store-call-failed", call: "unsent" }, e);
          continue;
        }
        log({ ...about(a, { transaction: t }), event: "named-transaction-retired" });
        // A success given on it at the head no longer stands: the module shows it can never pay the payment.
        const given = givenOf(row);
        if (given !== undefined && sameTransaction(given, t)) log({ ...about(a, { transaction: t }), event: "success-withdrawn", shown: "gone" });
        takenOut(t);
      }
      for (const t of toCount) void countFee(a, t);
      const same = (x: string | undefined, y: string | undefined) => (x === undefined ? y === undefined : y !== undefined && sameTransaction(x, y));
      if (sent.length === row.sent.length && sent.every((h, i) => sameTransaction(h, row.sent[i]!)) && same(named, row.transaction)) return row;
      const { transaction: _named, ...rest } = row;
      return { ...rest, sent, ...(named === undefined ? {} : { transaction: named }) };
    }

    /**
     * Whether a held claim's identical signed payment may be sent again at all: where the form's nonce is single-use and
     * the instrument is not named by the digest of its signed payment, or where the module's read shows whether a
     * message keyed by its digest landed (`Instrumented.resendable`). Other instruments named by a digest are decided by
     * `unsentOnce`.
     */
    function resendable(i: Instrumented): boolean {
      return i.resendable === true || (i.nonce === "single-use" && i.instrument.by !== "digest");
    }

    /**
     * Whether a held claim the read shows live is sent again as signed: it may be (`resendable`); the read shows nothing
     * of it landed, a `below-mark` or `agreement-unshown` answer naming a transaction showing one that landed
     * (`landedAt`); and the module reads the payment's own validity open from the chain's state
     * (`RecordNeeds.validity`). The read's reason is
     * asked nothing more: a read that cannot prove the value unconsumed (`absence-unproven`, `search-incomplete`,
     * `not-found`) leaves a dropped payment that is still valid to be sent again, and the identical signed payment lands
     * once whatever is sent. A module that gives no validity, or a read of it that fails, which goes to the operator log,
     * sends nothing.
     */
    async function stillTaken(a: Attempt, live: LiveAnswer): Promise<boolean> {
      if (!resendable(a.instrumented) || live.state !== "pending") return false;
      if (landedAt(live) !== undefined) return false;
      const validity = a.module.record.validity;
      if (validity === undefined || a.waitUntil - performance.now() <= 0) return false;
      try {
        return (await validity.call(a.module.record, a.payment, { deadline: a.waitUntil })) === "open";
      } catch (e) {
        log({ ...about(a), event: "read-failed", call: "validity" }, e);
        return false;
      }
    }

    /**
     * Whether a held claim's module names every transaction before it sends it (`Core.naming`, with
     * `RecordNeeds.resend`) and the row, as this repeat took it, names none: then nothing of the claim was ever sent,
     * so it may be submitted again. The repeat that takes a name back on the node's evidence (`resent`) does not submit:
     * it judges the row as it took it. The next repeat finds the row naming none and submits it again, so a name is taken
     * back only where the module shows the transaction can never land. Only for a claim named by its digest, the claims
     * such a module names before sending: a payment keyed by its own nonce (an escrow's hold) is given to the class
     * unnamed, so a row naming none says nothing of what was sent for it.
     */
    function unnamed(a: Attempt, row: Row): boolean {
      return a.module.record.resend !== undefined && a.instrumented.instrument.by === "digest" && row.sent.length === 0 && row.transaction === undefined;
    }

    /**
     * Whether a held claim named by its digest, whose read shows it not landed, may be given to the class again: only
     * where its module names every transaction before it is sent (`landsOnce`), and either none was sent for the claim
     * (it was never given to the class, or the class refused or stopped before sending), or the read shows the
     * instrument open and the last transaction sent for it unable to land. A transaction that may still land is
     * answered pending, as for any other form.
     */
    function unsentOnce(i: Instrumented, row: Row, live: LiveAnswer): boolean {
      if (i.instrument.by !== "digest" || i.landsOnce !== true || live.state !== "pending") return false;
      const last = row.sent.at(-1);
      if (last === undefined) return row.transaction === undefined && (live.reason === "not-found" || live.reason === "instrument-live");
      return unableToLand(live, last);
    }

    /** Whether the read shows the instrument open and `transaction`, sent for it, unable to land. */
    function unableToLand(live: LiveAnswer, transaction: string): boolean {
      return live.state === "pending" && live.reason === "instrument-live" && live.transaction !== undefined && sameTransaction(live.transaction, transaction);
    }

    /** The transaction an instrument keyed by its transaction id names, which is known before it is sent. */
    function known(i: Instrumented): string | undefined {
      return i.instrument.by === "transaction" ? i.instrument.transaction : undefined;
    }

    /**
     * The answer where the record could not be read or written: the settler cannot know whether the payment was sent,
     * so it is pending where its transaction is known before it is sent, and the settler's own failure otherwise.
     */
    function unread(a: Attempt, e: unknown, call: string): SettleAnswer {
      const transaction = known(a.instrumented);
      if (transaction !== undefined) {
        log({ ...about(a), event: "store-call-failed", call }, e);
        return pending(transaction, a.network);
      }
      return unexpectedSettle(log, { ...about(a), event: "store-call-failed", call }, e);
    }

    async function verify(body: unknown): Promise<VerifyAnswer | VerifyResponse> {
      const r = readShape(body);
      if (typeof r === "string") return invalid(r);
      const network = r.paymentRequirements.network;
      const kind = kindAt(r);
      if (typeof kind === "string") return invalid(kind);
      const p = paymentOf(r);
      try {
        const m = route(kind.registration, p.payload, p.requirements);
        if (m.descriptor.verifyForbidden === true) return invalid("unsupported_scheme");
        const i = await m.record.instrument(p);
        if ("refused" in i) return { isValid: false, invalidReason: i.refused, ...(i.message === undefined ? {} : { invalidMessage: i.message }) };
        // A message the record does not hold (`Instrumented.unrecorded`) is judged by the class alone.
        if (i.unrecorded !== true) {
          let row: Row | undefined;
          try {
            row = await inTime(record.read(network, keyOf(i.instrument)), Infinity);
          } catch (e) {
            return invalid(unexpectedVerify(log, { event: "store-call-failed", network, call: "read" }, e));
          }
          if (row !== undefined) return invalid("invalid_transaction_state", row.payer);
        }
        const excluded = declared(kind, m, p, i, "verify");
        if (excluded !== undefined) return { isValid: false, invalidReason: excluded };
        if (gated(m, p)) {
          let spent: boolean;
          try {
            spent = await inTime(fees.spent(network, Date.now()), Infinity);
          } catch (e) {
            return invalid(unexpectedVerify(log, { event: "store-call-failed", network, call: "fee" }, e));
          }
          if (spent) return invalid("fee_budget_spent");
        }
        const v = await facilitator.verify(p.payload, p.requirements);
        if (!v.isValid || i.unrecorded === true) return v;
        let read: ChainRead;
        try {
          read = await m.record.read(p, { deadline: performance.now() + settleWaitMs });
        } catch (e) {
          log({ event: "read-failed", network, ...(v.payer === undefined ? {} : { payer: v.payer }) }, e);
          return v;
        }
        return read.outcome === "final" ? invalid("invalid_transaction_state", v.payer) : v;
      } catch (e) {
        return invalid(unexpectedVerify(log, { event: "verify-error", network }, e));
      }
    }

    async function settle(body: unknown): Promise<SettleAnswer | SettleResponse> {
      const deadline = performance.now() + settleWaitMs;
      const r = readShape(body);
      if (typeof r === "string") return failed(r, "", networkOf(body));
      const network = r.paymentRequirements.network as Network;
      const kind = kindAt(r);
      if (typeof kind === "string") return failed(kind, "", network);
      const payment = paymentOf(r);
      try {
        const module = route(kind.registration, payment.payload, payment.requirements);
        // The form's pure checks and the instrument, then the record, before anything reads the chain
        // or the clock, a published class's checks among them.
        const i = await module.record.instrument(payment);
        if ("refused" in i) return { ...failed(i.refused, "", network), ...(i.message === undefined ? {} : { errorMessage: i.message }) };
        const a: Attempt = {
          network,
          key: keyOf(i.instrument),
          kind,
          module,
          payment,
          instrumented: i,
          deadline,
          waitUntil: deadline - answerReserve(settleWaitMs),
        };
        if (i.unrecorded === true) return await unrecorded(a);
        let row: Row | undefined;
        try {
          row = await inTime(record.read(network, a.key), deadline);
        } catch (e) {
          return unread(a, e, "read");
        }
        if (row?.final === true) return answerFinal(a, row);
        // What the kind declares.
        const excluded = declared(kind, module, payment, i, "settle");
        if (excluded !== undefined) return failed(excluded, "", network);
        if (row !== undefined) return held(a, row);
        // The checks of /verify; where they refuse, the chain's read of the instrument. Only what the chain shows of
        // the signer's value is final here, never a lapse, which the read takes from the payload's own validity, and
        // the payload is not one the checks passed.
        const v = await settling.verify(payment.payload, payment.requirements);
        if (!v.isValid) {
          const read = await readChain(a, {});
          const lapsed = read.answer.state === "failed" && read.answer.reason === "instrument-unused";
          if (read.outcome === "final" && !lapsed) return byFinalRead(a, read, [], false, true, undefined, v.payer, undefined);
          // Another settle may have claimed the payment since the record was read, and sent it: its claim decides.
          let since: Row | undefined;
          try {
            since = await inTime(record.read(network, a.key), Infinity);
          } catch (e) {
            return unread(a, e, "read");
          }
          if (since !== undefined) return since.final ? answerFinal(a, since) : held(a, since);
          // The checks refuse a payment the read shows landed (its single-use value used by that transaction, not yet
          // final or not yet shown after its agreement): pending naming it, never a refusal of a payment that was made.
          const landed = read.outcome === "live" ? landedAt(read.answer) : undefined;
          if (landed !== undefined) {
            log({ ...about(a, { transaction: landed, ...(v.payer === undefined ? {} : { payer: v.payer }) }), event: "refusal-withheld", reason: settleReason(v.invalidReason ?? "invalid_payload") });
            return pending(landed, network);
          }
          return refusedAtSettle(v, network);
        }
        const claimed = Date.now();
        const transaction = known(i);
        let won: boolean;
        try {
          won = await inTime(
            record.claim(network, a.key, {
                pairing: i.pairing,
              ...(v.payer === undefined ? {} : { payer: v.payer }),
              ...(transaction === undefined ? {} : { transaction }),
              body: bodyOf(payment, i),
              now: claimed,
              holdMs: settleWaitMs,
            }),
            deadline,
          );
        } catch (e) {
          return unread(a, e, "claim");
        }
        if (!won) {
          const now = await inTime(record.read(network, a.key), deadline).catch(() => undefined);
          return watch(a, now ?? { pairing: i.pairing, claimed, heldUntil: claimed + settleWaitMs, final: false, sent: [], submitted: false, fence: 1 });
        }
        // The fee budget, the submission and the answer.
        return await submit(a, v.payer, transaction === undefined ? [] : [transaction], claimed, undefined, 1);
      } catch (e) {
        return unexpectedSettle(log, { event: "settle-error", network }, e);
      }
    }

    /** Answers before the body is read, and closes the connection, so that nothing more of the body is read. */
    function refuseUnread(req: IncomingMessage, res: ServerResponse, status: number, body: unknown, headers: object = {}): void {
      res.setHeader("connection", "close");
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v as string);
      sendJson(res, status, body);
      req.destroy();
    }

    async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
      if (credential !== undefined && !presents(req, credential)) {
        return refuseUnread(req, res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      }
      const path = (req.url ?? "").split("?")[0];
      if (path === "/supported") {
        if (req.method !== "GET") return sendJson(res, 405, { error: "method not allowed" });
        return sendJson(res, 200, supported());
      }
      if (path !== "/verify" && path !== "/settle") return sendJson(res, 404, { error: "not found" });
      if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
      const read = await readRequestJson(req, X402_REQUEST_MAX_BYTES);
      if (read !== undefined && "tooLarge" in read) {
        return refuseUnread(req, res, 413, { error: `the body is larger than ${X402_REQUEST_MAX_BYTES} bytes` });
      }
      if (read !== undefined && "left" in read) {
        // The client left before its body was complete: there is no one to answer, and nothing failed here to log.
        res.destroy();
        return;
      }
      if (path === "/verify") {
        if (read === undefined) return sendJson(res, 400, { isValid: false, invalidReason: "invalid_payload" });
        return sendJson(res, 200, await verify(read.json));
      }
      if (read === undefined) return sendJson(res, 400, failed("invalid_payload", "", ""));
      return sendJson(res, 200, await settle(read.json));
    }

    const server = createServer((req, res) => {
      handle(req, res).catch((e: unknown) => {
        log({ event: "request-error", path: (req.url ?? "").split("?")[0] }, e);
        if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
        else res.destroy();
      });
    });
    server.requestTimeout = settleWaitMs + 60_000;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });

    return {
      async close() {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
        for (const close of closers.reverse()) await close();
        stopSweep();
        await pool.end();
      },
    };
  } catch (e) {
    for (const close of closers.reverse()) await close().catch(() => {});
    stopSweep();
    await pool.end();
    throw e;
  }
}
