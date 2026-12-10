// The runtime metadata the Polkadot vectors decode by: vectors/polkadot-runtime-metadata.json, each file's base64
// unpacked (brotli, node:zlib) and held to the length and BLAKE2b-256 the file records before it is given.
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { blake2b } from "@noble/hashes/blake2.js";

const V = JSON.parse(readFileSync(new URL("../vectors/polkadot-runtime-metadata.json", import.meta.url), "utf8"));

export type StoreName =
  | "westmint-1026003-v16"
  | "westmint-1026002-v16"
  | "westmint-1025006-v16"
  | "statemint-2007000-v16"
  | "statemint-2007000-v15"
  | "statemint-2007000-v14"
  | "statemint-2005003-v16"
  | "statemint-1002004-v14"
  | "statemint-1002005-v14";

/** The runtime in a state: `state_getRuntimeVersion`'s spec, and the BLAKE2b-256 of `:code` there, as recorded. */
export interface RecordedRuntime {
  specName: string;
  specVersion: number;
  codeHash: `0x${string}`;
}

export interface StoreFile {
  name: StoreName;
  brotli: string;
  network: string;
  metadataVersion: number;
  readAt: { height: string; hash: `0x${string}` };
  /** The runtime in the state the metadata was read in, recorded there. */
  runtime: RecordedRuntime;
  bytes: number;
  blake2b256: `0x${string}`;
}

export const STORE: readonly StoreFile[] = V.files;

const cache = new Map<string, Uint8Array>();

/** The metadata bytes of a store file, held to its recorded length and BLAKE2b-256; a fresh copy each call. */
export function metadataOf(name: StoreName): Uint8Array {
  let bytes = cache.get(name);
  if (bytes === undefined) {
    const f = STORE.find((s) => s.name === name);
    if (f === undefined) throw new Error(`no store file ${name}`);
    bytes = new Uint8Array(brotliDecompressSync(Buffer.from(f.brotli, "base64")));
    const hash = `0x${Buffer.from(blake2b(bytes, { dkLen: 32 })).toString("hex")}`;
    if (bytes.length !== f.bytes || hash !== f.blake2b256) throw new Error(`${name}: not the recorded bytes`);
    cache.set(name, bytes);
  }
  return bytes.slice();
}

/** The metadata of a store file as a reader's `metadata` answers it: lowercase hex. */
export const metadataHex = (name: StoreName): `0x${string}` => `0x${Buffer.from(metadataOf(name)).toString("hex")}`;

/**
 * A reader's `runtime` answer for a store file's runtime, as recorded in the state its metadata was read in: its
 * `specName`, `specVersion` and `codeHash`. A fresh copy each call.
 */
export function runtimeAnswer(name: StoreName): RecordedRuntime {
  const f = STORE.find((s) => s.name === name);
  if (f === undefined) throw new Error(`no store file ${name}`);
  return { ...f.runtime };
}

/** The `runtime` and `metadata` members of a reader whose every block was executed by a store file's runtime. */
export function runtimeMembers(name: StoreName): {
  runtime: () => Promise<RecordedRuntime>;
  metadata: () => Promise<`0x${string}`>;
} {
  return { runtime: async () => runtimeAnswer(name), metadata: async () => metadataHex(name) };
}

