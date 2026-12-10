// The metadata parse (rules P1 to P4) and the layout lcp keeps (P5's System.Version, D6's slots, D8's calls), over the
// real metadata of the vector file's store, and the constructed controls that each rule refuses: each a one-byte edit
// of a real metadata, labelled constructed.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { layoutOf, parseMetadata, preambleOf, Unparseable, type Layout } from "../src/internal/polkadot-metadata.js";
import { metadataOf, STORE, type StoreName } from "./polkadot-metadata-store.js";
import { rowsOf } from "./rows.js";

const layout = (name: StoreName): Layout => {
  const p = parseMetadata(metadataOf(name));
  if (p.body === undefined) throw new Error(`${name}: no body`);
  return layoutOf(p);
};
const identifiers = (l: Layout, e: number): string[] | undefined => l.general.get(e)?.extensions.map((x) => x.identifier);

/** statemint 2007000's extension version 0, as the memo's §3.1 lists it from the same metadata. */
const STATEMINT_V0 = [
  "AuthorizeCall",
  "CheckNonZeroSender",
  "CheckSpecVersion",
  "CheckTxVersion",
  "CheckGenesis",
  "CheckMortality",
  "CheckNonce",
  "CheckWeight",
  "ChargeAssetTxPayment",
  "PrevalidateAttests",
  "CheckMetadataHash",
  "EthSetOrigin",
  "StorageWeightReclaim",
];
/** Its extension version 1: indexes [13, 14, 0, 15, 16, 17, 1…12]. */
const STATEMINT_V1 = ["UnitTransactionExtension", "VerifyMultiSignature", "AuthorizeCall", "AsPgas", "AsDotnsGateway", "RestrictOrigins", ...STATEMINT_V0.slice(1)];
/** The pallet and call indices the memo measured at 2007000 and 1026003 (`measure/bin/calls.mjs`). */
const CALL_INDICES = {
  "system.remark": [0, 0],
  "system.remark_with_event": [0, 7],
  "balances.transfer_allow_death": [10, 0],
  "balances.transfer_keep_alive": [10, 3],
  "utility.batch": [40, 0],
  "utility.batch_all": [40, 2],
  "utility.force_batch": [40, 4],
  "multisig.as_multi_threshold_1": [41, 0],
  "proxy.proxy": [42, 0],
  "assets.transfer": [50, 8],
  "assets.transfer_keep_alive": [50, 9],
};

describe("the metadata store", () => {
  it("each file parses, and its own System.Version is the runtime the store names", () => {
    for (const f of rowsOf(STORE, "polkadot-runtime-metadata.json files", { exact: 8 })) {
      const l = layout(f.name);
      expect([l.specName, l.specVersion, l.metadataVersion, l.blockHashCount], f.name).toEqual([f.specName, f.specVersion, f.metadataVersion, 4096n]);
      expect(Object.fromEntries(l.callIndex), f.name).toEqual(CALL_INDICES);
      expect(l.signed?.signer, f.name).toBe("address");
    }
  });

  it("the extension versions each declares", () => {
    const s = layout("statemint-2007000-v16");
    expect([[...s.formats], [...s.general.keys()]]).toEqual([[4, 5], [0, 1]]);
    expect([identifiers(s, 0), identifiers(s, 1)]).toEqual([STATEMINT_V0, STATEMINT_V1]);
    expect(s.signed?.extensions.map((x) => x.identifier)).toEqual(STATEMINT_V0);
    expect(s.general.get(1)).toMatchObject({ era: 10, nonce: 11, verify: 1 });
    // Westend Asset Hub lists extension version 0 alone: statemint's less PrevalidateAttests.
    const w = layout("westmint-1026003-v16");
    expect([[...w.formats], [...w.general.keys()], identifiers(w, 0)]).toEqual([[4, 5], [0], STATEMINT_V0.filter((x) => x !== "PrevalidateAttests")]);
    // The V14 of the same runtime declares format 4 and the same version 0.
    const v14 = layout("statemint-2007000-v14");
    expect([[...v14.formats], [...v14.general.keys()], identifiers(v14, 0)]).toEqual([[4], [0], STATEMINT_V0]);
    // Across the upgrade that added CheckMetadataHash.
    expect(identifiers(layout("statemint-1002005-v14"), 0)).toEqual([...identifiers(layout("statemint-1002004-v14"), 0)!, "CheckMetadataHash"]);
  });
});

