// Replays fixtures/svm-search-devnet.json: Solana devnet's answers to the calls the Solana search for H makes, and to
// those that show what a search read whole rests on. The search pages getSignaturesForAddress of the buyer's own account
// and takes a signature as a candidate only where the entry's memo, the node's rendering of the transaction's top-level
// Memo instructions, holds H's LCP string. A search read whole holds every act of the buyer that carries H only where
// that listing names each transaction the buyer signs, whoever pays its fee, whether the buyer signs it writable or
// read-only, whatever its message version and its result, and where that rendering names each top-level instruction of
// both Memo programs the read takes, v3 and v4. The recording shows each on the transactions it holds, the run
// `SVM_SEARCH_SHOWN` rests on, so a search read whole proves absence and the buyer's failed payment read here answers
// `failed`, `transaction-failed`. The reader answers as `SvmReader` documents (getTransaction's base64 wire, its loaded addresses, inner instructions and
// token balances; getSignaturesForAddress's entries; isBlockhashValid's value and context slot) from the recorded answers
// alone, refusing a request not recorded, and the last case checks that every recorded request was asked.
import { readFileSync } from "node:fs";
import { base58 } from "@scure/base";
import { expect, it } from "vitest";
import { toLcpString } from "../src/index.js";
import { MEMO_V3, MEMO_V4, SVM_SEARCH_SHOWN, svmCarrier, svmStatus } from "../src/svm.js";
import { svmReference, type SvmLanded, type SvmReader, type SvmRef } from "../src/internal/svm-read.js";
import { decodeSvmTx, keyString, memoData, type SolanaNetwork, type SvmTx } from "../src/internal/svm.js";

interface Call {
  request: { method: string; params: unknown[] };
  answer: unknown;
}
const F = JSON.parse(readFileSync(new URL("./fixtures/svm-search-devnet.json", import.meta.url), "utf8")) as {
  network: SolanaNetwork;
  buyer: string;
  reads: { name: "sponsored" | "failed"; transaction: string; payee: string; after: string }[];
  rendered: string[];
  listed: string[];
  blocks: number[];
  calls: Call[];
};

/** getTransaction's result with encoding `base64`, in the members the recording keeps. */
interface RpcTransaction {
  slot: number;
  version: "legacy" | number;
  transaction: [string, "base64"];
  meta: {
    err: unknown;
    loadedAddresses?: { writable: string[]; readonly: string[] };
    innerInstructions?: { index: number; instructions: { programIdIndex: number; accounts: number[]; data: string }[] }[];
    preTokenBalances?: { accountIndex: number; mint: string; owner: string }[];
    postTokenBalances?: { accountIndex: number; mint: string; owner: string }[];
  };
}
/** One entry of getSignaturesForAddress, in the members the recording keeps. */
interface Entry {
  err: unknown;
  memo: string | null;
  signature: string;
  slot: number;
}
/** getBlock's result with `transactionDetails: "accounts"`, each transaction holding the account keys that sign. */
interface Block {
  transactions: { transaction: { signatures: string[]; accountKeys: { pubkey: string; signer: boolean }[] } }[];
}

const asked = new Set<number>();
function answer<T>(method: string, params: unknown[]): T {
  const key = JSON.stringify({ method, params });
  const at = F.calls.findIndex((c) => JSON.stringify(c.request) === key);
  if (at === -1) throw new Error(`no recorded answer: ${key}`);
  asked.add(at);
  return F.calls[at]!.answer as T;
}

const bytes = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const landedAt = (signature: string) =>
  answer<RpcTransaction>("getTransaction", [signature, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "finalized" }]);
const head = () => answer<number>("getSlot", [{ commitment: "confirmed" }]);
/** The account's listing as the search reads it: at `confirmed`, 1,000 a page, evaluated at or past the read's head. */
const listing = (address: string) =>
  answer<Entry[]>("getSignaturesForAddress", [address, { limit: 1000, commitment: "confirmed", minContextSlot: head() }]);

function decoded(r: RpcTransaction): SvmTx {
  const tx = decodeSvmTx(bytes(r.transaction[0]));
  if ("code" in tx) throw new Error(tx.code);
  return tx;
}

/** The message's version, its signers, and the signers its header marks read-only (v1's header follows its version byte). */
function roles(tx: SvmTx): { version: "legacy" | number; signers: string[]; readOnly: string[] } {
  const versioned = (tx.message[0]! & 0x80) !== 0;
  const at = versioned ? 1 : 0;
  const required = tx.message[at]!;
  const signers = tx.keys.slice(0, required).map(keyString);
  return { version: versioned ? tx.message[0]! & 0x7f : "legacy", signers, readOnly: signers.slice(required - tx.message[at + 1]!) };
}

