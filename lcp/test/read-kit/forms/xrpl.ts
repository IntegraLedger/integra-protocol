// The XRPL pairings' share of the read kit: each case of read-status.json made on a ledger of XRPL transactions,
// constructed and marked so, and run through the pairing's own `status`. A transaction of a case is a blob encoded by
// ripple-binary-codec, which the reader answers in its `tx` and `account_tx` calls; its hash is SHA-512Half over
// `TXN\0` and the blob (node:crypto), which names it in the answer. The instrument is the payer's `Sequence` 7; a
// transaction of the payer's that takes no instrument of the case takes a ticket. Positions are ledger indexes from
// 1000, and a search position's ledger is put back as the case's position. XRPL has one mark: the case's `final` is
// `validated`; its `included` and `safe` are `current`, a transaction the server answers in a ledger it has not validated, or a lapse read there, which is no mark. A case whose facts give
// no single-use value is a payer's account the validated ledger does not show (deleted), or, on `mpp/charge/xrpl`
// where the case meets nothing and its lookup is read whole, a payment presented by its hash alone that no lookup finds. The payment presented is
// the act's own signed body where the case states `presented` yes, and the same body with another `Fee` where it
// states no; the read always compares, and the kit holds `presented` only where a case states it. Where XRPL
// cannot hold a case's fact as the case states it, the case is made in the ledger's own spelling where the rule that
// decides it treats the two alike, named here and in the profiles: a Payment or a PaymentChannelCreate always names a
// `Destination`, so an act that names no account names another account than the payee's, which read-status rule 9
// answers alike. Only the payer's own account takes its sequence, so a case whose transaction that took the instrument
// another account signed cannot arise, and is declared (read-status rule 28). The latest
// validated ledger is the case's head where its facts give one (`through`), the payment's `LastLedgerSequence` set
// below it where the value lapsed at the final mark and above it otherwise, so that a `failed` answer states it, put
// back as the case's position, and a position given above it is above the head the server serves; a case that gives
// none keeps the ledgers it always had. The case's position is the position at issue its reference states (`position`,
// as `reference` takes it from the option, its hash the `ledger_hash` the server answers for that ledger, or another
// where the case gives the position under another hash): the issue ledger, from which the read searches, that ledger included, and against which it places a
// transaction (read-status rule 16). A case that gives no position is made with the option stating ledger 950, below
// every ledger the case names, but for the cases about a read with none (`start` `none`), whose reference states none.
// An agreement a case at coverage `none` states is the channel's reference's: its own transaction, a `Payment` whose
// `InvoiceID` carries H as its protocol writes it, the payer's or another account's, in the case's ledger at its index;
// or the case's ledger with its `ledger_hash`, which the server gives as stated, or another. A create the case places in
// a ledger before its agreement's is of a channel since closed, which the read finds in the payer's account_tx and names;
// of one the ledger shows, the read answers from the entry alone, naming none (the profile x402-upto-xrpl.md, rule 16).
// What moved is put back in the case's terms by asset (XRP is `A`, the issued currency `B`),
// account and transaction; a create deposits XRP alone, so a case's other asset on an opening or a channel is spelled
// as XRP of the case's amount, which read-status rule 10 answers alike, and put back as the case's asset. The form
// skips exactly the cases each pairing's profile declares inapplicable to the read kit (`declared`). The payer's account
// answers `account_info` at the ledger before the search's start too, as the read's proof of absence asks it (the profile
// x402-exact-xrpl.md, rule 15): as the case's ledger leaves the account there, Sequence 7, or 8 where a validated
// transaction at or before that ledger took the instrument, and one ticket for each validated transaction of the
// payer's from the search's start to the validated ledger that a ticket signs, so that the account moves by exactly
// what the listing holds and a search read whole proves absence; and, where the case's search proves no absence, one
// sequence number short, taken by a transaction the listing leaves out. Every
// case runs so, those whose search proves absence and those whose search proves none alike. `x402/upto/xrpl`'s channel
// is made as the stock session's is: the payment names the channel and its payer; the entry the ledger shows names the
// create as the transaction that last modified it, which the read looks up by its hash, and the payer's account_tx holds
// the create of a channel the ledger does not show.
import { createHash } from "node:crypto";
import { encode } from "ripple-binary-codec";
import { ReaderError } from "../../../src/evm.js";
import type { Act, Moved } from "../../../src/internal/read.js";
import { decodeBlob, signedBodyOf } from "../../../src/internal/xrpl.js";
import { isRefusal } from "../../../src/refusal.js";
import { chargeXrpl } from "../../../src/mpp-xrpl.js";
import { sessionXrpl, sessionXrplStock } from "../../../src/mpp-session-rails.js";
import { exactXrpl } from "../../../src/x402-exact-xrpl.js";
import { uptoXrpl } from "../../../src/x402-upto-xrpl.js";
import type { XrplLanded, XrplReader, XrplStatus } from "../../../src/xrpl.js";
import type { Arranged, CaseAnswer, CaseMark, DeclaredForm, Inapplicable, ReadCase } from "../form.js";
import { ACTS, answering, READ_STATUS } from "../harness.js";

