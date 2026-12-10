// The replay of fixtures/svm-walk-devnet.json: Solana devnet's recorded `getBlock` answers, at `finalized` with
// `transactionDetails: "full"`, encoding `base64`, no rewards and `maxSupportedTransactionVersion: 255`, from the public
// endpoint api.devnet.solana.com on 2026-12-10. Each answer keeps the members `SvmReader.block` reads (the slot, its
// parent, both blockhashes, and each transaction's wire with the `meta` members `SvmLanded` holds), under the RPC's own
// names; a slot the node answered -32007 is kept with that error. The file holds them as brotli bytes in base64, with
// the SHA-256 of the JSON they decompress to.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { getBase58Encoder } from "@solana/kit";
import { base58 } from "@scure/base";
import type { SvmBlock, SvmLanded } from "../src/internal/svm-read.js";

/** One transaction of a recorded block, as the RPC answers it, in the members kept. */
export interface RecordedTransaction {
  transaction: [string, "base64"];
  meta: {
    err: unknown;
    loadedAddresses?: { writable: string[]; readonly: string[] };
    innerInstructions?: { index: number; instructions: { programIdIndex: number; accounts: number[]; data: string }[] }[];
    preTokenBalances?: { accountIndex: number; mint: string; owner?: string }[];
    postTokenBalances?: { accountIndex: number; mint: string; owner?: string }[];
  } | null;
}

/** One recorded answer: a block, or the error the node answered for the slot. */
export type Recorded =
  | { slot: number; parentSlot: number; previousBlockhash: string; blockhash: string; transactions: RecordedTransaction[] }
  | { slot: number; error: { code: number; message: string } };

const FILE = JSON.parse(readFileSync(new URL("./fixtures/svm-walk-devnet.json", import.meta.url), "utf8")) as {
  network: string;
  sha256: string;
  answers: string;
};
const json = brotliDecompressSync(Buffer.from(FILE.answers, "base64"));
if (createHash("sha256").update(json).digest("hex") !== FILE.sha256) throw new Error("svm-walk-devnet.json: the answers do not hash to sha256");

/** The recorded answers, by slot. */
export const RECORDED: ReadonlyMap<bigint, Recorded> = new Map(
  (JSON.parse(json.toString("utf8")) as Recorded[]).map((r) => [BigInt(r.slot), r]),
);

/**
 * Base58 data as bytes, by @solana/kit's codec, which reads an inner instruction's data of any length (@scure/base's
 * refuses one past its bound); the empty string, an instruction with no data, is no bytes.
 */
const kitBase58 = getBase58Encoder();
const bytesOf = (s: string): Uint8Array => new Uint8Array(kitBase58.encode(s));

/** A recorded transaction as `SvmLanded` holds it: with no `meta`, `err` undefined and nothing loaded. */
export function landedOf(t: RecordedTransaction, slot: bigint): SvmLanded {
  const wire = new Uint8Array(Buffer.from(t.transaction[0], "base64"));
  const meta = t.meta;
  if (meta === null) return { wire, err: undefined, slot, loaded: { writable: [], readonly: [] }, inner: [] };
  const balances = (list: typeof meta.preTokenBalances) =>
    (list ?? []).map((b) => ({ account: b.accountIndex, mint: b.mint, ...(b.owner === undefined ? {} : { owner: b.owner }) }));
  return {
    wire,
    err: meta.err,
    slot,
    loaded: {
      writable: (meta.loadedAddresses?.writable ?? []).map((a) => base58.decode(a)),
      readonly: (meta.loadedAddresses?.readonly ?? []).map((a) => base58.decode(a)),
    },
    inner: (meta.innerInstructions ?? []).flatMap((g) =>
      g.instructions.map((ix) => ({ index: g.index, program: ix.programIdIndex, accounts: ix.accounts, data: bytesOf(ix.data) })),
    ),
    pre: balances(meta.preTokenBalances),
    post: balances(meta.postTokenBalances),
  };
}

/** A recorded block as `SvmReader.block` answers it: the block, or `{ noBlock: true }` for a slot answered -32007. */
export function blockOf(r: Recorded): SvmBlock | { noBlock: true } {
  if ("error" in r) return { noBlock: true };
  const slot = BigInt(r.slot);
  return {
    slot,
    parent: BigInt(r.parentSlot),
    previousBlockhash: r.previousBlockhash,
    blockhash: r.blockhash,
    transactions: r.transactions.map((t) => landedOf(t, slot)),
  };
}

/**
 * The position at issue at `slot` on the recorded chain: the slot, and its block's blockhash, as the recording gives it,
 * or as the recorded block whose parent it is names it (`previousBlockhash`); a slot the recording shows no block at is
 * refused.
 */
export function recordedAt(slot: bigint): { readonly number: bigint; readonly hash: string } {
  const own = RECORDED.get(slot);
  if (own !== undefined && !("error" in own)) return { number: slot, hash: own.blockhash };
  for (const r of RECORDED.values()) if (!("error" in r) && BigInt(r.parentSlot) === slot) return { number: slot, hash: r.previousBlockhash };
  throw new Error(`no recorded block at ${slot}`);
}

/** `getBlock` over the recording, refusing a slot it does not hold. */
export async function recordedBlock(slot: bigint): Promise<SvmBlock | { noBlock: true }> {
  const r = RECORDED.get(slot);
  if (r === undefined) throw new Error(`no recorded block at ${slot}`);
  return blockOf(r);
}