/** The memo the node renders for a transaction: each top-level Memo instruction, v3 or v4, as `[length] text`, joined by `; `. */
function rendering(tx: SvmTx): string | null {
  const memos = memoData(tx);
  return memos.length === 0 ? null : memos.map((d) => `[${d.length}] ${new TextDecoder("utf-8", { fatal: true }).decode(d)}`).join("; ");
}

function landedOf(r: RpcTransaction): SvmLanded {
  const inner = (r.meta.innerInstructions ?? []).flatMap((g) =>
    g.instructions.map((ix) => ({ index: g.index, program: ix.programIdIndex, accounts: ix.accounts, data: base58.decode(ix.data) })),
  );
  const balances = (list: RpcTransaction["meta"]["preTokenBalances"]) => (list ?? []).map((b) => ({ account: b.accountIndex, mint: b.mint, owner: b.owner }));
  return {
    wire: bytes(r.transaction[0]),
    err: r.meta.err,
    slot: BigInt(r.slot),
    loaded: {
      writable: (r.meta.loadedAddresses?.writable ?? []).map((a) => base58.decode(a)),
      readonly: (r.meta.loadedAddresses?.readonly ?? []).map((a) => base58.decode(a)),
    },
    inner,
    pre: balances(r.meta.preTokenBalances),
    post: balances(r.meta.postTokenBalances),
  };
}

/** A reader over the recorded answers that keeps, in `looked`, each signature it was asked to look up. */
function readerFor(looked: string[]): SvmReader {
  return {
    network: F.network,
    async transaction(signature, commitment) {
      looked.push(signature);
      const slot = answer<number>("getSlot", [{ commitment }]);
      const r = answer<RpcTransaction | null>("getTransaction", [signature, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment }]);
      return r === null ? { notFound: true, slot: BigInt(slot) } : landedOf(r);
    },
    async signatures(address, { minContextSlot, ...page }) {
      const r = answer<Entry[]>("getSignaturesForAddress", [
        address,
        { ...page, ...(minContextSlot === undefined ? {} : { minContextSlot: Number(minContextSlot) }) },
      ]);
      return r.map((e) => ({ signature: e.signature, slot: BigInt(e.slot), memo: e.memo }));
    },
    async slot(commitment) {
      return BigInt(answer<number>("getSlot", [{ commitment }]));
    },
    async blockhashValid(blockhash, commitment) {
      const r = answer<{ value: boolean; context: { slot: number } }>("isBlockhashValid", [blockhash, { commitment }]);
      return { valid: r.value, slot: BigInt(r.context.slot) };
    },
    async firstAvailableBlock() {
      return BigInt(answer<number>("getFirstAvailableBlock", []));
    },
    async account() {
      throw new Error("no account read is recorded");
    },
  };
}

/**
 * The reference of a landed payment with its transaction id left out, so that only the search can reach the
 * transaction: the keys `svmReference` reads from its message, the H its one Memo instruction carries, and the payee its
 * transfer reaches.
 */
async function unnamed(tx: SvmTx, payee: string): Promise<SvmRef> {
  const keys = await svmReference(F.network, tx);
  if ("code" in keys) throw new Error(keys.code);
  const carried = svmCarrier(tx);
  if ("code" in carried) throw new Error(carried.code);
  const { transaction: _, ...rest } = keys;
  return { ...rest, h: carried.h, payee };
}

const MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

it("the recording is Solana devnet's, served by solana-core 4.5.0-rc.1", () => {
  expect(F.network.startsWith("solana:")).toBe(true);
  expect(answer<string>("getGenesisHash", []).startsWith(F.network.slice("solana:".length))).toBe(true);
  expect(answer<Record<string, unknown>>("getVersion", [])["solana-core"]).toBe("4.5.0-rc.1");
});

it.each(F.reads.filter((r) => r.name === "sponsored"))(
  "the search alone finds the buyer's payment $transaction, listed under the buyer's account, which signed it read-only beside another account paying the fee: settled",
  async (r) => {
    const landed = landedAt(r.transaction);
    const tx = decoded(landed);
    const { version, signers, readOnly } = roles(tx);
    expect(landed.version).toBe(0);
    expect(version).toBe(0);
    expect(signers).toHaveLength(2);
    expect(signers[0]).not.toBe(F.buyer);
    expect(signers[1]).toBe(F.buyer);
    expect(readOnly).toEqual([F.buyer]);
    const ref = await unnamed(tx, r.payee);
    expect(ref.payer).toBe(F.buyer);
    expect(ref.transaction).toBeUndefined();
    expect(listing(F.buyer).find((e) => e.signature === r.transaction)).toEqual({
      err: null,
      memo: `[77] ${toLcpString(ref.h)}`,
      signature: r.transaction,
      slot: landed.slot,
    });
    const looked: string[] = [];
    const status = await svmStatus(ref, readerFor(looked), { act: "payment", finality: "finalized", after: BigInt(r.after) });
    expect(status).toEqual({
      state: "settled",
      transaction: r.transaction,
      position: BigInt(landed.slot),
      finality: "finalized",
      presented: "yes",
      moved: [{ asset: MINT, amount: "48125", to: r.payee, transaction: r.transaction, place: 2 }],
      signer: F.buyer,
      foreign: [],
    });
    // The read looked up the one candidate the listing named, and nothing else.
    expect(looked).toEqual([r.transaction]);
  },
);