const BASE = 1000;
const LLS = BASE + 50;
const NETWORK = "xrpl:1" as const;
const H = "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const LCP = `lcp:sha256:${H}`;
const PAYER = "r3sNTMefq5gsRumMYsNznnX6yzzxVH6dTC";
const PAYEE = "rpjfAeE3DeeHPFnN2PgGFW5YxnZFAjrEyN";
const OTHER = "rPPdduC9MRTrXZP1J7MQyEKKEYiFigWZ6Q";
const ELSEWHERE = "rfPaNmieF15VqV752Q8qAc6ugtkKhWsA2R";
const ISSUER = "rH9ESAdrFfDAZtCZGa7JiwNJfKnC6CmGFQ";
const X402_INVOICE = createHash("sha256").update(LCP, "utf8").digest("hex").toUpperCase();
const MPP_INVOICE = H.slice(2).toUpperCase();
const MEMO = Buffer.from(LCP, "utf8").toString("hex").toUpperCase();
const CHANNEL = createHash("sha256").update("the case's channel").digest("hex").toUpperCase();

type Form = "x402" | "mpp" | "memo" | "channel";

const txHash = (blob: string): string =>
  createHash("sha512")
    .update(Buffer.from(`54584E00${blob}`, "hex"))
    .digest()
    .subarray(0, 32)
    .toString("hex")
    .toUpperCase();
const nameHash = (name: string): string => createHash("sha256").update(`the case's ${name}`).digest("hex").toUpperCase();

/** The transaction a case's seen item is on XRPL, its blob, and the moved it is realized with. */
function blobOf(form: Form, s: ReadCase["facts"]["seen"][number], i: number, lls: number): { blob: string; delivered?: XrplLanded["delivered"] } {
  const account = s.party === "payer" ? PAYER : s.party === "payee" ? PAYEE : OTHER;
  const destination = s.account === "payee" ? PAYEE : ELSEWHERE;
  const m: Moved | undefined = s.moved?.[0];
  const drops = m?.amount ?? "1000000";
  const delivered: XrplLanded["delivered"] =
    m !== undefined && m.asset === "B" ? { currency: "USD", issuer: ISSUER, value: m.amount } : drops;
  const instrument = s.consumed
    ? { Sequence: 7 }
    : account === PAYER
      ? { Sequence: 0, TicketSequence: 100 + i }
      : { Sequence: 5 + i };
  const signing = { Fee: String(12 + i), Flags: 0, LastLedgerSequence: lls, SigningPubKey: `ED${"11".repeat(32)}`, TxnSignature: "22".repeat(64) };
  const otherForm = form === "x402" ? MPP_INVOICE : X402_INVOICE;
  let tx: Record<string, unknown>;
  if (form === "memo" || form === "channel") {
    tx = s.kind === "same"
      ? {
          TransactionType: "PaymentChannelCreate",
          Account: account,
          Destination: destination,
          Amount: drops,
          SettleDelay: 86400,
          PublicKey: `ED${"33".repeat(32)}`,
          ...(s.carries && form === "memo" ? { Memos: [{ Memo: { MemoData: MEMO } }] } : {}),
        }
      : { TransactionType: "Payment", Account: account, Destination: destination, Amount: drops, ...(s.carries ? { InvoiceID: MPP_INVOICE } : {}) };
  } else if (s.kind === "same" || s.carries) {
    tx = {
      TransactionType: "Payment",
      Account: account,
      Destination: destination,
      Amount: delivered,
      ...(s.carries ? { InvoiceID: s.kind === "same" ? (form === "x402" ? X402_INVOICE : MPP_INVOICE) : otherForm } : {}),
    };
  } else {
    tx = { TransactionType: "AccountSet", Account: account };
  }
  return { blob: encode({ ...tx, ...instrument, ...signing } as Parameters<typeof encode>[0]), delivered };
}