/** The bytes of a store file with `edit` applied: a constructed control. */
const edited = (name: StoreName, edit: (b: Uint8Array) => Uint8Array): Uint8Array => edit(metadataOf(name));
const indexOf = (b: Uint8Array, needle: readonly number[]): number => {
  outer: for (let i = 0; i + needle.length <= b.length; i++) {
    for (let j = 0; j < needle.length; j++) if (b[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
};

describe("constructed: each a one-byte edit of a real metadata, which its rule refuses", () => {
  it("P1: a version other than 14, 15 or 16 gives no body; bytes that are not metadata are unparseable", () => {
    expect(parseMetadata(edited("statemint-1002004-v14", (b) => ((b[4] = 13), b)))).toEqual({ version: 13 });
    expect(() => parseMetadata(edited("statemint-1002004-v14", (b) => ((b[0] = 0x6e), b)))).toThrow(new Unparseable("no magic"));
  });

  it("P2: a byte after the metadata, or one byte short of it, is unparseable", () => {
    const b = metadataOf("statemint-1002004-v14");
    const longer = new Uint8Array(b.length + 1);
    longer.set(b);
    expect(() => parseMetadata(longer)).toThrow(new Unparseable("bytes after the metadata"));
    expect(() => parseMetadata(b.subarray(0, b.length - 1))).toThrow(new Unparseable("the bytes end"));
    expect(parseMetadata(b).version).toBe(14);
  });

  it("P3: a type id that is not its position is unparseable", () => {
    // The registry begins after `meta`, the version and the type count; the first type's id, a one-byte Compact 0x00.
    const b = metadataOf("statemint-1002004-v14");
    const count = b[5]! & 3;
    const first = 5 + [1, 2, 4][count]!;
    expect(b[first]).toBe(0x00);
    expect(() => parseMetadata(edited("statemint-1002004-v14", (x) => ((x[first] = 0x04), x)))).toThrow(new Unparseable("a type id that is not its position"));
  });

  it("P4: a by-version index past the extensions is unparseable", () => {
    // V16's by-version map: two keys, version 0 with 13 indexes 0 to 12, then version 1's.
    const needle = [0x08, 0x00, 0x34, ...Array.from({ length: 13 }, (_, i) => i << 2)];
    const b = metadataOf("statemint-2007000-v16");
    const at = indexOf(b, needle);
    expect(at).toBeGreaterThan(0);
    expect(indexOf(b.subarray(at + 1), needle)).toBe(-1);
    // Index 12 becomes 18, past the 18 extensions (0 to 17).
    expect(() => parseMetadata(edited("statemint-2007000-v16", (x) => ((x[at + needle.length - 1] = 18 << 2), x)))).toThrow(new Unparseable("a by-version index past the extensions"));
  });
});

describe("real items by the real metadata of the runtime that executed them", () => {
  it("P4: Polkadot Asset Hub block 23,351,613's item 2, a general transaction of extension version 1 under statemint 2005003", () => {
    // Its signer, era and nonce as the vector file states them, from the chain's own reads (AccountNonceApi at the block's
    // parent and at the block, its TransactionFeePaid event) and @polkadot/types. The offsets by hand: the two-byte
    // length prefix, 0x45 and the version 0x01; VerifyMultiSignature's variant Signed at 4, its MultiSignature from 5 to
    // 70 and the account to 102; AsPgas, AsDotnsGateway and RestrictOrigins a byte each, to 105; the era two bytes, the
    // nonce 2961 a two-byte compact, the tip, the fee asset's None and the mode a byte each: the call at 112.
    const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-polkadot-lcp-assets-remark.json", import.meta.url), "utf8"));
    const row = V.V4.status.find((r: { signer?: string; nonce?: string }) => r.nonce === "2961");
    const xt = Uint8Array.from(Buffer.from((row.raws[2] as string).slice(2), "hex"));
    const p = preambleOf(xt, layout("statemint-2005003-v16"));
    expect(p === null ? null : { ...p, signer: p.signer && `0x${Buffer.from(p.signer).toString("hex")}`, nonce: String(p.nonce) }).toEqual({
      format: "general",
      signer: row.signer,
      era: { period: 64, phase: 52 },
      nonce: "2961",
      sigStart: 5,
      sigEnd: 70,
      call: 112,
    });
    // Its call is balances.transfer_keep_alive by the metadata's indices.
    expect([xt[112], xt[113]]).toEqual(layout("statemint-2005003-v16").callIndex.get("balances.transfer_keep_alive"));
  });
});

describe("the reader conformance fixture", () => {
  it("each row's metadata is the runtime the row names, and the upgrade between them added CheckMetadataHash", () => {
    const S = JSON.parse(readFileSync(new URL("../vectors/polkadot-runtime-metadata.json", import.meta.url), "utf8"));
    const rows = rowsOf(S.readerConformance.rows as { metadata: StoreName; runtime: { specName: string; specVersion: number } }[], "polkadot-runtime-metadata.json readerConformance", { exact: 2 });
    for (const r of rows) expect([layout(r.metadata).specName, layout(r.metadata).specVersion]).toEqual([r.runtime.specName, r.runtime.specVersion]);
    expect(identifiers(layout(rows[1]!.metadata), 0)).toEqual([...identifiers(layout(rows[0]!.metadata), 0)!, "CheckMetadataHash"]);
  });
});
