// The read kit's form for x402/exact/casper: each case of read-status.json arranged on a constructed Casper node (the
// item of the reference's `(from, nonce)` in the asset's `used_nonces`, set from one block; that block's executed
// transactions, a page each; the newest block and its timestamp) and read by exactCasper.status, its answer put back in
// the case's terms. A case is arranged with its facts as written, or in the ledger's own spelling where the rule that
// decides it treats the two alike, and says why; the cases the profile x402-exact-casper.md declares inapplicable
// (rule 22) are skipped, and a case the read cannot meet that the profile does not declare runs as written and fails.
import { exactCasper, type CasperBlockCall, type CasperCursor, type CasperReader, type CasperStatus } from "../../../src/casper.js";
import { agreementValue, type AtrHash } from "../../../src/core.js";
import { ReaderError } from "../../../src/evm.js";
import type { Act, Moved } from "../../../src/internal/read.js";
import type { CaseAnswer, DeclaredForm, Inapplicable, ReadCase } from "../form.js";
import { answering, READ_STATUS } from "../harness.js";

const NETWORK = "casper:casper-test";
const PKG = "dd".repeat(32);
const OTHER_PKG = "0d".repeat(32);
const PAYER = `00${"aa".repeat(32)}`;
const PAYEE = `00${"bb".repeat(32)}`;
const OTHER = `01${"cc".repeat(32)}`;
const ELSEWHERE = `00${"ee".repeat(32)}`;
const H: AtrHash = `0x${"5a".repeat(32)}`;
/**
 * The hash the reference's position states, under which the node serves that block: casper-test's block 4000's
 * (x402-exact-casper.json's C4.blocks); and another, block 4300's, which it serves it under where the case gives the
 * position under another hash.
 */
const BLOCK_HASH = "43cef62633c91f9c02424595aad2a4c9747621eee5f9d4adfaa6777e1fdaafc7";
const OTHER_HASH = "d1bf53bd9d59c4d3093e7c7e52ad983b1731f0db7ecd7a58dc2275e94d9097dd";
const VALID_BEFORE = 2_000_000_000n;
const BASE = 1000n;
const HEAD = BASE + 50n;
const TX: Record<string, string> = {
  t1: "11".repeat(32),
  t2: "22".repeat(32),
  setter: "33".repeat(32),
  filler: "44".repeat(32),
  u1: "55".repeat(32),
  u2: "66".repeat(32),
  c1: "77".repeat(32),
};
const CASE_TX = Object.fromEntries(Object.entries(TX).map(([k, v]) => [v, k]));

/** A call of the block that set the item: its signer, which of H's two values its nonce is, and what it moved. */
interface Spec {
  readonly tx: keyof typeof TX;
  readonly from: "payer" | "payee" | "other";
  readonly value: "own" | "other";
  readonly to?: "payee" | "elsewhere";
  readonly amount?: string;
  readonly entry?: "transfer_with_authorization" | "receive_with_authorization" | "cancel_authorization";
  readonly error?: boolean;
  /** The node gives the call without its `from`: an item the read cannot decode. */
  readonly undecoded?: boolean;
  /** The call is on another token package than the option's asset, which sets no item the read reads. */
  readonly pkg?: "other";
}

/** A case's arrangement on the node. */
interface Setup {
  /** The case position of the block from which the item is set; null where it is never set. */
  readonly setFrom: number | null;
  /** Where the item is never set, the case position of a block that holds `calls` all the same. */
  readonly callsAt?: number;
  /** Whether the newest block's timestamp is at or past `validBefore`. */
  readonly lapsed?: boolean;
  /** The block's first page. */
  readonly calls?: readonly Spec[];
  /** Its second page. */
  readonly more?: readonly Spec[];
  /** Eight pages more after it, the most a call reads, with the call that set the item on the last. */
  readonly overflow?: boolean;
  /** The caller resumes a search position: the height below the newest block that an earlier read found unset. */
  readonly resume?: boolean;
  /** Where the payment presented differs, in its amount, from the call that set the item. */
  readonly presentedDiffers?: boolean;
  /** The lowest height the node serves, as a case position. */
  readonly lowest?: number;
  /** The node answers that it does not serve the item's state at the newest block it has executed. */
  readonly stateGap?: boolean;
  /** The newest block the node has executed, as a case position, where the case gives the head its read reached. */
  readonly head?: number;
  /** The node serves the block at the position given under another hash than the reference states. */
  readonly mismatch?: boolean;
  readonly fault?: "transport" | "too-large" | "unparseable" | "chain-mismatch";
}

