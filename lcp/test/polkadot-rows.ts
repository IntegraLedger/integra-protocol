// The real items of vectors/polkadot-runtime-metadata.json's rows, and what the tests make of them. It imports no part
// of the package, so that a regression test reads the same items against an earlier source too.
import { readFileSync } from "node:fs";
import { blake2b } from "@noble/hashes/blake2.js";
import { base58 } from "@scure/base";
import type { RecordedRuntime, StoreName } from "./polkadot-metadata-store.js";

type Hex = `0x${string}`;
export type RowId = "W1" | "W1b" | "W2" | "W3" | "P1" | "P2" | "P3" | "P4" | "B1" | "B2";
export const WESTEND = "polkadot:67f9723393ef76214df0118c34bbbd3d" as const;

/** A real item, its block and the runtime in its parent's state, and its preamble as a decoder apart from lcp's gives it. */
export interface Row {
  id: RowId;
  case: string;
  network: "polkadot:68d56f15f85d3136970ec16946040bc1" | typeof WESTEND;
  block: { height: string; hash: Hex };
  parent: { height: string; hash: Hex };
  index: number;
  extrinsic: Hex;
  hash: Hex;
  runtime: RecordedRuntime;
  metadata: { name: StoreName; blake2b256: Hex };
  expect: {
    format: "signed" | "general";
    extensionVersion: number;
    explicit: Record<string, Hex>;
    signer: Hex | null;
    era: { period: number; phase: number } | "immortal";
    nonce: string;
    call: { at: number; pallet: number; index: number };
    profileCall?: { assetId: number; dest: Hex; amount: string; remark: string };
  };
  notDecodedBy?: StoreName;
}

const V = JSON.parse(readFileSync(new URL("../vectors/polkadot-runtime-metadata.json", import.meta.url), "utf8"));
export const ROWS: readonly Row[] = V.rows;

export function rowOf(id: RowId): Row {
  const row = ROWS.find((r) => r.id === id);
  if (row === undefined) throw new Error(`no row ${id}`);
  return row;
}

const fromHex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h.slice(2), "hex"));
const toHex = (b: Uint8Array): Hex => `0x${Buffer.from(b).toString("hex")}`;

/** The row's extrinsic as bytes, a fresh copy each call. */
export const bytesOf = (row: Row): Uint8Array => fromHex(row.extrinsic);

/** A simple-format SS58 address: the prefix, the account, and two bytes of BLAKE2b-512 over `SS58PRE`, the prefix and the account. */
export function ss58(account: Uint8Array, prefix: number): string {
  const body = Uint8Array.from([prefix, ...account]);
  const sum = blake2b(Uint8Array.from([...new TextEncoder().encode("SS58PRE"), ...body]), { dkLen: 64 });
  return base58.encode(Uint8Array.from([...body, sum[0]!, sum[1]!]));
}

/** A SCALE length prefix, `Compact<u32>`, for lengths below 2^14. */
function lengthPrefix(n: number): number[] {
  return n < 64 ? [n << 2] : [((n << 2) | 1) & 0xff, (n << 2) >> 8];
}

/** `body`, the bytes after an extrinsic's length prefix, under its recomputed length prefix. */
export const withLength = (body: Uint8Array | readonly number[]): Uint8Array => Uint8Array.from([...lengthPrefix(body.length), ...body]);

/** The bytes after `xt`'s two-byte length prefix. */
export const bodyOf = (xt: Uint8Array): Uint8Array => {
  if ((xt[0]! & 3) !== 1) throw new Error("not a two-byte length prefix");
  return xt.subarray(2);
};

/**
 * W1, the payer's real profile payment under westmint 1026003 (Westend Asset Hub block 20,379,587, item 3), and what
 * the tests read it by: its signer, the payee and remark of its call, the reference `reference` reads from it, the
 * `Remarked` event of its remark, and a copy that transfers zero, constructed: W1 with its transfer's amount, the
 * one-byte compact 10, edited to 0, which leaves the signature not covering it (no read verifies a signature).
 */
export const W1 = (() => {
  const row = rowOf("W1");
  const xt = bytesOf(row);
  const pc = row.expect.profileCall!;
  const signer = fromHex(row.expect.signer!);
  const payee = fromHex(pc.dest);
  const remark = new TextEncoder().encode(pc.remark);
  // The transfer's amount: after the call's batch_all indices and its count of two, assets.transfer_keep_alive's
  // indices, the asset id 50,000,356 as a four-byte compact, and MultiAddress::Id with the payee's account.
  const amountAt = row.expect.call.at + 2 + 1 + 2 + 4 + 33;
  if (xt[amountAt] !== Number(pc.amount) << 2) throw new Error("W1's amount is not where it is read");
  const zero = xt.slice();
  zero[amountAt] = 0x00;
  return {
    row,
    xt,
    signer,
    payee,
    remark,
    amountAt,
    zero,
    ref: {
      network: WESTEND,
      payee: ss58(payee, 42),
      signer: row.expect.signer!,
      nonce: row.expect.nonce,
      era: row.expect.era,
      extrinsic: row.extrinsic,
      h: pc.remark.slice("lcp:sha256:".length) as Hex,
    },
    remarked: { pallet: "system", method: "Remarked", data: [toHex(signer), toHex(blake2b(remark, { dkLen: 32 }))] },
  };
})();
