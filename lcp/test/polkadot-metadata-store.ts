// The runtime metadata the Polkadot vectors decode by: vectors/polkadot-runtime-metadata.json, each file's base64
// unpacked (brotli, node:zlib) and held to the length and BLAKE2b-256 the file records before it is given.
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { blake2b } from "@noble/hashes/blake2.js";
import { polkadotRuntime, type PolkadotNetwork, type PolkadotReader, type PolkadotRuntime } from "../src/polkadot.js";

const V = JSON.parse(readFileSync(new URL("../vectors/polkadot-runtime-metadata.json", import.meta.url), "utf8"));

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
  brotli: string;
  network: string;
  specName: string;
  specVersion: number;
  metadataVersion: number;
  readAt: { height: string; hash: `0x${string}` };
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
 * A reader's `runtime` answer for a store file's runtime: its `specName` and `specVersion`, and a constructed
 * `codeHash`, the BLAKE2b-256 of the file's name, since no store file's code hash was recorded.
 */
export function runtimeAnswer(name: StoreName): { specName: string; specVersion: number; codeHash: `0x${string}` } {
  const f = STORE.find((s) => s.name === name)!;
  const codeHash = `0x${Buffer.from(blake2b(new TextEncoder().encode(name), { dkLen: 32 })).toString("hex")}` as const;
  return { specName: f.specName, specVersion: f.specVersion, codeHash };
}

/** The `runtime` and `metadata` members of a reader whose every block was executed by a store file's runtime. */
export function runtimeMembers(name: StoreName): {
  runtime: () => Promise<ReturnType<typeof runtimeAnswer>>;
  metadata: () => Promise<`0x${string}`>;
} {
  return { runtime: async () => runtimeAnswer(name), metadata: async () => metadataHex(name) };
}

/**
 * The runtime `polkadotRuntime` reads for a store file on `network`, through a reader that answers only the runtime and
 * its metadata, for building the profile's call by that runtime's metadata.
 */
export async function runtimeFor(name: StoreName, network: PolkadotNetwork = "polkadot:68d56f15f85d3136970ec16946040bc1"): Promise<PolkadotRuntime> {
  const unused = async (): Promise<never> => {
    throw new Error("not read");
  };
  const reader: PolkadotReader = {
    network,
    extrinsic: unused,
    rawExtrinsics: unused,
    finalizedHeight: unused,
    headHeight: unused,
    accountNonce: unused,
    validate: unused,
    ...runtimeMembers(name),
  };
  const runtime = await polkadotRuntime(reader, 0n);
  if ("refused" in runtime) throw new Error(runtime.code);
  return runtime;
}
