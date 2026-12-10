// The metadata parse (rules P1 to P4) and the layout lcp keeps (P5's System.Version, D6's slots, D8's calls), over the
// real metadata of the vector file's store, held to the runtime recorded in the state each was read in; the real items
// of the vector file's rows, each decoded by the metadata of the runtime in its block's parent's state to the preamble a
// decoder apart from lcp's gives; a real V15; the reader conformance fixture; and the constructed controls that each
// rule refuses: each a one-byte edit of a real metadata, labelled constructed.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compactAt, layoutOf, parseMetadata, preambleOf, skip, Unparseable, type Layout } from "../src/internal/polkadot-metadata.js";
import { decodeProfileCall, extrinsicHash } from "../src/polkadot.js";
import { metadataOf, STORE, type RecordedRuntime, type StoreName } from "./polkadot-metadata-store.js";
import { bytesOf, rowOf, ROWS, type Row } from "./polkadot-rows.js";
import { runtimeFor } from "./polkadot-runtime.js";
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
  it("each file parses, and its own System.Version is the runtime recorded in the state it was read in", () => {
    for (const f of rowsOf(STORE, "polkadot-runtime-metadata.json files", { exact: 9 })) {
      const l = layout(f.name);
      expect([l.specName, l.specVersion, l.metadataVersion, l.blockHashCount], f.name).toEqual([f.runtime.specName, f.runtime.specVersion, f.metadataVersion, 4096n]);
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

const hexOf = (b: Uint8Array): `0x${string}` => `0x${Buffer.from(b).toString("hex")}`;

/**
 * An item's preamble by lcp's own decoding under `l`: `preambleOf`, and each extension of the item's version skipped by
 * lcp's `skip` from where its explicit bytes begin, those of each extension that has any, in order, by identifier.
 */
function decodedBy(xt: Uint8Array, l: Layout) {
  const p = preambleOf(xt, l);
  if (p === null) return null;
  const prefix = compactAt(xt, 0, 4)!.next;
  const extensionVersion = p.format === "signed" ? 0 : xt[prefix + 1]!;
  const version = p.format === "signed" ? l.signed! : l.general.get(extensionVersion)!;
  let at = p.format === "signed" ? p.sigEnd : prefix + 2;
  const explicit: [string, `0x${string}`][] = [];
  for (const e of version.extensions) {
    const end = skip(xt, at, e.ty, l.shapes)!;
    if (end > at) explicit.push([e.identifier, hexOf(xt.subarray(at, end))]);
    at = end;
  }
  return {
    format: p.format,
    extensionVersion,
    explicit,
    signer: p.signer === null || p.signer === undefined ? p.signer : hexOf(p.signer),
    era: p.era,
    nonce: p.nonce === undefined ? undefined : String(p.nonce),
    call: { at: p.call, pallet: xt[p.call], index: xt[p.call + 1], extensionsEnd: at },
  };
}
const expected = (r: Row) => ({
  ...r.expect,
  explicit: Object.entries(r.expect.explicit),
  call: { ...r.expect.call, extensionsEnd: r.expect.call.at },
  profileCall: undefined,
});

describe("the real items of the rows, each by the metadata of the runtime in its block's parent's state", () => {
  const rows = rowsOf(ROWS, "polkadot-runtime-metadata.json rows", { exact: 10 });

  it("each row's runtime(parent) is its store file's, code hash included, and its hash the extrinsic's BLAKE2b-256", () => {
    for (const r of rows) {
      const f = STORE.find((s) => s.name === r.metadata.name)!;
      expect([f.network, f.runtime, f.blake2b256], r.id).toEqual([r.network, r.runtime, r.metadata.blake2b256]);
      expect([BigInt(r.parent.height) + 1n, extrinsicHash(bytesOf(r))], r.id).toEqual([BigInt(r.block.height), r.hash]);
    }
  });

  it("lcp decodes each to the format, extension version, explicit bytes, signer, era, nonce and call offset the vectors give", () => {
    for (const r of rows) {
      const got = decodedBy(bytesOf(r), layout(r.metadata.name));
      expect(got === null ? null : { ...got, profileCall: undefined }, r.id).toEqual(expected(r));
    }
  });

  it("each profile payment's call is the profile's by the indices its runtime's metadata names (decodeProfileCall)", async () => {
    const payments = rowsOf(ROWS, "polkadot-runtime-metadata.json rows", {
      exact: 3,
      keep: ["the profile payments W1, W1b and W2", (r) => r.expect.profileCall !== undefined],
      leave: ["the rows whose call is not the profile's", (r) => r.expect.profileCall === undefined],
    });
    for (const r of payments) {
      const xt = bytesOf(r);
      const got = decodeProfileCall(xt.subarray(r.expect.call.at), await runtimeFor(r.metadata.name, r.network));
      if ("refused" in got) throw new Error(`${r.id}: ${got.code}`);
      const pc = r.expect.profileCall!;
      expect([got.assetId, hexOf(got.dest), String(got.amount), new TextDecoder().decode(got.remark)], r.id).toEqual([pc.assetId, pc.dest, pc.amount, pc.remark]);
    }
  });

  it("P4 is the general transaction of the pairing's V4 status rows, its signer and nonce those the chain's own reads give", () => {
    // V4's row of the signer's own transaction takes the signer and nonce that AccountNonceApi answers for the account at
    // the block's parent and at the block, and that its TransactionFeePaid event names (that file's about).
    const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-polkadot-lcp-assets-remark.json", import.meta.url), "utf8"));
    const p4 = rowOf("P4");
    const own = V.V4.status.find((s: { signer?: string; raws?: string[] }) => s.signer !== undefined && s.raws?.includes(p4.extrinsic));
    expect([own.raws[p4.index], own.signer, own.nonce]).toEqual([p4.extrinsic, p4.expect.signer, p4.expect.nonce]);
  });

  it("the parent-state rule: B1 and B2, either side of the upgrade that added CheckMetadataHash, each decode only by their own side's metadata", () => {
    const sides = rowsOf(ROWS, "polkadot-runtime-metadata.json rows", {
      exact: 2,
      keep: ["B1 and B2, which name the other side's metadata", (r) => r.notDecodedBy !== undefined],
      leave: ["the rows of one runtime alone", (r) => r.notDecodedBy === undefined],
    });
    expect(sides.map((r) => [r.id, r.metadata.name, r.notDecodedBy])).toEqual([
      ["B1", "statemint-1002004-v14", "statemint-1002005-v14"],
      ["B2", "statemint-1002005-v14", "statemint-1002004-v14"],
    ]);
    // B1 by 1002005's metadata: its call's pallet index 50 is read as CheckMetadataHash's mode, which has no variant 50.
    expect(preambleOf(bytesOf(rowOf("B1")), layout("statemint-1002005-v14"))).toBeNull();
    // B2 by 1002004's metadata, which has no mode: its extensions end a byte early, at the mode, where its call would
    // begin and names the pallet of index 0, System, and its call 50, which 1002004's call type does not hold; so it
    // does not decode whole, and lcp reads none of its values, its signer, era and nonce among them.
    const b2 = bytesOf(rowOf("B2"));
    const old = layout("statemint-1002004-v14");
    // After the length prefix and 0x84: the address, the signature and each extension of version 0.
    let end = compactAt(b2, 0, 4)!.next + 1;
    for (const ty of [old.signed!.address, old.signed!.signature, ...old.signed!.extensions.map((e) => e.ty)]) end = skip(b2, end, ty, old.shapes)!;
    expect([end, b2[end], b2[end + 1]]).toEqual([rowOf("B2").expect.call.at - 1, 0x00, 50]);
    expect(preambleOf(b2, old)).toBeNull();
    const p = { call: end };
    const { types, extrinsic } = parseMetadata(metadataOf("statemint-1002004-v14")).body!;
    const runtimeCall = types[extrinsic.call]!.def;
    if (runtimeCall.k !== "variant") throw new Error("a RuntimeCall that is no variant");
    const system = runtimeCall.variants.find((v) => v.index === b2[p.call])!;
    const systemCalls = types[system.fields[0]!.ty]!.def;
    expect([system.name, systemCalls.k === "variant" && systemCalls.variants.some((v) => v.index === b2[p.call + 1])]).toEqual(["System", false]);
  });
});

describe("the V15 of statemint 2007000, a real answer", () => {
  it("parses, and lays out extension version 0 and the calls as the same runtime's V16 does, which alone has version 1", () => {
    const [v14, v15, v16] = [layout("statemint-2007000-v14"), layout("statemint-2007000-v15"), layout("statemint-2007000-v16")] as const;
    expect([v15.metadataVersion, v15.specName, v15.specVersion, v15.blockHashCount]).toEqual([15, v16.specName, v16.specVersion, v16.blockHashCount]);
    expect(v15.signed).toEqual(v16.signed);
    expect(v15.general.get(0)).toEqual(v16.general.get(0));
    for (const [id, t] of v15.shapes) expect(t, `type ${id}`).toEqual(v16.shapes.get(id));
    expect([v15.calls, v15.callIndex]).toEqual([v16.calls, v16.callIndex]);
    // V14 and V15 are built from the runtime's version-0 pipeline and declare its lowest format alone.
    expect([[...v15.formats], [...v15.general.keys()], [...v16.formats], [...v16.general.keys()]]).toEqual([[4], [0], [4, 5], [0, 1]]);
    // That runtime's real signed items decode by its V15 as by its V16 and its V14; its general transaction of extension
    // version 1 by its V16 alone.
    for (const id of ["P1", "P3"] as const) {
      const xt = bytesOf(rowOf(id));
      expect([decodedBy(xt, v15), decodedBy(xt, v14)], id).toEqual([decodedBy(xt, v16), decodedBy(xt, v16)]);
    }
    const p2 = bytesOf(rowOf("P2"));
    expect([preambleOf(p2, v15), preambleOf(p2, v14), decodedBy(p2, v16)]).toEqual([null, null, expected(rowOf("P2"))]);
  });
});

describe("the reader conformance fixture", () => {
  it("each row's runtime is the one recorded in its parent's state, where its store file was read, and the upgrade between them added CheckMetadataHash", () => {
    const S = JSON.parse(readFileSync(new URL("../vectors/polkadot-runtime-metadata.json", import.meta.url), "utf8"));
    type Conformance = { case: string; block: { height: string; hash: string }; parent: { height: string; hash: string }; runtime: RecordedRuntime; metadata: StoreName };
    const rows = rowsOf(S.readerConformance.rows as Conformance[], "polkadot-runtime-metadata.json readerConformance", { exact: 2 });
    for (const r of rows) {
      const f = STORE.find((s) => s.name === r.metadata)!;
      expect([f.readAt, f.runtime, BigInt(r.parent.height) + 1n], r.case).toEqual([r.parent, r.runtime, BigInt(r.block.height)]);
      expect([layout(r.metadata).specName, layout(r.metadata).specVersion], r.case).toEqual([r.runtime.specName, r.runtime.specVersion]);
    }
    // Block 6,593,079's parent is block 6,593,078: a reader that reads at a block's own hash names for 6,593,078 the
    // runtime the second row names, code hash and all.
    expect(rows[1]!.parent).toEqual(rows[0]!.block);
    expect(rows[1]!.runtime).not.toEqual(rows[0]!.runtime);
    // B1 and B2 were executed by the runtimes the two rows name.
    expect([rowOf("B1").runtime, rowOf("B2").runtime]).toEqual([rows[0]!.runtime, rows[1]!.runtime]);
    expect(identifiers(layout(rows[1]!.metadata), 0)).toEqual([...identifiers(layout(rows[0]!.metadata), 0)!, "CheckMetadataHash"]);
  });
});
