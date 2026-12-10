// V14 and V15 metadata are built from a runtime's extension version 0 alone, and declare only its lowest extrinsic
// format (polkadot-sdk at polkadot-stable2611, `substrate/primitives/metadata-ir/src/v14.rs:150-166`, `v15.rs:96-113`):
// a runtime that takes version 5 general transactions declares format 4 there. The decoder required the metadata to
// declare format 5 for a general item, so under V14 or V15 every general item was one the search could not decode,
// though such metadata describes extension version 0 exactly. A general item of extension version 0 is now decoded by
// it, its call ending where the item ends as every item's must; one of any other version still is not (P2, in
// polkadot-metadata.test.ts).
//
// The item is constructed: P1, the real signed item of Polkadot Asset Hub under statemint 2007000 (vectors/
// polkadot-runtime-metadata.json), made a general transaction of extension version 0, its address and signature
// replaced by the extension version byte, its extensions and call unchanged, decoded by that runtime's own V14, V15 and
// V16.
import { describe, expect, it } from "vitest";
import { compactAt, layoutOf, parseMetadata, preambleOf, type Layout } from "../src/internal/polkadot-metadata.js";
import { metadataOf, type StoreName } from "./polkadot-metadata-store.js";
import { bytesOf, rowOf, withLength } from "./polkadot-rows.js";

const layout = (name: StoreName): Layout => layoutOf(parseMetadata(metadataOf(name)) as never);

describe("a general transaction of extension version 0 under V14 or V15", () => {
  it("is decoded by the extension version 0 they describe, as the same runtime's V16 decodes it", () => {
    const p1 = bytesOf(rowOf("P1"));
    const at = compactAt(p1, 0, 4)!.next;
    const v16 = layout("statemint-2007000-v16");
    const signed = preambleOf(p1, v16)!;
    // 0x45, version 0, then P1's extensions and call: the bytes after its signature.
    const general = withLength([0x45, 0x00, ...p1.subarray(signed.sigEnd)]);
    expect(p1[at]).toBe(0x84);
    const expected = { format: "general", signer: null, era: signed.era, nonce: signed.nonce };
    expect(preambleOf(general, v16)).toMatchObject(expected);
    for (const name of ["statemint-2007000-v15", "statemint-2007000-v14"] as const) {
      const l = layout(name);
      expect([...l.formats], name).toEqual([4]);
      expect(preambleOf(general, l), name).toMatchObject(expected);
    }
  });
});