/**
 * Whether the case is made on `mpp/charge/xrpl` as a payment presented by its hash alone, which no lookup finds: no
 * value, nothing met or left undecoded, and the lookup read whole.
 */
const byHashOf = (form: Form, c: ReadCase): boolean =>
  form === "mpp" &&
  c.facts.value === undefined &&
  c.facts.seen.length === 0 &&
  (c.facts.undecoded ?? []).length === 0 &&
  c.facts.search.whole;

/**
 * The XRPL ledger a case states, a reader of it, the agreement its reference states, and the maps from its transactions
 * and marks back to the case's; `invoice`, the `InvoiceID` in which the agreement's own transaction carries H.
 */
function ledgerOf(form: Form, c: ReadCase, invoice: string = X402_INVOICE) {
  const f = c.facts;
  const lower: CaseMark = f.seen.find((s) => s.mark !== "final")?.mark ?? f.value?.mark ?? "included";
  const lapsedFinal = f.value?.lapsed === true && f.value.mark === "final";
  // The latest validated ledger: the case's head where its facts give one (`through`), so that a `failed` answer states
  // it and a position given above it is above the head the server serves; the payment's `LastLedgerSequence` set below
  // it where the value lapsed at the final mark, and above it otherwise.
  const validated = f.through !== undefined ? BASE + f.through : lapsedFinal ? LLS + 10 : LLS - 5;
  const lls = lapsedFinal ? validated - 10 : validated + 5;
  // The current ledger, which `account_info` names at `current`.
  const current = f.value?.lapsed === true ? lls + 15 : lls - 1;
  const names = new Map<string, string>();
  const landed: XrplLanded[] = [];
  const blobs = new Map<string, string>();
  const created = new Map<string, string>();
  f.seen.forEach((s, i) => {
    const { blob, delivered } = blobOf(form, s, i, lls);
    const hash = txHash(blob);
    names.set(hash, s.transaction);
    blobs.set(s.transaction, blob);
    const asset = s.moved?.[0]?.asset;
    if ((form === "memo" || form === "channel") && asset !== undefined) created.set(s.transaction, asset);
    landed.push({
      hash,
      validated: s.mark === "final",
      ...(s.position === undefined ? {} : { ledgerIndex: BASE + s.position }),
      ...(s.index === undefined ? {} : { index: Number(s.index) }),
      result: s.result === "succeeded" ? "tesSUCCESS" : "tecUNFUNDED_PAYMENT",
      blob,
      ...(form === "x402" || form === "mpp" ? (s.result === "succeeded" ? { delivered: delivered! } : {}) : {}),
      ...(form === "channel" ? { createdChannels: [CHANNEL] } : {}),
    });
  });
  // The agreement's own transaction, where the case states one its ledger holds.
  const a = c.agreement;
  let agreed: XrplLanded | undefined;
  if (form === "channel" && a?.transaction !== undefined && a.at !== undefined) {
    const blob = encode({
      TransactionType: "Payment",
      Account: a.signer === "other" ? OTHER : PAYER,
      Destination: PAYEE,
      Amount: "1",
      ...(a.carries === false ? {} : { InvoiceID: invoice }),
      Sequence: 6,
      Fee: "12",
      Flags: 0,
      SigningPubKey: `ED${"11".repeat(32)}`,
      TxnSignature: "22".repeat(64),
    } as Parameters<typeof encode>[0]);
    agreed = {
      hash: txHash(blob),
      validated: (a.mark ?? "final") === "final",
      ledgerIndex: BASE + a.at,
      ...(a.index === undefined ? {} : { index: a.index }),
      result: "tesSUCCESS",
      blob,
      delivered: "1",
    };
  }
  for (const u of f.undecoded ?? []) {
    const hash = nameHash(u.transaction);
    names.set(hash, u.transaction);
    landed.push({ hash, validated: true, ...(u.at === undefined ? {} : { ledgerIndex: BASE + u.at }), result: "tesSUCCESS", blob: "00" });
  }
  landed.sort((a, b) => (a.ledgerIndex ?? 0) - (b.ledgerIndex ?? 0));
  const history = f.history;
  const created0 = landed.find((l) => l.createdChannels !== undefined);
  const fail = (): never => {
    if (f.unreadable === "transport") throw new ReaderError("transport");
    if (f.unreadable === "unparseable") throw new ReaderError("malformed");
    throw new ReaderError("too-large");
  };
  // A channel since closed where its create is not validated, or lies in a ledger before the agreement's.
  const channelShown =
    form === "channel" && f.seen.length > 0 && f.seen.every((s) => s.mark === "final" && !(a?.at !== undefined && s.position !== undefined && s.position < a.at));
  // The payer's account before the search's start, the ledger before the issue ledger (`issueOf`), as the case's ledger
  // leaves it: Sequence 7, the instrument, or 8 where a validated transaction at or before that ledger took it; and one
  // ticket for each transaction of the payer's that a ticket signs and the listing holds validated from the issue
  // ledger to the validated ledger, each of which takes one. Where the case's search proves no absence, the account took
  // one more sequence number than the listing shows: the listing leaves one of the payer's transactions out.
  const before = issueOf(c) - 1;
  const unproven = unprovenOf(c);
  const counted = (s: ReadCase["facts"]["seen"][number]): boolean =>
    s.mark === "final" && s.position !== undefined && BASE + s.position > before && BASE + s.position <= validated;
  const ticketed = f.seen.filter((s) => !s.consumed && s.party === "payer" && counted(s)).length;
  const takenBefore = f.seen.some((s) => s.consumed && s.mark === "final" && s.position !== undefined && BASE + s.position <= before);
  // The ledger each read names: `validated`, `current`, or the index of one.
  const at = (ledger: "validated" | "current" | number): number => (ledger === "validated" ? validated : ledger === "current" ? current : ledger);
  const reader: XrplReader = {
    network: f.unreadable === "chain-mismatch" ? "xrpl:0" : NETWORK,
    server: async () => {
      if (f.unreadable !== undefined && f.unreadable !== "chain-mismatch") fail();
      return { validated, completeLedgers: history ? `${BASE - 100}-${validated}` : `${BASE - 100}-${BASE - 60}` };
    },
    // A transaction by its hash: on a channel, the create its entry names, or the agreement's; otherwise none the server
    // finds.
    tx: async (h) =>
      (form === "channel" ? [...landed, ...(agreed === undefined ? [] : [agreed])].find((l) => l.hash === h && (l === agreed || l.createdChannels !== undefined)) : undefined) ?? {
        notFound: true,
        searchedAll: f.search.whole,
      },
    // The hash of a ledger: of the one the case's agreement settled by, as the case states it; otherwise of the issue
    // ledger, the hash the reference states, but where the case gives the position under another.
    ledger: async (index) =>
      a?.at !== undefined && index === BASE + a.at
        ? { ledgerIndex: index, hash: a.hash === "other" ? nameHash("another ledger") : AGREED_HASH }
        : { ledgerIndex: index, hash: f.start === "mismatch" ? nameHash("another ledger") : ISSUE_HASH },
    // Only the payer's account holds the case's transactions and its instrument: a read of any other account's
    // `account_tx` meets nothing, its `account_info` finds no account, and its ticket is absent.
    accountTx: async (account, range) => ({
      transactions: account === PAYER ? landed : [],
      min: range.min,
      max: f.search.whole ? range.max : BASE + (f.search.at ?? 0) - 1,
    }),
    accountInfo: async (account, ledger) => {
      const v = f.value;
      const index = at(ledger);
      if (v === undefined || account !== PAYER) return { notFound: true, ledgerIndex: index };
      if (index === before) return { sequence: (takenBefore ? 8 : 7) - (unproven ? 1 : 0), tickets: ticketed, ledgerIndex: index };
      if (index === validated) return { sequence: v.consumed && v.mark === "final" ? 8 : 7, tickets: 0, ledgerIndex: validated };
      if (index !== current) return { notFound: true, ledgerIndex: index };
      if (v.head !== undefined) return { sequence: v.head.consumed ? 8 : 7, tickets: 0, ledgerIndex: current };
      if (v.mark !== "final" || v.consumed) return { sequence: v.consumed ? 8 : 7, tickets: 0, ledgerIndex: current };
      return { notFound: true, ledgerIndex: current };
    },
    ticket: async (account) => ({ present: account === PAYER, ledgerIndex: validated }),
    // The channel's entry names its create as the transaction that last modified it.
    channel: async (id) =>
      channelShown && id === CHANNEL && created0 !== undefined
        ? { account: PAYER, destination: PAYEE, amount: "1000000", previousTxn: created0.hash, previousLedger: created0.ledgerIndex ?? validated }
        : { notFound: true, ledgerIndex: validated },
  };
  const others = (c.query.others ?? []).map((o) =>
    "transaction" in o
      ? {
          transaction: (
            [...names].find(([, n]) => n === o.transaction)?.[0] ?? nameHash(String(o.transaction))
          ).toLowerCase(),
        }
      : o,
  );
  const query = {
    act: undefined as unknown as Act,
    finality: "validated" as const,
    ...(c.query.search === undefined ? {} : { search: { ledger: BASE + c.query.search } }),
    ...(others.length === 0 ? {} : { others }),
  };
  const name = (t: string): string => names.get(t.toUpperCase()) ?? t;
  const movedBack = (m: readonly Moved[] | undefined): readonly Moved[] | undefined =>
    m?.map((x) => ({
      asset:
        x.asset === "XRP"
          ? (created.get(name(x.transaction ?? "")) ?? "A")
          : x.asset === `USD:${ISSUER}`
            ? "B"
            : x.asset,
      amount: x.amount,
      to: x.to === PAYEE ? "payee" : x.to === ELSEWHERE ? "elsewhere" : x.to,
      ...(x.transaction === undefined ? {} : { transaction: name(x.transaction) }),
      ...(x.place === undefined ? {} : { place: x.place }),
    }));
  const back = (answer: XrplStatus): CaseAnswer => {
    const a = { ...answer } as Record<string, unknown>;
    delete a["signer"];
    delete a["authority"];
    if (typeof a["transaction"] === "string") a["transaction"] = name(a["transaction"] as string);
    if (a["moved"] !== undefined) a["moved"] = movedBack(a["moved"] as readonly Moved[]);
    if (typeof a["position"] === "number") a["position"] = (a["position"] as number) - BASE;
    // The head a `failed` answer is proven to is a ledger index, put back as the case's position is.
    if (answer.state === "failed") a["through"] = answer.through - BASE;
    // The search position is an `XrplCursor`; the case states its ledger alone, the transaction it carries being the
    // read's own way back to what an earlier call found.
    if (answer.state === "pending" && answer.search !== undefined) a["search"] = answer.search.ledger - BASE;
    if (a["finality"] === "validated") a["finality"] = "final";
    else if (a["finality"] === "current") a["finality"] = lower;
    if (Array.isArray(a["undecoded"])) a["undecoded"] = (a["undecoded"] as string[]).map(name);
    a["foreign"] = answer.foreign.map((x) => {
      const m = movedBack(x.moved);
      return {
        transaction: name(x.transaction),
        reason: x.reason,
        ...(x.position === undefined ? {} : { position: x.position - BASE }),
        ...(m === undefined ? {} : { moved: m }),
      };
    });
    return a as unknown as CaseAnswer;
  };
  // The agreement the reference states, as `reference` takes it from the option.
  const agreement =
    a === undefined
      ? {}
      : a.transaction !== undefined
        ? { agreement: { transaction: agreed?.hash ?? nameHash(a.transaction) }, h: H }
        : { agreement: { position: { number: BASE + a.at!, hash: AGREED_HASH } } };
  return { reader, query, back, blobs, lls, agreement };
}

