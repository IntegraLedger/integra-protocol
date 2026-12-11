// The read kit's form of x402/exact/aptos: each case at coverage none arranged on a constructed Aptos REST endpoint (no
// node was read), its committed transaction the vector's real mainnet answer (x402-exact-aptos.json, fixed.committed,
// with its constructed deposit events and changes) under the case's version, hash and result, read through the
// pairing's own `status`; the answer is put back in the case's terms. The case's positions are ledger versions. The
// case's position is the position at issue its reference states, under the hash the node gives the block that holds
// it; a case that gives no position states version 0, and one whose read has no position (`start` `none`) states none.
// The ledger's latest version, and the version each account answer is read at, is the head the case's read reached
// (`through`), else the highest position the case names, so that a case whose position is above the final head the
// reader serves runs through a node that has not reached it. An agreement the case states is the reference's: the case's
// position for it, the last version of its block, which the node names under the hash stated or another; or an Aptos
// transaction, which the read never shows. The form skips exactly the cases the profile's rule 13
// declares.
import { readFileSync } from "node:fs";
import { exactAptos, type AptosCommitted, type AptosReader, type AptosRef } from "../../../src/aptos.js";
import type { Act } from "../../../src/internal/read.js";
import type { CaseAnswer, DeclaredForm, Inapplicable, ReadCase } from "../form.js";
import { answering, opening } from "../harness.js";

const V = JSON.parse(readFileSync(new URL("../../../vectors/x402-exact-aptos.json", import.meta.url), "utf8"));
const COMMITTED: AptosCommitted = V.fixed.committed;
const { transaction: _hint, ...REF } = V.V4.status[0].ref as AptosRef;
const ENTRY = "the profile x402-exact-aptos.md, rule 13: declared inapplicable to the read kit";
/** The hash the reference's position states, the one the node gives the block that holds it: the vector's version 7351070000's. */
const HASH: `0x${string}` = V.V4.blocks["7351070000"];
/** The hash of the block the case's agreement settled by, and an Aptos transaction stated as one. */
const AGREED_HASH = `0x${"b2".repeat(32)}` as const;
const AGREED_TX = `0x${"a1".repeat(32)}`;

export const DECLARED: readonly Inapplicable[] = [
  ...answering("below-mark", `${ENTRY} (below-mark: one mark, a committed transaction is final)`),
  ...answering("not-found", `${ENTRY} (not-found, since the read reads the account's sequence number)`),
];

export const STATED: readonly Inapplicable[] = [
  {
    case: "at coverage none, a lookup read whole beside an item the search could not decode: search-incomplete, not not-found",
    stated: "the profile x402-exact-aptos.md, rule 13 (the read takes no search at coverage none, so it meets no item it cannot decode)",
  },
  ...opening(
    "at coverage none, with no position given, a lookup that does not find the transaction",
    "the profile x402-exact-aptos.md, rule 13 (a lookup that finds nothing at the number is followed by the read of the account's sequence number, with or without a position, so the read always holds the single-use value)",
  ),
  ...opening("at coverage none, the agreement's own transaction below the final mark", `${ENTRY} (below-mark: one mark, a committed transaction is final)`),
  // The cases an agreement's own transaction decides; those that leave it unshown run.
  ...[
    "at coverage none, one transaction that holds both the agreement and the payment",
    "at coverage none, the agreement's own transaction, the transaction the reference names",
    "at coverage none, the agreement's own transaction in the block of the transaction the reference names, before it",
    "at coverage none, the agreement's own transaction in the block of the transaction the reference names, after it",
  ].flatMap((words) => opening(words, "the profile x402-exact-aptos.md, rule 13 (no pairing carries H in a transaction an Aptos payer signs, so the read shows no agreement stated as one)")),
];

/** The case's transaction as a committed answer: the real one under the case's hash, version and result. */
function committed(s: ReadCase["facts"]["seen"][number]): AptosCommitted {
  const hash = "0x" + Buffer.from(s.transaction.padEnd(32, "\u0000")).toString("hex");
  return { ...COMMITTED, hash, version: String(s.position ?? 0), success: s.result === "succeeded", ...(s.result === "succeeded" ? {} : { events: [], changes: [] }) };
}

async function run(c: ReadCase, act: Act): Promise<CaseAnswer> {
  const f = c.facts;
  const at = f.seen.find((s) => s.consumed);
  const names = new Map<string, string>();
  const found = at === undefined ? undefined : committed(at);
  if (found !== undefined) names.set(found.hash, at!.transaction);
  const after = BigInt(c.position ?? 0);
  const head = BigInt(f.through ?? Math.max(c.position ?? 0, ...f.seen.map((s) => s.position ?? 0)));
  const expiry = BigInt(REF.expiresAt) * 1_000_000n;
  const lapsed = f.value?.lapsed ?? true;
  const floor = f.history ? 0n : after + 1n;
  // The block that holds a version: that of the version the case's agreement settled by, under the hash it states, or
  // another where the case says so; any other under the hash the reference's position states, held to the ledger.
  const agreedAt = c.agreement?.transaction === undefined && c.agreement?.at !== undefined ? BigInt(c.agreement.at) : undefined;
  const blockHash = (version: bigint): `0x${string}` => (version === agreedAt ? (c.agreement?.hash === "other" ? HASH : AGREED_HASH) : HASH);
  const reader: AptosReader = {
    network: REF.network,
    async ledger() {
      return { chainId: 1, timestampUsecs: expiry, ledgerVersion: head };
    },
    async byHash() {
      return null;
    },
    async bySequence() {
      return found ?? { notFound: true, timestampUsecs: expiry, oldestVersion: floor };
    },
    async account() {
      const n = BigInt(REF.sequenceNumber) + (f.value?.consumed === true ? 1n : 0n);
      return { sequenceNumber: n, ledgerVersion: head, timestampUsecs: lapsed ? expiry : expiry - 1_000_000n, oldestVersion: floor };
    },
    async block(version) {
      return { hash: blockHash(version), lastVersion: version };
    },
  };
  const stated = c.agreement;
  const agreement: AptosRef["agreement"] = stated === undefined ? undefined : stated.transaction !== undefined ? { transaction: AGREED_TX } : { position: { number: BigInt(stated.at!), hash: AGREED_HASH } };
  const ref: AptosRef = { ...REF, ...(f.start === "none" ? {} : { position: { number: after, hash: blockHash(after) } }), ...(agreement === undefined ? {} : { agreement }) };
  const a = await exactAptos.status(ref, reader, { act, finality: "committed" as const });
  const out: Record<string, unknown> = { ...a, foreign: a.foreign.map((x) => ({ ...x, transaction: names.get(x.transaction) ?? x.transaction })) };
  if ("transaction" in a && a.transaction !== undefined) out["transaction"] = names.get(a.transaction) ?? a.transaction;
  if ("position" in a && a.position !== undefined) out["position"] = Number(a.position);
  if ("finality" in a && a.finality === "committed") out["finality"] = "final";
  if ("through" in a && a.through !== undefined) out["through"] = Number(a.through);
  if ("search" in a && a.search !== undefined) out["search"] = Number(a.search);
  return out as unknown as CaseAnswer;
}

const inapplicable = [...DECLARED, ...STATED];

export const forms: readonly DeclaredForm[] = [
  {
    form: {
      subject: "x402/exact/aptos",
      arrange: (c, act) => {
        const stated = inapplicable.find((d) => d.case === c.case && (d.acts === undefined || d.acts.includes(act)));
        return stated !== undefined ? { inapplicable: stated.stated } : { run: () => run(c, act) };
      },
    },
    inapplicable,
  },
];