const setter: Spec = { tx: "setter", from: "payer", value: "own", to: "payee" };
const own = (tx: Spec["tx"], to: "payee" | "elsewhere", amount?: string): Spec => ({ tx, from: "payer", value: "own", to, ...(amount === undefined ? {} : { amount }) });
const undecoded = (tx: Spec["tx"]): Spec => ({ tx, from: "payer", value: "own", to: "payee", undecoded: true });

/** Each case's arrangement, by its name in read-status.json. */
const SETUPS: Record<string, Setup> = {
  "a payment act carrying H that transferred zero to the payee's account is the act, with what it moved": { setFrom: 10, calls: [own("t1", "payee", "0")] },
  "an act carrying H that transferred to another account and consumed the single-use value: instrument-consumed for a payment, settled for an agreement": {
    setFrom: 10, calls: [own("t1", "elsewhere", "5")],
  },
  "an act carrying H that transferred zero to another account and consumed the single-use value": { setFrom: 10, calls: [own("t1", "elsewhere", "0")] },
  // On Casper every executed authorization names its `to` and sets the item, so an act of the payer's that names no
  // account and consumes nothing cannot arise; the nearest is its transfer to another account in a block read in part.
  "an act carrying H that names no account and consumed nothing: a foreign item for a payment, settled for an agreement": {
    setFrom: 10, calls: [own("t1", "elsewhere")], overflow: true,
  },
  "an act the option's payee signed is a foreign item on either act": { setFrom: 10, calls: [{ tx: "t1", from: "payee", value: "own", to: "payee" }], overflow: true },
  "an act carrying H under another account's signature is a foreign item": { setFrom: 10, calls: [{ tx: "t1", from: "other", value: "own", to: "payee" }], overflow: true },
  // The payer's authorization under the act's own nonce on another package is the act whatever asset it moved (profile
  // rule 16): it sets that package's item, not the asset's, so the item the read reads is set by no call the block shows.
  "a payment act carrying H that moved another asset and amount to the payee's account is the act, with what it moved": {
    setFrom: 10, calls: [{ tx: "t1", from: "payer", value: "own", to: "payee", amount: "7", pkg: "other" }],
  },
  // The second act is the payer's authorization under the nonce on another package, in the same block after the first.
  "a second act of the payer that meets every test, beside the one answered settled, is named in no answer": {
    setFrom: 10, calls: [own("t1", "payee"), { tx: "t2", from: "payer", value: "own", to: "payee", pkg: "other" }],
  },
  "an act the caller gave as another act under the same H is never settled on: a foreign item where it consumed nothing": {
    setFrom: 10, calls: [{ tx: "t1", from: "payer", value: "other", to: "payee" }], overflow: true,
  },
  "an act of another pairing or kind carrying H is a foreign item": { setFrom: 10, calls: [{ tx: "t1", from: "payer", value: "other", to: "payee" }], overflow: true },
  "a transaction for which two reasons hold is named by the first": { setFrom: 10, calls: [{ tx: "t1", from: "payee", value: "other", to: "payee" }], overflow: true },
  // Both executed with an error_message, which rolls back and leaves the item unset, so the read of the item at the
  // newest block answers before any block is read.
  "transactions carrying H with a failed result, the payer's own and one the payee signed, are no foreign items": {
    setFrom: null,
    callsAt: 10,
    calls: [{ ...own("t1", "payee"), error: true }, { tx: "t2", from: "payee", value: "own", to: "payee", error: true }],
  },
  "the settled act's answer names every foreign item beside it": {
    setFrom: 10, calls: [own("t1", "payee"), { tx: "t2", from: "payee", value: "own", to: "payee" }],
  },
  "an act at or before the position given is settled: an act decides before any failure reason": { setFrom: 3, calls: [own("t1", "payee")] },
  "an act after the position given is settled": { setFrom: 6, calls: [own("t1", "payee")] },
  // A node whose newest executed block is the head the case's read reached, below the position given.
  "a position given above the final head the reader serves: search-incomplete, with range left, never failed": {
    setFrom: null, lapsed: true, head: 4,
  },
  // A node that serves the block at the position given under another hash than the reference states.
  "a position given whose block the reader serves under another hash, no act found: position-mismatch, never failed": { setFrom: null, lapsed: true, mismatch: true },
  "a position given whose block the reader serves under another hash, an act carrying H found: settled": { setFrom: 6, calls: [own("t1", "payee")], mismatch: true },
  "at coverage full, instrument-consumed waits for the search for H to be read whole": { setFrom: 10, calls: [own("t1", "elsewhere")], overflow: true },
  "a failed result that left the value unconsumed, its validity not passed: instrument-live": { setFrom: null },
  // The item read unset past `validBefore`, read to its end: the read of one package's nonces proves no absence.
  "the validity passed with the value unconsumed and the search for H read whole through a listing that proves no absence: absence-unproven, never instrument-unused":
    { setFrom: null, lapsed: true },
  "a search narrowed to one asset, payee, token or single-use value, read to its end, proves no absence: absence-unproven": { setFrom: null, lapsed: true },
  "a value read consumed whose transaction the search has not found is never failed and never not-found": { setFrom: 10, calls: [] },
  "instrument-live is answered before search-incomplete": { setFrom: null, resume: true },
  // The read holds the nonce, so it states no absence; the node that does not serve the item's state at the newest block
  // it has executed shows no history, and the read establishes nothing, `history-gap`. With no position given, an item
  // set at the lowest height the node serves is no such case: it answers `search-incomplete` (profile rule 14).
  "absence without the history shown is history-gap": { setFrom: null, stateGap: true },
  "a read that established nothing: transport": { setFrom: 10, fault: "transport" },
  "a read that established nothing: unparseable": { setFrom: 10, fault: "unparseable" },
  "a read that established nothing: too-large": { setFrom: 10, fault: "too-large" },
  "a read that established nothing: chain-mismatch": { setFrom: 10, fault: "chain-mismatch" },
  "a search that met an item it cannot decode and found nothing else that decides: search-incomplete, read on past the item, which it names": {
    setFrom: 10, calls: [undecoded("u1")],
  },
  "the answer names every item the search could not decode in its range, reading on past each": {
    setFrom: 10, calls: [undecoded("u1")], more: [undecoded("u2")],
  },
  "the search's range left to read and an item it could not decode before its end: at the position the search reached, past the item": {
    setFrom: 10, calls: [undecoded("u1")], overflow: true,
  },
  "an item the caller gave that the read cannot decode, beside one it did not give: search-incomplete, naming the one not given alone": {
    setFrom: 10, calls: [undecoded("u1")], more: [undecoded("u2")], lapsed: true,
  },
  "an act the search found is settled, whatever items it could not decode": { setFrom: 10, calls: [undecoded("u1"), own("t1", "payee")] },
  "an act whose signed message differs in a member from the payment presented is settled all the same: presented no": {
    setFrom: 10, calls: [own("t1", "payee", "5")], presentedDiffers: true,
  },
};