/** The signed body of a blob of the case's ledger, `Fee` changed where the payment presented differs from it. */
async function bodyOf(blob: string, differs: boolean): Promise<string> {
  const d = await decodeBlob(blob);
  if (isRefusal(d)) throw new Error("a blob of the case's ledger does not decode");
  const body = await signedBodyOf(differs ? { ...d.tx, Fee: "999" } : d.tx);
  if (body === undefined) throw new Error("a body of the case's ledger does not encode");
  return body;
}

/**
 * The issue ledger of a case's reference: the case's position where it gives one, and otherwise ledger 950, below every
 * ledger the case names.
 */
const issueOf = (c: ReadCase): number => (c.position === undefined ? BASE - 50 : BASE + c.position);

/** Whether the case's search, read whole, proves no absence. */
const unprovenOf = (c: ReadCase): boolean => c.coverage === "full" && c.facts.search.whole && c.facts.search.proven !== true;

/** Whether the case is about a read with no position at issue, whose reference states none. */
const noneOf = (c: ReadCase): boolean => c.facts.start === "none";

/** A `ledger_hash` in rippled's spelling, the hash of the case's issue ledger as its reference states it. */
const ISSUE_HASH = createHash("sha256").update("the case's issue ledger").digest("hex").toUpperCase();
/** The `ledger_hash` of the ledger a case's agreement settled by. */
const AGREED_HASH = createHash("sha256").update("the ledger the case's agreement settled by").digest("hex").toUpperCase();