it("the buyer's failed payment is listed under its account with its memo, and the search read whole meets it: failed, transaction-failed, nothing moved", async () => {
  const r = F.reads.find((x) => x.name === "failed")!;
  const landed = landedAt(r.transaction);
  const tx = decoded(landed);
  const { version, signers, readOnly } = roles(tx);
  expect(landed.meta.err).toEqual({ InsufficientFundsForRent: { account_index: 2 } });
  expect(version).toBe(0);
  expect(signers).toHaveLength(2);
  const ref = await unnamed(tx, r.payee);
  expect(signers[1]).toBe(ref.payer);
  expect(readOnly).toEqual([]);
  expect(listing(ref.payer).find((e) => e.signature === r.transaction)).toEqual({
    err: landed.meta.err,
    memo: `[77] ${toLcpString(ref.h)}`,
    signature: r.transaction,
    slot: landed.slot,
  });
  const looked: string[] = [];
  const status = await svmStatus(ref, readerFor(looked), { act: "payment", finality: "finalized", after: BigInt(r.after) });
  // The read met the failed payment, the one candidate the listing named, and the search read whole proves that no other
  // act of the buyer carries H (read-status rule 25): the payment presented landed with an error and moved nothing.
  expect(looked).toEqual([r.transaction]);
  expect(SVM_SEARCH_SHOWN).toBe(true);
  expect(status).toEqual({
    state: "failed",
    reason: "transaction-failed",
    transaction: r.transaction,
    position: BigInt(landed.slot),
    finality: "finalized",
    moved: [],
    signer: ref.payer,
    foreign: [],
  });
});

it.each([...F.reads.map((r) => r.transaction), ...F.rendered])(
  "each recorded listing of a signer names %s, with its result and its top-level Memo instructions rendered as [length] text",
  (signature) => {
    const landed = landedAt(signature);
    const tx = decoded(landed);
    const memo = rendering(tx);
    expect(memo).not.toBeNull();
    const under = roles(tx).signers.filter((s) => F.listed.includes(s));
    expect(under.length).toBeGreaterThan(0);
    for (const signer of under) {
      expect(listing(signer).find((e) => e.signature === signature), signer).toEqual({ err: landed.meta.err, memo, signature, slot: landed.slot });
    }
  },
);

it("the listed transactions span the three message versions, both Memo programs, both results, and a signer that pays the fee, one that signs writable and one read-only beside it", () => {
  const seen = { versions: new Set<string>(), programs: new Set<string>(), failed: 0, succeeded: 0, roles: new Set<string>() };
  for (const signature of [...F.reads.map((r) => r.transaction), ...F.rendered]) {
    const landed = landedAt(signature);
    const tx = decoded(landed);
    const { version, signers, readOnly } = roles(tx);
    seen.versions.add(String(version));
    for (const ix of tx.instructions) {
      const program = keyString(tx.keys[ix.program]!);
      if (program === MEMO_V3 || program === MEMO_V4) seen.programs.add(program);
    }
    if (landed.meta.err === null) seen.succeeded++;
    else seen.failed++;
    signers.forEach((s, i) => {
      if (!F.listed.includes(s)) return;
      seen.roles.add(i === 0 ? "fee payer" : readOnly.includes(s) ? "read-only" : "writable");
    });
  }
  expect([...seen.versions].sort()).toEqual(["0", "1", "legacy"]);
  expect([...seen.programs].sort()).toEqual([MEMO_V4, MEMO_V3].sort());
  expect(seen).toMatchObject({ failed: 2, succeeded: 3 });
  expect([...seen.roles].sort()).toEqual(["fee payer", "read-only", "writable"]);
});

it.each(F.blocks)("each transaction of block %i that the buyer signs is listed under the buyer's account, and the listing names no other there", (slot) => {
  const block = answer<Block>("getBlock", [
    slot,
    { encoding: "json", transactionDetails: "accounts", maxSupportedTransactionVersion: 1, rewards: false, commitment: "finalized" },
  ]);
  const signed = block.transactions
    .filter((t) => t.transaction.accountKeys.some((k) => k.pubkey === F.buyer && k.signer))
    .map((t) => t.transaction.signatures[0]);
  expect(signed).toHaveLength(1);
  expect(listing(F.buyer).filter((e) => e.slot === slot).map((e) => e.signature)).toEqual(signed);
});

it("every recorded request is one a case above asked", () => {
  expect([...asked].sort((a, b) => a - b)).toEqual(F.calls.map((_, i) => i));
});