const height = (position: number): bigint => BASE + BigInt(position);
/** The newest block the setup's node has executed. */
const headOf = (s: Setup): bigint => (s.head === undefined ? HEAD : height(s.head));

/** The amount of the call that sets the item in the setup, which the payment presented names unless it differs. */
const presentedAmount = (s: Setup): string =>
  [...(s.calls ?? []), ...(s.more ?? [])].find((x) => x.from === "payer" && x.value === "own" && x.error !== true)?.amount ?? "1";

/** The node of a setup, for the act's nonce and its other value. */
function nodeOf(s: Setup, nonce: AtrHash, other: AtrHash): CasperReader {
  const block = s.setFrom === null ? undefined : height(s.setFrom);
  const callsBlock = block ?? (s.callsAt === undefined ? undefined : height(s.callsAt));
  const lowest = height(s.lowest ?? 0);
  const head = headOf(s);
  const call = (c: Spec): CasperBlockCall => {
    const made = callWhole(c);
    if (c.undecoded !== true) return made;
    const { from: _, ...args } = made.args;
    return { ...made, args };
  };
  const callWhole = (c: Spec): CasperBlockCall => ({
    transaction: TX[c.tx]!,
    executed: true,
    blockHeight: callsBlock ?? null,
    error: c.error === true ? "User error: 1" : null,
    packageHash: c.pkg === "other" ? OTHER_PKG : PKG,
    entryPoint: c.entry ?? "transfer_with_authorization",
    args: {
      from: c.from === "payer" ? PAYER : c.from === "payee" ? PAYEE : OTHER,
      ...(c.entry === "cancel_authorization"
        ? {}
        : { to: c.to === "elsewhere" ? ELSEWHERE : PAYEE, value: BigInt(c.amount ?? "1"), validAfter: 0n, validBefore: VALID_BEFORE }),
      nonce: Buffer.from((c.value === "own" ? nonce : other).slice(2), "hex"),
    },
  });
  // Another account's authorization on another package under a nonce of its own: a call that carries nothing of H's.
  const filler: CasperBlockCall = {
    ...callWhole(setter),
    transaction: TX["filler"]!,
    packageHash: OTHER_PKG,
    args: { ...callWhole(setter).args, from: ELSEWHERE, nonce: Buffer.from("11".repeat(32), "hex") },
  };
  const pages: CasperBlockCall[][] = [(s.calls ?? []).map(call), ...(s.more === undefined ? [] : [s.more.map(call)])];
  if (s.overflow === true) {
    for (let i = 0; i < 7; i++) pages.push([filler]);
    pages.push(s.calls?.some((c) => c.from === "payer" && c.value === "own" && c.error !== true) === true ? [filler] : [call(setter)]);
  }
  const fail = async (): Promise<void> => {
    if (s.fault === "transport" || s.fault === "too-large") throw new ReaderError(s.fault);
  };
  return {
    network: s.fault === "chain-mismatch" ? "casper:casper" : NETWORK,
    async transaction(hash) {
      await fail();
      return pages.flat().find((c) => c.transaction === hash) ?? null;
    },
    async head() {
      await fail();
      if (s.fault === "unparseable") return { height: "1050", timestamp: 0n } as never;
      return { height: head, timestamp: s.lapsed === true ? VALID_BEFORE * 1000n : (VALID_BEFORE - 600n) * 1000n };
    },
    async lowest() {
      await fail();
      return lowest;
    },
    async nonceUsed(asset, from, n, at) {
      await fail();
      if (at < lowest || at > head || (s.stateGap === true && at === head)) return null;
      const item = asset === PKG && from === PAYER && Buffer.from(n).toString("hex") === nonce.slice(2);
      return item && block !== undefined && at >= block;
    },
    async blockHash() {
      await fail();
      return s.mismatch === true ? OTHER_HASH : BLOCK_HASH;
    },
    async blockCalls(at, start) {
      await fail();
      if (at !== callsBlock) return { calls: [], next: null };
      return { calls: pages[start] ?? [], next: start + 1 < pages.length ? start + 1 : null };
    },
  };
}