/**
 * A presented payment's reference on the case's ledger: the payer's instrument, Sequence 7, and its signed body, that of
 * the act whose `presented` the case states; or, on a payment presented by its hash alone, its hash; and the position at
 * issue, the issue ledger (`issueOf`), and on a channel the agreement, as `reference` takes them from the option.
 */
async function refOf(form: Form, c: ReadCase, blobs: ReadonlyMap<string, string>, lls: number, agreement: object) {
  const position = noneOf(c) ? {} : { position: { number: issueOf(c), hash: ISSUE_HASH } };
  if (form === "channel") return { network: NETWORK, channel: CHANNEL, payer: PAYER, payee: PAYEE, ...position, ...agreement };
  const base = { network: NETWORK, transaction: nameHash("presented payment"), h: H, payee: PAYEE, ...position };
  if (byHashOf(form, c)) return base;
  const stating = c.facts.seen.find((s) => s.presented !== undefined);
  const body = stating === undefined ? "" : await bodyOf(blobs.get(stating.transaction)!, stating.presented === "no");
  return { ...base, signed: { account: PAYER, sequence: 7, lastLedgerSequence: lls, body } };
}

/** Where each XRPL pairing's profile states the cases it declares inapplicable to the read kit. */
const STATED: { readonly [f in Form]: string } = {
  x402: "the profile x402-exact-xrpl.md, rule 16",
  mpp: "the profile mpp-charge-xrpl.md, rule 9",
  memo: "the profile mpp-session-hedera-solana-xrpl.md, clause 3",
  channel: "the profile mpp-session-hedera-solana-xrpl.md, clause 3",
};

