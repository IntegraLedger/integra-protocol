// The form of x402/exact/stellar/precondition: each case of read-status.json arranged as a Stellar RPC (a constructed
// fixture) and read through the pairing's own `status`. A transaction of the case is a transaction whose one operation
// is the buyer's `transfer`, built from x402-exact-stellar-precondition.json's signed envelope: one that carries H holds
// the signed-payload precondition of H and its entry's nonce; one of another kind holds H with another nonce; one the
// payee signed holds the payload under the payee's key, and one another account signed under a stranger's; one that
// consumed the value is signed over the reference's nonce, and one that did not over another; one whose signed message
// differs from the one presented has another expiration ledger. A transaction that succeeded emits one `transfer`
// event from the buyer for each transfer of what moved, its place the event's index; one included with a failed result
// emits none, as on Stellar, so the search does not meet it. A search held at a position is an events index that
// answers below the latest ledger; an item it could not decode is an event whose topics do not decode. A case that gives
// the position above the head the RPC serves has its latest closed ledger at the case's head (`through`). Positions are
// ledger 100 + the case's number, at application order 1, and come back as the case's number; the mark `finalized`
// comes back as `final`. Each transaction's memo is the SHA-256 of its name, and the RPC names it, as a node does, by the
// hash of its envelope. The case's position is the position at issue its reference states (`position`, as `reference`
// takes it from the option, its hash the one the RPC answers for that ledger, or another where the case gives the
// position under another hash): the issue ledger, from which the read searches, that ledger included, and against which it places a
// transaction (read-status rule 16). A case that gives no position is made with the option stating ledger 100, the
// first the RPC holds, at which no transaction of the case lies; the cases about a read with none are those of a read
// with no means to read the value, which are declared. The RPC lists every event of the case's ledger, those before the ledger a search
// asks from among them, so that a case whose act or consumer lies before its position runs as it states it; a Stellar
// RPC lists none before the ledger asked, and no act answering an option lies before its issue ledger.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, StrKey, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { ScValWire, TransactionEnvelopeWire } from "@stellar/stellar-sdk/xdr";
import { ReaderError } from "../../../src/evm.js";
import type { Act } from "../../../src/internal/read.js";
import { PASSPHRASE, stellarPosition, type StellarQuery, type StellarReader, type StellarRef } from "../../../src/stellar.js";
import { exactStellarPrecondition } from "../../../src/x402-exact-stellar.js";
import type { Arranged, CaseAnswer, CaseSeen, DeclaredForm, Inapplicable, ReadCase } from "../form.js";
import { ACTS, READ_STATUS, answering, giving, opening } from "../harness.js";

const V = JSON.parse(readFileSync(new URL("../../../vectors/x402-exact-stellar-precondition.json", import.meta.url), "utf8"));
const PROFILE = "x402-exact-stellar-precondition.md, The read kit";

// ── The declarations, transcribed from the profile's statement (rule 21 there).

const MARK = `${PROFILE}: one mark, finalized, a transaction in a closed ledger, which is final and the latest head`;
const FAILED_NONCE = `${PROFILE}: a FAILED result consumes no nonce`;
const HOLDS = `${PROFILE}: every read holds the single-use value, the nonce, read by its search read through`;
const PLACED = `${PROFILE}: every transaction the read meets is in a closed ledger, at its position P`;
const BY_SEARCH = `${PROFILE}: the nonce is read only by the search read through`;
const COUNTED = `${PROFILE}: the nonce is counted unconsumed only by the search, which proves no absence; such a case is pending absence-unproven or search-incomplete`;
const UNPROVEN = `${PROFILE}: the search rests on the event listing and proves no absence; such a case is pending absence-unproven`;

/** The cases at coverage full whose answer on the act is a `failed` the search, proving no absence, never gives. */
const UNPROVEN_REASONS = new Set(["instrument-unused", "instrument-consumed", "transaction-failed", "before-position"]);
const unproven: Inapplicable[] = READ_STATUS.cases.flatMap((c): Inapplicable[] => {
  if (c.coverage !== "full") return [];
  const acts = ACTS.filter((a) => c.expect[a].state === "failed" && "reason" in c.expect[a] && UNPROVEN_REASONS.has(c.expect[a].reason));
  return acts.length === 0 ? [] : [{ case: c.case, acts, stated: UNPROVEN }];
});