/**
 * The search positions the setup can leave the read at, each with the case's own name for it: the height read unset, or
 * the one the search reaches at the read's bound of eight pages, carrying every item the case's search could not
 * decode, in the order it met them. An item the search could not decode holds no position.
 */
function cursorsOf(s: Setup, c: ReadCase): [CasperCursor, unknown][] {
  const named: [CasperCursor, unknown][] = [];
  if (s.setFrom === null) {
    if (s.lapsed === true || s.resume === true) named.push([{ unset: headOf(s) }, c.facts.search.at]);
    return named;
  }
  const block = height(s.setFrom);
  const found = [...(s.calls ?? []), ...(s.more ?? [])].find((x) => x.from === "payer" && x.value === "own" && x.error !== true && x.undecoded !== true && x.pkg !== "other");
  const items = (c.facts.undecoded ?? []).map((u) => TX[u.transaction] ?? u.transaction);
  const at = (next: number): CasperCursor => ({
    unset: block - 1n,
    block,
    next,
    ...(found === undefined ? {} : { found: TX[found.tx]! }),
    ...(items.length === 0 ? {} : { undecoded: items }),
  });
  if (s.overflow === true) named.push([at(8), c.facts.search.at]);
  return named;
}

/** A search position without the position at issue it carries, which the case's number for it does not turn on. */
const apart = ({ issued: _issued, ...at }: CasperCursor): Omit<CasperCursor, "issued"> => at;

const json = (v: unknown): string => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `${x}` : x));