const NOT_FOUND =
  "`not-found`, since the payment carries the signed transaction, so the read holds its sequence number or ticket " +
  "(`account_info`, `ledger_entry`)";
const FAILED_CASE = "at coverage none, with no agreement stated, the named transaction's failed result";
const BOTH_CASE = "at coverage none, one transaction that holds both the agreement and the payment";
const BOTH = `*${BOTH_CASE}*, since a channel's create is no \`Payment\`, the one transaction that carries an agreement`;
const CHANNELS =
  `on the stock session's channel, \`instrument-live\`, \`instrument-unused\`, \`transaction-failed\` and *${FAILED_CASE}*, ` +
  "since a create whose metadata creates the channel's entry has landed and succeeded";
const UPTO_CHANNEL =
  `on \`x402/upto/xrpl\`'s channel, \`instrument-live\`, \`instrument-unused\`, \`transaction-failed\` and *${FAILED_CASE}*, ` +
  "since a create whose metadata creates the channel's entry has landed and succeeded";
const BELOW_CASE = "an act read at the finality asked for, below the final mark";
const BELOW = `*${BELOW_CASE}*, since a seller names \`validated\` alone`;
const EACH_CASE = "each transfer of what moved is named by its transaction and its place in it";
const EACH =
  `*${EACH_CASE}*, since each transaction the read takes holds one transfer, a \`Payment\` delivering one amount to its ` +
  "one `Destination` and a `PaymentChannelCreate` making one deposit";
