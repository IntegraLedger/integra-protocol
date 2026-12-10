// The runtime metadata the Polkadot vectors decode by: the vector file's `metadata` store, each file read, unpacked
// (brotli, node:zlib) and held to the BLAKE2b-256 the file records before it is given.
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { blake2b } from "@noble/hashes/blake2.js";

const VECTORS = new URL("../vectors/", import.meta.url);
const V = JSON.parse(readFileSync(new URL("x402-exact-polkadot-lcp-assets-remark.json", VECTORS), "utf8"));

export type StoreName =
  | "westmint-1026003-v16"
  | "westmint-1026002-v16"
  | "westmint-1025006-v16"
  | "statemint-2007000-v16"
  | "statemint-2007000-v14"
  | "statemint-2005003-v16"
  | "statemint-1002004-v14"
  | "statemint-1002005-v14";

export interface StoreFile {
  name: StoreName;
  file: string;
  network: string;
  specName: string;
  specVersion: number;
  metadataVersion: number;
  readAt: { height: string; hash: `0x${string}` };
  bytes: number;
  blake2b256: `0x${string}`;
}

export const STORE: readonly StoreFile[] = V.metadata.files;

const cache = new Map<string, Uint8Array>();

/** The metadata bytes of a store file, held to its recorded length and BLAKE2b-256; a fresh copy each call. */
export function metadataOf(name: StoreName): Uint8Array {
  let bytes = cache.get(name);
  if (bytes === undefined) {
    const f = STORE.find((s) => s.name === name);
    if (f === undefined) throw new Error(`no store file ${name}`);
    bytes = new Uint8Array(brotliDecompressSync(readFileSync(new URL(f.file, VECTORS))));
    const hash = `0x${Buffer.from(blake2b(bytes, { dkLen: 32 })).toString("hex")}`;
    if (bytes.length !== f.bytes || hash !== f.blake2b256) throw new Error(`${name}: not the recorded bytes`);
    cache.set(name, bytes);
  }
  return bytes.slice();
}

/** The metadata of a store file as a reader's `metadata` answers it: lowercase hex. */
export const metadataHex = (name: StoreName): `0x${string}` => `0x${Buffer.from(metadataOf(name)).toString("hex")}`;