/** The answer in the case's terms: its transaction names, positions, mark, accounts, asset and search position. */
function toCase(a: CasperStatus, c: ReadCase, s: Setup): CaseAnswer {
  const tx = (t: string): string => CASE_TX[t] ?? t;
  const at = (p: bigint): number => Number(p - BASE);
  const account = (to: string): string => (to === PAYEE ? "payee" : to === ELSEWHERE ? "elsewhere" : to);
  const moved = (m: readonly Moved[]) =>
    m.map((x) => ({
      asset: x.asset === PKG ? "A" : x.asset === OTHER_PKG ? "B" : x.asset,
      amount: x.amount,
      to: account(x.to),
      ...(x.transaction === undefined ? {} : { transaction: tx(x.transaction) }),
      ...(x.place === undefined ? {} : { place: x.place }),
    }));
  const out: Record<string, unknown> = { ...a };
  delete out["signer"];
  if ("transaction" in a && a.transaction !== undefined) out["transaction"] = tx(a.transaction);
  if ("position" in a && a.position !== undefined) out["position"] = at(a.position);
  if ("finality" in a && a.finality !== undefined) out["finality"] = "final";
  if ("through" in a && a.through !== undefined) out["through"] = at(a.through);
  if ("moved" in a && a.moved !== undefined) out["moved"] = moved(a.moved);
  if ("search" in a && a.search !== undefined) {
    const at = apart(a.search);
    out["search"] = cursorsOf(s, c).find(([k]) => json(k) === json(at))?.[1] ?? a.search;
  }
  if ("undecoded" in a && a.undecoded !== undefined) out["undecoded"] = a.undecoded.map(tx);
  out["foreign"] = a.foreign.map((f) => ({
    ...f,
    transaction: tx(f.transaction),
    ...(f.position === undefined ? {} : { position: at(f.position) }),
    ...(f.moved === undefined ? {} : { moved: moved(f.moved) }),
  }));
  return out as unknown as CaseAnswer;
}

const STATED = (why: string): string => `declared inapplicable to the read kit by the profile x402-exact-casper.md, rule 22: ${why}`;
const PROVES_NONE = (reason: string): string =>
  STATED(`\`${reason}\`, since the read of the item proves no absence and answers it \`pending\`, \`absence-unproven\` (rules 13 and 16)`);

/** The cases whose name opens with `words`, each on both acts, as one statement that they cannot arise; none is a fault. */
function opening(words: string, stated: string): Inapplicable[] {
  const found = READ_STATUS.cases.filter((c) => c.case.startsWith(words)).map((c) => ({ case: c.case, stated }));
  if (found.length === 0) throw new Error(`no case of read-status.json opens with "${words}"`);
  return found;
}

const FAILED = STATED(
  "`transaction-failed` and the cases opening a failed result that consumed the value, since a failed execution leaves the nonce unset",
);
const ONE_MARK = STATED("by the case's words, since the one mark is the latest head and the read holds the nonce (rule 12)");
const HOLDS = STATED("by the case's words, since the read always holds the nonce");
const READ_TO_ITS_END = STATED(
  "by the case's words, since the read of the item at the newest block is read to its end in that one read, so a value read unconsumed past its validity never leaves the read with range to read (rule 13)",
);
const AT_HEIGHT = STATED("by the case's words, since the read takes each transaction from a block at its height (rule 15)");
const UNSET_MEETS_NONE = STATED(
  "by the case's words, since the read reads a block's transactions only once the item is set, so a nonce read unset meets no item (rules 13 and 15)",
);

/**
 * The declarations with each case stated once on each act: a case the profile declares both by a reason and by its words
 * keeps the first statement, on the acts no earlier one names.
 */
function once(list: readonly Inapplicable[]): Inapplicable[] {
  const acts = (d: Inapplicable): readonly Act[] => d.acts ?? ["payment", "agreement"];
  const seen = new Set<string>();
  return list.flatMap((d) => {
    const left = acts(d).filter((a) => !seen.has(`${d.case}\u0000${a}`));
    for (const a of left) seen.add(`${d.case}\u0000${a}`);
    if (left.length === 0) return [];
    return [left.length === acts(d).length ? d : { ...d, acts: left }];
  });
}

