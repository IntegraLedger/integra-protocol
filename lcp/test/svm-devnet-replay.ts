// The replay of fixtures/svm-search-devnet.json, Solana devnet's recorded answers to the calls the Solana search for H
// makes, shared by the tests that read it: the recording, its lookups by request, and a reader that answers as
// `SvmReader` documents from the recorded answers alone, refusing a request not recorded. `asked` holds each recorded
// request a test asked, so that a test can check every one was.
import { readFileSync } from "node:fs";
import { base58 } from "@scure/base";
import { svmCarrier } from "../src/svm.js";
import { svmReference, type SvmLanded, type SvmReader, type SvmRef } from "../src/internal/svm-read.js";
import { recordedBlock } from "./svm-devnet-blocks.js";
import { decodeSvmTx, keyString, memoData, type SolanaNetwork, type SvmTx } from "../src/internal/svm.js";

export interface Call {
  request: { method: string; params: unknown[] };
  answer: unknown;
}
export const F = JSON.parse(readFileSync(new URL("./fixtures/svm-search-devnet.json", import.meta.url), "utf8")) as {
  network: SolanaNetwork;
  buyer: string;
  reads: { name: "sponsored" | "failed"; transaction: string; payee: string; after: string; hash: string }[];
  rendered: string[];
  listed: string[];
  blocks: number[];
  calls: Call[];
};

/** getTransaction's result with encoding `base64`, in the members the recording keeps. */
export interface RpcTransaction {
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
export interface Entry {
  err: unknown;
  memo: string | null;
  signature: string;
  slot: number;
}
/** getBlock's result with `transactionDetails: "accounts"`, each transaction holding the account keys that sign. */
export interface Block {
  transactions: { transaction: { signatures: string[]; accountKeys: { pubkey: string; signer: boolean }[] } }[];
}

export const asked = new Set<number>();
export function answer<T>(method: string, params: unknown[]): T {
  const key = JSON.stringify({ method, params });
  const at = F.calls.findIndex((c) => JSON.stringify(c.request) === key);
  if (at === -1) throw new Error(`no recorded answer: ${key}`);
  asked.add(at);
  return F.calls[at]!.answer as T;
}

export const bytes = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
export const landedAt = (signature: string) =>
  answer<RpcTransaction>("getTransaction", [signature, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "finalized" }]);
export const head = () => answer<number>("getSlot", [{ commitment: "confirmed" }]);
/** The account's listing as the search reads it: at `confirmed`, 1,000 a page, evaluated at or past the read's head. */
export const listing = (address: string) =>
  answer<Entry[]>("getSignaturesForAddress", [address, { limit: 1000, commitment: "confirmed", minContextSlot: head() }]);

export function decoded(r: RpcTransaction): SvmTx {
  const tx = decodeSvmTx(bytes(r.transaction[0]));
  if ("code" in tx) throw new Error(tx.code);
  return tx;
}

/** The message's version, its signers, and the signers its header marks read-only (v1's header follows its version byte). */
export function roles(tx: SvmTx): { version: "legacy" | number; signers: string[]; readOnly: string[] } {
  const versioned = (tx.message[0]! & 0x80) !== 0;
  const at = versioned ? 1 : 0;
  const required = tx.message[at]!;
  const signers = tx.keys.slice(0, required).map(keyString);
  return { version: versioned ? tx.message[0]! & 0x7f : "legacy", signers, readOnly: signers.slice(required - tx.message[at + 1]!) };
}

/** The memo the node renders for a transaction: each top-level Memo instruction, v3 or v4, as `[length] text`, joined by `; `. */
export function rendering(tx: SvmTx): string | null {
  const memos = memoData(tx);
  return memos.length === 0 ? null : memos.map((d) => `[${d.length}] ${new TextDecoder("utf-8", { fatal: true }).decode(d)}`).join("; ");
}

export function landedOf(r: RpcTransaction): SvmLanded {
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
export function readerFor(looked: string[]): SvmReader {
  return {
    network: F.network,
    async transaction(signature, commitment) {
      looked.push(signature);
      const r = answer<RpcTransaction | null>("getTransaction", [signature, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment }]);
      return r === null ? { notFound: true } : landedOf(r);
    },
    // A listing is recorded on its one page, which holds fewer than the 1,000 asked, so all the account has: a page asked
    // below a signature of it is what that page lists below it.
    async signatures(address, { minContextSlot, before, ...page }) {
      const r = answer<Entry[]>("getSignaturesForAddress", [
        address,
        { ...page, ...(minContextSlot === undefined ? {} : { minContextSlot: Number(minContextSlot) }) },
      ]);
      const from = before === undefined ? 0 : r.findIndex((e) => e.signature === before) + 1;
      if (before !== undefined && from === 0) throw new Error(`the recorded listing holds no ${before}`);
      return r.slice(from).map((e) => ({ signature: e.signature, slot: BigInt(e.slot), memo: e.memo }));
    },
    async slot(commitment) {
      return BigInt(answer<number>("getSlot", [{ commitment }]));
    },
    // The blocks recorded in fixtures/svm-walk-devnet.json; a slot it does not hold is refused.
    block: recordedBlock,
    // The recording holds no getFirstAvailableBlock: the read at coverage `full` asks none, and a call would be refused.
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
export async function unnamed(tx: SvmTx, payee: string): Promise<SvmRef> {
  const keys = await svmReference(F.network, tx);
  if ("code" in keys) throw new Error(keys.code);
  const carried = svmCarrier(tx);
  if ("code" in carried) throw new Error(carried.code);
  const { transaction: _, ...rest } = keys;
  return { ...rest, h: carried.h, payee };
}

export const MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

/**
 * The recorded node read at an earlier head, `at`, within the blocks fixtures/svm-walk-devnet.json holds: `getSlot`
 * answers `at` at both commitments, and the listing, which the recording answers at its own later head, lists only the
 * signatures at or below `at`, as a node at that head lists them.
 */
export function at(inner: SvmReader, slot: bigint): SvmReader {
  const recordedHead = BigInt(head());
  return {
    ...inner,
    async slot() {
      return slot;
    },
    async signatures(address, page) {
      const all = await inner.signatures(address, { ...page, ...(page.minContextSlot === undefined ? {} : { minContextSlot: recordedHead }) });
      return all.filter((e) => e.slot <= slot);
    },
  };
}