const ZERO_CASES = ["a payment act carrying H that transferred zero", "an act carrying H that transferred zero"] as const;
const SIGNER_CASES = ["a transaction at the position given counts as before it", "a transaction that consumed the value at or before the position given"] as const;
const SIGNER =
  `*${SIGNER_CASES[0]}* and the cases opening *${SIGNER_CASES[1]}*, since only the payer's own account takes its ` +
  "sequence number or ticket: no transaction another account signed consumes it, and one of the payer's that carries H " +
  "is the act on an agreement and on a payment a foreign item `other-account`";
const ZERO =
  `*${ZERO_CASES[0]}* and *${ZERO_CASES[1]}*, since a \`Payment\` of zero is malformed, a partial payment that delivers ` +
  "nothing does not succeed, and a `PaymentChannelCreate` of zero is malformed too";

/** Every case whose name opens with `words`, on both acts, stated by `stated`; words that open no case throw. */
const byWords = (words: string, stated: string): Inapplicable[] => {
  const found = READ_STATUS.cases.filter((c) => c.case.startsWith(words));
  if (found.length === 0) throw new Error(`no case of read-status.json opens with "${words}"`);
  return found.map((c) => ({ case: c.case, stated }));
};

/** One statement for each case and act, the first that names it. */
function once(list: readonly Inapplicable[]): Inapplicable[] {
  const out: Inapplicable[] = [];
  const taken = new Set<string>();
  for (const d of list) {
    const acts = (d.acts ?? ACTS).filter((a) => !taken.has(`${d.case}\u0000${a}`));
    for (const a of acts) taken.add(`${d.case}\u0000${a}`);
    if (acts.length > 0) out.push({ ...d, acts });
  }
  return out;
}