/** The cases the profile declares inapplicable to the read kit, as its rule 22 states them. */
const inapplicable: Inapplicable[] = once([
  ...answering("below-mark", STATED("`below-mark`, since the family has one mark")),
  ...answering("transaction-failed", FAILED),
  ...answering("instrument-unused", PROVES_NONE("instrument-unused")),
  ...answering("instrument-consumed", PROVES_NONE("instrument-consumed")),
  ...answering("before-position", PROVES_NONE("before-position")),
  ...answering("not-found", STATED("`not-found`, since the read always holds the nonce (rule 13)")),
  ...opening("a failed result that consumed the value", FAILED),
  ...opening("an act read at the finality asked for, below the final mark", ONE_MARK),
  ...opening("a value unconsumed at the final mark and consumed at the latest head", ONE_MARK),
  ...opening("a value whose validity passed, unconsumed at the final mark and consumed at the latest head", ONE_MARK),
  ...opening("a read that did not read the value at the latest head", ONE_MARK),
  ...opening("a read with no means to read the single-use value", HOLDS),
  ...opening("search-incomplete is answered before not-found", HOLDS),
  ...opening("the validity passed with the value unconsumed and the search for H not read whole", READ_TO_ITS_END),
  ...opening("the payer's own transaction with a failed result that consumed the value", FAILED),
  ...opening("an act the read cannot place against the position given", AT_HEIGHT),
  ...opening(
    "a transaction that consumed the value at or before the position given",
    STATED(
      "by the case's words, since only the payer's own authorization or cancellation sets the payer's item, which the token keys by `(from, nonce)`, so a transaction another account signed never consumes it (rules 10 and 18)",
    ),
  ),
  ...opening("an item the search could not decode that gives no position", AT_HEIGHT),
  ...opening(
    "each transfer of what moved is named by its transaction and its place",
    STATED("by the case's words, since the one CEP-3009 call the act makes moves one transfer (rule 19)"),
  ),
  ...opening(
    "an act of the payer carrying H to the payee under another single-use value",
    STATED(
      "by the case's words, since the read reads one package's nonce item and meets an authorization of the payer's under the nonce on another package only in the block that set that item, so that with the item unset the act on another package is one no read of the item shows, and the read answers the case `pending`, `absence-unproven` (rules 13 and 16)",
    ),
  ),
  ...opening("instrument-live is answered before an item the search could not decode", UNSET_MEETS_NONE),
  ...opening("an item the search could not decode holds a failed answer", UNSET_MEETS_NONE),
]);

export const forms: readonly DeclaredForm[] = [
  {
    form: {
      subject: "x402/exact/casper",
      // The read holds the position at issue to the ledger by its block's hash (the profile, rule 12).
      ties: true,
      arrange: (c: ReadCase, act: Act) => {
        const declared = inapplicable.find((d) => d.case === c.case && (d.acts === undefined || d.acts.includes(act)));
        if (declared !== undefined) return { inapplicable: declared.stated };
        const s = SETUPS[c.case];
        if (s === undefined) return { inapplicable: "no arrangement on a Casper node" };
        return {
          run: async () => {
            const agreement = await agreementValue(H);
            const nonce = act === "agreement" ? agreement : H;
            const other = act === "agreement" ? H : agreement;
            const reader = nodeOf(s, nonce, other);
            const presented = {
              from: PAYER,
              to: PAYEE,
              value: `${BigInt(presentedAmount(s)) + (s.presentedDiffers === true ? 1n : 0n)}`,
              validAfter: "0",
              validBefore: `${VALID_BEFORE}`,
              nonce,
            };
            const ref = {
              network: NETWORK,
              asset: PKG,
              from: PAYER,
              nonce,
              settleBy: Number(VALID_BEFORE),
              payee: PAYEE,
              presented,
              h: H,
              ...(c.position === undefined ? {} : { position: { number: height(c.position), hash: BLOCK_HASH } }),
            } as const;
            const others = (c.query.others ?? []).map((o) => ("transaction" in o ? { transaction: TX[o.transaction] ?? o.transaction } : o));
            const query = {
              act,
              finality: "finalized" as const,
              ...(s.resume === true ? { search: { unset: HEAD - 10n } } : {}),
              ...(others.length === 0 ? {} : { others }),
            };
            return toCase(await exactCasper.status(ref, reader, query as never), c, s);
          },
        };
      },
    },
    inapplicable,
  },
];
