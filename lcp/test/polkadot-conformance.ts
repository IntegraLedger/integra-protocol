// The reader conformance fixture of vectors/polkadot-runtime-metadata.json, run against a reader: for each of the two
// blocks either side of Polkadot Asset Hub's upgrade from statemint 1002004 to 1002005, the runtime the reader names and
// the store file its metadata is. A reader that reads a block's runtime in the block's own state, not its parent's,
// names 1002005 for block 6,593,078, which 1002004 executed.
import { readFileSync } from "node:fs";
import type { PolkadotReader } from "../src/polkadot.js";
import { metadataHex, STORE, type RecordedRuntime, type StoreName } from "./polkadot-metadata-store.js";

export interface ConformanceRow {
  case: string;
  block: { height: string; hash: `0x${string}` };
  parent: { height: string; hash: `0x${string}` };
  runtime: RecordedRuntime;
  metadata: StoreName;
}

const V = JSON.parse(readFileSync(new URL("../vectors/polkadot-runtime-metadata.json", import.meta.url), "utf8"));
export const CONFORMANCE: readonly ConformanceRow[] = V.readerConformance.rows;

/** What the fixture's rows require: for each, the runtime and the store file of its metadata. */
export const CONFORMING = CONFORMANCE.map((r) => ({ case: r.case, runtime: r.runtime, metadata: r.metadata as StoreName | "another" | null }));

/** What `reader` names for each of the fixture's blocks: the runtime, and the store file its metadata is, by its bytes. */
export async function conformanceOf(reader: PolkadotReader): Promise<typeof CONFORMING> {
  const out: { case: string; runtime: RecordedRuntime; metadata: StoreName | "another" | null }[] = [];
  for (const r of CONFORMANCE) {
    const runtime = (await reader.runtime(r.block.hash)) as RecordedRuntime;
    const hex = await reader.metadata(r.block.hash);
    out.push({ case: r.case, runtime, metadata: hex === null ? null : (STORE.find((f) => metadataHex(f.name) === hex)?.name ?? "another") });
  }
  return out;
}