/** The cases a form's profile declares inapplicable to the read kit, as its pairing's entry in the profile states them. */
function declared(form: Form, where: string = STATED[form], channels: string = CHANNELS): Inapplicable[] {
  const at = (text: string): string => `${where}: ${text}`;
  const coverageFull = form !== "channel";
  return once([
    ...(form === "x402" || form === "memo" ? answering("not-found", at(NOT_FOUND)) : []),
    ...(form === "channel" ? ["instrument-live", "instrument-unused", "transaction-failed"].flatMap((r) => answering(r, at(channels))) : []),
    ...byWords(BELOW_CASE, at(BELOW)),
    ...byWords(EACH_CASE, at(EACH)),
    ...(coverageFull ? ZERO_CASES.flatMap((w) => byWords(w, at(ZERO))) : []),
    ...(coverageFull ? SIGNER_CASES.flatMap((w) => byWords(w, at(SIGNER))) : []),
    ...(coverageFull ? [] : byWords(FAILED_CASE, at(channels))),
    ...(coverageFull ? [] : byWords(BOTH_CASE, at(BOTH))),
  ]);
}

/** Why the case cannot be made on the form's ledger, by the fact its profile states, or undefined where it can. */
function cannot(form: Form, c: ReadCase, act: Act): string | undefined {
  if (c.query.finality !== "final" && c.expect[act].state === "settled") return "a query names `validated` alone, XRPL's one mark";
  if (c.case.startsWith(EACH_CASE)) return "each transaction the read takes holds one transfer, its place the whole transaction";
  if (form !== "channel" && SIGNER_CASES.some((w) => c.case.startsWith(w))) return "only the payer's own account takes its sequence number or ticket";
  const want = c.expect[act];
  const reason = "reason" in want ? want.reason : undefined;
  if ((form === "x402" || form === "memo") && reason === "not-found") {
    return "the payment carries the signed transaction, so the read holds its sequence number or ticket";
  }
  if (form === "channel" && (reason === "instrument-live" || reason === "instrument-unused" || c.facts.seen.some((s) => s.result === "failed"))) {
    return "a create whose metadata makes the channel's entry has landed and succeeded";
  }
  if (c.case.startsWith(BOTH_CASE)) return "a channel's create is no Payment, the one transaction that carries an agreement";
  if (form === "channel") return undefined;
  if (ZERO_CASES.some((w) => c.case.startsWith(w))) return "no act of these pairings transfers zero and succeeds";
  return undefined;
}

function formOf(form: Form, subject: DeclaredForm["form"]["subject"], status: (ref: never, reader: XrplReader, query: never) => Promise<XrplStatus>) {
  // The payment and opening reads hold the position at issue to the ledger by its hash, and give the position a search
  // read whole reached; the channel's read, at coverage `none`, does neither.
  return {
    subject,
    ...(form === "channel" ? {} : { ties: true as const, reached: true as const }),
    arrange: (c: ReadCase, act: Act): Arranged | { inapplicable: string } => {
      const why = cannot(form, c, act);
      if (why !== undefined) return { inapplicable: why };
      const { reader, query, back, blobs, lls, agreement } = ledgerOf(form, c, subject === "x402/upto/xrpl" ? X402_INVOICE : MPP_INVOICE);
      // A payment presented by its hash alone, read with no position, is asked by its hash over no range: no search.
      const unsearched = byHashOf(form, c) && noneOf(c);
      return {
        run: async () => back(await status((await refOf(form, c, blobs, lls, agreement)) as never, reader, { ...query, act } as never)),
        ...(unsearched ? { searched: false as const } : {}),
      };
    },
  };
}

export const forms: readonly DeclaredForm[] = [
  { form: formOf("x402", "x402/exact/xrpl", exactXrpl.status as never), inapplicable: declared("x402") },
  { form: formOf("mpp", "mpp/charge/xrpl", chargeXrpl.status as never), inapplicable: declared("mpp") },
  { form: formOf("memo", "mpp/session/xrpl", sessionXrpl.status as never), inapplicable: declared("memo") },
  { form: formOf("channel", "mpp/session/xrpl/stock", sessionXrplStock.status as never), inapplicable: declared("channel") },
  {
    form: formOf("channel", "x402/upto/xrpl", uptoXrpl.status as never),
    inapplicable: declared("channel", "the profile x402-upto-xrpl.md, rule 18", UPTO_CHANNEL),
  },
];