/** Each case and act stated once: the first statement that names it. */
function once(lists: readonly (readonly Inapplicable[])[]): Inapplicable[] {
  const out: Inapplicable[] = [];
  for (const d of lists.flat()) {
    for (const act of d.acts ?? ACTS) {
      if (out.some((o) => o.case === d.case && (o.acts ?? ACTS).includes(act))) continue;
      out.push({ case: d.case, acts: [act], stated: d.stated });
    }
  }
  return out;
}

const DECLARED: readonly Inapplicable[] = once([
  answering("below-mark", MARK),
  answering("transaction-failed", FAILED_NONCE),
  opening("a failed result that consumed the value", FAILED_NONCE),
  opening("the payer's own transaction with a failed result that consumed the value", FAILED_NONCE),
  answering("not-found", HOLDS),
  opening("an act read at the finality asked for, below the final mark", MARK),
  opening("a value unconsumed at the final mark and consumed at the latest head", MARK),
  opening("a value whose validity passed, unconsumed at the final mark and consumed at the latest head", MARK),
  opening("a read that did not read the value at the latest head", MARK),
  opening("a read with no means to read the single-use value", HOLDS),
  opening("an act the read cannot place against the position given", PLACED),
  opening("an item the search could not decode that gives no position", PLACED),
  opening("a value read consumed whose transaction the search has not found", BY_SEARCH),
  answering("instrument-live", COUNTED),
  opening("an item the caller gave by its transaction holds no search though the read cannot decode it", BY_SEARCH),
  unproven,
]);

// ── The ledger.

const BASE = 100;
const ledgerOf = (n: number): number => BASE + n;
/** A ledger hash in Stellar's spelling, the hash of the case's issue ledger as its reference states it. */
const ISSUE_HASH = createHash("sha256").update("the case's issue ledger").digest("hex");
const positionOf = (n: number): string => stellarPosition(ledgerOf(n), 1) as string;
const numberOf = (p: string): number => Number(BigInt(p) >> 32n) - BASE;
const sha256 = (name: string): Buffer => createHash("sha256").update(name).digest();
/** A transaction's hash, as a node names it: the hash of its envelope on the test network (stellar-sdk's `Transaction.hash`). */
const hashOfEnvelope = (envelope: string): string => Buffer.from(TransactionBuilder.fromXDR(envelope, PASSPHRASE["stellar:testnet"]).hash()).toString("hex");
const key = (seed: number): Keypair => Keypair.fromRawEd25519Seed(Buffer.alloc(32, seed));
const BUYER = key(5);
const PAYEE = key(4);
const STRANGER = key(9);
const ELSEWHERE = key(10);
const ASSETS: Record<string, string> = { A: V.fixed.asset, B: StrKey.encodeContract(Buffer.alloc(32, 7)) };
const REF: StellarRef = V.build.expectReference;
const NONCE = BigInt(REF.nonce);
const H = Buffer.from(V.fixed.H.slice(2), "hex");

const account = (k: Keypair): ScValWire => ({ type: 18, address: { type: 0, accountId: { type: 0, ed25519: k.rawPublicKey() } } });
const sym = (s: string): string => xdr.ScVal.fromXdrObject({ type: 15, sym: new xdr.XdrString(s) }).toXdr("base64");

/** The envelope of a transaction of the case, its memo the SHA-256 of its name, so that each is its own. */
function envelopeOf(s: CaseSeen, payeeAccount: string): string {
  const env = xdr.TransactionEnvelope.fromXdr(V.build.expectEnvelope, "base64").toXdrObject() as TransactionEnvelopeWire;
  if (env.type !== 2) throw new Error("not a v1 envelope");
  const op = env.v1.tx.operations[0]!.body;
  if (op.type !== 24 || op.invokeHostFunctionOp.hostFunction.type !== 0) throw new Error("not an invocation");
  const entry = op.invokeHostFunctionOp.auth[0]!;
  if (entry.credentials.type !== 1 || entry.rootInvocation.function.type !== 0) throw new Error("not an address entry");
  // The built envelope pays the payee: another recipient is written only where the case names one.
  const to = s.account === "payee" ? (payeeAccount === BUYER.publicKey() ? BUYER : null) : ELSEWHERE;
  if (to !== null) {
    for (const args of [op.invokeHostFunctionOp.hostFunction.invokeContract.args, entry.rootInvocation.function.contractFn.args]) {
      args[1] = account(to);
    }
  }
  const nonce = s.consumed ? NONCE : NONCE + 1n;
  entry.credentials.address.nonce = nonce;
  if (s.presented === "no") entry.credentials.address.signatureExpirationLedger -= 1;
  const signer = s.party === "payee" ? PAYEE : s.party === "other" ? STRANGER : BUYER;
  const payload = Buffer.alloc(40);
  H.copy(payload, 0);
  payload.writeBigInt64BE(s.kind === "other" ? nonce + 7n : nonce, 32);
  if (env.v1.tx.cond.type !== 2) throw new Error("no precondition");
  env.v1.tx.cond.v2.extraSigners = s.carries ? [{ type: 3, ed25519SignedPayload: { ed25519: signer.rawPublicKey(), payload } }] : [];
  env.v1.tx.memo = { type: 3, hash: sha256(s.transaction) };
  return xdr.TransactionEnvelope.fromXdrObject(env).toXdr("base64");
}

interface Tx {
  readonly hash: string;
  readonly ledger: number;
  readonly status: "SUCCESS" | "FAILED";
  readonly envelope: string;
}
interface Ev {
  readonly id: string;
  readonly ledger: number;
  readonly txHash: string;
  readonly contractId: string;
  readonly topic: readonly string[];
  readonly value: string;
}

function arrange(c: ReadCase, act: Act): Arranged | { inapplicable: string } {
  const declared = DECLARED.find((d) => d.case === c.case && (d.acts ?? ACTS).includes(act));
  if (declared !== undefined) return { inapplicable: declared.stated };
  const f = c.facts;
  const payeeOnly = f.seen.length > 0 && f.seen.every((s) => s.party === "payee");
  const payee = payeeOnly ? BUYER.publicKey() : PAYEE.publicKey();
  // The issue ledger: the case's position, or, where it gives none, the RPC's first ledger.
  const issued = c.position === undefined ? BASE : ledgerOf(c.position);
  const ref = { ...REF, payee, position: { number: issued, hash: ISSUE_HASH } };
  // Each transaction the case sees is named by the hash of its envelope, as a node names it; a name no answer gives the
  // bytes of (an item the search cannot decode, or a transaction the query names that the ledger does not hold) by the
  // SHA-256 of the name.
  const envelopes = new Map(f.seen.map((s) => [s.transaction, envelopeOf(s, payee)] as const));
  const names = new Map<string, string>();
  const name = (n: string): string => {
    const envelope = envelopes.get(n);
    const h = envelope === undefined ? sha256(n).toString("hex") : hashOfEnvelope(envelope);
    names.set(h, n);
    return h;
  };
  const txs = new Map<string, Tx>();
  const events: Ev[] = [];
  for (const s of f.seen) {
    const hash = name(s.transaction);
    const ledger = ledgerOf(s.position ?? 0);
    txs.set(hash, { hash, ledger, status: s.result === "succeeded" ? "SUCCESS" : "FAILED", envelope: envelopes.get(s.transaction)! });
    if (s.result !== "succeeded") continue;
    const moved = s.moved ?? [{ asset: "A", amount: "1", to: s.account === "payee" ? "payee" : "elsewhere" }];
    moved.forEach((m, k) => {
      const place = typeof m.place === "number" ? m.place : k;
      const to = m.to === "payee" ? (payeeOnly ? BUYER : PAYEE) : ELSEWHERE;
      events.push({
        id: `${(BigInt(stellarPosition(ledger, 1) as string) + 1n).toString().padStart(19, "0")}-${String(place).padStart(10, "0")}`,
        ledger,
        txHash: hash,
        contractId: ASSETS[m.asset] ?? ASSETS["A"]!,
        topic: [sym("transfer"), xdr.ScVal.fromXdrObject(account(BUYER)).toXdr("base64"), xdr.ScVal.fromXdrObject(account(to)).toXdr("base64")],
        value: nativeToScVal(BigInt(m.amount), { type: "i128" }).toXDR("base64"),
      });
    });
  }
  for (const u of f.undecoded ?? []) {
    const ledger = ledgerOf(u.at ?? 0);
    const hash = name(u.transaction);
    events.push({ id: `${(BigInt(stellarPosition(ledger, 1) as string) + 1n).toString().padStart(19, "0")}-0000000000`, ledger, txHash: hash, contractId: ASSETS["A"]!, topic: ["AAAA", "AAAA"], value: "AAAA" });
  }
  events.sort((a, b) => a.id.localeCompare(b.id));
  const lapsed = f.value?.lapsed === true;
  // The latest closed ledger: the case's head where it gives the position above it, so that the RPC has not reached it.
  const latest = f.start === "above-head" && f.through !== undefined ? ledgerOf(f.through) : lapsed ? REF.expiration + 1 : REF.expiration - 1;
  // A search held at a position: the events index answers through the ledger below it.
  const indexed = f.search.whole || f.search.at === undefined ? latest : ledgerOf(f.search.at) - 1;
  // An RPC whose history does not reach the issue ledger, the search's start, where the case shows none.
  const oldest = !f.history && f.value === undefined ? issued + 1 : BASE;
  const fail = (): never => {
    if (f.unreadable === "too-large") throw new ReaderError("too-large");
    throw new Error("transport");
  };
  const reader: StellarReader = {
    passphrase: async () => (f.unreadable === "chain-mismatch" ? PASSPHRASE["stellar:pubnet"] : PASSPHRASE["stellar:testnet"]),
    latestLedger: async () => {
      if (f.unreadable === "transport" || f.unreadable === "too-large") fail();
      return f.unreadable === "unparseable" ? ({ sequence: "x" } as never) : { sequence: latest };
    },
    ledgerHash: async () => (f.start === "mismatch" ? sha256("another ledger").toString("hex") : ISSUE_HASH),
    transaction: async (hash) => {
      const t = txs.get(hash);
      return t === undefined
        ? { status: "NOT_FOUND", oldestLedger: oldest, latestLedger: latest }
        : { status: t.status, envelopeXdr: t.envelope, ledger: t.ledger, applicationOrder: 1, oldestLedger: oldest, latestLedger: latest };
    },
    events: async (q) => ({
      events: events.filter((e) => e.ledger <= Math.min(q.toLedger, indexed)),
      oldestLedger: oldest,
      latestLedger: indexed,
    }),
  };
  const others = (c.query.others ?? []).map((o) =>
    "transaction" in o ? { transaction: name(o.transaction) } : { ref: { ...ref, authDigest: `0x${"00".repeat(32)}` } },
  );
  const query = {
    act,
    finality: "finalized" as const,
    ...(c.query.search === undefined ? {} : { search: { position: positionOf(c.query.search) } }),
    ...(others.length === 0 ? {} : { others }),
  };
  const back = (h: string): string => names.get(h) ?? h;
  const movedBack = (m: readonly { asset: string; amount: string; to: string; transaction?: string; place?: number | string }[]) =>
    m.map((x) => ({
      asset: Object.entries(ASSETS).find(([, v]) => v === x.asset)?.[0] ?? x.asset,
      amount: x.amount,
      to: x.to === ELSEWHERE.publicKey() ? "elsewhere" : "payee",
      ...(x.transaction === undefined ? {} : { transaction: back(x.transaction) }),
      ...(x.place === undefined ? {} : { place: Number(String(x.place).slice(20)) }),
    }));
  return {
    run: async () => {
      const a = (await exactStellarPrecondition.status(ref, reader, query as StellarQuery)) as unknown as Record<string, unknown> & {
        foreign: { transaction: string; reason: string; position?: string }[];
      };
      const { signer: _s, ...rest } = a;
      const out: Record<string, unknown> = { ...rest };
      if (typeof a["transaction"] === "string") out["transaction"] = back(a["transaction"]);
      if (typeof a["finality"] === "string") out["finality"] = "final";
      if (typeof a["position"] === "string") out["position"] = numberOf(a["position"]);
      const search = a["search"] as { position?: unknown } | undefined;
      if (search !== undefined && typeof search.position === "string") out["search"] = numberOf(search.position);
      if (Array.isArray(a["undecoded"])) out["undecoded"] = (a["undecoded"] as string[]).map(back);
      if (Array.isArray(a["moved"])) out["moved"] = movedBack(a["moved"] as never);
      out["foreign"] = a.foreign.map((x) => ({
        transaction: back(x.transaction),
        reason: x.reason,
        ...(x.position === undefined ? {} : { position: numberOf(x.position) }),
      }));
      return out as unknown as CaseAnswer;
    },
  };
}


// A search read through gives the last position of the latest closed ledger it read, which is final
// (x402-exact-stellar-precondition.md, rule 15).
export const forms: readonly DeclaredForm[] = [
  { form: { subject: "x402/exact/stellar/precondition", arrange, reached: true, ties: true }, inapplicable: DECLARED },
];
